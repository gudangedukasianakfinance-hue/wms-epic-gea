'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildHarness, addSheet } = require('./gas-harness');

const MASTER_HPP_HEADERS = [
  'Entitas', 'Kode_SKU', 'Nama_Barang', 'Kategori', 'Satuan',
  'Harga_HPP_FIFO', 'Harga_HPP_Rata2', 'Harga_HPP_Override',
  'Pakai_Override', 'Harga_HPP_Aktif', 'Qty_Layer_Aktif',
  'Qty_Layer_Karantina', 'Nilai_Persediaan', 'Metode', 'Sumber',
  'Status', 'Berlaku_Mulai', 'Updated_At', 'Updated_By', 'Catatan'
];

const HPP_LAYER_HEADERS = [
  'ID_Layer', 'Layer_Key', 'Entitas', 'Kode_SKU', 'Tanggal_Masuk',
  'Referensi_ID', 'Jenis_Sumber', 'Status_Stok', 'Qty_Masuk', 'Qty_Sisa',
  'Harga_HPP', 'Nilai_Sisa', 'Updated_At'
];

const HPP_MUTASI_HEADERS = [
  'ID_HPP_Mutasi', 'Tanggal', 'Entitas', 'Kode_SKU', 'Jenis_Transaksi',
  'Referensi_ID', 'Qty', 'Total_Nilai', 'Detail_Layer_JSON', 'PIC'
];

const STOCK_HEADERS = [
  'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak',
  'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
];

function plain(value) {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function createHarness() {
  return buildHarness({
    files: ['UserService.gs', 'AuthService.gs', 'HppService.gs', 'Code.gs']
  });
}

function seedSession(harness, token, role, access) {
  harness.setProperty('WMS_SESSION_' + token, JSON.stringify({
    idUser: 'USR-' + role,
    username: role.toLowerCase(),
    namaLengkap: 'Tester ' + role,
    role: role,
    aksesGudang: access || 'ALL',
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    expiresAtMs: Date.now() + 3600000
  }));
}

function dispatch(harness, action, method, token, warehouse, params) {
  return harness.run('dispatchRequest_')({
    action: action,
    token: token || '',
    warehouse: warehouse || '',
    params: Object.assign({ warehouse: warehouse || '' }, params || {})
  }, method || 'GET');
}

function sheetRecords(harness, warehouse, tab) {
  const sheet = harness.spreadsheet(warehouse).getSheetByName(tab);
  if (!sheet || !sheet.rows.length) return [];
  const headers = sheet.rows[0];
  return sheet.rows.slice(1).filter(function (row) {
    return row.some(function (value) {
      return String(value == null ? '' : value).trim() !== '';
    });
  }).map(function (row) {
    const record = {};
    headers.forEach(function (header, index) { record[header] = row[index]; });
    return record;
  });
}

function masterRecords(harness) {
  const sheet = harness.spreadsheet('MASTER').getSheetByName('Master_HPP');
  if (!sheet || !sheet.rows.length) return [];
  const headers = sheet.rows[0];
  return sheet.rows.slice(1).filter(function (row) {
    return row.some(function (value) {
      return String(value == null ? '' : value).trim() !== '';
    });
  }).map(function (row) {
    const record = {};
    headers.forEach(function (header, index) { record[header] = row[index]; });
    return record;
  });
}

function seedStock(harness, warehouse, rows) {
  addSheet(harness.spreadsheet(warehouse), 'Stok_Gudang', [STOCK_HEADERS].concat(rows || []));
}

test('HPP endpoints membuat Master_HPP serta HPP_Layer/HPP_Mutasi dengan header exact', function () {
  const harness = createHarness();
  seedSession(harness, 'finance-token', 'FINANCE', 'ALL');

  const epic = dispatch(harness, 'HPP_LIST', 'GET', 'finance-token', 'EPIC', {});
  const gea = dispatch(harness, 'HPP_LIST', 'GET', 'finance-token', 'GEA', {});

  assert.equal(epic.status, 'success');
  assert.equal(gea.status, 'success');

  const masterSheet = harness.spreadsheet('MASTER').getSheetByName('Master_HPP');
  assert.ok(masterSheet, 'Master_HPP harus dibuat otomatis');
  assert.deepEqual(masterSheet.rows[0], MASTER_HPP_HEADERS);

  ['EPIC', 'GEA'].forEach(function (warehouse) {
    const layerSheet = harness.spreadsheet(warehouse).getSheetByName('HPP_Layer');
    const mutasiSheet = harness.spreadsheet(warehouse).getSheetByName('HPP_Mutasi');
    assert.ok(layerSheet, 'HPP_Layer harus dibuat di ' + warehouse);
    assert.ok(mutasiSheet, 'HPP_Mutasi harus dibuat di ' + warehouse);
    assert.deepEqual(layerSheet.rows[0], HPP_LAYER_HEADERS);
    assert.deepEqual(mutasiSheet.rows[0], HPP_MUTASI_HEADERS);
  });
});

test('layer, FIFO, refresh Master_HPP, dan rollback terisolasi per entitas', function () {
  const harness = createHarness();
  const create = harness.run('createInboundLayer_');
  const consume = harness.run('consumeFifoLayers_');
  const restore = harness.run('restoreFifoLayers_');
  const refresh = harness.run('refreshMasterHpp_');

  create({
    entitas: 'EPIC', kodeSku: 'SKU-1', referensiId: 'IN-1',
    tanggalMasuk: '2026-12-01', jenisSumber: 'INBOUND', statusStok: 'AKTIF',
    qtyMasuk: 100, hargaHpp: 10000
  });
  create({
    entitas: 'EPIC', kodeSku: 'SKU-1', referensiId: 'IN-2',
    tanggalMasuk: '2026-12-02', jenisSumber: 'INBOUND', statusStok: 'AKTIF',
    qtyMasuk: 50, hargaHpp: 12000
  });
  create({
    entitas: 'GEA', kodeSku: 'SKU-1', referensiId: 'IN-GEA-1',
    tanggalMasuk: '2026-12-01', jenisSumber: 'INBOUND', statusStok: 'AKTIF',
    qtyMasuk: 25, hargaHpp: 9000
  });

  const result = plain(consume({
    entitas: 'EPIC', kodeSku: 'SKU-1', jenisTransaksi: 'OUTBOUND',
    referensiId: 'OUT-1', qtyKeluar: 120, tanggal: '2026-12-03', pic: 'Tester'
  }));

  assert.equal(result.qtyConsumed, 120);
  assert.equal(result.totalNilai, 1240000);
  assert.equal(result.qtyShortfall, 0);

  const epicLayers = sheetRecords(harness, 'EPIC', 'HPP_Layer');
  const batch1 = epicLayers.find(function (row) { return row.Referensi_ID === 'IN-1'; });
  const batch2 = epicLayers.find(function (row) { return row.Referensi_ID === 'IN-2'; });
  assert.equal(Number(batch1.Qty_Sisa), 0);
  assert.equal(Number(batch2.Qty_Sisa), 30);
  assert.equal(Number(batch2.Nilai_Sisa), 360000);

  const geaLayers = sheetRecords(harness, 'GEA', 'HPP_Layer');
  assert.equal(geaLayers.length, 1);
  assert.equal(Number(geaLayers[0].Qty_Sisa), 25, 'layer GEA tidak boleh terkena konsumsi EPIC');

  // Refresh bersifat per entitas: GEA harus dihitung terpisah dan tidak
  // mewarisi qty/harga hasil konsumsi EPIC.
  refresh('EPIC', null, 'Tester HPP');
  refresh('GEA', null, 'Tester HPP');

  const master = masterRecords(harness);
  const epicMaster = master.filter(function (row) { return row.Entitas === 'EPIC'; });
  const geaMaster = master.filter(function (row) { return row.Entitas === 'GEA'; });
  assert.equal(epicMaster.length, 1);
  assert.equal(geaMaster.length, 1);
  assert.equal(Number(epicMaster[0].Qty_Layer_Aktif), 30);
  assert.equal(Number(epicMaster[0].Harga_HPP_FIFO), 12000);
  assert.equal(Number(epicMaster[0].Nilai_Persediaan), 360000);
  assert.equal(Number(geaMaster[0].Qty_Layer_Aktif), 25);
  assert.equal(Number(geaMaster[0].Harga_HPP_FIFO), 9000);
  assert.equal(Number(geaMaster[0].Nilai_Persediaan), 225000);

  const restored = plain(restore({
    entitas: 'EPIC', kodeSku: 'SKU-1', referensiId: 'OUT-1',
    jenisTransaksiAsal: 'OUTBOUND', pic: 'Tester'
  }));
  assert.equal(restored.qtyRestored, 120);

  const afterRestore = sheetRecords(harness, 'EPIC', 'HPP_Layer');
  assert.equal(Number(afterRestore.find(function (row) { return row.Referensi_ID === 'IN-1'; }).Qty_Sisa), 100);
  assert.equal(Number(afterRestore.find(function (row) { return row.Referensi_ID === 'IN-2'; }).Qty_Sisa), 50);

  // Restore kedua harus idempoten.
  const restoredAgain = plain(restore({
    entitas: 'EPIC', kodeSku: 'SKU-1', referensiId: 'OUT-1',
    jenisTransaksiAsal: 'OUTBOUND', pic: 'Tester'
  }));
  assert.equal(restoredAgain.idempotent, true);
});

test('HPP_INIT_OPENING menarik Stok_Gudang secara idempoten dan mengisi Master_HPP', function () {
  const harness = createHarness();
  seedSession(harness, 'finance-token', 'FINANCE', 'EPIC');
  seedStock(harness, 'EPIC', [
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', 5, 2, '2026-12-01 08:00:00'],
    ['EPIC', 'SKU-B', 'Barang B', 'RAK-B', 0, 0, '2026-12-01 08:00:00']
  ]);

  const first = dispatch(harness, 'HPP_INIT_OPENING', 'POST', 'finance-token', 'EPIC', {
    tanggal: '2026-12-01',
    items: [{ kodeSku: 'SKU-A', hargaHpp: 10000 }]
  });

  assert.equal(first.status, 'success');
  assert.equal(first.data.created, 2);

  const layers = sheetRecords(harness, 'EPIC', 'HPP_Layer');
  assert.equal(layers.length, 2);
  const aktif = layers.find(function (row) { return row.Status_Stok === 'AKTIF'; });
  const karantina = layers.find(function (row) { return row.Status_Stok === 'KARANTINA'; });
  assert.equal(Number(aktif.Qty_Sisa), 5);
  assert.equal(Number(karantina.Qty_Sisa), 2);
  assert.equal(Number(aktif.Harga_HPP), 10000);
  assert.equal(Number(karantina.Harga_HPP), 10000);

  const second = dispatch(harness, 'HPP_INIT_OPENING', 'POST', 'finance-token', 'EPIC', {
    tanggal: '2026-12-01',
    items: [{ kodeSku: 'SKU-A', hargaHpp: 10000 }]
  });

  assert.equal(second.status, 'success');
  assert.equal(second.data.created, 0);
  assert.equal(second.data.skipped, 2);
  assert.equal(sheetRecords(harness, 'EPIC', 'HPP_Layer').length, 2);

  const master = masterRecords(harness).filter(function (row) { return row.Entitas === 'EPIC'; });
  assert.equal(master.length, 1);
  assert.equal(Number(master[0].Qty_Layer_Aktif), 5);
  assert.equal(Number(master[0].Qty_Layer_Karantina), 2);
  assert.equal(Number(master[0].Nilai_Persediaan), 70000);
});

test('FINANCE dapat mengakses HPP tetapi ditolak 403 pada seluruh route mutasi gudang', function () {
  const harness = createHarness();
  seedSession(harness, 'finance-token', 'FINANCE', 'ALL');
  seedSession(harness, 'staff-token', 'STAFF', 'ALL');
  seedStock(harness, 'EPIC', [
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', 5, 0, '2026-12-01 08:00:00']
  ]);

  assert.equal(dispatch(harness, 'HPP_LIST', 'GET', 'finance-token', 'EPIC', {}).status, 'success');
  assert.equal(dispatch(harness, 'HPP_UPSERT', 'POST', 'finance-token', 'EPIC', {
    kodeSku: 'SKU-A', hargaHpp: 11000, catatan: 'Harga finance'
  }).status, 'success');
  assert.equal(dispatch(harness, 'HPP_RECONCILE', 'GET', 'finance-token', 'EPIC', {}).status, 'success');
  assert.equal(dispatch(harness, 'HPP_INIT_OPENING', 'POST', 'finance-token', 'EPIC', {
    tanggal: '2026-12-01'
  }).status, 'success');

  assert.throws(function () {
    dispatch(harness, 'HPP_LIST', 'GET', 'staff-token', 'EPIC', {});
  }, function (error) {
    assert.equal(error.code, 403);
    return true;
  });

  ['INBOUND_PUTAWAY', 'OUTBOUND_DISPATCH', 'TRANSFER_GUDANG', 'PROCUREMENT_APPROVE', 'SO_DASHBOARD_DECISION', 'USERS_CREATE'].forEach(function (action) {
    assert.throws(function () {
      dispatch(harness, action, 'POST', 'finance-token', 'EPIC', {});
    }, function (error) {
      assert.equal(error.code, 403, action + ' harus ditolak untuk FINANCE');
      return true;
    });
  });
});

test('lookup HPP mengembalikan harga FIFO aktif dan dapat dipakai auto-fill pengajuan', function () {
  const harness = createHarness();
  seedSession(harness, 'staff-token', 'STAFF', 'EPIC');

  harness.run('createInboundLayer_')({
    entitas: 'EPIC', kodeSku: 'SKU-LOOKUP', referensiId: 'IN-LOOKUP',
    tanggalMasuk: '2026-12-01', statusStok: 'AKTIF',
    qtyMasuk: 10, hargaHpp: 15500
  });

  const response = dispatch(harness, 'HPP_LOOKUP', 'GET', 'staff-token', 'EPIC', {
    kodeSku: 'SKU-LOOKUP'
  });

  assert.equal(response.status, 'success');
  assert.equal(response.data.hargaHppAktif, 15500);
  assert.equal(response.data.hargaHppFifo, 15500);
  assert.equal(response.data.entitas, 'EPIC');
});
