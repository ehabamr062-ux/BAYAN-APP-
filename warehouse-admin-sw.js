// ============================================================
//  Bayan Warehouse Admin - Service Worker (v1.0.15)
// ============================================================
const CACHE_NAME = 'bayan-warehouse-admin-v115';
const ASSETS = [
    './warehouse-admin.html',
    './warehouse-admin-manifest.json',
    './css/components/warehouse-admin.css',
    './js/modules/warehouse-admin.js',
    './mobile-lite/js/warehouse-core.js',
    './mobile-lite/js/warehouse-sync.js',
    './mobile-lite/js/push-config.js',
    './mobile-lite/js/push-subscription.js',
    './mobile-lite/js/warehouse-notifications.js',
    './mobile-lite/js/shared-notes.js',
    './mobile-lite/js/warehouse-photos.js',
    './lib/firebase-app-compat.js',
    './lib/firebase-firestore-compat.js',
    './lib/fontawesome/css/all.min.css',
    './icons/icon-192x192.png',
    './icons/icon-512x512.png'
];

self.addEventListener('install', (event) => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) =>
            Promise.allSettled(ASSETS.map((url) => cache.add(url)))
        )
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.map((k) => {
                if (k.startsWith('bayan-warehouse-admin-') && k !== CACHE_NAME) {
                    return caches.delete(k);
                }
            }))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (!req.url.startsWith('http')) return;
    const url = new URL(req.url);
    if (url.hostname.includes('firestore.googleapis.com') || url.hostname.includes('firebase')) return;

    // push-config.js from network first: filling in the push server
    // must reach devices immediately, not after a cache rotation.
    if (url.pathname.endsWith('push-config.js')) {
        event.respondWith(
            fetch(req, { cache: 'no-store' }).catch(() => caches.match(req))
        );
        return;
    }

    if (req.mode === 'navigate' || req.destination === 'document') {
        event.respondWith(
            fetch(req).then((res) => {
                if (res && res.status === 200) {
                    const copy = res.clone();
                    caches.open(CACHE_NAME).then((c) => c.put(req, copy));
                }
                return res;
            }).catch(() => caches.match('./warehouse-admin.html'))
        );
        return;
    }

    event.respondWith(
        caches.match(req).then((cached) => {
            const net = fetch(req).then((res) => {
                if (res && res.status === 200) {
                    const copy = res.clone();
                    caches.open(CACHE_NAME).then((c) => c.put(req, copy));
                }
                return res;
            }).catch(() => null);
            return cached || net;
        })
    );
});

// Warehouse notification click: focus the app and open the bell.
self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const data = event.notification.data || {};
    const targetUrl = data.url || './warehouse-admin.html';
    event.waitUntil((async () => {
        const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of all) {
            if ('focus' in client) {
                await client.focus();
                client.postMessage({ type: 'OPEN_WAREHOUSE_NOTIFICATIONS', appKey: data.appKey });
                return;
            }
        }
        if (clients.openWindow) await clients.openWindow(targetUrl);
    })());
});

// Web Push (closed-app notifications). Dormant until
// mobile-lite/js/push-config.js is filled and a push server sends
// payloads: JSON { title, body, url?, appKey?, notificationId?,
// tag? } or plain text. Minimal options only (body/icon/tag/data).
self.addEventListener('push', (event) => {
    let payload = {};
    try {
        payload = event.data ? event.data.json() : {};
    } catch (e) {
        payload = { body: event.data ? event.data.text() : '' };
    }
    const title = payload.title || 'إشعار من بيان 🔔';
    const options = {
        body: payload.body || '',
        icon: new URL('./icons/icon-192x192.png', self.registration.scope).href,
        tag: payload.tag || ('bayan-warehouse-' + (payload.notificationId || 'push')),
        data: {
            appKey: payload.appKey || 'admin',
            notificationId: payload.notificationId || '',
            url: payload.url || './warehouse-admin.html'
        }
    };
    event.waitUntil(self.registration.showNotification(title, options));
});

// Subscription rotated by the browser: re-subscribe with the same
// options and tell open pages to re-register with the push server.
self.addEventListener('pushsubscriptionchange', (event) => {
    event.waitUntil((async () => {
        try {
            if (event.oldSubscription && event.oldSubscription.options) {
                await self.registration.pushManager.subscribe(event.oldSubscription.options);
            }
        } catch (e) { /* next app open re-subscribes via push-subscription.js */ }
        const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        all.forEach((client) => client.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED' }));
    })());
});
