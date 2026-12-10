'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildHarness, addSheet } = require('./gas-harness');

function hppHarness() {
  return buildHarness({
    files: [
      'Config.gs', 'HppService.gs', 'InventoryService.gs', 'InboundService.gs',
      'OutboundService.gs', 'OpnameService.gs', 'ProcurementService.gs',
      'UserService.gs', 'AuthService.gs', 'Code.gs'
    ]
  });
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function rows(sheet) {
  if (!sheet || sheet.rows.length === 0) return [];
  const headers = sheet.rows[0];
  return sheet.rows.slice(1).filter(function (row) {
    return row.some(function (value) { return value !== null && value !== undefined && String(value).trim() !== ''; });
  }).map(function (row) {
    const out = {};
    headers.forEach(function (header, index) { out[header] = row[index]; });
    return out;
  });
}

test('Inbound putaway membuat layer FIFO AKTIF/KARANTINA dan resolve harga dari Pengajuan_Order', function () {
  const harness = hppHarness();
  const epic = harness.spreadsheet('EPIC');

  addSheet(epic, 'Inbound_Log', [[
    'ID_Inbound', 'Tanggal', 'No_PO_SJ', 'Supplier', 'Kode_SKU', 'Nama_Barang',
    'Qty_RCV', 'Qty_QC_Pass', 'Qty_Karantina', 'Status_Inbound', 'Link_PDF', 'Lokasi_Rak'
  ], [
    'IN-001', '2026-12-10', 'PO-001', 'CV Sumber', 'SKU-A', 'Barang A',
    10, 10, 2, 'PENDING_PUTAWAY', '', 'A-01'
  ]]);
  addSheet(epic, 'Stok_Gudang', [[
    'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
  ]]);
  addSheet(epic, 'Kartu_Stok', [[
    'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi',
    'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC'
  ]]);
  addSheet(epic, 'Pengajuan_Order', [[
    'ID_Pengajuan', 'No_Surat', 'Jenis_Pengajuan', 'Tanggal', 'Perihal',
    'Pihak_Pertama_Nama', 'Pihak_Pertama_Jabatan', 'Pihak_Kedua_Nama', 'Pihak_Kedua_Jabatan',
    'Kode_SKU', 'Nama_Barang', 'Qty', 'Harga_Satuan', 'Subtotal',
    'Persen_DP', 'Durasi_Hari', 'Status_Pengajuan', 'Diajukan_Oleh', 'Approved_By'
  ], [
    'PJ-001', 'PO-001', 'TANPA_KESEPAKATAN', '2026-12-09', 'Tes',
    'A', 'SUPERVISOR', '-', '-',
    'SKU-A', 'Barang A', 10, 15000, 150000,
    0, 0, 'APPROVED', 'staff', 'spv'
  ]]);

  const result = plain(harness.run(`executePutaway({
    warehouse: 'EPIC',
    session: { namaLengkap: 'Tester' },
    params: { idInbound: 'IN-001', lokasiRak: 'A-01' }
  })`));

  assert.equal(result.status, 'PUTAWAY_COMPLETED');
  const layers = rows(epic.getSheetByName('HPP_Layer'));
  assert.equal(layers.length, 2);
  const aktif = layers.find(function (r) { return r.Status_Stok === 'AKTIF'; });
  const karantina = layers.find(function (r) { return r.Status_Stok === 'KARANTINA'; });
  assert.equal(aktif.Qty_Masuk, 10);
  assert.equal(aktif.Qty_Sisa, 10);
  assert.equal(aktif.Harga_HPP, 15000);
  assert.equal(karantina.Qty_Masuk, 2);
  assert.equal(karantina.Qty_Sisa, 2);
  assert.equal(karantina.Harga_HPP, 15000);

  const masterRows = rows(harness.spreadsheet('MASTER').getSheetByName('Master_HPP'));
  const master = masterRows.find(function (r) { return r.Entitas === 'EPIC' && r.Kode_SKU === 'SKU-A'; });
  assert.ok(master);
  assert.equal(master.Harga_HPP_Aktif, 15000);
  assert.equal(master.Harga_HPP_FIFO, 15000);
  assert.equal(master.Qty_Layer_Aktif, 10);
  assert.equal(master.Qty_Layer_Karantina, 2);
  assert.equal(master.Nilai_Persediaan, 180000);
});

test('Outbound dispatch konsumsi FIFO tertua dan rollback mengembalikan layer asal', function () {
  const harness = hppHarness();
  const epic = harness.spreadsheet('EPIC');

  addSheet(epic, 'Stok_Gudang', [[
    'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
  ], ['EPIC', 'SKU-A', 'Barang A', 'A-01', 10, 0, '2026-12-10 08:00:00']]);
  addSheet(epic, 'Kartu_Stok', [[
    'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi', 'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC'
  ]]);
  addSheet(epic, 'Outbound_Log', [[
    'ID_Outbound', 'Tanggal_Order', 'No_DO', 'Tujuan_Customer', 'Kode_SKU', 'Nama_Barang', 'Qty',
    'Tanggal_Dispatch', 'Tgl_Target_Kirim', 'Tgl_Aktual_Tiba', 'Status_OTD', 'Status_Kirim', 'Link_PDF'
  ], [
    'OUT-001', '2026-12-10', 'DO-001', 'TOKO A', 'SKU-A', 'Barang A', 8,
    '', '2026-12-11', '', '', 'PENDING', ''
  ]]);
  addSheet(epic, 'HPP_Layer', [[
    'ID_Layer', 'Layer_Key', 'Entitas', 'Kode_SKU', 'Tanggal_Masuk', 'Referensi_ID', 'Jenis_Sumber',
    'Status_Stok', 'Qty_Masuk', 'Qty_Sisa', 'Harga_HPP', 'Nilai_Sisa', 'Updated_At'
  ], [
    'LYR-001', 'EPIC|IN-OLD|SKU-A|AKTIF', 'EPIC', 'SKU-A', '2026-12-01', 'IN-OLD', 'INBOUND', 'AKTIF', 5, 5, 10000, 50000, '2026-12-01'
  ], [
    'LYR-002', 'EPIC|IN-NEW|SKU-A|AKTIF', 'EPIC', 'SKU-A', '2026-12-05', 'IN-NEW', 'INBOUND', 'AKTIF', 5, 5, 12000, 60000, '2026-12-05'
  ]]);
  addSheet(epic, 'HPP_Mutasi', [[
    'ID_HPP_Mutasi', 'Tanggal', 'Entitas', 'Kode_SKU', 'Jenis_Transaksi', 'Referensi_ID', 'Qty', 'Total_Nilai', 'Detail_Layer_JSON', 'PIC'
  ]]);

  plain(harness.run(`dispatchOutbound({
    warehouse: 'EPIC',
    session: { namaLengkap: 'Picker' },
    params: { noDo: 'DO-001', tglDispatch: '2026-12-10' }
  })`));

  let layers = rows(epic.getSheetByName('HPP_Layer'));
  assert.equal(Number(layers.find(function (r) { return r.ID_Layer === 'LYR-001'; }).Qty_Sisa), 0);
  assert.equal(Number(layers.find(function (r) { return r.ID_Layer === 'LYR-002'; }).Qty_Sisa), 2);

  let mutasi = rows(epic.getSheetByName('HPP_Mutasi'));
  assert.equal(mutasi.length, 1);
  assert.equal(mutasi[0].Jenis_Transaksi, 'OUTBOUND');
  assert.equal(Number(mutasi[0].Qty), 8);
  assert.equal(Number(mutasi[0].Total_Nilai), 86000);

  plain(harness.run(`updateOutboundStatus({
    warehouse: 'EPIC',
    session: { namaLengkap: 'Picker' },
    params: { noDo: 'DO-001', status: 'CANCELLED' }
  })`));

  layers = rows(epic.getSheetByName('HPP_Layer'));
  assert.equal(Number(layers.find(function (r) { return r.ID_Layer === 'LYR-001'; }).Qty_Sisa), 5);
  assert.equal(Number(layers.find(function (r) { return r.ID_Layer === 'LYR-002'; }).Qty_Sisa), 5);

  mutasi = rows(epic.getSheetByName('HPP_Mutasi'));
  assert.equal(mutasi.some(function (r) { return r.Jenis_Transaksi === 'RESTORE_OUTBOUND'; }), true);
});

test('Transfer antar gudang membawa biaya per unit layer asal ke gudang tujuan', function () {
  const harness = hppHarness();
  const epic = harness.spreadsheet('EPIC');
  const gea = harness.spreadsheet('GEA');

  addSheet(epic, 'Stok_Gudang', [[
    'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
  ], ['EPIC', 'SKU-A', 'Barang A', 'A-01', 8, 0, '2026-12-10']]);
  addSheet(epic, 'Kartu_Stok', [[
    'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi', 'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC'
  ]]);
  addSheet(epic, 'Transfer_Gudang', [[
    'ID_Transfer', 'Tanggal', 'Tipe', 'Gudang_Asal', 'Gudang_Tujuan', 'Kode_SKU', 'Nama_Barang', 'Qty', 'Status', 'Link_PDF'
  ]]);
  addSheet(epic, 'HPP_Layer', [[
    'ID_Layer', 'Layer_Key', 'Entitas', 'Kode_SKU', 'Tanggal_Masuk', 'Referensi_ID', 'Jenis_Sumber',
    'Status_Stok', 'Qty_Masuk', 'Qty_Sisa', 'Harga_HPP', 'Nilai_Sisa', 'Updated_At'
  ], ['LYR-001', 'K1', 'EPIC', 'SKU-A', '2026-12-01', 'IN-1', 'INBOUND', 'AKTIF', 5, 5, 10000, 50000, '2026-12-01'],
     ['LYR-002', 'K2', 'EPIC', 'SKU-A', '2026-12-02', 'IN-2', 'INBOUND', 'AKTIF', 3, 3, 13000, 39000, '2026-12-02']]);
  addSheet(epic, 'HPP_Mutasi', [[
    'ID_HPP_Mutasi', 'Tanggal', 'Entitas', 'Kode_SKU', 'Jenis_Transaksi', 'Referensi_ID', 'Qty', 'Total_Nilai', 'Detail_Layer_JSON', 'PIC'
  ]]);

  addSheet(gea, 'Stok_Gudang', [[
    'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
  ]]);
  addSheet(gea, 'Kartu_Stok', [[
    'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi', 'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC'
  ]]);
  addSheet(gea, 'Transfer_Gudang', [[
    'ID_Transfer', 'Tanggal', 'Tipe', 'Gudang_Asal', 'Gudang_Tujuan', 'Kode_SKU', 'Nama_Barang', 'Qty', 'Status', 'Link_PDF'
  ]]);
  addSheet(gea, 'HPP_Layer', [[
    'ID_Layer', 'Layer_Key', 'Entitas', 'Kode_SKU', 'Tanggal_Masuk', 'Referensi_ID', 'Jenis_Sumber',
    'Status_Stok', 'Qty_Masuk', 'Qty_Sisa', 'Harga_HPP', 'Nilai_Sisa', 'Updated_At'
  ]]);
  addSheet(gea, 'HPP_Mutasi', [[
    'ID_HPP_Mutasi', 'Tanggal', 'Entitas', 'Kode_SKU', 'Jenis_Transaksi', 'Referensi_ID', 'Qty', 'Total_Nilai', 'Detail_Layer_JSON', 'PIC'
  ]]);

  const result = plain(harness.run(`transferAntarGudang({
    warehouse: 'EPIC',
    session: { namaLengkap: 'Admin' },
    params: {
      targetWarehouse: 'GEA',
      kodeSku: 'SKU-A',
      qty: 6,
      pdfBase64: 'UEs=',
      pdfFileName: 'transfer.pdf'
    }
  })`));

  assert.equal(result.status, 'SELESAI');

  const epicLayers = rows(epic.getSheetByName('HPP_Layer'));
  assert.equal(Number(epicLayers.find(function (r) { return r.ID_Layer === 'LYR-001'; }).Qty_Sisa), 0);
  assert.equal(Number(epicLayers.find(function (r) { return r.ID_Layer === 'LYR-002'; }).Qty_Sisa), 2);

  const geaLayers = rows(gea.getSheetByName('HPP_Layer'));
  assert.equal(geaLayers.length, 2);
  assert.deepEqual(geaLayers.map(function (r) { return Number(r.Harga_HPP); }).sort(function (a,b){return a-b;}), [10000,13000]);
  assert.deepEqual(geaLayers.map(function (r) { return Number(r.Qty_Sisa); }).sort(function (a,b){return a-b;}), [1,5]);
});

test('Stock Opname plus/minus memperbarui layer FIFO dan selaras dengan Stok_Gudang', function () {
  const harness = hppHarness();
  const epic = harness.spreadsheet('EPIC');

  addSheet(epic, 'Stock_Opname', [[
    'ID_SO', 'Tanggal_SO', 'Kode_SKU', 'Stok_Sistem', 'Stok_Fisik', 'Selisih', 'Status_SO', 'PIC_Hitung', 'Approved_By', 'Tgl_Adjustment'
  ], ['SO-001', '2026-12-10', 'SKU-A', 5, 7, 2, 'PENDING_APPROVAL', 'staff', '', '']]);
  addSheet(epic, 'Stok_Gudang', [[
    'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
  ], ['EPIC', 'SKU-A', 'Barang A', 'A-01', 5, 0, '2026-12-10']]);
  addSheet(epic, 'Kartu_Stok', [[
    'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi', 'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC'
  ]]);
  addSheet(epic, 'Outbound_Log', [[
    'ID_Outbound', 'Tanggal_Order', 'No_DO', 'Tujuan_Customer', 'Kode_SKU', 'Nama_Barang', 'Qty', 'Tanggal_Dispatch', 'Tgl_Target_Kirim', 'Tgl_Aktual_Tiba', 'Status_OTD', 'Status_Kirim', 'Link_PDF'
  ]]);
  addSheet(epic, 'HPP_Layer', [[
    'ID_Layer', 'Layer_Key', 'Entitas', 'Kode_SKU', 'Tanggal_Masuk', 'Referensi_ID', 'Jenis_Sumber', 'Status_Stok', 'Qty_Masuk', 'Qty_Sisa', 'Harga_HPP', 'Nilai_Sisa', 'Updated_At'
  ], ['LYR-001', 'K1', 'EPIC', 'SKU-A', '2026-12-01', 'IN-1', 'INBOUND', 'AKTIF', 5, 5, 10000, 50000, '2026-12-01']]);
  addSheet(epic, 'HPP_Mutasi', [[
    'ID_HPP_Mutasi', 'Tanggal', 'Entitas', 'Kode_SKU', 'Jenis_Transaksi', 'Referensi_ID', 'Qty', 'Total_Nilai', 'Detail_Layer_JSON', 'PIC'
  ]]);
  addSheet(harness.spreadsheet('MASTER'), 'Master_HPP', [[
    'Entitas', 'Kode_SKU', 'Nama_Barang', 'Kategori', 'Satuan', 'Harga_HPP_FIFO', 'Harga_HPP_Rata2', 'Harga_HPP_Override', 'Pakai_Override', 'Harga_HPP_Aktif', 'Qty_Layer_Aktif', 'Qty_Layer_Karantina', 'Nilai_Persediaan', 'Metode', 'Sumber', 'Status', 'Berlaku_Mulai', 'Updated_At', 'Updated_By', 'Catatan'
  ], ['EPIC', 'SKU-A', 'Barang A', '', '', 10000, 10000, 0, false, 10000, 5, 0, 50000, 'FIFO', 'INBOUND', 'AKTIF', '2026-12-01', '2026-12-01', 'sys', '']]);

  plain(harness.run(`decideSoDashboardSession({
    warehouse: 'EPIC',
    session: { namaLengkap: 'Supervisor' },
    params: { entitas: 'EPIC', idSesiSo: 'SO-001', decision: 'APPROVED' }
  })`));

  let layers = rows(epic.getSheetByName('HPP_Layer'));
  const adj = layers.find(function (r) { return r.Jenis_Sumber === 'ADJUSTMENT_SO'; });
  assert.ok(adj);
  assert.equal(Number(adj.Qty_Sisa), 2);
  assert.equal(Number(adj.Harga_HPP), 10000);

  // Minus case
  addSheet(epic, 'Stock_Opname', [[
    'ID_SO', 'Tanggal_SO', 'Kode_SKU', 'Stok_Sistem', 'Stok_Fisik', 'Selisih', 'Status_SO', 'PIC_Hitung', 'Approved_By', 'Tgl_Adjustment'
  ], ['SO-002', '2026-12-11', 'SKU-A', 7, 4, -3, 'PENDING_APPROVAL', 'staff', '', '']]);
  // update stock snapshot to current
  const stockSheet = epic.getSheetByName('Stok_Gudang');
  stockSheet.rows[1][4] = 7;

  plain(harness.run(`decideSoDashboardSession({
    warehouse: 'EPIC',
    session: { namaLengkap: 'Supervisor' },
    params: { entitas: 'EPIC', idSesiSo: 'SO-002', decision: 'APPROVED' }
  })`));

  layers = rows(epic.getSheetByName('HPP_Layer'));
  const totalSisa = layers.reduce(function (sum, r) { return sum + Number(r.Qty_Sisa || 0); }, 0);
  const stokAktif = Number(rows(epic.getSheetByName('Stok_Gudang'))[0].Stok_Aktif);
  assert.equal(totalSisa, stokAktif);
  assert.equal(stokAktif, 4);

  const masterRows = rows(harness.spreadsheet('MASTER').getSheetByName('Master_HPP'));
  const master = masterRows.find(function (r) { return r.Entitas === 'EPIC' && r.Kode_SKU === 'SKU-A'; });
  assert.ok(master);
  assert.equal(Number(master.Qty_Layer_Aktif), 4);
});

test('mod-procurement auto-fill harga dari HPP_LOOKUP dan menghormati edit manual', async function () {
  const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'mod-procurement.js'), 'utf8');

  function makeClassList() {
    const values = new Set();
    return {
      add: function (v) { values.add(v); },
      remove: function (v) { values.delete(v); },
      contains: function (v) { return values.has(v); },
      toggle: function (v, force) {
        if (force === undefined) {
          if (values.has(v)) { values.delete(v); return false; }
          values.add(v); return true;
        }
        if (force) values.add(v); else values.delete(v);
        return !!force;
      }
    };
  }

  function makeEl(tag) {
    return {
      tagName: String(tag || 'div').toUpperCase(),
      value: '',
      textContent: '',
      innerHTML: '',
      dataset: {},
      style: {},
      children: [],
      className: '',
      classList: makeClassList(),
      attributes: {},
      disabled: false,
      isConnected: true,
      setAttribute: function (k, v) { this.attributes[k] = String(v); if (k.indexOf('data-') === 0) { this.dataset[k.slice(5).replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); })] = String(v); } },
      getAttribute: function (k) { if (k.indexOf('data-') === 0) { const key = k.slice(5).replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); }); return Object.prototype.hasOwnProperty.call(this.dataset, key) ? this.dataset[key] : null; } return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; },
      appendChild: function (child) { this.children.push(child); return child; },
      querySelector: function (selector) { return this.querySelectorAll(selector)[0] || null; },
      querySelectorAll: function (selector) {
        const out = [];
        const walk = (node) => {
          (node.children || []).forEach(function (child) {
            let match = false;
            if (selector === '.proc-item__price') match = (child.className || '').indexOf('proc-item__price') !== -1 && (child.className || '').indexOf('proc-item__price-wrap') === -1 && (child.className || '').indexOf('proc-item__price-hint') === -1;
            if (selector === '.proc-item__price-hint') match = (child.className || '').indexOf('proc-item__price-hint') !== -1;
            if (selector === '.proc-item__sku') match = (child.className || '').indexOf('proc-item__sku') !== -1;
            if (selector === '.proc-item__name') match = (child.className || '').indexOf('proc-item__name') !== -1;
            if (match) out.push(child);
            walk(child);
          });
        };
        walk(this);
        return out;
      },
      closest: function () { return null; },
      addEventListener: function () {},
      dispatchEvent: function () { return true; }
    };
  }

  const row = makeEl('div');
  row.setAttribute('data-item', '1');
  const sku = makeEl('input'); sku.className = 'input proc-item__sku'; sku.value = 'SKU-A';
  const name = makeEl('input'); name.className = 'input proc-item__name';
  const wrap = makeEl('div'); wrap.className = 'proc-item__price-wrap';
  const price = makeEl('input'); price.className = 'input proc-item__price num'; price.dataset.manual = '0'; price.dataset.autoFilled = '0';
  const hint = makeEl('small'); hint.className = 'proc-item__price-hint';
  wrap.appendChild(price); wrap.appendChild(hint);
  row.appendChild(sku); row.appendChild(name); row.appendChild(wrap);
  row.closest = function (sel) { return sel === '[data-item]' ? row : null; };

  let registered = null;
  const sandbox = {
    console,
    window: {},
    document: {
      createEvent: function () { return { initEvent: function () {} }; },
      activeElement: null
    },
    WMS: {
      config: { getActiveWarehouse: function () { return 'EPIC'; } },
      auth: { getWarehouse: function () { return 'EPIC'; } },
      ui: {
        num: function (v) { const n = Number(String(v == null ? '' : v).replace(/[^0-9.-]/g, '')); return isFinite(n) ? n : 0; },
        toast: function () {},
        esc: function (v) { return String(v == null ? '' : v); },
        formatQty: function (v) { return String(v); },
        currentMonthWita: function () { return '2026-12'; },
        monthOptions: function () { return ['2026-12']; },
        todayIso: function () { return '2026-12-10'; },
        filterTable: function () { return { apply: function () {} }; },
        bindPagination: function () {},
        paginate: function (items) { return { items: items, page: 1, totalPages: 1, totalItems: (items || []).length }; },
        renderPagination: function () {},
        skuDatalist: function () { return ''; },
        confirm: function () {},
        openModal: function () {},
        setBusy: function () {},
        showInlineError: function () {}
      },
      api: {
        request: async function (action, params) {
          if (action === 'HPP_LOOKUP' && params.kodeSku === 'SKU-A') {
            return { hargaHppAktif: 12345, status: 'AKTIF' };
          }
          throw new Error('unexpected call');
        }
      },
      registerModule: function (def) { registered = def; }
    }
  };
  sandbox.window.WMS = sandbox.WMS;
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/mod-procurement.js' });

  // Access internal helpers via module scope is not exported; simulate by using DOM behavior contract through source-level check.
  // Instead, invoke auto-fill by evaluating helper through a minimal harness around the registered module.
  assert.ok(registered, 'module registered');

  const probeApi = sandbox.WMS.procurement._test;
  assert.ok(probeApi && typeof probeApi.applyHppAutoFill === 'function');

  await probeApi.applyHppAutoFill(row, 'SKU-A');
  assert.equal(price.value, '12345');
  assert.equal(price.dataset.autoFilled, '1');
  assert.equal(price.dataset.manual, '0');
  assert.match(hint.textContent, /Acuan HPP FIFO aktif/);

  // manual edit should be respected
  sandbox.document.activeElement = price;
  price.value = '99999';
  price.dataset.manual = '1';
  price.dataset.autoFilled = '0';
  hint.textContent = 'Harga disesuaikan manual';

  await probeApi.applyHppAutoFill(row, 'SKU-A');
  assert.equal(price.value, '99999');
  assert.equal(price.dataset.manual, '1');
  assert.match(hint.textContent, /manual/i);
});
