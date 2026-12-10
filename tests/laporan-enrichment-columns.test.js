'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildHarness, addSheet } = require('./gas-harness');

const KARTU_HEADERS = [
  'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi',
  'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC'
];
const OUTBOUND_HEADERS = [
  'ID_Outbound', 'No_DO', 'Tujuan_Customer', 'Kode_SKU', 'Qty',
  'Tanggal_Order', 'Tanggal_Pick', 'Tanggal_Dispatch', 'Status_Kirim',
  'Status_OTD', 'Tgl_Target_Kirim', 'Tgl_Aktual_Tiba'
];
const INBOUND_HEADERS = [
  'ID_Inbound', 'Tanggal', 'No_PO_SJ', 'Supplier', 'Kode_SKU', 'Nama_Barang',
  'Qty_RCV', 'Qty_QC_Pass', 'Qty_Karantina', 'Status_Inbound', 'Link_PDF', 'Lokasi_Rak'
];
const STOK_HEADERS = [
  'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
];
const MASTER_HEADERS = ['Kode_SKU', 'Nama_Barang', 'Kategori', 'Satuan', 'Status'];
const REKAP_SO_HEADERS = [
  'ID_Sesi', 'Entitas', 'Gudang', 'Tanggal_Mulai', 'Status_Sesi', 'Total_Item',
  'Total_Selisih_Plus', 'Total_Selisih_Minus', 'PIC', 'Approved_By', 'Detail_JSON'
];

function plain(v) { return JSON.parse(JSON.stringify(v)); }

test('getStockCard enriches Nama_Barang and Tujuan/namaOutlet for real and virtual rows', function () {
  const harness = buildHarness({ files: ['Config.gs', 'InventoryService.gs', 'OutboundService.gs', 'AuthService.gs'] });
  addSheet(harness.spreadsheet('MASTER'), 'Master_Barang', [
    MASTER_HEADERS,
    ['SKU-A', 'Barang A', 'Minuman', 'Botol', 'AKTIF'],
    ['SKU-B', 'Barang B', 'Snack', 'Pcs', 'AKTIF']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Kartu_Stok', [
    KARTU_HEADERS,
    ['MUT-1', '2026-05-01', 'SKU-A', 'IN-1', 'INBOUND', 0, 10, 0, 10, 'PIC1'],
    ['MUT-2', '2026-05-02', 'SKU-A', 'OUT-1', 'OUTBOUND', 10, 0, 2, 8, 'PIC1']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Outbound_Log', [
    OUTBOUND_HEADERS,
    ['OUT-1', 'DO-001', 'Outlet Maju', 'SKU-A', 2, '2026-05-02', '2026-05-02', '2026-05-02', 'DELIVERED', 'ON_TIME', '', ''],
    // virtual row: PICKED, no kartu stok entry
    ['OUT-2', 'DO-002', 'Outlet Sejahtera', 'SKU-B', 3, '2026-05-03', '2026-05-03', '', 'PICKED', '', '', '']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Inbound_Log', [
    INBOUND_HEADERS,
    ['IN-1', '2026-05-01', 'PO-1', 'Supplier Satu', 'SKU-A', 'Barang A', 10, 10, 0, 'PUTAWAY_COMPLETED', '', 'RAK-A']
  ]);

  const card = harness.run('getStockCard')({ warehouse: 'EPIC', params: { bulan: '' } });
  const items = plain(card.items);
  const inbound = items.find(function (i) { return i.Referensi_ID === 'IN-1'; });
  const outbound = items.find(function (i) { return i.Referensi_ID === 'OUT-1'; });
  const virtual = items.find(function (i) { return i.Referensi_ID === 'OUT-2' || i.isVirtual === true; });

  assert.ok(inbound, 'inbound row exists');
  assert.equal(inbound.Nama_Barang, 'Barang A');
  assert.match(inbound.Tujuan, /Supplier: Supplier Satu/);
  assert.match(inbound.namaOutlet, /Supplier: Supplier Satu/);

  assert.ok(outbound, 'outbound row exists');
  assert.equal(outbound.Nama_Barang, 'Barang A');
  assert.equal(outbound.Tujuan, 'Outlet Maju');
  assert.equal(outbound.namaOutlet, 'Outlet Maju');
  assert.equal(outbound.noDokumen, 'DO-001');

  assert.ok(virtual, 'virtual outbound row exists');
  assert.equal(virtual.isVirtual, true);
  assert.equal(virtual.Nama_Barang, 'Barang B');
  assert.equal(virtual.Tujuan, 'Outlet Sejahtera');
  assert.equal(virtual.namaOutlet, 'Outlet Sejahtera');
  assert.equal(virtual.noDokumen, 'DO-002');
});

test('getReportData enriches SO/persediaan/penerimaan/barang-keluar and avoids false 0 for missing HPP', function () {
  const harness = buildHarness({ files: ['Config.gs', 'InventoryService.gs', 'InboundService.gs', 'OutboundService.gs', 'AuthService.gs', 'HppService.gs'] });
  addSheet(harness.spreadsheet('MASTER'), 'Master_Barang', [
    MASTER_HEADERS,
    ['SKU-A', 'Barang A', 'Minuman', 'Botol', 'AKTIF'],
    ['SKU-B', 'Barang B', 'Snack', 'Pcs', 'AKTIF']
  ]);
  addSheet(harness.spreadsheet('MASTER'), 'Rekap_SO_Master', [
    REKAP_SO_HEADERS,
    ['SO-1', 'EPIC', 'EPIC', '2026-05-10', 'APPROVED', 1, 0, 1, 'Rina', 'Budi', JSON.stringify([{ Kode_SKU: 'SKU-A', Stok_Sistem: 10, Stok_Fisik: 9, Selisih: -1 }])]
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Stok_Gudang', [
    STOK_HEADERS,
    ['SKU-A', '', 'RAK-1', 8, 0, '2026-05-10'],
    ['SKU-B', 'Barang B', 'RAK-2', 5, 0, '2026-05-10']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Kartu_Stok', [
    KARTU_HEADERS,
    ['MUT-1', '2026-05-01', 'SKU-A', 'IN-1', 'INBOUND', 0, 10, 0, 10, 'PIC1'],
    ['MUT-2', '2026-05-02', 'SKU-A', 'OUT-1', 'OUTBOUND', 10, 0, 2, 8, 'PIC1']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Inbound_Log', [
    INBOUND_HEADERS,
    ['IN-1', '2026-05-01', 'PO-1', 'Supplier Satu', 'SKU-A', '', 10, 10, 0, 'PUTAWAY_COMPLETED', '', 'RAK-1']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Outbound_Log', [
    OUTBOUND_HEADERS,
    ['OUT-1', 'DO-001', 'Outlet Maju', 'SKU-A', 2, '2026-05-02', '2026-05-02', '2026-05-02', 'DELIVERED', 'ON_TIME', '', '']
  ]);

  const ctxBase = { warehouse: 'EPIC', session: { role: 'SUPERVISOR', aksesGudang: 'EPIC' } };

  const so = harness.run('getReportData')(Object.assign({}, ctxBase, { params: { jenis: 'so', entitas: 'EPIC' } }));
  assert.equal(so.items[0].Kode_SKU, 'SKU-A');
  assert.equal(so.items[0].Nama_Barang, 'Barang A');
  assert.equal(so.items[0].ID_SO, 'SO-1');
  assert.equal(so.items[0].Approved_By, 'Budi');

  const pers = harness.run('getReportData')(Object.assign({}, ctxBase, { params: { jenis: 'persediaan', entitas: 'EPIC' } }));
  const skuA = pers.items.find(function (i) { return i.Kode_SKU === 'SKU-A'; });
  assert.equal(skuA.Nama_Barang, 'Barang A');
  assert.equal(skuA.Kategori, 'Minuman');
  assert.equal(skuA.Satuan, 'Botol');
  assert.equal(skuA.Saldo_Akhir, 8);
  assert.equal(skuA.Masuk, 10);
  assert.equal(skuA.Keluar, 2);
  assert.equal(skuA.Saldo_Awal, 0);
  assert.equal(skuA.Saldo_Awal + skuA.Masuk - skuA.Keluar, skuA.Saldo_Akhir);
  // no HPP layer exists -> must be null, not false 0
  assert.equal(skuA.Harga_HPP, null);
  assert.equal(skuA.Nilai_Saldo_Akhir, null);
  assert.equal(skuA.Nilai_Saldo_Awal, null);
  assert.equal(skuA.Nilai_Masuk, null);
  assert.equal(skuA.Nilai_Keluar, null);

  const inbound = harness.run('getReportData')(Object.assign({}, ctxBase, { params: { jenis: 'penerimaan', entitas: 'EPIC' } }));
  assert.equal(inbound.items[0].Nama_Barang, 'Barang A');
  assert.equal(inbound.items[0].Tanggal, '2026-05-01');

  const outbound = harness.run('getReportData')(Object.assign({}, ctxBase, { params: { jenis: 'barang-keluar', entitas: 'EPIC' } }));
  assert.equal(outbound.items[0].Nama_Barang, 'Barang A');
  assert.equal(outbound.items[0].Tanggal_Dispatch, '2026-05-02');
});
