(function () {
    'use strict';

    if (window.wallidWebMcpRegistered) return;
    const orders = window.wallidWebMcpOrders === true && window.top === window.self;
    const infoName = 'wallid_checkout_info';
    const orderName = 'wallid_place_order';
    let orderRegistered = false;
    let context;
    try {
        if (!window.isSecureContext) return;
        context = typeof document.modelContext?.registerTool === 'function'
            ? document.modelContext : window.navigator?.modelContext;
        if (typeof context?.registerTool !== 'function') return;
    } catch (_) {
        return;
    }

    async function register(tool) {
        try {
            await context.registerTool(tool);
            if (tool.name === orderName) orderRegistered = true;
        } catch (_) {
            // An unsupported tool must not interfere with ordinary checkout.
        }
    }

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
    const config = window.wallidUcp;
    const payOrigin = 'https://pay.wallid.co';
    const validSession = id => typeof id === 'string' && /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(id);
    let outcome;
    const linkGuidance = 'Return the direct bank payment link from payment_url in chat, exactly as received. Never resubmit, open the link or click Place Order. Only the buyer authorizes payment in their bank.';
    const bankGuidance = 'Use the buyer’s chosen bank_id from banks. If missing or ambiguous, ask which bank to use before placing the order. Never guess.';
    let banks;
    async function wallid(path, body) {
        const response = await window.fetch(new URL('/api/payment/public/v1/' + path, payOrigin), {
            method: body ? 'POST' : 'GET', body: JSON.stringify(body),
            headers: body ? { 'Content-Type': 'application/json' } : {},
            credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error',
            signal: AbortSignal.timeout(25000),
        });
        if (!response.ok) throw new Error();
        return response.json();
    }

    async function bankOptions() {
        if (!banks) {
            const list = await wallid('banks?countryId=GB');
            const allowed = list.data.filter(b => typeof b.id === 'string' && /^[a-z0-9_-]+$/i.test(b.id)
                && typeof b.name === 'string' && b.name.trim());
            if (!allowed.length) throw new Error();
            banks = allowed.map(({id, name}) => ({id, name}));
        }
        return banks;
    }

    async function bankLink(paymentId, input) {
        const bankId = input.bank_id;
        const callback = new URL('/bank/' + bankId + '/status', payOrigin);
        callback.searchParams.set('data', window.btoa(JSON.stringify({paymentId})));
        const auth = await wallid('pay/auth', { paymentId, bankId, countryId: 'GB', callbackUrl: callback.href });
        const target = auth.bankUrl || auth.deepLink;
        const url = new URL(target);
        if (typeof target !== 'string' || !/^https:\/\/[^\s\\]+$/i.test(target) ||
            url.username || url.password || url.port || url.origin === payOrigin ||
            (bankId === 'natwest-sandbox' && (url.origin !== 'https://api.sandbox.natwest.com' || url.pathname !== '/authorize')) ||
            !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)) {
            throw new Error();
        }
        return { status: 'payment_required', bank_id: bankId, payment_url: target,
            total: input.expected_total, currency: input.currency, paid: false, next: linkGuidance };
    }
    function snapshot(blocks) {
        if (!config) return { status: 'ucp_unavailable' };
        const cart = blocks ? window.wp.data.select('wc/store/cart').getCartData?.() : null;
        const items = blocks ? cart?.items : config.items;
        if (!items?.length) return pending();
        // UCP cannot carry custom line data, a selected delivery rate or order notes.
        if (config.manual || cart?.needsShipping || cart?.coupons?.length ||
            document.querySelector('#order_comments, .wc-block-checkout__add-note textarea')?.value?.trim() ||
            items.some(i => i.item_data?.length || !Number.isSafeInteger(i.quantity) || i.quantity < 1 || !/^[1-9]\d*$/.test(i.id))) {
            return { status: 'unsupported_cart' };
        }
        const address = cart?.billingAddress || {};
        function field(key) {
            const element = document.getElementById?.(blocks ? (key === 'email' ? 'email' : 'billing-' + key) : 'billing_' + key);
            return String(element?.value ?? address[key] ?? '').trim();
        }
        const buyer = { first_name: field('first_name'), last_name: field('last_name'), email: field('email') };
        const billing_address = {
            street_address: field('address_1'), extended_address: field('address_2'),
            address_locality: field('city'), address_country: field('country'),
            address_region: field('state'), postal_code: field('postcode'), phone_number: field('phone'),
        };
        const required = { ...buyer, street_address: billing_address.street_address,
            address_country: billing_address.address_country, address_locality: billing_address.address_locality };
        const missing_fields = Object.keys(required).filter(key => !required[key]);
        if (missing_fields.length) return { status: 'customer_input_required', missing_fields };
        return { buyer, billing_address, line_items: items.map(i => ({ item: { id: String(i.id) }, quantity: i.quantity })) };
    }

    async function request(path, body) {
        const url = new URL(config.endpoint + path, window.location.origin);
        if (url.origin !== window.location.origin || url.username || url.password || url.search || url.hash) throw new Error();
        const headers = { Accept: 'application/json' };
        if (body) {
            headers['Content-Type'] = 'application/json';
            headers['Idempotency-Key'] = window.crypto.randomUUID();
        }
        // Isolate the UCP guest cart from the browser's WooCommerce cookies.
        const res = await window.fetch(url, { method: body ? 'POST' : 'GET', headers,
            body: JSON.stringify(body), credentials: 'omit', cache: 'no-store', redirect: 'error',
            signal: AbortSignal.timeout(30000) });
        const data = await res.json();
        if (!res.ok || data.ucp?.status !== 'success') throw new Error();
        return data;
    }

    function matches(data, payload, input) {
        const lines = list => list.map(i => i.item.id + ':' + i.quantity).sort().join(',');
        const amount = data.totals?.find(t => t.type === 'total')?.amount;
        return data.currency === input.currency && Number.isSafeInteger(amount) &&
            String(amount) === input.expected_total.replace('.', '').replace(/^0+(?=\d)/, '') &&
            Array.isArray(data.line_items) && lines(data.line_items) === lines(payload.line_items);
    }

    function payment(data, payload, input) {
        if (data.status !== 'requires_escalation' || !matches(data, payload, input)) return null;
        const url = new URL(data.continue_url);
        if (url.origin !== payOrigin || url.pathname !== '/' || url.hash || url.username || url.password || !url.searchParams.get('data')) return null;
        const { paymentId } = JSON.parse(window.atob(url.searchParams.get('data')));
        return typeof paymentId === 'string' && /^[a-zA-Z0-9_-]+$/.test(paymentId) ? paymentId : null;
    }

    async function checkoutKey(body, input) {
        const bytes = await window.crypto.subtle.digest('SHA-256',
            new TextEncoder().encode(body + input.currency + input.expected_total));
        return 'wallid.ucp.' + Array.from(new Uint8Array(bytes)).join('-');
    }

    function showOutcome(button, result) {
        button.disabled = true;
        const notice = document.createElement('p');
        notice.setAttribute('role', 'status');
        notice.textContent = result.payment_url ? 'Order created. Awaiting payment. ' : 'Check order status before trying again.';
        if (result.payment_url) {
            const link = document.createElement('a');
            link.href = result.payment_url;
            link.textContent = 'Proceed to my bank';
            link.rel = 'noreferrer';
            notice.append(link);
        }
        button.before(notice);
    }

    async function orderViaUcp(blocks, input, button) {
        const payload = snapshot(blocks);
        if (payload.status) return payload;
        if (input.currency !== 'GBP') return { status: 'unsupported_currency' };
        let path, paymentId;
        try {
            const available = await bankOptions();
            if (!available.some(bank => bank.id === input.bank_id)) {
                return { status: 'bank_required', banks: available, next: bankGuidance };
            }
        } catch (_) { return { status: 'banks_unavailable' }; }
        try {
            const body = JSON.stringify(payload);
            const key = await checkoutKey(body, input);
            const prior = window.sessionStorage.getItem(key);
            if (validSession(prior)) {
                path = '/' + prior;
                submitted = true;
            } else {
                const session = await request('', payload);
                if (session.status !== 'ready_for_complete' || !validSession(session.id)) {
                    return { status: 'ucp_not_ready', fields: (session.messages || []).map(m => m.path).filter(Boolean) };
                }
                const state = checkoutState(blocks, input);
                if (state.status) return state;
                if (!matches(session, payload, input) || body !== JSON.stringify(snapshot(blocks)) || !state.radio.checked) {
                    return { status: 'quote_changed' };
                }
                button = state.button;
                window.sessionStorage.setItem(key, session.id);
                path = '/' + session.id;
                submitted = true;
                button.disabled = true;
                try {
                    paymentId = payment(await request(path + '/complete', {}), payload, input);
                } catch (_) { /* A lost response can only be recovered by reading the same session. */ }
            }
            if (!paymentId) paymentId = payment(await request(path), payload, input);
            // Do not request a second bank consent after refresh, timeout or repeated tool call.
            if (paymentId && !window.sessionStorage.getItem(key + '.auth')) {
                window.sessionStorage.setItem(key + '.auth', 'started');
                outcome = await bankLink(paymentId, input);
            }
        } catch (_) {
            if (!submitted) return { status: 'ucp_unavailable' };
        }
        if (!outcome) outcome = { status: 'check_order', next: 'Check the existing order. Never resubmit or click Place Order.' };
        showOutcome(button, outcome);
        return outcome;
    }

    async function checkoutInfo() {
        if (outcome) return { status: outcome.status };
        const current = document.querySelector('.wp-block-woocommerce-checkout') ? readBlocks() : readClassic();
        if (!current.available || !orderRegistered ||
            submitted || selecting || belowMinimum(current.total)) return current;
        const check = snapshot(!!document.querySelector('.wp-block-woocommerce-checkout'));
        if (check.status) return { ...current, ...check };
        if (current.currency !== 'GBP') return { ...current, status: 'unsupported_currency' };
        let options;
        try { options = await bankOptions(); } catch (_) { return { ...current, status: 'banks_unavailable' }; }
        return {
            ...current, banks: options, required_input: 'bank_id',
            next_action: orderName,
            next_action_args: { expected_total: current.total, currency: current.currency },
            return_payment_link_in_chat: true,
            payment_authorization: 'customer_in_bank',
            automatic_charge: false,
            instructions: orderGuidance + ' ' + bankGuidance + ' For an authorized order, call wallid_place_order once with next_action_args plus bank_id. ' + linkGuidance,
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
        if (submitted) {
            if (!outcome) return { status: 'in_progress' };
            if (outcome.bank_id && (input?.bank_id !== outcome.bank_id || input?.expected_total !== outcome.total ||
                input?.currency !== outcome.currency)) return { status: 'already_submitted' };
            return outcome;
        }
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
            return await orderViaUcp(blocks, input, state.button);
        } finally {
            selecting = false;
        }
    }

    try {
        window.wallidWebMcpRegistered = true;
        register({
            name: infoName,
            description: 'Check the final WooCommerce total including shipping and taxes and Wallid availability. Read only. If not_ready, wait for checkout updates and read again.' +
                (orders ? ' When next_action is present, add the chosen bank_id to next_action_args to place an authorized order and return the payment link in chat. ' + orderGuidance : ''),
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            annotations: { readOnlyHint: true },
            execute: checkoutInfo,
        });
        window.jQuery?.(document.body)
            .on('update_checkout.wallidWebMcp', () => { classicReady = false; })
            .on('updated_checkout.wallidWebMcp', (_, response) => { classicReady = response?.result === 'success'; });
        if (orders) {
            register({
                name: orderName,
                description: 'Place the WooCommerce order through UCP once with Wallid Pay by Bank to start a payment session without automatically charging the customer. ' +
                    orderGuidance + ' ' + bankGuidance + ' Use next_action_args from wallid_checkout_info. On quote_changed, verify the new price with the customer. On not_ready, wait for updates and read the quote again. Use UCP without navigating. On payment_required: ' + linkGuidance,
                inputSchema: {
                    type: 'object',
                    properties: {
                        bank_id: { type: 'string', description: 'Exact ID of the buyer-selected bank from wallid_checkout_info.banks.' },
                        expected_total: { type: 'string', description: 'Exact decimal total from wallid_checkout_info, including trailing zeros.' },
                        currency: { type: 'string', description: 'Three-letter currency code from wallid_checkout_info.' },
                    },
                    required: ['expected_total', 'currency', 'bank_id'],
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
