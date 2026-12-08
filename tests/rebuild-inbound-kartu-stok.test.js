'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildHarness, addSheet } = require('./gas-harness');

const STOCK_HEADERS = [
  'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak',
  'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
];

const KARTU_HEADERS = [
  'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi',
  'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC', 'Keterangan'
];

const INBOUND_HEADERS = [
  'ID_Inbound', 'Tanggal', 'No_PO_SJ', 'Supplier', 'Kode_SKU', 'Nama_Barang',
  'Qty_RCV', 'Qty_QC_Pass', 'Qty_Karantina', 'Status_Inbound', 'Link_PDF', 'Lokasi_Rak',
  'Keterangan'
];

const KARTU_COL = {
  idMutasi: 0,
  tanggal: 1,
  sku: 2,
  referensi: 3,
  jenis: 4,
  saldoAwal: 5,
  masuk: 6,
  keluar: 7,
  saldoAkhir: 8,
  pic: 9,
  keterangan: 10
};

function inboundRow(overrides) {
  const data = Object.assign({
    id: 'IN-1',
    tanggal: '2026-12-01',
    po: 'PO-1',
    supplier: 'Supplier A',
    sku: 'SKU-A',
    nama: 'Barang A',
    qtyRcv: 10,
    qtyQcPass: 0,
    qtyKarantina: 0,
    status: 'PUTAWAY_COMPLETED',
    linkPdf: '',
    lokasi: 'RAK-A',
    keterangan: ''
  }, overrides || {});

  return [
    data.id, data.tanggal, data.po, data.supplier, data.sku, data.nama,
    String(data.qtyRcv), String(data.qtyQcPass), String(data.qtyKarantina),
    data.status, data.linkPdf, data.lokasi, data.keterangan
  ];
}

function stockRow(sku) {
  return ['EPIC', sku || 'SKU-A', 'Barang A', 'RAK-A', '0', '0', '2026-12-01 08:00:00'];
}

function kartuRow(overrides) {
  const data = Object.assign({
    idMutasi: 'MUT-20261201-0001',
    tanggal: '2026-12-01',
    sku: 'SKU-A',
    referensi: 'IN-1',
    jenis: 'INBOUND',
    saldoAwal: 0,
    masuk: 0,
    keluar: 0,
    saldoAkhir: 0,
    pic: 'System',
    keterangan: ''
  }, overrides || {});

  return [
    data.idMutasi, data.tanggal, data.sku, data.referensi, data.jenis,
    String(data.saldoAwal), String(data.masuk), String(data.keluar),
    String(data.saldoAkhir), data.pic, data.keterangan
  ];
}

function setup(options) {
  const opts = options || {};
  const harness = buildHarness({ files: ['InboundService.gs', 'InventoryService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');
  addSheet(spreadsheet, 'Stok_Gudang', [STOCK_HEADERS].concat(opts.stockRows || [stockRow()]));
  addSheet(spreadsheet, 'Inbound_Log', [INBOUND_HEADERS].concat(opts.inboundRows || []));
  addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS].concat(opts.kartuRows || []));
  return { harness: harness, spreadsheet: spreadsheet };
}

function kartuDataRows(spreadsheet) {
  return spreadsheet.getSheetByName('Kartu_Stok').rows.slice(1);
}

function kartuRowsByType(spreadsheet, type) {
  const wanted = String(type).toUpperCase();
  return kartuDataRows(spreadsheet).filter(function (row) {
    return String(row[KARTU_COL.jenis] || '').toUpperCase() === wanted;
  });
}

test('rebuild menulis INBOUND saat PUTAWAY_COMPLETED dengan Qty_QC_Pass=0 dan Qty_RCV>0', function () {
  const ctx = setup({
    inboundRows: [inboundRow({
      id: 'IN-QC0', sku: 'SKU-A', status: 'PUTAWAY_COMPLETED',
      qtyRcv: 10, qtyQcPass: 0, qtyKarantina: 0
    })]
  });

  const summary = ctx.harness.run('rebuildInventoryForWarehouse_')('EPIC');

  const inbound = kartuRowsByType(ctx.spreadsheet, 'INBOUND');
  assert.equal(inbound.length, 1, 'harus ada tepat satu baris INBOUND');
  assert.equal(inbound[0][KARTU_COL.referensi], 'IN-QC0');
  assert.equal(Number(inbound[0][KARTU_COL.masuk]), 10, 'Qty masuk fallback ke Qty_RCV - Qty_Karantina');
  assert.equal(Number(inbound[0][KARTU_COL.saldoAkhir]), 10);
  assert.equal(summary.totalInbound, 1);
});

test('rebuild memakai Qty_QC_Pass bila > 0 (Qty_RCV tidak dipakai untuk masuk aktif)', function () {
  const ctx = setup({
    inboundRows: [inboundRow({
      id: 'IN-QC8', status: 'PUTAWAY_COMPLETED',
      qtyRcv: 10, qtyQcPass: 8, qtyKarantina: 2
    })]
  });

  ctx.harness.run('rebuildInventoryForWarehouse_')('EPIC');

  const inbound = kartuRowsByType(ctx.spreadsheet, 'INBOUND');
  assert.equal(inbound.length, 1);
  assert.equal(Number(inbound[0][KARTU_COL.masuk]), 8, 'memakai Qty_QC_Pass');

  const karantina = kartuRowsByType(ctx.spreadsheet, 'KARANTINA');
  assert.equal(karantina.length, 1);
  assert.equal(Number(karantina[0][KARTU_COL.masuk]), 2);
});

test('rebuild mengisi Tanggal dengan timestamp saat Inbound_Log.Tanggal kosong', function () {
  const ctx = setup({
    inboundRows: [inboundRow({
      id: 'IN-NODATE', tanggal: '', status: 'PUTAWAY_COMPLETED',
      qtyRcv: 5, qtyQcPass: 0, qtyKarantina: 0
    })]
  });

  ctx.harness.run('rebuildInventoryForWarehouse_')('EPIC');

  const inbound = kartuRowsByType(ctx.spreadsheet, 'INBOUND');
  assert.equal(inbound.length, 1, 'baris INBOUND tetap dibuat');
  assert.match(String(inbound[0][KARTU_COL.tanggal]), /^\d{4}-\d{2}-\d{2}/, 'Tanggal tidak boleh kosong');
});

test('rebuild tidak membuang partial receipt dengan ID_Inbound + SKU sama', function () {
  const ctx = setup({
    inboundRows: [
      inboundRow({
        id: 'IN-PART', po: 'PO-1', status: 'PUTAWAY_COMPLETED',
        qtyRcv: 4, qtyQcPass: 0, qtyKarantina: 0
      }),
      inboundRow({
        id: 'IN-PART', po: 'PO-2', status: 'PUTAWAY_COMPLETED',
        qtyRcv: 6, qtyQcPass: 0, qtyKarantina: 0
      })
    ]
  });

  const summary = ctx.harness.run('rebuildInventoryForWarehouse_')('EPIC');

  const inbound = kartuRowsByType(ctx.spreadsheet, 'INBOUND');
  assert.equal(inbound.length, 2, 'kedua baris partial receipt harus dipertahankan');
  const total = inbound.reduce(function (sum, row) {
    return sum + Number(row[KARTU_COL.masuk]);
  }, 0);
  assert.equal(total, 10, 'total qty kedua penerimaan tetap utuh');
  assert.equal(summary.totalInbound, 2);
});

test('reconcile memprioritaskan baris INBOUND Qty_Masuk > 0 di atas baris 0 untuk ID+SKU sama', function () {
  const ctx = setup({
    kartuRows: [
      kartuRow({ idMutasi: 'MUT-ZERO', referensi: 'IN-DUP', jenis: 'INBOUND', masuk: 0 }),
      kartuRow({ idMutasi: 'MUT-REAL', referensi: 'IN-DUP', jenis: 'INBOUND', masuk: 8, saldoAkhir: 8 })
    ]
  });

  ctx.harness.run('reconcileInventoryMaster_')('EPIC');

  const types = kartuDataRows(ctx.spreadsheet).map(function (row) {
    return String(row[KARTU_COL.jenis] || '').toUpperCase();
  });
  assert.deepEqual(types, ['DUPLICATE_INBOUND', 'INBOUND'], 'baris qty 0 harus kalah prioritas dari baris qty > 0');
});

test('reconcile menandai baris kedua sebagai DUPLICATE_INBOUND untuk pasangan ID+SKU yang sama', function () {
  const ctx = setup({
    kartuRows: [
      kartuRow({ idMutasi: 'MUT-A', referensi: 'IN-PART', jenis: 'INBOUND', masuk: 5, saldoAkhir: 5 }),
      kartuRow({ idMutasi: 'MUT-B', referensi: 'IN-PART', jenis: 'INBOUND', masuk: 3, saldoAkhir: 8 })
    ]
  });

  ctx.harness.run('reconcileInventoryMaster_')('EPIC');

  const inbound = kartuRowsByType(ctx.spreadsheet, 'INBOUND');
  const duplicate = kartuRowsByType(ctx.spreadsheet, 'DUPLICATE_INBOUND');
  assert.equal(inbound.length, 1, 'hanya satu baris INBOUND aktif untuk ID+SKU sama');
  assert.equal(duplicate.length, 1, 'baris kedua ditandai DUPLICATE_INBOUND');
  assert.equal(Number(inbound[0][KARTU_COL.masuk]), 5);
});

test('normalizeMonthYYYYMM_ mengenali nama bulan Indonesia lengkap dan singkatan', function () {
  const harness = buildHarness({ files: ['InventoryService.gs'] });
  const normalize = harness.run('normalizeMonthYYYYMM_');

  assert.equal(normalize('1 Des 2026'), '2026-12');
  assert.equal(normalize('8 Desember 2026'), '2026-12');
  assert.equal(normalize('1 Jan 2026'), '2026-01');
  assert.equal(normalize('15 Agustus 2026'), '2026-08');
  assert.equal(normalize('15 Agt 2026'), '2026-08');
  assert.equal(normalize('15 Agu 2026'), '2026-08');
  assert.equal(normalize('3 Okt 2026'), '2026-10');
  assert.equal(normalize('Desember 2026'), '2026-12');
  assert.equal(normalize('December 8, 2026'), '2026-12');
});

test('rebuild tetap menghasilkan INBOUND yang lolos filter bulan Desember', function () {
  const ctx = setup({
    inboundRows: [inboundRow({
      id: 'IN-DES', tanggal: '8 Desember 2026', status: 'PUTAWAY_COMPLETED',
      qtyRcv: 7, qtyQcPass: 0, qtyKarantina: 0
    })]
  });

  ctx.harness.run('rebuildInventoryForWarehouse_')('EPIC');

  const month = ctx.harness.run('normalizeMonthYYYYMM_')(
    kartuRowsByType(ctx.spreadsheet, 'INBOUND')[0][KARTU_COL.tanggal]
  );
  assert.equal(month, '2026-12', 'tanggal Indonesia harus lolos filter bulan');
});
