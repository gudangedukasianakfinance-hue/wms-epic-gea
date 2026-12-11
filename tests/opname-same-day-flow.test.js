'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildHarness, addSheet } = require('./gas-harness');

const STOCK_HEADERS = ['ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'];
const OUTBOUND_HEADERS = [
  'ID_Outbound', 'Tanggal_Order', 'Tanggal_Pick', 'No_DO', 'Tujuan_Customer',
  'Kode_SKU', 'Nama_Barang', 'Qty', 'Tanggal_Dispatch', 'Tgl_Target_Kirim',
  'Tgl_Aktual_Tiba', 'Status_OTD', 'Status_Kirim', 'Link_PDF'
];
const KARTU_HEADERS = ['ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi', 'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC', 'Keterangan'];
const OPNAME_HEADERS = ['ID_SO', 'Tanggal_SO', 'Kode_SKU', 'Nama_Barang', 'Stok_Sistem', 'Stok_Fisik', 'Selisih', 'Status_SO', 'Approved_By', 'Tgl_Adjustment', 'Catatan'];

function setup() {
  const harness = buildHarness({ files: ['InventoryService.gs', 'OutboundService.gs', 'OpnameService.gs'] });
  const epic = harness.spreadsheet('EPIC');
  const master = harness.spreadsheet('MASTER');
  addSheet(epic, 'Stok_Gudang', [STOCK_HEADERS.slice()]);
  addSheet(epic, 'Outbound_Log', [OUTBOUND_HEADERS.slice()]);
  addSheet(epic, 'Kartu_Stok', [KARTU_HEADERS.slice()]);
  addSheet(epic, 'Stock_Opname', [OPNAME_HEADERS.slice()]);
  addSheet(epic, 'Inbound_Log', [['ID_Inbound', 'Tanggal', 'No_PO_SJ', 'Supplier', 'Kode_SKU', 'Nama_Barang', 'Qty_RCV', 'Qty_QC_Pass', 'Qty_Karantina', 'Status_Inbound', 'Link_PDF', 'Lokasi_Rak']]);
  addSheet(epic, 'Transfer_Gudang', [['ID_Transfer', 'Tanggal', 'Gudang_Asal', 'Gudang_Tujuan', 'Kode_SKU', 'Nama_Barang', 'Qty', 'PIC']]);
  addSheet(master, 'Master_Barang', [['Kode_SKU', 'Nama_Barang', 'Kategori']]);
  addSheet(master, 'Master_Outlet', [['ID_Outlet', 'Nama_Outlet_Resmi', 'Status_Aktif']]);
  addSheet(master, 'Rekap_SO_Master', [['ID_Sesi_SO', 'Entitas', 'Jenis_SO', 'Periode_SO', 'Tanggal_SO', 'Total_SKU_Dihitung', 'Total_SKU_Sesuai', 'Total_SKU_Selisih', 'Total_Qty_Sistem', 'Total_Qty_Fisik', 'Total_Selisih_Plus', 'Total_Selisih_Minus', 'Akurasi_Persen', 'Status_Sesi', 'PIC_Hitung', 'Approved_By', 'Updated_At', 'Detail_JSON']]);
  return { harness, epic };
}

test('same-day flow: outbound PICK sebelum snapshot SO tidak dihitung ulang, PICK setelah snapshot tetap dihitung sekali', function () {
  const { harness, epic } = setup();

  // Stok awal 100, PICK pra-SO jam 08:00 sudah memotong stok menjadi 90.
  epic.getSheetByName('Stok_Gudang').rows.push(['EPIC', 'SKU-A', 'Barang A', 'RAK-A', 90, 0, '2026-12-11 08:00:00']);
  epic.getSheetByName('Outbound_Log').rows.push([
    'OUT-OLD', '2026-12-11 08:00:00', '2026-12-11 08:00:00', 'DO-OLD', 'TOKO',
    'SKU-A', 'Barang A', 10, '', '', '', '', 'PICKED', ''
  ]);
  epic.getSheetByName('Kartu_Stok').rows.push(['MUT-OLD', '2026-12-11 08:00:00', 'SKU-A', 'OUT-OLD', 'OUTBOUND', 100, 0, 10, 90, 'PICKER', '']);

  // SO snapshot 09:00 (baseline 90).
  epic.getSheetByName('Stock_Opname').rows.push([
    'SO-SAME', '2026-12-11', 'SKU-A', 'Barang A', 90, 90, 0,
    'PENDING_APPROVAL', 'COUNTER', '', '[SNAP_TS:2026-12-11 09:00:00]'
  ]);

  // PICK pasca-snapshot 10:00 qty 5, stok gudang sudah 85.
  epic.getSheetByName('Stok_Gudang').rows[1][4] = 85;
  epic.getSheetByName('Outbound_Log').rows.push([
    'OUT-NEW', '2026-12-11 10:00:00', '2026-12-11 10:00:00', 'DO-NEW', 'TOKO',
    'SKU-A', 'Barang A', 5, '', '', '', '', 'PICKED', ''
  ]);
  epic.getSheetByName('Kartu_Stok').rows.push(['MUT-NEW', '2026-12-11 10:00:00', 'SKU-A', 'OUT-NEW', 'OUTBOUND', 90, 0, 5, 85, 'PICKER', '']);

  const pending = harness.run('getPendingOpname')({ warehouse: 'EPIC', session: { namaLengkap: 'SPV' }, params: {} });
  const item = pending.items[0];

  assert.equal(Number(item.Qty_Picked_Berjalan), 5, 'Hanya PICK setelah snapshot yang dihitung');
  assert.equal(Number(item.Stok_Sistem), 85);
  assert.equal(Number(item.Stok_Fisik), 85);
  assert.equal(Number(item.Selisih), 0);

  const approved = harness.run('approveOrRejectOpname')({
    warehouse: 'EPIC', session: { namaLengkap: 'SPV' },
    params: { idSo: 'SO-SAME', decision: 'APPROVED' }
  });
  assert.equal(Number(approved.saldoAkhir), 85);
  assert.equal(Number(epic.getSheetByName('Stok_Gudang').rows[1][4]), 85);
});
