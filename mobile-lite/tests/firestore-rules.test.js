// Run: node mobile-lite/tests/firestore-rules.test.js
// Guards the PROPOSED Firestore rules against the write shapes the
// code actually produces (reviewed 2026-12-23). The rules file is
// not deployed by anything here; this only stops regressions in
// the proposal text.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const rules = fs.readFileSync(path.join(__dirname, '../firestore-rules-proposed.txt'), 'utf8');
const risks = fs.readFileSync(path.join(__dirname, '../firestore-rules-risks.md'), 'utf8');
const core = require('../js/warehouse-core.js');

function block(collection) {
    const start = rules.indexOf('match /' + collection + '/');
    assert.ok(start !== -1, 'rules cover ' + collection);
    const rest = rules.slice(start);
    const next = rest.indexOf('\n      match /', 10);
    return next === -1 ? rest : rest.slice(0, next);
}

// 1) Every current collection is present, nested under users/{serial}.
for (const col of ['accounting', 'devices', 'warehouse_items', 'warehouse_movements',
    'warehouse_photos', 'warehouse_meta', 'warehouse_settings',
    'warehouse_devices', 'warehouse_notifications',
    'shared_shortages', 'shared_shortage_reads']) {
    block(col);
}
assert.ok(rules.includes('match /users/{serial}'));
assert.ok(rules.includes('match /{document=**}'), 'catch-all deny present');
console.log('ok - all eleven collections covered under users/{serial}');

// 2) Shapes the code writes must pass the stated checks.
const notif = core.sanitizeWarehouseNotification({
    title: 'منتج جديد في المخزن: سكر', body: 'اتضاف', type: 'new_product',
    createdByDeviceId: 'dev1', excludeDeviceId: 'dev1'
});
assert.ok(notif.title.length > 0 && notif.title.length <= 160);
assert.ok(notif.body.length <= 1000);
assert.strictEqual(notif.audience, 'approved_devices');
assert.strictEqual(notif.pushStatus, 'pending_server');
const notifBlock = block('warehouse_notifications');
for (const field of ['title', 'body', 'type', 'audience', 'createdByDeviceId',
    'excludeDeviceId', 'pushStatus']) {
    assert.ok(notifBlock.includes('request.resource.data.' + field),
        'notification rule checks ' + field);
}
assert.ok(notifBlock.includes("hasOnly(['pushStatus', 'pushSentAt', 'pushError', 'pushDeliveredCount', 'pushResult'])"),
    'push server status update allowed');

const device = core.sanitizeWarehouseDevice({ id: 'd1', appType: 'mobile', status: 'pending' });
assert.ok(['admin', 'mobile', 'desktop'].includes(device.appType));
assert.ok(['pending', 'approved', 'rejected'].includes(device.status));

const item = core.sanitizeItemInput({ name: 'سكر', quantity: 5 });
assert.strictEqual(typeof item.name, 'string');
assert.ok(item.quantity >= 0);
console.log('ok - sanitised item/device/notification shapes fit the rules');

// 3) The seven reviewed conflicts stay fixed.
assert.ok(/accounting[\s\S]*?allow get, list/.test(rules),
    'accounting list allowed (limit(1) serial check)');
assert.ok(block('devices').includes('allow get, list, create, update, delete'),
    'legacy devices list + permanent delete allowed');
assert.ok(block('warehouse_items').includes('request.resource.data.deleted == true'),
    'item tombstone without name/quantity allowed');
assert.ok(block('warehouse_movements').includes('request.resource.data == resource.data'),
    'idempotent movement rewrite allowed, other updates denied');
assert.ok(block('warehouse_photos').includes('900000'),
    'gallery photo cap fits 900px compression');
assert.ok(block('warehouse_photos').includes('request.resource.data.deleted == true'),
    'photo tombstone create allowed');
assert.ok(block('warehouse_devices').includes("!('appType' in request.resource.data)") &&
    block('warehouse_devices').includes("!('status' in request.resource.data)"),
    'partial device merge writes (heartbeat/name/permissions) allowed');
assert.ok(notifBlock.includes('allow update') &&
    notifBlock.split('allow update')[1].includes('request.resource.data.title is string'),
    'notification batch-retry overwrite allowed with valid shape');
console.log('ok - reviewed rule conflicts stay fixed');

// 4) Hard deletes of warehouse history stay denied; shop list denied.
for (const col of ['warehouse_items', 'warehouse_movements', 'warehouse_photos',
    'warehouse_meta', 'warehouse_settings', 'warehouse_devices',
    'warehouse_notifications', 'accounting', 'shared_shortages', 'shared_shortage_reads']) {
    assert.ok(block(col).includes('allow delete: if false') ||
        block(col).includes('delete: if false'), col + ' delete denied');
}
assert.ok(rules.includes('allow list: if false'), 'users list denied');
console.log('ok - destructive deletes and shop listing stay denied');

// 5) Companion doc explains risks, playground trial and rollback.
for (const needle of ['Rules Playground', 'التراجع', 'لم تُنشر', 'Firebase Auth']) {
    assert.ok(risks.includes(needle), 'risks doc mentions ' + needle);
}
console.log('ok - risks/playground/rollback companion doc present');

console.log('\n5 firestore rules tests passed');

// 5) Shared shortages + read receipts + shortage notification type.
assert.ok(notifBlock.includes("'shortage'"), 'shortage notification type allowed');
assert.ok(block('shared_shortages').includes('request.resource.data.text is string'));
assert.ok(block('shared_shortage_reads').includes('request.resource.data.lastReadAt is string'));
console.log('ok - shared shortages and read receipts covered');
