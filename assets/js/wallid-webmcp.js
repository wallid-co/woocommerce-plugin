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
    } catch (_) {
        // Policy or an unsupported implementation must never interrupt regular checkout.
    }
})();
