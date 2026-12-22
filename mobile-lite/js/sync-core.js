// Bayan Mobile Lite - pure sync merge logic (no browser/Firebase dependencies).
// Loaded before mobile-app.js in the browser; also require()-able from Node tests.
(function (global) {
    'use strict';

    function recordKey(record) {
        return record && record.id !== undefined && record.id !== null ? String(record.id) : null;
    }

    function recordTime(record) {
        if (!record) return 0;
        var raw = record.lastModified || record.lastEditTime || record.timestamp || record.createdAt || '';
        var parsed = Date.parse(raw);
        return Number.isNaN(parsed) ? 0 : parsed;
    }

    function normalizeTombstones(list) {
        var seen = {};
        var out = [];
        (Array.isArray(list) ? list : []).forEach(function (item) {
            var id = item && typeof item === 'object' ? item.id : item;
            if (id === undefined || id === null) return;
            var key = String(id);
            if (seen[key]) return;
            seen[key] = true;
            out.push({
                id: id,
                deletedAt: (item && item.deletedAt) || new Date(0).toISOString()
            });
        });
        return out.slice(-500);
    }

    function tombstoneKeys(list) {
        var keys = {};
        normalizeTombstones(list).forEach(function (item) { keys[String(item.id)] = true; });
        return keys;
    }

    // Apply one upsert to a cloud record list without dropping other devices' records.
    // A newer cloud copy of the same record wins over a stale local edit.
    function applyUpsert(cloudRecords, record, tombstones) {
        var records = (Array.isArray(cloudRecords) ? cloudRecords : []).slice();
        var key = recordKey(record);
        if (!key) return { records: records, tombstones: normalizeTombstones(tombstones) };

        var normalized = normalizeTombstones(tombstones);
        var tombstone = normalized.find(function (item) { return String(item.id) === key; });
        if (tombstone) {
            var deletedAt = Date.parse(tombstone.deletedAt) || 0;
            if (recordTime(record) <= deletedAt) {
                // Deleted on another device after this edit was queued.
                return {
                    records: records.filter(function (r) { return recordKey(r) !== key; }),
                    tombstones: normalized
                };
            }
            // This upsert happened after the delete (e.g. re-created on the
            // same device): it wins and clears the tombstone.
            normalized = normalized.filter(function (item) { return String(item.id) !== key; });
        }

        var idx = records.findIndex(function (r) { return recordKey(r) === key; });
        if (idx === -1) {
            records.push(record);
        } else if (recordTime(record) >= recordTime(records[idx])) {
            records[idx] = record;
        }
        return { records: records, tombstones: normalized };
    }

    function applyDelete(cloudRecords, recordId, deletedAt, tombstones) {
        var key = String(recordId);
        var nextTombstones = normalizeTombstones(tombstones).filter(function (item) {
            return String(item.id) !== key;
        });
        nextTombstones.push({ id: recordId, deletedAt: deletedAt || new Date().toISOString() });
        return {
            records: (Array.isArray(cloudRecords) ? cloudRecords : []).filter(function (r) {
                return recordKey(r) !== key;
            }),
            tombstones: normalizeTombstones(nextTombstones)
        };
    }

    // Overlay this device's not-yet-synced operations on top of a cloud snapshot,
    // so a snapshot can never wipe a locally saved operation.
    function applyPendingOps(cloudRecords, ops, tombstones) {
        var state = {
            records: (Array.isArray(cloudRecords) ? cloudRecords : []).filter(function (r) {
                return !tombstoneKeys(tombstones)[recordKey(r)];
            }),
            tombstones: normalizeTombstones(tombstones)
        };
        (Array.isArray(ops) ? ops : []).forEach(function (op) {
            if (!op) return;
            if (op.type === 'upsert' && op.record) {
                // A pending local upsert is this device's newest intent: if a
                // tombstone exists for it, the upsert was queued after the
                // delete on this device, so clear that tombstone first.
                var key = recordKey(op.record);
                state.tombstones = state.tombstones.filter(function (item) {
                    return String(item.id) !== key;
                });
                state = applyUpsert(state.records, op.record, state.tombstones);
            } else if (op.type === 'delete') {
                state = applyDelete(state.records, op.recordId, op.deletedAt, state.tombstones);
            }
        });
        return state;
    }

    var api = {
        recordKey: recordKey,
        recordTime: recordTime,
        normalizeTombstones: normalizeTombstones,
        applyUpsert: applyUpsert,
        applyDelete: applyDelete,
        applyPendingOps: applyPendingOps
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    global.BayanSyncCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
