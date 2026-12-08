'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { buildHarness } = require('./gas-harness');

function loadCoreRouter() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'core-router.js'), 'utf8');
  const noop = function () {};
  const classList = { add: noop, remove: noop, contains: function () { return false; }, toggle: noop };
  const fakeEl = function () {
    return {
      getAttribute: function () { return null; },
      setAttribute: noop,
      appendChild: noop,
      removeChild: noop,
      addEventListener: noop,
      querySelector: function () { return null; },
      querySelectorAll: function () { return []; },
      classList: classList,
      style: {},
      dataset: {},
      innerHTML: '',
      value: '',
      textContent: ''
    };
  };
  const sandbox = {
    console: console,
    window: {},
    document: {
      addEventListener: noop,
      querySelector: function () { return fakeEl(); },
      querySelectorAll: function () { return []; },
      getElementById: function () { return fakeEl(); },
      createElement: function () { return fakeEl(); },
      body: Object.assign(fakeEl(), { classList: classList })
    },
    localStorage: { getItem: function () { return null; }, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: function () { return null; }, setItem: noop, removeItem: noop },
    navigator: { userAgent: 'node-test' },
    location: { hash: '', replace: noop, reload: noop, href: '' },
    history: { replaceState: noop, pushState: noop },
    Intl: Intl,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    addEventListener: noop,
    removeEventListener: noop,
    CustomEvent: function CustomEvent() {},
    Event: function Event() {},
    HTMLElement: function HTMLElement() {}
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.WMS = { config: { warehouseCode: 'EPIC' }, ui: {}, state: {}, utils: {} };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/core-router.js' });
  return sandbox.window.WMS;
}

test('normalizeKartuStokTanggal_ menyeragamkan format tanggal Kartu Stok', function () {
  const harness = buildHarness({ files: ['InventoryService.gs'] });
  const normalize = harness.run('normalizeKartuStokTanggal_');

  assert.equal(normalize('2026-12-08 14:30:00', ''), '2026-12-08 14:30:00');
  assert.equal(normalize('2026-12-08', ''), '2026-12-08');
  assert.equal(normalize('08/12/2026', ''), '2026-12-08');
  assert.equal(normalize('08-12-2026 07:05', ''), '2026-12-08 07:05:00');
  assert.equal(normalize('8 Desember 2026', ''), '2026-12-08');
  assert.equal(normalize('1 Des 2026', ''), '2026-12-01');
  assert.equal(normalize('December 8, 2026 09:15:00', ''), '2026-12-08 09:15:00');
  assert.equal(normalize('', '2026-12-08 01:02:03'), '2026-12-08 01:02:03');
});

test('normalizeKartuStokTanggal_ menerima Date object (WITA)', function () {
  const harness = buildHarness({ files: ['InventoryService.gs'] });
  const normalize = harness.run('normalizeKartuStokTanggal_');
  const date = new Date('2026-12-08T06:30:00Z'); // 14:30 WITA
  assert.equal(normalize(date, ''), '2026-12-08 14:30:00');
});

test('appendKartuStok_ menulis Tanggal kanonik', function () {
  const harness = buildHarness({ files: ['InventoryService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');
  const headers = ['ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi', 'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC', 'Keterangan'];
  const stockHeaders = ['ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'];
  // ensure sheet exists
  let kartu = spreadsheet.getSheetByName('Kartu_Stok');
  if (!kartu) {
    const { addSheet } = require('./gas-harness');
    addSheet(spreadsheet, 'Kartu_Stok', [headers]);
  } else {
    kartu.rows = [headers.slice()];
  }
  let stock = spreadsheet.getSheetByName('Stok_Gudang');
  if (!stock) {
    const { addSheet } = require('./gas-harness');
    addSheet(spreadsheet, 'Stok_Gudang', [stockHeaders]);
  }

  harness.run("appendKartuStok_('EPIC', { kodeSku:'SKU-A', referensiId:'REF-1', jenisTransaksi:'INBOUND', tanggal:'8 Desember 2026 09:05:00', saldoAwal:0, qtyMasuk:1, qtyKeluar:0, pic:'TEST' })");
  const rows = spreadsheet.getSheetByName('Kartu_Stok').rows;
  assert.equal(rows[1][1], '2026-12-08 09:05:00');
});

test('frontend parseDateParts/formatDateTime mendukung DD/MM/YYYY dan nama bulan Indonesia', function () {
  const WMS = loadCoreRouter();
  const fmt = WMS.ui.formatDateTime;

  assert.equal(fmt('2026-12-08 14:30:00'), '8 Des 2026 · 14:30');
  assert.equal(fmt('08/12/2026 07:05:00'), '8 Des 2026 · 07:05');
  assert.equal(fmt('8 Desember 2026'), '8 Des 2026');
  assert.equal(fmt('1 Des 2026 09:00:00'), '1 Des 2026 · 09:00');
  assert.equal(fmt('December 8, 2026'), '8 Des 2026');
});
