'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildHarness, addSheet } = require('./gas-harness');

const PENGAJUAN_HEADERS = [
  'ID_Pengajuan', 'No_Surat', 'Jenis_Pengajuan', 'Tanggal', 'Perihal',
  'Pihak_Pertama_Nama', 'Pihak_Pertama_Jabatan', 'Pihak_Kedua_Nama', 'Pihak_Kedua_Jabatan',
  'Kode_SKU', 'Nama_Barang', 'Qty', 'Harga_Satuan', 'Subtotal',
  'Keterangan', 'Diajukan_Oleh', 'Status_Pengajuan', 'Approved_By', 'Link_PDF'
];

const INBOUND_HEADERS = [
  'ID_Inbound', 'Tanggal', 'No_PO_SJ', 'Supplier', 'Kode_SKU', 'Nama_Barang',
  'Qty_RCV', 'Qty_QC_Pass', 'Qty_Karantina', 'Status_Inbound', 'Link_PDF', 'Lokasi_Rak',
  'Keterangan'
];

const STOCK_HEADERS = [
  'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak',
  'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
];

const KARTU_HEADERS = [
  'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi',
  'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC', 'Keterangan'
];

function pengajuanRow(overrides) {
  const d = Object.assign({
    id: 'PR-001',
    no: '001/GEA-SMD/PO/I/2026',
    jenis: 'PO',
    tanggal: '2026-01-02',
    perihal: 'Pengadaan',
    p1Nama: 'Budi',
    p1Jabatan: 'Staff',
    p2Nama: 'Vendor A',
    p2Jabatan: 'Sales',
    sku: 'SKU-A',
    nama: 'Barang A',
    qty: 10,
    harga: 1000,
    subtotal: 10000,
    ket: '',
    diajukan: 'Budi',
    status: 'PENDING_APPROVAL',
    approvedBy: '',
    pdf: ''
  }, overrides || {});
  return [d.id, d.no, d.jenis, d.tanggal, d.perihal, d.p1Nama, d.p1Jabatan, d.p2Nama, d.p2Jabatan,
    d.sku, d.nama, d.qty, d.harga, d.subtotal, d.ket, d.diajukan, d.status, d.approvedBy, d.pdf];
}

function inboundRow(overrides) {
  const d = Object.assign({
    id: 'IN-001',
    tanggal: '2026-01-02',
    po: '001/GEA-SMD/PO/I/2026',
    supplier: 'Vendor A',
    sku: 'SKU-A',
    nama: 'Barang A',
    qtyRcv: 10,
    qtyQcPass: 0,
    qtyKarantina: 0,
    status: 'PENDING',
    pdf: '',
    rak: '',
    ket: 'Rencana inbound dari pengajuan PR-001 (001/GEA-SMD/PO/I/2026).'
  }, overrides || {});
  return [d.id, d.tanggal, d.po, d.supplier, d.sku, d.nama, d.qtyRcv, d.qtyQcPass, d.qtyKarantina,
    d.status, d.pdf, d.rak, d.ket];
}

function setup(options) {
  const opts = options || {};
  const harness = buildHarness({ files: ['ProcurementService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');
  addSheet(spreadsheet, 'Pengajuan_Order', [PENGAJUAN_HEADERS].concat(opts.pengajuanRows || []));
  addSheet(spreadsheet, 'Inbound_Log', [INBOUND_HEADERS].concat(opts.inboundRows || []));
  addSheet(spreadsheet, 'Stok_Gudang', [STOCK_HEADERS].concat(opts.stockRows || [
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '5', '0', '2026-01-01 08:00:00']
  ]));
  addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS].concat(opts.kartuRows || []));
  return { harness, spreadsheet };
}

function ctx(overrides) {
  return Object.assign({
    warehouse: 'EPIC',
    session: { namaLengkap: 'Ibu HOD', role: 'HOD' },
    payload: { noSurat: '001/GEA-SMD/PO/I/2026', alasan: 'Vendor batal kirim' }
  }, overrides || {});
}

test('PROCUREMENT_CANCEL: role STAFF ditolak (403)', function () {
  const env = setup({ pengajuanRows: [pengajuanRow()], inboundRows: [inboundRow()] });
  assert.throws(function () {
    env.harness.run('cancelProcurement')(ctx({ session: { namaLengkap: 'Staff A', role: 'STAFF' } }));
  }, function (err) {
    assert.equal(err.code, 403);
    assert.match(String(err.message), /HOD atau SUPERVISOR/);
    return true;
  });
});

test('PROCUREMENT_CANCEL: role SUPERVISOR dapat membatalkan PENDING_APPROVAL', function () {
  const env = setup({
    pengajuanRows: [pengajuanRow({ status: 'PENDING_APPROVAL' })],
    inboundRows: [inboundRow({ status: 'PENDING' })]
  });

  const result = env.harness.run('cancelProcurement')(ctx({
    session: { namaLengkap: 'Spv A', role: 'SUPERVISOR' },
    payload: { noSurat: '001/GEA-SMD/PO/I/2026', alasan: 'Duplikat input' }
  }));

  assert.equal(result.statusPengajuan, 'CANCELLED');
  assert.equal(result.cancelledBy, 'Spv A');
  assert.equal(result.role, 'SUPERVISOR');
  assert.equal(result.inboundCancelledCount, 1);

  const pengajuan = env.spreadsheet.getSheetByName('Pengajuan_Order').rows[1];
  assert.equal(pengajuan[16], 'CANCELLED');
  assert.match(String(pengajuan[14] || ''), /CANCELLED oleh Spv A \(SUPERVISOR\)/);
  assert.equal(pengajuan[17], 'Spv A');

  const inbound = env.spreadsheet.getSheetByName('Inbound_Log').rows[1];
  assert.equal(inbound[9], 'CANCELLED');
  assert.match(String(inbound[12] || ''), /CANCELLED oleh Spv A \(SUPERVISOR\)/);
});

test('PROCUREMENT_CANCEL: role SUPERVISOR dapat membatalkan APPROVED selama inbound pending', function () {
  const env = setup({
    pengajuanRows: [pengajuanRow({ status: 'APPROVED', approvedBy: 'Supervisor Lama' })],
    inboundRows: [inboundRow({ status: 'PENDING_PUTAWAY' })]
  });

  const result = env.harness.run('cancelProcurement')(ctx({
    session: { namaLengkap: 'Spv B', role: 'SUPERVISOR' },
    payload: { noSurat: '001/GEA-SMD/PO/I/2026', alasan: 'Vendor batal kirim' }
  }));

  assert.equal(result.statusPengajuan, 'CANCELLED');
  assert.equal(result.cancelledBy, 'Spv B');
  assert.equal(result.inboundCancelledCount, 1);

  const pengajuan = env.spreadsheet.getSheetByName('Pengajuan_Order').rows[1];
  assert.equal(pengajuan[16], 'CANCELLED');
  assert.equal(pengajuan[17], 'Spv B');

  const inbound = env.spreadsheet.getSheetByName('Inbound_Log').rows[1];
  assert.equal(inbound[9], 'CANCELLED');
});

test('HOD dapat membatalkan PENDING_APPROVAL: pengajuan CANCELLED, inbound pending CANCELLED, stok/kartu tidak berubah', function () {
  const env = setup({
    pengajuanRows: [
      pengajuanRow({ id: 'PR-001', sku: 'SKU-A', qty: 10, status: 'PENDING_APPROVAL' }),
      pengajuanRow({ id: 'PR-001', sku: 'SKU-B', nama: 'Barang B', qty: 2, status: 'PENDING_APPROVAL' })
    ],
    inboundRows: [
      inboundRow({ id: 'IN-001', sku: 'SKU-A', nama: 'Barang A', status: 'PENDING' }),
      inboundRow({ id: 'IN-002', sku: 'SKU-B', nama: 'Barang B', status: 'PENDING_PUTAWAY' })
    ],
    stockRows: [['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '5', '0', '2026-01-01 08:00:00']]
  });

  const stockBefore = JSON.stringify(env.spreadsheet.getSheetByName('Stok_Gudang').rows);
  const kartuBefore = JSON.stringify(env.spreadsheet.getSheetByName('Kartu_Stok').rows);

  const result = env.harness.run('cancelProcurement')(ctx({ session: { namaLengkap: 'Ibu HOD', role: 'HOD' } }));

  assert.equal(result.statusPengajuan, 'CANCELLED');
  assert.equal(result.inboundCancelledCount, 2);

  const pengajuanRows = env.spreadsheet.getSheetByName('Pengajuan_Order').rows.slice(1);
  pengajuanRows.forEach(function (row) {
    assert.equal(row[16], 'CANCELLED'); // Status_Pengajuan
    assert.match(String(row[14] || ''), /CANCELLED oleh Ibu HOD \(HOD\)/); // Keterangan
    assert.equal(row[17], 'Ibu HOD'); // Approved_By / PIC pembatalan
  });

  const inboundRows = env.spreadsheet.getSheetByName('Inbound_Log').rows.slice(1);
  inboundRows.forEach(function (row) {
    assert.equal(row[9], 'CANCELLED'); // Status_Inbound
    assert.match(String(row[12] || ''), /CANCELLED oleh Ibu HOD \(HOD\)/); // Keterangan
  });

  assert.equal(JSON.stringify(env.spreadsheet.getSheetByName('Stok_Gudang').rows), stockBefore);
  assert.equal(JSON.stringify(env.spreadsheet.getSheetByName('Kartu_Stok').rows), kartuBefore);
});

test('SUPERVISOR dapat membatalkan APPROVED bila inbound terkait masih pending', function () {
  const env = setup({
    pengajuanRows: [pengajuanRow({ status: 'APPROVED', approvedBy: 'Spv Lama' })],
    inboundRows: [inboundRow({ status: 'PENDING_PUTAWAY' })]
  });

  const result = env.harness.run('cancelProcurement')(ctx({
    session: { namaLengkap: 'Pak Supervisor', role: 'SUPERVISOR' },
    payload: { noSurat: '001/GEA-SMD/PO/I/2026', alasan: 'Perubahan rencana' }
  }));

  assert.equal(result.statusPengajuan, 'CANCELLED');
  assert.equal(result.cancelledBy, 'Pak Supervisor');
  assert.equal(result.inboundCancelledCount, 1);

  const pengajuan = env.spreadsheet.getSheetByName('Pengajuan_Order').rows[1];
  assert.equal(pengajuan[16], 'CANCELLED');
  assert.match(String(pengajuan[14] || ''), /Perubahan rencana/);
  const inbound = env.spreadsheet.getSheetByName('Inbound_Log').rows[1];
  assert.equal(inbound[9], 'CANCELLED');
});

test('Pembatalan ditolak bila inbound terkait sudah RECEIVED', function () {
  const env = setup({
    pengajuanRows: [pengajuanRow({ status: 'APPROVED' })],
    inboundRows: [inboundRow({ status: 'RECEIVED' })]
  });

  assert.throws(function () {
    env.harness.run('cancelProcurement')(ctx());
  }, function (err) {
    assert.equal(err.code, 409);
    assert.match(String(err.message), /sudah diterima|diproses/i);
    return true;
  });

  // Status tidak berubah
  assert.equal(env.spreadsheet.getSheetByName('Pengajuan_Order').rows[1][16], 'APPROVED');
  assert.equal(env.spreadsheet.getSheetByName('Inbound_Log').rows[1][9], 'RECEIVED');
});

test('Pembatalan ditolak bila inbound terkait sudah PUTAWAY_COMPLETED', function () {
  const env = setup({
    pengajuanRows: [pengajuanRow({ status: 'APPROVED' })],
    inboundRows: [inboundRow({ status: 'PUTAWAY_COMPLETED' })]
  });

  assert.throws(function () {
    env.harness.run('cancelProcurement')(ctx({ session: { namaLengkap: 'Pak Supervisor', role: 'SUPERVISOR' } }));
  }, function (err) {
    assert.equal(err.code, 409);
    assert.match(String(err.message), /PUTAWAY_COMPLETED/);
    return true;
  });

  assert.equal(env.spreadsheet.getSheetByName('Pengajuan_Order').rows[1][16], 'APPROVED');
  assert.equal(env.spreadsheet.getSheetByName('Inbound_Log').rows[1][9], 'PUTAWAY_COMPLETED');
});

test('Pembatalan PENDING_APPROVAL tanpa baris inbound tetap berhasil (belum ada rencana inbound)', function () {
  const env = setup({
    pengajuanRows: [pengajuanRow({ status: 'PENDING_APPROVAL' })],
    inboundRows: []
  });

  const result = env.harness.run('cancelProcurement')(ctx());
  assert.equal(result.statusPengajuan, 'CANCELLED');
  assert.equal(result.inboundCancelledCount, 0);
  assert.equal(env.spreadsheet.getSheetByName('Pengajuan_Order').rows[1][16], 'CANCELLED');
});
