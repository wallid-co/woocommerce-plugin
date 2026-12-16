(function () {
    'use strict';

    if (!window.isSecureContext || window.wallidWebMcpRegistered) return;
    const context = document.modelContext || window.navigator?.modelContext;
    if (typeof context?.registerTool !== 'function') return;

    const pending = () => ({ status: 'not_ready' });
    const quote = (total, currency) =>
        typeof total === 'string' && /^\d+(\.\d+)?$/.test(total) && /^[A-Z]{3}$/.test(currency)
            ? { available: true, total, currency } : pending();

    function readBlocks() {
        const select = window.wp?.data?.select;
        if (!select) return pending();
        const cart = select('wc/store/cart');
        const checkout = select('wc/store/checkout');
        const payment = select('wc/store/payment');
        if (!cart?.getCartTotals || !checkout?.isCalculating || !payment?.paymentMethodsInitialized?.()) return pending();
        if (checkout.isCalculating() || cart.isCartDataStale?.() || cart.isCustomerDataUpdating?.() ||
            cart.isAddressFieldsForShippingRatesUpdating?.() || cart.isShippingRateBeingSelected?.() ||
            cart.hasPendingItemsOperations?.() || cart.isApplyingCoupon?.() || cart.isRemovingCoupon?.()) return pending();
        const methods = payment.getAvailablePaymentMethods?.();
        if (!methods) return pending();
        if (!Object.prototype.hasOwnProperty.call(methods, 'wallid_payment')) return { available: false };
        const totals = cart.getCartTotals();
        if (!totals) return pending();
        const { total_price: minor, currency_minor_unit: places, currency_code: currency } = totals;
        if (typeof minor !== 'string' || !/^\d+$/.test(minor) || !Number.isInteger(places) || places < 0 || places > 10) return pending();
        // Store API amounts are strings in minor units. Never round a payment total through Number.
        const digits = minor.padStart(places + 1, '0');
        return quote(places ? digits.slice(0, -places) + '.' + digits.slice(-places) : digits, currency);
    }

    let classicReady = false;
    function readClassic() {
        if (!classicReady || !document.querySelector('form.checkout')) return pending();
        const marker = document.querySelector('form.checkout [data-wallid-quote]');
        if (!marker) return pending();
        if (!document.querySelector('form.checkout input[name="payment_method"][value="wallid_payment"]:not(:disabled)')) {
            return { available: false };
        }
        return quote(marker.dataset.total, marker.dataset.currency);
    }

    let selecting = false;
    let submitted = false;

    function checkoutState(blocks, input) {
        const quote = blocks ? readBlocks() : readClassic();
        if (!quote.available) return { status: quote.status || 'unavailable' };
        if (input?.expected_total !== quote.total || input?.currency !== quote.currency) {
            return { status: 'quote_changed', ...quote };
        }
        if (/^0(?:\.[0-4]\d*)?$/.test(quote.total)) return { status: 'below_minimum' };

        const form = document.querySelector(blocks ? 'form.wc-block-checkout__form' : 'form.checkout');
        if (!form || form.matches('.processing, [aria-busy="true"]')) return pending();
        if (blocks && !window.wp.data.select('wc/store/checkout').isIdle?.()) return pending();
        const radio = form.querySelector(blocks
            ? 'input[type="radio"][value="wallid_payment"]:not(:disabled)'
            : 'input[name="payment_method"][value="wallid_payment"]:not(:disabled)');
        const button = form.querySelector(blocks ? '.wc-block-components-checkout-place-order-button' : '#place_order');
        if (!radio || !button || button.matches(':disabled, [aria-disabled="true"]')) return pending();
        if (form.querySelector('input:invalid, select:invalid, textarea:invalid, .validate-required input[type=checkbox]:not(:checked)')) {
            return { status: 'customer_input_required' };
        }
        return { radio, button };
    }

    async function placeOrder(input) {
        if (submitted) return { status: 'already_submitted' };
        if (selecting) return { status: 'in_progress' };
        selecting = true;
        try {
            const blocks = !!document.querySelector('.wp-block-woocommerce-checkout');
            let state = checkoutState(blocks, input);
            if (state.status) return state;
            if (!state.radio.checked) {
                state.radio.click();
                // Selecting a gateway can replace fragments and change fees. Never
                // submit from a cached DOM reference or from an outdated quote.
                await new Promise(resolve => setTimeout(resolve, 250));
                state = checkoutState(blocks, input);
                if (state.status) return state;
            }
            if (!state.radio.checked || (blocks &&
                window.wp.data.select('wc/store/payment').getActivePaymentMethod?.() !== 'wallid_payment')) {
                return pending();
            }
            // WooCommerce owns validation, order creation and redirect. The click
            // is not proof of success. Keep the lock even if the response is lost.
            submitted = true;
            console.info('[Wallid WebMCP] wallid_place_order invoked');
            state.button.click();
            return { status: 'submitted', next: 'Wait for Wallid navigation or WooCommerce validation. Do not resubmit.' };
        } finally {
            selecting = false;
        }
    }

    try {
        window.wallidWebMcpRegistered = true;
        const registration = context.registerTool({
            name: 'wallid_checkout_info',
            description: 'Read the current WooCommerce checkout total including shipping and taxes and Wallid availability. If not_ready, wait for checkout to finish updating. Does not place an order or start a payment.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            annotations: { readOnlyHint: true },
            execute: async function () {
                // A fixed marker for staging acceptance: no amount, customer data or URLs in logs.
                console.info('[Wallid WebMCP] wallid_checkout_info invoked');
                return document.querySelector('.wp-block-woocommerce-checkout') ? readBlocks() : readClassic();
            },
        });
        Promise.resolve(registration).catch(() => { /* The browser may deny registration. */ });
        window.jQuery(document.body)
            .on('update_checkout.wallidWebMcp', () => { classicReady = false; })
            .on('updated_checkout.wallidWebMcp', (_, response) => { classicReady = response?.result === 'success'; });
        if (window.wallidWebMcpOrders === true && window.top === window.self) {
            const orderTool = context.registerTool({
                name: 'wallid_place_order',
                description: 'Only after the customer requests this purchase with Wallid, call wallid_checkout_info and pass its exact total and currency. Selects Wallid and submits the current WooCommerce order once. Keep the requested bank in the conversation. On quote_changed, review the new price with the customer. On not_ready, wait for checkout updates. On submitted, follow the automatic redirect to Wallid and use its tools to get the requested bank link for the customer. Never authorize payment or repeat a submitted order.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        expected_total: { type: 'string', description: 'Exact decimal total from wallid_checkout_info, including trailing zeros.' },
                        currency: { type: 'string', description: 'Three-letter currency code from wallid_checkout_info.' },
                    },
                    required: ['expected_total', 'currency'],
                    additionalProperties: false,
                },
                annotations: { readOnlyHint: false },
                execute: placeOrder,
            });
            Promise.resolve(orderTool).catch(() => { /* Keep the native checkout available. */ });
        }
    } catch (_) {
        // Policy or an unsupported implementation must never interrupt regular checkout.
    }
})();
