'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildHarness, addSheet } = require('./gas-harness');

const STOCK_HEADERS = ['ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'];
const KARTU_HEADERS = ['ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi', 'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC', 'Keterangan'];
const OUTBOUND_HEADERS = [
  'ID_Outbound', 'Tanggal_Order', 'Tanggal_Pick', 'No_DO', 'Tujuan_Customer',
  'Kode_SKU', 'Nama_Barang', 'Qty', 'Tanggal_Dispatch', 'Tgl_Target_Kirim',
  'Tgl_Aktual_Tiba', 'Status_OTD', 'Status_Kirim', 'Link_PDF'
];
const INBOUND_HEADERS = ['ID_Inbound', 'Tanggal', 'No_PO_SJ', 'Supplier', 'Kode_SKU', 'Nama_Barang', 'Qty_RCV', 'Qty_QC_Pass', 'Qty_Karantina', 'Status_Inbound', 'Link_PDF', 'Lokasi_Rak'];
const TRANSFER_HEADERS = ['ID_Transfer', 'Tanggal', 'Gudang_Asal', 'Gudang_Tujuan', 'Kode_SKU', 'Nama_Barang', 'Qty', 'PIC'];
const HPP_LAYER_HEADERS = ['ID_Layer', 'Entitas', 'Kode_SKU', 'Tanggal_Masuk', 'Referensi_ID', 'Jenis_Sumber', 'Status_Stok', 'Qty_Masuk', 'Qty_Sisa', 'Harga_HPP', 'Nilai_Sisa', 'Created_At', 'Updated_At'];
const HPP_MUTASI_HEADERS = ['ID_Mutasi_HPP', 'Entitas', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi', 'Qty_Keluar', 'Harga_HPP', 'Total_Nilai', 'Layer_Sumber', 'PIC', 'Created_At'];
const MASTER_HPP_HEADERS = ['Entitas', 'Kode_SKU', 'Nama_Barang', 'Kategori', 'Satuan', 'Qty_Aktif', 'Qty_Karantina', 'Qty_Sisa', 'Harga_HPP_Aktif', 'Harga_HPP_Rata', 'Nilai_Sisa', 'Status', 'Last_Updated', 'Updated_By'];

function setupEntity(harness, entitas) {
  const ss = harness.spreadsheet(entitas);
  addSheet(ss, 'Stok_Gudang', [STOCK_HEADERS.slice()]);
  addSheet(ss, 'Kartu_Stok', [KARTU_HEADERS.slice()]);
  addSheet(ss, 'Outbound_Log', [OUTBOUND_HEADERS.slice()]);
  addSheet(ss, 'Inbound_Log', [INBOUND_HEADERS.slice()]);
  addSheet(ss, 'Transfer_Gudang', [TRANSFER_HEADERS.slice()]);
  addSheet(ss, 'HPP_Layer', [HPP_LAYER_HEADERS.slice()]);
  addSheet(ss, 'HPP_Mutasi', [HPP_MUTASI_HEADERS.slice()]);
  addSheet(ss, 'Stock_Opname', [['ID_SO', 'Tanggal_SO', 'Kode_SKU', 'Nama_Barang', 'Stok_Sistem', 'Stok_Fisik', 'Selisih', 'Status_SO', 'Approved_By', 'Tgl_Adjustment', 'Catatan']]);
  return ss;
}

function buildCtx(entitas, params) {
  return {
    warehouse: entitas,
    session: { role: 'SUPERVISOR', namaLengkap: 'Tester' },
    params: Object.assign({ entitas: entitas }, params || {})
  };
}

function seedScenario(ss, entitas, sku) {
  // Stok sekarang (setelah semua mutasi): 965
  ss.getSheetByName('Stok_Gudang').rows.push([entitas, sku, 'TAS', 'RAK-A', 965, 0, '2026-12-05 08:00:00']);

  // Inbound Nov: 476 + 1500 = 1976
  ss.getSheetByName('Inbound_Log').rows.push(['IN-1', '2026-11-05', 'PO-1', 'SUP-A', sku, 'TAS', 476, 476, 0, 'PUTAWAY', '', 'RAK-A']);
  ss.getSheetByName('Inbound_Log').rows.push(['IN-2', '2026-11-10', 'PO-2', 'SUP-A', sku, 'TAS', 1500, 1500, 0, 'PUTAWAY', '', 'RAK-A']);
  ss.getSheetByName('Kartu_Stok').rows.push(['MUT-IN-1', '2026-11-05 10:00:00', sku, 'IN-1', 'INBOUND', 0, 476, 0, 476, 'SYSTEM', '']);
  ss.getSheetByName('Kartu_Stok').rows.push(['MUT-IN-2', '2026-11-10 10:00:00', sku, 'IN-2', 'INBOUND', 476, 1500, 0, 1976, 'SYSTEM', '']);

  // Outbound A: 972, pick Nov 15 tapi dispatch Des 2 (ledger tercatat Des 2 -> dulu salah bulan)
  ss.getSheetByName('Outbound_Log').rows.push([
    'OUT-A', '2026-11-15', '2026-11-15 09:00:00', 'DO-A', 'TOKO A', sku, 'TAS', 972,
    '2026-12-02', '', '', '', 'DISPATCHED', ''
  ]);
  ss.getSheetByName('Kartu_Stok').rows.push([
    'MUT-OUT-A', '2026-12-02 09:00:00', sku, 'OUT-A', 'OUTBOUND', 1976, 0, 972, 1004, 'SYSTEM', ''
  ]);

  // Outbound B: multi-SKU 1 DO. SKU target 39 (virtual/missing ledger), SKU lain punya ledger.
  // Dulu terlewat karena dedup ref-only.
  ss.getSheetByName('Outbound_Log').rows.push([
    'OUT-B', '2026-11-20', '2026-11-20 09:00:00', 'DO-B', 'TOKO B', sku, 'TAS', 39,
    '2026-12-03', '', '', '', 'PICKED', ''
  ]);
  ss.getSheetByName('Outbound_Log').rows.push([
    'OUT-B', '2026-11-20', '2026-11-20 09:00:00', 'DO-B', 'TOKO B', 'SKU-LAIN', 'BARANG LAIN', 1,
    '2026-12-03', '', '', '', 'PICKED', ''
  ]);
  ss.getSheetByName('Kartu_Stok').rows.push([
    'MUT-OUT-B-LAIN', '2026-11-20 09:00:00', 'SKU-LAIN', 'OUT-B', 'OUTBOUND', 10, 0, 1, 9, 'SYSTEM', ''
  ]);
  // SKU target OUT-B sengaja TIDAK punya baris ledger (simulasi missing ledger).

  // OPENING/HPP: layer OPENING dibuat Desember (Tarik Saldo Awal) - tidak boleh jadi masuk after-end Nov.
  ss.getSheetByName('HPP_Layer').rows.push([
    'LAYER-OPEN', entitas, sku, '2026-12-05', 'OPENING', 'OPENING', 'AKTIF',
    1004, 965, 39000, 37635000, '2026-12-05 08:00:00', '2026-12-05 08:00:00'
  ]);
  // Mutasi HPP sebagian (hanya 972 tercatat, 39 virtual belum tercatat di HPP_Mutasi)
  ss.getSheetByName('HPP_Mutasi').rows.push([
    'HM-1', entitas, '2026-11-15 09:00:00', sku, 'OUT-A', 'OUTBOUND', 972, 39000, 37908000, 'LAYER-X', 'SYSTEM', '2026-11-15 09:00:00'
  ]);
  // Konsumsi Desember dari layer opening (after end) - harus tidak merusak nilai akhir Nov
  ss.getSheetByName('HPP_Mutasi').rows.push([
    'HM-2', entitas, '2026-12-06 09:00:00', sku, 'OUT-DEC', 'OUTBOUND', 39, 39000, 1521000, 'LAYER-OPEN', 'SYSTEM', '2026-12-06 09:00:00'
  ]);
}

function seedMaster(master) {
  addSheet(master, 'Master_Barang', [
    ['Kode_SKU', 'Nama_Barang', 'Kategori', 'Satuan'],
    ['100008', 'TAS', 'GOODS', 'PCS'],
    ['SKU-LAIN', 'BARANG LAIN', 'GOODS', 'PCS']
  ]);
  addSheet(master, 'Master_HPP', [
    MASTER_HPP_HEADERS.slice(),
    ['EPIC', '100008', 'TAS', 'GOODS', 'PCS', 965, 0, 965, 39000, 39000, 37635000, 'AKTIF', '2026-12-05 08:00:00', 'SYSTEM'],
    ['GEA', '100008', 'TAS', 'GOODS', 'PCS', 965, 0, 965, 39000, 39000, 37635000, 'AKTIF', '2026-12-05 08:00:00', 'SYSTEM']
  ]);
  addSheet(master, 'Master_Outlet', [['ID_Outlet', 'Nama_Outlet_Resmi', 'Status_Aktif']]);
  addSheet(master, 'Rekap_SO_Master', [['ID_Sesi_SO', 'Entitas', 'Jenis_SO', 'Periode_SO', 'Tanggal_SO', 'Total_SKU_Dihitung', 'Total_SKU_Sesuai', 'Total_SKU_Selisih', 'Total_Qty_Sistem', 'Total_Qty_Fisik', 'Total_Selisih_Plus', 'Total_Selisih_Minus', 'Akurasi_Persen', 'Status_Sesi', 'PIC_Hitung', 'Approved_By', 'Updated_At', 'Detail_JSON']]);
}

function getSkuRow(result, sku) {
  return (result.items || []).find(function (item) { return String(item.Kode_SKU).toUpperCase() === String(sku).toUpperCase(); });
}

function assertPersediaan(result, sku) {
  const row = getSkuRow(result, sku);
  assert.ok(row, 'SKU harus ada di laporan');
  assert.equal(Number(row.Saldo_Awal), 0);
  assert.equal(Number(row.Masuk), 1976);
  assert.equal(Number(row.Keluar), 1011);
  assert.equal(Number(row.Saldo_Akhir), 965);
  assert.equal(Number(row.Nilai_Saldo_Awal), 0);
  assert.equal(Number(row.Nilai_Masuk), 77064000);
  assert.equal(Number(row.Nilai_Keluar), 39429000);
  assert.equal(Number(row.Nilai_Saldo_Akhir), 37635000);
}

test('reportPersediaan_ forward ledger akurat & terisolasi untuk EPIC dan GEA (multi-SKU DO + dispatch Des + opening Des)', function () {
  const harness = buildHarness({ files: ['AuthService.gs', 'OutboundService.gs', 'InventoryService.gs', 'HppService.gs'] });
  const master = harness.spreadsheet('MASTER');
  const epic = setupEntity(harness, 'EPIC');
  const gea = setupEntity(harness, 'GEA');
  seedMaster(master);

  seedScenario(epic, 'EPIC', '100008');
  seedScenario(gea, 'GEA', '100008');

  // Data pengganggu lintas entitas: EPIC punya SKU tambahan, GEA tidak.
  epic.getSheetByName('Stok_Gudang').rows.push(['EPIC', 'ONLY-EPIC', 'X', 'RAK-X', 5, 0, '2026-11-01 08:00:00']);
  epic.getSheetByName('Inbound_Log').rows.push(['IN-E', '2026-11-01', 'PO-E', 'SUP-E', 'ONLY-EPIC', 'X', 5, 5, 0, 'PUTAWAY', '', 'RAK-X']);
  epic.getSheetByName('Kartu_Stok').rows.push(['MUT-E', '2026-11-01 08:00:00', 'ONLY-EPIC', 'IN-E', 'INBOUND', 0, 5, 0, 5, 'SYSTEM', '']);

  const epicNov = harness.run('reportPersediaan_')(buildCtx('EPIC'), 'EPIC', '2026-11-01', '2026-11-30', '100008');
  const geaNov = harness.run('reportPersediaan_')(buildCtx('GEA'), 'GEA', '2026-11-01', '2026-11-30', '100008');

  assertPersediaan(epicNov, '100008');
  assertPersediaan(geaNov, '100008');

  // Isolasi entitas: SKU ONLY-EPIC tidak boleh bocor ke GEA.
  const geaAll = harness.run('reportPersediaan_')(buildCtx('GEA'), 'GEA', '2026-11-01', '2026-11-30', 'ALL');
  assert.equal(getSkuRow(geaAll, 'ONLY-EPIC'), undefined);

  const epicAll = harness.run('reportPersediaan_')(buildCtx('EPIC'), 'EPIC', '2026-11-01', '2026-11-30', 'ALL');
  assert.ok(getSkuRow(epicAll, 'ONLY-EPIC'));

  // Nilai saldo awal tidak boleh negatif (guard).
  assert.equal(Number(getSkuRow(epicNov, '100008').Nilai_Saldo_Awal) >= 0, true);
  assert.equal(Number(getSkuRow(geaNov, '100008').Nilai_Saldo_Awal) >= 0, true);
});
