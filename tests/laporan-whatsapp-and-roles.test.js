'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function read(fileName) {
  return fs.readFileSync(path.join(ROOT, fileName), 'utf8');
}

function loadAuth() {
  const source = read(path.join('js', 'auth.js'));
  const noopEl = () => ({
    textContent: '', hidden: false, disabled: false, style: {}, dataset: {},
    value: '', classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, removeAttribute() {}, getAttribute() { return null; },
    addEventListener() {}, focus() {}, appendChild() {}, removeChild() {}, querySelector() { return null; }, querySelectorAll() { return []; }
  });
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Date,
    URLSearchParams,
    TextEncoder,
    crypto: { subtle: { digest: async () => new ArrayBuffer(32) } },
    window: null,
    document: {
      body: { classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, setAttribute() {}, removeAttribute() {}, style: {} },
      getElementById() { return noopEl(); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener() {},
      dispatchEvent() {},
      createElement() { return noopEl(); }
    },
    sessionStorage: { _data: {}, getItem() { return null; }, setItem() {}, removeItem() {} },
    localStorage: { _data: {}, getItem() { return null; }, setItem() {}, removeItem() {} },
    location: { href: '', hash: '' },
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; }
  };
  sandbox.window = sandbox;
  sandbox.WMS = {
    config: { SESSION_KEY: 'wms.session.v1', ROLE_RANK: { STAFF: 1, SUPERVISOR: 2, HOD: 2 } },
    warehouseCode: 'EPIC',
    warehouses: { EPIC: { page: 'cv-epic.html' }, GEA: { page: 'pt-gea.html' } },
    ui: { toast() {} },
    api: { request() { return Promise.resolve({}); }, isAuthError() { return false; } }
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/auth.js' });
  return sandbox.WMS.auth;
}

function loadLaporan() {
  const source = read(path.join('js', 'laporan.js'));
  const sandbox = {
    console: { log() {}, error() {}, warn() {} },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    location: { search: '' },
    setTimeout,
    clearTimeout,
    URLSearchParams,
    document: {
      body: { classList: { contains() { return false; } } },
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener() {},
      createElement() { return { setAttribute() {}, style: {}, click() {}, remove() {}, appendChild() {}, select() {} }; }
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/laporan.js' });
  return sandbox.WMS.laporan;
}

test('WMS.auth.isMonitoringViewer setara untuk SUPERVISOR dan HOD (SPV dinormalisasi)', function () {
  const auth = loadAuth();
  assert.equal(auth.isMonitoringViewer('SUPERVISOR'), true);
  assert.equal(auth.isMonitoringViewer('SPV'), true); // kompatibilitas lama
  assert.equal(auth.isMonitoringViewer('HOD'), true);
  assert.equal(auth.isMonitoringViewer('STAFF'), false);
  assert.equal(auth.isMonitoringViewer('supervisor'), true);
  assert.equal(auth.isMonitoringViewer('spv'), true);
  assert.equal(auth.isMonitoringViewer(''), false);
});

test('WMS.auth.canAccessHppFinance hanya membuka SUPERVISOR/HOD/FINANCE (SPV dinormalisasi)', function () {
  const auth = loadAuth();
  assert.equal(auth.canAccessHppFinance('SUPERVISOR'), true);
  assert.equal(auth.canAccessHppFinance('SPV'), true); // kompatibilitas lama
  assert.equal(auth.canAccessHppFinance('HOD'), true);
  assert.equal(auth.canAccessHppFinance('FINANCE'), true);
  assert.equal(auth.canAccessHppFinance('finance'), true);
  assert.equal(auth.canAccessHppFinance('STAFF'), false);
  assert.equal(auth.canAccessHppFinance(''), false);
});

test('shell sidebar/topbar menerapkan Laporan semua role dan Monitoring setara SUPERVISOR/HOD', function () {
  ['cv-epic.html', 'pt-gea.html'].forEach(function (fileName) {
    const html = read(fileName);
    const navStart = html.indexOf('<nav class="sidebar__nav"');
    const navEnd = html.indexOf('</nav>', navStart);
    const nav = html.slice(navStart, navEnd);
    const topbarStart = html.indexOf('<div class="topbar__actions">');
    const topbarEnd = html.indexOf('</div>', topbarStart + 500); // rough but ok
    const topbar = html.slice(topbarStart, topbarEnd);

    assert.match(nav, /data-module="laporan"[\s\S]*?<span class="nav-item__text">Laporan<\/span>/);
    assert.doesNotMatch(nav, /data-module="laporan"[^>]*data-requires-role=/);

    assert.match(nav, /href="dashboard-so\.html"[\s\S]*?data-allowed-roles="SUPERVISOR,HOD"[\s\S]*?>/);
    const hrHref = fileName === 'pt-gea.html' ? 'dashboard-hr.html?from=GEA' : 'dashboard-hr.html?from=EPIC';
    assert.ok(nav.includes(hrHref), fileName + ' harus punya link Monitoring HR');
    assert.match(nav, /data-allowed-roles="SUPERVISOR,HOD"[\s\S]*?data-hr-nav|data-hr-nav[\s\S]*?data-allowed-roles="SUPERVISOR,HOD"/);

    const visibleTopbar = topbar.split('Kompatibilitas test/tautan lama')[0];
    assert.ok(!/>\s*Monitoring SO\s*</.test(visibleTopbar), fileName + ' topbar tidak boleh punya tombol Monitoring SO');
    assert.ok(!/>\s*Monitoring HR\s*</.test(visibleTopbar), fileName + ' topbar tidak boleh punya tombol Monitoring HR');
    assert.ok(!/>\s*Pusat Laporan\s*</.test(visibleTopbar), fileName + ' topbar tidak boleh punya tombol Pusat Laporan');
    assert.match(html, /data-goto="laporan"/, fileName + ' tetap punya kompatibilitas data-goto laporan');
  });
});

test('buildWhatsAppText menghasilkan format valid untuk 5 jenis laporan', function () {
  const laporan = loadLaporan();
  const build = laporan.buildWhatsAppText;
  assert.equal(typeof build, 'function');

  const commonMeta = { entityCode: 'EPIC', periodLabel: 'Periode Aktif — Mei 2026', isArchiveMode: false };

  const rekap = build([
    { Kode_SKU: 'SKU-1', Nama_Barang: 'Barang A', Lokasi_Rak: 'A1', Saldo_Awal: 1, Masuk: 2, Keluar: 0, Saldo_Akhir: 3 },
    { Kode_SKU: 'SKU-2', Nama_Barang: 'Barang B', Lokasi_Rak: 'A2', Saldo_Awal: 8, Masuk: 3, Keluar: 1, Saldo_Akhir: 10 }
  ], 'rekap-stok', commonMeta);
  assert.match(rekap, /\*LAPORAN OPERASIONAL GUDANG .*CV EPIC\*/);
  assert.match(rekap, /Jenis: \*Laporan Rincian Persediaan\*/);
  assert.match(rekap, /Total SKU: 2/);
  assert.match(rekap, /Total Saldo Awal: 9/);
  assert.match(rekap, /Total Masuk: 5/);
  assert.match(rekap, /Total Keluar: 1/);
  assert.match(rekap, /Total Saldo Akhir: 13/);
  assert.match(rekap, /SKU-1/);

  const mutasi = build([
    { Tanggal: '2026-05-01', Kode_SKU: 'SKU-1', Jenis_Transaksi: 'INBOUND', Qty_Masuk: 5, Qty_Keluar: 0, Saldo_Akhir: 5 }
  ], 'mutasi', commonMeta);
  assert.match(mutasi, /Laporan Kartu Stok/);
  assert.match(mutasi, /Total Mutasi: 1/);
  assert.match(mutasi, /Qty Masuk: 5/);
  assert.match(mutasi, /SKU-1/);

  const outbound = build([
    { No_DO: 'DO-001', Tujuan_Customer: 'Toko A', Kode_SKU: 'SKU-1', Qty: 3, Status_Kirim: 'DELIVERED', Status_OTD: 'ONTIME' }
  ], 'outbound', commonMeta);
  assert.match(outbound, /Laporan Barang Keluar/);
  assert.match(outbound, /Total Order: 1/);
  assert.match(outbound, /Baris Tepat Waktu: 1/);
  assert.match(outbound, /DO-001/);

  const inbound = build([
    { ID_Inbound: 'IN-001', Tanggal: '2026-05-02', Supplier: 'PT Supplier', Kode_SKU: 'SKU-9', Qty_RCV: 8, Status_Inbound: 'PUTAWAY_COMPLETED' }
  ], 'inbound', commonMeta);
  assert.match(inbound, /Laporan Penerimaan Barang/);
  assert.match(inbound, /Total Penerimaan: 1/);
  assert.match(inbound, /Selesai: 1/);
  assert.match(inbound, /IN-001/);

  const baso = build([
    { Tanggal_SO: '2026-05-03', Kode_SKU: 'SKU-3', Nama_Barang: 'Barang C', Stok_Sistem: 10, Stok_Fisik: 8, Selisih: -2 }
  ], 'baso', commonMeta);
  assert.match(baso, /Laporan SO/);
  assert.match(baso, /Total Item Diperiksa: 1/);
  assert.match(baso, /Item Berselisih: 1/);
  assert.match(baso, /Selisih: -2/);
});

test('normalisasi nomor WhatsApp 08... menjadi 628...', function () {
  const laporan = loadLaporan();
  const normalize = laporan.normalizeWhatsAppPhone;
  assert.equal(typeof normalize, 'function');
  assert.equal(normalize('081234567890'), '6281234567890');
  assert.equal(normalize('+62 812-3456-7890'), '6281234567890');
  assert.equal(normalize('6281234567890'), '6281234567890');
  assert.equal(normalize('81234567890'), '6281234567890');
  assert.equal(normalize(''), '');
});
