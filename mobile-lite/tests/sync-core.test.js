// Run: node tests/sync-core.test.js
'use strict';
const assert = require('assert');
const core = require('../js/sync-core.js');

let passed = 0;
function check(name, fn) {
    fn();
    passed++;
    console.log('ok -', name);
}

const desktopRecord = { id: 'desk-1', bottom: 100, timestamp: '2026-12-22T10:00:00Z' };
const mobileRecord = { id: 'mob-1', bottom: 50, timestamp: '2026-12-22T10:00:05Z' };

check('mobile upsert keeps concurrent desktop record', () => {
    const state = core.applyUpsert([desktopRecord], mobileRecord, []);
    assert.deepStrictEqual(state.records.map(r => r.id), ['desk-1', 'mob-1']);
});

check('newer edit wins, stale edit loses', () => {
    const cloud = [{ id: 'a', bottom: 200, lastModified: '2026-12-22T11:00:00Z' }];
    const stale = { id: 'a', bottom: 150, lastModified: '2026-12-22T10:00:00Z' };
    assert.strictEqual(core.applyUpsert(cloud, stale, []).records[0].bottom, 200);
    const fresh = { id: 'a', bottom: 250, lastModified: '2026-12-22T12:00:00Z' };
    assert.strictEqual(core.applyUpsert(cloud, fresh, []).records[0].bottom, 250);
});

check('delete removes record and records tombstone', () => {
    const state = core.applyDelete([desktopRecord, mobileRecord], 'mob-1', '2026-12-22T12:00:00Z', []);
    assert.deepStrictEqual(state.records.map(r => r.id), ['desk-1']);
    assert.strictEqual(state.tombstones[0].id, 'mob-1');
});

check('stale upsert cannot resurrect a deleted record', () => {
    const tombstones = [{ id: 'mob-1', deletedAt: '2026-12-22T12:00:00Z' }];
    const state = core.applyUpsert([desktopRecord], mobileRecord, tombstones);
    assert.deepStrictEqual(state.records.map(r => r.id), ['desk-1']);
});

check('upsert after delete re-creates and clears tombstone', () => {
    const tombstones = [{ id: 'mob-1', deletedAt: '2026-12-22T12:00:00Z' }];
    const recreated = { id: 'mob-1', bottom: 75, lastModified: '2026-12-22T13:00:00Z' };
    const state = core.applyUpsert([desktopRecord], recreated, tombstones);
    assert.deepStrictEqual(state.records.map(r => r.id), ['desk-1', 'mob-1']);
    assert.strictEqual(state.tombstones.length, 0);
});

check('pending ops overlay a cloud snapshot without wiping local work', () => {
    const ops = [
        { type: 'upsert', record: mobileRecord },
        { type: 'delete', recordId: 'desk-1', deletedAt: '2026-12-22T12:30:00Z' }
    ];
    const state = core.applyPendingOps([desktopRecord], ops, []);
    assert.deepStrictEqual(state.records.map(r => r.id), ['mob-1']);
});

check('cloud tombstone hides record in snapshot', () => {
    const tombstones = [{ id: 'desk-1', deletedAt: '2026-12-22T12:00:00Z' }];
    const state = core.applyPendingOps([desktopRecord, mobileRecord], [], tombstones);
    assert.deepStrictEqual(state.records.map(r => r.id), ['mob-1']);
});

check('numeric and string ids match', () => {
    const cloud = [{ id: 123, bottom: 10, timestamp: '2026-12-22T10:00:00Z' }];
    const edit = { id: '123', bottom: 20, lastModified: '2026-12-22T11:00:00Z' };
    const state = core.applyUpsert(cloud, edit, []);
    assert.strictEqual(state.records.length, 1);
    assert.strictEqual(state.records[0].bottom, 20);
});

console.log(`\n${passed} tests passed`);
