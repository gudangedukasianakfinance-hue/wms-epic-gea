'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildHarness, addSheet } = require('./gas-harness');

const STOCK_HEADERS = [
  'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak',
  'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
];
const OUTBOUND_HEADERS = [
  'ID_Outbound', 'Tanggal_Order', 'Tanggal_Pick', 'No_DO', 'Tujuan_Customer',
  'Kode_SKU', 'Nama_Barang', 'Qty', 'Tanggal_Dispatch', 'Tgl_Target_Kirim',
  'Tgl_Aktual_Tiba', 'Status_OTD', 'Status_Kirim', 'Link_PDF'
];
const KARTU_HEADERS = [
  'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi',
  'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC', 'Keterangan'
];
const OPNAME_HEADERS = [
  'ID_SO', 'Tanggal_SO', 'Kode_SKU', 'Nama_Barang', 'Stok_Sistem', 'Stok_Fisik',
  'Selisih', 'Status_SO', 'Approved_By', 'Tgl_Adjustment', 'Catatan'
];

function setup() {
  const harness = buildHarness({
    files: ['InventoryService.gs', 'OutboundService.gs', 'OpnameService.gs']
  });
  const epic = harness.spreadsheet('EPIC');
  const master = harness.spreadsheet('MASTER');

  addSheet(epic, 'Stok_Gudang', [STOCK_HEADERS.slice()]);
  addSheet(epic, 'Outbound_Log', [OUTBOUND_HEADERS.slice()]);
  addSheet(epic, 'Kartu_Stok', [KARTU_HEADERS.slice()]);
  addSheet(epic, 'Stock_Opname', [OPNAME_HEADERS.slice()]);
  addSheet(epic, 'Inbound_Log', [[
    'ID_Inbound', 'Tanggal', 'No_PO_SJ', 'Supplier', 'Kode_SKU', 'Nama_Barang',
    'Qty_RCV', 'Qty_QC_Pass', 'Qty_Karantina', 'Status_Inbound', 'Link_PDF', 'Lokasi_Rak'
  ]]);
  addSheet(epic, 'Transfer_Gudang', [[
    'ID_Transfer', 'Tanggal', 'Gudang_Asal', 'Gudang_Tujuan', 'Kode_SKU', 'Nama_Barang', 'Qty', 'PIC'
  ]]);

  addSheet(master, 'Master_Barang', [['Kode_SKU', 'Nama_Barang', 'Kategori']]);
  addSheet(master, 'Master_Outlet', [['ID_Outlet', 'Nama_Outlet_Resmi', 'Status_Aktif']]);
  addSheet(master, 'Rekap_SO_Master', [[
    'ID_Sesi_SO', 'Entitas', 'Jenis_SO', 'Periode_SO', 'Tanggal_SO',
    'Total_SKU_Dihitung', 'Total_SKU_Sesuai', 'Total_SKU_Selisih',
    'Total_Qty_Sistem', 'Total_Qty_Fisik', 'Total_Selisih_Plus',
    'Total_Selisih_Minus', 'Akurasi_Persen', 'Status_Sesi', 'PIC_Hitung',
    'Approved_By', 'Updated_At', 'Detail_JSON'
  ]]);

  return { harness, epic, master };
}

function stockAktif(epic, sku) {
  const sheet = epic.getSheetByName('Stok_Gudang');
  for (let i = 1; i < sheet.rows.length; i++) {
    if (String(sheet.rows[i][1]) === sku) return Number(sheet.rows[i][4] || 0);
  }
  return null;
}

function opnameRows(epic) {
  const sheet = epic.getSheetByName('Stock_Opname');
  return sheet.rows.slice(1).map(function (r) {
    return {
      id: r[0], tanggal: r[1], sku: r[2], nama: r[3], sistem: r[4], fisik: r[5],
      selisih: r[6], status: r[7], approvedBy: r[8], tglAdj: r[9], catatan: r[10]
    };
  });
}

function kartuRows(epic) {
  const sheet = epic.getSheetByName('Kartu_Stok');
  return sheet.rows.slice(1).map(function (r) {
    return {
      id: r[0], tanggal: r[1], sku: r[2], ref: r[3], jenis: r[4],
      awal: Number(r[5] || 0), masuk: Number(r[6] || 0), keluar: Number(r[7] || 0), akhir: Number(r[8] || 0)
    };
  });
}

test('Skenario 1: PICK sebelum SO (same-day, legacy date-only cutoff) tidak dipotong ganda saat monitoring & approve', function () {
  const ctx = setup();
  const epic = ctx.epic;

  // Stok awal 100, lalu PICK qty 10 sudah terjadi (stok gudang sudah 90, ledger OUTBOUND sudah tercatat).
  epic.getSheetByName('Stok_Gudang').rows.push(['EPIC', 'SKU-A', 'Barang A', 'RAK-A', 90, 0, '2026-12-11 08:30:00']);
  epic.getSheetByName('Outbound_Log').rows.push([
    'OUT-001', '2026-12-11 08:30:00', '2026-12-11 08:30:00', 'DO-001', 'TOKO A',
    'SKU-A', 'Barang A', 10, '', '', '', '', 'PICKED', ''
  ]);
  epic.getSheetByName('Kartu_Stok').rows.push([
    'MUT-001', '2026-12-11 08:30:00', 'SKU-A', 'OUT-001', 'OUTBOUND',
    100, 0, 10, 90, 'PICKER', ''
  ]);

  // Perintah SO dibuat di tanggal yang sama (legacy date-only, tanpa SNAP_TS) -> baseline harus ambil Stok_Aktif saat itu (90).
  const created = ctx.harness.run('createOpnameOrder')({
    warehouse: 'EPIC',
    session: { namaLengkap: 'SPV' },
    params: { scope: 'ALL', tanggalSo: '2026-12-11', jenisSo: 'MINGGUAN' }
  });
  assert.equal(created.createdCount, 1);

  const so = opnameRows(epic)[0];
  assert.equal(so.sku, 'SKU-A');
  assert.equal(Number(so.sistem), 90, 'Stok_Sistem snapshot harus 90 (sudah net of PICK)');

  // Staff input fisik 90 (barang yang dipick memang sudah tidak di rak) lalu masuk PENDING_APPROVAL.
  const soSheet = epic.getSheetByName('Stock_Opname');
  soSheet.rows[1][5] = 90; // Stok_Fisik
  soSheet.rows[1][6] = 0;  // Selisih
  soSheet.rows[1][7] = 'PENDING_APPROVAL';

  // Monitoring/getPendingOpname tidak boleh mengurangkan PICK lagi.
  const pending = ctx.harness.run('getPendingOpname')({
    warehouse: 'EPIC',
    session: { namaLengkap: 'SPV' },
    params: {}
  });
  const item = pending.items[0];
  assert.equal(Number(item.Stok_Sistem), 90, 'Monitoring: sistem berjalan tetap 90');
  assert.equal(Number(item.Stok_Fisik), 90, 'Monitoring: fisik berjalan tetap 90');
  assert.equal(Number(item.Selisih), 0, 'Monitoring: selisih 0');
  assert.equal(Number(item.Qty_Picked_Berjalan || 0), 0, 'Monitoring: PICK pra-SO tidak dihitung post-count');

  // Approval tidak boleh menurunkan stok gudang untuk kedua kalinya.
  const approved = ctx.harness.run('approveOrRejectOpname')({
    warehouse: 'EPIC',
    session: { namaLengkap: 'SPV' },
    params: { idSo: so.id, decision: 'APPROVED' }
  });

  assert.equal(Number(approved.saldoAwal), 90);
  assert.equal(Number(approved.saldoAkhir), 90);
  assert.equal(Number(approved.selisih), 0);
  assert.equal(stockAktif(epic, 'SKU-A'), 90, 'Stok_Gudang harus tetap 90 (tanpa double deduction)');

  const adjustments = kartuRows(epic).filter(function (r) { return r.jenis === 'ADJUSTMENT_SO'; });
  assert.equal(adjustments.length, 0, 'Tidak boleh ada ADJUSTMENT_SO karena tidak ada selisih nyata');
});

test('Skenario 2: PICK setelah snapshot/hitung SO (same-day, ada SNAP_TS) dihitung sebagai post-count sekali', function () {
  const ctx = setup();
  const epic = ctx.epic;

  // Stok awal 100, belum ada outbound.
  epic.getSheetByName('Stok_Gudang').rows.push(['EPIC', 'SKU-A', 'Barang A', 'RAK-A', 100, 0, '2026-12-11 09:00:00']);

  // Perintah SO dibuat pukul 09:00 (SNAP_TS tersimpan) dengan baseline 100.
  epic.getSheetByName('Stock_Opname').rows.push([
    'SO-001', '2026-12-11', 'SKU-A', 'Barang A', 100, 100,
    0, 'PENDING_APPROVAL', 'COUNTER', '', 'Perintah SO [SNAP_TS:2026-12-11 09:00:00]'
  ]);

  // Setelah hitung fisik, terjadi PICK qty 10 pukul 10:30 (setelah cutoff snapshot SO).
  // Stok gudang sudah dipotong oleh alur PICK normal.
  epic.getSheetByName('Stok_Gudang').rows[1][4] = 90;
  epic.getSheetByName('Stok_Gudang').rows[1][6] = '2026-12-11 10:30:00';
  epic.getSheetByName('Outbound_Log').rows.push([
    'OUT-002', '2026-12-11 10:30:00', '2026-12-11 10:30:00', 'DO-002', 'TOKO B',
    'SKU-A', 'Barang A', 10, '', '', '', '', 'PICKED', ''
  ]);
  epic.getSheetByName('Kartu_Stok').rows.push([
    'MUT-002', '2026-12-11 10:30:00', 'SKU-A', 'OUT-002', 'OUTBOUND',
    100, 0, 10, 90, 'PICKER', ''
  ]);

  const pending = ctx.harness.run('getPendingOpname')({
    warehouse: 'EPIC',
    session: { namaLengkap: 'SPV' },
    params: {}
  });
  const item = pending.items[0];
  assert.equal(Number(item.Qty_Picked_Berjalan || 0), 10, 'PICK setelah SNAP_TS harus dihitung sebagai post-count');
  assert.equal(Number(item.Stok_Sistem), 90);
  assert.equal(Number(item.Stok_Fisik), 90);
  assert.equal(Number(item.Selisih), 0);

  const approved = ctx.harness.run('approveOrRejectOpname')({
    warehouse: 'EPIC',
    session: { namaLengkap: 'SPV' },
    params: { idSo: 'SO-001', decision: 'APPROVED' }
  });

  assert.equal(Number(approved.saldoAwal), 90);
  assert.equal(Number(approved.saldoAkhir), 90);
  assert.equal(Number(approved.selisih), 0);
  assert.equal(stockAktif(epic, 'SKU-A'), 90, 'Stok akhir tetap 90 (potongan PICK hanya sekali)');
});

test('Skenario 3: PICK pra-SO dilanjutkan ke DISPATCHED setelah SO di-approve tidak memotong stok lagi', function () {
  const ctx = setup();
  const epic = ctx.epic;

  epic.getSheetByName('Stok_Gudang').rows.push(['EPIC', 'SKU-A', 'Barang A', 'RAK-A', 90, 0, '2026-12-11 08:30:00']);
  epic.getSheetByName('Outbound_Log').rows.push([
    'OUT-003', '2026-12-11 08:30:00', '2026-12-11 08:30:00', 'DO-003', 'TOKO C',
    'SKU-A', 'Barang A', 10, '', '', '', '', 'PICKED', ''
  ]);
  epic.getSheetByName('Kartu_Stok').rows.push([
    'MUT-003', '2026-12-11 08:30:00', 'SKU-A', 'OUT-003', 'OUTBOUND',
    100, 0, 10, 90, 'PICKER', ''
  ]);
  epic.getSheetByName('Stock_Opname').rows.push([
    'SO-003', '2026-12-11', 'SKU-A', 'Barang A', 90, 90,
    0, 'PENDING_APPROVAL', 'COUNTER', '', '' // legacy date-only, tanpa SNAP_TS
  ]);

  const approved = ctx.harness.run('approveOrRejectOpname')({
    warehouse: 'EPIC',
    session: { namaLengkap: 'SPV' },
    params: { idSo: 'SO-003', decision: 'APPROVED' }
  });
  assert.equal(stockAktif(epic, 'SKU-A'), 90);
  assert.equal(Number(approved.selisih), 0);

  // Lanjutkan PICK -> DISPATCHED setelah SO approve.
  const dispatched = ctx.harness.run('updateOutboundStatus')({
    warehouse: 'EPIC',
    session: { namaLengkap: 'SPV' },
    params: { idOutbound: 'OUT-003', status: 'DISPATCHED' }
  });

  assert.equal(stockAktif(epic, 'SKU-A'), 90, 'Dispatch setelah approve tidak boleh memotong stok lagi');
  assert.equal(Number(dispatched.stokTerpotong || 0), 0, 'Tidak ada pemotongan baru');

  const outboundRows = kartuRows(epic).filter(function (r) { return r.jenis === 'OUTBOUND' && r.ref === 'OUT-003'; });
  assert.equal(outboundRows.length, 1, 'Ledger OUTBOUND tetap satu baris (idempoten)');
});
