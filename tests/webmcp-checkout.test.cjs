const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const script = require('node:path').join(__dirname, '../assets/js/wallid-webmcp.js');

function page({ classic = false, https = true, supported = true, denied = false, orders = false, failInfo = false } = {}) {
    const tools = [], events = {};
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
    const button = { before() {}, matches: () => state.disabled, click() { state.submits++; } };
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
    const billing = {email:'test@example.com', first_name:'Test', last_name:'Test', address_1:'Street', city:'London', country:'GB'};
    const items = [{id:61,quantity:1}];
    state.billing = billing;
    data['wc/store/cart'].getCartData = () => ({items,billingAddress:billing});
    document.getElementById = id => ({value:billing[id.replace(/^billing[_-]/,'')]});

    document.createElement = () => ({setAttribute(){},append(){}});
    if (supported) document.modelContext = { registerTool(tool) {
        if (failInfo && tool.name === 'wallid_checkout_info') throw new Error('registration failed');
        if (denied) return Promise.reject(new Error('permission denied'));
        tools.push(tool);
    } };
    const window = { document, isSecureContext: https, wallidWebMcpOrders: orders, wp: { data: { select: name => data[name] } },
        jQuery: () => ({ on(event, cb) { events[event.split('.')[0]] = cb; return this; } }) };
    state.requests = [];
    Object.assign(window, {crypto:require('node:crypto').webcrypto,location:{origin:'https://store'},
        wallidUcp:{endpoint:'https://store/checkout-sessions',items,payOrigin:'https://pay.wallid.co'},
        atob,btoa,sessionStorage:{getItem(k){return this[k];},setItem(k,v){this[k]=v;}},
        fetch:async(url,options)=>{
            if(url.pathname.endsWith('/banks'))return {ok:true,json:async()=>({data:[{id:'natwest-sandbox',name:'NatWest'}]})};
            if(url.pathname.endsWith('/pay/auth')){
                state.auth=(state.auth||0)+1;
                const body=JSON.parse(options.body);
                assert.equal(body.bankId,'natwest-sandbox');
                assert.equal(body.paymentId,'test');
                assert.equal(new URL(body.callbackUrl).pathname,'/bank/natwest-sandbox/status');
                return {ok:true,json:async()=>({bankUrl:state.target||'https://api.sandbox.natwest.com/authorize?request=test'})};
            }
            state.requests.push([url.pathname,options.method]);
            assert.equal(options.credentials,'omit');
            const create=url.pathname==='/checkout-sessions';
            if(state.lost && url.pathname.endsWith('/complete')) throw Error();
            return {ok:true,json:async()=>({ucp:{status:'success'},id:'session',currency:'GBP',
                status:create?'ready_for_complete':'requires_escalation',
                totals:[{type:'total',amount:state.amount??60}],line_items:[{item:{id:'61'},quantity:1}],
                continue_url:state.url||'https://pay.wallid.co?data='+btoa(JSON.stringify({paymentId:'test'}))})};
        }});
    const context = vm.createContext({ URL, AbortSignal, TextEncoder, window, document, setTimeout });
    const load = () => vm.runInContext(readFileSync(script, 'utf8'), context);
    load();
    return { state, load, tools, events, data, read: async () => JSON.parse(JSON.stringify(await tools[0].execute({}))) };
}

test('one read-only tool; reads current Blocks total without rounding minor units', async () => {
    const p = page(); p.load(); assert.equal(p.tools.length, 1);
    assert.equal(p.tools[0].name, 'wallid_checkout_info'); assert.equal(p.tools[0].annotations.readOnlyHint, true);
    assert.deepEqual(await p.read(), { available: true, total: '0.60', currency: 'GBP' });
    p.state.totals = { total_price: '1234567890123456789', currency_minor_unit: 3, currency_code: 'KWD' };
    assert.equal((await p.read()).total, '1234567890123456.789');
    p.state.totals = { total_price: '120', currency_minor_unit: 0, currency_code: 'JPY' };
    assert.equal((await p.read()).total, '120');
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

const expected = { bank_id:'natwest-sandbox', expected_total: '0.60', currency: 'GBP' };
test('guides authorized purchases only while Wallid orders are available', async () => {
    for (const classic of [false, true]) {
        const p = page({ orders: true, classic });
        await new Promise(resolve => setImmediate(resolve));
        if (classic) p.events.updated_checkout(null, { result: 'success' });
        const info = await p.read();
        assert.equal(info.next_action, 'wallid_place_order');
        assert.equal(info.automatic_charge, false);
        assert.equal(info.payment_authorization, 'customer_in_bank');
        assert.deepEqual({...info.next_action_args,bank_id:info.banks[0].id}, expected);
        assert.equal(info.return_payment_link_in_chat, true);
        for (const text of [info.instructions, ...p.tools.map(tool => tool.description)]) {
            assert.match(text, /already authorized/);
            assert.match(text, /without asking for the same confirmation again/);
            assert.match(text, /payment link.*in chat/);
        }
        assert.match(info.instructions, /payment_url/);
        p.state.method = false;
        assert.deepEqual(await p.read(), { available: false });
    }
    const p = page({ orders: true });
    await new Promise(resolve => setImmediate(resolve));
    p.state.totals.total_price = '49';
    assert.equal((await p.read()).next_action, undefined);
    p.state.totals.total_price = '60';
    const result = await p.tools[1].execute({... (await p.read()).next_action_args, bank_id:expected.bank_id});
    assert.equal(result.status, 'payment_required');
    assert.match(result.next, /Never resubmit/);
    assert.match(result.next, /payment_url in chat/);
    assert.equal((await p.read()).next_action, undefined);
});
test('a rejected registration never advertises an order action', async () => {
    const p = page({orders:true, denied:true});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(p.tools.length, 0);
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
    assert.equal(p.state.submits, 0);
    assert.equal(results.filter(r => r.status === 'payment_required').length, 1);
    assert.equal((await tool.execute(expected)).status, 'payment_required');
    assert.equal(p.state.submits, 0);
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
        assert.notEqual((await q.tools[1].execute(expected)).status, 'payment_required');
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
    assert.equal((await place(expected)).status, 'payment_required');
    assert.equal(p.state.submits, 0);
});
test('rejects totals below the gateway minimum without submitting', async () => {
    const p = page({ orders: true });
    p.state.totals.total_price = '49';
    assert.equal((await p.tools[1].execute({ ...expected, expected_total: '0.49' })).status, 'below_minimum');
    assert.equal(p.state.submits, 0);
});

test('UCP returns a direct link once without browser checkout, even after response loss', async () => {
    const p = page({orders:true});
    p.state.lost=true;
    const tool=p.tools[1];
    const result=await tool.execute(expected);
    assert.equal(result.payment_url,'https://api.sandbox.natwest.com/authorize?request=test');
    assert.equal((await tool.execute(expected)).payment_url,result.payment_url);
    assert.equal((await p.read()).payment_url,undefined);
    assert.equal((await tool.execute({...expected,bank_id:'other'})).payment_url,undefined);
    assert.deepEqual(p.state.requests.map(r=>r[1]),['POST','POST','GET']);
    assert.equal(p.state.submits,0);
});
test('missing address, price change and wrong host never result in a payment link', async () => {
    const p=page({orders:true});
    p.state.billing.address_1='';
    assert.equal((await p.tools[1].execute(expected)).status,'customer_input_required');
    assert.equal(p.state.requests.length,0);
    p.state.billing.address_1='Test';p.state.amount=80;
    assert.equal((await p.tools[1].execute(expected)).status,'quote_changed');
    assert.equal(p.state.requests.length,1);
    p.state.amount=60;p.state.url='https://other.invalid/?data=abc';
    assert.equal((await p.tools[1].execute(expected)).status,'check_order');
    assert.equal(p.state.submits,0);
});

test('bank must be selected before creating a checkout and only one auth request is made',async()=>{
    const p=page({orders:true});
    const tool=p.tools[1];
    await new Promise(resolve=>setImmediate(resolve));
    const info=await p.read();
    assert.equal((await tool.execute(info.next_action_args)).status,'bank_required');
    assert.equal((await tool.execute({...expected,bank_id:'unknown'})).status,'bank_required');
    assert.equal(p.state.requests.length,0);
    p.state.target='https://invalid.example/authorize';
    assert.equal((await tool.execute(expected)).status,'check_order');
    assert.equal((await tool.execute(expected)).payment_url,undefined);
    assert.equal(p.state.auth,1);
});

test('untrusted payment links cannot reach the checkout result', async () => {
    const invalid = ['http://bank.example/login', 'javascript:void(0)', 'data:text/plain,abc',
        'https://user@bank.example/auth', 'https://bank.example:8443/path',
        'https://pay.wallid.co/', 'https://localhost/', 'https://127.0.0.1/'];
    for (const target of invalid) {
        const p = page({orders:true});
        p.state.target = target;
        const response = await p.tools[1].execute(expected);
        assert.equal(response.status, 'check_order');
        assert.equal(response.payment_url, undefined);
        assert.equal(p.state.auth, 1);
        assert.equal(p.state.submits, 0);
    }
});

test('generated nonmatching totals cannot start an order or authorize a bank', async () => {
    for (let delta = 1; delta <= 50; delta++) {
        const p = page({orders:true});
        p.state.amount = 60 + (delta % 2 ? delta : -delta);
        const response = await p.tools[1].execute(expected);
        assert.equal(response.status, 'quote_changed');
        assert.deepEqual(p.state.requests, [['/checkout-sessions','POST']]);
        assert.equal(p.state.auth, undefined);
    }
});

test('unrelated continuation URLs and bad payment data never reach the bank', async () => {
    for (const url of ['https://other.example/?data=abc', 'https://pay.wallid.co/?data=bad',
        'https://pay.wallid.co/other?data=abc','http://pay.wallid.co/?data=abc']) {
        const p = page({orders:true});
        p.state.url = url;
        assert.equal((await p.tools[1].execute(expected)).payment_url, undefined);
        assert.equal(p.state.auth, undefined);
        assert.equal(p.state.requests.filter(([path])=>path.endsWith('/complete')).length, 1);
    }
});
