// Bayan Warehouse («مخزني») - pure domain, sync, search & reporting engine.
// Zero browser or Firebase dependencies; loaded in mobile-lite & desktop, and require()-able in Node tests.
(function (global) {
    'use strict';

    var ARABIC_INDIC_DIGITS = {
        '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
        '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
        '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
        '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9'
    };

    var DEFAULT_MIN_STOCK = 5;

    function toAsciiDigits(str) {
        return String(str === null || str === undefined ? '' : str).replace(/[٠-٩۰-۹]/g, function (ch) {
            return ARABIC_INDIC_DIGITS[ch] || ch;
        });
    }

    function normalizeArabic(text) {
        if (text === null || text === undefined) return '';
        var s = toAsciiDigits(String(text));
        // Remove Arabic diacritics (tashkeel) and tatweel
        s = s.replace(/[\u064B-\u065F\u0670\u0640]/g, '');
        // Normalize Alef variants
        s = s.replace(/[أإآٱ]/g, 'ا');
        // Normalize Teh Marbuta -> Heh
        s = s.replace(/ة/g, 'ه');
        // Normalize Alef Maksura -> Yeh
        s = s.replace(/ى/g, 'ي');
        // Normalize Hamza on Waw/Yeh
        s = s.replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');
        // Collapse punctuation/whitespace
        s = s.replace(/\s+/g, ' ').trim().toLowerCase();
        return s;
    }

    function toNumber(val, fallback) {
        if (val === null || val === undefined || val === '') return fallback;
        var cleaned = toAsciiDigits(String(val)).replace(/,/g, '').trim();
        var num = Number(cleaned);
        return Number.isFinite(num) ? num : fallback;
    }

    function toOptionalPrice(val) {
        if (val === null || val === undefined || val === '') return null;
        var num = toNumber(val, NaN);
        if (!Number.isFinite(num) || num < 0) return null;
        return Math.round(num * 100) / 100;
    }

    function roundQty(val) {
        var num = toNumber(val, 0);
        if (!Number.isFinite(num)) return 0;
        return Math.round(num * 1000) / 1000;
    }

    function isoNow(now) {
        if (typeof now === 'string' && now) return now;
        if (now instanceof Date) return now.toISOString();
        return new Date().toISOString();
    }

    function localDateStr(dateInput) {
        if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
            return dateInput;
        }
        var d = dateInput ? new Date(dateInput) : new Date();
        if (Number.isNaN(d.getTime())) d = new Date();
        var y = d.getFullYear();
        var m = String(d.getMonth() + 1).padStart(2, '0');
        var day = String(d.getDate()).padStart(2, '0');
        return y + '-' + m + '-' + day;
    }

    function shiftDateStr(baseDateStr, offsetDays) {
        var parts = localDateStr(baseDateStr).split('-').map(Number);
        var d = new Date(parts[0], parts[1] - 1, parts[2]);
        d.setDate(d.getDate() + offsetDays);
        return localDateStr(d);
    }

    // Period presets for reports dropdown (week starts Saturday, Egypt).
    var PERIOD_PRESETS = [
        { key: 'today', label: 'اليوم' },
        { key: 'yesterday', label: 'أمس' },
        { key: 'current_week', label: 'الأسبوع الحالي' },
        { key: 'last_week', label: 'الأسبوع السابق' },
        { key: 'last_7', label: 'آخر 7 أيام' },
        { key: 'last_30', label: 'آخر 30 يوم' },
        { key: 'current_year', label: 'العام الحالي' },
        { key: 'last_year', label: 'العام السابق' },
        { key: 'custom', label: 'فترة مخصصة' }
    ];

    function presetRange(key, referenceToday) {
        var today = localDateStr(referenceToday || new Date());
        var parts = today.split('-').map(Number);
        var d = new Date(parts[0], parts[1] - 1, parts[2]);
        var sinceSat = (d.getDay() + 1) % 7;
        var weekStart = shiftDateStr(today, -sinceSat);
        switch (key) {
            case 'today': return { start: today, end: today };
            case 'yesterday': { var y = shiftDateStr(today, -1); return { start: y, end: y }; }
            case 'current_week': return { start: weekStart, end: today };
            case 'last_week': return { start: shiftDateStr(weekStart, -7), end: shiftDateStr(weekStart, -1) };
            case 'last_7': return { start: shiftDateStr(today, -6), end: today };
            case 'last_30': return { start: shiftDateStr(today, -29), end: today };
            case 'current_year': return { start: parts[0] + '-01-01', end: today };
            case 'last_year': return { start: (parts[0] - 1) + '-01-01', end: (parts[0] - 1) + '-12-31' };
            default: return null;
        }
    }

    function generateId(prefix) {
        return (prefix || 'wh') + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    }

    function parseTimestampMs(raw) {
        if (!raw) return 0;
        var ms = Date.parse(raw);
        return Number.isNaN(ms) ? 0 : ms;
    }

    function itemTime(item) {
        if (!item) return 0;
        return parseTimestampMs(item.updatedAt || item.deletedAt || item.createdAt || '');
    }

    function sanitizeItemInput(input, now) {
        var ts = isoNow(now);
        var name = String((input && input.name) || '').trim();
        var unit = String((input && input.unit) || 'قطعة').trim() || 'قطعة';
        var quantity = Math.max(0, roundQty(input && input.quantity !== undefined ? input.quantity : 0));
        var minStockRaw = toNumber(input && input.minStock, DEFAULT_MIN_STOCK);
        var minStock = Number.isFinite(minStockRaw) && minStockRaw >= 0 ? roundQty(minStockRaw) : DEFAULT_MIN_STOCK;

        return {
            id: (input && input.id) ? String(input.id) : generateId('wh_item'),
            name: name,
            normalizedName: normalizeArabic(name),
            unit: unit,
            quantity: quantity,
            minStock: minStock,
            wholesalePrice: toOptionalPrice(input && input.wholesalePrice),
            retailPrice: toOptionalPrice(input && input.retailPrice),
            sellPrice: toOptionalPrice(input && input.sellPrice) !== null
                ? toOptionalPrice(input && input.sellPrice)
                : (toOptionalPrice(input && input.retailPrice) !== null
                    ? toOptionalPrice(input && input.retailPrice)
                    : toOptionalPrice(input && input.wholesalePrice)),
            costPrice: toOptionalPrice(input && input.costPrice),
            photoData: typeof (input && input.photoData) === 'string' ? input.photoData : '',
            barcode: String((input && input.barcode) || '').trim(),
            notes: String((input && input.notes) || '').trim(),
            deleted: Boolean(input && input.deleted),
            deletedAt: (input && input.deletedAt) || null,
            deletedBy: (input && input.deletedBy) || null,
            createdAt: (input && input.createdAt) || ts,
            createdBy: String((input && input.createdBy) || 'صاحب المحل').trim() || 'صاحب المحل',
            updatedAt: (input && input.updatedAt) || ts,
            updatedBy: String((input && input.updatedBy) || (input && input.createdBy) || 'صاحب المحل').trim() || 'صاحب المحل',
            lastDevice: String((input && input.lastDevice) || 'mobile-lite')
        };
    }

    function getStockStatus(item) {
        if (!item || item.deleted) return 'deleted';
        var qty = roundQty(item.quantity);
        var minStock = toNumber(item.minStock, DEFAULT_MIN_STOCK);
        if (qty <= 0) return 'out';
        if (qty <= minStock) return 'low';
        return 'ok';
    }

    // Apply a single item upsert (create or metadata update) respecting tombstones.
    // Prevents stale updates from resurrecting a deleted item.
    function applyItemUpsert(existingItem, incomingItem) {
        if (!incomingItem || !incomingItem.id) {
            return { ok: false, code: 'INVALID_ITEM', message: 'بيانات الصنف مش كاملة' };
        }
        var incoming = sanitizeItemInput(incomingItem, incomingItem.updatedAt);
        if (!incoming.name && !incoming.deleted) {
            return { ok: false, code: 'EMPTY_NAME', message: 'اكتب اسم الصنف الأول' };
        }

        if (!existingItem) {
            return { ok: true, item: incoming };
        }

        if (existingItem.deleted) {
            var deletedMs = parseTimestampMs(existingItem.deletedAt || existingItem.updatedAt);
            var incomingMs = parseTimestampMs(incoming.updatedAt || incoming.createdAt);
            if (!incoming.forceResurrect && incomingMs <= deletedMs) {
                return {
                    ok: false,
                    code: 'ITEM_DELETED',
                    message: 'الصنف ده اتمسح من جهاز تاني ومينفعش يتعدل',
                    item: existingItem
                };
            }
        }

        var existingMs = itemTime(existingItem);
        var nextMs = itemTime(incoming);
        if (existingMs > nextMs) {
            return { ok: true, item: existingItem, skippedStale: true };
        }

        var merged = Object.assign({}, existingItem, incoming, {
            id: String(existingItem.id),
            createdAt: existingItem.createdAt || incoming.createdAt,
            createdBy: existingItem.createdBy || incoming.createdBy,
            normalizedName: normalizeArabic(incoming.name || existingItem.name),
            notes: incoming.notes !== undefined ? String(incoming.notes || '') : (existingItem.notes || ''),
            deleted: false,
            deletedAt: null,
            deletedBy: null
        });

        return { ok: true, item: merged };
    }

    // Soft-delete an item with a tombstone timestamp so old/offline devices cannot resurrect it.
    function applyItemDelete(existingItem, deletedAt, actor, device) {
        var ts = isoNow(deletedAt);
        var who = String(actor || 'صاحب المحل').trim() || 'صاحب المحل';
        if (!existingItem) {
            return {
                ok: true,
                item: {
                    id: '',
                    deleted: true,
                    deletedAt: ts,
                    deletedBy: who,
                    updatedAt: ts,
                    updatedBy: who,
                    lastDevice: device || 'mobile-lite'
                }
            };
        }
        var existingDeletedMs = existingItem.deleted ? parseTimestampMs(existingItem.deletedAt) : 0;
        var nextDeletedMs = parseTimestampMs(ts);
        var finalDeletedAt = existingDeletedMs > nextDeletedMs ? existingItem.deletedAt : ts;

        return {
            ok: true,
            item: Object.assign({}, existingItem, {
                deleted: true,
                deletedAt: finalDeletedAt,
                deletedBy: who,
                updatedAt: finalDeletedAt,
                updatedBy: who,
                lastDevice: device || existingItem.lastDevice || 'mobile-lite'
            })
        };
    }

    // Apply an inventory movement ('in', 'out', 'adjust') atomically to an item.
    // Returns { ok: true, item, movement } or { ok: false, code, message }.
    function applyMovementToItem(existingItem, moveReq) {
        if (!existingItem) {
            return { ok: false, code: 'ITEM_NOT_FOUND', message: 'الصنف ده مش موجود في المخزن' };
        }
        if (existingItem.deleted) {
            return { ok: false, code: 'ITEM_DELETED', message: 'الصنف ده اتمسح من المخزن ومينفعش تسجل عليه حركة' };
        }
        if (!moveReq || !moveReq.type) {
            return { ok: false, code: 'INVALID_MOVEMENT', message: 'نوع الحركة مش محدد' };
        }

        var type = String(moveReq.type);
        if (type !== 'in' && type !== 'out' && type !== 'adjust') {
            return { ok: false, code: 'INVALID_MOVEMENT_TYPE', message: 'نوع الحركة غير مدعوم' };
        }

        var beforeQty = Math.max(0, roundQty(existingItem.quantity));
        var afterQty = beforeQty;
        var delta = 0;
        var movedQty = 0;

        if (type === 'in') {
            movedQty = roundQty(moveReq.quantity);
            if (!(movedQty > 0)) {
                return { ok: false, code: 'INVALID_QTY', message: 'لازم تكتب كمية أكبر من صفر للوارد' };
            }
            delta = movedQty;
            afterQty = roundQty(beforeQty + movedQty);
        } else if (type === 'out') {
            movedQty = roundQty(moveReq.quantity);
            if (!(movedQty > 0)) {
                return { ok: false, code: 'INVALID_QTY', message: 'لازم تكتب كمية أكبر من صفر للسحب' };
            }
            if (movedQty > beforeQty) {
                return {
                    ok: false,
                    code: 'INSUFFICIENT_STOCK',
                    message: 'ما ينفعش تسحب ' + movedQty + ' ' + (existingItem.unit || 'قطعة') + ' — الرصيد المتاح حاليًا ' + beforeQty + ' فقط!'
                };
            }
            delta = -movedQty;
            afterQty = roundQty(beforeQty - movedQty);
        } else if (type === 'adjust') {
            var targetQty = toNumber(moveReq.targetQuantity, NaN);
            if (!Number.isFinite(targetQty) || targetQty < 0) {
                return { ok: false, code: 'INVALID_QTY', message: 'الرصيد الجديد في التسوية لازم يكون صفر أو أكبر' };
            }
            afterQty = roundQty(targetQty);
            delta = roundQty(afterQty - beforeQty);
            movedQty = Math.abs(delta);
            if (delta === 0) {
                return { ok: false, code: 'NO_CHANGE', message: 'الرصيد زي ما هو ما اتغيرش' };
            }
        }

        var ts = isoNow(moveReq.timestamp);
        var date = moveReq.date ? localDateStr(moveReq.date) : localDateStr(ts);
        var actor = String(moveReq.actor || '').trim() || 'غير محدد';
        var note = String(moveReq.note || '').trim();
        var device = String(moveReq.device || 'mobile-lite');
        var moveId = String(moveReq.id || generateId('wh_mov'));

        var movement = {
            id: moveId,
            itemId: String(existingItem.id),
            itemName: existingItem.name,
            unit: existingItem.unit || 'قطعة',
            type: type,
            quantity: movedQty,
            delta: delta,
            beforeQty: beforeQty,
            afterQty: afterQty,
            actor: actor,
            note: note,
            date: date,
            timestamp: ts,
            device: device
        };

        var updatedItem = Object.assign({}, existingItem, {
            quantity: afterQty,
            updatedAt: ts,
            updatedBy: actor,
            lastDevice: device
        });

        return { ok: true, item: updatedItem, movement: movement };
    }

    // Overlay locally queued offline operations on top of cloud maps so UI shows
    // local work immediately and cloud snapshots never wipe unsynced changes.
    function applyPendingQueue(cloudItemsMap, cloudMovementsMap, pendingOps) {
        var items = {};
        var movements = {};

        Object.keys(cloudItemsMap || {}).forEach(function (k) {
            if (cloudItemsMap[k]) items[k] = Object.assign({}, cloudItemsMap[k]);
        });
        Object.keys(cloudMovementsMap || {}).forEach(function (k) {
            if (cloudMovementsMap[k]) movements[k] = Object.assign({}, cloudMovementsMap[k]);
        });

        (Array.isArray(pendingOps) ? pendingOps : []).forEach(function (op) {
            if (!op || !op.opType) return;

            if (op.opType === 'create_item' && op.item) {
                var id = String(op.item.id);
                // If already synced with initial movement, skip re-applying initial movement
                var alreadyInCloud = Boolean(items[id] && (!op.initialMovementId || movements[op.initialMovementId]));
                if (!alreadyInCloud) {
                    var resCreate = applyItemUpsert(items[id], op.item);
                    if (resCreate.ok && resCreate.item) {
                        items[id] = resCreate.item;
                        if (op.initialMovement && !movements[op.initialMovement.id]) {
                            movements[op.initialMovement.id] = Object.assign({}, op.initialMovement);
                        }
                    }
                }
            } else if (op.opType === 'update_item' && op.itemId && op.patch) {
                var target = items[op.itemId];
                if (target && !target.deleted) {
                    var nextItem = Object.assign({}, target, op.patch, {
                        id: target.id,
                        quantity: target.quantity // quantity changes only via movement below
                    });
                    nextItem.normalizedName = normalizeArabic(nextItem.name);
                    var resUpd = applyItemUpsert(target, nextItem);
                    if (resUpd.ok && resUpd.item) {
                        items[op.itemId] = resUpd.item;
                    }
                    if (op.adjustMovement && !movements[op.adjustMovement.id]) {
                        var resAdj = applyMovementToItem(items[op.itemId], op.adjustMovement);
                        if (resAdj.ok) {
                            items[op.itemId] = resAdj.item;
                            movements[resAdj.movement.id] = resAdj.movement;
                        }
                    }
                }
            } else if (op.opType === 'delete_item' && op.itemId) {
                var existing = items[op.itemId];
                var resDel = applyItemDelete(existing || { id: op.itemId }, op.deletedAt, op.actor, op.device);
                if (resDel.ok && resDel.item) {
                    resDel.item.id = op.itemId;
                    items[op.itemId] = resDel.item;
                }
            } else if (op.opType === 'movement' && op.movement) {
                var movId = String(op.movement.id);
                if (movements[movId]) return; // idempotent: already synced
                var item = items[op.movement.itemId];
                if (!item || item.deleted) return;
                var resMov = applyMovementToItem(item, op.movement);
                if (resMov.ok) {
                    items[resMov.item.id] = resMov.item;
                    movements[resMov.movement.id] = resMov.movement;
                }
            }
        });

        return { items: items, movements: movements };
    }

    function searchItems(itemsList, query, sortBy, stockFilter) {
        var list = (Array.isArray(itemsList) ? itemsList : []).filter(function (item) {
            return item && !item.deleted;
        });

        if (stockFilter === 'out') {
            list = list.filter(function (item) { return getStockStatus(item) === 'out'; });
        } else if (stockFilter === 'low') {
            list = list.filter(function (item) {
                var st = getStockStatus(item);
                return st === 'out' || st === 'low';
            });
        }

        var cleanQuery = normalizeArabic(query || '');
        if (cleanQuery) {
            var words = cleanQuery.split(' ').filter(Boolean);
            list = list.filter(function (item) {
                // Index: normalizedName is stored on the item, so search does
                // not re-normalize every name on every keystroke.
                var hay = (item.normalizedName || normalizeArabic(item.name || '')) +
                    ' ' + normalizeArabic(item.unit || '') + ' ' + String(item.barcode || '') +
                    ' ' + normalizeArabic(item.notes || '');
                return words.every(function (w) { return hay.indexOf(w) !== -1; });
            });
        }

        var mode = sortBy || 'alpha';
        list.sort(function (a, b) {
            if (mode === 'low_stock') {
                var diff = roundQty(a.quantity) - roundQty(b.quantity);
                if (diff !== 0) return diff;
            }
            return String(a.name || '').localeCompare(String(b.name || ''), 'ar');
        });

        return list;
    }

    function filterMovements(movementsList, opts) {
        var options = opts || {};
        var itemId = options.itemId ? String(options.itemId) : '';
        var type = options.type && options.type !== 'all' ? String(options.type) : '';
        var startDate = options.startDate ? localDateStr(options.startDate) : '';
        var endDate = options.endDate ? localDateStr(options.endDate) : '';
        var cleanQuery = normalizeArabic(options.query || '');
        var words = cleanQuery ? cleanQuery.split(' ').filter(Boolean) : [];

        var list = (Array.isArray(movementsList) ? movementsList : []).filter(function (m) {
            if (!m) return false;
            if (itemId && String(m.itemId) !== itemId) return false;
            if (type && m.type !== type) return false;
            var d = m.date || localDateStr(m.timestamp);
            if (startDate && d < startDate) return false;
            if (endDate && d > endDate) return false;
            if (words.length > 0) {
                var hay = normalizeArabic((m.itemName || '') + ' ' + (m.actor || '') + ' ' + (m.note || '') + ' ' + (m.unit || ''));
                if (!words.every(function (w) { return hay.indexOf(w) !== -1; })) return false;
            }
            return true;
        });

        list.sort(function (a, b) {
            return parseTimestampMs(b.timestamp) - parseTimestampMs(a.timestamp);
        });
        return list;
    }

    function buildPeriodReport(itemsList, movementsList, startDate, endDate, referenceToday) {
        var today = localDateStr(referenceToday || new Date());
        var weekStart = shiftDateStr(today, -6); // Last 7 days inclusive (today + 6 previous days)
        var rangeStart = startDate ? localDateStr(startDate) : today;
        var rangeEnd = endDate ? localDateStr(endDate) : today;
        if (rangeStart > rangeEnd) {
            var tmp = rangeStart;
            rangeStart = rangeEnd;
            rangeEnd = tmp;
        }

        var activeItems = (Array.isArray(itemsList) ? itemsList : []).filter(function (it) {
            return it && !it.deleted;
        });

        var totalItems = activeItems.length;
        var totalPieces = 0;
        var outOfStockCount = 0;
        var lowStockCount = 0;
        var totalCostValue = 0;
        var totalSellValue = 0;
        var costPricedCount = 0;
        var sellPricedCount = 0;

        var itemMap = {};
        activeItems.forEach(function (it) {
            var qty = Math.max(0, roundQty(it.quantity));
            totalPieces = roundQty(totalPieces + qty);
            var status = getStockStatus(it);
            if (status === 'out') outOfStockCount++;
            else if (status === 'low') lowStockCount++;

            if (it.costPrice !== null && it.costPrice !== undefined && Number.isFinite(Number(it.costPrice))) {
                costPricedCount++;
                totalCostValue += qty * Number(it.costPrice);
            }
            if (it.sellPrice !== null && it.sellPrice !== undefined && Number.isFinite(Number(it.sellPrice))) {
                sellPricedCount++;
                totalSellValue += qty * Number(it.sellPrice);
            }

            itemMap[String(it.id)] = {
                itemId: String(it.id),
                name: it.name,
                unit: it.unit || 'قطعة',
                currentQty: qty,
                status: status,
                inQty: 0,
                outQty: 0,
                adjustDelta: 0,
                movementCount: 0
            };
        });

        var todayIn = 0;
        var todayOut = 0;
        var weekIn = 0;
        var weekOut = 0;
        var periodIn = 0;
        var periodOut = 0;
        var periodAdjustDelta = 0;
        var periodMovementCount = 0;

        (Array.isArray(movementsList) ? movementsList : []).forEach(function (m) {
            if (!m) return;
            var d = m.date || localDateStr(m.timestamp);
            var qty = Math.max(0, roundQty(m.quantity));
            var delta = roundQty(m.delta);

            if (d === today) {
                if (m.type === 'in') todayIn = roundQty(todayIn + qty);
                else if (m.type === 'out') todayOut = roundQty(todayOut + qty);
            }
            if (d >= weekStart && d <= today) {
                if (m.type === 'in') weekIn = roundQty(weekIn + qty);
                else if (m.type === 'out') weekOut = roundQty(weekOut + qty);
            }
            if (d >= rangeStart && d <= rangeEnd) {
                periodMovementCount++;
                if (m.type === 'in') periodIn = roundQty(periodIn + qty);
                else if (m.type === 'out') periodOut = roundQty(periodOut + qty);
                else if (m.type === 'adjust') periodAdjustDelta = roundQty(periodAdjustDelta + delta);

                var idKey = String(m.itemId);
                if (!itemMap[idKey]) {
                    itemMap[idKey] = {
                        itemId: idKey,
                        name: (m.itemName || 'صنف محذوف') + ' (محذوف)',
                        unit: m.unit || 'قطعة',
                        currentQty: 0,
                        status: 'deleted',
                        inQty: 0,
                        outQty: 0,
                        adjustDelta: 0,
                        movementCount: 0
                    };
                }
                itemMap[idKey].movementCount++;
                if (m.type === 'in') itemMap[idKey].inQty = roundQty(itemMap[idKey].inQty + qty);
                else if (m.type === 'out') itemMap[idKey].outQty = roundQty(itemMap[idKey].outQty + qty);
                else if (m.type === 'adjust') itemMap[idKey].adjustDelta = roundQty(itemMap[idKey].adjustDelta + delta);
            }
        });

        var perItem = Object.keys(itemMap).map(function (k) { return itemMap[k]; });
        perItem.sort(function (a, b) {
            // Active moved items first, then alphabetically
            var aMoved = a.movementCount > 0 ? 1 : 0;
            var bMoved = b.movementCount > 0 ? 1 : 0;
            if (aMoved !== bMoved) return bMoved - aMoved;
            return String(a.name || '').localeCompare(String(b.name || ''), 'ar');
        });

        return {
            startDate: rangeStart,
            endDate: rangeEnd,
            today: today,
            weekStart: weekStart,
            totalItems: totalItems,
            totalPieces: totalPieces,
            outOfStockCount: outOfStockCount,
            lowStockCount: lowStockCount,
            alertCount: outOfStockCount + lowStockCount,
            totalCostValue: Math.round(totalCostValue * 100) / 100,
            totalSellValue: Math.round(totalSellValue * 100) / 100,
            costPricedCount: costPricedCount,
            sellPricedCount: sellPricedCount,
            todayIn: todayIn,
            todayOut: todayOut,
            weekIn: weekIn,
            weekOut: weekOut,
            periodIn: periodIn,
            periodOut: periodOut,
            periodAdjustDelta: periodAdjustDelta,
            periodMovementCount: periodMovementCount,
            perItem: perItem
        };
    }

    // Parse quick Arabic phrases like:
    // "مكرونة حوا عندي في المخزن 79"
    // "ضيف 50 كرتونة زيت عافية للمخزن"
    // "رز الضحى 25 كيس"
    function parseQuickWarehouseMessage(rawText) {
        var text = toAsciiDigits(String(rawText || '')).trim();
        if (!text) return null;

        var numMatch = text.match(/(\d+(?:\.\d+)?)/);
        if (!numMatch) return null;
        var quantity = roundQty(numMatch[1]);
        if (!(quantity > 0)) return null;

        var knownUnits = ['كرتونة', 'كرتونه', 'كراتين', 'قطعة', 'قطعه', 'قطع', 'كيس', 'اكياس', 'أكياس', 'علبة', 'علبه', 'علب', 'زجاجة', 'زجاجه', 'قزازة', 'قزازه', 'كيلو', 'جرام', 'لتر', 'دستة', 'دسته', 'باكو', 'شوال', 'برطمان'];
        var detectedUnit = 'قطعة';
        var cleaned = text.replace(numMatch[0], ' ');

        for (var i = 0; i < knownUnits.length; i++) {
            var u = knownUnits[i];
            var rx = new RegExp('(^|\\s)' + u + '(\\s|$)', 'g');
            if (rx.test(cleaned)) {
                detectedUnit = u;
                cleaned = cleaned.replace(rx, ' ');
                break;
            }
        }

        // Strip common conversational filler words (Egyptian & MSA Arabic)
        var fillers = [
            'عندي في المخزن', 'عندي بالمخزن', 'في المخزن', 'بالمخزن', 'للمخزن', 'على المخزن', 'علي المخزن',
            'مخزني', 'المخزن', 'مخزن', 'عندي', 'عندنا', 'موجود', 'جبت', 'دخل', 'دخلت', 'وارد',
            'ضيف', 'أضف', 'اضف', 'سجل', 'حط', 'زود', 'زوّد', 'عدد', 'كمية', 'كميه', 'من', 'في', 'بـ'
        ];
        fillers.forEach(function (f) {
            cleaned = cleaned.replace(new RegExp('(^|\\s)' + f + '(?=\\s|$)', 'g'), ' ');
        });

        var name = cleaned.replace(/[،,.:؛!؟\-]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (!name) return null;

        return {
            name: name,
            normalizedName: normalizeArabic(name),
            quantity: quantity,
            unit: detectedUnit
        };
    }

    function findItemByNormalizedName(itemsList, name) {
        var target = normalizeArabic(name);
        if (!target) return null;
        return (Array.isArray(itemsList) ? itemsList : []).find(function (item) {
            return item && !item.deleted && normalizeArabic(item.name) === target;
        }) || null;
    }


    // Parse a quick-add CSV (Excel "Save As CSV" works). Header row optional.
    // Columns: name, quantity, cost, wholesale, retail, barcode
    // Arabic headers (الاسم/الكمية/التكلفة/الجملة/القطاعي/الباركود) are understood.
    function parseQuickCsv(text) {
        var raw = String(text || '').replace(/^﻿/, '');
        var lines = raw.split(/\r?\n/).filter(function (l) { return l.trim(); });
        if (lines.length === 0) return [];
        var delim = lines[0].indexOf(';') !== -1 && lines[0].indexOf(',') === -1 ? ';' : ',';
        function splitLine(line) {
            var out = [], cur = '', inQ = false;
            for (var i = 0; i < line.length; i++) {
                var ch = line[i];
                if (ch === '"') {
                    if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
                    else inQ = !inQ;
                } else if (ch === delim && !inQ) { out.push(cur); cur = ''; }
                else cur += ch;
            }
            out.push(cur);
            return out.map(function (c) { return c.trim(); });
        }
        var headerMap = {
            'الاسم': 'name', 'اسم الصنف': 'name', 'name': 'name',
            'الكمية': 'quantity', 'quantity': 'quantity', 'qty': 'quantity',
            'التكلفة': 'costPrice', 'سعر التكلفة': 'costPrice', 'cost': 'costPrice',
            'الجملة': 'wholesalePrice', 'سعر الجملة': 'wholesalePrice', 'wholesale': 'wholesalePrice',
            'القطاعي': 'retailPrice', 'التجزئة': 'retailPrice', 'سعر القطاعي': 'retailPrice', 'retail': 'retailPrice',
            'الباركود': 'barcode', 'barcode': 'barcode'
        };
        var first = splitLine(lines[0]);
        var cols = null;
        var isHeader = first.some(function (c) { return headerMap[c.toLowerCase()] || headerMap[c]; });
        if (isHeader) {
            cols = first.map(function (c) { return headerMap[c] || headerMap[c.toLowerCase()] || null; });
            lines = lines.slice(1);
        } else {
            cols = ['name', 'quantity', 'costPrice', 'wholesalePrice', 'retailPrice', 'barcode'];
        }
        return lines.map(function (line) {
            var cells = splitLine(line);
            var row = { name: '', quantity: '', costPrice: '', wholesalePrice: '', retailPrice: '', barcode: '', photoData: '' };
            cols.forEach(function (field, i) {
                if (field && cells[i] !== undefined) row[field] = toAsciiDigits(cells[i]);
            });
            return row;
        }).filter(function (r) { return r.name; });
    }

    function csvCell(v) {
        var str = v === null || v === undefined ? '' : String(v);
        return /[",\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
    }

    function itemsToCsv(items) {
        var head = ['اسم الصنف', 'الباركود', 'الوحدة', 'الرصيد', 'سعر التكلفة', 'سعر الجملة', 'سعر القطاعي'];
        var rows = (items || []).filter(function (i) { return i && !i.deleted; }).map(function (i) {
            return [i.name, i.barcode || '', i.unit, i.quantity,
                i.costPrice == null ? '' : i.costPrice,
                i.wholesalePrice == null ? '' : i.wholesalePrice,
                i.retailPrice == null ? (i.sellPrice == null ? '' : i.sellPrice) : i.retailPrice]
                .map(csvCell).join(',');
        });
        return '﻿' + head.join(',') + '\n' + rows.join('\n');
    }

    function movementsToCsv(movements) {
        var typeLabel = { in: 'وارد', out: 'سحب', adjust: 'تسوية جرد' };
        var head = ['الوقت', 'الصنف', 'النوع', 'الكمية', 'الرصيد بعد', 'مين', 'ملاحظة', 'الجهاز'];
        var rows = (movements || []).map(function (m) {
            return [m.timestamp, m.itemName, typeLabel[m.type] || m.type, m.quantity,
                m.afterQty, m.actor || '', m.note || '', m.device || '']
                .map(csvCell).join(',');
        });
        return '﻿' + head.join(',') + '\n' + rows.join('\n');
    }


    // ---- Warehouse privacy settings & device permissions (pure logic) ----
    var DEVICE_STATUSES = ['pending', 'approved', 'rejected'];
    var DEVICE_ONLINE_WINDOW_MS = 2 * 60 * 1000;

    function normalizeWarehouseSettings(raw) {
        var s = raw && typeof raw === 'object' ? raw : {};
        return {
            // Default visible: hiding is an explicit owner choice, never a
            // surprise change for existing devices.
            showCostValue: s.showCostValue !== false,
            updatedAt: s.updatedAt || null,
            updatedBy: String(s.updatedBy || '')
        };
    }

    function sanitizeDevicePermissions(raw) {
        var p = raw && typeof raw === 'object' ? raw : {};
        return {
            viewCostValue: p.viewCostValue !== false,
            withdraw: p.withdraw !== false
        };
    }

    function sanitizeWarehouseDevice(raw, now) {
        var d = raw && typeof raw === 'object' ? raw : {};
        var appType = ['admin', 'mobile', 'desktop'].indexOf(d.appType) !== -1 ? d.appType : 'mobile';
        var status = DEVICE_STATUSES.indexOf(d.status) !== -1 ? d.status : 'pending';
        if (appType === 'admin') status = 'approved';
        var ts = isoNow(now);
        return {
            id: String(d.id || ''),
            name: String(d.name || '').trim(),
            appType: appType,
            status: status,
            permissions: sanitizeDevicePermissions(d.permissions),
            firstSeenAt: d.firstSeenAt || ts,
            lastSeenAt: d.lastSeenAt || ts,
            approvedAt: d.approvedAt || null,
            approvedBy: String(d.approvedBy || ''),
            nameChangeCount: Math.max(0, Math.floor(Number(d.nameChangeCount) || 0)),
            nameChangeLimit: d.nameChangeLimit === undefined || d.nameChangeLimit === null
                ? 2 : Math.max(0, Math.floor(Number(d.nameChangeLimit) || 0))
        };
    }

    function isDeviceOnline(device, nowMs) {
        if (!device || !device.lastSeenAt) return false;
        var seen = parseTimestampMs(device.lastSeenAt);
        if (!seen) return false;
        var now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
        return now - seen >= 0 && now - seen < DEVICE_ONLINE_WINDOW_MS;
    }

    // Effective cost-value visibility: the global owner switch wins over
    // everything; a per-device permission can only hide it further.
    function canViewCostValue(settings, device) {
        if (!normalizeWarehouseSettings(settings).showCostValue) return false;
        if (!device) return true;
        return sanitizeDevicePermissions(device.permissions).viewCostValue;
    }

    function deviceRenameRemaining(device) {
        var d = sanitizeWarehouseDevice(device || {});
        return Math.max(0, d.nameChangeLimit - d.nameChangeCount);
    }
    function canRenameDevice(device) {
        if (!device || device.appType === 'admin') return true;
        return deviceRenameRemaining(device) > 0;
    }
    function canDeviceWithdraw(device) {
        if (!device) return false;
        if (device.appType === 'admin') return true;
        if (device.status !== 'approved') return false;
        return sanitizeDevicePermissions(device.permissions).withdraw;
    }

    function deviceAccessState(device) {
        if (!device) return 'unknown';
        if (device.appType === 'admin') return 'approved';
        return DEVICE_STATUSES.indexOf(device.status) !== -1 ? device.status : 'pending';
    }

    // ---- Warehouse notifications (pure logic) ----
    // Stored at users/{serial}/warehouse_notifications/{id}. The fields below
    // deliberately leave a clean hand-off for a future external push server:
    // it can query pushStatus == 'pending_server', respect audience /
    // excludeDeviceId / scheduledFor, send Web Push, then mark pushStatus.
    // Until that server exists, delivery is in-app + browser-while-open only.
    var NOTIFICATION_TYPES = ['new_product', 'owner_message', 'alert', 'shortage'];

    function sanitizeWarehouseNotification(raw, now) {
        var n = raw && typeof raw === 'object' ? raw : {};
        var type = NOTIFICATION_TYPES.indexOf(n.type) !== -1 ? n.type : 'alert';
        var createdAt = n.createdAt || isoNow(now);
        return {
            id: String(n.id || generateId('wh_notif')),
            title: String(n.title || '').trim().slice(0, 160),
            body: String(n.body || '').trim().slice(0, 1000),
            type: type,
            createdAt: createdAt,
            createdBy: String(n.createdBy || 'صاحب المحل').trim() || 'صاحب المحل',
            createdByDeviceId: String(n.createdByDeviceId || ''),
            createdByAppType: ['admin', 'mobile', 'desktop'].indexOf(n.createdByAppType) !== -1
                ? n.createdByAppType : 'admin',
            itemId: n.itemId ? String(n.itemId) : null,
            itemName: String(n.itemName || '').trim(),
            audience: 'approved_devices',
            excludeDeviceId: String(n.excludeDeviceId || n.createdByDeviceId || ''),
            deliveryMode: 'in_app_browser',
            pushStatus: ['pending_server', 'sent', 'failed', 'not_required'].indexOf(n.pushStatus) !== -1
                ? n.pushStatus : 'pending_server',
            pushRequestedAt: n.pushRequestedAt || createdAt,
            scheduledFor: n.scheduledFor || null,
            dedupeKey: String(n.dedupeKey || n.id || '')
        };
    }

    function canDeviceReceiveNotification(device, notification) {
        if (!device || !notification) return false;
        if (deviceAccessState(device) !== 'approved') return false;
        if (notification.excludeDeviceId && String(notification.excludeDeviceId) === String(device.id || '')) return false;
        if (notification.createdByDeviceId && String(notification.createdByDeviceId) === String(device.id || '')) return false;
        return true;
    }

    function notificationTypeLabel(type) {
        if (type === 'new_product') return 'منتج جديد';
        if (type === 'owner_message') return 'رسالة من صاحب المحل';
        if (type === 'shortage') return 'نواقص جديدة';
        return 'تنبيه';
    }


    // ---- Shared shortages («النواقص») pure logic ----
    // Stored at users/{serial}/shared_shortages/{id}; read receipts at
    // users/{serial}/shared_shortage_reads/{deviceId}.
    function sanitizeShortageItem(raw, now) {
        var n = raw && typeof raw === 'object' ? raw : {};
        var ts = n.createdAt || isoNow(now);
        return {
            id: String(n.id || generateId('shortage')),
            text: String(n.text || '').trim().slice(0, 300),
            sortOrder: Number.isFinite(Number(n.sortOrder)) ? Number(n.sortOrder) : 0,
            done: Boolean(n.done),
            doneByDeviceId: String(n.doneByDeviceId || ''),
            doneByName: String(n.doneByName || '').trim(),
            doneAt: n.doneAt || null,
            createdByDeviceId: String(n.createdByDeviceId || ''),
            createdByName: String(n.createdByName || '').trim(),
            createdByAppType: ['admin','mobile','desktop'].indexOf(n.createdByAppType) !== -1 ? n.createdByAppType : 'mobile',
            createdAt: ts,
            updatedAt: n.updatedAt || ts,
            deleted: Boolean(n.deleted),
            deletedAt: n.deletedAt || null,
            deletedByName: String(n.deletedByName || '').trim()
        };
    }
    function parseShortageLines(text) {
        var seen = {}, out = [];
        String(text || '').split(/\r?\n|،|;/).forEach(function (line) {
            var clean = String(line || '').trim()
                .replace(/^[-•*]+\s*/, '')
                .replace(/^[0-9٠-٩]+\s*[).\-:：]\s*/, '')
                .trim().slice(0, 300);
            if (!clean) return;
            var key = normalizeArabic(clean);
            if (seen[key]) return;
            seen[key] = true; out.push(clean);
        });
        return out.slice(0, 100);
    }
    function sortShortages(list) {
        return (Array.isArray(list) ? list.slice() : [])
            .filter(function (i) { return i && !i.deleted && i.text; })
            .sort(function (a, b) {
                if (Boolean(a.done) !== Boolean(b.done)) return a.done ? 1 : -1;
                var d = Number(a.sortOrder || 0) - Number(b.sortOrder || 0);
                if (d) return d;
                return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
            });
    }
    function sanitizeShortageRead(raw, now) {
        var n = raw && typeof raw === 'object' ? raw : {};
        return {
            id: String(n.id || n.deviceId || ''),
            deviceId: String(n.deviceId || n.id || ''),
            deviceName: String(n.deviceName || '').trim() || 'جهاز',
            appType: ['admin','mobile','desktop'].indexOf(n.appType) !== -1 ? n.appType : 'mobile',
            lastReadAt: n.lastReadAt || isoNow(now),
            readCount: Math.max(0, Number(n.readCount || 0) || 0)
        };
    }

    var FIRESTORE_FREE_BYTES = 1024 * 1024 * 1024; // 1 GiB Spark free tier

    function utf8Bytes(str) {
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
        return unescape(encodeURIComponent(str)).length;
    }

    // Approximate Firestore storage from already-loaded documents:
    // JSON UTF-8 size + ~64 bytes/document overhead (name + metadata).
    function estimateStorageUsage(collections) {
        var groups = [];
        var totalBytes = 0;
        var totalDocs = 0;
        (collections || []).forEach(function (col) {
            var docs = Array.isArray(col.docs) ? col.docs : [];
            var bytes = 0;
            docs.forEach(function (doc) {
                var json = '';
                try { json = JSON.stringify(doc || {}); } catch (e) { json = ''; }
                bytes += utf8Bytes(json) + 64;
            });
            groups.push({ key: col.key, label: col.label, count: docs.length, bytes: bytes });
            totalBytes += bytes;
            totalDocs += docs.length;
        });
        return {
            groups: groups,
            totalBytes: totalBytes,
            totalDocs: totalDocs,
            freeBytes: FIRESTORE_FREE_BYTES,
            percent: FIRESTORE_FREE_BYTES ? (totalBytes / FIRESTORE_FREE_BYTES) * 100 : 0
        };
    }

    function formatBytes(bytes) {
        var n = Number(bytes || 0);
        if (n < 1024) return n + ' بايت';
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' كيلوبايت';
        if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' ميجا';
        return (n / (1024 * 1024 * 1024)).toFixed(2) + ' جيجا';
    }

    var api = {
        DEFAULT_MIN_STOCK: DEFAULT_MIN_STOCK,
        toAsciiDigits: toAsciiDigits,
        normalizeArabic: normalizeArabic,
        toNumber: toNumber,
        toOptionalPrice: toOptionalPrice,
        roundQty: roundQty,
        localDateStr: localDateStr,
        shiftDateStr: shiftDateStr,
        PERIOD_PRESETS: PERIOD_PRESETS,
        presetRange: presetRange,
        generateId: generateId,
        sanitizeItemInput: sanitizeItemInput,
        getStockStatus: getStockStatus,
        applyItemUpsert: applyItemUpsert,
        applyItemDelete: applyItemDelete,
        applyMovementToItem: applyMovementToItem,
        applyPendingQueue: applyPendingQueue,
        searchItems: searchItems,
        filterMovements: filterMovements,
        buildPeriodReport: buildPeriodReport,
        parseQuickWarehouseMessage: parseQuickWarehouseMessage,
        findItemByNormalizedName: findItemByNormalizedName,
        parseQuickCsv: parseQuickCsv,
        itemsToCsv: itemsToCsv,
        movementsToCsv: movementsToCsv,
        DEVICE_ONLINE_WINDOW_MS: DEVICE_ONLINE_WINDOW_MS,
        normalizeWarehouseSettings: normalizeWarehouseSettings,
        sanitizeDevicePermissions: sanitizeDevicePermissions,
        sanitizeWarehouseDevice: sanitizeWarehouseDevice,
        isDeviceOnline: isDeviceOnline,
        canViewCostValue: canViewCostValue,
        canDeviceWithdraw: canDeviceWithdraw,
        deviceRenameRemaining: deviceRenameRemaining,
        canRenameDevice: canRenameDevice,
        deviceAccessState: deviceAccessState,
        NOTIFICATION_TYPES: NOTIFICATION_TYPES,
        sanitizeWarehouseNotification: sanitizeWarehouseNotification,
        canDeviceReceiveNotification: canDeviceReceiveNotification,
        notificationTypeLabel: notificationTypeLabel,
        sanitizeShortageItem: sanitizeShortageItem,
        parseShortageLines: parseShortageLines,
        sortShortages: sortShortages,
        sanitizeShortageRead: sanitizeShortageRead,
        FIRESTORE_FREE_BYTES: FIRESTORE_FREE_BYTES,
        estimateStorageUsage: estimateStorageUsage,
        formatBytes: formatBytes
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    global.BayanWarehouseCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
