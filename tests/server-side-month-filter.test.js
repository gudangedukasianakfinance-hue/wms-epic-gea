'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildHarness, addSheet } = require('./gas-harness');

const INBOUND_HEADERS = [
  'ID_Inbound', 'Tanggal', 'No_PO_SJ', 'Supplier', 'Kode_SKU', 'Nama_Barang',
  'Qty_RCV', 'Qty_QC_Pass', 'Qty_Karantina', 'Status_Inbound', 'Link_PDF', 'Lokasi_Rak'
];

const OUTBOUND_HEADERS = [
  'ID_Outbound', 'No_DO', 'Tujuan_Customer', 'Kode_SKU', 'Qty',
  'Tanggal_Order', 'Tanggal_Pick', 'Tanggal_Dispatch', 'Status_Kirim',
  'Status_OTD', 'Tgl_Target_Kirim', 'Tgl_Aktual_Tiba'
];

const KARTU_HEADERS = [
  'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi',
  'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC'
];

const PROCUREMENT_HEADERS = [
  'ID_Pengajuan', 'No_Surat', 'Jenis_Pengajuan', 'Tanggal', 'Perihal',
  'Pihak_Pertama_Nama', 'Pihak_Pertama_Jabatan', 'Pihak_Kedua_Nama',
  'Pihak_Kedua_Jabatan', 'Kode_SKU', 'Nama_Barang', 'Qty', 'Harga_Satuan',
  'Subtotal', 'Persen_DP', 'Durasi_Hari', 'Status_Pengajuan',
  'Diajukan_Oleh', 'Approved_By'
];

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function procurementRow(values) {
  return PROCUREMENT_HEADERS.map(function (header) {
    return values[header] === undefined ? '' : values[header];
  });
}

test('getInboundList menyaring bulan dan tetap menampilkan antrean pending', function () {
  const harness = buildHarness({ files: ['InboundService.gs'] });
  addSheet(harness.spreadsheet('EPIC'), 'Inbound_Log', [
    INBOUND_HEADERS,
    ['IN-NOV-PENDING', '2026-11-05', 'PO-1', 'Supplier A', 'SKU-A', 'Barang A', 10, 8, 2, 'PENDING_PUTAWAY', '', 'RAK-A'],
    ['IN-NOV-DONE', '2026-11-06', 'PO-2', 'Supplier B', 'SKU-B', 'Barang B', 5, 5, 0, 'PUTAWAY_COMPLETED', '', 'RAK-B'],
    ['IN-DEC-DONE', '2026-12-02', 'PO-3', 'Supplier C', 'SKU-C', 'Barang C', 7, 7, 0, 'PUTAWAY_COMPLETED', '', 'RAK-C']
  ]);

  const list = harness.run('getInboundList');
  const december = list({ warehouse: 'EPIC', params: { bulan: '2026-12' } });

  assert.deepEqual(plain(december.items.map(function (item) { return item.ID_Inbound; })).sort(),
    ['IN-DEC-DONE', 'IN-NOV-PENDING']);
  assert.equal(december.meta.serverFiltered, true);
  assert.equal(december.meta.bulan, '2026-12');
  assert.equal(december.meta.totalRaw, 3);
  assert.equal(december.meta.totalReturned, 2);

  const all = list({ warehouse: 'EPIC', params: {} });
  assert.equal(all.total, 3);
  assert.equal(all.meta.serverFiltered, false);
  assert.equal(all.meta.bulan, '');

  const searched = list({ warehouse: 'EPIC', params: { search: 'Supplier A' } });
  assert.equal(searched.total, 1);
  assert.equal(searched.items[0].ID_Inbound, 'IN-NOV-PENDING');
});

test('getOutboundList menyaring per grup No_DO dan mempertahankan order terbuka', function () {
  const harness = buildHarness({ files: ['OutboundService.gs'] });
  addSheet(harness.spreadsheet('EPIC'), 'Outbound_Log', [
    OUTBOUND_HEADERS,
    ['OUT-1', 'DO-NOV-DONE', 'Outlet A', 'SKU-A', 1, '2026-11-10', '2026-11-11', '2026-11-12', 'DELIVERED', 'ON_TIME', '', ''],
    ['OUT-2', 'DO-NOV-OPEN', 'Outlet B', 'SKU-B', 1, '2026-11-15', '', '', 'PENDING_PICK', '', '', ''],
    ['OUT-3', 'DO-DEC-DONE', 'Outlet C', 'SKU-C', 1, '2026-12-05', '2026-12-06', '2026-12-07', 'DELIVERED', 'ON_TIME', '', ''],
    ['OUT-4', 'DO-DEC-PENDING', 'Outlet D', 'SKU-D', 1, '2026-12-06', '', '', 'DRAFT', '', '', '']
  ]);

  const list = harness.run('getOutboundList');
  const december = list({ warehouse: 'EPIC', params: { bulan: '2026-12' } });

  assert.deepEqual(plain(december.items.map(function (item) { return item.ID_Outbound; })).sort(),
    ['OUT-2', 'OUT-3', 'OUT-4']);
  assert.equal(december.summary.totalOrder, 3);
  assert.equal(december.meta.totalRaw, 4);
  assert.equal(december.meta.totalReturned, 3);

  const all = list({ warehouse: 'EPIC', params: { bulan: '' } });
  assert.equal(all.total, 4);
  assert.equal(all.summary.totalOrder, 4);
  assert.equal(all.meta.serverFiltered, false);
});

test('getStockCard menghitung saldo dari awal tetapi hanya mengirim mutasi bulan terpilih', function () {
  const harness = buildHarness({ files: ['InventoryService.gs', 'OutboundService.gs'] });
  addSheet(harness.spreadsheet('EPIC'), 'Kartu_Stok', [
    KARTU_HEADERS,
    ['MUT-1', '2026-11-01', 'SKU-A', 'IN-1', 'INBOUND', '', '10', '0', '', 'PIC'],
    ['MUT-2', '2026-11-20', 'SKU-A', 'OUT-1', 'OUTBOUND', '', '0', '3', '', 'PIC'],
    ['MUT-3', '2026-12-01', 'SKU-A', 'IN-2', 'INBOUND', '', '5', '0', '', 'PIC']
  ]);

  const card = harness.run('getStockCard');
  const november = card({ warehouse: 'EPIC', params: { bulan: '2026-11' } });

  assert.equal(november.total, 2);
  assert.equal(november.meta.totalRaw, 3);
  assert.equal(november.meta.totalReturned, 2);

  const byId = {};
  november.items.forEach(function (item) { byId[item.ID_Mutasi] = item; });
  assert.equal(byId['MUT-1'].Saldo_Awal, 0);
  assert.equal(byId['MUT-1'].Saldo_Akhir, 10);
  assert.equal(byId['MUT-2'].Saldo_Awal, 10);
  assert.equal(byId['MUT-2'].Saldo_Akhir, 7);

  const decemberOnly = card({ warehouse: 'EPIC', params: { bulan: '2026-12' } });
  assert.equal(decemberOnly.total, 1);
  assert.equal(decemberOnly.items[0].ID_Mutasi, 'MUT-3');
  assert.equal(decemberOnly.items[0].Saldo_Awal, 7);
  assert.equal(decemberOnly.items[0].Saldo_Akhir, 12);

  const all = card({ warehouse: 'EPIC', params: { bulan: '' } });
  assert.equal(all.total, 3);
  const december = all.items.find(function (item) { return item.ID_Mutasi === 'MUT-3'; });
  assert.equal(december.Saldo_Awal, 7);
  assert.equal(december.Saldo_Akhir, 12);
  assert.equal(all.meta.serverFiltered, false);
});

test('getProcurementList menyaring bulan dan mempertahankan PENDING_APPROVAL', function () {
  const harness = buildHarness({ files: ['ProcurementService.gs'] });
  addSheet(harness.spreadsheet('EPIC'), 'Pengajuan_Order', [
    PROCUREMENT_HEADERS,
    procurementRow({
      ID_Pengajuan: 'P-1', No_Surat: 'PR-NOV-PENDING', Jenis_Pengajuan: 'TANPA_KESEPAKATAN',
      Tanggal: '2026-11-10', Perihal: 'Pengajuan A', Status_Pengajuan: 'PENDING_APPROVAL',
      Kode_SKU: 'SKU-A', Nama_Barang: 'Barang A', Qty: '1', Harga_Satuan: '1000'
    }),
    procurementRow({
      ID_Pengajuan: 'P-2', No_Surat: 'PR-NOV-APPROVED', Jenis_Pengajuan: 'TANPA_KESEPAKATAN',
      Tanggal: '2026-11-15', Perihal: 'Pengajuan B', Status_Pengajuan: 'APPROVED',
      Kode_SKU: 'SKU-B', Nama_Barang: 'Barang B', Qty: '1', Harga_Satuan: '2000'
    }),
    procurementRow({
      ID_Pengajuan: 'P-3', No_Surat: 'PR-DEC-APPROVED', Jenis_Pengajuan: 'TANPA_KESEPAKATAN',
      Tanggal: '2026-12-02', Perihal: 'Pengajuan C', Status_Pengajuan: 'APPROVED',
      Kode_SKU: 'SKU-C', Nama_Barang: 'Barang C', Qty: '1', Harga_Satuan: '3000'
    })
  ]);

  const list = harness.run('getProcurementList');
  const december = list({ warehouse: 'EPIC', params: { bulan: '2026-12' } });

  assert.deepEqual(plain(december.items.map(function (item) { return item.noSurat; })).sort(),
    ['PR-DEC-APPROVED', 'PR-NOV-PENDING']);
  assert.equal(december.meta.totalRaw, 3);
  assert.equal(december.meta.totalReturned, 2);

  const all = list({ warehouse: 'EPIC', params: { bulan: undefined } });
  assert.equal(all.total, 3);
  assert.equal(all.meta.serverFiltered, false);
});
