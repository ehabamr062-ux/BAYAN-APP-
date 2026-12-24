// Run: node mobile-lite/tests/device-gate.test.js
// Whole-program device approval gate: prime-before-paint, pending/rejected
// cover, instant approve/reject transitions, name form, offline cache rules,
// and integration wiring for Mobile Lite + Desktop (admin stays ungated).
'use strict';
const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

let passed = 0;
function check(name, fn) {
    return Promise.resolve().then(fn).then(() => {
        passed++;
        console.log('ok - ' + name);
    });
}

function makeClassList() {
    const set = new Set();
    return {
        add(c) { set.add(c); },
        remove(c) { set.delete(c); },
        toggle(c, force) {
            if (force === undefined) { set.has(c) ? set.delete(c) : set.add(c); }
            else if (force) set.add(c);
            else set.delete(c);
        },
        contains(c) { return set.has(c); }
    };
}

function makeEl(tag) {
    const el = {
        tagName: String(tag || 'div').toUpperCase(),
        id: '',
        className: '',
        textContent: '',
        value: '',
        type: '',
        placeholder: '',
        disabled: false,
        inert: false,
        dataset: {},
        style: {},
        children: [],
        parentNode: null,
        classList: makeClassList(),
        _attrs: {},
        _listeners: {},
        appendChild(child) {
            child.parentNode = el;
            el.children.push(child);
            return child;
        },
        remove() {
            if (el.parentNode) {
                const i = el.parentNode.children.indexOf(el);
                if (i >= 0) el.parentNode.children.splice(i, 1);
                el.parentNode = null;
            }
        },
        setAttribute(name, value) { el._attrs[name] = String(value); },
        getAttribute(name) { return Object.prototype.hasOwnProperty.call(el._attrs, name) ? el._attrs[name] : null; },
        removeAttribute(name) { delete el._attrs[name]; },
        addEventListener(type, cb) {
            if (!el._listeners[type]) el._listeners[type] = [];
            el._listeners[type].push(cb);
        },
        removeEventListener(type, cb) {
            if (el._listeners[type]) el._listeners[type] = el._listeners[type].filter((x) => x !== cb);
        },
        dispatch(type, event) {
            (el._listeners[type] || []).slice().forEach((cb) => cb(event || {}));
        },
        contains(node) {
            if (node === el) return true;
            return el.children.some((child) => child.contains && child.contains(node));
        },
        focus() { el._focused = true; }
    };
    let html = '';
    Object.defineProperty(el, 'innerHTML', {
        get() { return html; },
        set(value) {
            html = String(value || '');
            if (!html) el.children = [];
        }
    });
    return el;
}

function textOf(el) {
    return [el.textContent || ''].concat((el.children || []).map(textOf)).join(' ');
}

function findById(el, id) {
    if (!el) return null;
    if (el.id === id) return el;
    for (const child of el.children || []) {
        const found = findById(child, id);
        if (found) return found;
    }
    return null;
}

function makeSandbox(storageEntries, onLine) {
    const ls = new Map(Object.entries(storageEntries || {}));
    const body = makeEl('body');
    const app = makeEl('main');
    app.id = 'app';
    body.appendChild(app);
    const documentElement = makeEl('html');
    const head = makeEl('head');
    const docListeners = {};
    const document = {
        body,
        head,
        documentElement,
        activeElement: null,
        createElement: (tag) => makeEl(tag),
        getElementById(id) {
            return findById(head, id) || findById(body, id);
        },
        addEventListener(type, cb) {
            if (!docListeners[type]) docListeners[type] = [];
            docListeners[type].push(cb);
        },
        removeEventListener(type, cb) {
            if (docListeners[type]) docListeners[type] = docListeners[type].filter((x) => x !== cb);
        },
        dispatch(type, event) {
            (docListeners[type] || []).slice().forEach((cb) => cb(event));
        }
    };
    const sandbox = {
        console, Date, Math, JSON, Number, String, Boolean, Array, Object, RegExp, Promise,
        setTimeout, clearTimeout, setInterval, clearInterval,
        document,
        navigator: { onLine: onLine !== false },
        localStorage: {
            getItem: (k) => (ls.has(k) ? ls.get(k) : null),
            setItem: (k, v) => ls.set(k, String(v)),
            removeItem: (k) => ls.delete(k)
        },
        addEventListener() {},
        removeEventListener() {}
    };
    sandbox.window = sandbox;
    vm.runInNewContext(
        fs.readFileSync(path.join(__dirname, '../js/device-gate.js'), 'utf8'), sandbox);
    return { sandbox, ls, body, app, document, documentElement, head };
}

function cached(status, name) {
    return JSON.stringify({
        id: 'wh_device_test_mobile', name: name || 'موبايل عمرو', appType: 'mobile', status,
        permissions: { viewCostValue: true, withdraw: true }
    });
}

(async () => {
    await check('prime fails closed before paint for pending/unknown, not for approved/no-serial', () => {
        let env = makeSandbox({
            app_auth_serial: 'OWNER-123',
            bayan_warehouse_v1_device_mobile_id: 'wh_device_test_mobile',
            bayan_warehouse_v1_device_mobile_name: 'موبايل عمرو',
            'bayan_warehouse_v1_OWNER-123_device': cached('pending')
        });
        assert.strictEqual(env.sandbox.BayanDeviceGate.prime('mobile'), true);
        assert.strictEqual(env.documentElement.classList.contains('bayan-device-gate-pending'), true);
        assert.ok(env.document.getElementById('bayan-device-gate-prime-style'));

        env = makeSandbox({ app_auth_serial: 'OWNER-123' });
        assert.strictEqual(env.sandbox.BayanDeviceGate.prime('mobile'), true,
            'new/unknown device must not flash the program');

        env = makeSandbox({
            app_auth_serial: 'OWNER-123',
            bayan_warehouse_v1_device_mobile_id: 'wh_device_test_mobile',
            bayan_warehouse_v1_device_mobile_name: 'موبايل عمرو',
            'bayan_warehouse_v1_OWNER-123_device': cached('approved')
        });
        assert.strictEqual(env.sandbox.BayanDeviceGate.prime('mobile'), false,
            'previously approved device opens from saved session, including offline');

        env = makeSandbox({});
        assert.strictEqual(env.sandbox.BayanDeviceGate.prime('mobile'), false,
            'no serial keeps the serial-login screen reachable');
    });

    await check('pending covers whole app, names device, approval removes instantly, reject re-covers', async () => {
        const env = makeSandbox({
            app_auth_serial: 'OWNER-123',
            bayan_warehouse_v1_device_mobile_id: 'wh_device_test_mobile'
        });
        env.sandbox.BayanDeviceGate.prime('mobile');
        const saved = [];
        const gate = env.sandbox.BayanDeviceGate.create({
            appType: 'mobile',
            appName: 'بيان موبايل لايت',
            saveName: async (name) => { saved.push(name); return { ok: true }; }
        });

        assert.strictEqual(gate.update({
            serial: 'OWNER-123', deviceStatus: 'pending', deviceNeedsName: true,
            currentDevice: { name: 'موبايل', appType: 'mobile', status: 'pending' }
        }), true);
        assert.strictEqual(gate.isOpen(), true);
        assert.strictEqual(env.app.inert, true, 'background app is inert');
        assert.strictEqual(env.app.getAttribute('aria-hidden'), 'true');
        assert.strictEqual(env.body.classList.contains('bayan-device-gate-open'), true);
        const overlayText = textOf(gate.getOverlay());
        assert.ok(overlayText.includes('البرنامج كله مقفول'));
        assert.ok(overlayText.includes('الأجهزة المتصلة'));
        assert.ok(overlayText.includes('مستني الموافقة'));
        assert.ok(overlayText.includes('رجوع'), 'wrong-serial back button is on the gate');

        const input = env.document.getElementById('bayan-device-gate-name');
        assert.ok(input, 'first-time device name form is inside the whole-program gate');
        input.value = 'موبايل أبويا';
        // A routine state emit must not wipe the name being typed.
        gate.update({
            serial: 'OWNER-123', deviceStatus: 'pending', deviceNeedsName: true,
            currentDevice: { name: 'موبايل', appType: 'mobile', status: 'pending' }
        });
        assert.strictEqual(env.document.getElementById('bayan-device-gate-name').value, 'موبايل أبويا');
        input.dispatch('keydown', { key: 'Enter', preventDefault() {} });
        await new Promise((r) => setTimeout(r, 0));
        assert.deepStrictEqual(saved, ['موبايل أبويا']);

        // Keyboard shortcuts outside the gate are swallowed while locked.
        let prevented = false;
        env.document.dispatch('keydown', {
            key: 'F7', target: env.app,
            preventDefault() { prevented = true; },
            stopImmediatePropagation() {}
        });
        assert.strictEqual(prevented, true);

        assert.strictEqual(gate.update({
            serial: 'OWNER-123', deviceStatus: 'approved', deviceNeedsName: false,
            currentDevice: { name: 'موبايل أبويا', appType: 'mobile', status: 'approved' }
        }), false);
        assert.strictEqual(gate.isOpen(), false);
        assert.strictEqual(env.document.getElementById('bayan-app-device-gate'), null);
        assert.strictEqual(env.app.inert, false);
        assert.strictEqual(env.app.getAttribute('aria-hidden'), null);
        assert.strictEqual(env.documentElement.classList.contains('bayan-device-gate-pending'), false);

        // Stopping a working device re-covers the whole program immediately.
        assert.strictEqual(gate.update({
            serial: 'OWNER-123', deviceStatus: 'rejected', deviceNeedsName: false,
            currentDevice: { name: 'موبايل أبويا', appType: 'mobile', status: 'rejected' }
        }), true);
        assert.ok(textOf(gate.getOverlay()).includes('الجهاز ده موقوف'));
        assert.strictEqual(env.document.getElementById('bayan-device-gate-name'), null,
            'rejected device gets no entry form');
        assert.strictEqual(env.app.inert, true);
    });

    await check('offline new device stays gated; approved cache is the only offline pass', () => {
        const env = makeSandbox({ app_auth_serial: 'OWNER-123' }, false);
        const gate = env.sandbox.BayanDeviceGate.create({
            appType: 'desktop', appName: 'برنامج بيان على الكمبيوتر',
            saveName: async () => ({ ok: true })
        });
        assert.strictEqual(gate.showChecking('OWNER-123'), true);
        assert.ok(textOf(gate.getOverlay()).includes('أوفلاين'));
        assert.ok(textOf(gate.getOverlay()).includes('ما يقدرش يدخل'));
        assert.strictEqual(gate.update({
            serial: 'OWNER-123', deviceStatus: 'approved', deviceNeedsName: false,
            currentDevice: { name: 'كمبيوتر المحل', appType: 'desktop', status: 'approved' }
        }), false);
    });

    await check('mobile + desktop wiring gates whole program; admin remains ungated', () => {
        const root = path.join(__dirname, '../..');
        const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
        const mobileHtml = read('mobile-lite/index.html');
        const desktopHtml = read('index.html');
        const adminHtml = read('warehouse-admin.html');
        const mobileUi = read('mobile-lite/js/warehouse-ui.js');
        const desktopUi = read('js/modules/warehouse-desktop.js');
        const mobileApp = read('mobile-lite/js/mobile-app.js');
        const cloudSync = read('js/services/cloud-sync.js');

        assert.ok(mobileHtml.includes("BayanDeviceGate.prime('mobile')"));
        assert.ok(desktopHtml.includes("BayanDeviceGate.prime('desktop')"));
        assert.ok(!adminHtml.includes('device-gate.js'), 'admin must stay auto-approved');
        assert.ok(mobileUi.includes('updateAppDeviceGate(state)'));
        assert.ok(mobileUi.includes('startAppDeviceGateIfLoggedIn();'));
        assert.ok(desktopUi.includes('updateAppDeviceGate(st)'));
        assert.ok(desktopUi.includes('startSyncIfLoggedIn();'));
        assert.ok(!desktopUi.includes('setTimeout(function () { startSyncIfLoggedIn(); }, 600)'),
            'desktop must not wait 600ms before gating');
        assert.strictEqual((mobileApp.match(/onSerialChanged\(/g) || []).length, 2,
            'manual serial login and QR login both start the gate');
        assert.ok(cloudSync.includes('BayanDesktopWarehouse.startSyncIfLoggedIn(serial)'),
            'desktop serial completion starts the gate before app entry/reload');
    });

    console.log('\n' + passed + ' whole-program device gate tests passed');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
