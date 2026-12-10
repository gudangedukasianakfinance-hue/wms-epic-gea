"use strict";

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { buildHarness, addSheet } = require('./gas-harness');

const KARTU_HEADERS = [
  'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi',
  'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC'
];
const STOK_HEADERS = [
  'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
];
const MASTER_HEADERS = ['Kode_SKU', 'Nama_Barang', 'Kategori', 'Satuan', 'Status'];
const HPP_LAYER_HEADERS = [
  'ID_Layer','Layer_Key','Entitas','Kode_SKU','Tanggal_Masuk','Referensi_ID','Jenis_Sumber','Status_Stok','Qty_Masuk','Qty_Sisa','Harga_HPP','Nilai_Sisa','Updated_At'
];
const HPP_MUTASI_HEADERS = [
  'ID_HPP_Mutasi','Tanggal','Entitas','Kode_SKU','Jenis_Transaksi','Referensi_ID','Qty','Total_Nilai','Detail_Layer_JSON','PIC'
];

function loadLaporanSandbox() {
  const sandbox = { window: {}, console, setTimeout, clearTimeout };
  sandbox.window.window = sandbox.window;
  sandbox.window.document = { addEventListener: function(){}, getElementById: function(){ return null; }, querySelector: function(){ return null; }, querySelectorAll: function(){ return []; }, body: { classList: { add(){}, remove(){}, contains:function(){ return false; } } } };
  sandbox.window.localStorage = { getItem(){ return null; }, setItem(){}, removeItem(){} };
  sandbox.window.WMS = { auth: { getSessionData: function(){ return { token:'t', warehouse:'EPIC', user:{ role:'SUPERVISOR', aksesGudang:'EPIC', username:'u' } }; }, getSession: function(){ return { token:'t', warehouse:'EPIC', user:{ role:'SUPERVISOR', aksesGudang:'EPIC', username:'u' } }; }, hasRole: function(){ return true; }, canAccessHppFinance: function(){ return true; } }, config: { getActiveWarehouse: function(){ return 'EPIC'; } }, api: { run: async function(){ return { items: [] }; } }, ui: { esc: function(s){ return String(s==null?'':s); }, showToast: function(){} } };
  sandbox.window.escape = escape;
  sandbox.document = sandbox.window.document;
  sandbox.localStorage = sandbox.window.localStorage;
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(__dirname, '..', 'js', 'laporan.js'), 'utf8');
  vm.runInContext(code, sandbox, { filename: 'laporan.js' });
  return sandbox.window.WMS.laporan;
}

test('kartu stok report has 9 columns without Nama_Barang and PIC', function () {
  const laporan = loadLaporanSandbox();
  const jenis = laporan.JENIS_LAPORAN['kartu-stok'];
  const fields = jenis.kolom.map(function (c) { return c.field; });
  assert.equal(JSON.stringify(fields), JSON.stringify(['Tanggal','Kode_SKU','Jenis_Transaksi','Referensi_ID','Tujuan','Saldo_Awal','Qty_Masuk','Qty_Keluar','Saldo_Akhir']));
  assert.equal(fields.includes('Nama_Barang'), false);
  assert.equal(fields.includes('PIC'), false);
  assert.equal(laporan.JENIS_LAPORAN.mutasi.kolom, jenis.kolom);
});

test('persediaan computes period saldo/qty identity and month-to-month continuity', function () {
  const harness = buildHarness({ files: ['Config.gs', 'InventoryService.gs', 'OutboundService.gs', 'HppService.gs', 'AuthService.gs'] });
  addSheet(harness.spreadsheet('MASTER'), 'Master_Barang', [
    MASTER_HEADERS,
    ['SKU-A', 'Barang A', 'Minuman', 'Botol', 'AKTIF']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Stok_Gudang', [
    STOK_HEADERS,
    // current position now: 12 aktif + 1 karantina = 13
    ['SKU-A', 'Barang A', 'RAK-1', 12, 1, '2026-06-10']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Kartu_Stok', [
    KARTU_HEADERS,
    // before May
    ['M1','2026-04-01','SKU-A','IN-APR','INBOUND',0,5,0,5,'P'],
    // May period: inbound 10 (QC pass) + karantina 2 (physical, included in Masuk) - outbound 4 => net +8
    ['M2','2026-05-02','SKU-A','IN-MAY','INBOUND',5,10,0,15,'P'],
    ['M3','2026-05-02','SKU-A','IN-MAY','KARANTINA',15,2,0,15,'P'],
    ['M4','2026-05-15','SKU-A','OUT-MAY','OUTBOUND',15,0,4,11,'P'],
    // June after end of May (affects current but after May end): outbound 2
    ['M5','2026-06-05','SKU-A','OUT-JUN','OUTBOUND',11,0,2,9,'P']
  ]);

  const ctx = { warehouse: 'EPIC', session: { role: 'SUPERVISOR', aksesGudang: 'EPIC' } };
  const may = harness.run('getReportData')(Object.assign({}, ctx, { params: { jenis: 'persediaan', entitas: 'EPIC', dari: '2026-05-01', sampai: '2026-05-31' } }));
  const june = harness.run('getReportData')(Object.assign({}, ctx, { params: { jenis: 'persediaan', entitas: 'EPIC', dari: '2026-06-01', sampai: '2026-06-30' } }));

  const aMay = may.items.find(function(i){ return i.Kode_SKU === 'SKU-A'; });
  const aJun = june.items.find(function(i){ return i.Kode_SKU === 'SKU-A'; });
  assert.ok(aMay && aJun);

  // May: saldo sekarang 13, netAfterEnd (June movement > May 31) = -2 => saldo akhir May = 13 - (-2) = 15? wait: after end means > 2026-05-31, so June OUT (-2) netAfterEnd = (0-2) = -2, saldoAkhir = 13 - (-2)=15
  assert.equal(aMay.Saldo_Akhir, 15);
  // Masuk May includes INBOUND 10 + KARANTINA 2 = 12
  assert.equal(aMay.Masuk, 12);
  assert.equal(aMay.Keluar, 4);
  assert.equal(aMay.Saldo_Awal, 7); // 15 - 12 + 4
  assert.equal(aMay.Saldo_Awal + aMay.Masuk - aMay.Keluar, aMay.Saldo_Akhir);

  // June: netAfterEnd after 2026-06-30 = 0, saldoAkhir = 13
  assert.equal(aJun.Saldo_Akhir, 13);
  assert.equal(aJun.Masuk, 0);
  assert.equal(aJun.Keluar, 2);
  assert.equal(aJun.Saldo_Awal, 15);
  // continuity: May saldo akhir == June saldo awal
  assert.equal(aMay.Saldo_Akhir, aJun.Saldo_Awal);
});

test('persediaan valuation uses HPP layers/mutations and returns null when no HPP data', function () {
  const harness = buildHarness({ files: ['Config.gs', 'InventoryService.gs', 'OutboundService.gs', 'HppService.gs', 'AuthService.gs'] });
  addSheet(harness.spreadsheet('MASTER'), 'Master_Barang', [
    MASTER_HEADERS,
    ['SKU-A', 'Barang A', 'Minuman', 'Botol', 'AKTIF'],
    ['SKU-B', 'Barang B', 'Snack', 'Pcs', 'AKTIF']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Stok_Gudang', [
    STOK_HEADERS,
    ['SKU-A', 'Barang A', 'RAK-1', 8, 0, '2026-05-31'],
    ['SKU-B', 'Barang B', 'RAK-2', 5, 0, '2026-05-31']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Kartu_Stok', [
    KARTU_HEADERS,
    ['M1','2026-05-01','SKU-A','IN-1','INBOUND',0,10,0,10,'P'],
    ['M2','2026-05-10','SKU-A','OUT-1','OUTBOUND',10,0,2,8,'P'],
    ['M3','2026-05-01','SKU-B','IN-2','INBOUND',0,5,0,5,'P']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'HPP_Layer', [
    HPP_LAYER_HEADERS,
    ['LYR-1','K1','EPIC','SKU-A','2026-05-01','IN-1','INBOUND','AKTIF',10,8,1000,8000,'2026-05-01']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'HPP_Mutasi', [
    HPP_MUTASI_HEADERS,
    ['HPM-1','2026-05-10','EPIC','SKU-A','OUTBOUND','OUT-1',2,2000,'[]','P']
  ]);

  const ctx = { warehouse: 'EPIC', session: { role: 'SUPERVISOR', aksesGudang: 'EPIC' } };
  const res = harness.run('getReportData')(Object.assign({}, ctx, { params: { jenis: 'persediaan', entitas: 'EPIC', dari: '2026-05-01', sampai: '2026-05-31' } }));
  const a = res.items.find(function(i){ return i.Kode_SKU === 'SKU-A'; });
  const b = res.items.find(function(i){ return i.Kode_SKU === 'SKU-B'; });

  assert.equal(a.Saldo_Awal, 0);
  assert.equal(a.Masuk, 10);
  assert.equal(a.Keluar, 2);
  assert.equal(a.Saldo_Akhir, 8);
  assert.equal(a.Nilai_Masuk, 10000);
  assert.equal(a.Nilai_Keluar, 2000);
  assert.equal(a.Nilai_Saldo_Akhir, 8000);
  assert.equal(a.Nilai_Saldo_Awal, 0);
  assert.equal(a.Nilai_Saldo_Awal + a.Nilai_Masuk - a.Nilai_Keluar, a.Nilai_Saldo_Akhir);

  // SKU-B no HPP data
  assert.equal(b.Nilai_Saldo_Akhir, null);
  assert.equal(b.Nilai_Saldo_Awal, null);
  assert.equal(b.Nilai_Masuk, null);
  assert.equal(b.Nilai_Keluar, null);
});

test('csv/excel raw export keeps numeric values for persediaan qty and valuation', function () {
  const laporan = loadLaporanSandbox();
  const jenis = laporan.JENIS_LAPORAN['persediaan'];
  const row = {
    Kode_SKU: 'SKU-A', Nama_Barang: 'Barang A', Kategori: 'Minuman', Satuan: 'Botol', Lokasi_Rak: 'R1',
    Saldo_Awal: 5, Nilai_Saldo_Awal: 5000, Masuk: 10, Nilai_Masuk: 10000, Keluar: 2, Nilai_Keluar: 2000,
    Saldo_Akhir: 13, Nilai_Saldo_Akhir: 13000
  };
  const cols = jenis.kolom;
  const map = {};
  cols.forEach(function(c){ map[c.field] = laporan.rawValueForExport(c, row); });
  assert.equal(map.Saldo_Awal, 5);
  assert.equal(map.Masuk, 10);
  assert.equal(map.Keluar, 2);
  assert.equal(map.Saldo_Akhir, 13);
  assert.equal(map.Nilai_Saldo_Awal, 5000);
  assert.equal(map.Nilai_Masuk, 10000);
  assert.equal(map.Nilai_Keluar, 2000);
  assert.equal(map.Nilai_Saldo_Akhir, 13000);

  const rowNull = Object.assign({}, row, { Nilai_Saldo_Awal: null, Nilai_Masuk: null, Nilai_Keluar: null, Nilai_Saldo_Akhir: null });
  const cNilai = cols.find(function(c){ return c.field === 'Nilai_Saldo_Akhir'; });
  assert.equal(laporan.rawValueForExport(cNilai, rowNull), '');
  assert.equal(laporan.formatDisplayValue(cNilai, rowNull.Nilai_Saldo_Akhir), '—');
});
