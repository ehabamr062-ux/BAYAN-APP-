// Run: node mobile-lite/tests/push-subscription.test.js
// Web Push client: dormant with the shipped empty config, and
// register/unregister behaviour once a server is configured.
'use strict';
const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const pushConfig = require('../js/push-config.js');
const push = require('../js/push-subscription.js');

function fakeStorage() {
    const map = new Map();
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
        _map: map
    };
}

function fakeDevice(endpoint) {
    const state = { subscription: null, subscribeCalls: 0, unsubscribeCalls: 0 };
    const registration = {
        pushManager: {
            async getSubscription() { return state.subscription; },
            async subscribe(opts) {
                state.subscribeCalls++;
                assert.strictEqual(opts.userVisibleOnly, true);
                assert.ok(opts.applicationServerKey instanceof Uint8Array);
                state.subscription = {
                    endpoint: endpoint || 'https://push.example/sub-1',
                    options: opts,
                    toJSON() {
                        return { endpoint: this.endpoint, keys: { p256dh: 'k1', auth: 'a1' } };
                    },
                    async unsubscribe() {
                        state.unsubscribeCalls++;
                        state.subscription = null;
                        return true;
                    }
                };
                return state.subscription;
            }
        }
    };
    return { state, registration };
}

(async () => {
    // 1) Shipped config points at the deployed push server; an empty
    //    config stays completely dormant: no fetch,
    // no service-worker access, no permission prompt, no throw.
    assert.strictEqual(pushConfig.serverUrl, 'https://al-noor-prayer-push.ehabamr062.workers.dev');
    assert.ok(pushConfig.vapidPublicKey.length > 40, 'vapid public key filled');
    assert.strictEqual(push.isConfigured(pushConfig), true);
    assert.strictEqual(push.isConfigured({ serverUrl: 'https://x', vapidPublicKey: '' }), false);
    assert.strictEqual(push.isConfigured({ serverUrl: '', vapidPublicKey: 'k' }), false);
    let touched = 0;
    const explosiveDeps = {
        config: { serverUrl: '', vapidPublicKey: '' },
        storage: fakeStorage(),
        fetch: async () => { touched++; throw new Error('must not fetch'); },
        navigator: { serviceWorker: { getRegistration: async () => { touched++; } } },
        notification: { permission: 'granted', requestPermission: async () => { touched++; } }
    };
    const ctx = { appKey: 'mobile', appType: 'mobile', serial: 'BYN-TEST-1', deviceId: 'dev1', approved: true };
    const dormant = await push.syncDevice(ctx, explosiveDeps);
    assert.deepStrictEqual(dormant, { ok: true, skipped: true, reason: 'not-configured' });
    const dormantEnable = await push.enableDevice(ctx, explosiveDeps);
    assert.strictEqual(dormantEnable.reason, 'not-configured');
    assert.strictEqual(touched, 0, 'empty config must not touch network/SW/permission');
    console.log('ok - empty push config is a complete no-op');

    // 2) VAPID base64url decoding (incl. - and _ alphabet).
    assert.deepStrictEqual(Array.from(push.urlBase64ToUint8Array('AQID')), [1, 2, 3]);
    assert.deepStrictEqual(Array.from(push.urlBase64ToUint8Array('-_8')), [251, 255]);
    assert.strictEqual(push.normalizeServerUrl('https://push.example///'), 'https://push.example');
    console.log('ok - vapid key decoding and server url normalising');

    // 3) Configured + approved + granted: subscribes and registers
    // exactly { serial, deviceId, subscription, appType }.
    const config = { serverUrl: 'https://push.example/', vapidPublicKey: 'AQIDBA' };
    const storage = fakeStorage();
    const device = fakeDevice();
    const posts = [];
    const deps = {
        config, storage,
        registration: device.registration,
        notification: { permission: 'granted' },
        fetch: async (url, opts) => { posts.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200 }; }
    };
    const registered = await push.syncDevice(ctx, deps);
    assert.strictEqual(registered.ok, true);
    assert.strictEqual(device.state.subscribeCalls, 1);
    assert.strictEqual(posts.length, 1);
    assert.strictEqual(posts[0].url, 'https://push.example/warehouse/register');
    assert.deepStrictEqual(Object.keys(posts[0].body).sort(),
        ['appType', 'deviceId', 'serial', 'subscription']);
    assert.strictEqual(posts[0].body.serial, 'BYN-TEST-1');
    assert.strictEqual(posts[0].body.deviceId, 'dev1');
    assert.strictEqual(posts[0].body.appType, 'mobile');
    assert.strictEqual(posts[0].body.subscription.endpoint, 'https://push.example/sub-1');

    // Same device again: deduped, no second POST, no re-subscribe.
    const again = await push.syncDevice(ctx, deps);
    assert.strictEqual(again.reason, 'already-registered');
    assert.strictEqual(posts.length, 1);
    assert.strictEqual(device.state.subscribeCalls, 1);
    console.log('ok - approved device registers once with the exact payload');

    // 4) Permission not granted: never prompts, never subscribes.
    const storage2 = fakeStorage();
    const device2 = fakeDevice();
    let prompts = 0;
    const denied = await push.syncDevice(ctx, {
        config, storage: storage2, registration: device2.registration,
        notification: { permission: 'default', requestPermission: async () => { prompts++; } },
        fetch: async () => { throw new Error('must not fetch'); }
    });
    assert.strictEqual(denied.reason, 'permission-not-granted');
    assert.strictEqual(prompts, 0, 'sync must never request permission');
    assert.strictEqual(device2.state.subscribeCalls, 0);
    console.log('ok - no permission prompt or subscribe without granted permission');

    // 5) Pending/rejected device never registers.
    const pending = await push.syncDevice({ ...ctx, approved: false }, {
        config, storage: fakeStorage(), registration: fakeDevice().registration,
        notification: { permission: 'granted' },
        fetch: async () => { throw new Error('must not fetch'); }
    });
    assert.strictEqual(pending.reason, 'not-approved');
    console.log('ok - unapproved device does not register');

    // 6) Device rejected after registering: unregister + unsubscribe.
    const rejected = await push.syncDevice({ ...ctx, approved: false }, deps);
    assert.strictEqual(rejected.reason, 'not-approved');
    assert.strictEqual(posts.length, 2);
    assert.strictEqual(posts[1].url, 'https://push.example/warehouse/unregister');
    assert.strictEqual(posts[1].body.endpoint, 'https://push.example/sub-1');
    assert.strictEqual(device.state.unsubscribeCalls, 1);
    assert.strictEqual(push.isOptedOut('mobile', deps), false,
        'automatic stop must not set the user opt-out');
    console.log('ok - rejected device is unregistered and unsubscribed');

    // 7) User switch-off sets opt-out; sync stays off; switch-on re-registers.
    await push.syncDevice(ctx, deps); // re-register after re-approval
    assert.strictEqual(posts.length, 3);
    const disabled = await push.disableDevice(ctx, deps);
    assert.strictEqual(disabled.ok, true);
    assert.strictEqual(posts[3].url, 'https://push.example/warehouse/unregister');
    assert.strictEqual(push.isOptedOut('mobile', deps), true);
    const stillOff = await push.syncDevice(ctx, deps);
    assert.strictEqual(stillOff.reason, 'opted-out');
    assert.strictEqual(posts.length, 4, 'opted-out device must not re-register');
    const reEnabled = await push.enableDevice(ctx, deps);
    assert.strictEqual(reEnabled.ok, true);
    assert.strictEqual(push.isOptedOut('mobile', deps), false);
    assert.strictEqual(posts.length, 5);
    assert.strictEqual(posts[4].url, 'https://push.example/warehouse/register');
    console.log('ok - user disable/enable round-trip with opt-out flag');

    // 8) Server failure: reported, not thrown, not marked registered.
    const storage3 = fakeStorage();
    const device3 = fakeDevice();
    let failPosts = 0;
    const failed = await push.syncDevice(ctx, {
        config, storage: storage3, registration: device3.registration,
        notification: { permission: 'granted' },
        fetch: async () => { failPosts++; return { ok: false, status: 500 }; }
    });
    assert.strictEqual(failed.ok, false);
    assert.ok(failed.error.includes('500'));
    const retry = await push.syncDevice(ctx, {
        config, storage: storage3, registration: device3.registration,
        notification: { permission: 'granted' },
        fetch: async () => { failPosts++; return { ok: true, status: 200 }; }
    });
    assert.strictEqual(retry.ok, true);
    assert.strictEqual(failPosts, 2, 'failed registration must be retried, not deduped');
    console.log('ok - server errors surface and registration retries');

    // 9) All three apps wire config -> subscription -> notifications
    // UI in that order, and every service worker caches both files.
    const root = path.join(__dirname, '..', '..');
    const pages = [
        ['mobile-lite/index.html', 'js/push-config.js', 'js/push-subscription.js', 'js/warehouse-notifications.js'],
        ['index.html', 'mobile-lite/js/push-config.js', 'mobile-lite/js/push-subscription.js', 'mobile-lite/js/warehouse-notifications.js'],
        ['warehouse-admin.html', 'mobile-lite/js/push-config.js', 'mobile-lite/js/push-subscription.js', 'mobile-lite/js/warehouse-notifications.js']
    ];
    for (const [file, cfg, sub, ui] of pages) {
        const html = fs.readFileSync(path.join(root, file), 'utf8');
        assert.ok(html.indexOf(cfg) !== -1 && html.indexOf(cfg) < html.indexOf(sub) &&
            html.indexOf(sub) < html.indexOf(ui), file + ' script order');
    }
    for (const sw of ['mobile-lite/service-worker.js', 'service-worker.js', 'warehouse-admin-sw.js']) {
        const code = fs.readFileSync(path.join(root, sw), 'utf8');
        assert.ok(code.includes('push-config.js') && code.includes('push-subscription.js'), sw + ' caches push files');
        assert.ok(code.includes("addEventListener('push'"), sw + ' has a push handler');
        assert.ok(code.includes("addEventListener('pushsubscriptionchange'"), sw + ' handles rotation');
    }
    console.log('ok - three apps and three service workers are wired');

    // 10) Service-worker push handlers show the logo notification
    // and a click focuses/opens the right app.
    async function loadSw(file, scope) {
        const listeners = {};
        const shown = [];
        const opened = [];
        const sandbox = {
            console, URL, Promise, Date, JSON, Math,
            caches: { open: async () => ({ add: async () => {}, put: async () => {} }),
                keys: async () => [], match: async () => undefined, delete: async () => true },
            clients: {
                matchAll: async () => [],
                openWindow: async (url) => { opened.push(url); },
                claim: async () => {}
            },
            fetch: async () => ({ status: 200, clone() { return this; } })
        };
        sandbox.self = sandbox;
        sandbox.registration = {
            scope,
            showNotification: async (title, opts) => { shown.push({ title, opts }); },
            pushManager: { subscribe: async () => ({}) }
        };
        sandbox.skipWaiting = () => {};
        sandbox.addEventListener = (type, fn) => { listeners[type] = fn; };
        vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox);
        return { listeners, shown, opened };
    }
    const cases = [
        ['mobile-lite/service-worker.js', 'https://example.com/mobile-lite/', 'mobile', './'],
        ['warehouse-admin-sw.js', 'https://example.com/', 'admin', './warehouse-admin.html'],
        ['service-worker.js', 'https://example.com/', 'desktop', './index.html']
    ];
    for (const [file, scope, appKey, url] of cases) {
        const sw = await loadSw(file, scope);
        assert.strictEqual(typeof sw.listeners.push, 'function', file + ' push listener');
        let waited = null;
        sw.listeners.push({
            data: { json: () => ({ title: 'منتج جديد', body: 'اتضاف سكر', notificationId: 'n9' }),
                text: () => '' },
            waitUntil(p) { waited = p; }
        });
        await waited;
        assert.strictEqual(sw.shown.length, 1, file + ' shows one notification');
        assert.strictEqual(sw.shown[0].title, 'منتج جديد');
        assert.strictEqual(sw.shown[0].opts.body, 'اتضاف سكر');
        assert.ok(sw.shown[0].opts.icon.includes('icons/icon-192x192.png'), file + ' logo icon');
        assert.strictEqual(sw.shown[0].opts.data.appKey, appKey);
        assert.strictEqual(sw.shown[0].opts.data.url, url);
        // Plain-text payload still works (legacy senders).
        sw.listeners.push({
            data: { json: () => { throw new Error('not json'); }, text: () => 'رسالة نصية' },
            waitUntil(p) { waited = p; }
        });
        await waited;
        assert.strictEqual(sw.shown.length, 2);
        assert.strictEqual(sw.shown[1].opts.body, 'رسالة نصية');
        // Click with no open window opens the app.
        let clickWaited = null;
        sw.listeners.notificationclick({
            notification: { close() {}, data: sw.shown[0].opts.data },
            waitUntil(p) { clickWaited = p; }
        });
        await clickWaited;
        assert.deepStrictEqual(sw.opened, [url], file + ' click opens the app');
    }
    console.log('ok - push handlers show logo notification, click opens the app');

    console.log('\n10 web push tests passed');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
