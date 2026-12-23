// Run: node mobile-lite/tests/warehouse-admin-gate.test.js
// Verifies:
// 1. Standalone warehouse-admin.js hides ALL data and admin controls before valid Serial + PIN.
// 2. First-time PIN setup, wrong PIN rejection, valid PIN unlock, and lockAdmin() wiping DOM.
// 3. Mobile Lite (warehouse-ui.js) and Desktop (warehouse-desktop.js) contain ONLY view/withdraw UI
//    and ZERO add/edit/delete/in/adjust admin buttons.
'use strict';
const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function makeEl(id) {
    return {
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        style: { display: '' },
        className: '',
        classList: {
            _s: new Set(),
            add(c) { this._s.add(c); },
            remove(c) { this._s.delete(c); },
            toggle(c, f) {
                if (f === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); }
                else if (f) this._s.add(c);
                else this._s.delete(c);
            },
            contains(c) { return this._s.has(c); }
        },
        querySelector() { return null; },
        appendChild() {},
        insertAdjacentHTML(_pos, chunk) { this.innerHTML += chunk; },
        focus() {},
        replaceWith() {}
    };
}

function createMockDbWithSerial(validSerial) {
    const store = new Map([[`users/${validSerial}`, { serial: validSerial }]]);
    const docRef = (p) => ({
        _path: p,
        collection: (sub) => colRef(p + '/' + sub),
        async get() {
            const has = store.has(p);
            return { exists: has, data: () => (has ? JSON.parse(JSON.stringify(store.get(p))) : undefined) };
        },
        async set(data, opts) {
            const prev = opts && opts.merge && store.has(p) ? store.get(p) : {};
            store.set(p, Object.assign({}, prev, JSON.parse(JSON.stringify(data))));
        }
    });
    const colRef = (p) => ({
        _path: p,
        doc: (id) => docRef(p + '/' + id),
        limit: () => ({ async get() { return { empty: true }; } }),
        onSnapshot(cb) {
            cb({ forEach() {} });
            return () => {};
        }
    });
    return {
        _store: store,
        collection: (n) => colRef(n),
        async runTransaction(fn) {
            const writes = [];
            await fn({
                async get(ref) {
                    const has = store.has(ref._path);
                    return { exists: has, data: () => (has ? JSON.parse(JSON.stringify(store.get(ref._path))) : undefined) };
                },
                set(ref, data, opts) { writes.push({ p: ref._path, data, merge: Boolean(opts && opts.merge) }); }
            });
            for (const w of writes) {
                const prev = w.merge && store.has(w.p) ? store.get(w.p) : {};
                store.set(w.p, Object.assign({}, prev, JSON.parse(JSON.stringify(w.data))));
            }
        }
    };
}

(async () => {
    // ---------------- Part A: Standalone Admin PIN Gate ----------------
    const els = {};
    const ls = new Map();
    const mockDb = createMockDbWithSerial('OWNER-123');
    const doc = {
        getElementById(id) { if (!els[id]) els[id] = makeEl(id); return els[id]; },
        querySelector() { return null; },
        createElement() { return makeEl('tmp'); },
        addEventListener() {},
        body: { insertAdjacentHTML() {}, classList: makeEl('body').classList }
    };
    const ctx = {
        console, Date, Math, JSON, Number, String, Boolean, Array, Object, RegExp, Promise, setTimeout, clearTimeout,
        TextEncoder,
        crypto: crypto.webcrypto,
        document: doc,
        navigator: { onLine: true },
        location: { protocol: 'http:' },
        localStorage: {
            getItem: (k) => (ls.has(k) ? ls.get(k) : null),
            setItem: (k, v) => ls.set(k, String(v)),
            removeItem: (k) => ls.delete(k)
        },
        addEventListener() {},
        __WA_TEST_DB: () => mockDb
    };
    ctx.window = ctx;

    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/warehouse-core.js'), 'utf8'), ctx);
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/warehouse-sync.js'), 'utf8'), ctx);
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../js/modules/warehouse-admin.js'), 'utf8'), ctx);

    const admin = ctx.BayanWarehouseAdmin;

    // 1. Before PIN auth: locked & admin shell is completely empty
    assert.strictEqual(admin.isUnlocked(), false);
    assert.strictEqual(doc.getElementById('wa-app-shell').innerHTML, '');
    console.log('ok - admin dashboard stays locked and hides all data/controls before PIN');

    // 2. First-time setup prompts confirmation and rejects mismatch
    doc.getElementById('wa-login-serial').value = 'OWNER-123';
    doc.getElementById('wa-login-pin').value = '4321';
    await admin.submitAuth(); // enters setup_pin step
    assert.strictEqual(admin.isUnlocked(), false);
    assert.strictEqual(doc.getElementById('wa-login-pin-confirm-wrap').style.display, 'flex');

    doc.getElementById('wa-login-pin-confirm').value = '9999';
    await admin.submitAuth(); // mismatch
    assert.strictEqual(admin.isUnlocked(), false);
    assert.ok(doc.getElementById('wa-auth-error').textContent.includes('مش مطابق'));

    // Matching confirm unlocks & renders admin tools
    doc.getElementById('wa-login-pin-confirm').value = '4321';
    await admin.submitAuth();
    assert.strictEqual(admin.isUnlocked(), true);
    assert.ok(doc.getElementById('wa-app-shell').innerHTML.includes('صنف جديد'));
    assert.ok(doc.getElementById('wa-app-shell').innerHTML.includes('تغيير PIN'));
    console.log('ok - first-time PIN setup validates confirmation and unlocks admin tools');

    // 3. Locking wipes shell DOM; wrong PIN is rejected; right PIN unlocks again
    admin.lockAdmin();
    assert.strictEqual(admin.isUnlocked(), false);
    assert.strictEqual(doc.getElementById('wa-app-shell').innerHTML, '');

    doc.getElementById('wa-login-serial').value = 'OWNER-123';
    doc.getElementById('wa-login-pin').value = '1111';
    await admin.submitAuth();
    assert.strictEqual(admin.isUnlocked(), false);
    assert.strictEqual(doc.getElementById('wa-app-shell').innerHTML, '');
    assert.ok(doc.getElementById('wa-auth-error').textContent.includes('غير صحيح'));

    doc.getElementById('wa-login-pin').value = '4321';
    await admin.submitAuth();
    assert.strictEqual(admin.isUnlocked(), true);
    assert.ok(doc.getElementById('wa-app-shell').innerHTML.includes('لوحة تحكم مخزني'));
    console.log('ok - wrong PIN keeps admin locked & empty, correct PIN unlocks cleanly');

    // ---------------- Part B: Mobile Lite & Desktop are View/Withdraw ONLY ----------------
    function verifyWithdrawOnlyUI(scriptRelPath, globalName, containerId) {
        const uEls = {};
        let bodyHtml = '';
        let overlayMounted = false;
        const appType = scriptRelPath.includes('desktop') ? 'desktop' : 'mobile';
        const deviceId = 'wh_device_test_' + appType;
        const uLs = new Map([
            ['app_auth_serial', 'OWNER-123'],
            ['bayan_warehouse_v1_device_' + appType + '_id', deviceId],
            ['bayan_warehouse_v1_device_' + appType + '_name', 'جهاز تجريبي'],
            ['bayan_warehouse_v1_OWNER-123_device', JSON.stringify({
                id: deviceId, name: 'جهاز تجريبي', appType, status: 'approved',
                permissions: { viewCostValue: true, withdraw: true },
                firstSeenAt: '2026-12-23T10:00:00.000Z', lastSeenAt: '2026-12-23T10:00:00.000Z'
            })]
        ]);
        const uDoc = {
            getElementById(id) {
                if (id === 'desktop-warehouse-workspace' && !overlayMounted) return null;
                if (!uEls[id]) uEls[id] = makeEl(id);
                return uEls[id];
            },
            querySelector() { return null; },
            createElement() { return makeEl('tmp'); },
            addEventListener() {},
            body: {
                insertAdjacentHTML(_p, h) {
                    bodyHtml += h;
                    if (h.includes('desktop-warehouse-workspace')) overlayMounted = true;
                },
                classList: makeEl('body').classList
            }
        };
        const uCtx = {
            console, Date, Math, JSON, Number, String, Boolean, Array, Object, RegExp, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
            document: uDoc, navigator: { onLine: false },
            localStorage: { getItem: k => uLs.has(k) ? uLs.get(k) : null, setItem: (k, v) => uLs.set(k, String(v)), removeItem: k => uLs.delete(k) },
            showToast() {}, scrollTo() {}, addEventListener() {},
            MobileState: { serial: 'OWNER-123' }, getMobileFirestoreDb: () => null
        };
        uCtx.window = uCtx;
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/warehouse-core.js'), 'utf8'), uCtx);
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/warehouse-sync.js'), 'utf8'), uCtx);
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, scriptRelPath), 'utf8'), uCtx);

        const ui = uCtx[globalName];
        if (globalName === 'BayanWarehouseUI') {
            ui.switchMainTab('warehouse');
        } else {
            ui.open();
        }
        const combinedHtml = bodyHtml + '\n' + uEls[containerId].innerHTML;
        assert.strictEqual(ui.getClient().getRole(), 'withdraw_only');
        assert.strictEqual(typeof ui.openItemModal, 'undefined', 'must not expose add/edit item modal');
        assert.strictEqual(typeof ui.confirmDeleteItem, 'undefined', 'must not expose delete item');
        assert.ok(!combinedHtml.includes('صنف جديد'), 'must not render add item button');
        assert.ok(!combinedHtml.includes('لوحة التحكم'), 'must not render admin dashboard tab');
        assert.ok(!combinedHtml.includes('تغيير PIN'), 'must not render PIN admin chrome');
        assert.ok(combinedHtml.includes('الأصناف والسحب'), 'must render view & withdraw tab');
        console.log('ok - ' + globalName + ' is strictly view & withdraw only');
    }

    verifyWithdrawOnlyUI('../js/warehouse-ui.js', 'BayanWarehouseUI', 'mobile-warehouse-view');
    verifyWithdrawOnlyUI('../../js/modules/warehouse-desktop.js', 'BayanDesktopWarehouse', 'dwh-body');

    console.log('\n5 PIN gate & withdraw-only UI tests passed');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
