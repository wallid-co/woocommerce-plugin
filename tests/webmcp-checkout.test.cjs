const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const script = require('node:path').join(__dirname, '../assets/js/wallid-webmcp.js');

function page({ classic = false, https = true, supported = true, denied = false, orders = false, panel, failInfo = false } = {}) {
    const tools = [], events = {}, traces = [];
    const state = { method: true, ready: true, busy: false, block: !classic,
        totals: { total_price: '60', currency_minor_unit: 2, currency_code: 'GBP' },
        marker: { dataset: { total: '0.60', currency: 'GBP' } } };
    const data = {
        'wc/store/payment': { paymentMethodsInitialized: () => state.ready,
            getAvailablePaymentMethods: () => state.method ? { wallid_payment: {} } : {} },
        'wc/store/checkout': { isCalculating: () => state.busy },
        'wc/store/cart': { getCartTotals: () => state.totals, isCartDataStale: () => false },
    };
    Object.assign(state, { active: 'wallid_payment', idle: true, submits: 0 });
    data['wc/store/checkout'].isIdle = () => state.idle;
    data['wc/store/payment'].getActivePaymentMethod = () => state.active;
    const radio = { get checked() { return state.active === 'wallid_payment'; },
        click() { state.active = 'wallid_payment'; state.onSelect?.(); } };
    const button = { matches: () => state.disabled, click() { state.submits++; } };
    const form = { matches: () => state.processing, querySelector(selector) {
        if (selector.includes('wallid_payment')) return state.method ? radio : null;
        if (selector === (classic ? '#place_order' : '.wc-block-components-checkout-place-order-button')) return button;
        if (selector.includes(':invalid')) return state.invalid ? {} : null;
        return null;
    } };
    const document = { body: {}, querySelector(selector) {
        if (selector === '.wp-block-woocommerce-checkout') return state.block ? {} : null;
        if (selector === (classic ? 'form.checkout' : 'form.wc-block-checkout__form')) return form;
        if (!classic) return null;
        if (selector.includes('data-wallid-quote')) return state.marker;
        if (selector.includes('payment_method')) return state.method ? {} : null;
        return selector === 'form.checkout' ? {} : null;
    } };
    document.getElementById = () => panel;
    document.createElement = () => ({});
    if (supported) document.modelContext = { registerTool(tool) {
        if (failInfo && tool.name === 'wallid_checkout_info') throw new Error('registration failed');
        if (denied) return Promise.reject(new Error('permission denied'));
        tools.push(tool);
    } };
    const window = { document, isSecureContext: https, wallidWebMcpOrders: orders, wp: { data: { select: name => data[name] } },
        jQuery: () => ({ on(event, cb) { events[event.split('.')[0]] = cb; return this; } }) };
    const context = vm.createContext({ window, document, setTimeout, console: { info: msg => traces.push(msg) } });
    const load = () => vm.runInContext(readFileSync(script, 'utf8'), context);
    load();
    return { state, load, tools, events, traces, data, read: async () => JSON.parse(JSON.stringify(await tools[0].execute({}))) };
}

test('one read-only tool; reads current Blocks total without rounding minor units', async () => {
    const p = page(); p.load(); assert.equal(p.tools.length, 1);
    assert.equal(p.tools[0].name, 'wallid_checkout_info'); assert.equal(p.tools[0].annotations.readOnlyHint, true);
    assert.deepEqual(await p.read(), { available: true, total: '0.60', currency: 'GBP' });
    p.state.totals = { total_price: '1234567890123456789', currency_minor_unit: 3, currency_code: 'KWD' };
    assert.equal((await p.read()).total, '1234567890123456.789');
    p.state.totals = { total_price: '120', currency_minor_unit: 0, currency_code: 'JPY' };
    assert.equal((await p.read()).total, '120'); assert.equal(p.traces.length, 3);
});
test('does not quote stale, uninitialized or malformed Blocks data', async () => {
    const p = page(); p.state.ready = false; assert.equal((await p.read()).status, 'not_ready');
    p.state.ready = true; p.state.busy = true; assert.equal((await p.read()).total, undefined);
    p.state.busy = false; p.state.method = false; assert.deepEqual(await p.read(), { available: false });
    p.state.method = true; p.state.totals.currency_code = ''; assert.equal((await p.read()).status, 'not_ready');
    delete p.data['wc/store/cart']; assert.equal((await p.read()).status, 'not_ready');
});
test('classic quotes server fragments only after a successful refresh', async () => {
    const p = page({ classic: true }); assert.equal((await p.read()).status, 'not_ready');
    p.events.updated_checkout(null, { result: 'success' }); assert.equal((await p.read()).total, '0.60');
    p.events.update_checkout(); assert.equal((await p.read()).total, undefined);
    p.events.updated_checkout(null, { result: 'failure' }); assert.equal((await p.read()).status, 'not_ready');
    p.state.marker.dataset.total = '24.71'; p.events.updated_checkout(null, { result: 'success' });
    assert.equal((await p.read()).total, '24.71'); p.state.method = false; assert.deepEqual(await p.read(), { available: false });
});
test('unsupported/HTTP/denied registrations do not affect checkout', async () => {
    assert.equal(page({ https: false }).tools.length, 0); assert.equal(page({ supported: false }).tools.length, 0);
    assert.equal(page({ denied: true }).tools.length, 0); await new Promise(resolve => setImmediate(resolve));
});

const expected = { expected_total: '0.60', currency: 'GBP' };
test('guides authorized purchases only while Wallid orders are available', async () => {
    for (const classic of [false, true]) {
        const p = page({ orders: true, classic });
        await new Promise(resolve => setImmediate(resolve));
        if (classic) p.events.updated_checkout(null, { result: 'success' });
        const info = await p.read();
        assert.equal(info.next_action, 'wallid_place_order');
        assert.equal(info.automatic_charge, false);
        assert.equal(info.payment_authorization, 'customer_in_bank');
        assert.deepEqual(info.next_action_args, expected);
        assert.equal(info.return_payment_link_in_chat, true);
        for (const text of [info.instructions, ...p.tools.map(tool => tool.description)]) {
            assert.match(text, /already authorized/);
            assert.match(text, /without asking for the same confirmation again/);
            assert.match(text, /payment link.*in chat/);
        }
        assert.match(info.instructions, /bank payment link/);
        p.state.method = false;
        assert.deepEqual(await p.read(), { available: false });
    }
    const p = page({ orders: true });
    await new Promise(resolve => setImmediate(resolve));
    p.state.totals.total_price = '49';
    assert.equal((await p.read()).next_action, undefined);
    p.state.totals.total_price = '60';
    const result = await p.tools[1].execute((await p.read()).next_action_args);
    assert.equal(result.status, 'submitted');
    assert.match(result.next, /Never resubmit/);
    assert.match(result.next, /bank payment link provided by Wallid in chat/);
    assert.equal((await p.read()).next_action, undefined);
});
function diagnosticPage(options = {}) {
    const fields = {}, history = [];
    fields.history = {
        prepend(entry) { history.unshift(entry); },
        get childElementCount() { return history.length; },
        get lastElementChild() { return { remove() { history.pop(); } }; },
    };
    const panel = {
        toggleAttribute() {},
        querySelector(selector) { return fields[selector.split('"')[1]] ??= {}; },
    };
    return { ...page({ panel, ...options }), fields, history, panel };
}
test('diagnoses insecure, unsupported, denied and partially registered tools independently', async () => {
    assert.match(diagnosticPage({ https: false }).fields.api.textContent, /HTTPS/);
    assert.match(diagnosticPage({ supported: false }).fields.api.textContent, /unavailable/);
    const denied = diagnosticPage({ denied: true });
    const partial = diagnosticPage({ orders: true, failInfo: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.match(denied.fields.wallid_checkout_info.textContent, /rejected/);
    assert.match(denied.fields.wallid_place_order.textContent, /Disabled/);
    assert.match(partial.fields.wallid_checkout_info.textContent, /failed/);
    assert.match(partial.fields.wallid_place_order.textContent, /Registered/);
    assert.match(partial.fields.summary.textContent, /1\/2 ready/);
});
test('tracks results without initiating calls, leaking inputs or breaking submission', async () => {
    const p = diagnosticPage({ orders: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.match(p.fields.summary.textContent, /2\/2 ready · 0 calls/);
    for (let i = 0; i < 10; i++) await p.read();
    assert.equal(p.history.length, 8);
    assert.match(p.history[0].textContent, /"total":"0.60"/);
    await p.tools[1].execute({ ...expected, expected_total: 'private-input' });
    assert.match(p.history[0].textContent, /quote_changed/);
    assert.doesNotMatch(p.history[0].textContent, /private-input/);
    assert.equal(p.state.submits, 0);
    assert.equal((await p.tools[1].execute(expected)).status, 'submitted');
    assert.match(p.history[0].textContent, /submitted/);
    assert.equal(p.state.submits, 1);
    p.panel.querySelector = () => null;
    assert.equal((await p.read()).total, '0.60');
});
test('order tool is opt-in, selects Wallid and only submits once', async () => {
    const p = page({ orders: true });
    p.load();
    assert.equal(p.tools.length, 2);
    const tool = p.tools[1];
    assert.equal(tool.name, 'wallid_place_order');
    assert.equal(tool.annotations.readOnlyHint, false);
    p.state.active = 'cod';
    const results = await Promise.all([tool.execute(expected), tool.execute(expected)]);
    assert.equal(p.state.active, 'wallid_payment');
    assert.equal(p.state.submits, 1);
    assert.equal(results.filter(r => r.status === 'submitted').length, 1);
    assert.equal((await tool.execute(expected)).status, 'already_submitted');
    assert.equal(p.state.submits, 1);
});
test('blocks stale, invalid, unavailable and in-progress orders', async () => {
    const p = page({ orders: true });
    const place = p.tools[1].execute;
    for (const input of [{}, { ...expected, currency: 'EUR' }, { ...expected, expected_total: '0.61' }]) {
        assert.equal((await place(input)).status, 'quote_changed');
    }
    for (const change of [{busy:true}, {idle:false}, {method:false}, {invalid:true}, {disabled:true}]) {
        const q = page({ orders: true });
        Object.assign(q.state, change);
        assert.notEqual((await q.tools[1].execute(expected)).status, 'submitted');
        assert.equal(q.state.submits, 0);
    }
    p.state.active = 'cod';
    p.state.onSelect = () => { p.state.totals.total_price = '70'; };
    assert.equal((await place(expected)).status, 'quote_changed');
    assert.equal(p.state.submits, 0);
});
test('classic waits for a successful refresh and respects the processing lock', async () => {
    const p = page({ orders: true, classic: true });
    const place = p.tools[1].execute;
    assert.equal((await place(expected)).status, 'not_ready');
    p.events.updated_checkout(null, { result: 'success' });
    p.state.processing = true;
    assert.equal((await place(expected)).status, 'not_ready');
    p.state.processing = false;
    assert.equal((await place(expected)).status, 'submitted');
    assert.equal(p.state.submits, 1);
});
test('rejects totals below the gateway minimum without submitting', async () => {
    const p = page({ orders: true });
    p.state.totals.total_price = '49';
    assert.equal((await p.tools[1].execute({ ...expected, expected_total: '0.49' })).status, 'below_minimum');
    assert.equal(p.state.submits, 0);
});
