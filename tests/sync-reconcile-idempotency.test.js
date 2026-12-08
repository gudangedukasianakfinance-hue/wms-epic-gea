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

function setup(options) {
  const opts = options || {};
  const harness = buildHarness({ files: ['InboundService.gs', 'InventoryService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');
  addSheet(spreadsheet, 'Stok_Gudang', [STOCK_HEADERS].concat(opts.stockRows || []));
  addSheet(spreadsheet, 'Inbound_Log', [INBOUND_HEADERS].concat(opts.inboundRows || []));
  addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS].concat(opts.kartuRows || []));
  return { harness: harness, spreadsheet: spreadsheet };
}

function kartuDataRows(spreadsheet) {
  return spreadsheet.getSheetByName('Kartu_Stok').rows.slice(1);
}

function activeInboundRows(spreadsheet, ref, sku) {
  return kartuDataRows(spreadsheet).filter(function (row) {
    return String(row[4] || '').toUpperCase() === 'INBOUND'
      && String(row[3] || '').toUpperCase() === String(ref).toUpperCase()
      && String(row[2] || '').toUpperCase() === String(sku).toUpperCase();
  });
}

function stockRow(spreadsheet, sku) {
  const rows = spreadsheet.getSheetByName('Stok_Gudang').rows.slice(1);
  return rows.find(function (row) {
    return String(row[1] || '').toUpperCase() === String(sku).toUpperCase();
  });
}

test('executePutaway -> sync 2x -> reconcile: tetap 1 INBOUND (ID+SKU) dan stok tidak double', function () {
  const ctx = setup({
    stockRows: [['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '0', '0', '2026-12-01 08:00:00']],
    inboundRows: [inboundRow({
      id: 'IN-1', sku: 'SKU-A', status: 'RECEIVED',
      qtyRcv: 10, qtyQcPass: 0, qtyKarantina: 0, keterangan: ''
    })]
  });

  // Putaway dengan keputusan QC: 8 lulus, 2 rijek (kurang supplier).
  ctx.harness.run('executePutaway')({
    warehouse: 'EPIC',
    params: { idInbound: 'IN-1', qtyQcPass: 8, qtyRijek: 2, qtyKarantina: 2 },
    session: { namaLengkap: 'Tester QC' }
  });

  // Simulasikan sync AppSheet berulang (webhook) setelah putaway.
  ctx.harness.run('syncCompletedPutawayFromSheet')('EPIC', 'AppSheet');
  ctx.harness.run('syncCompletedPutawayFromSheet')('EPIC', 'AppSheet');
  ctx.harness.run('reconcileInventoryMaster_')('EPIC');

  const inbound = activeInboundRows(ctx.spreadsheet, 'IN-1', 'SKU-A');
  assert.equal(inbound.length, 1, 'harus tepat 1 baris INBOUND aktif untuk ID+SKU');
  assert.equal(Number(inbound[0][6]), 8, 'Qty_Masuk tetap keputusan QC (8)');

  const stock = stockRow(ctx.spreadsheet, 'SKU-A');
  assert.equal(Number(stock[4]), 8, 'Stok_Aktif tidak double');
  assert.equal(Number(stock[5]), 2, 'Stok_Karantina tetap 2');
});

test('rebuild -> sync -> reconcile: delta 0, tidak ada duplikat, saldo identik', function () {
  const ctx = setup({
    stockRows: [['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '0', '0', '2026-12-01 08:00:00']],
    inboundRows: [inboundRow({
      id: 'IN-RB', sku: 'SKU-A', status: 'PUTAWAY_COMPLETED',
      qtyRcv: 10, qtyQcPass: 0, qtyKarantina: 0
    })]
  });

  ctx.harness.run('rebuildInventoryForWarehouse_')('EPIC');
  const before = {
    kartu: JSON.stringify(kartuDataRows(ctx.spreadsheet)),
    stock: JSON.stringify(stockRow(ctx.spreadsheet, 'SKU-A'))
  };

  ctx.harness.run('syncCompletedPutawayFromSheet')('EPIC', 'AppSheet');
  ctx.harness.run('reconcileInventoryMaster_')('EPIC');

  const after = {
    kartu: JSON.stringify(kartuDataRows(ctx.spreadsheet)),
    stock: JSON.stringify(stockRow(ctx.spreadsheet, 'SKU-A'))
  };

  assert.equal(after.kartu, before.kartu, 'Kartu_Stok tidak berubah (delta 0)');
  assert.equal(after.stock, before.stock, 'Stok_Gudang tidak berubah (delta 0)');
  assert.equal(activeInboundRows(ctx.spreadsheet, 'IN-RB', 'SKU-A').length, 1);
});

test('multi-SKU dalam 1 ID_Inbound: tiap ID+SKU tercatat tepat 1 kali dan tidak saling menimpa', function () {
  const ctx = setup({
    stockRows: [
      ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '0', '0', '2026-12-01 08:00:00'],
      ['EPIC', 'SKU-B', 'Barang B', 'RAK-B', '0', '0', '2026-12-01 08:00:00']
    ],
    inboundRows: [
      inboundRow({ id: 'IN-MULTI', sku: 'SKU-A', nama: 'Barang A', qtyRcv: 5, qtyQcPass: 0, qtyKarantina: 0, status: 'PUTAWAY_COMPLETED', lokasi: 'RAK-A' }),
      inboundRow({ id: 'IN-MULTI', sku: 'SKU-B', nama: 'Barang B', qtyRcv: 3, qtyQcPass: 0, qtyKarantina: 0, status: 'PUTAWAY_COMPLETED', lokasi: 'RAK-B' })
    ]
  });

  ctx.harness.run('syncCompletedPutawayFromSheet')('EPIC', 'AppSheet');
  ctx.harness.run('syncCompletedPutawayFromSheet')('EPIC', 'AppSheet');
  ctx.harness.run('reconcileInventoryMaster_')('EPIC');

  assert.equal(activeInboundRows(ctx.spreadsheet, 'IN-MULTI', 'SKU-A').length, 1, 'SKU-A tepat 1');
  assert.equal(activeInboundRows(ctx.spreadsheet, 'IN-MULTI', 'SKU-B').length, 1, 'SKU-B tepat 1');
  assert.equal(Number(stockRow(ctx.spreadsheet, 'SKU-A')[4]), 5, 'Stok_Aktif SKU-A benar');
  assert.equal(Number(stockRow(ctx.spreadsheet, 'SKU-B')[4]), 3, 'Stok_Aktif SKU-B benar');
});
