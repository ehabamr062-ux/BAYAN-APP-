// Run: node mobile-lite/tests/warehouse-sync.test.js
// End-to-end integration test of warehouse-sync.js across two simulated devices (Phone + Desktop)
// with an in-memory Firestore Transaction & Snapshot engine, testing offline queue, concurrency, and tombstones.
'use strict';
const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

function createMockFirestore() {
    const store = new Map(); // path -> doc data
    const listeners = new Map(); // colPath -> Set<callback>

    function notifyCol(colPath) {
        const set = listeners.get(colPath);
        if (!set) return;
        const docs = [];
        for (const [k, v] of store.entries()) {
            if (k.startsWith(colPath + '/') && k.slice(colPath.length + 1).indexOf('/') === -1) {
                docs.push({ id: k.slice(colPath.length + 1), data: () => JSON.parse(JSON.stringify(v)) });
            }
        }
        const snap = { forEach: (cb) => docs.forEach(cb) };
        set.forEach((cb) => cb(snap));
    }

    function docRef(docPath) {
        return {
            _path: docPath,
            collection(sub) { return colRef(docPath + '/' + sub); }
        };
    }

    function colRef(colPath) {
        return {
            _path: colPath,
            doc(id) { return docRef(colPath + '/' + id); },
            onSnapshot(cb) {
                if (!listeners.has(colPath)) listeners.set(colPath, new Set());
                listeners.get(colPath).add(cb);
                notifyCol(colPath);
                return () => { listeners.get(colPath).delete(cb); };
            }
        };
    }

    return {
        collection(name) { return colRef(name); },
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

function createDeviceSandbox(name, sharedDb) {
    const ls = new Map();
    const eventListeners = {};
    const sandbox = {
        console,
        Date,
        Math,
        JSON,
        Number,
        String,
        Boolean,
        Array,
        Object,
        RegExp,
        Promise,
        setTimeout,
        clearTimeout,
        navigator: { onLine: true },
        localStorage: {
            getItem: (k) => (ls.has(k) ? ls.get(k) : null),
            setItem: (k, v) => ls.set(k, String(v)),
            removeItem: (k) => ls.delete(k)
        },
        window: null
    };
    sandbox.window = sandbox;
    sandbox.addEventListener = (ev, fn) => {
        if (!eventListeners[ev]) eventListeners[ev] = [];
        eventListeners[ev].push(fn);
    };
    sandbox.emitEvent = (ev) => {
        (eventListeners[ev] || []).forEach((fn) => fn());
    };

    const coreSrc = fs.readFileSync(path.join(__dirname, '../js/warehouse-core.js'), 'utf8');
    const syncSrc = fs.readFileSync(path.join(__dirname, '../js/warehouse-sync.js'), 'utf8');
    vm.runInNewContext(coreSrc, sandbox);
    vm.runInNewContext(syncSrc, sandbox);

    const conflicts = [];
    const client = sandbox.BayanWarehouseSync.createClient({
        getDb: () => sharedDb,
        getSerial: () => 'TEST-SERIAL-99',
        deviceTag: name,
        onConflict: (c) => conflicts.push(c)
    });

    return { sandbox, client, conflicts };
}

(async () => {
    const sharedDb = createMockFirestore();
    const phone = createDeviceSandbox('mobile-lite', sharedDb);
    const desktop = createDeviceSandbox('desktop', sharedDb);

    phone.client.start('TEST-SERIAL-99');
    desktop.client.start('TEST-SERIAL-99');

    // 1. Phone adds item -> appears immediately on Desktop with same photo & quantity
    const addRes = await phone.client.createItem({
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
    const desktopState1 = desktop.client.getState();
    assert.strictEqual(desktopState1.items.length, 1);
    assert.strictEqual(desktopState1.items[0].name, 'مكرونة حوا');
    assert.strictEqual(desktopState1.items[0].quantity, 79);
    assert.strictEqual(desktopState1.items[0].photoData, 'data:image/jpeg;base64,/9j/FAKE');
    console.log('ok - item added on phone appears immediately on desktop with same photo and stock');

    const itemId = addRes.item.id;

    // 2. Desktop withdraws 10 -> Phone immediately sees 69 + movement with actor
    const outRes = await desktop.client.recordMovement({
        itemId,
        type: 'out',
        quantity: 10,
        actor: 'أحمد',
        note: 'رف المحل'
    });
    assert.strictEqual(outRes.ok, true);
    assert.strictEqual(phone.client.getState().items[0].quantity, 69);
    assert.strictEqual(phone.client.getState().movements[0].actor, 'أحمد');
    console.log('ok - withdrawal from desktop updates phone stock immediately with actor name');

    // 3. Over-withdraw rejected
    const badOut = await phone.client.recordMovement({
        itemId,
        type: 'out',
        quantity: 100,
        actor: 'كريم'
    });
    assert.strictEqual(badOut.ok, false);
    assert.strictEqual(badOut.code, 'INSUFFICIENT_STOCK');
    assert.strictEqual(desktop.client.getState().items[0].quantity, 69);
    console.log('ok - withdrawal exceeding balance is rejected without modifying stock');

    // 4. Phone goes OFFLINE, queues +20 IN, while Desktop records -9 OUT online
    phone.sandbox.navigator.onLine = false;
    const offlineIn = await phone.client.recordMovement({
        itemId,
        type: 'in',
        quantity: 20,
        actor: 'موبايل أوفلاين'
    });
    assert.strictEqual(offlineIn.ok, true);
    assert.strictEqual(offlineIn.synced, false);
    assert.strictEqual(phone.client.getState().pendingCount, 1);

    // Desktop withdraws 9 while phone is offline (69 - 9 = 60 in cloud)
    const deskOut2 = await desktop.client.recordMovement({
        itemId,
        type: 'out',
        quantity: 9,
        actor: 'كمبيوتر'
    });
    assert.strictEqual(deskOut2.ok, true);
    assert.strictEqual(desktop.client.getState().items[0].quantity, 60);

    // Phone comes back online -> queue flushes inside Transaction -> final stock = 60 + 20 = 80 on BOTH devices!
    phone.sandbox.navigator.onLine = true;
    await phone.client.flushQueue();
    assert.strictEqual(phone.client.getState().pendingCount, 0);
    assert.strictEqual(phone.client.getState().items[0].quantity, 80);
    assert.strictEqual(desktop.client.getState().items[0].quantity, 80);
    console.log('ok - offline movement syncs on reconnect without overwriting concurrent desktop movement');

    // 5. Manual stocktake update creates an adjust movement (never silent)
    const adjRes = await desktop.client.updateItem(itemId, { quantity: 75 }, 'صاحب المحل', 'جرد فعلي');
    assert.strictEqual(adjRes.ok, true);
    assert.strictEqual(adjRes.adjusted, true);
    assert.strictEqual(phone.client.getState().items[0].quantity, 75);
    assert.strictEqual(phone.client.getState().movements[0].type, 'adjust');
    assert.strictEqual(phone.client.getState().movements[0].delta, -5);
    console.log('ok - manual quantity edit records an immutable adjust movement');

    // 6. Delete sets tombstone -> item disappears on both devices and offline edit cannot resurrect it
    phone.sandbox.navigator.onLine = false;
    await phone.client.updateItem(itemId, { name: 'تعديل قديم أوفلاين' }, 'موبايل');
    await desktop.client.deleteItem(itemId, 'صاحب المحل');
    assert.strictEqual(desktop.client.getState().items.length, 0);

    phone.sandbox.navigator.onLine = true;
    await phone.client.flushQueue();
    assert.strictEqual(phone.client.getState().items.length, 0);
    assert.strictEqual(desktop.client.getState().items.length, 0);
    assert.strictEqual(phone.conflicts.length, 1); // conflict surfaced honestly!
    console.log('ok - deleted item stays deleted and stale offline edit cannot resurrect it');

    console.log('\n6 warehouse integration tests passed');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
