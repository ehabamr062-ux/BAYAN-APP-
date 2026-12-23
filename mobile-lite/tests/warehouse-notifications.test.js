// Run: node mobile-lite/tests/warehouse-notifications.test.js
'use strict';
const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

function createMockFirestore() {
    const store = new Map();
    const listeners = new Map();
    const docListeners = new Map();
    const clone = (v) => JSON.parse(JSON.stringify(v));
    function notifyDoc(docPath) {
        const set = docListeners.get(docPath);
        if (!set) return;
        const has = store.has(docPath);
        const snap = { exists: has, id: docPath.split('/').pop(),
            data: () => (has ? clone(store.get(docPath)) : undefined) };
        set.forEach((cb) => cb(snap));
    }
    function notifyCol(colPath) {
        const docs = [];
        for (const [k, v] of store.entries()) {
            if (k.startsWith(colPath + '/') && k.slice(colPath.length + 1).indexOf('/') === -1) {
                docs.push({ id: k.slice(colPath.length + 1), data: () => clone(v) });
            }
        }
        const snap = { forEach: (cb) => docs.forEach(cb), empty: docs.length === 0 };
        const set = listeners.get(colPath);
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
                return { exists: has, id: docPath.split('/').pop(),
                    data: () => (has ? clone(store.get(docPath)) : undefined) };
            },
            async set(data, opts) {
                const prev = opts && opts.merge && store.has(docPath) ? store.get(docPath) : {};
                store.set(docPath, Object.assign({}, prev, clone(data)));
                notifyCol(docPath.slice(0, docPath.lastIndexOf('/')));
            },
            onSnapshot(cb) {
                if (!docListeners.has(docPath)) docListeners.set(docPath, new Set());
                docListeners.get(docPath).add(cb);
                notifyDoc(docPath);
                return () => docListeners.get(docPath).delete(cb);
            }
        };
    }
    function queryRef(colPath) {
        return {
            orderBy() { return this; },
            limit() { return this; },
            onSnapshot(cb) {
                if (!listeners.has(colPath)) listeners.set(colPath, new Set());
                listeners.get(colPath).add(cb);
                notifyCol(colPath);
                return () => listeners.get(colPath).delete(cb);
            },
            async get() { return { empty: true, forEach() {} }; }
        };
    }
    function colRef(colPath) {
        const q = queryRef(colPath);
        q._path = colPath;
        q.doc = (id) => docRef(colPath + '/' + id);
        return q;
    }
    return {
        _store: store,
        collection(name) { return colRef(name); },
        batch() {
            const writes = [];
            return {
                set(ref, data, opts) { writes.push({ path: ref._path, data: clone(data), merge: Boolean(opts && opts.merge) }); },
                async commit() {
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
                    return { exists: has, data: () => (has ? clone(store.get(ref._path)) : undefined) };
                },
                set(ref, data, opts) { writes.push({ path: ref._path, data: clone(data), merge: Boolean(opts && opts.merge) }); }
            };
            await fn(tx);
            const touched = new Set();
            for (const w of writes) {
                const prev = w.merge && store.has(w.path) ? store.get(w.path) : {};
                store.set(w.path, Object.assign({}, prev, w.data));
                touched.add(w.path.slice(0, w.path.lastIndexOf('/')));
            }
            touched.forEach(notifyCol);
        }
    };
}

function createDevice(name, role, db, received) {
    const ls = new Map();
    const sandbox = {
        console, Date, Math, JSON, Number, String, Boolean, Array, Object, RegExp, Promise,
        setTimeout, clearTimeout, setInterval, clearInterval,
        navigator: { onLine: true },
        localStorage: {
            getItem: (k) => (ls.has(k) ? ls.get(k) : null),
            setItem: (k, v) => ls.set(k, String(v)),
            removeItem: (k) => ls.delete(k)
        },
        window: null,
        addEventListener() {}
    };
    sandbox.window = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/warehouse-core.js'), 'utf8'), sandbox);
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/warehouse-sync.js'), 'utf8'), sandbox);
    const client = sandbox.BayanWarehouseSync.createClient({
        getDb: () => db,
        getSerial: () => 'NOTIF-SERIAL',
        deviceTag: name,
        role,
        onNotification: (n) => received.push(n)
    });
    return { sandbox, client };
}

(async () => {
    const db = createMockFirestore();
    const adminGot = [], phoneGot = [], desktopGot = [], pendingGot = [];
    const admin = createDevice('warehouse-admin', 'admin', db, adminGot);
    const phone = createDevice('mobile-lite', 'withdraw_only', db, phoneGot);
    const desktop = createDevice('desktop', 'withdraw_only', db, desktopGot);
    const pending = createDevice('mobile-lite', 'withdraw_only', db, pendingGot);
    [admin, phone, desktop, pending].forEach((d) => d.client.start('NOTIF-SERIAL'));
    const tick = () => new Promise((r) => setTimeout(r, 25));
    await tick();

    const devices = admin.client.getState().devices;
    const phoneDevice = devices.find((d) => d.appType === 'mobile');
    const desktopDevice = devices.find((d) => d.appType === 'desktop');
    assert.ok(phoneDevice && desktopDevice);
    // There are two mobile devices; approve exactly one phone + desktop.
    await admin.client.setDeviceStatus(phoneDevice.id, 'approved');
    await admin.client.setDeviceStatus(desktopDevice.id, 'approved');
    await tick();
    const approvedPhone = [phone, pending].find((d) => d.client.getState().deviceStatus === 'approved');
    const pendingPhone = [phone, pending].find((d) => d.client.getState().deviceStatus === 'pending');
    assert.ok(approvedPhone && pendingPhone);
    const approvedGot = approvedPhone === phone ? phoneGot : pendingGot;
    const pendingReceived = pendingPhone === phone ? phoneGot : pendingGot;
    console.log('ok - approved devices attach notification listener, pending device does not');

    // Automatic new-product notification, sender excluded.
    const add = await admin.client.createItem({ name: 'سكر أبيض', quantity: 10, unit: 'باكيتة', actor: 'صاحب المحل' });
    assert.strictEqual(add.ok, true);
    await tick();
    assert.strictEqual(admin.client.getState().notifications.length, 0, 'sender must not receive own notification');
    assert.strictEqual(adminGot.length, 0);
    assert.strictEqual(approvedPhone.client.getState().notifications.length, 1);
    assert.strictEqual(desktop.client.getState().notifications.length, 1);
    assert.strictEqual(pendingPhone.client.getState().notifications.length, 0);
    assert.strictEqual(pendingReceived.length, 0);
    const productNotif = approvedPhone.client.getState().notifications[0];
    assert.strictEqual(productNotif.type, 'new_product');
    assert.strictEqual(productNotif.title, 'منتج جديد في المخزن: سكر أبيض');
    assert.strictEqual(productNotif.audience, 'approved_devices');
    assert.strictEqual(productNotif.pushStatus, 'pending_server');
    assert.ok(productNotif.excludeDeviceId);
    assert.strictEqual(approvedGot.length, 1);
    assert.strictEqual(desktopGot.length, 1);
    console.log('ok - new product creates notification for approved devices only, sender excluded');

    // Manual owner message + validation + non-admin block.
    assert.strictEqual((await approvedPhone.client.sendNotification({ title: 'x', body: 'y' })).code, 'ADMIN_ONLY');
    assert.strictEqual((await admin.client.sendNotification({ title: '', body: 'y' })).ok, false);
    assert.strictEqual((await admin.client.sendNotification({ title: 'x', body: '' })).ok, false);
    const sent = await admin.client.sendNotification({
        title: 'وصلت بضاعة جديدة', body: 'راجعوا المخزن النهاردة', type: 'owner_message', actor: 'صاحب المحل'
    });
    assert.strictEqual(sent.ok, true);
    await tick();
    assert.strictEqual(approvedPhone.client.getState().unreadNotificationCount, 2);
    assert.strictEqual(desktop.client.getState().unreadNotificationCount, 2);
    assert.strictEqual(admin.client.getState().unreadNotificationCount, 0);
    console.log('ok - owner can send a manual notification to approved devices');

    // Read state is per device.
    approvedPhone.client.markNotificationRead(productNotif.id);
    assert.strictEqual(approvedPhone.client.getState().unreadNotificationCount, 1);
    assert.strictEqual(desktop.client.getState().unreadNotificationCount, 2);
    approvedPhone.client.markAllNotificationsRead();
    assert.strictEqual(approvedPhone.client.getState().unreadNotificationCount, 0);
    console.log('ok - unread badge and read state are per device');

    // Rejected device stops receiving and sees no notification list.
    const desktopId = admin.client.getState().devices.find((d) => d.appType === 'desktop').id;
    await admin.client.setDeviceStatus(desktopId, 'rejected');
    await tick();
    assert.strictEqual(desktop.client.getState().deviceStatus, 'rejected');
    assert.strictEqual(desktop.client.getState().notifications.length, 0);
    const beforeDesktop = desktopGot.length;
    await admin.client.sendNotification({ title: 'تنبيه', body: 'بعد الإيقاف', type: 'alert' });
    await tick();
    assert.strictEqual(desktopGot.length, beforeDesktop);
    assert.strictEqual(approvedPhone.client.getState().notifications[0].type, 'alert');
    console.log('ok - rejected device receives no further notifications');

    // Batch quick-add also creates one notification per new item.
    const batch = await admin.client.createItemsBatch([
        { name: 'أرز', quantity: 2 }, { name: 'زيت', quantity: 3 }
    ], 'صاحب المحل');
    assert.strictEqual(batch.ok, true);
    await tick();
    const titles = approvedPhone.client.getState().notifications.map((n) => n.title);
    assert.ok(titles.includes('منتج جديد في المخزن: أرز'));
    assert.ok(titles.includes('منتج جديد في المخزن: زيت'));
    console.log('ok - quick-add batch creates new-product notifications');

    // UI module: permission is never requested on attach/render, only by button;
    // granted permission shows a browser notification with the app logo.
    const uiSandbox = {
        console, Date, Math, JSON, Number, String, Boolean, Array, Object, Promise,
        document: {
            head: { appendChild() {} },
            body: { appendChild() {} },
            getElementById() { return null; },
            createElement() { return { style: {}, classList: { add() {}, remove() {}, contains() { return false; } } }; }
        },
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        focus() {}
    };
    let permissionRequests = 0;
    const browserShown = [];
    function FakeNotification(title, opts) { browserShown.push({ title, opts }); }
    FakeNotification.permission = 'default';
    FakeNotification.requestPermission = async () => { permissionRequests++; FakeNotification.permission = 'granted'; return 'granted'; };
    uiSandbox.Notification = FakeNotification;
    uiSandbox.window = uiSandbox;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/warehouse-core.js'), 'utf8'), uiSandbox);
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/warehouse-notifications.js'), 'utf8'), uiSandbox);
    const fakeClient = { markNotificationRead() {}, markAllNotificationsRead() {} };
    uiSandbox.BayanWarehouseNotificationsUI.attach('mobile', fakeClient, {
        iconUrl: 'icons/icon-192x192.png', toast() {},
        state: { deviceStatus: 'approved', notifications: [], unreadNotificationCount: 3 }
    });
    const bell = uiSandbox.BayanWarehouseNotificationsUI.renderBell('mobile', {
        deviceStatus: 'approved', notifications: [], unreadNotificationCount: 3
    });
    assert.ok(bell.includes('wh-notif-badge'));
    assert.strictEqual(permissionRequests, 0, 'permission must not be requested on first open/render');
    await uiSandbox.BayanWarehouseNotificationsUI.requestPermission('mobile');
    assert.strictEqual(permissionRequests, 1);
    uiSandbox.BayanWarehouseNotificationsUI.handleIncoming('mobile', {
        id: 'n1', title: 'منتج جديد في المخزن: سكر', body: 'اتضاف صنف جديد', type: 'new_product'
    }, { deviceStatus: 'approved', notifications: [], unreadNotificationCount: 1 });
    assert.strictEqual(browserShown.length, 1);
    assert.ok(browserShown[0].opts.icon.endsWith('icons/icon-192x192.png'));
    assert.strictEqual(browserShown[0].opts.badge, undefined, 'minimal options only');
    assert.strictEqual(browserShown[0].opts.vibrate, undefined, 'minimal options only');
    console.log('ok - bell badge, explicit permission button, browser notification with logo');

    // Android path: service worker showNotification must be preferred
    // over the Notification constructor (which Android Chrome drops).
    const swShown = [];
    uiSandbox.navigator = { serviceWorker: {
        addEventListener() {},
        getRegistration: async () => ({
            showNotification: async (title, opts) => { swShown.push({ title, opts }); }
        })
    } };
    const via = await uiSandbox.BayanWarehouseNotificationsUI.showBrowserNotification('mobile', {
        id: 'n2', title: 'رسالة من صاحب المحل', body: 'تجربة', type: 'owner_message'
    });
    assert.strictEqual(via.ok, true);
    assert.strictEqual(via.via, 'service-worker');
    assert.strictEqual(swShown.length, 1);
    assert.ok(swShown[0].opts.icon.endsWith('icons/icon-192x192.png'));
    assert.strictEqual(swShown[0].opts.data.appKey, 'mobile');
    assert.strictEqual(browserShown.length, 1, 'constructor must not be used when SW exists');
    console.log('ok - service worker showNotification preferred (Android path)');

    // Test button path + errors are surfaced, never swallowed.
    const testResult = await uiSandbox.BayanWarehouseNotificationsUI.testNotification('mobile');
    assert.strictEqual(testResult.ok, true);
    assert.strictEqual(swShown.length, 2, 'test button shows a system notification on this device');
    uiSandbox.navigator = { serviceWorker: {
        addEventListener() {},
        getRegistration: async () => ({
            showNotification: async () => { throw new Error('SW rejected'); }
        })
    } };
    uiSandbox.Notification = function () { throw new Error('constructor rejected'); };
    uiSandbox.Notification.permission = 'granted';
    const failed = await uiSandbox.BayanWarehouseNotificationsUI.testNotification('mobile');
    assert.strictEqual(failed.ok, false);
    assert.ok(failed.error.includes('SW rejected'), 'failure reason must be reported, not swallowed');
    console.log('ok - test notification button and surfaced errors');

    // Mobile readability: full text wraps, nothing is clipped.
    const notifSrc = fs.readFileSync(path.join(__dirname, '../js/warehouse-notifications.js'), 'utf8');
    assert.ok(notifSrc.includes('.wh-notif-item-title{display:block'), 'title on its own line');
    assert.ok(notifSrc.includes('.wh-notif-item-body{display:block'), 'body on its own line');
    assert.ok(notifSrc.includes('overflow-wrap:anywhere'), 'long words wrap instead of clipping');
    assert.ok(!notifSrc.includes('text-overflow:ellipsis'), 'no ellipsis truncation');
    assert.ok(!notifSrc.includes('line-clamp'), 'no line clamping');
    assert.ok(notifSrc.includes('@media (max-width:560px)'), 'mobile panel layout');
    assert.ok(notifSrc.includes('body.dark .wh-notif-limit'), 'dark-mode readable boxes');
    const toastCss = fs.readFileSync(path.join(__dirname, '../css/mobile-style.css'), 'utf8');
    const toastBlock = toastCss.slice(toastCss.indexOf('.mobile-toast {'), toastCss.indexOf('.mobile-toast.show'));
    assert.ok(toastBlock.includes('white-space: pre-wrap'), 'toast wraps full text');
    assert.ok(toastBlock.includes('max-width: calc(100vw - 32px)'), 'toast fits the phone width');
    assert.ok(!toastBlock.includes('nowrap'), 'toast never forces one clipped line');
    console.log('ok - notification list and toast wrap full text on mobile, light and dark');

    console.log('\n10 warehouse notification tests passed');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
