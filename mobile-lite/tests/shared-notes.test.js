// Run: node mobile-lite/tests/shared-notes.test.js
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
    const sandbox = { console, Date, Math, JSON, Number, String, Boolean, Array, Object, RegExp, Promise,
        setTimeout, clearTimeout, setInterval, clearInterval, navigator: { onLine: true },
        localStorage: { getItem:(k)=>ls.has(k)?ls.get(k):null, setItem:(k,v)=>ls.set(k,String(v)), removeItem:(k)=>ls.delete(k) },
        window:null, addEventListener(){} };
    sandbox.window = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../js/warehouse-core.js'),'utf8'), sandbox);
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../js/warehouse-sync.js'),'utf8'), sandbox);
    const client = sandbox.BayanWarehouseSync.createClient({ getDb:()=>db, getSerial:()=>'NOTES-SERIAL',
        deviceTag:name, role, onNotification:(n)=>received.push(n) });
    return { sandbox, client };
}
(async () => {
    const core = require('../js/warehouse-core.js');
    assert.deepStrictEqual(core.parseShortageLines('1. سكر\n- زيت\n٢) سكر\n\nشاي'), ['سكر','زيت','شاي']);
    console.log('ok - shortage lines parsed, numbering stripped, duplicates removed');
    const db = createMockFirestore();
    const adminGot=[], phoneGot=[], desktopGot=[];
    const admin=createDevice('warehouse-admin','admin',db,adminGot);
    const phone=createDevice('mobile-lite','withdraw_only',db,phoneGot);
    const desktop=createDevice('desktop','withdraw_only',db,desktopGot);
    [admin,phone,desktop].forEach(d=>d.client.start('NOTES-SERIAL'));
    const tick=()=>new Promise(r=>setTimeout(r,25)); await tick();
    for (const d of admin.client.getState().devices) {
        if (d.status==='pending') await admin.client.setDeviceStatus(d.id,'approved');
    }
    await tick();
    await phone.client.setDeviceName('موبايل عمرو');
    await desktop.client.setDeviceName('كمبيوتر المحل');
    const add=await admin.client.addShortages('سكر ١٠٠ باكيتة\nزيت\nشاي');
    assert.strictEqual(add.ok,true); assert.strictEqual(add.added,3); await tick();
    assert.deepStrictEqual(phone.client.getState().shortages.map(i=>i.text),['سكر ١٠٠ باكيتة','زيت','شاي']);
    assert.strictEqual(desktop.client.getState().shortages.length,3);
    assert.strictEqual(phoneGot.length,1); assert.strictEqual(phoneGot[0].type,'shortage');
    assert.strictEqual(adminGot.length,0,'writer excluded from own shortage notification');
    console.log('ok - shortages sync numbered to all devices, notification excludes writer');
    const sugar=phone.client.getState().shortages[0];
    await phone.client.toggleShortage(sugar.id,true); await tick();
    const doneItem=admin.client.getState().shortages.find(i=>i.id===sugar.id);
    assert.strictEqual(doneItem.done,true);
    assert.strictEqual(doneItem.doneByName,'موبايل عمرو');
    assert.ok(doneItem.doneAt);
    assert.strictEqual(admin.client.getState().shortages[2].id,sugar.id,'done sinks below pending');
    console.log('ok - checkbox marks done with device name and time');
    await phone.client.markShortagesRead(); await desktop.client.markShortagesRead(); await tick();
    assert.strictEqual(admin.client.getState().shortageReaderCount,2);
    assert.deepStrictEqual(admin.client.getState().shortageReads.map(r=>r.deviceName).sort(),
        ['كمبيوتر المحل','موبايل عمرو'].sort());
    console.log('ok - read receipts show who read and reader count in admin state');
    assert.strictEqual((await phone.client.deleteShortage(sugar.id)).code,'ADMIN_ONLY');
    const oil=admin.client.getState().shortages.find(i=>i.text==='زيت');
    await admin.client.moveShortage(oil.id,'down'); await tick();
    assert.strictEqual(admin.client.getState().shortages[0].text,'شاي');
    const cleared=await admin.client.clearDoneShortages(); await tick();
    assert.strictEqual(cleared.cleared,1);
    assert.strictEqual(admin.client.getState().shortages.length,2);
    console.log('ok - admin reorders, clears done; non-admin cannot delete');
    // UI: numbered list, big checkbox state, readers, owed daily/continuous, dark styles.
    const ls=new Map([['acc_notes_mode','daily']]);
    const ui={console,Date,Math,JSON,Number,String,Boolean,Array,Object,Promise,
      document:{head:{appendChild(){}},body:{appendChild(){}},getElementById(){return null;},
        createElement(){return {style:{},classList:{add(){},remove(){},contains(){return false;}}};}},
      localStorage:{getItem:k=>ls.has(k)?ls.get(k):null,setItem:(k,v)=>ls.set(k,String(v)),removeItem:k=>ls.delete(k)}};
    ui.window=ui;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../js/shared-notes.js'),'utf8'),ui);
    ui.BayanSharedNotes.attach('admin',admin.client,{admin:true,toast(){},state:admin.client.getState()});
    const html=ui.BayanSharedNotes.renderSection('admin');
    assert.ok(html.includes('bn-num')); assert.ok(html.includes('مين قرأ النواقص؟ (2 جهاز)'));
    assert.ok(html.includes('لسه ناقص')); assert.ok(html.includes('اللي لي عند الناس'));
    ui.BayanSharedNotes.setTab('admin','owed');
    const owed=ui.BayanSharedNotes.renderSection('admin');
    assert.ok(owed.includes('يوم بيومه')); assert.ok(owed.includes('مستمر ودائم'));
    const src=fs.readFileSync(path.join(__dirname,'../js/shared-notes.js'),'utf8');
    assert.ok(src.includes('body.dark .bn-card')); assert.ok(src.includes('body.light-mode .bn-card'));
    assert.ok(src.includes('grid-template-columns:auto auto minmax(0,1fr)'),
        'shortage item is a grid so the name gets the full width below');
    assert.ok(src.includes('.bn-main{grid-column:1/-1'), 'item name spans full card width');
    assert.ok(!src.includes('overflow-wrap:anywhere'), 'no anywhere wrapping squeezing Arabic letter by letter');
    console.log('ok - notes UI numbered, checkbox states, readers, owed modes, dark readable');
    // Device rename: first naming free, then max 2, admin raises the limit.
    let r=await phone.client.setDeviceName('موبايل عمرو الجديد');
    assert.strictEqual(r.ok,true); assert.strictEqual(r.remaining,1);
    r=await phone.client.setDeviceName('موبايل عمرو الأخير');
    assert.strictEqual(r.ok,true); assert.strictEqual(r.remaining,0);
    r=await phone.client.setDeviceName('اسم تالت');
    assert.strictEqual(r.ok,false); assert.strictEqual(r.code,'RENAME_LIMIT');
    const phoneId=phone.client.getState().currentDevice.id;
    assert.strictEqual((await phone.client.setDeviceNameLimit(phoneId,5)).code,'ADMIN_ONLY');
    r=await admin.client.setDeviceNameLimit(phoneId,3); await tick();
    assert.strictEqual(r.ok,true);
    r=await phone.client.setDeviceName('اسم بعد سماح اللوحة');
    assert.strictEqual(r.ok,true,'admin allowance lets the device rename again');
    assert.strictEqual(core.deviceRenameRemaining({nameChangeCount:2,nameChangeLimit:2}),0);
    assert.strictEqual(core.sanitizeWarehouseDevice({}).nameChangeLimit,2,'default rename limit is two');
    console.log('ok - rename twice max, then admin allowance from connected devices');
    // Mobile bottom tab + desktop orange notes button with جديد badge.
    const mobileHtml=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
    assert.ok(mobileHtml.includes('id="nav-item-shortages"'));
    assert.ok(mobileHtml.includes("switchMainTab('shortages')"));
    assert.ok(mobileHtml.includes('id="mobile-shortages-view"'));
    assert.ok(mobileHtml.includes('id="mobile-device-name-container"'));
    const desktopHtml=fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8');
    assert.ok(desktopHtml.includes('notes-new-badge">جديد</span>'));
    assert.ok(desktopHtml.includes('headerNotesBoxNameBtn">ملاحظات</span>'),'notes name stays ملاحظات');
    const pageCss=fs.readFileSync(path.join(__dirname,'../../css/components/page-elements.css'),'utf8');
    assert.ok(pageCss.includes('.btn-notes-action') && pageCss.includes('#f97316'),'orange notes button');
    assert.ok(pageCss.includes('.notes-new-badge'));
    console.log('ok - shortages bottom tab, device rename settings, orange جديد notes button');
    // Shortage textarea clears after a successful add, even when a live
    // re-render swapped the textarea node during the await.
    const oldBox={id:'bn-shortage-text-mobile',value:'سكر\nزيت'};
    const newBox={id:'bn-shortage-text-mobile',value:'سكر\nزيت'};
    let currentBox=oldBox;
    const ui2={console,Date,Math,JSON,Number,String,Boolean,Array,Object,Promise,
      document:{head:{appendChild(){}},body:{appendChild(){}},
        getElementById(id){return id==='bn-shortage-text-mobile'?currentBox:null;},
        createElement(){return {style:{}};}},
      localStorage:{getItem:()=>null,setItem(){},removeItem(){}}};
    ui2.window=ui2;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../js/shared-notes.js'),'utf8'),ui2);
    ui2.BayanSharedNotes.attach('mobile',{
      async addShortages(){ currentBox=newBox; return {ok:true,added:2,synced:true}; },
      markShortagesRead(){}
    },{toast(){},state:{shortages:[],shortageReads:[]}});
    ui2.BayanSharedNotes.draft('mobile',oldBox);
    await ui2.BayanSharedNotes.addShortages('mobile');
    assert.strictEqual(newBox.value,'','textarea empties after successful add');
    assert.strictEqual(oldBox.value,'');
    console.log('ok - shortage writing box empties after successful add on all apps');
    console.log('ALL SHARED NOTES TESTS PASSED');
})().catch(e=>{console.error(e);process.exit(1);});
