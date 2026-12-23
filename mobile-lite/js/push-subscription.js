// Bayan Web Push subscription — shared by mobile lite, desktop &
// warehouse admin. Dormant until mobile-lite/js/push-config.js is
// filled with a deployed push server URL + VAPID public key:
// with an empty config every entry point below is a no-op (no
// network, no permission prompt, no service-worker access), so
// the current in-app/browser notifications keep working as-is.
//
// When configured, an approved device with granted notification
// permission subscribes via its service worker's PushManager and
// registers the subscription with the push server:
//   POST {serverUrl}/warehouse/register
//        { serial, deviceId, subscription, appType }
// Turning push off (user button, or the device stops being
// approved) unregisters and unsubscribes:
//   POST {serverUrl}/warehouse/unregister
//        { serial, deviceId, appType, endpoint }
// Permission is NEVER requested here — only the existing explicit
// "تفعيل إشعارات المتصفح" button asks; this module only uses a
// permission that is already granted. Nothing here throws.
(function (global) {
    'use strict';

    var OPT_OUT_PREFIX = 'bayan_push_optout_v1_';
    var REGISTERED_PREFIX = 'bayan_push_registered_v1_';

    function isConfigured(config) {
        var c = config || global.BayanPushConfig || {};
        return Boolean(
            typeof c.serverUrl === 'string' && c.serverUrl.trim() &&
            typeof c.vapidPublicKey === 'string' && c.vapidPublicKey.trim()
        );
    }

    function normalizeServerUrl(url) {
        return String(url || '').trim().replace(/\/+$/, '');
    }

    // VAPID public keys travel as base64url; PushManager wants bytes.
    function urlBase64ToUint8Array(base64String) {
        var padding = '='.repeat((4 - (String(base64String).length % 4)) % 4);
        var base64 = (String(base64String) + padding)
            .replace(/-/g, '+').replace(/_/g, '/');
        var raw = '';
        if (typeof global.atob === 'function') {
            raw = global.atob(base64);
        } else if (typeof Buffer !== 'undefined') {
            raw = Buffer.from(base64, 'base64').toString('binary');
        } else {
            throw new Error('atob غير متاح على الجهاز ده');
        }
        var output = new Uint8Array(raw.length);
        for (var i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
        return output;
    }

    function storage(deps) {
        if (deps && deps.storage) return deps.storage;
        try { return global.localStorage || null; } catch (e) { return null; }
    }

    function storageGet(deps, key) {
        var s = storage(deps);
        try { return s ? s.getItem(key) : null; } catch (e) { return null; }
    }

    function storageSet(deps, key, value) {
        var s = storage(deps);
        try { if (s) s.setItem(key, value); } catch (e) {}
    }

    function storageRemove(deps, key) {
        var s = storage(deps);
        try { if (s) s.removeItem(key); } catch (e) {}
    }

    function isOptedOut(appKey, deps) {
        return storageGet(deps, OPT_OUT_PREFIX + appKey) === '1';
    }

    function fetchFn(deps) {
        if (deps && typeof deps.fetch === 'function') return deps.fetch;
        return typeof global.fetch === 'function' ? global.fetch.bind(global) : null;
    }

    async function postJson(deps, url, payload) {
        var doFetch = fetchFn(deps);
        if (!doFetch) throw new Error('المتصفح مش بيدعم طلبات الشبكة');
        var res = await doFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (res && res.ok === false) {
            throw new Error('سيرفر الإشعارات رفض الطلب (' + (res.status || '?') + ')');
        }
        return res;
    }

    // The registration of THIS app: mobile/desktop keep a handle,
    // admin relies on getRegistration()/ready. Scope matters — a
    // subscription must belong to the SW that will show the push.
    async function serviceWorkerRegistration(deps) {
        if (deps && deps.registration) return deps.registration;
        if (global._mobileSWReg && global._mobileSWReg.pushManager) return global._mobileSWReg;
        if (global._bayanSWReg && global._bayanSWReg.pushManager) return global._bayanSWReg;
        var nav = (deps && deps.navigator) || global.navigator;
        if (!nav || !nav.serviceWorker) return null;
        var reg = null;
        if (typeof nav.serviceWorker.getRegistration === 'function') {
            reg = await nav.serviceWorker.getRegistration();
        }
        if (!reg && nav.serviceWorker.ready) reg = await nav.serviceWorker.ready;
        return reg || null;
    }

    function permissionState(deps) {
        var n = (deps && deps.notification) || global.Notification;
        if (!n) return 'unsupported';
        return n.permission || 'default';
    }

    function registeredKey(appKey) { return REGISTERED_PREFIX + appKey; }

    function readRegistered(appKey, deps) {
        var raw = storageGet(deps, registeredKey(appKey));
        if (!raw) return null;
        try { return JSON.parse(raw); } catch (e) { return null; }
    }

    // Subscribe (if needed) + register this approved device.
    // ctx: { appKey, appType, serial, deviceId, approved }
    // Returns { ok, skipped?, reason?, endpoint? } — never throws,
    // never prompts for permission.
    async function syncDevice(ctx, deps) {
        var config = (deps && deps.config) || global.BayanPushConfig || {};
        if (!isConfigured(config)) {
            return { ok: true, skipped: true, reason: 'not-configured' };
        }
        ctx = ctx || {};
        var appKey = String(ctx.appKey || ctx.appType || '');
        try {
            if (!ctx.approved || !ctx.serial || !ctx.deviceId) {
                // Device pending/rejected or signed out: a previously
                // registered subscription must not keep receiving.
                if (readRegistered(appKey, deps)) {
                    await unregisterDevice(ctx, deps, { keepOptOut: true });
                }
                return { ok: true, skipped: true, reason: 'not-approved' };
            }
            if (isOptedOut(appKey, deps)) {
                return { ok: true, skipped: true, reason: 'opted-out' };
            }
            if (permissionState(deps) !== 'granted') {
                return { ok: true, skipped: true, reason: 'permission-not-granted' };
            }
            var reg = await serviceWorkerRegistration(deps);
            if (!reg || !reg.pushManager) {
                return { ok: true, skipped: true, reason: 'push-unsupported' };
            }
            var subscription = await reg.pushManager.getSubscription();
            if (!subscription) {
                subscription = await reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: urlBase64ToUint8Array(config.vapidPublicKey.trim())
                });
            }
            var subscriptionJson = typeof subscription.toJSON === 'function'
                ? subscription.toJSON() : subscription;
            var endpoint = subscription.endpoint ||
                (subscriptionJson && subscriptionJson.endpoint) || '';
            var serverUrl = normalizeServerUrl(config.serverUrl);
            var previous = readRegistered(appKey, deps);
            if (previous && previous.endpoint === endpoint &&
                previous.serial === String(ctx.serial) &&
                previous.deviceId === String(ctx.deviceId) &&
                previous.serverUrl === serverUrl) {
                return { ok: true, skipped: true, reason: 'already-registered', endpoint: endpoint };
            }
            await postJson(deps, serverUrl + '/warehouse/register', {
                serial: String(ctx.serial),
                deviceId: String(ctx.deviceId),
                subscription: subscriptionJson,
                appType: String(ctx.appType || appKey)
            });
            storageSet(deps, registeredKey(appKey), JSON.stringify({
                serial: String(ctx.serial),
                deviceId: String(ctx.deviceId),
                appType: String(ctx.appType || appKey),
                endpoint: endpoint,
                serverUrl: serverUrl,
                registeredAt: new Date().toISOString()
            }));
            return { ok: true, endpoint: endpoint };
        } catch (err) {
            if (typeof console !== 'undefined') {
                console.warn('[BayanPush] sync note:', err);
            }
            return { ok: false, error: String((err && err.message) || err) };
        }
    }

    // Unregister + unsubscribe. opts.keepOptOut is for automatic
    // stops (device rejected): the user's own on/off choice stays.
    async function unregisterDevice(ctx, deps, opts) {
        var config = (deps && deps.config) || global.BayanPushConfig || {};
        ctx = ctx || {};
        var appKey = String(ctx.appKey || ctx.appType || '');
        var previous = readRegistered(appKey, deps);
        var endpoint = (previous && previous.endpoint) || '';
        try {
            var reg = await serviceWorkerRegistration(deps);
            var subscription = null;
            if (reg && reg.pushManager) {
                subscription = await reg.pushManager.getSubscription();
            }
            if (subscription && subscription.endpoint) endpoint = subscription.endpoint;
            if (isConfigured(config) && (ctx.serial || (previous && previous.serial))) {
                await postJson(deps, normalizeServerUrl(config.serverUrl) + '/warehouse/unregister', {
                    serial: String(ctx.serial || previous.serial || ''),
                    deviceId: String(ctx.deviceId || (previous && previous.deviceId) || ''),
                    appType: String(ctx.appType || appKey),
                    endpoint: endpoint
                });
            }
            if (subscription && typeof subscription.unsubscribe === 'function') {
                await subscription.unsubscribe();
            }
        } catch (err) {
            if (typeof console !== 'undefined') {
                console.warn('[BayanPush] unregister note:', err);
            }
            // Local state is cleared below either way, so a dead
            // server cannot trap the device in "registered" forever;
            // the server must also drop subscriptions that bounce.
            storageRemove(deps, registeredKey(appKey));
            if (!(opts && opts.keepOptOut)) storageSet(deps, OPT_OUT_PREFIX + appKey, '1');
            return { ok: false, error: String((err && err.message) || err) };
        }
        storageRemove(deps, registeredKey(appKey));
        if (!(opts && opts.keepOptOut)) storageSet(deps, OPT_OUT_PREFIX + appKey, '1');
        return { ok: true, endpoint: endpoint };
    }

    // Explicit user switch-off from the bell panel.
    function disableDevice(ctx, deps) {
        return unregisterDevice(ctx, deps, {});
    }

    // Explicit user switch-on: clears the opt-out, then syncs.
    // (Permission prompting stays with the notifications UI.)
    async function enableDevice(ctx, deps) {
        var appKey = String((ctx && (ctx.appKey || ctx.appType)) || '');
        storageRemove(deps, OPT_OUT_PREFIX + appKey);
        return syncDevice(ctx, deps);
    }

    var api = {
        isConfigured: isConfigured,
        normalizeServerUrl: normalizeServerUrl,
        urlBase64ToUint8Array: urlBase64ToUint8Array,
        isOptedOut: isOptedOut,
        syncDevice: syncDevice,
        disableDevice: disableDevice,
        enableDevice: enableDevice
    };

    global.BayanPushSubscription = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
