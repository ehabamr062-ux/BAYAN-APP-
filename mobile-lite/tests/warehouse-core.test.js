// Run: node mobile-lite/tests/warehouse-core.test.js
'use strict';
const assert = require('assert');
const wh = require('../js/warehouse-core.js');

let passed = 0;
function check(name, fn) {
    fn();
    passed++;
    console.log('ok -', name);
}

// ------------------------------------------------------------
// 1. Arabic Smart Normalization & Search
// ------------------------------------------------------------
check('Arabic search ignores ة/ه, ى/ي, hamzas, and tashkeel', () => {
    const items = [
        wh.sanitizeItemInput({ id: '1', name: 'مكرونة حوّاء', unit: 'كيس', quantity: 20 }),
        wh.sanitizeItemInput({ id: '2', name: 'أرز الضحى الفاخر', unit: 'كيس', quantity: 5 }),
        wh.sanitizeItemInput({ id: '3', name: 'زيت عافية إضافي', unit: 'زجاجة', quantity: 0 }),
        wh.sanitizeItemInput({ id: '4', name: 'صنف محذوف', unit: 'قطعة', quantity: 10, deleted: true })
    ];

    assert.deepStrictEqual(wh.searchItems(items, 'مكرونه حواء').map(i => i.id), ['1']);
    assert.deepStrictEqual(wh.searchItems(items, 'ارز الضحي').map(i => i.id), ['2']);
    assert.deepStrictEqual(wh.searchItems(items, 'زيت عافيه اضافي').map(i => i.id), ['3']);
    // Deleted items never appear in search
    assert.strictEqual(wh.searchItems(items, 'محذوف').length, 0);
});

check('sorting works alphabetically and by lowest stock', () => {
    const items = [
        wh.sanitizeItemInput({ id: 'a', name: 'سكر', quantity: 30 }),
        wh.sanitizeItemInput({ id: 'b', name: 'أرز', quantity: 2 }),
        wh.sanitizeItemInput({ id: 'c', name: 'زيت', quantity: 0 })
    ];

    const byLow = wh.searchItems(items, '', 'low_stock');
    assert.deepStrictEqual(byLow.map(i => i.id), ['c', 'b', 'a']);

    const byAlpha = wh.searchItems(items, '', 'alpha');
    assert.strictEqual(byAlpha[0].id, 'b'); // أرز first
});

// ------------------------------------------------------------
// 2. Stock Movements: IN, OUT, Over-Withdraw Rejection, ADJUST
// ------------------------------------------------------------
check('in movement increases stock and records before/after', () => {
    const item = wh.sanitizeItemInput({ id: 'i1', name: 'مكرونة حوا', unit: 'كيس', quantity: 10 });
    const res = wh.applyMovementToItem(item, {
        id: 'm1',
        type: 'in',
        quantity: 15,
        actor: 'إيهاب',
        note: 'توريد صباحي',
        timestamp: '2026-12-22T09:00:00Z'
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.item.quantity, 25);
    assert.strictEqual(res.movement.beforeQty, 10);
    assert.strictEqual(res.movement.afterQty, 25);
    assert.strictEqual(res.movement.delta, 15);
    assert.strictEqual(res.movement.actor, 'إيهاب');
});

check('out movement decreases stock and records actor and note', () => {
    const item = wh.sanitizeItemInput({ id: 'i1', name: 'مكرونة حوا', unit: 'كيس', quantity: 25 });
    const res = wh.applyMovementToItem(item, {
        id: 'm2',
        type: 'out',
        quantity: 7,
        actor: 'أحمد',
        note: 'طلب المحل',
        timestamp: '2026-12-22T10:00:00Z'
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.item.quantity, 18);
    assert.strictEqual(res.movement.beforeQty, 25);
    assert.strictEqual(res.movement.afterQty, 18);
    assert.strictEqual(res.movement.delta, -7);
    assert.strictEqual(res.movement.actor, 'أحمد');
    assert.strictEqual(res.movement.note, 'طلب المحل');
});

check('withdrawing more than available stock is rejected with clear Arabic error', () => {
    const item = wh.sanitizeItemInput({ id: 'i1', name: 'سكر', unit: 'كيلو', quantity: 4 });
    const res = wh.applyMovementToItem(item, {
        id: 'm3',
        type: 'out',
        quantity: 5,
        actor: 'كريم'
    });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, 'INSUFFICIENT_STOCK');
    assert.ok(res.message.includes('الرصيد المتاح'));
    assert.strictEqual(item.quantity, 4); // unchanged
});

check('manual stocktake edit creates an adjust movement rather than silent change', () => {
    const item = wh.sanitizeItemInput({ id: 'i1', name: 'شاي العروسة', unit: 'علبة', quantity: 20 });
    const res = wh.applyMovementToItem(item, {
        id: 'm4',
        type: 'adjust',
        targetQuantity: 17,
        actor: 'صاحب المحل',
        note: 'جرد آخر اليوم'
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.item.quantity, 17);
    assert.strictEqual(res.movement.type, 'adjust');
    assert.strictEqual(res.movement.beforeQty, 20);
    assert.strictEqual(res.movement.afterQty, 17);
    assert.strictEqual(res.movement.delta, -3);
    assert.strictEqual(res.movement.quantity, 3);
});

// ------------------------------------------------------------
// 3. Simulated Atomic Transactions & Concurrency
// ------------------------------------------------------------
check('two concurrent movements from two devices both apply without losing either', () => {
    // Simulates Firestore Transaction serialization: tx2 retries on tx1's committed doc.
    let cloudItem = wh.sanitizeItemInput({ id: 'i1', name: 'زيت', unit: 'زجاجة', quantity: 50 });
    const cloudMovements = {};

    function runSimulatedTx(moveReq) {
        if (cloudMovements[moveReq.id]) return { ok: true, idempotent: true };
        const res = wh.applyMovementToItem(cloudItem, moveReq);
        if (!res.ok) return res;
        cloudItem = res.item;
        cloudMovements[res.movement.id] = res.movement;
        return res;
    }

    // Device A (Phone) adds 20, Device B (Desktop) withdraws 12 concurrently
    const r1 = runSimulatedTx({ id: 'mob_1', type: 'in', quantity: 20, actor: 'تليفون' });
    const r2 = runSimulatedTx({ id: 'desk_1', type: 'out', quantity: 12, actor: 'كمبيوتر' });

    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(cloudItem.quantity, 58); // 50 + 20 - 12 = 58
    assert.strictEqual(Object.keys(cloudMovements).length, 2);

    // Retry of already committed movement is idempotent (never double-applied)
    const r1Retry = runSimulatedTx({ id: 'mob_1', type: 'in', quantity: 20, actor: 'تليفون' });
    assert.strictEqual(r1Retry.idempotent, true);
    assert.strictEqual(cloudItem.quantity, 58);
});

check('two concurrent withdrawals exceeding stock reject the second safely', () => {
    let cloudItem = wh.sanitizeItemInput({ id: 'i1', name: 'لبن', unit: 'علبة', quantity: 10 });
    const r1 = wh.applyMovementToItem(cloudItem, { id: 'm_a', type: 'out', quantity: 7, actor: 'أحمد' });
    assert.strictEqual(r1.ok, true);
    cloudItem = r1.item;

    const r2 = wh.applyMovementToItem(cloudItem, { id: 'm_b', type: 'out', quantity: 5, actor: 'محمد' });
    assert.strictEqual(r2.ok, false);
    assert.strictEqual(r2.code, 'INSUFFICIENT_STOCK');
    assert.strictEqual(cloudItem.quantity, 3);
});

// ------------------------------------------------------------
// 4. Delete Tombstones (Deleted item cannot resurrect)
// ------------------------------------------------------------
check('deleted item with tombstone cannot be resurrected by stale edit or movement', () => {
    const item = wh.sanitizeItemInput({
        id: 'i1',
        name: 'عصير',
        quantity: 12,
        updatedAt: '2026-12-22T10:00:00Z'
    });

    const delRes = wh.applyItemDelete(item, '2026-12-22T12:00:00Z', 'صاحب المحل', 'desktop');
    assert.strictEqual(delRes.ok, true);
    assert.strictEqual(delRes.item.deleted, true);

    // Stale edit from offline device before deletion timestamp
    const staleUpsert = wh.applyItemUpsert(delRes.item, {
        id: 'i1',
        name: 'عصير مانجو',
        quantity: 12,
        updatedAt: '2026-12-22T11:00:00Z'
    });
    assert.strictEqual(staleUpsert.ok, false);
    assert.strictEqual(staleUpsert.code, 'ITEM_DELETED');

    // Movement on deleted item rejected
    const movOnDel = wh.applyMovementToItem(delRes.item, { id: 'm_del', type: 'out', quantity: 2 });
    assert.strictEqual(movOnDel.ok, false);
    assert.strictEqual(movOnDel.code, 'ITEM_DELETED');
});

// ------------------------------------------------------------
// 5. Offline Pending Queue Overlay & Merge with Another Device
// ------------------------------------------------------------
check('offline movement stays visible locally and merges cleanly with another device cloud update', () => {
    // Cloud already has a movement from Desktop (-5 -> qty 45)
    const cloudItems = {
        i1: wh.sanitizeItemInput({ id: 'i1', name: 'دقيق', unit: 'كيس', quantity: 45, updatedAt: '2026-12-22T10:05:00Z' })
    };
    const cloudMovements = {
        desk_mov: {
            id: 'desk_mov', itemId: 'i1', itemName: 'دقيق', unit: 'كيس',
            type: 'out', quantity: 5, delta: -5, beforeQty: 50, afterQty: 45,
            actor: 'الكمبيوتر', date: '2026-12-22', timestamp: '2026-12-22T10:05:00Z'
        }
    };

    // Phone queued an offline movement (+10) while disconnected
    const pendingOps = [
        {
            opId: 'op1',
            opType: 'movement',
            movement: {
                id: 'mob_offline_1', itemId: 'i1', itemName: 'دقيق', unit: 'كيس',
                type: 'in', quantity: 10, actor: 'الموبايل',
                date: '2026-12-22', timestamp: '2026-12-22T10:06:00Z'
            }
        }
    ];

    const merged = wh.applyPendingQueue(cloudItems, cloudMovements, pendingOps);
    assert.strictEqual(merged.items.i1.quantity, 55); // 45 + 10 (neither desktop's -5 nor mobile's +10 lost!)
    assert.ok(merged.movements.desk_mov);
    assert.ok(merged.movements.mob_offline_1);
});

// ------------------------------------------------------------
// 6. Reports: Today, Week, Custom Range & Stock Valuation
// ------------------------------------------------------------
check('period report computes today, week, custom date range, and cost/sell valuation accurately', () => {
    const items = [
        wh.sanitizeItemInput({ id: 'i1', name: 'مكرونة', unit: 'كيس', quantity: 10, minStock: 5, costPrice: 12, sellPrice: 15 }),
        wh.sanitizeItemInput({ id: 'i2', name: 'زيت', unit: 'زجاجة', quantity: 3, minStock: 5, costPrice: 50, sellPrice: 60 }),
        wh.sanitizeItemInput({ id: 'i3', name: 'سكر', unit: 'كيلو', quantity: 0, minStock: 5 })
    ];
    const movements = [
        // Today: 2026-12-22
        { id: 'm1', itemId: 'i1', itemName: 'مكرونة', type: 'in', quantity: 20, delta: 20, date: '2026-12-22', timestamp: '2026-12-22T08:00:00Z' },
        { id: 'm2', itemId: 'i1', itemName: 'مكرونة', type: 'out', quantity: 6, delta: -6, date: '2026-12-22', timestamp: '2026-12-22T10:00:00Z' },
        // 3 days ago (within week)
        { id: 'm3', itemId: 'i2', itemName: 'زيت', type: 'out', quantity: 4, delta: -4, date: '2026-12-19', timestamp: '2026-12-19T12:00:00Z' },
        // 20 days ago (outside week, inside month)
        { id: 'm4', itemId: 'i2', itemName: 'زيت', type: 'in', quantity: 30, delta: 30, date: '2026-12-02', timestamp: '2026-12-02T12:00:00Z' }
    ];

    const rep = wh.buildPeriodReport(items, movements, '2026-12-01', '2026-12-22', '2026-12-22');
    assert.strictEqual(rep.totalItems, 3);
    assert.strictEqual(rep.totalPieces, 13); // 10 + 3 + 0
    assert.strictEqual(rep.outOfStockCount, 1);
    assert.strictEqual(rep.lowStockCount, 1);
    assert.strictEqual(rep.todayIn, 20);
    assert.strictEqual(rep.todayOut, 6);
    assert.strictEqual(rep.weekOut, 10); // 6 + 4
    assert.strictEqual(rep.periodIn, 50); // 20 + 30
    assert.strictEqual(rep.periodOut, 10); // 6 + 4
    // Valuation: (10*12 + 3*50) = 270 cost, (10*15 + 3*60) = 330 sell
    assert.strictEqual(rep.totalCostValue, 270);
    assert.strictEqual(rep.totalSellValue, 330);
    assert.strictEqual(rep.costPricedCount, 2);
});

// ------------------------------------------------------------
// 7. Quick Chat Phrase Parser (Prepared for Phase 6 / Muse)
// ------------------------------------------------------------
check('parses Egyptian Arabic quick stock phrase correctly', () => {
    const parsed = wh.parseQuickWarehouseMessage('مكرونة حوا عندي في المخزن 79');
    assert.ok(parsed);
    assert.strictEqual(parsed.name, 'مكرونة حوا');
    assert.strictEqual(parsed.quantity, 79);
    assert.strictEqual(parsed.unit, 'قطعة');

    const parsed2 = wh.parseQuickWarehouseMessage('ضيف 50 كرتونة زيت عافية للمخزن');
    assert.ok(parsed2);
    assert.strictEqual(parsed2.name, 'زيت عافية');
    assert.strictEqual(parsed2.quantity, 50);
    assert.strictEqual(parsed2.unit, 'كرتونة');
});


// ------------------------------------------------------------
// 8. Cost-value privacy settings & device permissions
// ------------------------------------------------------------
check('cost value defaults visible and global hide wins over device permission', () => {
    assert.strictEqual(wh.normalizeWarehouseSettings(null).showCostValue, true);
    assert.strictEqual(wh.normalizeWarehouseSettings({}).showCostValue, true);
    assert.strictEqual(wh.normalizeWarehouseSettings({ showCostValue: false }).showCostValue, false);
    const device = wh.sanitizeWarehouseDevice({ id: 'd1', appType: 'mobile', status: 'approved',
        permissions: { viewCostValue: true, withdraw: true } });
    assert.strictEqual(wh.canViewCostValue({ showCostValue: true }, device), true);
    assert.strictEqual(wh.canViewCostValue({ showCostValue: false }, device), false);
    const hiddenDevice = wh.sanitizeWarehouseDevice({ id: 'd2', appType: 'mobile', status: 'approved',
        permissions: { viewCostValue: false, withdraw: true } });
    assert.strictEqual(wh.canViewCostValue({ showCostValue: true }, hiddenDevice), false);
});

check('device status, online window and withdraw permission', () => {
    const now = Date.parse('2026-12-23T18:00:00.000Z');
    const fresh = wh.sanitizeWarehouseDevice({ id: 'd1', appType: 'mobile', status: 'approved',
        lastSeenAt: '2026-12-23T17:59:30.000Z' });
    const stale = wh.sanitizeWarehouseDevice({ id: 'd2', appType: 'desktop', status: 'approved',
        lastSeenAt: '2026-12-23T17:50:00.000Z' });
    assert.strictEqual(wh.isDeviceOnline(fresh, now), true);
    assert.strictEqual(wh.isDeviceOnline(stale, now), false);
    assert.strictEqual(wh.canDeviceWithdraw(fresh), true);
    const pending = wh.sanitizeWarehouseDevice({ id: 'd3', appType: 'mobile', status: 'pending' });
    assert.strictEqual(wh.deviceAccessState(pending), 'pending');
    assert.strictEqual(wh.canDeviceWithdraw(pending), false);
    const blocked = wh.sanitizeWarehouseDevice({ id: 'd4', appType: 'mobile', status: 'approved',
        permissions: { withdraw: false } });
    assert.strictEqual(wh.canDeviceWithdraw(blocked), false);
    const admin = wh.sanitizeWarehouseDevice({ id: 'd5', appType: 'admin', status: 'pending' });
    assert.strictEqual(admin.status, 'approved');
    assert.strictEqual(wh.canDeviceWithdraw(admin), true);
});

check('storage usage estimate groups, totals and percent', () => {
    const usage = wh.estimateStorageUsage([
        { key: 'items', label: 'الأصناف', docs: [{ id: 'a', name: 'سكر' }, { id: 'b', name: 'أرز' }] },
        { key: 'devices', label: 'الأجهزة', docs: [{ id: 'd1' }] },
        { key: 'settings', label: 'الإعدادات', docs: [] }
    ]);
    assert.strictEqual(usage.totalDocs, 3);
    assert.strictEqual(usage.groups[0].count, 2);
    assert.ok(usage.groups[0].bytes > usage.groups[1].bytes);
    assert.strictEqual(usage.totalBytes, usage.groups.reduce((s, g) => s + g.bytes, 0));
    assert.ok(usage.percent > 0 && usage.percent < 0.01);
    assert.strictEqual(wh.formatBytes(512), '512 بايت');
    assert.ok(wh.formatBytes(2048).includes('كيلوبايت'));
    assert.ok(wh.formatBytes(2 * 1024 * 1024).includes('ميجا'));
});

console.log(`\n${passed} warehouse tests passed`);
