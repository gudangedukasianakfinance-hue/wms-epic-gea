'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { buildHarness, addSheet } = require('./gas-harness');

const ROOT = path.join(__dirname, '..');

function read(fileName) {
  return fs.readFileSync(path.join(ROOT, fileName), 'utf8');
}

/* ------------------------------------------------------------------ *
 *  Backend harness untuk WAREHOUSE_EXECUTIVE_OVERVIEW.
 *  Memuat Config.gs + ExecutiveOverviewService.gs + Code.gs.
 * ------------------------------------------------------------------ */
function buildExecutiveOverviewHarness() {
  return buildHarness({
    files: ['Config.gs', 'OutboundService.gs', 'ExecutiveOverviewService.gs', 'Code.gs']
  });
}

function postJson(harness, payload) {
  const response = harness.run('doPost')({
    postData: { contents: JSON.stringify(payload) }
  });
  return JSON.parse(response.getContent());
}

const PENGAJUAN_ORDER_HEADERS = [
  'ID_Pengajuan', 'No_Surat', 'Jenis_Pengajuan', 'Tanggal', 'Perihal',
  'Pihak_Pertama_Nama', 'Pihak_Pertama_Jabatan', 'Pihak_Kedua_Nama',
  'Pihak_Kedua_Jabatan', 'Kode_SKU', 'Nama_Barang', 'Qty', 'Harga_Satuan',
  'Subtotal', 'Persen_DP', 'Durasi_Hari', 'Status_Pengajuan',
  'Diajukan_Oleh', 'Approved_By'
];

const OUTBOUND_LOG_HEADERS = [
  'ID_Outbound', 'Tanggal_Order', 'No_DO', 'Tujuan_Customer', 'Kode_SKU',
  'Nama_Barang', 'Qty', 'Tgl_Target_Kirim', 'Tgl_Aktual_Tiba', 'Status_OTD',
  'Status_Kirim', 'Link_PDF'
];

const MASTER_OUTLET_HEADERS = ['ID_Outlet', 'Nama_Outlet', 'Wilayah_Kota', 'Lead_Time_Hari', 'Status_Aktif'];

function seedWarehouse(harness, code) {
  const spreadsheet = harness.spreadsheet(code);

  // Pengajuan_Order: sengaja di-seed agar terbukti diabaikan; sumber
  // Penyelesaians PO kini adalah Outbound_Log (No. DO unik).
  addSheet(spreadsheet, 'Pengajuan_Order', [
    PENGAJUAN_ORDER_HEADERS,
    ['PR-1', 'NO-2026-001', 'DENGAN_KESEPAKATAN', '2026-12-01', 'Perihal A', '', '', '', '', 'SKU-1', 'Barang A', '2', '10000', '20000', '50', '21', 'APPROVED', 'pic', ''],
    ['PR-2', 'NO-2026-002', 'DENGAN_KESEPAKATAN', '2026-12-05', 'Perihal B', '', '', '', '', 'SKU-2', 'Barang B', '1', '15000', '15000', '50', '21', 'RECEIVED', 'pic', ''],
    ['PR-3', 'NO-2026-003', 'DENGAN_KESEPAKATAN', '2026-12-10', 'Perihal C', '', '', '', '', 'SKU-3', 'Barang C', '3', '20000', '60000', '50', '21', 'DRAFT', 'pic', ''],
    ['PR-4', 'NO-2026-004', 'DENGAN_KESEPAKATAN', '2026-11-20', 'Perihal D', '', '', '', '', 'SKU-4', 'Barang D', '1', '5000', '5000', '50', '21', 'RECEIVED', 'pic', ''], // bulan lalu
    ['PR-5', 'NO-2026-005', 'DENGAN_KESEPAKATAN', '2026-12-12', 'Perihal E', '', '', '', '', 'SKU-5', 'Barang E', '2', '8000', '16000', '50', '21', 'CANCELLED', 'pic', '']
  ]);

  // Outbound_Log: sumber Penyelesaians PO (No. DO unik) dan Performa Kirim
  // & Delay. DO-001 punya 2 baris item/SKU (SKU-1, SKU-2) sehingga harus
  // dihitung sebagai 1 No. DO unik.
  addSheet(spreadsheet, 'Outbound_Log', [
    OUTBOUND_LOG_HEADERS,
    ['OUT-1', '2026-12-01', 'DO-001', 'Outlet A', 'SKU-1', 'Barang A', '2', '', '', '', 'PICKED', ''],
    ['OUT-2', '2026-12-01', 'DO-001', 'Outlet A', 'SKU-2', 'Barang B', '1', '', '2026-12-03', 'ON_TIME', 'DELIVERED', ''],
    ['OUT-3', '2026-12-02', 'DO-002', 'Outlet B', 'SKU-3', 'Barang C', '1', '2026-12-01', '', '', 'PICKED', ''],
    ['OUT-4', '2026-12-03', 'DO-003', 'Outlet C', 'SKU-4', 'Barang D', '1', '', '2026-12-10', 'DELAY', 'DISPATCHED', ''],
    ['OUT-5', '2026-11-20', 'DO-004', 'Outlet D', 'SKU-5', 'Barang E', '1', '', '2026-11-21', 'ON_TIME', 'DELIVERED', ''],
    ['OUT-6', '2026-01-15', 'DO-005', 'Outlet A', 'SKU-6', 'Barang F', '1', '', '2026-01-16', 'ON_TIME', 'DELIVERED', ''],
    ['OUT-7', '2026-02-10', 'DO-006', 'Outlet B', 'SKU-7', 'Barang G', '1', '', '', '', 'PACKING', ''],
    ['OUT-8', '2026-12-05', 'DO-007', 'Outlet A', 'SKU-8', 'Barang H', '1', '', '2026-12-06', 'ON_TIME', 'TERKIRIM', ''],
    ['OUT-9', '2026-12-20', 'DO-008', 'Outlet B', 'SKU-9', 'Barang I', '1', '2026-12-01', '', '', 'DRAFT', '']
  ]);
}

function seedMasterOutlet(harness) {
  const master = harness.spreadsheet('MASTER');
  addSheet(master, 'Master_Outlet', [
    MASTER_OUTLET_HEADERS,
    ['OUTL-1', 'Outlet A', 'Wilayah A', '3', 'AKTIF'],
    ['OUTL-2', 'Outlet B', 'Wilayah B', '2', 'AKTIF'],
    ['OUTL-3', 'Outlet C', 'Wilayah C', '1', 'AKTIF']
  ]);
}

/* ------------------------------------------------------------------ *
 *  Backend: endpoint publik mengembalikan metrik PO & pengiriman/delay
 *  untuk EPIC dan GEA tanpa token.
 * ------------------------------------------------------------------ */
test('backend: WAREHOUSE_EXECUTIVE_OVERVIEW is public and returns PO + outbound metrics for EPIC and GEA', function () {
  const built = buildExecutiveOverviewHarness();
  seedWarehouse(built, 'EPIC');
  seedWarehouse(built, 'GEA');
  seedMasterOutlet(built);

  const defs = built.run('API_ROUTE_DEFINITIONS');
  const route = defs.WAREHOUSE_EXECUTIVE_OVERVIEW;
  assert.ok(route, 'route WAREHOUSE_EXECUTIVE_OVERVIEW terdaftar');
  assert.equal(route.isPublic, true, 'isPublic: true');
  assert.equal(route.requiredRole, null, 'requiredRole: null');
  assert.equal(route.requireWarehouse, false, 'requireWarehouse: false');

  // Tanpa token sama sekali.
  const body = postJson(built, {
    action: 'WAREHOUSE_EXECUTIVE_OVERVIEW',
    bulan: '2026-12',
    tahun: '2026'
  });

  assert.equal(body.status, 'success');
  assert.equal(body.code, 200);
  const data = body.data;
  assert.ok(data, 'data harus tersedia');
  assert.equal(data.bulan, '2026-12');
  assert.equal(data.tahun, '2026');
  assert.ok(data.generatedAt, 'generatedAt harus terisi');

  const entities = data.entities;
  assert.ok(Array.isArray(entities) && entities.length === 2, 'harus ada 2 entitas');

  const byWarehouse = {};
  entities.forEach(function (e) { byWarehouse[e.warehouse] = e; });

  ['EPIC', 'GEA'].forEach(function (code) {
    const e = byWarehouse[code];
    assert.ok(e, 'entitas ' + code + ' harus ada');
    assert.equal(e.warehouse, code);
    assert.ok(typeof e.name === 'string' && e.name.length > 0, 'name harus terisi');

    // Metrik PO.
    const po = e.po;
    assert.ok(po, 'po harus ada pada ' + code);
    assert.equal(typeof po.totalPo, 'number', 'totalPo harus number');
    assert.equal(typeof po.onProgress, 'number', 'onProgress harus number');
    assert.equal(typeof po.done, 'number', 'done harus number');
    assert.equal(typeof po.completionRate, 'number', 'completionRate harus number');
    assert.ok(Array.isArray(po.monthly) && po.monthly.length === 12, 'monthly harus 12 elemen');
    po.monthly.forEach(function (m, i) {
      assert.equal(typeof m, 'number', 'monthly[' + i + '] harus number');
    });

    // Metrik pengiriman / delay.
    const ob = e.outbound;
    assert.ok(ob, 'outbound harus ada pada ' + code);
    assert.equal(typeof ob.totalDo, 'number', 'totalDo harus number');
    assert.equal(typeof ob.onTime, 'number', 'onTime harus number');
    assert.equal(typeof ob.delay, 'number', 'delay harus number');
    assert.equal(typeof ob.onTimeRate, 'number', 'onTimeRate harus number');
    assert.ok(Array.isArray(ob.lateDos), 'lateDos harus array');
    assert.ok(ob.lateDos.length <= 5, 'maksimal 5 daftar DO delay');
  });

  // Asumsi data yang di-seed (sumber: Outbound_Log, No. DO unik).
  // Pada periode 2026-12 ada 5 No. DO unik (DO-001 tercatat 2x item/SKU
  // tetapi dihitung 1): DO-001 (DELIVERED), DO-002 (PICKED),
  // DO-003 (DISPATCHED), DO-007 (TERKIRIM) = 3 done; DO-002 dan DO-008
  // (DRAFT) = 2 onProgress. totalPo = 5, done = 3, onProgress = 2,
  // completionRate = 60. Data Pengajuan_Order sengaja diabaikan.
  const epic = byWarehouse.EPIC;
  assert.equal(epic.po.totalPo, 5, 'EPIC totalPo harus 5 (No. DO unik, bukan baris SKU)');
  assert.equal(epic.po.done, 3, 'EPIC done harus 3');
  assert.equal(epic.po.onProgress, 2, 'EPIC onProgress harus 2');
  assert.equal(epic.po.completionRate, 60, 'EPIC completionRate harus 60');
  assert.deepEqual(epic.po.monthly, [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 5],
    'EPIC monthly harus tren Jan-Des (Jan=1, Feb=1, Nov=1, Des=5)');

  // Outbound: totalDo = 5 No. DO unik pada Desember; onTime = 4
  // (DO-001, DO-002, DO-007, DO-008), delay = 1 (DO-003, 6 hari).
  assert.equal(epic.outbound.totalDo, 5, 'EPIC totalDo harus 5 (No. DO unik pada Desember)');
  assert.equal(epic.outbound.onTime, 4, 'EPIC onTime harus 4');
  assert.equal(epic.outbound.delay, 1, 'EPIC delay harus 1');
  assert.equal(epic.outbound.onTimeRate, 80, 'EPIC onTimeRate harus 80');
  assert.equal(epic.outbound.lateDos.length, 1, 'EPIC lateDos harus 1');
  assert.equal(epic.outbound.lateDos[0].noDo, 'DO-003', 'lateDos[0].noDo harus DO-003');
  assert.equal(epic.outbound.lateDos[0].delayDays, 6, 'lateDos[0].delayDays harus 6');
});

test('backend: WAREHOUSE_EXECUTIVE_OVERVIEW gagal 401 untuk route tulis publik lainnya tetap terlindungi (tidak ada mutasi publik baru)', function () {
  const built = buildExecutiveOverviewHarness();
  const body = postJson(built, {
    action: 'INVENTORY_LIST',
    warehouse: 'EPIC'
  });
  assert.equal(body.status, 'error');
  assert.equal(body.code, 401);
});

/* ------------------------------------------------------------------ *
 *  Frontend: overview.html dan js/overview.js sintaks valid dan
 *  token cache-buster ?v=20261205-final konsisten.
 * ------------------------------------------------------------------ */
function runJsSyntaxCheck(source, filename) {
  // Buat sandbox minimal agar sumber JS dapat diparse/kompilasi tanpa
  // dependensi browser. Hanya memeriksa sintaks, tidak menjalankan init.
  const sandbox = {
    console: console,
    setTimeout: function (fn) { if (typeof fn === 'function') { /* no-op for syntax smoke */ } return 1; },
    clearTimeout: function () {},
    setInterval: function () { return 1; },
    clearInterval: function () {},
    Date: Date,
    Promise: Promise,
    Intl: Intl,
    JSON: JSON,
    Math: Math,
    Number: Number,
    String: String,
    Array: Array,
    Object: Object,
    encodeURIComponent: encodeURIComponent,
    decodeURIComponent: decodeURIComponent,
    isFinite: isFinite,
    isNaN: isNaN,
    fetch: function () { return Promise.resolve({ text: function () { return Promise.resolve('{"status":"error","message":"test"}'); } }); },
    document: {
      querySelector: function () { return null; },
      getElementById: function () { return null; },
      readyState: 'complete',
      addEventListener: function () {},
      body: { dataset: {}, classList: { add: function () {}, remove: function () {}, contains: function () { return false; } } }
    },
    location: { search: '' },
    window: {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: filename });
}

test('frontend: overview.html memiliki sintaks HTML utuh dan token cache-buster konsisten', function () {
  const html = read('overview.html');
  assert.ok(html.length > 0, 'overview.html tidak kosong');
  assert.ok(/<html[\s>]/.test(html), 'overview.html memiliki akar html');
  assert.ok(/<\/html>/.test(html), 'overview.html ditutup dengan baik');

  // Token cache-buster pada seluruh referensi aset internal.
  assert.ok(/\?v=20261205-final/.test(html), 'overview.html memakai token cache-buster');
  assert.ok(/js\/overview\.js\?v=20261205-final/.test(html), 'overview.js diunduh dengan token cache-buster');
  assert.ok(/css\/base\.css\?v=20261205-final/.test(html), 'base.css memakai token cache-buster');
  assert.ok(/js\/config\.js\?v=20261205-final/.test(html), 'config.js memakai token cache-buster');

  // Judul dan dua entitas terlihat.
  assert.ok(/WAREHOUSE OVERVIEW/.test(html), 'judul WAREHOUSE OVERVIEW tertera');
  assert.ok(/CV\. EPIC/.test(html), 'CV. EPIC tertera');
  assert.ok(/PT\. GEA/.test(html), 'PT. GEA tertera');
});

test('frontend: js/overview.js sintaks valid dan memakai token cache-buster yang konsisten dengan HTML', function () {
  const js = read('js/overview.js');
  assert.ok(js.length > 0, 'js/overview.js tidak kosong');

  assert.doesNotThrow(function () {
    runJsSyntaxCheck(js, 'js/overview.js');
  }, 'js/overview.js harus memiliki sintaks JavaScript valid');

  // Endpoint yang dipanggil adalah baca publik (tanpa token), aksi WAREHOUSE_EXECUTIVE_OVERVIEW.
  assert.ok(/WAREHOUSE_EXECUTIVE_OVERVIEW/.test(js), 'js/overview.js memanggil aksi WAREHOUSE_EXECUTIVE_OVERVIEW');

  // Konsistensi token: HTML merujuk JS dengan token cache-buster yang sama.
  const html = read('overview.html');
  assert.ok(html.indexOf('js/overview.js?v=20261205-final') !== -1,
    'overview.html merujuk overview.js dengan ?v=20261205-final');
});
