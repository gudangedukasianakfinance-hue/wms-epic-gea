'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildHarness, addSheet } = require('./gas-harness');

function loadCoreRouter() {
  const sandbox = { window: {}, console, setTimeout, clearTimeout };
  const body = { classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} }, getAttribute() { return 'EPIC'; }, setAttribute() {}, dataset: {}, appendChild() {}, querySelector() { return null; }, querySelectorAll() { return []; } };
  const noopEl = () => ({ style:{}, classList:{ add(){}, remove(){}, toggle(){}, contains(){return false;} }, dataset:{}, setAttribute(){}, getAttribute(){return null;}, appendChild(){}, removeChild(){}, querySelector(){return null;}, querySelectorAll(){return [];}, addEventListener(){}, removeEventListener(){}, innerHTML:'', value:'', textContent:'', children:[], append(){}, prepend(){} });
  sandbox.window.window = sandbox.window;
  sandbox.window.document = { addEventListener: function () {}, getElementById: function () { return noopEl(); }, querySelector: function () { return noopEl(); }, querySelectorAll: function () { return []; }, body, createElement() { return noopEl(); }, createDocumentFragment() { return noopEl(); } };
  sandbox.window.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
  sandbox.window.location = { href: 'http://localhost/index.html', search: '', pathname: '/index.html', hash: '' };
  sandbox.window.history = { replaceState() {} };
  sandbox.window.navigator = { userAgent: 'test' };
  sandbox.window.WMS = { auth: { getSessionData: function () { return { token: 't', warehouse: 'EPIC', user: { role: 'SUPERVISOR', aksesGudang: 'EPIC', username: 'u' } }; }, isLoggedIn() { return true; } }, config: { getActiveWarehouse: function () { return 'EPIC'; } }, api: { run: async function () { return { items: [] }; } } };
  sandbox.window.escape = escape;
  sandbox.window.Intl = Intl;
  sandbox.window.matchMedia = function () { return { matches: false, addEventListener() {}, removeEventListener() {} }; };
  sandbox.document = sandbox.window.document;
  sandbox.localStorage = sandbox.window.localStorage;
  sandbox.location = sandbox.window.location;
  sandbox.navigator = sandbox.window.navigator;
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(__dirname, '..', 'js', 'core-router.js'), 'utf8');
  try {
    vm.runInContext(code, sandbox, { filename: 'core-router.js' });
  } catch (_e) {
    // boot side effects may fail in stub; UI helpers are already attached to window.WMS.ui
  }
  return sandbox.window.WMS;
}

test('boundary WITA: 2026-11-30T16:30:00Z (00:30 WITA 2026-12-01) tidak bergeser ke 2026-11-30', function () {
  const RealDate = Date;
  const fixed = new RealDate('2026-11-30T16:30:00.000Z');
  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) return new RealDate(fixed.getTime());
      return new RealDate(...args);
    }
    static now() { return fixed.getTime(); }
    static UTC(...args) { return RealDate.UTC(...args); }
    static parse(...args) { return RealDate.parse(...args); }
  }
  const sandbox = { window: {}, console, setTimeout, clearTimeout, Date: MockDate };
  const body = { classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} }, getAttribute() { return 'EPIC'; }, setAttribute() {}, dataset: {}, appendChild() {}, querySelector() { return null; }, querySelectorAll() { return []; } };
  const noopEl = () => ({ style:{}, classList:{ add(){}, remove(){}, toggle(){}, contains(){return false;} }, dataset:{}, setAttribute(){}, getAttribute(){return null;}, appendChild(){}, removeChild(){}, querySelector(){return null;}, querySelectorAll(){return [];}, addEventListener(){}, removeEventListener(){}, innerHTML:'', value:'', textContent:'', children:[], append(){}, prepend(){} });
  sandbox.window.window = sandbox.window;
  sandbox.window.document = { addEventListener() {}, getElementById() { return noopEl(); }, querySelector() { return noopEl(); }, querySelectorAll() { return []; }, body, createElement() { return noopEl(); }, createDocumentFragment() { return noopEl(); } };
  sandbox.window.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
  sandbox.window.location = { href: 'http://localhost/index.html', search: '', pathname: '/index.html', hash: '' };
  sandbox.window.history = { replaceState() {} };
  sandbox.window.navigator = { userAgent: 'test' };
  sandbox.window.WMS = { auth: { getSessionData() { return { token: 't', warehouse: 'EPIC', user: { role: 'SUPERVISOR', aksesGudang: 'EPIC', username: 'u' } }; }, isLoggedIn() { return true; } }, config: { getActiveWarehouse() { return 'EPIC'; } }, api: { run: async function () { return { items: [] }; } } };
  sandbox.window.escape = escape;
  sandbox.window.Intl = Intl;
  sandbox.window.Date = MockDate;
  sandbox.window.matchMedia = function () { return { matches: false, addEventListener() {}, removeEventListener() {} }; };
  sandbox.document = sandbox.window.document;
  sandbox.localStorage = sandbox.window.localStorage;
  sandbox.location = sandbox.window.location;
  sandbox.navigator = sandbox.window.navigator;
  sandbox.Intl = Intl;
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(__dirname, '..', 'js', 'core-router.js'), 'utf8');
  try { vm.runInContext(code, sandbox, { filename: 'core-router.js' }); } catch (_e) {}
  const WMS = sandbox.window.WMS;

  const iso = WMS.ui.todayIsoWita();
  assert.equal(iso, '2026-12-01');
  assert.equal(WMS.ui.monthStartIsoWita(), '2026-12-01');
});

test('backend parseDateOnly_/parseWitaDateTimeMs_ tetap WITA-safe pada boundary tanggal 1', function () {
  const harness = buildHarness({ files: ['Config.gs', 'InventoryService.gs', 'OutboundService.gs', 'HppService.gs', 'AuthService.gs'] });
  const parseDateOnly = harness.run('parseDateOnly_');
  const parseWitaDateTimeMs = harness.run('parseWitaDateTimeMs_');

  assert.equal(parseDateOnly('2026-12-01'), '2026-12-01');
  assert.equal(parseDateOnly('2026-12-01 00:30:00'), '2026-12-01');
  assert.equal(parseDateOnly('01/12/2026'), '2026-12-01');

  // 00:30 WITA 2026-12-01 = 16:30 UTC 2026-11-30
  const msLocalWita = parseWitaDateTimeMs('2026-12-01 00:30:00');
  const msUtc = Date.parse('2026-11-30T16:30:00.000Z');
  assert.equal(msLocalWita, msUtc);

  // Jika string sudah punya offset/Z, jangan digeser lagi.
  assert.equal(parseWitaDateTimeMs('2026-11-30T16:30:00.000Z'), msUtc);
});

test('filter kalender dari-sampai inklusif untuk Inbound/Outbound/Procurement dan Dashboard SO tanpa dropdown bulan', function () {
  const harness = buildHarness({ files: ['Config.gs', 'InventoryService.gs', 'OutboundService.gs', 'HppService.gs', 'AuthService.gs', 'InboundService.gs', 'ProcurementService.gs'] });
  const epic = harness.spreadsheet('EPIC');
  const gea = harness.spreadsheet('GEA');
  const master = harness.spreadsheet('MASTER');

  // Inbound
  addSheet(epic, 'Inbound_Log', [['ID_Inbound', 'Tanggal', 'No_PO_SJ', 'Supplier', 'Kode_SKU', 'Nama_Barang', 'Qty_RCV', 'Qty_QC_Pass', 'Qty_Karantina', 'Status_Inbound', 'Link_PDF', 'Lokasi_Rak'],
    ['IN-1', '2026-12-01', 'PO1', 'SUP', 'SKU-1', 'Barang', 10, 10, 0, 'PUTAWAY_COMPLETED', '', 'RAK-1'],
    ['IN-2', '2026-11-30', 'PO2', 'SUP', 'SKU-1', 'Barang', 5, 5, 0, 'PUTAWAY_COMPLETED', '', 'RAK-1']]);
  addSheet(epic, 'Stok_Gudang', [['ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update']]);
  addSheet(epic, 'Kartu_Stok', [['ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi', 'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC', 'Keterangan']]);
  const inbound = harness.run('getInboundList')({ warehouse: 'EPIC', session: { role: 'SUPERVISOR', aksesGudang: 'ALL' }, params: { dari: '2026-12-01', sampai: '2026-12-01' } });
  assert.equal(inbound.items.length, 1);
  assert.equal(inbound.items[0].ID_Inbound, 'IN-1');

  // Outbound
  addSheet(epic, 'Outbound_Log', [['ID_Outbound', 'Tanggal_Order', 'Tanggal_Pick', 'No_DO', 'Tujuan_Customer', 'Kode_SKU', 'Nama_Barang', 'Qty', 'Tanggal_Dispatch', 'Tgl_Target_Kirim', 'Tgl_Aktual_Tiba', 'Status_OTD', 'Status_Kirim', 'Link_PDF'],
    ['OUT-1', '2026-12-01', '2026-12-01 08:00:00', 'DO-1', 'TOKO', 'SKU-1', 'Barang', 2, '', '', '', '', 'PICKED', ''],
    ['OUT-2', '2026-11-30', '2026-11-30 08:00:00', 'DO-2', 'TOKO', 'SKU-1', 'Barang', 1, '', '', '', '', 'PICKED', '']]);
  const outbound = harness.run('getOutboundList')({ warehouse: 'EPIC', session: { role: 'SUPERVISOR', aksesGudang: 'ALL' }, params: { dari: '2026-12-01', sampai: '2026-12-01' } });
  assert.equal(outbound.items.length, 1);
  assert.equal(outbound.items[0].ID_Outbound, 'OUT-1');

  // Procurement
  addSheet(epic, 'Pengajuan_Order', [['No_Surat', 'Tanggal', 'Perihal', 'Kode_SKU', 'Nama_Barang', 'Jumlah_Pesan', 'Status_Pengajuan', 'Diajukan_Oleh', 'Approved_By', 'Approved_At', 'Link_PDF', 'Jenis_Pengajuan', 'Pihak_Pertama_Nama', 'Pihak_Pertama_Jabatan', 'Pihak_Kedua_Nama', 'Pihak_Kedua_Jabatan', 'Persen_DP', 'Sisa_Pelunasan', 'Hari_Kerja_Pelunasan', 'Tanggal_Selesai_Kerja'],
    ['SR-1', '2026-12-01', 'Perihal A', 'SKU-1', 'Barang', 1, 'APPROVED', 'U', 'A', '2026-12-01', '', 'TANPA_KESEPAKATAN', 'A', 'J', 'B', '-', 0, 0, 0, ''],
    ['SR-2', '2026-11-30', 'Perihal B', 'SKU-1', 'Barang', 1, 'APPROVED', 'U', 'A', '2026-11-30', '', 'TANPA_KESEPAKATAN', 'A', 'J', 'B', '-', 0, 0, 0, '']]);
  const procurement = harness.run('getProcurementList')({ warehouse: 'EPIC', session: { role: 'SUPERVISOR', aksesGudang: 'ALL' }, params: { dari: '2026-12-01', sampai: '2026-12-01' } });
  assert.equal(procurement.items.length, 1);
  assert.equal(procurement.items[0].noSurat, 'SR-1');
});
