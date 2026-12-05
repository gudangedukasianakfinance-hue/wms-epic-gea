'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const BACKEND_DIR = path.join(__dirname, '..', 'backend-gas');
const GAS_FILES = ['Config.gs', 'InventoryService.gs', 'OpnameService.gs'];

function plain(value) {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function formatDateInTimeZone(date, timeZone, pattern) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone || 'Asia/Makassar',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(date);
  const map = {};
  parts.forEach(function (part) { map[part.type] = part.value; });
  if (map.hour === '24') map.hour = '00';

  return String(pattern || 'yyyy-MM-dd')
    .replace(/yyyy/g, map.year)
    .replace(/MM/g, map.month)
    .replace(/dd/g, map.day)
    .replace(/HH/g, map.hour)
    .replace(/mm/g, map.minute)
    .replace(/ss/g, map.second);
}

function cloneValue(value) {
  if (value instanceof Date) return new Date(value.getTime());
  return value;
}

class FakeRange {
  constructor(sheet, row, column, numRows, numColumns) {
    this.sheet = sheet;
    this.row = row;
    this.column = column;
    this.numRows = numRows || 1;
    this.numColumns = numColumns || 1;
  }

  getValues() {
    const result = [];
    for (let r = 0; r < this.numRows; r++) {
      const rowValues = [];
      for (let c = 0; c < this.numColumns; c++) {
        rowValues.push(cloneValue(this.sheet.getCell(this.row + r, this.column + c)));
      }
      result.push(rowValues);
    }
    return result;
  }

  getDisplayValues() {
    return this.getValues().map(function (row) {
      return row.map(function (value) {
        if (value instanceof Date) return formatDateInTimeZone(value, 'Asia/Makassar', 'yyyy-MM-dd HH:mm:ss');
        return value === null || value === undefined ? '' : String(value);
      });
    });
  }

  setValue(value) {
    this.sheet.setCell(this.row, this.column, value);
    this.sheet.writeCount++;
    this.sheet.setValueCalls.push([this.row, this.column, value]);
    return this;
  }

  getValue() {
    return cloneValue(this.sheet.getCell(this.row, this.column));
  }

  setValues(values) {
    for (let r = 0; r < values.length; r++) {
      for (let c = 0; c < this.numColumns; c++) {
        this.sheet.setCell(this.row + r, this.column + c, values[r] ? values[r][c] : '');
      }
    }
    this.sheet.writeCount++;
    this.sheet.setValuesCalls.push({
      row: this.row,
      column: this.column,
      numRows: values.length,
      numColumns: this.numColumns
    });
    return this;
  }
}

class FakeSheet {
  constructor(name) {
    this.name = name;
    this.rows = [];
    this.writeCount = 0;
    this.setValueCalls = [];
    this.setValuesCalls = [];
    this.deleteRowCalls = [];
    this.deleteRowsCalls = [];
    this.frozenRows = 0;
  }

  getLastRow() {
    for (let index = this.rows.length - 1; index >= 0; index--) {
      const row = this.rows[index] || [];
      const hasValue = row.some(function (value) {
        return value !== null && value !== undefined && String(value).trim() !== '';
      });
      if (hasValue) return index + 1;
    }
    return 0;
  }

  getLastColumn() {
    let max = 0;
    this.rows.forEach(function (row) {
      const length = Array.isArray(row) ? row.length : 0;
      if (length > max) max = length;
    });
    return max;
  }

  getCell(row, column) {
    const rowValues = this.rows[row - 1];
    if (!rowValues) return '';
    return rowValues[column - 1] === undefined ? '' : rowValues[column - 1];
  }

  setCell(row, column, value) {
    while (this.rows.length < row) this.rows.push([]);
    const rowValues = this.rows[row - 1];
    while (rowValues.length < column) rowValues.push('');
    rowValues[column - 1] = value;
  }

  getRange(row, column, numRows, numColumns) {
    return new FakeRange(this, row, column, numRows, numColumns);
  }

  appendRow(values) {
    const targetRow = this.getLastRow() + 1;
    values.forEach(function (value, index) {
      this.setCell(targetRow, index + 1, value);
    }, this);
    this.writeCount++;
    this.setValuesCalls.push({
      row: targetRow,
      column: 1,
      numRows: 1,
      numColumns: values.length,
      append: true
    });
  }

  deleteRow(rowNumber) {
    this.rows.splice(rowNumber - 1, 1);
    this.writeCount++;
    this.deleteRowCalls.push(rowNumber);
  }

  deleteRows(rowNumber, count) {
    this.rows.splice(rowNumber - 1, count);
    this.writeCount++;
    this.deleteRowsCalls.push([rowNumber, count]);
  }

  setFrozenRows(count) {
    this.frozenRows = count;
  }
}

class FakeSpreadsheet {
  constructor(id) {
    this.id = id;
    this.sheets = {};
  }

  getSheetByName(name) {
    return this.sheets[name] || null;
  }

  insertSheet(name) {
    const sheet = new FakeSheet(name);
    this.sheets[name] = sheet;
    return sheet;
  }
}

class FakeLock {
  constructor(registry) {
    this.registry = registry;
    this.locked = false;
  }

  tryLock() {
    this.locked = true;
    this.registry.tryLockCalls++;
    return true;
  }

  waitLock() {
    this.locked = true;
    this.registry.waitLockCalls++;
    return this;
  }

  hasLock() {
    return this.locked;
  }

  releaseLock() {
    this.locked = false;
    this.registry.releaseLockCalls++;
  }
}

function addSheet(spreadsheet, name, rows) {
  const sheet = spreadsheet.insertSheet(name);
  sheet.rows = (rows || []).map(function (row) { return row.slice(); });
  sheet.writeCount = 0;
  sheet.setValueCalls = [];
  sheet.setValuesCalls = [];
  sheet.deleteRowCalls = [];
  sheet.deleteRowsCalls = [];
  return sheet;
}

function buildSandbox() {
  const registry = {
    spreadsheets: {},
    tryLockCalls: 0,
    waitLockCalls: 0,
    releaseLockCalls: 0,
    getScriptLockCalls: 0
  };

  const sandbox = {
    console: console,
    Utilities: {
      formatDate: formatDateInTimeZone,
      getUuid: function () { return 'uuid-' + Math.random().toString(16).slice(2); },
      sleep: function () {}
    },
    SpreadsheetApp: {
      openById: function (id) {
        if (!registry.spreadsheets[id]) throw new Error('Spreadsheet tidak ditemukan: ' + id);
        return registry.spreadsheets[id];
      },
      getActiveSpreadsheet: function () {
        const keys = Object.keys(registry.spreadsheets);
        return keys.length ? registry.spreadsheets[keys[0]] : null;
      }
    },
    LockService: {
      getScriptLock: function () {
        registry.getScriptLockCalls++;
        return new FakeLock(registry);
      }
    },
    PropertiesService: {
      getScriptProperties: function () {
        return { getProperty: function () { return null; }, setProperty: function () {}, deleteProperty: function () {} };
      },
      getUserProperties: function () {
        return { getProperty: function () { return null; }, setProperty: function () {}, deleteProperty: function () {} };
      }
    },
    Session: {
      getActiveUser: function () { return { getEmail: function () { return 'tester@example.com'; } }; },
      getScriptTimeZone: function () { return 'Asia/Makassar'; }
    },
    DriveApp: {
      getFolderById: function () { throw new Error('DriveApp tidak tersedia pada unit test.'); }
    },
    CacheService: {
      getScriptCache: function () {
        return { get: function () { return null; }, put: function () {}, remove: function () {} };
      }
    },
    HtmlService: {
      createHtmlOutput: function () { return { setTitle: function () { return this; }, getContent: function () { return ''; } }; },
      createTemplateFromFile: function () { throw new Error('HtmlService tidak tersedia pada unit test.'); }
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: function (text) { return { text: text, setMimeType: function () { return this; }, getContent: function () { return text; } }; }
    }
  };

  const context = vm.createContext(sandbox);

  function load(fileName) {
    const source = fs.readFileSync(path.join(BACKEND_DIR, fileName), 'utf8');
    vm.runInContext(source, context, { filename: fileName });
  }

  load('Config.gs');
  const config = vm.runInContext('CONFIG', context);

  Object.keys(config.WAREHOUSES).forEach(function (code) {
    registry.spreadsheets[config.WAREHOUSES[code].sheetId] = new FakeSpreadsheet(config.WAREHOUSES[code].sheetId);
  });

  load('InventoryService.gs');
  load('OpnameService.gs');

  return {
    context: context,
    config: config,
    registry: registry,
    run: function (expression) { return vm.runInContext(expression, context); },
    spreadsheet: function (code) { return registry.spreadsheets[config.WAREHOUSES[code].sheetId]; }
  };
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

const OUTBOUND_HEADERS = [
  'ID_Outbound', 'Kode_SKU', 'Status_Kirim', 'Qty', 'Qty_Pick', 'Qty_Order',
  'Tanggal', 'Tanggal_Pick', 'Tanggal_Dispatch', 'Updated_At', 'Tanggal_Order',
  'No_DO', 'Tujuan_Customer', 'Nama_Barang', 'PIC'
];

const REKAP_HEADERS = [
  'ID_Sesi_SO', 'Entitas', 'Jenis_SO', 'Periode_SO', 'Tanggal_SO',
  'Total_SKU_Dihitung', 'Total_SKU_Sesuai', 'Total_SKU_Selisih',
  'Total_Qty_Sistem', 'Total_Qty_Fisik', 'Total_Selisih_Plus',
  'Total_Selisih_Minus', 'Akurasi_Persen', 'Status_Sesi', 'PIC_Hitung',
  'Approved_By', 'Updated_At', 'Detail_JSON'
];

function setupWarehouse(harness, options) {
  const config = options || {};
  const spreadsheet = harness.spreadsheet('EPIC');

  addSheet(spreadsheet, 'Stok_Gudang', [STOCK_HEADERS].concat(config.stockRows || []));
  addSheet(spreadsheet, 'Stock_Opname', [OPNAME_HEADERS].concat(config.opnameRows || []));
  addSheet(spreadsheet, 'Kartu_Stok', [KARTU_HEADERS].concat(config.kartuRows || []));
  addSheet(spreadsheet, 'Outbound_Log', [OUTBOUND_HEADERS].concat(config.outboundRows || []));
  addSheet(spreadsheet, 'Inbound_Log', [['ID_Inbound', 'Kode_SKU', 'Qty_Karantina', 'Status_Inbound']]);

  return spreadsheet;
}

function setupMaster(harness, options) {
  const config = options || {};
  const master = harness.spreadsheet('MASTER');
  addSheet(master, 'Master_Barang', [
    ['Kode_SKU', 'Nama_Barang'],
    ['SKU-A', 'Barang A'],
    ['SKU-B', 'Barang B']
  ]);
  addSheet(master, 'Rekap_SO_Master', [REKAP_HEADERS].concat(config.rekapRows || []));
  return master;
}

function snapshot(sheet) {
  return plain(sheet.rows);
}

test('getInventoryStock bersifat pure read-only dan tidak memanggil reconciler', function () {
  const harness = buildSandbox();
  const spreadsheet = setupWarehouse(harness, {
    stockRows: [
      ['EPIC', 'SKU-B', 'Barang B', 'RAK-B', '5', '0', '2026-12-01 08:00:00'],
      ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '10', '2', '2026-12-01 08:00:00']
    ]
  });

  const stockSheet = spreadsheet.getSheetByName('Stok_Gudang');
  const before = snapshot(stockSheet);
  const writesBefore = stockSheet.writeCount;

  const result = harness.run('getInventoryStock')({ warehouse: 'EPIC', params: {} });

  assert.equal(result.total, 2);
  assert.deepEqual(plain(result.items.map(function (item) { return item.Kode_SKU; })), ['SKU-A', 'SKU-B']);
  assert.equal(stockSheet.writeCount, writesBefore, 'Pembacaan stok tidak boleh menulis sel');
  assert.deepEqual(snapshot(stockSheet), before, 'Isi Stok_Gudang harus identik setelah pembacaan');
  assert.equal(typeof harness.run('reconcileInventoryMaster_'), 'function');
  assert.equal(typeof harness.run('rebuildInventoryFromSourceLogs'), 'function');
});

test('getSoDashboardSummary bersifat pure read-only dari Rekap_SO_Master', function () {
  const harness = buildSandbox();
  setupWarehouse(harness, {
    stockRows: [['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '10', '0', '2026-12-01 08:00:00']],
    opnameRows: [[
      'SO-M-20261201-001-001', '2026-12-01', 'SKU-A', 'Barang A',
      '10', '9', '-1', 'PENDING_APPROVAL', '', ''
    ]]
  });
  const master = setupMaster(harness, {
    rekapRows: [[
      'SO-M-20261201-001', 'EPIC', 'MINGGUAN', '2026-12', '2026-12-01',
      '1', '0', '1', '10', '9', '0', '1', '0', 'PENDING_APPROVAL',
      'Supervisor', '', '2026-12-01 09:00:00', '[]'
    ]]
  });

  const rekapSheet = master.getSheetByName('Rekap_SO_Master');
  const before = snapshot(rekapSheet);
  const writesBefore = rekapSheet.writeCount;

  const result = harness.run('getSoDashboardSummary')({ params: {} });

  assert.equal(result.total, 1);
  assert.equal(result.items[0].ID_Sesi_SO, 'SO-M-20261201-001');
  assert.equal(rekapSheet.writeCount, writesBefore, 'Dashboard summary tidak boleh menyinkronkan rekap');
  assert.deepEqual(snapshot(rekapSheet), before, 'Rekap_SO_Master harus identik setelah pembacaan');
});

test('decideSoDashboardSession memproses multi-item dalam satu lock dan satu batch', function () {
  const harness = buildSandbox();
  const spreadsheet = setupWarehouse(harness, {
    stockRows: [
      ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '10', '0', '2026-12-01 08:00:00'],
      ['EPIC', 'SKU-B', 'Barang B', 'RAK-B', '20', '0', '2026-12-01 08:00:00']
    ],
    opnameRows: [
      ['SO-M-20261201-001-001', '2026-12-01', 'SKU-A', 'Barang A', '10', '7', '-3', 'PENDING_APPROVAL', '', ''],
      ['SO-M-20261201-001-002', '2026-12-01', 'SKU-B', 'Barang B', '20', '25', '5', 'PENDING_APPROVAL', '', '']
    ]
  });
  const master = setupMaster(harness);

  const stockSheet = spreadsheet.getSheetByName('Stok_Gudang');
  const opnameSheet = spreadsheet.getSheetByName('Stock_Opname');
  const kartuSheet = spreadsheet.getSheetByName('Kartu_Stok');
  const rekapSheet = master.getSheetByName('Rekap_SO_Master');

  const result = harness.run('decideSoDashboardSession')({
    params: { entitas: 'EPIC', idSesiSo: 'SO-M-20261201-001', decision: 'APPROVED' },
    session: { namaLengkap: 'Supervisor Test' }
  });

  assert.equal(result.processedCount, 2);
  assert.deepEqual(plain(Object.keys(result).sort()), ['decision', 'entitas', 'idSesiSo', 'processedCount']);

  const stockRecords = harness.run('readSheetRecords_')(spreadsheet, 'Stok_Gudang').rows;
  const stockBySku = {};
  stockRecords.forEach(function (row) { stockBySku[row.record.Kode_SKU] = row.record; });
  assert.equal(Number(stockBySku['SKU-A'].Stok_Aktif), 7);
  assert.equal(Number(stockBySku['SKU-B'].Stok_Aktif), 25);

  const opnameRecords = harness.run('readSheetRecords_')(spreadsheet, 'Stock_Opname').rows;
  assert.equal(opnameRecords.length, 2);
  opnameRecords.forEach(function (row) {
    assert.equal(row.record.Status_SO, 'APPROVED');
    assert.equal(row.record.Approved_By, 'Supervisor Test');
    assert.ok(row.record.Tgl_Adjustment);
  });
  assert.equal(Number(opnameRecords[0].record.Stok_Fisik), 7);
  assert.equal(Number(opnameRecords[0].record.Selisih), -3);
  assert.equal(Number(opnameRecords[1].record.Stok_Fisik), 25);
  assert.equal(Number(opnameRecords[1].record.Selisih), 5);

  const kartuRecords = harness.run('readSheetRecords_')(spreadsheet, 'Kartu_Stok').rows;
  assert.equal(kartuRecords.length, 2);
  kartuRecords.forEach(function (row) { assert.equal(row.record.Jenis_Transaksi, 'ADJUSTMENT_SO'); });
  assert.equal(Number(kartuRecords[0].record.Qty_Keluar), 3);
  assert.equal(Number(kartuRecords[1].record.Qty_Masuk), 5);

  const rekapRecords = harness.run('readSheetRecords_')(master, 'Rekap_SO_Master').rows;
  assert.equal(rekapRecords.length, 1);
  assert.equal(rekapRecords[0].record.ID_Sesi_SO, 'SO-M-20261201-001');
  assert.equal(rekapRecords[0].record.Entitas, 'EPIC');
  assert.equal(rekapRecords[0].record.Status_Sesi, 'APPROVED');
  assert.equal(Number(rekapRecords[0].record.Total_SKU_Dihitung), 2);
  assert.equal(Number(rekapRecords[0].record.Total_SKU_Sesuai), 1);
  assert.equal(Number(rekapRecords[0].record.Total_SKU_Selisih), 1);

  assert.equal(harness.registry.getScriptLockCalls, 1, 'Satu sesi harus memakai satu script lock');
  assert.equal(harness.registry.tryLockCalls, 1, 'Lock harus diambil sekali');
  assert.equal(harness.registry.releaseLockCalls, 1, 'Lock harus dilepas sekali');

  assert.equal(opnameSheet.setValueCalls.length, 0, 'Update SO harus batch, bukan setValue per sel');
  assert.ok(opnameSheet.setValuesCalls.length >= 1, 'Update SO harus memakai setValues');
  assert.equal(stockSheet.setValueCalls.length, 0, 'Update stok harus batch, bukan setValue per sel');
  assert.ok(stockSheet.setValuesCalls.length >= 1, 'Update stok harus memakai setValues');
  assert.equal(kartuSheet.setValueCalls.length, 0, 'Kartu stok harus batch, bukan setValue per sel');
  assert.ok(kartuSheet.setValuesCalls.length >= 1, 'Kartu stok harus memakai setValues');
});

test('decideSoDashboardSession menolak sesi tanpa mengubah stok', function () {
  const harness = buildSandbox();
  const spreadsheet = setupWarehouse(harness, {
    stockRows: [['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '10', '0', '2026-12-01 08:00:00']],
    opnameRows: [
      ['SO-M-20261201-001-001', '2026-12-01', 'SKU-A', 'Barang A', '10', '9', '-1', 'PENDING_APPROVAL', '', '']
    ]
  });
  setupMaster(harness);

  const stockSheet = spreadsheet.getSheetByName('Stok_Gudang');
  const before = snapshot(stockSheet);

  const result = harness.run('decideSoDashboardSession')({
    params: { entitas: 'EPIC', idSesiSo: 'SO-M-20261201-001', decision: 'REJECTED' },
    session: { namaLengkap: 'Supervisor Test' }
  });

  assert.equal(result.processedCount, 1);
  assert.deepEqual(snapshot(stockSheet), before, 'Reject tidak boleh mengubah Stok_Gudang');
  const opnameRecords = harness.run('readSheetRecords_')(spreadsheet, 'Stock_Opname').rows;
  assert.equal(opnameRecords[0].record.Status_SO, 'REJECTED');
  assert.equal(opnameRecords[0].record.Selisih, '-1');
  assert.equal(opnameRecords[0].record.Tgl_Adjustment !== '', true);
  assert.equal(harness.registry.getScriptLockCalls, 1);
});

test('deleteSheetRows_ mengelompokkan baris kontigu menjadi batch deleteRows', function () {
  const harness = buildSandbox();
  const spreadsheet = harness.spreadsheet('EPIC');
  const rows = [['Header']];
  for (let i = 1; i <= 10; i++) rows.push(['Baris ' + i]);
  const sheet = addSheet(spreadsheet, 'Hapus', rows);

  const removed = harness.run('deleteSheetRows_')({ sheet: sheet }, [3, 4, 5, 8, 8]);

  assert.equal(removed, 4);
  assert.equal(sheet.deleteRowCalls.length, 0, 'Tidak boleh memakai deleteRow satu per satu');
  assert.deepEqual(sheet.deleteRowsCalls, [[8, 1], [3, 3]], 'Blok dihapus dari bawah ke atas');
  assert.deepEqual(plain(sheet.rows.map(function (row) { return row[0]; })), [
    'Header', 'Baris 1', 'Baris 5', 'Baris 6', 'Baris 8', 'Baris 9', 'Baris 10'
  ]);
});
