'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const BACKEND_DIR = path.join(__dirname, '..', 'backend-gas');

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
  return value instanceof Date ? new Date(value.getTime()) : value;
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
    this.sheet.assertWritable();
    this.sheet.setCell(this.row, this.column, value);
    this.sheet.writeCount++;
    this.sheet.setValueCalls.push([this.row, this.column, value]);
    return this;
  }

  getValue() {
    return cloneValue(this.sheet.getCell(this.row, this.column));
  }

  setValues(values) {
    this.sheet.assertWritable();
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

  setNumberFormat() {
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
    this.failAppend = false;
    this.failSetValue = false;
    this.failSetValues = false;
  }

  assertWritable() {
    if (this.failSetValue) throw new Error('Simulasi gagal setValue pada ' + this.name);
    if (this.failSetValues) throw new Error('Simulasi gagal setValues pada ' + this.name);
  }

  getLastRow() {
    for (let index = this.rows.length - 1; index >= 0; index--) {
      const row = this.rows[index] || [];
      if (row.some(function (value) { return value !== null && value !== undefined && String(value).trim() !== ''; })) {
        return index + 1;
      }
    }
    return 0;
  }

  getLastColumn() {
    return this.rows.reduce(function (max, row) {
      return Math.max(max, Array.isArray(row) ? row.length : 0);
    }, 0);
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
    if (this.failAppend) throw new Error('Simulasi gagal append pada ' + this.name);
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

  setFrozenRows() {}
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
    this.registry.tryLockCalls++;
    if (this.registry.failTryLock) return false;
    this.locked = true;
    this.registry.locked = true;
    return true;
  }

  waitLock() {
    this.registry.waitLockCalls++;
    this.locked = true;
    this.registry.locked = true;
    return this;
  }

  hasLock() {
    return this.locked;
  }

  releaseLock() {
    this.locked = false;
    this.registry.locked = false;
    this.registry.releaseLockCalls++;
  }
}

function fakeFolderState(registry, id) {
  if (!registry.folderStates) registry.folderStates = {};
  const key = String(id || '');
  if (!registry.folderStates[key]) registry.folderStates[key] = { files: [], folders: [] };
  return registry.folderStates[key];
}

function fakeIterator(items) {
  const arr = (items || []).slice();
  let index = 0;
  return {
    hasNext() { return index < arr.length; },
    next() { return arr[index++]; }
  };
}

class FakeFile {
  constructor(registry, name, folderId) {
    this.registry = registry;
    this.name = name || 'file.pdf';
    this.folderId = folderId || '';
    this.id = 'file-' + (++registry.fileSequence);
    this.sharing = null;
  }

  getUrl() {
    return 'https://drive.example/' + this.id;
  }

  getName() {
    return this.name;
  }

  setSharing(access, permission) {
    this.sharing = { access: access, permission: permission };
    this.registry.driveCalls.push({
      op: 'setSharing',
      locked: this.registry.locked,
      access: access,
      permission: permission,
      name: this.name,
      id: this.id
    });
  }

  makeCopy(name, folder) {
    this.registry.driveCalls.push({
      op: 'makeCopy',
      locked: this.registry.locked,
      name: name,
      folderId: folder && folder.id ? folder.id : ''
    });
    return new FakeFile(this.registry, name || this.name, folder && folder.id ? folder.id : '');
  }
}

class FakeFolder {
  constructor(registry, id, name) {
    this.registry = registry;
    this.id = id;
    this.name = name || '';
  }

  createFile(blob) {
    this.registry.driveCalls.push({
      op: 'createFile',
      locked: this.registry.locked,
      name: blob && blob.name ? blob.name : ''
    });
    const file = new FakeFile(this.registry, blob && blob.name ? blob.name : 'file.pdf', this.id);
    file.content = blob && blob.content !== undefined ? blob.content : (blob && blob.bytes);
    file.mimeType = blob && (blob.mimeType || blob.type);
    fakeFolderState(this.registry, this.id).files.push(file);
    return file;
  }

  getFoldersByName(name) {
    const state = fakeFolderState(this.registry, this.id);
    return fakeIterator(state.folders.filter(function (folder) { return folder.name === name; }));
  }

  createFolder(name) {
    this.registry.folderSequence = (this.registry.folderSequence || 0) + 1;
    const folder = new FakeFolder(this.registry, 'folder-' + this.registry.folderSequence, name);
    fakeFolderState(this.registry, this.id).folders.push(folder);
    this.registry.driveCalls.push({
      op: 'createFolder',
      locked: this.registry.locked,
      name: name,
      folderId: this.id
    });
    return folder;
  }

  getFilesByName(name) {
    const state = fakeFolderState(this.registry, this.id);
    return fakeIterator(state.files.filter(function (file) { return file.name === name; }));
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

function buildHarness(options) {
  const settings = options || {};
  const files = settings.files || [
    'Config.gs', 'InventoryService.gs', 'UserService.gs', 'AuthService.gs', 'Code.gs'
  ];
  const registry = {
    spreadsheets: {},
    properties: {},
    locked: false,
    failTryLock: false,
    tryLockCalls: 0,
    waitLockCalls: 0,
    releaseLockCalls: 0,
    getScriptLockCalls: 0,
    driveCalls: [],
    fileSequence: 0
  };

  const sandbox = {
    console: console,
    Utilities: {
      formatDate: formatDateInTimeZone,
      getUuid: function () { return 'uuid-' + Math.random().toString(16).slice(2); },
      sleep: function () {},
      base64Decode: function (value) { return Buffer.from(String(value || ''), 'base64'); },
      newBlob: function (bytes, type, name) {
        const blob = { bytes: bytes, type: type, name: name, content: bytes, mimeType: type };
        blob.setName = function (nextName) { blob.name = nextName; return blob; };
        blob.getAs = function (targetMime) {
          const converted = { bytes: blob.bytes, type: targetMime, name: blob.name, content: blob.content, mimeType: targetMime };
          converted.setName = function (nextName) { converted.name = nextName; return converted; };
          converted.getAs = function () { return converted; };
          return converted;
        };
        return blob;
      }
    },
    SpreadsheetApp: {
      openById: function (id) {
        if (!registry.spreadsheets[id]) throw new Error('Spreadsheet tidak ditemukan: ' + id);
        return registry.spreadsheets[id];
      },
      getActiveSpreadsheet: function () {
        const keys = Object.keys(registry.spreadsheets);
        return keys.length ? registry.spreadsheets[keys[0]] : null;
      },
      flush: function () { registry.flushCalls = (registry.flushCalls || 0) + 1; }
    },
    LockService: {
      getScriptLock: function () {
        registry.getScriptLockCalls++;
        return new FakeLock(registry);
      }
    },
    PropertiesService: {
      getScriptProperties: function () {
        return {
          getProperty: function (key) { return Object.prototype.hasOwnProperty.call(registry.properties, key) ? registry.properties[key] : null; },
          setProperty: function (key, value) { registry.properties[key] = String(value); },
          deleteProperty: function (key) { delete registry.properties[key]; }
        };
      },
      getUserProperties: function () {
        return {
          getProperty: function () { return null; },
          setProperty: function () {},
          deleteProperty: function () {}
        };
      }
    },
    Session: {
      getActiveUser: function () { return { getEmail: function () { return 'tester@example.com'; } }; },
      getScriptTimeZone: function () { return 'Asia/Makassar'; }
    },
    DriveApp: {
      Access: { ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' },
      Permission: { VIEW: 'VIEW' },
      getFolderById: function (id) { return new FakeFolder(registry, id); },
      getFoldersByName: function (name) {
        const state = fakeFolderState(registry, '');
        return fakeIterator(state.folders.filter(function (folder) { return folder.name === name; }));
      },
      createFolder: function (name) {
        return new FakeFolder(registry, '', '').createFolder(name);
      },
      getFileById: function (id) {
        const states = registry.folderStates || {};
        const all = Object.keys(states).reduce(function (acc, key) { return acc.concat(states[key].files); }, []);
        const found = all.find(function (file) { return file.id === id; });
        if (!found) throw new Error('File Drive tidak ditemukan: ' + id);
        return found;
      }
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
      createTextOutput: function (text) {
        return { text: text, setMimeType: function () { return this; }, getContent: function () { return text; } };
      }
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

  files.filter(function (file) { return file !== 'Config.gs'; }).forEach(load);

  function resetRequestCache() {
    try {
      vm.runInContext('if (typeof resetRequestCaches_ === "function") resetRequestCaches_();', context);
    } catch (ignored) {}
  }

  return {
    context: context,
    config: config,
    registry: registry,
    // Setiap pemanggilan fungsi yang diambil dari run() disimulasikan sebagai
    // satu request GAS baru: konteks global memang dibuat ulang oleh Apps
    // Script, sehingga cache per-request juga harus kosong di awal request.
    reset: resetRequestCache,
    run: function (expression) {
      resetRequestCache();
      const value = vm.runInContext(expression, context);

      if (typeof value !== 'function' || value.__harnessRequestWrapped) return value;

      const wrapped = function () {
        resetRequestCache();
        return value.apply(this, arguments);
      };
      wrapped.__harnessRequestWrapped = true;
      wrapped.__original = value;
      return wrapped;
    },
    spreadsheet: function (code) { return registry.spreadsheets[config.WAREHOUSES[code].sheetId]; },
    addSheet: addSheet,
    setProperty: function (key, value) { registry.properties[key] = String(value); }
  };
}

module.exports = {
  buildHarness: buildHarness,
  addSheet: addSheet,
  formatDateInTimeZone: formatDateInTimeZone
};
