const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const script = require('node:path').join(__dirname, '../assets/js/wallid-webmcp.js');

function page({ classic = false, https = true, supported = true, denied = false } = {}) {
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
    const document = { body: {}, querySelector(selector) {
        if (selector === '.wp-block-woocommerce-checkout') return state.block ? {} : null;
        if (!classic) return null;
        if (selector.includes('data-wallid-quote')) return state.marker;
        if (selector.includes('payment_method')) return state.method ? {} : null;
        return selector === 'form.checkout' ? {} : null;
    } };
    if (supported) document.modelContext = { registerTool(tool) {
        if (denied) return Promise.reject(new Error('permission denied'));
        tools.push(tool);
    } };
    const window = { document, isSecureContext: https, wp: { data: { select: name => data[name] } },
        jQuery: () => ({ on(event, cb) { events[event.split('.')[0]] = cb; return this; } }) };
    const context = vm.createContext({ window, document, console: { info: msg => traces.push(msg) } });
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
