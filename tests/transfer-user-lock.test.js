'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildHarness, addSheet } = require('./gas-harness');

const TRANSFER_HEADERS = [
  'ID_Transfer', 'Tanggal', 'Tipe', 'Gudang_Asal', 'Gudang_Tujuan',
  'Kode_SKU', 'Nama_Barang', 'Qty', 'Status', 'Link_PDF'
];

const STOCK_HEADERS = [
  'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak',
  'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
];

const KARTU_HEADERS = [
  'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi',
  'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC'
];

const USER_HEADERS = [
  'ID_User', 'Username', 'Nama_Lengkap', 'PIN_Hash', 'Role',
  'Akses_Gudang', 'Status_Aktif', 'Last_Login'
];

function sheetRows(harness, warehouseCode, tab) {
  const sheet = harness.spreadsheet(warehouseCode).getSheetByName(tab);
  if (!sheet || sheet.rows.length === 0) return [];
  const headers = sheet.rows[0];
  return sheet.rows.slice(1).filter(function (row) {
    return row.some(function (value) { return String(value == null ? '' : value).trim() !== ''; });
  }).map(function (row) {
    const record = {};
    headers.forEach(function (header, index) { record[header] = row[index]; });
    return record;
  });
}

function stockRow(harness, warehouseCode, kodeSku) {
  return sheetRows(harness, warehouseCode, 'Stok_Gudang').find(function (row) {
    return String(row.Kode_SKU).trim().toUpperCase() === kodeSku.toUpperCase();
  }) || null;
}

function seedTransferSheets(harness, targetSaldo) {
  addSheet(harness.spreadsheet('EPIC'), 'Stok_Gudang', [
    STOCK_HEADERS,
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-1', 10, 0, '2026-01-01 08:00:00']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Transfer_Gudang', [TRANSFER_HEADERS]);
  addSheet(harness.spreadsheet('EPIC'), 'Kartu_Stok', [KARTU_HEADERS]);

  addSheet(harness.spreadsheet('GEA'), 'Stok_Gudang', targetSaldo === null ? [
    STOCK_HEADERS
  ] : [
    STOCK_HEADERS,
    ['GEA', 'SKU-A', 'Barang A', 'RAK-G1', targetSaldo, 0, '2026-01-01 08:00:00']
  ]);
  addSheet(harness.spreadsheet('GEA'), 'Transfer_Gudang', [TRANSFER_HEADERS]);
  addSheet(harness.spreadsheet('GEA'), 'Kartu_Stok', [KARTU_HEADERS]);
}

function transferCtx() {
  return {
    params: {
      warehouse: 'EPIC',
      targetWarehouse: 'GEA',
      kodeSku: 'SKU-A',
      qty: 3,
      pdfBase64: Buffer.from('%PDF-1.4 surat jalan').toString('base64'),
      pdfFileName: 'surat-jalan.pdf'
    },
    session: {
      idUser: 'USR-001',
      namaLengkap: 'Tester Gudang',
      role: 'SUPERVISOR',
      aksesGudang: 'ALL'
    }
  };
}

test('transfer antar gudang sukses dan seluruh I/O Drive dilakukan di luar ScriptLock', function () {
  const harness = buildHarness();
  seedTransferSheets(harness, 5);

  const result = harness.run('transferAntarGudang')(transferCtx());

  assert.equal(result.status, 'SELESAI');
  assert.equal(result.qty, 3);
  assert.equal(result.sourceSaldoAwal, 10);
  assert.equal(result.sourceSaldoAkhir, 7);
  assert.equal(result.targetSaldoAwal, 5);
  assert.equal(result.targetSaldoAkhir, 8);

  assert.equal(stockRow(harness, 'EPIC', 'SKU-A').Stok_Aktif, 7);
  assert.equal(stockRow(harness, 'GEA', 'SKU-A').Stok_Aktif, 8);

  const sourceKartu = sheetRows(harness, 'EPIC', 'Kartu_Stok');
  const targetKartu = sheetRows(harness, 'GEA', 'Kartu_Stok');
  assert.equal(sourceKartu.length, 1);
  assert.equal(targetKartu.length, 1);
  assert.equal(sourceKartu[0].Jenis_Transaksi, 'TRANSFER_OUT');
  assert.equal(targetKartu[0].Jenis_Transaksi, 'TRANSFER_IN');
  assert.equal(sourceKartu[0].Referensi_ID, result.idTransfer);
  assert.equal(targetKartu[0].Referensi_ID, result.idTransfer);

  assert.equal(sheetRows(harness, 'EPIC', 'Transfer_Gudang').length, 1);
  assert.equal(sheetRows(harness, 'GEA', 'Transfer_Gudang').length, 1);

  assert.ok(harness.registry.driveCalls.length >= 2, 'PDF harus dibuat dan disalin');
  harness.registry.driveCalls.forEach(function (call) {
    assert.equal(call.locked, false, 'Drive I/O ' + call.op + ' tidak boleh berjalan saat lock dipegang');
  });

  assert.equal(harness.registry.waitLockCalls, 1);
  assert.equal(harness.registry.releaseLockCalls, 1);
  assert.equal(harness.registry.locked, false);
});

test('transfer antar gudang membuat baris stok tujuan baru bila SKU belum ada', function () {
  const harness = buildHarness();
  seedTransferSheets(harness, null);

  const result = harness.run('transferAntarGudang')(transferCtx());

  assert.equal(result.targetSaldoAwal, 0);
  assert.equal(result.targetSaldoAkhir, 3);

  const target = stockRow(harness, 'GEA', 'SKU-A');
  assert.ok(target);
  assert.equal(target.ID_Gudang, 'GEA');
  assert.equal(target.Stok_Aktif, 3);
  assert.equal(target.Lokasi_Rak, 'UNASSIGNED');
});

test('kegagalan tulis gudang tujuan mengembalikan stok asal dan menghapus audit parsial', function () {
  const harness = buildHarness();
  seedTransferSheets(harness, 5);

  harness.spreadsheet('GEA').getSheetByName('Transfer_Gudang').failAppend = true;

  const transfer = harness.run('transferAntarGudang');
  let caught = null;

  try {
    transfer(transferCtx());
  } catch (error) {
    caught = error;
  }

  assert.ok(caught, 'transfer harus melempar error');
  assert.equal(caught.name, 'AppError');
  assert.equal(caught.code, 500);
  assert.match(caught.message, /dikembalikan otomatis/i);
  assert.match(caught.message, /gudang tujuan/i);

  assert.equal(stockRow(harness, 'EPIC', 'SKU-A').Stok_Aktif, 10, 'stok asal harus pulih');
  assert.equal(stockRow(harness, 'GEA', 'SKU-A').Stok_Aktif, 5, 'stok tujuan harus pulih');

  assert.equal(sheetRows(harness, 'EPIC', 'Kartu_Stok').length, 0);
  assert.equal(sheetRows(harness, 'GEA', 'Kartu_Stok').length, 0);
  assert.equal(sheetRows(harness, 'EPIC', 'Transfer_Gudang').length, 0);
  assert.equal(sheetRows(harness, 'GEA', 'Transfer_Gudang').length, 0);

  const totalStok = stockRow(harness, 'EPIC', 'SKU-A').Stok_Aktif +
    stockRow(harness, 'GEA', 'SKU-A').Stok_Aktif;
  assert.equal(totalStok, 15, 'total stok tidak boleh hilang');
  assert.equal(harness.registry.locked, false);
  assert.equal(harness.registry.releaseLockCalls, 1);
});

test('rollback menghapus baris stok tujuan baru saat target gagal ditulis', function () {
  const harness = buildHarness();
  seedTransferSheets(harness, null);

  harness.spreadsheet('GEA').getSheetByName('Transfer_Gudang').failAppend = true;

  assert.throws(function () {
    harness.run('transferAntarGudang')(transferCtx());
  }, /dikembalikan otomatis/i);

  assert.equal(stockRow(harness, 'EPIC', 'SKU-A').Stok_Aktif, 10);
  assert.equal(stockRow(harness, 'GEA', 'SKU-A'), null, 'baris stok tujuan baru harus dihapus');
  assert.equal(sheetRows(harness, 'EPIC', 'Kartu_Stok').length, 0);
  assert.equal(sheetRows(harness, 'GEA', 'Kartu_Stok').length, 0);
  assert.equal(sheetRows(harness, 'EPIC', 'Transfer_Gudang').length, 0);
  assert.equal(sheetRows(harness, 'GEA', 'Transfer_Gudang').length, 0);
});

test('stok asal tidak cukup ditolak sebelum I/O Drive dan tanpa lock', function () {
  const harness = buildHarness();
  seedTransferSheets(harness, 5);

  const ctx = transferCtx();
  ctx.params.qty = 99;

  assert.throws(function () {
    harness.run('transferAntarGudang')(ctx);
  }, /tidak mencukupi/i);

  assert.equal(harness.registry.driveCalls.length, 0);
  assert.equal(harness.registry.getScriptLockCalls, 0);
  assert.equal(stockRow(harness, 'EPIC', 'SKU-A').Stok_Aktif, 10);
  assert.equal(stockRow(harness, 'GEA', 'SKU-A').Stok_Aktif, 5);
  assert.equal(sheetRows(harness, 'EPIC', 'Kartu_Stok').length, 0);
  assert.equal(sheetRows(harness, 'GEA', 'Kartu_Stok').length, 0);
});

test('kegagalan append audit gudang asal tidak meninggalkan perubahan stok', function () {
  const harness = buildHarness();
  seedTransferSheets(harness, 5);

  harness.spreadsheet('EPIC').getSheetByName('Kartu_Stok').failAppend = true;

  assert.throws(function () {
    harness.run('transferAntarGudang')(transferCtx());
  }, /gudang asal/i);

  assert.equal(stockRow(harness, 'EPIC', 'SKU-A').Stok_Aktif, 10);
  assert.equal(stockRow(harness, 'GEA', 'SKU-A').Stok_Aktif, 5);
  assert.equal(sheetRows(harness, 'EPIC', 'Kartu_Stok').length, 0);
  assert.equal(sheetRows(harness, 'GEA', 'Kartu_Stok').length, 0);
  assert.equal(sheetRows(harness, 'EPIC', 'Transfer_Gudang').length, 0);
  assert.equal(sheetRows(harness, 'GEA', 'Transfer_Gudang').length, 0);
});

function seedUsers(harness) {
  addSheet(harness.spreadsheet('MASTER'), 'Daftar_Pengguna', [
    USER_HEADERS,
    ['USR-001', 'admin', 'Admin Awal', 'a'.repeat(64), 'SUPERVISOR', 'ALL', 'AKTIF', '']
  ]);
}

test('createUser dan updateUser berjalan di dalam ScriptLock', function () {
  const harness = buildHarness();
  seedUsers(harness);

  const createUser = harness.run('createUser');
  const updateUser = harness.run('updateUser');

  const created = createUser({
    params: {
      username: 'budi',
      namaLengkap: 'Budi Santoso',
      pinHash: 'b'.repeat(64),
      role: 'STAFF',
      aksesGudang: 'EPIC'
    }
  });

  assert.equal(created.user.ID_User, 'USR-002');
  assert.equal(created.user.Username, 'budi');
  assert.equal(harness.registry.getScriptLockCalls, 1);
  assert.equal(harness.registry.tryLockCalls, 1);
  assert.equal(harness.registry.releaseLockCalls, 1);

  const updated = updateUser({
    params: {
      idUser: 'USR-001',
      namaLengkap: 'Admin Diperbarui',
      aksesGudang: 'GEA'
    }
  });

  assert.equal(updated.user.Nama_Lengkap, 'Admin Diperbarui');
  assert.equal(updated.user.Akses_Gudang, 'GEA');
  assert.equal(harness.registry.getScriptLockCalls, 2);
  assert.equal(harness.registry.tryLockCalls, 2);
  assert.equal(harness.registry.releaseLockCalls, 2);

  const users = sheetRows(harness, 'MASTER', 'Daftar_Pengguna');
  assert.equal(users.length, 2);
  assert.equal(users[0].Nama_Lengkap, 'Admin Diperbarui');
  assert.equal(users[1].Username, 'budi');
});

test('createUser gagal memperoleh lock tidak menulis data dan tetap melepas lock', function () {
  const harness = buildHarness();
  seedUsers(harness);
  harness.registry.failTryLock = true;

  assert.throws(function () {
    harness.run('createUser')({
      params: {
        username: 'citra',
        namaLengkap: 'Citra',
        pinHash: 'c'.repeat(64),
        role: 'STAFF',
        aksesGudang: 'GEA'
      }
    });
  }, /sedang diproses/i);

  assert.equal(sheetRows(harness, 'MASTER', 'Daftar_Pengguna').length, 1);
  assert.equal(harness.registry.tryLockCalls, 1);
  assert.equal(harness.registry.releaseLockCalls, 0);
  assert.equal(harness.registry.locked, false);
});

test('alias transferStock/createTransferGudang dan route INVENTORY_TRANSFER memakai jalur atomik yang sama', function () {
  const harness = buildHarness();
  seedTransferSheets(harness, 5);

  const ctx = transferCtx();
  ctx.params.qty = 2;

  const result = harness.run('transferStock')(ctx);

  assert.equal(result.status, 'SELESAI');
  assert.equal(result.sourceSaldoAkhir, 8);
  assert.equal(result.targetSaldoAkhir, 7);
  assert.equal(typeof harness.run('createTransferGudang'), 'function');

  const routes = harness.run('API_ROUTE_DEFINITIONS');
  assert.ok(routes.INVENTORY_TRANSFER, 'route alias INVENTORY_TRANSFER harus terdaftar');
  assert.equal(routes.INVENTORY_TRANSFER.requireWarehouse, true);
  assert.equal(routes.INVENTORY_TRANSFER.requiredRole, 'STAFF');
});

test('secureEquals_ tidak membocorkan perbedaan panjang string', function () {
  const harness = buildHarness();
  const secureEquals = harness.run('secureEquals_');

  assert.equal(secureEquals('rahasia', 'rahasia'), true);
  assert.equal(secureEquals('rahasia', 'rahasia-panjang'), false);
  assert.equal(secureEquals('', ''), true);
  assert.equal(secureEquals('', 'a'), false);
  assert.equal(secureEquals(null, ''), true);
  assert.equal(secureEquals('abc', 'abd'), false);
});

test('webhook AppSheet memakai perbandingan key constant-time dan menolak key salah', function () {
  const harness = buildHarness();
  harness.setProperty('APPSHEET_WEBHOOK_KEY', 'rahasia-webhook-123');

  const isWebhook = harness.run('isAppsheetWebhookRequest_');

  assert.equal(isWebhook({
    action: 'INBOUND_PUTAWAY',
    params: { appsheetWebhookKey: 'rahasia-webhook-123' }
  }, 'POST'), true);

  assert.equal(isWebhook({
    action: 'INBOUND_PUTAWAY',
    params: { appsheetWebhookKey: 'rahasia-webhook-124' }
  }, 'POST'), false);

  assert.equal(isWebhook({
    action: 'INBOUND_PUTAWAY',
    params: { appsheetWebhookKey: 'rahasia-webhook-123' }
  }, 'GET'), false);

  assert.equal(isWebhook({
    action: 'INBOUND_PUTAWAY',
    params: { appsheetWebhookKey: '' }
  }, 'POST'), false);
});
