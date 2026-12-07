'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { buildHarness, addSheet } = require('./gas-harness');

const ROOT = path.join(__dirname, '..');

function plain(value) {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function routeContext(params, session, warehouse) {
  const values = params || {};

  return {
    params: values,
    warehouse: warehouse === undefined ? String(values.warehouse || '') : warehouse,
    session: session || null,
    get: function (name, defaultValue) {
      if (!Object.prototype.hasOwnProperty.call(values, name)) {
        return defaultValue === undefined ? null : defaultValue;
      }

      const value = values[name];
      if (value === undefined) return defaultValue === undefined ? null : defaultValue;
      return value;
    }
  };
}

function routeHandler(harness, action) {
  return harness.run("API_ROUTE_DEFINITIONS['" + action + "'].handler");
}

function appErrorCode(error) {
  return error && error.code;
}

const STOCK_HEADERS = [
  'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak',
  'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
];

const OPNAME_HEADERS = [
  'ID_SO', 'Tanggal_SO', 'Kode_SKU', 'Nama_Barang', 'Stok_Sistem',
  'Stok_Fisik', 'Selisih', 'Status_SO', 'Approved_By', 'Tgl_Adjustment'
];

const KARTU_HEADERS = [
  'ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi',
  'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC'
];

const REKAP_HEADERS = [
  'ID_Sesi_SO', 'Entitas', 'Jenis_SO', 'Periode_SO', 'Tanggal_SO',
  'Total_SKU_Dihitung', 'Total_SKU_Sesuai', 'Total_SKU_Selisih',
  'Total_Qty_Sistem', 'Total_Qty_Fisik', 'Total_Selisih_Plus',
  'Total_Selisih_Minus', 'Akurasi_Persen', 'Status_Sesi', 'PIC_Hitung',
  'Approved_By', 'Updated_At', 'Detail_JSON'
];

const INBOUND_HEADERS = [
  'ID_Inbound', 'Tanggal', 'No_PO_SJ', 'Supplier', 'Kode_SKU', 'Nama_Barang',
  'Qty_RCV', 'Qty_QC_Pass', 'Qty_Karantina', 'Status_Inbound', 'Link_PDF', 'Lokasi_Rak'
];

function setupStockAndOpname(harness) {
  const spreadsheet = harness.spreadsheet('EPIC');
  addSheet(spreadsheet, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '10', '0', '2026-12-01 08:00:00'],
    ['EPIC', 'SKU-B', 'Barang B', 'RAK-B', '20', '0', '2026-12-01 08:00:00']
  ]);
  addSheet(spreadsheet, 'Stock_Opname', [
    OPNAME_HEADERS,
    ['SO-M-20261201-001-001', '2026-12-01', 'SKU-A', 'Barang A', '10', '7', '-3', 'PENDING_APPROVAL', '', ''],
    ['SO-M-20261201-001-002', '2026-12-01', 'SKU-B', 'Barang B', '20', '25', '5', 'PENDING_APPROVAL', '', '']
  ]);
  addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS]);
  addSheet(spreadsheet, 'Outbound_Log', [
    ['ID_Outbound', 'Kode_SKU', 'Status_Kirim', 'Qty', 'No_DO', 'Tujuan_Customer', 'Nama_Barang'],
    ['OUT-0', 'SKU-A', 'DELIVERED', '0', 'DO-OLD', 'Outlet Lama', 'Barang A']
  ]);

  const master = harness.spreadsheet('MASTER');
  addSheet(master, 'Master_Barang', [
    ['Kode_SKU', 'Nama_Barang'],
    ['SKU-A', 'Barang A'],
    ['SKU-B', 'Barang B']
  ]);
  addSheet(master, 'Rekap_SO_Master', [REKAP_HEADERS]);

  return { spreadsheet, master };
}

/* --------------------------------------------------------------------------
 * Bagian 1 — P0 keamanan, RBAC, dan isolasi gudang
 * ------------------------------------------------------------------------ */

test('SYNC_INBOUND_PUTAWAY menolak request anonim tanpa token/webhook key', function () {
  const harness = buildHarness();
  const response = harness.run('doPost')({
    postData: {
      contents: JSON.stringify({
        action: 'SYNC_INBOUND_PUTAWAY',
        warehouse: 'EPIC',
        userEmail: 'attacker@example.com',
        pic: 'Attacker'
      })
    }
  });

  const body = JSON.parse(response.getContent());

  assert.equal(body.status, 'error');
  assert.equal(body.code, 401);
  assert.equal(harness.registry.getScriptLockCalls, 0, 'handler tidak boleh berjalan sebelum autentikasi');
});

test('SYNC_INBOUND_PUTAWAY memakai gudang dan identitas PIC dari sesi tervalidasi', function () {
  const harness = buildHarness();
  harness.run(
    'globalThis.InboundService = {' +
    ' syncCompletedPutawayFromSheet: function (dbId, pic) {' +
    '   globalThis.__syncCall = { dbId: dbId, pic: pic };' +
    '   return { syncedCount: 0 };' +
    ' }' +
    '};'
  );

  const route = harness.run("API_ROUTE_DEFINITIONS['SYNC_INBOUND_PUTAWAY']");
  assert.equal(route.method, 'POST');
  assert.equal(route.requiredRole, 'STAFF');
  assert.equal(route.requireWarehouse, true);

  const result = routeHandler(harness, 'SYNC_INBOUND_PUTAWAY')(routeContext({
    userEmail: 'attacker@example.com',
    pic: 'Attacker'
  }, {
    email: 'operator@example.com',
    role: 'STAFF',
    aksesGudang: 'EPIC'
  }, 'EPIC'));

  assert.equal(result.syncedCount, 0);
  const call = plain(harness.run('__syncCall'));
  assert.equal(call.dbId, 'EPIC');
  assert.equal(call.pic, 'operator@example.com', 'PIC harus berasal dari sesi, bukan payload');
});

test('webhook resmi tetap dapat memanggil SYNC_INBOUND_PUTAWAY dengan key constant-time', function () {
  const harness = buildHarness();
  harness.setProperty('APPSHEET_WEBHOOK_KEY', 'rahasia-webhook-123');
  const isWebhook = harness.run('isAppsheetWebhookRequest_');

  assert.equal(isWebhook({
    action: 'SYNC_INBOUND_PUTAWAY',
    params: { appsheetWebhookKey: 'rahasia-webhook-123' }
  }, 'POST'), true);

  assert.equal(isWebhook({
    action: 'SYNC_INBOUND_PUTAWAY',
    params: { appsheetWebhookKey: 'salah' }
  }, 'POST'), false);

  assert.equal(isWebhook({
    action: 'SYNC_INBOUND_PUTAWAY',
    params: { appsheetWebhookKey: 'rahasia-webhook-123' }
  }, 'GET'), false);
});

test('dispatchRequest_ menegakkan route.method dan menolak GET pada route POST dengan 405', function () {
  const harness = buildHarness();
  const dispatch = harness.run('dispatchRequest_');
  const request = {
    action: 'SO_REKAP_RESYNC',
    token: '',
    warehouse: '',
    params: {}
  };

  assert.throws(function () {
    dispatch(request, 'GET');
  }, function (error) {
    assert.equal(appErrorCode(error), 405);
    assert.match(String(error.message), /HTTP POST/i);
    return true;
  });

  assert.throws(function () {
    dispatch({ action: 'ARCHIVE_PREVIEW', token: '', warehouse: '', params: {} }, 'GET');
  }, function (error) {
    assert.equal(appErrorCode(error), 405);
    return true;
  });
});

test('route mutasi menolak supervisor EPIC yang menyentuh GEA dengan 403', function () {
  const harness = buildHarness({
    files: [
      'AuthService.gs', 'Code.gs', 'InboundService.gs', 'OutboundService.gs',
      'InventoryService.gs', 'OpnameService.gs', 'ProcurementService.gs', 'ArchiveService.gs'
    ]
  });
  const session = { namaLengkap: 'Supervisor EPIC', role: 'SUPERVISOR', aksesGudang: 'EPIC' };

  assert.throws(function () {
    routeHandler(harness, 'INVENTORY_REBUILD')(routeContext({
      targetEntitas: 'GEA',
      warehouse: 'GEA'
    }, session, 'GEA'));
  }, function (error) {
    assert.equal(appErrorCode(error), 403);
    return true;
  });

  assert.throws(function () {
    routeHandler(harness, 'OUTBOUND_RECONCILE')(routeContext({
      warehouse: 'GEA'
    }, session, 'GEA'));
  }, function (error) {
    assert.equal(appErrorCode(error), 403);
    return true;
  });

  assert.throws(function () {
    routeHandler(harness, 'SO_DASHBOARD_DECISION')(routeContext({
      entitas: 'GEA',
      idSesiSo: 'SO-X',
      decision: 'APPROVED'
    }, session, 'GEA'));
  }, function (error) {
    assert.equal(appErrorCode(error), 403);
    return true;
  });
});

test('route mutasi mengizinkan target gudang yang sesuai akses sesi', function () {
  const harness = buildHarness({
    files: [
      'AuthService.gs', 'Code.gs', 'InboundService.gs', 'OutboundService.gs',
      'InventoryService.gs', 'OpnameService.gs', 'ProcurementService.gs', 'ArchiveService.gs'
    ]
  });
  const session = { namaLengkap: 'Supervisor EPIC', role: 'SUPERVISOR', aksesGudang: 'EPIC' };

  harness.run(
    'InventoryService.rebuildInventoryFromSourceLogs = function (target) {' +
    ' globalThis.__rebuildTarget = target; return { target: target }; };' +
    'OutboundService.reconcileWarehouseOutbound = function (warehouse) {' +
    ' globalThis.__reconcileTargets = (globalThis.__reconcileTargets || []);' +
    ' globalThis.__reconcileTargets.push(warehouse); return { warehouse: warehouse }; };' +
    'OpnameService.decideSoDashboardSession = function (ctx) {' +
    ' globalThis.__decisionEntitas = ctx.get("entitas"); return { entitas: ctx.get("entitas") }; };'
  );

  const rebuilt = routeHandler(harness, 'INVENTORY_REBUILD')(routeContext({
    warehouse: 'EPIC'
  }, session, 'EPIC'));
  assert.equal(rebuilt.target, 'EPIC');
  assert.equal(harness.run('__rebuildTarget'), 'EPIC');

  routeHandler(harness, 'OUTBOUND_RECONCILE')(routeContext({
    warehouse: 'EPIC'
  }, session, 'EPIC'));
  assert.deepEqual(plain(harness.run('__reconcileTargets')), ['EPIC']);

  const decision = routeHandler(harness, 'SO_DASHBOARD_DECISION')(routeContext({
    entitas: 'EPIC',
    idSesiSo: 'SO-X',
    decision: 'APPROVED'
  }, session, 'EPIC'));
  assert.equal(decision.entitas, 'EPIC');
  assert.equal(harness.run('__decisionEntitas'), 'EPIC');
});

test('SO_REKAP_RESYNC menyaring gudang sesuai akses sesi dan menolak akses kosong', function () {
  const harness = buildHarness({
    files: ['AuthService.gs', 'InventoryService.gs', 'OpnameService.gs']
  });

  harness.run(
    'syncRekapSoMaster_ = function (warehouse) {' +
    ' globalThis.__resyncedWarehouses = (globalThis.__resyncedWarehouses || []);' +
    ' globalThis.__resyncedWarehouses.push(warehouse);' +
    ' return { warehouse: warehouse, sessions: 1 }; };'
  );

  const resync = harness.run('resyncRekapSoMasterAll_');
  const result = plain(resync(routeContext({}, {
    namaLengkap: 'Supervisor EPIC',
    role: 'SUPERVISOR',
    aksesGudang: 'EPIC'
  }, 'EPIC')));

  assert.deepEqual(plain(harness.run('__resyncedWarehouses')), ['EPIC']);
  assert.equal(result.EPIC.warehouse, 'EPIC');
  assert.equal(result.GEA, null);
  assert.deepEqual(result.errors, []);
  assert.equal(harness.registry.locked, false);

  assert.throws(function () {
    resync(routeContext({}, {
      namaLengkap: 'Tanpa Akses',
      role: 'SUPERVISOR',
      aksesGudang: ''
    }, 'EPIC'));
  }, function (error) {
    assert.equal(appErrorCode(error), 403);
    return true;
  });
});

/* --------------------------------------------------------------------------
 * Bagian 2 — P1 integritas lock, rollback SO, dan jalur baca bersih
 * ------------------------------------------------------------------------ */

test('executePutaway menyelesaikan seluruh Drive I/O di luar ScriptLock', function () {
  const harness = buildHarness({ files: ['InboundService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');
  addSheet(spreadsheet, 'Inbound_Log', [
    INBOUND_HEADERS,
    ['IN-1', '2026-12-01', 'PO-1', 'Supplier A', 'SKU-A', 'Barang A', '5', '5', '0', 'PENDING_PUTAWAY', '', 'RAK-A']
  ]);
  addSheet(spreadsheet, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '10', '0', '2026-12-01 08:00:00']
  ]);
  addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS]);

  const result = harness.run('executePutaway')({
    warehouse: 'EPIC',
    params: {
      idInbound: 'IN-1',
      fileBase64: Buffer.from('%PDF-1.4 putaway').toString('base64'),
      fileName: 'putaway.pdf'
    },
    session: { namaLengkap: 'Tester Putaway' }
  });

  assert.equal(result.status, 'PUTAWAY_COMPLETED');
  assert.ok(harness.registry.driveCalls.length >= 1, 'PDF harus dibuat');
  harness.registry.driveCalls.forEach(function (call) {
    assert.equal(call.locked, false, 'Drive I/O ' + call.op + ' tidak boleh berjalan saat lock dipegang');
  });
  assert.equal(harness.registry.locked, false);
});

test('executePutaway melakukan upsert Qty_RCV tanpa menggandakan Stok_Gudang/Kartu_Stok', function () {
  const harness = buildHarness({ files: ['InboundService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');
  const inboundSheet = addSheet(spreadsheet, 'Inbound_Log', [
    INBOUND_HEADERS,
    ['IN-UPSERT', '2026-12-01', 'PO-1', 'Supplier A', 'SKU-A', 'Barang A', '10', '10', '0', 'PENDING_PUTAWAY', '', 'RAK-A']
  ]);
  const stockSheet = addSheet(spreadsheet, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '0', '0', '2026-12-01 08:00:00']
  ]);
  const kartuSheet = addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS]);
  const putaway = harness.run('executePutaway');
  const ctx = {
    warehouse: 'EPIC',
    params: { idInbound: 'IN-UPSERT' },
    session: { namaLengkap: 'Tester Putaway' }
  };

  const first = putaway(ctx);

  assert.equal(first.qtyDelta, 10);
  assert.equal(stockSheet.rows[1][4], 10, 'Stok_Gudang +10 setelah putaway pertama');
  assert.equal(kartuSheet.rows.length, 2, 'tepat satu baris INBOUND baru');
  assert.equal(kartuSheet.rows[1][3], 'IN-UPSERT');
  assert.equal(kartuSheet.rows[1][4], 'INBOUND');
  assert.equal(kartuSheet.rows[1][6], 10, 'Qty_Masuk = 10');
  assert.equal(kartuSheet.rows[1][8], 10, 'Saldo_Akhir = 10');
  assert.equal(inboundSheet.rows[1][9], 'PUTAWAY_COMPLETED');

  // Staf mengedit Qty_RCV dari 10 menjadi 15 tanpa menambah baris baru.
  inboundSheet.getRange(2, 7).setValue(15);
  const second = putaway(ctx);

  assert.equal(second.upserted, true);
  assert.equal(second.qtySebelumnya, 10);
  assert.equal(second.qtyDelta, 5);
  assert.equal(stockSheet.rows[1][4], 15, 'Stok_Gudang menjadi 15, bukan 25');
  assert.equal(kartuSheet.rows.length, 2, 'Kartu_Stok tetap satu baris mutasi INBOUND');
  assert.equal(kartuSheet.rows[1][3], 'IN-UPSERT');
  assert.equal(kartuSheet.rows[1][6], 15, 'Qty_Masuk diperbarui menjadi 15, bukan 25');
  assert.equal(kartuSheet.rows[1][8], 15, 'Saldo_Akhir disesuaikan dengan delta');
  assert.equal(inboundSheet.rows[1][9], 'PUTAWAY_COMPLETED');
});

test('syncCompletedPutawayFromSheet melakukan upsert Qty_RCV tanpa baris ganda', function () {
  const harness = buildHarness({ files: ['InboundService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');
  const inboundSheet = addSheet(spreadsheet, 'Inbound_Log', [
    INBOUND_HEADERS,
    ['IN-SYNC-UPSERT', '2026-12-01', 'PO-1', 'Supplier A', 'SKU-A', 'Barang A', '10', '10', '0', 'PUTAWAY_COMPLETED', '', 'RAK-A']
  ]);
  const stockSheet = addSheet(spreadsheet, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '0', '0', '2026-12-01 08:00:00']
  ]);
  const kartuSheet = addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS]);
  const sync = harness.run('syncCompletedPutawayFromSheet');

  const first = sync('EPIC', 'Tester Sync');

  assert.equal(first.syncedCount, 1);
  assert.equal(stockSheet.rows[1][4], 10);
  assert.equal(kartuSheet.rows.length, 2);
  assert.equal(kartuSheet.rows[1][6], 10);
  assert.equal(kartuSheet.rows[1][8], 10);

  inboundSheet.getRange(2, 7).setValue(15);
  const second = sync('EPIC', 'Tester Sync');

  assert.equal(second.syncedCount, 1);
  assert.equal(stockSheet.rows[1][4], 15, 'Stok_Gudang menjadi 15, bukan 25');
  assert.equal(kartuSheet.rows.length, 2, 'Kartu_Stok tetap satu baris mutasi INBOUND');
  assert.equal(kartuSheet.rows[1][6], 15, 'Qty_Masuk diperbarui menjadi 15');
  assert.equal(kartuSheet.rows[1][8], 15, 'Saldo_Akhir disesuaikan dengan delta');
});

test('dispatchOutbound menyelesaikan seluruh Drive I/O di luar ScriptLock', function () {
  const harness = buildHarness({ files: ['OutboundService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');
  addSheet(spreadsheet, 'Outbound_Log', [
    ['ID_Outbound', 'No_DO', 'Tujuan_Customer', 'Kode_SKU', 'Qty', 'Status_Kirim',
      'Link_PDF', 'Tanggal_Dispatch', 'Tgl_Target_Kirim', 'Nama_Barang'],
    ['OUT-1', 'DO-1', 'Outlet A', 'SKU-A', '3', 'PICKED', '', '', '', 'Barang A']
  ]);
  addSheet(spreadsheet, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '10', '0', '2026-12-01 08:00:00']
  ]);
  addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS]);

  const result = harness.run('dispatchOutbound')({
    warehouse: 'EPIC',
    params: {
      noDo: 'DO-1',
      fileBase64: Buffer.from('%PDF-1.4 dispatch').toString('base64'),
      fileName: 'dispatch.pdf'
    },
    session: { namaLengkap: 'Tester Dispatch' }
  });

  assert.equal(result.statusKirim, 'DISPATCHED');
  assert.ok(harness.registry.driveCalls.length >= 1, 'PDF harus dibuat');
  harness.registry.driveCalls.forEach(function (call) {
    assert.equal(call.locked, false, 'Drive I/O ' + call.op + ' tidak boleh berjalan saat lock dipegang');
  });
  assert.equal(harness.registry.locked, false);
});

test('runMonthlyArchiveJob menyalin file di luar ScriptLock dan menulis registry di dalam lock', function () {
  const harness = buildHarness({ files: ['ArchiveService.gs'] });
  const master = harness.spreadsheet('MASTER');
  addSheet(master, 'Archive_Registry', [ARCHIVE_REGISTRY_HEADERS_FOR_TEST]);

  const drive = harness.run('DriveApp');
  const folder = { id: 'folder-arsip' };
  drive.getFoldersByName = function () {
    return { hasNext: function () { return true; }, next: function () { return folder; } };
  };
  drive.getFileById = function (id) {
    return {
      getId: function () { return id; },
      getName: function () { return 'sumber-' + id; },
      makeCopy: function (name, targetFolder) {
        harness.registry.driveCalls.push({
          op: 'makeCopy',
          locked: harness.registry.locked,
          name: name,
          folderId: targetFolder && targetFolder.id ? targetFolder.id : ''
        });
        return {
          getId: function () { return 'copy-' + id; },
          getName: function () { return name; }
        };
      }
    };
  };

  const result = harness.run('runMonthlyArchiveJob')({
    periodeYYYYMM: '202611',
    dryRun: false,
    dibuatOleh: 'Tester Arsip'
  });

  assert.equal(result.created, 2);
  assert.equal(result.failed, 0);
  assert.equal(harness.registry.driveCalls.length, 2);
  harness.registry.driveCalls.forEach(function (call) {
    assert.equal(call.locked, false, 'makeCopy tidak boleh berjalan saat lock dipegang');
  });
  assert.equal(harness.registry.locked, false);
  assert.ok(harness.spreadsheet('MASTER').getSheetByName('Archive_Registry').getLastRow() >= 3);
});

const ARCHIVE_REGISTRY_HEADERS_FOR_TEST = [
  'ID_Arsip', 'Entitas', 'Periode_YYYYMM', 'Nama_Bulan',
  'Spreadsheet_ID', 'Nama_File', 'Tanggal_Arsip', 'Dibuat_Oleh'
];

test('decideSoDashboardSession mengembalikan Stok_Gudang bila penulisan Kartu_Stok gagal', function () {
  const harness = buildHarness({ files: ['InventoryService.gs', 'OpnameService.gs'] });
  const setup = setupStockAndOpname(harness);
  const stockSheet = setup.spreadsheet.getSheetByName('Stok_Gudang');
  const opnameSheet = setup.spreadsheet.getSheetByName('Stock_Opname');
  const kartuSheet = setup.spreadsheet.getSheetByName('Kartu_Stok');
  const stockBefore = plain(stockSheet.rows);

  kartuSheet.failSetValues = true;

  assert.throws(function () {
    harness.run('decideSoDashboardSession')({
      params: { entitas: 'EPIC', idSesiSo: 'SO-M-20261201-001', decision: 'APPROVED' },
      session: { namaLengkap: 'Supervisor Test' }
    });
  }, /Simulasi gagal setValues/);

  assert.deepEqual(plain(stockSheet.rows), stockBefore, 'Stok_Gudang harus kembali ke nilai awal');
  assert.equal(kartuSheet.getLastRow(), 1, 'tidak boleh ada baris Kartu_Stok yang menggantung');
  const opnameRows = plain(opnameSheet.rows).slice(1);
  opnameRows.forEach(function (row) {
    assert.equal(row[7], 'PENDING_APPROVAL', 'status SO tidak boleh berubah bila approval gagal');
  });
  assert.equal(harness.registry.locked, false);
});

test('decideSoDashboardSession mengembalikan Stok_Gudang, Kartu_Stok, dan status SO bila sinkronisasi rekap gagal', function () {
  const harness = buildHarness({ files: ['InventoryService.gs', 'OpnameService.gs'] });
  const setup = setupStockAndOpname(harness);
  const stockSheet = setup.spreadsheet.getSheetByName('Stok_Gudang');
  const opnameSheet = setup.spreadsheet.getSheetByName('Stock_Opname');
  const kartuSheet = setup.spreadsheet.getSheetByName('Kartu_Stok');
  const rekapSheet = setup.master.getSheetByName('Rekap_SO_Master');
  const stockBefore = plain(stockSheet.rows);
  const opnameBefore = plain(opnameSheet.rows);

  rekapSheet.failAppend = true;

  assert.throws(function () {
    harness.run('decideSoDashboardSession')({
      params: { entitas: 'EPIC', idSesiSo: 'SO-M-20261201-001', decision: 'APPROVED' },
      session: { namaLengkap: 'Supervisor Test' }
    });
  }, /Simulasi gagal append/);

  assert.deepEqual(plain(stockSheet.rows), stockBefore, 'Stok_Gudang harus kembali ke nilai awal');
  assert.deepEqual(plain(opnameSheet.rows), opnameBefore, 'status SO harus kembali PENDING_APPROVAL');
  assert.equal(kartuSheet.getLastRow(), 1, 'baris Kartu_Stok baru harus dihapus saat rollback');
  assert.equal(harness.registry.locked, false);
});

test('getInboundList bersifat murni baca-saja dan tidak menulis header', function () {
  const harness = buildHarness({ files: ['InboundService.gs'] });
  const sheet = addSheet(harness.spreadsheet('EPIC'), 'Inbound_Log', [
    INBOUND_HEADERS,
    ['IN-1', '2026-12-01', 'PO-1', 'Supplier A', 'SKU-A', 'Barang A', '5', '5', '0', 'PENDING_PUTAWAY', '', 'RAK-A']
  ]);
  const before = plain(sheet.rows);
  const writesBefore = sheet.writeCount;

  const result = harness.run('getInboundList')({
    warehouse: 'EPIC',
    params: { bulan: '2026-12' }
  });

  assert.equal(result.total, 1);
  assert.equal(sheet.writeCount, writesBefore, 'jalur baca tidak boleh menulis sheet');
  assert.deepEqual(plain(sheet.rows), before);
});

test('getProcurementList bersifat murni baca-saja dan tidak membuat tab saat belum ada', function () {
  const harness = buildHarness({ files: ['ProcurementService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');

  const empty = harness.run('getProcurementList')({
    warehouse: 'EPIC',
    params: { bulan: '2026-12' }
  });

  assert.deepEqual(plain(empty.items), []);
  assert.equal(empty.total, 0);
  assert.equal(spreadsheet.getSheetByName('Pengajuan_Order'), null, 'jalur baca tidak boleh membuat tab');

  const sheet = addSheet(spreadsheet, 'Pengajuan_Order', [
    ['ID_Pengajuan', 'No_Surat', 'Jenis_Pengajuan', 'Tanggal', 'Perihal', 'Status_Pengajuan', 'Kode_SKU', 'Nama_Barang', 'Qty'],
    ['P-1', 'PR-1', 'TANPA_KESEPAKATAN', '2026-12-01', 'Perihal A', 'PENDING_APPROVAL', 'SKU-A', 'Barang A', '1']
  ]);
  const before = plain(sheet.rows);
  const writesBefore = sheet.writeCount;

  const list = harness.run('getProcurementList')({
    warehouse: 'EPIC',
    params: { bulan: '2026-12' }
  });

  assert.equal(list.total, 1);
  assert.equal(sheet.writeCount, writesBefore, 'jalur baca tidak boleh memigrasikan header');
  assert.deepEqual(plain(sheet.rows), before);
});

test('reconcileInventoryMaster_ mengambil dan melepas ScriptLock sendiri', function () {
  const harness = buildHarness();
  const spreadsheet = harness.spreadsheet('EPIC');
  addSheet(spreadsheet, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '10', '0', '2026-12-01 08:00:00']
  ]);
  addSheet(spreadsheet, 'Inbound_Log', [
    ['ID_Inbound', 'Kode_SKU', 'Qty_Karantina', 'Status_Inbound']
  ]);
  addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS]);

  const result = harness.run('reconcileInventoryMaster_')('EPIC');

  assert.equal(result.warehouse, 'EPIC');
  assert.equal(harness.registry.getScriptLockCalls, 1);
  assert.equal(harness.registry.tryLockCalls, 1);
  assert.equal(harness.registry.releaseLockCalls, 1);
  assert.equal(harness.registry.locked, false);

  harness.registry.failTryLock = true;
  assert.throws(function () {
    harness.run('reconcileInventoryMaster_')('EPIC');
  }, function (error) {
    assert.equal(appErrorCode(error), 409);
    return true;
  });
});

/* --------------------------------------------------------------------------
 * Bagian 3 — Bug laporan, UX sesi, dan regresi frontend
 * ------------------------------------------------------------------------ */

function loadLaporan() {
  const source = fs.readFileSync(path.join(ROOT, 'js', 'laporan.js'), 'utf8');
  const sandbox = {
    console: { log: function () {}, error: function () {}, warn: function () {} },
    localStorage: {
      getItem: function () { return null; },
      setItem: function () {},
      removeItem: function () {}
    },
    sessionStorage: {
      getItem: function () { return null; },
      setItem: function () {},
      removeItem: function () {}
    },
    location: { search: '' },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    URLSearchParams: URLSearchParams
  };

  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/laporan.js' });
  return sandbox.WMS.laporan;
}

test('laporan inbound memakai Qty_RCV dengan fallback Qty_Terima pada CSV', function () {
  const laporan = loadLaporan();
  const columns = laporan._test.jenisLaporan.inbound.kolom;
  const qtyColumn = columns.find(function (column) { return column.header === 'Qty Terima'; });

  assert.ok(qtyColumn, 'kolom Qty Terima harus tersedia');
  assert.equal(qtyColumn.field, 'Qty_RCV');
  assert.equal(qtyColumn.fallbackField, 'Qty_Terima');

  const csv = laporan._test.buildCsvContent([
    { ID_Inbound: 'IN-1', Qty_RCV: '12' },
    { ID_Inbound: 'IN-2', Qty_Terima: '7' }
  ], columns);

  const lines = csv.slice(1).replace(/\r\n$/, '').split('\r\n');
  assert.match(lines[1], /12/);
  assert.match(lines[2], /7/, 'data lama Qty_Terima harus tetap tampil');
  assert.equal(lines[1].indexOf('—'), -1);
});

test('dashboard-so menghapus sesi kedaluwarsa dan mengalihkan ke halaman operasional', function () {
  const source = fs.readFileSync(path.join(ROOT, 'js', 'dashboard-so.js'), 'utf8');
  let removedKey = '';
  let redirected = '';
  const expired = {
    token: 'token-lama',
    user: { role: 'SUPERVISOR', aksesGudang: 'EPIC' },
    warehouse: 'EPIC',
    expiresAtMs: Date.now() - 1000
  };
  const sandbox = {
    console: console,
    Date: Date,
    sessionStorage: {
      getItem: function () { return JSON.stringify(expired); },
      setItem: function () {},
      removeItem: function (key) { removedKey = key; }
    },
    location: {
      replace: function (target) { redirected = target; }
    }
  };

  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/dashboard-so.js' });

  assert.equal(removedKey, 'wms.session.v1');
  assert.equal(redirected, 'cv-epic.html');
});

test('Outbound memakai total Stok_Aktif + Stok_Karantina (RECEIVED/PENDING_PUTAWAY) dan memotong aktif dulu', function () {
  const harness = buildHarness({ files: ['OutboundService.gs', 'InventoryService.gs', 'InboundService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');
  addSheet(spreadsheet, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '5', '0', '2026-12-01 08:00:00']
  ]);
  addSheet(spreadsheet, 'Inbound_Log', [
    INBOUND_HEADERS,
    ['IN-RCV-1', '2026-12-01', 'PO-1', 'Supplier A', 'SKU-A', 'Barang A', '10', '10', '0', 'RECEIVED', '', 'RAK-A']
  ]);
  addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS]);
  addSheet(spreadsheet, 'Outbound_Log', [[
    'ID_Outbound', 'Tanggal_Order', 'No_DO', 'Tujuan_Customer', 'Kode_SKU', 'Nama_Barang', 'Qty',
    'Tanggal_Dispatch', 'Tgl_Target_Kirim', 'Tgl_Aktual_Tiba', 'Status_OTD', 'Status_Kirim', 'Link_PDF'
  ]]);

  // Reconcile memastikan RECEIVED/PENDING_PUTAWAY masuk Stok_Karantina (hold), Stok_Aktif tetap.
  harness.run('reconcileInventoryMaster_')('EPIC');
  const stockAfterReconcile = spreadsheet.getSheetByName('Stok_Gudang').rows[1];
  assert.equal(Number(stockAfterReconcile[4]), 5, 'Stok_Aktif tetap 5');
  assert.equal(Number(stockAfterReconcile[5]), 10, 'Stok_Karantina menjadi 10 dari RECEIVED pending putaway');

  // Picking qty 12 berhasil: potong Stok_Aktif dulu (5) lalu sisa dari Stok_Karantina (7).
  const pick = harness.run('createPicking')({
    warehouse: 'EPIC',
    params: { noDo: 'DO-001', tujuanCustomer: 'TOKO A', kodeSku: 'SKU-A', qty: 12, tglTargetKirim: '2026-12-10' },
    session: { namaLengkap: 'Tester Outbound' }
  });
  assert.equal(pick.statusKirim, 'PICKED');
  const stockAfterPick = spreadsheet.getSheetByName('Stok_Gudang').rows[1];
  assert.equal(Number(stockAfterPick[4]), 0, 'Stok_Aktif terpotong habis dulu');
  assert.equal(Number(stockAfterPick[5]), 3, 'Sisa 7 dipotong dari Stok_Karantina');

  // Picking qty 16 ditolak karena total tersedia hanya 3.
  assert.throws(function () {
    harness.run('createPicking')({
      warehouse: 'EPIC',
      params: { noDo: 'DO-002', tujuanCustomer: 'TOKO B', kodeSku: 'SKU-A', qty: 16, tglTargetKirim: '2026-12-10' },
      session: { namaLengkap: 'Tester Outbound' }
    });
  }, function (error) {
    assert.equal(appErrorCode(error), 400);
    assert.match(String(error.message), /tidak mencukupi/i);
    assert.match(String(error.message), /total:\s*3/i);
    return true;
  });

  // Stok tidak berubah setelah penolakan.
  const stockAfterReject = spreadsheet.getSheetByName('Stok_Gudang').rows[1];
  assert.equal(Number(stockAfterReject[4]), 0);
  assert.equal(Number(stockAfterReject[5]), 3);
});

test('Transisi RECEIVED -> PUTAWAY_COMPLETED memindahkan sisa karantina ke Stok_Aktif tanpa double-posting Kartu_Stok', function () {
  const harness = buildHarness({ files: ['InboundService.gs', 'InventoryService.gs'] });
  const spreadsheet = harness.spreadsheet('EPIC');
  addSheet(spreadsheet, 'Inbound_Log', [
    INBOUND_HEADERS,
    ['IN-RCV-2', '2026-12-01', 'PO-2', 'Supplier A', 'SKU-B', 'Barang B', '10', '10', '0', 'RECEIVED', '', 'RAK-B']
  ]);
  addSheet(spreadsheet, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['EPIC', 'SKU-B', 'Barang B', 'RAK-B', '0', '10', '2026-12-01 08:00:00']
  ]);
  addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS]);

  const putaway = harness.run('executePutaway');
  const ctx = {
    warehouse: 'EPIC',
    params: { idInbound: 'IN-RCV-2' },
    session: { namaLengkap: 'Tester Putaway' }
  };

  const first = putaway(ctx);
  const stockSheet = spreadsheet.getSheetByName('Stok_Gudang');
  const kartuSheet = spreadsheet.getSheetByName('Kartu_Stok');
  const inboundSheet = spreadsheet.getSheetByName('Inbound_Log');

  assert.equal(first.status, 'PUTAWAY_COMPLETED');
  assert.equal(Number(stockSheet.rows[1][4]), 10, 'Stok_Aktif bertambah dari karantina');
  assert.equal(Number(stockSheet.rows[1][5]), 0, 'Stok_Karantina berkurang jadi 0');
  assert.equal(inboundSheet.rows[1][9], 'PUTAWAY_COMPLETED');
  assert.equal(kartuSheet.rows.length, 2, 'hanya 1 baris mutasi INBOUND');
  assert.equal(kartuSheet.rows[1][3], 'IN-RCV-2');
  assert.equal(kartuSheet.rows[1][4], 'INBOUND');
  assert.equal(kartuSheet.rows[1][6], 10);

  // Panggil ulang (idempotent / upsert): tidak double-posting.
  const second = putaway(ctx);
  assert.equal(Number(stockSheet.rows[1][4]), 10, 'Stok_Aktif tidak double');
  assert.equal(Number(stockSheet.rows[1][5]), 0, 'Stok_Karantina tetap 0');
  assert.equal(kartuSheet.rows.length, 2, 'Kartu_Stok tidak bertambah');
  assert.equal(second.idempotent === true || second.upserted === true || second.alreadyProcessed === true || second.qtyDelta === 0, true);
});

test('transferAntarGudang memakai Stok_Aktif + Stok_Karantina (prioritas aktif dulu) dan menambah Stok_Aktif tujuan', function () {
  const harness = buildHarness({ files: ['InventoryService.gs', 'InboundService.gs'] });
  const source = harness.spreadsheet('EPIC');
  const target = harness.spreadsheet('GEA');

  addSheet(source, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['EPIC', 'SKU-T', 'Barang Transfer', 'RAK-A', '5', '10', '2026-12-01 08:00:00']
  ]);
  addSheet(source, 'Kartu_Stok', [KARTU_HEADERS]);
  addSheet(source, 'Transfer_Gudang', [[
    'ID_Transfer', 'Tanggal', 'Tipe', 'Gudang_Asal', 'Gudang_Tujuan', 'Kode_SKU', 'Nama_Barang', 'Qty', 'Status', 'Link_PDF'
  ]]);

  addSheet(target, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['GEA', 'SKU-T', 'Barang Transfer', 'RAK-B', '2', '0', '2026-12-01 08:00:00']
  ]);
  addSheet(target, 'Kartu_Stok', [KARTU_HEADERS]);
  addSheet(target, 'Transfer_Gudang', [[
    'ID_Transfer', 'Tanggal', 'Tipe', 'Gudang_Asal', 'Gudang_Tujuan', 'Kode_SKU', 'Nama_Barang', 'Qty', 'Status', 'Link_PDF'
  ]]);

  const result = harness.run('transferAntarGudang')({
    warehouse: 'EPIC',
    params: {
      targetWarehouse: 'GEA',
      kodeSku: 'SKU-T',
      qty: 12,
      pdfBase64: Buffer.from('%PDF-1.4 transfer').toString('base64'),
      pdfFileName: 'transfer.pdf'
    },
    session: { namaLengkap: 'Tester Transfer' }
  });

  assert.equal(result.sourceWarehouse, 'EPIC');
  assert.equal(result.targetWarehouse, 'GEA');
  assert.equal(Number(result.qty), 12);

  const sourceStock = source.getSheetByName('Stok_Gudang').rows[1];
  const targetStock = target.getSheetByName('Stok_Gudang').rows[1];
  assert.equal(Number(sourceStock[4]), 0, 'Stok_Aktif sumber dipotong dulu');
  assert.equal(Number(sourceStock[5]), 3, 'Sisa potong diambil dari Stok_Karantina sumber');
  assert.equal(Number(targetStock[4]), 14, 'Stok_Aktif tujuan bertambah penuh');
  assert.equal(Number(targetStock[5]), 0, 'Stok_Karantina tujuan tidak berubah');

  const sourceKartu = source.getSheetByName('Kartu_Stok').rows[1];
  const targetKartu = target.getSheetByName('Kartu_Stok').rows[1];
  assert.equal(sourceKartu[4], 'TRANSFER_OUT');
  assert.equal(targetKartu[4], 'TRANSFER_IN');
  assert.equal(Number(sourceKartu[7]), 12);
  assert.equal(Number(targetKartu[6]), 12);
});
