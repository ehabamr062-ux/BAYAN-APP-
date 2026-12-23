// Run: node mobile-lite/tests/warehouse-sync.test.js
// 3-App End-to-End Integration Test:
//   - Standalone Owner Admin (role: 'admin', deviceTag: 'warehouse-admin')
//   - Bayan Mobile Lite (role: 'withdraw_only', deviceTag: 'mobile-lite')
//   - Bayan Desktop (role: 'withdraw_only', deviceTag: 'desktop')
'use strict';
const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

function createMockFirestore() {
    const store = new Map();
    const listeners = new Map();

    const docListeners = new Map();
    function notifyDoc(docPath) {
        const set = docListeners.get(docPath);
        if (!set) return;
        const has = store.has(docPath);
        const snap = { exists: has, id: docPath.split('/').pop(),
            data: () => (has ? JSON.parse(JSON.stringify(store.get(docPath))) : undefined) };
        set.forEach((cb) => cb(snap));
    }
    function notifyCol(colPath) {
        const set = listeners.get(colPath);
        const docs = [];
        for (const [k, v] of store.entries()) {
            if (k.startsWith(colPath + '/') && k.slice(colPath.length + 1).indexOf('/') === -1) {
                docs.push({ id: k.slice(colPath.length + 1), data: () => JSON.parse(JSON.stringify(v)) });
            }
        }
        const snap = { forEach: (cb) => docs.forEach(cb), empty: docs.length === 0 };
        if (set) set.forEach((cb) => cb(snap));
        for (const docPath of docListeners.keys()) {
            if (docPath.startsWith(colPath + '/')) notifyDoc(docPath);
        }
    }

    function docRef(docPath) {
        return {
            _path: docPath,
            collection(sub) { return colRef(docPath + '/' + sub); },
            async get() {
                const has = store.has(docPath);
                return { exists: has, data: () => (has ? JSON.parse(JSON.stringify(store.get(docPath))) : undefined) };
            },
            async set(data, opts) {
                const prev = opts && opts.merge && store.has(docPath) ? store.get(docPath) : {};
                store.set(docPath, Object.assign({}, prev, JSON.parse(JSON.stringify(data))));
                const idx = docPath.lastIndexOf('/');
                notifyCol(docPath.slice(0, idx));
            },
            onSnapshot(cb) {
                if (!docListeners.has(docPath)) docListeners.set(docPath, new Set());
                docListeners.get(docPath).add(cb);
                notifyDoc(docPath);
                return () => { docListeners.get(docPath).delete(cb); };
            }
        };
    }

    function colRef(colPath) {
        return {
            _path: colPath,
            doc(id) { return docRef(colPath + '/' + id); },
            limit() {
                return {
                    async get() {
                        const docs = [];
                        for (const [k] of store.entries()) {
                            if (k.startsWith(colPath + '/') && k.slice(colPath.length + 1).indexOf('/') === -1) {
                                docs.push(k);
                                break;
                            }
                        }
                        return { empty: docs.length === 0 };
                    }
                };
            },
            onSnapshot(cb) {
                if (!listeners.has(colPath)) listeners.set(colPath, new Set());
                listeners.get(colPath).add(cb);
                notifyCol(colPath);
                return () => { listeners.get(colPath).delete(cb); };
            }
        };
    }

    return {
        _store: store,
        _batchCommits: 0,
        collection(name) { return colRef(name); },
        batch() {
            const writes = [];
            const self = this;
            return {
                set(ref, data, opts) { writes.push({ path: ref._path, data: JSON.parse(JSON.stringify(data)), merge: Boolean(opts && opts.merge) }); },
                async commit() {
                    self._batchCommits++;
                    const touched = new Set();
                    for (const w of writes) {
                        const prev = w.merge && store.has(w.path) ? store.get(w.path) : {};
                        store.set(w.path, Object.assign({}, prev, w.data));
                        touched.add(w.path.slice(0, w.path.lastIndexOf('/')));
                    }
                    touched.forEach(notifyCol);
                }
            };
        },
        async runTransaction(fn) {
            const writes = [];
            const tx = {
                async get(ref) {
                    const has = store.has(ref._path);
                    return {
                        exists: has,
                        data: () => (has ? JSON.parse(JSON.stringify(store.get(ref._path))) : undefined)
                    };
                },
                set(ref, data, opts) {
                    writes.push({ path: ref._path, data: JSON.parse(JSON.stringify(data)), merge: Boolean(opts && opts.merge) });
                }
            };
            await fn(tx);
            const touchedCols = new Set();
            for (const w of writes) {
                const prev = w.merge && store.has(w.path) ? store.get(w.path) : {};
                store.set(w.path, Object.assign({}, prev, w.data));
                const idx = w.path.lastIndexOf('/');
                touchedCols.add(w.path.slice(0, idx));
            }
            touchedCols.forEach(notifyCol);
        }
    };
}

function createDeviceSandbox(name, role, sharedDb) {
    const ls = new Map();
    const sandbox = {
        console, Date, Math, JSON, Number, String, Boolean, Array, Object, RegExp, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
        navigator: { onLine: true },
        localStorage: {
            getItem: (k) => (ls.has(k) ? ls.get(k) : null),
            setItem: (k, v) => ls.set(k, String(v)),
            removeItem: (k) => ls.delete(k)
        },
        window: null
    };
    sandbox.window = sandbox;
    sandbox.addEventListener = () => {};

    const coreSrc = fs.readFileSync(path.join(__dirname, '../js/warehouse-core.js'), 'utf8');
    const syncSrc = fs.readFileSync(path.join(__dirname, '../js/warehouse-sync.js'), 'utf8');
    vm.runInNewContext(coreSrc, sandbox);
    vm.runInNewContext(syncSrc, sandbox);

    const conflicts = [];
    const client = sandbox.BayanWarehouseSync.createClient({
        getDb: () => sharedDb,
        getSerial: () => 'TEST-SERIAL-99',
        deviceTag: name,
        role: role,
        onConflict: (c) => conflicts.push(c)
    });

    return { sandbox, client, conflicts };
}

(async () => {
    const sharedDb = createMockFirestore();
    const admin = createDeviceSandbox('warehouse-admin', 'admin', sharedDb);
    const phone = createDeviceSandbox('mobile-lite', 'withdraw_only', sharedDb);
    const desktop = createDeviceSandbox('desktop', 'withdraw_only', sharedDb);

    admin.client.start('TEST-SERIAL-99');
    phone.client.start('TEST-SERIAL-99');
    desktop.client.start('TEST-SERIAL-99');
    const tick = () => new Promise((r) => setTimeout(r, 20));
    await tick();
    // New devices start pending and see no warehouse data until approved.
    assert.strictEqual(phone.client.getState().deviceStatus, 'pending');
    assert.strictEqual(desktop.client.getState().deviceStatus, 'pending');
    assert.strictEqual(phone.client.getState().items.length, 0);
    assert.strictEqual(admin.client.getState().deviceStatus, 'approved');
    const pendingDevices = admin.client.getState().devices.filter((d) => d.status === 'pending');
    assert.strictEqual(pendingDevices.length, 2);
    for (const d of pendingDevices) {
        assert.strictEqual((await admin.client.setDeviceStatus(d.id, 'approved')).ok, true);
    }
    await tick();
    assert.strictEqual(phone.client.getState().deviceStatus, 'approved');
    assert.strictEqual(desktop.client.getState().deviceStatus, 'approved');
    console.log('ok - new devices wait for admin approval before seeing warehouse data');

    // 1. Mobile & Desktop are strictly BLOCKED from adding/editing/deleting/in/adjust
    const phoneCreate = await phone.client.createItem({ name: 'محاولة غير مصرحة', quantity: 10 });
    assert.strictEqual(phoneCreate.ok, false);
    assert.strictEqual(phoneCreate.code, 'ADMIN_ONLY');

    const deskCreate = await desktop.client.createItem({ name: 'محاولة من الكمبيوتر', quantity: 10 });
    assert.strictEqual(deskCreate.ok, false);
    assert.strictEqual(deskCreate.code, 'ADMIN_ONLY');
    console.log('ok - mobile and desktop cannot add items (admin-only enforced)');

    // 2. Standalone Admin adds item -> appears immediately on BOTH Mobile & Desktop
    const addRes = await admin.client.createItem({
        name: 'مكرونة حوا',
        unit: 'كيس',
        quantity: 79,
        sellPrice: 25,
        costPrice: 20,
        photoData: 'data:image/jpeg;base64,/9j/FAKE',
        actor: 'صاحب المحل'
    });
    assert.strictEqual(addRes.ok, true);
    assert.strictEqual(addRes.synced, true);
    assert.strictEqual(phone.client.getState().items.length, 1);
    assert.strictEqual(desktop.client.getState().items.length, 1);
    assert.strictEqual(phone.client.getState().items[0].quantity, 79);
    assert.strictEqual(desktop.client.getState().items[0].photoData, 'data:image/jpeg;base64,/9j/FAKE');
    console.log('ok - item added in standalone admin appears immediately on mobile and desktop');

    const itemId = addRes.item.id;

    // 3. Mobile & Desktop are BLOCKED from edit, delete, in, and adjust on existing item
    assert.strictEqual((await phone.client.updateItem(itemId, { sellPrice: 999 }, 'كاشير')).code, 'ADMIN_ONLY');
    assert.strictEqual((await desktop.client.deleteItem(itemId, 'كاشير')).code, 'ADMIN_ONLY');
    assert.strictEqual((await phone.client.recordMovement({ itemId, type: 'in', quantity: 5, actor: 'كاشير' })).code, 'ADMIN_ONLY');
    assert.strictEqual((await desktop.client.recordMovement({ itemId, type: 'adjust', targetQuantity: 50, actor: 'كاشير' })).code, 'ADMIN_ONLY');
    assert.strictEqual(admin.client.getState().items[0].quantity, 79);
    console.log('ok - edit, delete, in, and stocktake adjust are blocked on mobile and desktop');

    // 4. Withdrawal from Mobile AND withdrawal from Desktop both update balance and appear in Admin live feed
    const mobOut = await phone.client.recordMovement({ itemId, type: 'out', quantity: 10, actor: 'أحمد', note: 'رف الموبايل' });
    assert.strictEqual(mobOut.ok, true);
    assert.strictEqual(admin.client.getState().items[0].quantity, 69);

    const deskOut = await desktop.client.recordMovement({ itemId, type: 'out', quantity: 9, actor: 'محمد', note: 'كاشير الكمبيوتر' });
    assert.strictEqual(deskOut.ok, true);
    assert.strictEqual(admin.client.getState().items[0].quantity, 60);
    assert.strictEqual(phone.client.getState().items[0].quantity, 60);

    const adminMovs = admin.client.getState().movements;
    assert.strictEqual(adminMovs[0].actor, 'محمد');
    assert.strictEqual(adminMovs[0].device, 'desktop');
    assert.strictEqual(adminMovs[1].actor, 'أحمد');
    assert.strictEqual(adminMovs[1].device, 'mobile-lite');
    console.log('ok - withdrawals from mobile and desktop deduct stock and appear live in admin dashboard');

    // 5. Over-withdraw rejected on mobile/desktop
    const badOut = await phone.client.recordMovement({ itemId, type: 'out', quantity: 100, actor: 'كريم' });
    assert.strictEqual(badOut.ok, false);
    assert.strictEqual(badOut.code, 'INSUFFICIENT_STOCK');
    assert.strictEqual(admin.client.getState().items[0].quantity, 60);
    console.log('ok - withdrawal exceeding balance is rejected cleanly');

    // 6. Offline withdrawal on Mobile + concurrent Admin IN restock -> both merge cleanly on reconnect
    phone.sandbox.navigator.onLine = false;
    const offlineOut = await phone.client.recordMovement({ itemId, type: 'out', quantity: 5, actor: 'سحب أوفلاين' });
    assert.strictEqual(offlineOut.ok, true);
    assert.strictEqual(offlineOut.synced, false);
    assert.strictEqual(phone.client.getState().pendingCount, 1);

    // Admin adds +20 IN while mobile is offline (60 + 20 = 80 in cloud)
    const adminIn = await admin.client.recordMovement({ itemId, type: 'in', quantity: 20, actor: 'صاحب المحل', note: 'توريد جديد' });
    assert.strictEqual(adminIn.ok, true);
    assert.strictEqual(admin.client.getState().items[0].quantity, 80);

    // Mobile comes back online -> flushes -5 -> final balance = 75 across all 3 apps!
    phone.sandbox.navigator.onLine = true;
    await phone.client.flushQueue();
    assert.strictEqual(phone.client.getState().pendingCount, 0);
    assert.strictEqual(admin.client.getState().items[0].quantity, 75);
    assert.strictEqual(phone.client.getState().items[0].quantity, 75);
    assert.strictEqual(desktop.client.getState().items[0].quantity, 75);
    console.log('ok - offline mobile withdrawal syncs with concurrent admin restock without data loss');

    // 7. Admin manual stocktake & delete tombstone propagate cleanly to Mobile & Desktop
    const adj = await admin.client.updateItem(itemId, { quantity: 70 }, 'صاحب المحل', 'جرد نهاية اليوم');
    assert.strictEqual(adj.ok, true);
    assert.strictEqual(adj.adjusted, true);
    assert.strictEqual(phone.client.getState().items[0].quantity, 70);
    assert.strictEqual(admin.client.getState().movements[0].type, 'adjust');

    const del = await admin.client.deleteItem(itemId, 'صاحب المحل');
    assert.strictEqual(del.ok, true);
    assert.strictEqual(phone.client.getState().items.length, 0);
    assert.strictEqual(desktop.client.getState().items.length, 0);
    assert.strictEqual(admin.client.getState().items.length, 0);
    console.log('ok - admin stocktake adjust and delete tombstone propagate cleanly to all apps');

    // 8. Shared «الصور» gallery: upload from phone appears in admin + desktop,
    //    upload from admin appears everywhere, delete from desktop removes everywhere
    admin.client.ensurePhotos();
    phone.client.ensurePhotos();
    desktop.client.ensurePhotos();
    const blockedPhoto = await phone.client.addPhoto({ photoData: 'data:image/jpeg;base64,PHONE' });
    assert.strictEqual(blockedPhoto.ok, false);
    assert.strictEqual(blockedPhoto.code, 'ADMIN_ONLY');

    const adminPhoto = await admin.client.addPhoto({ photoData: 'data:image/jpeg;base64,ADMIN' });
    assert.strictEqual(adminPhoto.ok, true);
    assert.strictEqual(phone.client.getState().photos.length, 1);
    assert.strictEqual(desktop.client.getState().photos.length, 1);
    assert.strictEqual(phone.client.getState().photos[0].device, 'warehouse-admin');

    const blockedDel = await desktop.client.deletePhoto(adminPhoto.photo.id);
    assert.strictEqual(blockedDel.ok, false);
    assert.strictEqual(phone.client.getState().photos.length, 1);

    const delPhoto = await admin.client.deletePhoto(adminPhoto.photo.id);
    assert.strictEqual(delPhoto.ok, true);
    assert.strictEqual(phone.client.getState().photos.length, 0);
    assert.strictEqual(desktop.client.getState().photos.length, 0);
    console.log('ok - photos upload/delete admin-only, mobile/desktop view read-only');

    // 9. Quick-add batch: many items in ONE batch commit, prices + duplicate skip,
    //    and mobile/desktop are blocked from batch-adding
    const blockedBatch = await phone.client.createItemsBatch([{ name: 'من الموبايل', quantity: 1, costPrice: 5 }]);
    assert.strictEqual(blockedBatch.ok, false);
    assert.strictEqual(blockedBatch.code, 'ADMIN_ONLY');

    const commitsBefore = sharedDb._batchCommits;
    const quick = await admin.client.createItemsBatch([
        { name: 'مكرونة حوا', quantity: 79, costPrice: 18, wholesalePrice: 21, retailPrice: 25, photoData: 'data:image/jpeg;base64,PASTA' },
        { name: 'أرز الساعة', quantity: 0, costPrice: 30 },
        { name: 'مكرونة حوا', quantity: 5, costPrice: 18 }
    ], 'صاحب المحل');
    assert.strictEqual(quick.ok, true);
    assert.strictEqual(quick.added, 2);
    assert.strictEqual(quick.skipped.length, 1);
    assert.strictEqual(sharedDb._batchCommits, commitsBefore + 1);
    const pasta = phone.client.getState().items.find((i) => i.name === 'مكرونة حوا');
    assert.ok(pasta);
    assert.strictEqual(pasta.quantity, 79);
    assert.strictEqual(pasta.costPrice, 18);
    assert.strictEqual(pasta.wholesalePrice, 21);
    assert.strictEqual(pasta.retailPrice, 25);
    assert.strictEqual(pasta.sellPrice, 25);
    assert.ok(pasta.photoData);
    assert.ok(desktop.client.getState().items.find((i) => i.name === 'أرز الساعة'));
    console.log('ok - quick-add batch creates items+prices+photo in one commit and syncs to mobile/desktop');

    // 10. Bulk price adjustment by percent in one batch + barcode search + CSV parse
    const bulk = await admin.client.bulkAdjustPrices(10);
    assert.strictEqual(bulk.ok, true);
    const pasta2 = phone.client.getState().items.find((i) => i.name === 'مكرونة حوا');
    assert.strictEqual(pasta2.costPrice, 19.8);
    assert.strictEqual(pasta2.retailPrice, 27.5);
    assert.strictEqual(pasta2.quantity, 79);

    const core = admin.sandbox.BayanWarehouseCore;
    const csvRows = core.parseQuickCsv('اسم الصنف,الكمية,سعر التكلفة,سعر الجملة,سعر القطاعي,الباركود\nسكر,50,30,33,36,6221001\nزيت,20,60,,70,6221002');
    assert.strictEqual(csvRows.length, 2);
    assert.strictEqual(csvRows[0].name, 'سكر');
    assert.strictEqual(csvRows[0].barcode, '6221001');
    assert.strictEqual(csvRows[1].wholesalePrice, '');
    const foundByBarcode = core.searchItems(
        [{ name: 'سكر', barcode: '6221001', quantity: 5, unit: 'قطعة' }], '6221001', 'alpha', 'all');
    assert.strictEqual(foundByBarcode.length, 1);
    assert.ok(core.itemsToCsv(phone.client.getState().items).includes('مكرونة حوا'));
    console.log('ok - bulk prices, CSV import parse, barcode search and Excel export');

        // 11. Cost-value privacy: global hide wins everywhere; per-device hide is narrower
    assert.strictEqual(phone.client.getState().canViewCostValue, true);
    assert.strictEqual((await phone.client.setShowCostValue(false)).code, 'ADMIN_ONLY');
    assert.strictEqual((await admin.client.setShowCostValue(false)).ok, true);
    await tick();
    assert.strictEqual(admin.client.getState().canViewCostValue, false);
    assert.strictEqual(phone.client.getState().canViewCostValue, false);
    assert.strictEqual(desktop.client.getState().canViewCostValue, false);
    assert.strictEqual((await admin.client.setShowCostValue(true)).ok, true);
    await tick();
    const phoneDevice = admin.client.getState().devices.find((d) => d.appType === 'mobile');
    assert.strictEqual((await admin.client.setDevicePermissions(phoneDevice.id, { viewCostValue: false })).ok, true);
    await tick();
    assert.strictEqual(phone.client.getState().canViewCostValue, false);
    assert.strictEqual(desktop.client.getState().canViewCostValue, true);
    await admin.client.setDevicePermissions(phoneDevice.id, { viewCostValue: true });
    await tick();
    console.log('ok - cost value global hide and per-device hide apply on all apps');

    // 12. Withdraw permission + reject device
    const pastaNow = phone.client.getState().items.find((i) => i.name === 'مكرونة حوا');
    await admin.client.setDevicePermissions(phoneDevice.id, { withdraw: false });
    await tick();
    assert.strictEqual(phone.client.getState().canWithdraw, false);
    const blockedOut = await phone.client.recordMovement({ itemId: pastaNow.id, type: 'out', quantity: 1, actor: 'أحمد' });
    assert.strictEqual(blockedOut.ok, false);
    assert.strictEqual(blockedOut.code, 'WITHDRAW_FORBIDDEN');
    await admin.client.setDevicePermissions(phoneDevice.id, { withdraw: true });
    await tick();
    const deskDevice = admin.client.getState().devices.find((d) => d.appType === 'desktop');
    await admin.client.setDeviceStatus(deskDevice.id, 'rejected');
    await tick();
    assert.strictEqual(desktop.client.getState().deviceStatus, 'rejected');
    assert.strictEqual(desktop.client.getState().items.length, 0);
    await admin.client.setDeviceStatus(deskDevice.id, 'approved');
    await tick();
    assert.strictEqual(desktop.client.getState().deviceStatus, 'approved');
    assert.ok(desktop.client.getState().items.length > 0);
    console.log('ok - withdraw permission and device reject/approve are enforced');

    // 13. Cost-value switch stays live: a settings/device change made
    // while a device was backgrounded is picked up by the foreground
    // refresh, and heartbeat-only writes do not re-emit state.
    await admin.client.setShowCostValue(false);
    await tick();
    assert.strictEqual(phone.client.getState().canViewCostValue, false);
    // Simulate the phone missing the live event: flip the doc directly
    // in the store without notifying listeners, then foreground-refresh.
    const settingsPath = 'users/TEST-SERIAL-99/warehouse_settings/config';
    sharedDb._store.set(settingsPath, Object.assign({}, sharedDb._store.get(settingsPath), { showCostValue: true }));
    assert.strictEqual(phone.client.getState().canViewCostValue, false, 'stale until refresh');
    await phone.client.refreshSettingsAndDevice();
    assert.strictEqual(phone.client.getState().canViewCostValue, true, 'foreground refresh applies the switch immediately');
    const phoneId = admin.client.getState().devices.find((d) => d.appType === 'mobile').id;
    const devicePath = 'users/TEST-SERIAL-99/warehouse_devices/' + phoneId;
    const devDoc = sharedDb._store.get(devicePath);
    sharedDb._store.set(devicePath, Object.assign({}, devDoc, {
        permissions: Object.assign({}, devDoc.permissions, { viewCostValue: false })
    }));
    await phone.client.refreshSettingsAndDevice();
    assert.strictEqual(phone.client.getState().canViewCostValue, false, 'per-device permission refresh applies immediately');
    await admin.client.setDevicePermissions(phoneId, { viewCostValue: true });
    await tick();
    assert.strictEqual(phone.client.getState().canViewCostValue, true);
    console.log('ok - cost-value switch and per-device permission refresh live on foreground return');

    console.log('\n13 three-app warehouse integration tests passed');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
