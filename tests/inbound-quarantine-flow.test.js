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

const COL = {
  id: 0,
  tanggal: 1,
  po: 2,
  supplier: 3,
  sku: 4,
  nama: 5,
  qtyRcv: 6,
  qtyQcPass: 7,
  qtyKarantina: 8,
  status: 9,
  linkPdf: 10,
  lokasi: 11,
  keterangan: 12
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
    status: 'PENDING',
    linkPdf: '',
    lokasi: 'RAK-A',
    keterangan: ''
  }, overrides || {});

  const row = [];
  row[COL.id] = data.id;
  row[COL.tanggal] = data.tanggal;
  row[COL.po] = data.po;
  row[COL.supplier] = data.supplier;
  row[COL.sku] = data.sku;
  row[COL.nama] = data.nama;
  row[COL.qtyRcv] = data.qtyRcv;
  row[COL.qtyQcPass] = data.qtyQcPass;
  row[COL.qtyKarantina] = data.qtyKarantina;
  row[COL.status] = data.status;
  row[COL.linkPdf] = data.linkPdf;
  row[COL.lokasi] = data.lokasi;
  row[COL.keterangan] = data.keterangan;
  return row;
}

function stockRow(aktif, karantina, sku) {
  return ['EPIC', sku || 'SKU-A', 'Barang A', 'RAK-A', String(aktif), String(karantina), '2026-12-01 08:00:00'];
}

function setup(options) {
  const opts = options || {};
  const harness = buildHarness({ files: ['InboundService.gs', 'InventoryService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');
  addSheet(spreadsheet, 'Stok_Gudang', [STOCK_HEADERS].concat(opts.stockRows || [stockRow(0, 0)]));
  addSheet(spreadsheet, 'Inbound_Log', [INBOUND_HEADERS].concat(opts.inboundRows || []));
  addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS].concat(opts.kartuRows || []));
  return { harness: harness, spreadsheet: spreadsheet };
}

function stockSheet(spreadsheet) {
  return spreadsheet.getSheetByName('Stok_Gudang');
}

function inboundSheet(spreadsheet) {
  return spreadsheet.getSheetByName('Inbound_Log');
}

function putawayCtx(params) {
  return {
    warehouse: 'EPIC',
    params: Object.assign({ idInbound: 'IN-1' }, params || {}),
    session: { namaLengkap: 'Tester QC' }
  };
}

function inventoryItems(harness) {
  const result = harness.run('getInventoryStock')({ warehouse: 'EPIC', params: {} });
  return result.items;
}

test('PENDING (rencana PO) tidak menambah Stok_Aktif maupun Stok_Karantina', function () {
  const ctx = setup({
    stockRows: [stockRow(0, 0, 'SKU-P')],
    inboundRows: [inboundRow({ id: 'IN-P', sku: 'SKU-P', status: 'PENDING', qtyRcv: 10 })]
  });

  ctx.harness.run('reconcileInventoryMaster_')('EPIC');

  assert.equal(Number(stockSheet(ctx.spreadsheet).rows[1][4]), 0, 'Stok_Aktif tetap 0');
  assert.equal(Number(stockSheet(ctx.spreadsheet).rows[1][5]), 0, 'Stok_Karantina tetap 0');

  const item = inventoryItems(ctx.harness)[0];
  assert.deepEqual(JSON.parse(JSON.stringify(item.karantinaDetail)), { qcPending: 0, rijek: 0, overSupplier: 0 });
});

test('RECEIVED menempatkan seluruh Qty_RCV pada qcPending/Belum Putaway', function () {
  const ctx = setup({
    stockRows: [stockRow(0, 0, 'SKU-R')],
    inboundRows: [inboundRow({ id: 'IN-R', sku: 'SKU-R', status: 'RECEIVED', qtyRcv: 10, qtyQcPass: 10 })]
  });

  ctx.harness.run('reconcileInventoryMaster_')('EPIC');

  assert.equal(Number(stockSheet(ctx.spreadsheet).rows[1][4]), 0, 'Stok_Aktif belum bertambah');
  assert.equal(Number(stockSheet(ctx.spreadsheet).rows[1][5]), 10, 'Qty_RCV menjadi Stok_Karantina');

  const item = inventoryItems(ctx.harness)[0];
  assert.deepEqual(JSON.parse(JSON.stringify(item.karantinaDetail)), { qcPending: 10, rijek: 0, overSupplier: 0 });
});

test('PUTAWAY_COMPLETED sesuai PO: QC pass masuk aktif, rijek tetap karantina', function () {
  const ctx = setup({
    stockRows: [stockRow(0, 10)],
    inboundRows: [inboundRow({
      id: 'IN-1', status: 'RECEIVED', qtyRcv: 10, qtyQcPass: 10, qtyKarantina: 0
    })]
  });

  const result = ctx.harness.run('executePutaway')(putawayCtx({
    qtyQcPass: 8,
    qtyRijek: 2,
    qtyLebihSupplier: 0,
    keterangan: 'QC selesai'
  }));

  const stock = stockSheet(ctx.spreadsheet).rows[1];
  const inbound = inboundSheet(ctx.spreadsheet).rows[1];

  assert.equal(result.qtyQcPass, 8);
  assert.equal(result.qtyRijek, 2);
  assert.equal(result.lebihQty, 0);
  assert.equal(result.kurangQty, 0);
  assert.equal(Number(stock[4]), 8, 'Stok_Aktif bertambah sebesar Qty_QC_Pass');
  assert.equal(Number(stock[5]), 2, 'Stok_Karantina berisi rijek');
  assert.equal(Number(inbound[COL.qtyQcPass]), 8, 'Kolom H diperbarui');
  assert.equal(Number(inbound[COL.qtyKarantina]), 2, 'Kolom I diperbarui');
  assert.equal(inbound[COL.status], 'PUTAWAY_COMPLETED');
  assert.match(String(inbound[COL.keterangan]), /QC selesai/);
  assert.doesNotMatch(String(inbound[COL.keterangan]), /LEBIH_SUPPLIER|KURANG_SUPPLIER/);

  const kartu = ctx.spreadsheet.getSheetByName('Kartu_Stok').rows;
  const inboundKartu = kartu.filter(function (row) { return row[4] === 'INBOUND'; })[0];
  const karantinaKartu = kartu.filter(function (row) { return row[4] === 'KARANTINA'; })[0];
  assert.ok(inboundKartu, 'baris INBOUND tercatat');
  assert.ok(karantinaKartu, 'baris KARANTINA tercatat');
  assert.equal(Number(inboundKartu[6]), 8);
  assert.equal(Number(karantinaKartu[6]), 2);
  assert.equal(Number(karantinaKartu[8]), Number(karantinaKartu[5]), 'KARANTINA tidak menambah Saldo_Akhir');

  const item = inventoryItems(ctx.harness)[0];
  assert.deepEqual(JSON.parse(JSON.stringify(item.karantinaDetail)), { qcPending: 0, rijek: 2, overSupplier: 0 });
});

test('PUTAWAY_COMPLETED lebih dari supplier: kelebihan hanya masuk Karantina Lebih Supplier', function () {
  const ctx = setup({
    stockRows: [stockRow(0, 10)],
    inboundRows: [inboundRow({
      id: 'IN-1', status: 'RECEIVED', qtyRcv: 10, qtyQcPass: 10, qtyKarantina: 0
    })]
  });

  const result = ctx.harness.run('executePutaway')(putawayCtx({
    qtyQcPass: 10,
    qtyRijek: 0,
    qtyLebihSupplier: 2
  }));

  const stock = stockSheet(ctx.spreadsheet).rows[1];
  const inbound = inboundSheet(ctx.spreadsheet).rows[1];

  assert.equal(result.lebihQty, 2);
  assert.equal(Number(stock[4]), 10, 'Kelebihan tidak menambah Stok_Aktif');
  assert.equal(Number(stock[5]), 2, 'Kelebihan ditahan di Stok_Karantina');
  assert.equal(Number(inbound[COL.qtyKarantina]), 2);
  assert.match(String(inbound[COL.keterangan]), /\[LEBIH_SUPPLIER:2\]/);

  const item = inventoryItems(ctx.harness)[0];
  assert.deepEqual(JSON.parse(JSON.stringify(item.karantinaDetail)), { qcPending: 0, rijek: 0, overSupplier: 2 });
});

test('PUTAWAY_COMPLETED kurang dari supplier: kekurangan tidak masuk stok mana pun', function () {
  const ctx = setup({
    stockRows: [stockRow(0, 10)],
    inboundRows: [inboundRow({
      id: 'IN-1', status: 'RECEIVED', qtyRcv: 10, qtyQcPass: 10, qtyKarantina: 0
    })]
  });

  const result = ctx.harness.run('executePutaway')(putawayCtx({
    qtyQcPass: 7,
    qtyRijek: 0,
    qtyLebihSupplier: 0
  }));

  const stock = stockSheet(ctx.spreadsheet).rows[1];
  const inbound = inboundSheet(ctx.spreadsheet).rows[1];

  assert.equal(result.kurangQty, 3);
  assert.equal(Number(stock[4]), 7, 'Hanya Qty_QC_Pass yang masuk Stok_Aktif');
  assert.equal(Number(stock[5]), 0, 'Kekurangan tidak masuk karantina');
  assert.equal(Number(inbound[COL.qtyQcPass]), 7);
  assert.equal(Number(inbound[COL.qtyKarantina]), 0);
  assert.match(String(inbound[COL.keterangan]), /\[KURANG_SUPPLIER:3\]/);

  const item = inventoryItems(ctx.harness)[0];
  assert.deepEqual(JSON.parse(JSON.stringify(item.karantinaDetail)), { qcPending: 0, rijek: 0, overSupplier: 0 });
});

test('rincian karantina diskalakan proporsional terhadap Stok_Karantina aktual', function () {
  const ctx = setup({
    stockRows: [stockRow(0, 7)],
    inboundRows: [
      inboundRow({ id: 'IN-R', sku: 'SKU-A', status: 'RECEIVED', qtyRcv: 10, qtyQcPass: 10 }),
      inboundRow({
        id: 'IN-D', sku: 'SKU-A', status: 'PUTAWAY_COMPLETED',
        qtyRcv: 10, qtyQcPass: 6, qtyKarantina: 4
      })
    ]
  });

  const item = inventoryItems(ctx.harness)[0];
  const detail = item.karantinaDetail;

  // Mentah: qcPending 10 + rijek 4 = 14, aktual 7 -> 5 + 2.
  assert.equal(detail.qcPending + detail.rijek + detail.overSupplier, 7);
  assert.equal(detail.qcPending, 5);
  assert.equal(detail.rijek, 2);
  assert.equal(detail.overSupplier, 0);
});

test('recomputeKartuStokBalances_ tidak menambah Saldo_Akhir pada baris KARANTINA', function () {
  const ctx = setup();
  const balances = ctx.harness.run('recomputeKartuStokBalances_')([
    {
      rowNumber: 2,
      record: {
        ID_Mutasi: 'M1', Tanggal: '2026-12-01', Kode_SKU: 'SKU-X',
        Jenis_Transaksi: 'INBOUND', Saldo_Awal: '', Qty_Masuk: 8, Qty_Keluar: 0, Saldo_Akhir: ''
      }
    },
    {
      rowNumber: 3,
      record: {
        ID_Mutasi: 'M2', Tanggal: '2026-12-01 01:00', Kode_SKU: 'SKU-X',
        Jenis_Transaksi: 'KARANTINA', Saldo_Awal: '', Qty_Masuk: 2, Qty_Keluar: 0, Saldo_Akhir: ''
      }
    },
    {
      rowNumber: 4,
      record: {
        ID_Mutasi: 'M3', Tanggal: '2026-12-02', Kode_SKU: 'SKU-X',
        Jenis_Transaksi: 'INBOUND', Saldo_Awal: '', Qty_Masuk: 5, Qty_Keluar: 0, Saldo_Akhir: ''
      }
    }
  ]);

  assert.deepEqual(JSON.parse(JSON.stringify(balances['R|2'])), { awal: 0, akhir: 8 });
  assert.deepEqual(JSON.parse(JSON.stringify(balances['R|3'])), { awal: 8, akhir: 8 }, 'KARANTINA bukan mutasi saldo aktif');
  assert.deepEqual(JSON.parse(JSON.stringify(balances['R|4'])), { awal: 8, akhir: 13 });
});

test('syncCompletedPutawayFromSheet mendukung opsi qty terstruktur dan tag supplier', function () {
  const ctx = setup({
    stockRows: [stockRow(0, 0)],
    inboundRows: [inboundRow({
      id: 'IN-SYNC', status: 'PUTAWAY_COMPLETED',
      qtyRcv: 10, qtyQcPass: 10, qtyKarantina: 2
    })]
  });

  const result = ctx.harness.run('syncCompletedPutawayFromSheet')('EPIC', 'Tester Sync', {
    qtyQcPass: 10,
    qtyRijek: 0,
    qtyLebihSupplier: 2
  });

  assert.ok(result.syncedCount >= 1);
  assert.equal(Number(stockSheet(ctx.spreadsheet).rows[1][4]), 10, 'Stok_Aktif = Qty_QC_Pass');
  assert.equal(Number(stockSheet(ctx.spreadsheet).rows[1][5]), 2, 'Stok_Karantina = lebih supplier');

  const inbound = inboundSheet(ctx.spreadsheet).rows[1];
  assert.equal(Number(inbound[COL.qtyQcPass]), 10);
  assert.equal(Number(inbound[COL.qtyKarantina]), 2);
  assert.match(String(inbound[COL.keterangan]), /\[LEBIH_SUPPLIER:2\]/);

  const kartu = ctx.spreadsheet.getSheetByName('Kartu_Stok').rows;
  const karantinaKartu = kartu.filter(function (row) { return row[4] === 'KARANTINA'; })[0];
  assert.ok(karantinaKartu, 'baris KARANTINA tercatat');
  assert.equal(Number(karantinaKartu[8]), Number(karantinaKartu[5]), 'KARANTINA menjaga Saldo_Akhir');
});
