(function () {
    'use strict';

    if (window.wallidWebMcpRegistered) return;
    const panel = document.getElementById?.('wallid-diagnostics');
    const orders = window.wallidWebMcpOrders === true && window.top === window.self;
    const infoName = 'wallid_checkout_info';
    const orderName = 'wallid_place_order';
    const tools = {
        [infoName]: { status: 'Not registered', calls: 0 },
        [orderName]: { status: orders ? 'Not registered' : 'Disabled', calls: 0 },
    };
    let api = 'WebMCP API unavailable';
    let context;
    try {
        if (!window.isSecureContext) api = 'HTTPS required';
        else if (typeof document.modelContext?.registerTool === 'function') {
            context = document.modelContext;
            api = 'document.modelContext';
        } else if (typeof window.navigator?.modelContext?.registerTool === 'function') {
            context = window.navigator.modelContext;
            api = 'navigator.modelContext';
        }
    } catch (_) {
        api = 'WebMCP API access denied';
    }

    function render() {
        if (!panel) return;
        const set = (key, value) => {
            panel.querySelector('[data-state="' + key + '"]').textContent = value;
        };
        const expected = orders ? 2 : 1;
        const registered = Object.values(tools).filter(tool => tool.status === 'Registered').length;
        const calls = tools[infoName].calls + tools[orderName].calls;
        panel.toggleAttribute('data-alert', registered !== expected);
        set('summary', context ? registered + '/' + expected + ' ready · ' + calls + ' calls' : api);
        set('api', context ? 'API · ' + api : api);
        for (const [name, tool] of Object.entries(tools)) {
            set(name, tool.status + ' · ' + tool.calls + ' calls');
        }
        set('calls', calls ? 'Recent calls' : 'No calls on this page.');
    }

    // Diagnostics are optional. A missing or removed panel must never affect checkout.
    function update(action) {
        if (!panel) return;
        try {
            action?.();
            render();
        } catch (_) { /* A theme may replace the footer. */ }
    }

    function observe(tool) {
        const execute = tool.execute;
        tool.execute = async function (...args) {
            let entry;
            const label = new Date().toLocaleTimeString() + ' · ' + tool.name + '\n';
            update(() => {
                tools[tool.name].calls++;
                const list = panel.querySelector('[data-state="history"]');
                entry = document.createElement('li');
                entry.textContent = label + 'Running';
                list.prepend(entry);
                if (list.childElementCount > 8) list.lastElementChild.remove();
            });
            try {
                const result = await execute(...args);
                update(() => {
                    // Whitelist only the public quote and outcome. Never echo input or errors.
                    const { status, available, total, currency, next_action } = result;
                    entry.textContent = label + JSON.stringify({ status, available, total, currency, next_action });
                });
                return result;
            } catch (error) {
                update(() => { entry.textContent = label + 'Execution failed'; });
                throw error;
            }
        };
    }

    function register(tool) {
        const state = tools[tool.name];
        const status = value => { state.status = value; update(); };
        status('Registering');
        try {
            if (panel) observe(tool);
            Promise.resolve(context.registerTool(tool)).then(
                () => status('Registered'),
                () => status('Registration rejected')
            );
        } catch (_) {
            status('Registration failed');
        }
    }

    update();
    if (!context) return;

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
    const belowMinimum = total => /^0(?:\.[0-4]\d*)?$/.test(total);

    const orderGuidance = 'Use the customer’s existing instructions in this conversation. If they already authorized this order and the current items, total and Wallid payment method are within that authorization, proceed without asking for the same confirmation again. Ask only for missing authorization or material changes.';
    const linkGuidance = 'Wait for WooCommerce validation or the redirect to Wallid. Never resubmit. On Wallid, use the requested bank if specified and return the bank payment link provided by Wallid in chat. If bank selection is still needed, return the customer-facing Wallid payment link if available. Report errors or a missing link accurately. Only the customer authorizes payment in their bank.';

    function checkoutInfo() {
        const current = document.querySelector('.wp-block-woocommerce-checkout') ? readBlocks() : readClassic();
        if (!current.available || tools[orderName].status !== 'Registered' ||
            submitted || selecting || belowMinimum(current.total)) return current;
        return {
            ...current,
            next_action: orderName,
            next_action_args: { expected_total: current.total, currency: current.currency },
            return_payment_link_in_chat: true,
            payment_authorization: 'customer_in_bank',
            automatic_charge: false,
            instructions: orderGuidance + ' For an authorized order, call wallid_place_order once with next_action_args. ' + linkGuidance,
        };
    }

    function checkoutState(blocks, input) {
        const quote = blocks ? readBlocks() : readClassic();
        if (!quote.available) return { status: quote.status || 'unavailable' };
        if (input?.expected_total !== quote.total || input?.currency !== quote.currency) {
            return { status: 'quote_changed', ...quote };
        }
        if (belowMinimum(quote.total)) return { status: 'below_minimum' };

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
            return { status: 'submitted', next: linkGuidance };
        } finally {
            selecting = false;
        }
    }

    try {
        window.wallidWebMcpRegistered = true;
        register({
            name: infoName,
            description: 'Check the final WooCommerce total including shipping and taxes and Wallid availability. Read only. If not_ready, wait for checkout updates and read again.' +
                (orders ? ' When next_action is present, use next_action_args to place an authorized order and return the payment link in chat. ' + orderGuidance : ''),
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            annotations: { readOnlyHint: true },
            execute: async function () {
                // A fixed marker for staging acceptance: no amount, customer data or URLs in logs.
                console.info('[Wallid WebMCP] wallid_checkout_info invoked');
                return checkoutInfo();
            },
        });
        window.jQuery?.(document.body)
            .on('update_checkout.wallidWebMcp', () => { classicReady = false; })
            .on('updated_checkout.wallidWebMcp', (_, response) => { classicReady = response?.result === 'success'; });
        if (orders) {
            register({
                name: orderName,
                description: 'Place the WooCommerce order once with Wallid Pay by Bank to start a payment session without automatically charging the customer. ' +
                    orderGuidance + ' Use next_action_args from wallid_checkout_info. On quote_changed, verify the new price with the customer. On not_ready, wait for updates and read the quote again. On submitted: ' + linkGuidance,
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
        }
    } catch (_) {
        // Policy or an unsupported implementation must never interrupt regular checkout.
    }
})();
