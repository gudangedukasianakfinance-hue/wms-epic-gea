/**
 * Config.gs
 * ---------------------------------------------------------------------------
 * Konfigurasi terpusat WMS Terpadu CV EPIC & PT GEA.
 *
 * Seluruh ID di bawah adalah ID murni (tanpa URL) sesuai Bagian 3 SPEC_WMS.md.
 * File ini sengaja tidak melakukan I/O saat dimuat. Pembacaan spreadsheet baru
 * dilakukan ketika helper dipanggil agar tidak memicu otorisasi di luar request.
 */

const CONFIG = {
  TIMEZONE: 'Asia/Makassar',
  ROLES: ['STAFF', 'SUPERVISOR', 'HOD', 'FINANCE'],

  WAREHOUSES: {
    EPIC: {
      sheetId: '17zHiD04zMGpwGlksFtjPoUAj2TpYxzNKICyfr3DwvOE',
      folderDriveId: '19iuHEg9BavixRjy1AdRdPW8PJgjHRR9r',
      name: 'Gudang CV EPIC'
    },
    GEA: {
      sheetId: '1Sq4h_Vl2IqcRB285OIYRUWdjELLmmLP4Q5L8c0dM9LY',
      folderDriveId: '1aaZRrIRkGElJIQvl1BxhtvBZJWA0_fTl',
      name: 'Gudang PT GEA'
    },
    MASTER: {
      sheetId: '1T5NZhDndE_Cdr6TX5eijTV3cpkjh8QJ7O9rmzeY5nPs'
    }
  },

  TABS: {
    // Tab pada DB_CV_EPIC & DB_PT_GEA
    INBOUND_LOG: 'Inbound_Log',
    OUTBOUND_LOG: 'Outbound_Log',
    TRANSFER_GUDANG: 'Transfer_Gudang',
    STOK_GUDANG: 'Stok_Gudang',
    KARTU_STOK: 'Kartu_Stok',
    STOCK_OPNAME: 'Stock_Opname',
    PENGAJUAN_ORDER: 'Pengajuan_Order',

    // Tab pada DB_MASTER
    MASTER_BARANG: 'Master_Barang',
    DAFTAR_PENGGUNA: 'Daftar_Pengguna',
    MASTER_OUTLET: 'Master_Outlet',
    HR_WATCHLIST_CABANG: 'HR_Watchlist_Cabang',
    REKAP_SO_MASTER: 'Rekap_SO_Master',
    MASTER_HPP: 'Master_HPP',

    // Tab HPP pada DB_CV_EPIC & DB_PT_GEA
    HPP_LAYER: 'HPP_Layer',
    HPP_MUTASI: 'HPP_Mutasi'
  }
};

/**
 * Header tetap tab Master_HPP (DB_MASTER). Jangan mengubah urutan/nama tanpa
 * migrasi data, karena seluruh perhitungan HPP membaca kolom berdasarkan nama.
 */
const MASTER_HPP_HEADERS = [
  'Entitas',
  'Kode_SKU',
  'Nama_Barang',
  'Kategori',
  'Satuan',
  'Harga_HPP_FIFO',
  'Harga_HPP_Rata2',
  'Harga_HPP_Override',
  'Pakai_Override',
  'Harga_HPP_Aktif',
  'Qty_Layer_Aktif',
  'Qty_Layer_Karantina',
  'Nilai_Persediaan',
  'Metode',
  'Sumber',
  'Status',
  'Berlaku_Mulai',
  'Updated_At',
  'Updated_By',
  'Catatan'
];

/**
 * Header tetap tab HPP_Layer pada masing-masing spreadsheet entitas.
 * Layer bersifat per gudang (EPIC/GEA) agar tidak ada kontensi tulis DB_MASTER.
 */
const HPP_LAYER_HEADERS = [
  'ID_Layer',
  'Layer_Key',
  'Entitas',
  'Kode_SKU',
  'Tanggal_Masuk',
  'Referensi_ID',
  'Jenis_Sumber',
  'Status_Stok',
  'Qty_Masuk',
  'Qty_Sisa',
  'Harga_HPP',
  'Nilai_Sisa',
  'Updated_At'
];

/**
 * Header tetap ledger konsumsi/rollback layer HPP.
 */
const HPP_MUTASI_HEADERS = [
  'ID_HPP_Mutasi',
  'Tanggal',
  'Entitas',
  'Kode_SKU',
  'Jenis_Transaksi',
  'Referensi_ID',
  'Qty',
  'Total_Nilai',
  'Detail_Layer_JSON',
  'PIC'
];

const OPERATIONAL_WAREHOUSE_CODES = ['EPIC', 'GEA'];

/**
 * Status inbound yang dianggap final/valid untuk pembukuan stok dan karantina.
 * Dipakai bersama oleh InboundService dan InventoryService agar tidak ada
 * whitelist lokal yang berbeda (PENDING sengaja tidak termasuk).
 */
const COMPLETED_INBOUND_STATUSES = [
  'PUTAWAY_COMPLETED', 'QC_COMPLETED', 'RECEIVED', 'COMPLETED'
];

/**
 * Kelompok status Outbound yang dipakai bersama oleh OutboundService dan
 * InventoryService. Nilai selalu dinormalisasi ke huruf besar.
 */
const OUTBOUND_STATUS_GROUPS = {
  PENDING: ['DRAFT', 'PENDING', 'PENDING_PICKING', 'PENDING_PICK', 'WAITING', 'NEW'],
  PICK: ['PICK', 'PICKING', 'PICKED'],
  PACKING: ['PACKING', 'PACKED'],
  CHECKING: ['CHECKING', 'CHECKED'],
  DISPATCH: ['DISPATCH', 'DISPATCHED', 'SHIPPED'],
  DELIVERED: ['DELIVERED', 'COMPLETED', 'TERKIRIM'],
  CANCELLED: ['CANCEL', 'CANCELLED', 'VOID', 'BATAL', 'DIBATALKAN'],
  STOCK_OUT: [
    'PICK', 'PICKING', 'PICKED',
    'PACKING', 'PACKED',
    'CHECKING', 'CHECKED',
    'DISPATCH', 'DISPATCHED', 'SHIPPED',
    'DELIVERED', 'COMPLETED', 'TERKIRIM'
  ]
};

/**
 * Cache memori tingkat eksekusi (per-request).
 *
 * Google Apps Script membuat konteks global baru untuk setiap eksekusi request,
 * sehingga cache ini tidak terbawa ke request berikutnya. Objek Spreadsheet
 * dibuka maksimal sekali per ID dan peta nama Master_Barang dibangun sekali
 * pada pemanggilan resolveItemName_() pertama.
 */
const REQUEST_CACHE_ = {
  spreadsheets: {},
  sheetRecords: {},
  masterItemNames: null,
  masterBarangMap: null,
  hrOutletUniverse: null
};

/**
 * Cache identitas spreadsheet untuk kunci cache konten tab.
 * Google Apps Script asli menyediakan Spreadsheet.getId(); harness unit test
 * memakai properti `id`. Bila keduanya tidak ada, identitas objek dipakai agar
 * dua spreadsheet dengan nama tab sama tidak saling menimpa cache.
 */
const SPREADSHEET_CACHE_IDS_ = typeof WeakMap === 'function' ? new WeakMap() : null;
let SPREADSHEET_CACHE_SEQ_ = 0;

/**
 * Cache pemetaan objek records -> kunci cache. Dipakai agar invalidasi bisa
 * dilakukan hanya dengan memegang objek records (tanpa membaca ulang sheet).
 */
const SHEET_RECORDS_CACHE_KEYS_ = typeof WeakMap === 'function' ? new WeakMap() : null;

/**
 * Mengosongkan cache request. Dipakai router di awal request dan unit test
 * yang mengganti isi SpreadsheetApp.openById() di antara skenario.
 */
function resetRequestCaches_() {
  REQUEST_CACHE_.spreadsheets = {};
  REQUEST_CACHE_.sheetRecords = {};
  REQUEST_CACHE_.masterItemNames = null;
  REQUEST_CACHE_.masterBarangMap = null;
  REQUEST_CACHE_.hrOutletUniverse = null;
}

/**
 * Identitas spreadsheet yang stabil dalam satu eksekusi.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet sumber.
 * @return {string} ID atau identitas objek.
 */
function spreadsheetCacheId_(spreadsheet) {
  if (!spreadsheet) return 'no-spreadsheet';

  try {
    if (typeof spreadsheet.getId === 'function') {
      const id = spreadsheet.getId();
      if (id) return String(id);
    }
  } catch (error) {
    // Lanjut ke fallback.
  }

  if (spreadsheet.id) return String(spreadsheet.id);

  if (SPREADSHEET_CACHE_IDS_ && typeof spreadsheet === 'object') {
    let id = SPREADSHEET_CACHE_IDS_.get(spreadsheet);
    if (!id) {
      SPREADSHEET_CACHE_SEQ_++;
      id = 'spreadsheet-' + SPREADSHEET_CACHE_SEQ_;
      SPREADSHEET_CACHE_IDS_.set(spreadsheet, id);
    }
    return id;
  }

  return 'unknown-spreadsheet';
}

/**
 * Kunci cache konten tab: spreadsheetId + '|' + sheetName.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet sumber.
 * @param {string} sheetName Nama tab.
 * @return {string} Kunci cache.
 */
function sheetRecordsCacheKey_(spreadsheet, sheetName) {
  return spreadsheetCacheId_(spreadsheet) + '|' + String(sheetName || '');
}

/**
 * Menghapus cache konten satu tab agar pembacaan berikutnya selalu segar.
 * Menerima objek records hasil readSheetRecords_ maupun objek Sheet langsung.
 *
 * @param {Object|Sheet} source Records atau Sheet yang baru ditulis.
 */
function invalidateSheetRecordsCache_(source) {
  const cache = REQUEST_CACHE_.sheetRecords;

  if (!cache) return;

  if (!source) {
    REQUEST_CACHE_.sheetRecords = {};
    REQUEST_CACHE_.masterBarangMap = null;
    return;
  }

  const isRecords = source.rows !== undefined && source.sheet !== undefined;
  const records = isRecords ? source : null;
  const sheet = records ? records.sheet : (typeof source.getRange === 'function' ? source : null);
  let sheetName = records ? records.sheetName : '';

  if (!sheetName && sheet && typeof sheet.getName === 'function') {
    try { sheetName = sheet.getName(); } catch (error) { sheetName = ''; }
  }

  if (records && SHEET_RECORDS_CACHE_KEYS_ && SHEET_RECORDS_CACHE_KEYS_.has(records)) {
    const key = SHEET_RECORDS_CACHE_KEYS_.get(records);
    if (key && Object.prototype.hasOwnProperty.call(cache, key)) delete cache[key];
  }

  Object.keys(cache).forEach(function (key) {
    const entry = cache[key];
    if (!entry) return;
    if (entry === records || (sheet && entry.sheet === sheet)) {
      delete cache[key];
    }
  });

  // Peta master barang diturunkan dari tab Master_Barang. Bila tab tersebut
  // berubah, peta harus dibangun ulang pada pembacaan berikutnya.
  if (sheetName && typeof CONFIG !== 'undefined' && CONFIG.TABS && sheetName === CONFIG.TABS.MASTER_BARANG) {
    REQUEST_CACHE_.masterBarangMap = null;
  }
}

/**
 * Mengembalikan konfigurasi gudang berdasarkan kode (case-insensitive).
 * Contoh: getWarehouseConfig('epic') -> { code, sheetId, folderDriveId, name }
 *
 * @param {string} warehouseCode Kode gudang: EPIC, GEA, atau MASTER.
 * @return {Object} Salinan konfigurasi gudang beserta properti `code`.
 * @throws {Error} AppError 400 jika kode gudang tidak dikenal.
 */
function getWarehouseConfig(warehouseCode) {
  const code = normalizeWarehouseCode_(warehouseCode);
  const config = CONFIG.WAREHOUSES[code];

  if (!config) {
    throw createAppError(400, 'Kode gudang tidak dikenal: ' + (warehouseCode || '-'));
  }

  return Object.assign({ code: code }, config);
}

/**
 * Membaca seluruh baris pada tab Master_Barang di DB_MASTER.
 * Baris kosong dan baris tanpa Kode_SKU diabaikan.
 *
 * @return {Array<Object>} Daftar objek dengan header kolom sebagai key.
 * @throws {Error} AppError 500 jika tab Master_Barang tidak tersedia.
 */
function getMasterData() {
  const records = readSheetRecords_(getMasterSpreadsheet_(), CONFIG.TABS.MASTER_BARANG);

  if (!records.sheet) {
    throw createAppError(500, 'Tab ' + CONFIG.TABS.MASTER_BARANG + ' tidak ditemukan pada DB_MASTER.');
  }

  return records.rows
    .map(function (row) {
      return row.record;
    })
    .filter(function (record) {
      return normalizeText_(record.Kode_SKU) !== '';
    });
}

/**
 * Spreadsheet master (DB_MASTER).
 * @return {Spreadsheet} Spreadsheet aktif DB_MASTER.
 */
function getMasterSpreadsheet_() {
  if (REQUEST_CACHE_.spreadsheets.MASTER) {
    return REQUEST_CACHE_.spreadsheets.MASTER;
  }

  const spreadsheet = SpreadsheetApp.openById(CONFIG.WAREHOUSES.MASTER.sheetId);
  REQUEST_CACHE_.spreadsheets.MASTER = spreadsheet;
  return spreadsheet;
}

/**
 * Spreadsheet operasional untuk gudang EPIC/GEA.
 *
 * @param {string} warehouseCode Kode gudang operasional.
 * @return {Spreadsheet} Spreadsheet gudang.
 * @throws {Error} AppError 400 jika bukan gudang operasional.
 */
function getWarehouseSpreadsheet_(warehouseCode) {
  const code = normalizeWarehouseCode_(warehouseCode);

  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(code) === -1) {
    throw createAppError(400, 'Gudang operasional tidak valid: ' + (warehouseCode || '-'));
  }

  if (REQUEST_CACHE_.spreadsheets[code]) {
    return REQUEST_CACHE_.spreadsheets[code];
  }

  const spreadsheet = SpreadsheetApp.openById(CONFIG.WAREHOUSES[code].sheetId);
  REQUEST_CACHE_.spreadsheets[code] = spreadsheet;
  return spreadsheet;
}

/**
 * Membaca satu tab menjadi struktur baris + objek berbasis header.
 * Nilai dikembalikan sebagai string hasil getDisplayValues() agar konsisten
 * dengan cara AppSheet menulis data (tanggal/angka tetap terbaca apa adanya).
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet sumber.
 * @param {string} sheetName Nama tab.
 * @return {{sheet: Sheet|null, sheetName: string, headers: Array<string>, headerIndex: Object, rows: Array<{rowNumber: number, record: Object}>}}
 */
function readSheetRecords_(spreadsheet, sheetName) {
  const sheet = spreadsheet.getSheetByName(sheetName);

  if (!sheet) {
    return { sheet: null, sheetName: sheetName, headers: [], headerIndex: {}, rows: [] };
  }

  const cache = REQUEST_CACHE_.sheetRecords;
  const cacheKey = sheetRecordsCacheKey_(spreadsheet, sheetName);

  if (cache && Object.prototype.hasOwnProperty.call(cache, cacheKey)) {
    return cache[cacheKey];
  }

  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();

  if (lastRow < 1 || lastColumn < 1) {
    return { sheet: sheet, sheetName: sheetName, headers: [], headerIndex: {}, rows: [] };
  }

  const values = sheet.getRange(1, 1, lastRow, lastColumn).getDisplayValues();
  const headers = values[0].map(function (header) {
    return normalizeText_(header);
  });

  const headerIndex = {};
  headers.forEach(function (header, index) {
    if (header && !Object.prototype.hasOwnProperty.call(headerIndex, header)) {
      headerIndex[header] = index;
    }
  });

  const rows = [];

  for (let i = 1; i < values.length; i++) {
    const rowValues = values[i];
    const isBlank = !rowValues.some(function (value) {
      return normalizeText_(value) !== '';
    });

    if (isBlank) continue;

    const record = {};
    headers.forEach(function (header, index) {
      if (!header) return;
      record[header] = normalizeText_(rowValues[index]);
    });

    rows.push({ rowNumber: i + 1, record: record });
  }

  const result = {
    sheet: sheet,
    sheetName: sheetName,
    headers: headers,
    headerIndex: headerIndex,
    rows: rows
  };

  // Tab tanpa header tidak di-cache: bisa saja header ditulis pada request yang
  // sama (mis. self-heal Rekap_SO_Master), sehingga hasil kosong akan stale.
  if (cache && headers.length > 0) {
    cache[cacheKey] = result;
    if (SHEET_RECORDS_CACHE_KEYS_) SHEET_RECORDS_CACHE_KEYS_.set(result, cacheKey);
  }

  return result;
}

/**
 * Seperti readSheetRecords_(), tetapi melempar AppError(500) jika tab tidak ada
 * atau belum memiliki header. Dipakai seluruh service operasional.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet sumber.
 * @param {string} sheetName Nama tab.
 * @return {{sheet: Sheet, sheetName: string, headers: Array<string>, headerIndex: Object, rows: Array<Object>}}
 */
function getRequiredSheetRecords_(spreadsheet, sheetName) {
  const records = readSheetRecords_(spreadsheet, sheetName);

  if (!records.sheet) {
    throw createAppError(500, 'Tab ' + sheetName + ' tidak ditemukan pada spreadsheet.');
  }

  if (records.headers.length === 0) {
    throw createAppError(500, 'Tab ' + sheetName + ' belum memiliki header kolom.');
  }

  return records;
}

/**
 * Menambahkan satu baris berdasarkan urutan header tab.
 * Nilai yang tidak ada pada record akan diisi string kosong.
 *
 * @param {Object} records Hasil readSheetRecords_/getRequiredSheetRecords_.
 * @param {Object} record Objek dengan nama header sebagai key.
 * @return {Array<*>} Baris yang ditulis.
 */
function appendRecordToRecords_(records, record) {
  if (!records || !records.sheet) {
    throw createAppError(500, 'Tab tujuan tidak tersedia.');
  }

  const row = records.headers.map(function (header) {
    if (!header) return '';
    return Object.prototype.hasOwnProperty.call(record, header) ? record[header] : '';
  });

  records.sheet.appendRow(row);
  invalidateSheetRecordsCache_(records);
  return row;
}

/**
 * Memperbarui beberapa kolom pada satu baris berdasarkan nama header.
 *
 * @param {Object} records Hasil readSheetRecords_.
 * @param {number} rowNumber Nomor baris (1-based).
 * @param {Object} fields Objek { Nama_Header: nilai }.
 */
function updateRecordFields_(records, rowNumber, fields) {
  const headers = Object.keys(fields);

  headers.forEach(function (header) {
    const columnIndex = records.headerIndex[header];

    if (columnIndex === undefined || columnIndex === null) {
      throw createAppError(500, 'Kolom ' + header + ' tidak ditemukan pada tab ' + records.sheetName + '.');
    }
  });

  headers.forEach(function (header) {
    records.sheet.getRange(rowNumber, records.headerIndex[header] + 1).setValue(fields[header]);
  });

  invalidateSheetRecordsCache_(records);
}

/**
 * Memperbarui banyak baris sekaligus dalam satu panggilan setValues.
 * Blok yang ditulis dibatasi dari baris terkecil sampai terbesar pada daftar
 * update, sehingga perubahan beberapa item SO tidak memicu N kali write.
 *
 * @param {Object} records Hasil readSheetRecords_/getRequiredSheetRecords_.
 * @param {Object} updatesByRow Peta { nomorBaris: { Nama_Header: nilai } }.
 * @return {number} Jumlah baris yang diperbarui.
 */
function batchUpdateRecordFields_(records, updatesByRow) {
  if (!records || !records.sheet || !updatesByRow) return 0;

  const rowNumbers = Object.keys(updatesByRow)
    .map(function (key) { return Number(key); })
    .filter(function (value) { return isFinite(value) && value >= 2; })
    .sort(function (a, b) { return a - b; });

  if (!rowNumbers.length) return 0;

  rowNumbers.forEach(function (rowNumber) {
    const fields = updatesByRow[rowNumber] || {};
    Object.keys(fields).forEach(function (header) {
      if (records.headerIndex[header] === undefined) {
        throw createAppError(500, 'Kolom ' + header + ' tidak ditemukan pada tab ' + records.sheetName + '.');
      }
    });
  });

  const firstRow = rowNumbers[0];
  const lastRow = rowNumbers[rowNumbers.length - 1];
  const width = records.headers.length;
  const blockRange = records.sheet.getRange(firstRow, 1, lastRow - firstRow + 1, width);
  const block = typeof blockRange.getValues === 'function'
    ? blockRange.getValues()
    : blockRange.getDisplayValues();

  rowNumbers.forEach(function (rowNumber) {
    const rowValues = block[rowNumber - firstRow];
    const fields = updatesByRow[rowNumber] || {};

    if (!rowValues) return;

    Object.keys(fields).forEach(function (header) {
      rowValues[records.headerIndex[header]] = fields[header];
    });
  });

  records.sheet.getRange(firstRow, 1, block.length, width).setValues(block);

  const rowsByNumber = {};
  (records.rows || []).forEach(function (row) {
    rowsByNumber[Number(row.rowNumber)] = row;
  });

  rowNumbers.forEach(function (rowNumber) {
    const entry = rowsByNumber[rowNumber];
    if (!entry) return;
    Object.keys(updatesByRow[rowNumber] || {}).forEach(function (header) {
      entry.record[header] = updatesByRow[rowNumber][header];
    });
  });

  invalidateSheetRecordsCache_(records);

  return rowNumbers.length;
}

/**
 * Menambahkan banyak baris berurutan dalam satu panggilan setValues.
 *
 * @param {Object} records Hasil readSheetRecords_/getRequiredSheetRecords_.
 * @param {Array<Object>} rowRecords Daftar record dengan nama header sebagai key.
 * @return {Array<Array<*>>} Baris yang ditulis.
 */
function appendRecordsBatch_(records, rowRecords) {
  if (!records || !records.sheet || !Array.isArray(rowRecords) || !rowRecords.length) return [];

  const values = rowRecords.map(function (record) {
    return records.headers.map(function (header) {
      if (!header) return '';
      return Object.prototype.hasOwnProperty.call(record, header) ? record[header] : '';
    });
  });

  const startRow = records.sheet.getLastRow() + 1;
  records.sheet.getRange(startRow, 1, values.length, records.headers.length).setValues(values);

  values.forEach(function (row, index) {
    const record = {};
    records.headers.forEach(function (header, columnIndex) {
      if (header) record[header] = row[columnIndex];
    });
    (records.rows || []).push({ rowNumber: startRow + index, record: record });
  });

  invalidateSheetRecordsCache_(records);

  return values;
}

/**
 * Menghapus beberapa baris sekaligus. Nomor baris yang berurutan (kontigu)
 * dikelompokkan menjadi satu blok dan dihapus dengan sheet.deleteRows() dari
 * bawah ke atas, sehingga tidak terjadi N panggilan deleteRow.
 *
 * @param {Object} records Hasil readSheetRecords_.
 * @param {Array<number>} rowNumbers Daftar nomor baris (1-based).
 * @return {number} Jumlah baris yang dihapus.
 */
function deleteSheetRows_(records, rowNumbers) {
  if (!records || !records.sheet || !Array.isArray(rowNumbers)) return 0;

  const unique = [];
  const seen = {};

  rowNumbers.forEach(function (rowNumber) {
    const value = Number(rowNumber);

    if (!isFinite(value) || value < 2 || seen[value]) return;
    seen[value] = true;
    unique.push(value);
  });

  unique.sort(function (a, b) { return a - b; });

  const blocks = [];
  let blockStart = null;
  let blockEnd = null;

  unique.forEach(function (rowNumber) {
    if (blockStart === null) {
      blockStart = rowNumber;
      blockEnd = rowNumber;
      return;
    }

    if (rowNumber === blockEnd + 1) {
      blockEnd = rowNumber;
      return;
    }

    blocks.push({ start: blockStart, count: blockEnd - blockStart + 1 });
    blockStart = rowNumber;
    blockEnd = rowNumber;
  });

  if (blockStart !== null) {
    blocks.push({ start: blockStart, count: blockEnd - blockStart + 1 });
  }

  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];

    if (typeof records.sheet.deleteRows === 'function') {
      records.sheet.deleteRows(block.start, block.count);
    } else {
      for (let rowNumber = block.start + block.count - 1; rowNumber >= block.start; rowNumber--) {
        records.sheet.deleteRow(rowNumber);
      }
    }
  }

  invalidateSheetRecordsCache_(records);

  return unique.length;
}

/**
 * Membaca nilai mentah (bukan display value) dari satu sel.
 * Berguna untuk kolom tanggal yang tersimpan sebagai Date.
 *
 * @param {Object} records Hasil readSheetRecords_.
 * @param {string} headerName Nama header.
 * @param {number} rowNumber Nomor baris.
 * @return {*} Nilai mentah sel.
 */
function readRawCell_(records, headerName, rowNumber) {
  const columnIndex = records.headerIndex[headerName];

  if (columnIndex === undefined || columnIndex === null) {
    throw createAppError(500, 'Kolom ' + headerName + ' tidak ditemukan pada tab ' + records.sheetName + '.');
  }

  return records.sheet.getRange(rowNumber, columnIndex + 1).getValue();
}

/**
 * Mencari baris berdasarkan nilai satu kolom.
 *
 * @param {Object} records Hasil readSheetRecords_.
 * @param {string} headerName Nama kolom kunci.
 * @param {*} value Nilai yang dicari.
 * @param {boolean} [caseInsensitive] True untuk perbandingan tanpa case.
 * @return {Object|null} Baris hasil readSheetRecords_ atau null.
 */
function findRowByValue_(records, headerName, value, caseInsensitive) {
  const target = normalizeText_(value);

  if (!target) return null;

  const targetUpper = target.toUpperCase();

  return records.rows.find(function (row) {
    const current = normalizeText_(row.record[headerName]);
    return caseInsensitive ? current.toUpperCase() === targetUpper : current === target;
  }) || null;
}

/**
 * Snapshot stok aktif/karantina satu SKU pada satu spreadsheet gudang.
 * Jika SKU belum ada, saldoAwal = 0 dan row = null.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang.
 * @param {string} kodeSku Kode SKU.
 * @return {{records: Object, row: Object|null, kodeSku: string, namaBarang: string, lokasiRak: string, saldoAwal: number, stokKarantina: number}}
 */
function getStockSnapshot_(spreadsheet, kodeSku) {
  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);
  const row = findRowByValue_(records, 'Kode_SKU', kodeSku, true);

  return {
    records: records,
    row: row,
    kodeSku: row ? normalizeText_(row.record.Kode_SKU) : normalizeText_(kodeSku),
    namaBarang: row ? normalizeText_(row.record.Nama_Barang) : '',
    lokasiRak: row ? normalizeText_(row.record.Lokasi_Rak) : '',
    saldoAwal: row ? toNumber_(row.record.Stok_Aktif) : 0,
    stokKarantina: row ? toNumber_(row.record.Stok_Karantina) : 0
  };
}

/**
 * Qty fisik yang sudah tiba pada satu baris Inbound_Log.
 *
 * Qty_RCV adalah kolom kanonik. Qty_Terima dipakai sebagai alias data lama,
 * sedangkan Qty_QC_Pass + Qty_Karantina menjadi fallback terakhir bila kedua
 * kolom penerimaan belum diisi (mis. baris hasil AppSheet parsial).
 *
 * @param {Object} record Baris Inbound_Log.
 * @return {number} Qty diterima (>= 0).
 */
function resolveInboundReceivedQty_(record) {
  const source = record || {};

  if (normalizeText_(source.Qty_RCV) !== '') return Math.max(0, toNumber_(source.Qty_RCV));
  if (normalizeText_(source.Qty_Terima) !== '') return Math.max(0, toNumber_(source.Qty_Terima));

  return Math.max(0, toNumber_(source.Qty_QC_Pass)) + Math.max(0, toNumber_(source.Qty_Karantina));
}

/**
 * Qty aktif kanonik yang masuk Stok_Aktif untuk satu baris inbound selesai.
 * Dipakai identik oleh executePutaway, syncCompletedPutawayFromSheet, dan
 * rebuildInventoryForWarehouse_ agar tidak ada drift qty.
 *
 * Aturan:
 * - Jika ada keputusan QC eksplisit (tag [KURANG_SUPPLIER]/[LEBIH_SUPPLIER],
 *   ada Qty_Karantina > 0, atau Qty_QC_Pass diisi dan berbeda dari Qty_RCV),
 *   gunakan Qty_QC_Pass.
 * - Jika Qty_QC_Pass kosong/0 dan belum ada keputusan selisih, fallback ke
 *   max(0, Qty_RCV - Qty_Karantina).
 * - Jika Qty_RCV kosong, fallback ke Qty_QC_Pass (data lama).
 *
 * @param {Object} record Baris Inbound_Log.
 * @return {number} Qty aktif (>= 0).
 */
function resolveCanonicalInboundActiveQty_(record) {
  const source = record || {};
  const hasRcv = normalizeText_(source.Qty_RCV) !== '' || normalizeText_(source.Qty_Terima) !== '';
  const qtyRcv = Math.max(0, toNumber_(
    source.Qty_RCV !== undefined && normalizeText_(source.Qty_RCV) !== ''
      ? source.Qty_RCV
      : source.Qty_Terima
  ));
  const qtyKarantina = Math.max(0, toNumber_(source.Qty_Karantina));
  const rawQc = source.Qty_QC_Pass;
  const hasQcValue = rawQc !== undefined && rawQc !== null && normalizeText_(rawQc) !== '';
  const qtyQcPass = Math.max(0, toNumber_(rawQc));
  const ket = normalizeText_(source.Keterangan).toUpperCase();
  const hasSelisihTag = ket.indexOf('[KURANG_SUPPLIER') !== -1 || ket.indexOf('[LEBIH_SUPPLIER') !== -1;

  // Keputusan QC eksplisit: tag selisih atau ada karantina (termasuk partial/reject).
  // Jika QC pass diisi tapi tidak ada bukti keputusan parsial, RCV-Karantina tetap
  // menjadi sumber qty agar koreksi RCV (upsert) tidak terkunci oleh nilai QC lama.
  const explicitQcDecision = hasSelisihTag || qtyKarantina > 0;
  if (explicitQcDecision && hasQcValue) return qtyQcPass;

  // Qty_QC_Pass > 0 dipakai saat RCV kosong (data lama/AppSheet) atau saat
  // tidak ada RCV yang bisa jadi fallback.
  if (hasQcValue && qtyQcPass > 0 && !hasRcv) return qtyQcPass;

  if (hasRcv) return Math.max(0, qtyRcv - qtyKarantina);
  return qtyQcPass;
}

/**
 * True bila nilai parameter opsional benar-benar dikirim caller.
 *
 * @param {*} value Nilai parameter.
 * @return {boolean} True bila bukan undefined/null/string kosong.
 */
function hasInboundOptionValue_(value) {
  return value !== undefined && value !== null && normalizeText_(value) !== '';
}

/**
 * Angka kuantitas yang tercatat pada tag supplier di teks bebas.
 * Mendukung format `[LEBIH_SUPPLIER:3]`, `LEBIH_SUPPLIER=3`, dan tag tanpa
 * angka (mengembalikan 0 agar pemanggil memakai selisih Qty sebagai fallback).
 *
 * @param {*} text Teks Keterangan.
 * @param {string} tagName Nama tag, mis. LEBIH_SUPPLIER / OVER_SUPPLIER.
 * @return {number} Qty pada tag (>= 0).
 */
function parseInboundTagQty_(text, tagName) {
  const upper = normalizeText_(text).toUpperCase();
  const wanted = normalizeText_(tagName).toUpperCase();

  if (!upper || !wanted) return 0;

  const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = upper.match(new RegExp(escaped + '(?:\\s*[:=]\\s*(\\d+(?:[.,]\\d+)?))?', 'i'));

  if (!match) return 0;
  return Math.max(0, toNumber_(match[1] || 0));
}

/**
 * Hapus tag selisih supplier lama dari teks agar penulisan ulang idempoten.
 *
 * @param {*} text Teks Keterangan.
 * @return {string} Teks tanpa tag LEBIH/KURANG/OVER supplier.
 */
function stripInboundSupplierTags_(text) {
  return normalizeText_(text)
    .replace(/\[(?:LEBIH|KURANG|OVER)_SUPPLIER(?::[^\]]*)?\]/gi, ' ')
    .replace(/\b(?:LEBIH|KURANG|OVER)_SUPPLIER(?:\s*[:=]?\s*\d+(?:[.,]\d+)?)?\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Mengubah nilai sel menjadi angka. Mendukung format "1.234,56" dan "1,234.56".
 * Nilai kosong/tidak valid menjadi 0.
 *
 * @param {*} value Nilai mentah.
 * @return {number} Angka.
 */
function toNumber_(value) {
  if (typeof value === 'number') {
    return isFinite(value) ? value : 0;
  }

  let text = normalizeText_(value);

  if (!text) return 0;

  text = text.replace(/\s/g, '').replace(/[^0-9.,-]/g, '');

  if (!text) return 0;

  const hasComma = text.indexOf(',') !== -1;
  const hasDot = text.indexOf('.') !== -1;

  if (hasComma && hasDot) {
    if (text.lastIndexOf(',') > text.lastIndexOf('.')) {
      text = text.replace(/\./g, '').replace(/,/g, '.');
    } else {
      text = text.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = text.split(',');

    if (parts.length === 2 && parts[1].length === 3 && parts[0].length > 0) {
      text = parts.join('');
    } else {
      text = text.replace(/,/g, '.');
    }
  }

  const number = Number(text);
  return isFinite(number) ? number : 0;
}

/**
 * Memvalidasi kuantitas dan mengembalikan angka > 0.
 *
 * @param {*} value Nilai mentah.
 * @param {string} label Nama field untuk pesan error.
 * @return {number} Kuantitas.
 * @throws {Error} AppError 400 jika tidak valid.
 */
function parsePositiveQty_(value, label) {
  const qty = toNumber_(value);

  if (!(qty > 0)) {
    throw createAppError(400, (label || 'Qty') + ' harus berupa angka lebih besar dari 0.');
  }

  return qty;
}

/**
 * Timestamp standar WMS (Asia/Makassar).
 * @return {string} yyyy-MM-dd HH:mm:ss.
 */
function currentTimestamp_() {
  return formatDateTime_(new Date());
}

/**
 * Tanggal hari ini (Asia/Makassar).
 * @return {string} yyyy-MM-dd.
 */
function currentDate_() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

/**
 * Normalisasi berbagai representasi tanggal menjadi yyyy-MM-dd.
 * Mendukung Date, serial number Spreadsheet, ISO, dan dd/mm/yyyy.
 *
 * @param {*} value Nilai tanggal.
 * @return {string|null} Tanggal kanonik atau null.
 */
function parseDateOnly_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  }

  if (typeof value === 'number' && isFinite(value)) {
    const millis = Math.round((value - 25569) * 86400 * 1000);
    const date = new Date(millis);

    if (isNaN(date.getTime())) return null;

    return Utilities.formatDate(date, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  }

  const text = normalizeText_(value);

  if (!text) return null;

  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);

  if (match) {
    return buildIsoDate_(Number(match[1]), Number(match[2]), Number(match[3]));
  }

  match = text.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})$/);

  if (match) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    const year = Number(match[3]);

    // Default Indonesia: dd/mm/yyyy. Jika angka pertama > 12, jelas tanggal.
    if (first > 12 || second > 12) {
      const day = first > 12 ? first : second;
      const month = first > 12 ? second : first;
      return buildIsoDate_(year, month, day);
    }

    return buildIsoDate_(year, second, first);
  }

  const parsed = new Date(text);

  if (!isNaN(parsed.getTime())) {
    return Utilities.formatDate(parsed, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  }

  return null;
}

/**
 * Parse tanggal/jam ke epoch ms dengan asumsi WITA (Asia/Makassar, UTC+8)
 * bila string tidak memiliki offset zona waktu eksplisit.
 *
 * @param {*} value Date/number/string tanggal-jam.
 * @return {number} Epoch milliseconds, atau 0 bila tidak valid.
 */
function parseWitaDateTimeMs_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) return value.getTime();
  if (typeof value === 'number' && isFinite(value)) {
    const ms = Math.round((value - 25569) * 86400 * 1000);
    return isFinite(ms) ? ms : 0;
  }
  const text = normalizeText_(value);
  if (!text) return 0;

  // String dengan offset/Z eksplisit: serahkan ke parser native.
  const hasExplicitTz = /(?:Z|[+\-]\d{2}:?\d{2})$/i.test(text);
  if (hasExplicitTz) {
    const parsedTz = new Date(text);
    return isNaN(parsedTz.getTime()) ? 0 : parsedTz.getTime();
  }

  const m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const hh = Number(m[4] || 0);
    const mm = Number(m[5] || 0);
    const ss = Number(m[6] || 0);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) return 0;
    // Interpretasi komponen sebagai WITA (UTC+8): kurangi 8 jam dari UTC.
    return Date.UTC(y, mo - 1, d, hh - 8, mm, ss);
  }

  const dmy = text.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (dmy) {
    const first = Number(dmy[1]);
    const second = Number(dmy[2]);
    const year = Number(dmy[3]);
    const day = first > 12 ? first : (second > 12 ? second : first);
    const month = first > 12 ? second : (second > 12 ? first : second);
    const hh = Number(dmy[4] || 0);
    const mm = Number(dmy[5] || 0);
    const ss = Number(dmy[6] || 0);
    if (month < 1 || month > 12 || day < 1 || day > 31) return 0;
    return Date.UTC(year, month - 1, day, hh - 8, mm, ss);
  }

  // Fallback: parse native (bisa tergantung runtime) lalu kembalikan ms.
  const parsed = new Date(text);
  return isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}

/**
 * Nomor bulan (1–12) dari nama bulan Indonesia/Inggris, lengkap maupun singkat.
 * Contoh: "Januari"/"Jan"/"Januari", "Agustus"/"Agu"/"Agt", "Desember"/"Des".
 *
 * @param {*} name Nama bulan.
 * @return {number} Nomor bulan 1–12, atau 0 bila tidak dikenali.
 */
function monthNumberFromName_(name) {
  const key = normalizeText_(name).toLowerCase().replace(/\./g, '').trim();

  const months = {
    januari: 1, jan: 1, january: 1,
    februari: 2, feb: 2, pebruari: 2, peb: 2, february: 2,
    maret: 3, mar: 3, march: 3,
    april: 4, apr: 4,
    mei: 5, may: 5,
    juni: 6, jun: 6, june: 6,
    juli: 7, jul: 7, july: 7,
    agustus: 8, agu: 8, agt: 8, aug: 8, august: 8,
    september: 9, sep: 9, sept: 9,
    oktober: 10, okt: 10, oct: 10, october: 10,
    november: 11, nov: 11,
    desember: 12, des: 12, dec: 12, december: 12
  };

  return months[key] || 0;
}

/**
 * Menormalisasi berbagai representasi tanggal menjadi bulan YYYY-MM.
 * Mendukung objek Date, serial Spreadsheet, 'YYYY-MM-DD', 'YYYY-MM',
 * 'DD/MM/YYYY', 'DD-MM-YYYY', serta nama bulan Indonesia/Inggris
 * (mis. "1 Des 2026", "8 Desember 2026", "Desember 2026").
 *
 * @param {*} value Nilai tanggal/bulan.
 * @return {string} Bulan YYYY-MM, atau string kosong bila tidak valid.
 */
function normalizeMonthYYYYMM_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, CONFIG.TIMEZONE, 'yyyy-MM');
  }

  if (typeof value === 'number' && isFinite(value)) {
    const serial = parseDateOnly_(value);
    return serial ? serial.slice(0, 7) : '';
  }

  const text = normalizeText_(value);

  if (!text) return '';

  // YYYY-MM, YYYY-MM-DD, YYYY/MM/DD (termasuk komponen waktu).
  let match = text.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?(?:[ T].*)?$/);

  if (match) {
    const month = Number(match[2]);
    return month >= 1 && month <= 12 ? match[1] + '-' + pad2_(month) : '';
  }

  // DD/MM/YYYY atau DD-MM-YYYY (termasuk komponen waktu).
  match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ T].*)?$/);

  if (match) {
    const month = Number(match[2]);
    return month >= 1 && month <= 12 ? match[3] + '-' + pad2_(month) : '';
  }

  // Nama bulan Indonesia/Inggris: "1 Des 2026", "8 Agustus 2026",
  // "Desember 2026", atau "December 8, 2026" (termasuk komponen waktu).
  match = text.match(/^(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})(?:[ T].*)?$/);

  if (match) {
    const month = monthNumberFromName_(match[2]);
    return month ? match[3] + '-' + pad2_(month) : '';
  }

  match = text.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})(?:[ T].*)?$/);

  if (match) {
    const month = monthNumberFromName_(match[1]);
    return month ? match[3] + '-' + pad2_(month) : '';
  }

  match = text.match(/^([A-Za-z]+)\.?\s+(\d{4})(?:[ T].*)?$/);

  if (match) {
    const month = monthNumberFromName_(match[1]);
    return month ? match[2] + '-' + pad2_(month) : '';
  }

  const parsed = new Date(text);

  if (!isNaN(parsed.getTime())) {
    return Utilities.formatDate(parsed, CONFIG.TIMEZONE, 'yyyy-MM');
  }

  return '';
}

/**
 * Menyaring daftar record berdasarkan bulan secara server-side.
 * Bulan kosong atau 'ALL' mengembalikan seluruh record (kompatibilitas lama).
 *
 * @param {Array<*>} records Daftar record (boleh dibungkus { record }).
 * @param {*} bulan Bulan target YYYY-MM.
 * @param {Function} [getDateFn] Pengambil tanggal dari record.
 * @param {Function} [isAlwaysVisibleFn] Predikat record yang selalu tampil.
 * @return {Array<*>} Record hasil filter dengan bentuk item asli.
 */
function filterRecordsByMonthBackend_(records, bulan, getDateFn, isAlwaysVisibleFn) {
  const list = Array.isArray(records) ? records : [];
  const target = normalizeMonthYYYYMM_(bulan);

  if (!target) return list.slice();

  const getter = typeof getDateFn === 'function'
    ? getDateFn
    : function (record) { return record && (record.Tanggal || record.Tanggal_SO); };
  const always = typeof isAlwaysVisibleFn === 'function' ? isAlwaysVisibleFn : null;

  return list.filter(function (item) {
    const record = item && item.record ? item.record : item;

    if (always && always(record) === true) return true;

    return normalizeMonthYYYYMM_(getter(record)) === target;
  });
}

/**
 * Pencocokan pencarian teks bebas (case-insensitive) pada kolom tertentu.
 *
 * @param {Object} record Record sumber.
 * @param {*} search Kata kunci.
 * @param {Array<string>} [fields] Kolom yang dicari; default semua kolom.
 * @return {boolean} True bila cocok atau kata kunci kosong.
 */
function matchesSearchBackend_(record, search, fields) {
  const query = normalizeText_(search).toLowerCase();

  if (!query) return true;

  const source = record || {};
  const keys = Array.isArray(fields) && fields.length ? fields : Object.keys(source);
  const text = keys.map(function (field) {
    return normalizeText_(source[field]);
  }).join(' ').toLowerCase();

  return text.indexOf(query) !== -1;
}

/**
 * Metadata ringkas untuk respons list yang mendukung filter server.
 *
 * @param {*} bulan Bulan yang diminta.
 * @param {number} totalRaw Jumlah record sebelum filter.
 * @param {number} totalReturned Jumlah record yang dikembalikan.
 * @return {{serverFiltered: boolean, bulan: string, totalRaw: number, totalReturned: number}}
 */
function buildListMeta_(bulan, totalRaw, totalReturned) {
  const value = normalizeText_(bulan);

  return {
    serverFiltered: Boolean(value),
    bulan: value,
    totalRaw: Number(totalRaw) || 0,
    totalReturned: Number(totalReturned) || 0
  };
}

/**
 * @param {*} value Kandidat tanggal.
 * @return {boolean} True jika format yyyy-MM-dd dan tanggalnya valid.
 */
function isValidIsoDate_(value) {
  const text = normalizeText_(value);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;

  return parseDateOnly_(text) === text;
}

/**
 * @param {number} year Tahun.
 * @param {number} month Bulan 1-12.
 * @param {number} day Hari.
 * @return {string|null} Tanggal kanonik atau null.
 */
function buildIsoDate_(year, month, day) {
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return year + '-' + pad2_(month) + '-' + pad2_(day);
}

/**
 * @param {number} value Angka.
 * @return {string} Dua digit.
 */
function pad2_(value) {
  return (value < 10 ? '0' : '') + value;
}

/**
 * Membuat ID berurutan per hari, misal OUT-20261116-001.
 *
 * @param {Object|Array<Object>} recordsOrList Satu/beberapa hasil readSheetRecords_.
 * @param {string} idHeader Nama kolom ID.
 * @param {string} prefix Prefix ID.
 * @return {string} ID baru.
 */
function generateSequenceId_(recordsOrList, idHeader, prefix) {
  const list = Array.isArray(recordsOrList) ? recordsOrList : [recordsOrList];
  const datePart = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd');
  const fullPrefix = prefix + '-' + datePart + '-';
  let max = 0;

  list.forEach(function (records) {
    if (!records || !records.rows) return;

    records.rows.forEach(function (row) {
      const id = normalizeText_(row.record[idHeader]);

      if (id.indexOf(fullPrefix) === 0) {
        const suffix = parseInt(id.slice(fullPrefix.length), 10);

        if (!isNaN(suffix) && suffix > max) {
          max = suffix;
        }
      }
    });
  });

  return fullPrefix + String(max + 1).padStart(3, '0');
}

/**
 * Normalisasi tanggal Kartu_Stok ke format kanonik seragam.
 * - Date / serial Spreadsheet / ISO / DD-MM-YYYY / DD/MM/YYYY / nama bulan
 *   Indonesia-Inggris -> yyyy-MM-dd HH:mm:ss (WITA) bila ada komponen jam,
 *   atau yyyy-MM-dd bila hanya tanggal.
 * - Nilai kosong/tidak dikenali -> fallback (default currentTimestamp_()).
 *
 * @param {*} value Nilai tanggal mentah.
 * @param {*} [fallback] Nilai fallback saat kosong/tidak dikenali.
 * @return {string} Tanggal kanonik.
 */
function normalizeKartuStokTanggal_(value, fallback) {
  const hasFallback = arguments.length > 1;
  const fallbackText = normalizeText_(fallback);
  const fallbackValue = hasFallback ? fallbackText : currentTimestamp_();

  if (value instanceof Date && !isNaN(value.getTime())) {
    const hasTime = value.getHours() !== 0 || value.getMinutes() !== 0 || value.getSeconds() !== 0;
    return Utilities.formatDate(value, CONFIG.TIMEZONE, hasTime ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd');
  }

  if (typeof value === 'number' && isFinite(value)) {
    // Serial Spreadsheet: bagian pecahan menunjukkan jam.
    const ms = Math.round((value - 25569) * 86400 * 1000);
    const date = new Date(ms);
    if (isNaN(date.getTime())) return fallbackValue;
    const fraction = Math.abs(value % 1);
    const hasTime = fraction > 0.0000001;
    return Utilities.formatDate(date, CONFIG.TIMEZONE, hasTime ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd');
  }

  const text = normalizeText_(value);
  if (!text) return fallbackValue;

  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (match) {
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return fallbackValue;
    const date = match[1] + '-' + pad2_(month) + '-' + pad2_(day);
    if (match[4] === undefined) return date;
    return date + ' ' + pad2_(Number(match[4])) + ':' + pad2_(Number(match[5])) + ':' + pad2_(Number(match[6] || 0));
  }

  match = text.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (match) {
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return fallbackValue;
    const date = match[1] + '-' + pad2_(month) + '-' + pad2_(day);
    if (match[4] === undefined) return date;
    return date + ' ' + pad2_(Number(match[4])) + ':' + pad2_(Number(match[5])) + ':' + pad2_(Number(match[6] || 0));
  }

  match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (match) {
    const month = Number(match[2]);
    const day = Number(match[1]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return fallbackValue;
    const date = match[3] + '-' + pad2_(month) + '-' + pad2_(day);
    if (match[4] === undefined) return date;
    return date + ' ' + pad2_(Number(match[4])) + ':' + pad2_(Number(match[5])) + ':' + pad2_(Number(match[6] || 0));
  }

  // Nama bulan: "8 Desember 2026", "1 Des 2026 14:30:00", "Desember 2026".
  match = text.match(/^(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (match) {
    const month = monthNumberFromName_(match[2]);
    const day = Number(match[1]);
    if (!month || day < 1 || day > 31) return fallbackValue;
    const date = match[3] + '-' + pad2_(month) + '-' + pad2_(day);
    if (match[4] === undefined) return date;
    return date + ' ' + pad2_(Number(match[4])) + ':' + pad2_(Number(match[5])) + ':' + pad2_(Number(match[6] || 0));
  }

  match = text.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (match) {
    const month = monthNumberFromName_(match[1]);
    const day = Number(match[2]);
    if (!month || day < 1 || day > 31) return fallbackValue;
    const date = match[3] + '-' + pad2_(month) + '-' + pad2_(day);
    if (match[4] === undefined) return date;
    return date + ' ' + pad2_(Number(match[4])) + ':' + pad2_(Number(match[5])) + ':' + pad2_(Number(match[6] || 0));
  }

  match = text.match(/^([A-Za-z]+)\.?\s+(\d{4})$/);
  if (match) {
    const month = monthNumberFromName_(match[1]);
    if (!month) return fallbackValue;
    return match[2] + '-' + pad2_(month) + '-01';
  }

  const parsed = new Date(text);
  if (!isNaN(parsed.getTime())) {
    const hasTime = /(\d{1,2}):(\d{2})/.test(text);
    return Utilities.formatDate(parsed, CONFIG.TIMEZONE, hasTime ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd');
  }

  // Nilai tidak dikenali: pertahankan agar audit trail tidak hilang.
  return text;
}

/**
 * Menambahkan baris audit trail pada Kartu_Stok.
 *
 * @param {string} warehouseCode Kode gudang EPIC/GEA.
 * @param {{kodeSku: string, referensiId: string, jenisTransaksi: string, saldoAwal: number, qtyMasuk?: number, qtyKeluar?: number, saldoAkhir?: number, pic: string, keterangan?: string}} entry Data mutasi.
 * @return {{idMutasi: string, saldoAkhir: number}}
 */
function appendKartuStok_(warehouseCode, entry) {
  const spreadsheet = getWarehouseSpreadsheet_(warehouseCode);
  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
  const saldoAwal = toNumber_(entry.saldoAwal);
  const qtyMasuk = toNumber_(entry.qtyMasuk);
  const qtyKeluar = toNumber_(entry.qtyKeluar);
  const saldoAkhir = entry.saldoAkhir === undefined
    ? saldoAwal + qtyMasuk - qtyKeluar
    : toNumber_(entry.saldoAkhir);
  const idMutasi = generateSequenceId_(records, 'ID_Mutasi', 'MUT');
  // Tanggal sumber transaksi dipertahankan bila tersedia. Hanya mutasi tanpa
  // tanggal (misalnya pemanggilan lama) yang memakai timestamp saat ini.
  const tanggal = normalizeKartuStokTanggal_(entry.tanggal, currentTimestamp_());

  const record = {
    ID_Mutasi: idMutasi,
    Tanggal: tanggal,
    Kode_SKU: normalizeText_(entry.kodeSku),
    Referensi_ID: normalizeText_(entry.referensiId),
    Jenis_Transaksi: normalizeText_(entry.jenisTransaksi).toUpperCase(),
    Saldo_Awal: saldoAwal,
    Qty_Masuk: qtyMasuk,
    Qty_Keluar: qtyKeluar,
    Saldo_Akhir: saldoAkhir,
    PIC: normalizeText_(entry.pic)
  };

  // Keterangan hanya ikut ditulis bila kolomnya sudah ada pada sheet. Header
  // tidak pernah dibuat/diubah dari sini.
  if (normalizeText_(entry.keterangan) && records.headerIndex.Keterangan !== undefined) {
    record.Keterangan = normalizeText_(entry.keterangan);
  }

  appendRecordToRecords_(records, record);

  return { idMutasi: idMutasi, saldoAkhir: saldoAkhir };
}

/**
 * Mengambil parameter mentah dari context router.
 * @param {Object} ctx Context router.
 * @param {string} name Nama parameter.
 * @return {*} Nilai atau undefined.
 */
function getParam_(ctx, name) {
  if (!ctx) return undefined;

  if (ctx.params && Object.prototype.hasOwnProperty.call(ctx.params, name)) {
    return ctx.params[name];
  }

  return ctx[name];
}

/**
 * Mengambil parameter wajib. Mendukung ctx.require() dari router maupun
 * pemanggilan service langsung dengan { params: {...} } pada unit test.
 *
 * @param {Object} ctx Context router.
 * @param {string} name Nama parameter.
 * @return {*} Nilai parameter.
 * @throws {Error} AppError 400 jika kosong.
 */
function getRequiredParam_(ctx, name) {
  if (ctx && typeof ctx.require === 'function') {
    return ctx.require(name);
  }

  const value = getParam_(ctx, name);

  if (value === undefined || value === null || normalizeText_(value) === '') {
    throw createAppError(400, 'Parameter ' + name + ' wajib diisi.');
  }

  return value;
}

/**
 * Mengambil parameter opsional.
 * @param {Object} ctx Context router.
 * @param {string} name Nama parameter.
 * @return {*} Nilai atau string kosong.
 */
function getOptionalParam_(ctx, name) {
  if (ctx && typeof ctx.get === 'function') {
    return ctx.get(name, '');
  }

  const value = getParam_(ctx, name);
  return value === undefined || value === null ? '' : value;
}

/**
 * Mengambil kode gudang aktif dari context (ctx.warehouse atau params.warehouse).
 * @param {Object} ctx Context router.
 * @return {string} Kode gudang operasional EPIC/GEA.
 */
function resolveWarehouse_(ctx) {
  const value = ctx && ctx.warehouse ? ctx.warehouse : getParam_(ctx, 'warehouse');
  const code = normalizeWarehouseCode_(value);

  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(code) === -1) {
    throw createAppError(400, 'Gudang operasional tidak valid: ' + (value || '-'));
  }

  return code;
}

/**
 * Mengambil PIC dari sesi tervalidasi.
 * @param {Object} ctx Context router.
 * @return {string} Nama lengkap PIC.
 */
function getSessionPic_(ctx) {
  const session = ctx && ctx.session ? ctx.session : {};
  const name = normalizeText_(
    session.namaLengkap || session.nama || session.email || session.username
  );

  if (!name) {
    throw createAppError(401, 'Sesi tidak valid. Silakan login kembali.');
  }

  return name;
}

/**
 * Folder Google Drive gudang operasional.
 * @param {string} warehouseCode EPIC/GEA.
 * @return {Folder} Folder Drive.
 */
function getWarehouseDriveFolder_(warehouseCode) {
  const config = getWarehouseConfig(warehouseCode);

  if (!config.folderDriveId) {
    throw createAppError(500, 'Folder Google Drive untuk gudang ' + config.code + ' belum dikonfigurasi.');
  }

  return DriveApp.getFolderById(config.folderDriveId);
}

/**
 * Membersihkan nama file lampiran dan memastikan berekstensi .pdf.
 * @param {string} fileName Nama file dari client.
 * @return {string} Nama file aman.
 */
function sanitizeFileName_(fileName) {
  let name = normalizeText_(fileName);

  if (!name) {
    name = 'LAMPIRAN-' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd-HHmmss') + '.pdf';
  }

  name = name.replace(/[\\/:*?"<>|]/g, '_');

  if (!/\.pdf$/i.test(name)) {
    name += '.pdf';
  }

  if (name.length > 180) {
    name = name.slice(0, 176) + '.pdf';
  }

  return name;
}

/**
 * Menyimpan lampiran PDF Base64 ke folder Drive gudang.
 * Batas ukuran decoded bytes: 5 MB.
 *
 * @param {string} warehouseCode EPIC/GEA.
 * @param {string} pdfBase64 Isi PDF dalam Base64 (boleh data URL).
 * @param {string} pdfFileName Nama file.
 * @return {File} File Drive yang baru dibuat.
 * @throws {Error} AppError 400 jika kosong, bukan Base64 valid, atau > 5 MB.
 */
function savePdfFile_(warehouseCode, pdfBase64, pdfFileName) {
  let base64 = normalizeText_(pdfBase64);

  if (!base64) {
    throw createAppError(400, 'Lampiran PDF wajib diunggah.');
  }

  const dataUrl = base64.match(/^data:[^;]+;base64,/i);

  if (dataUrl) {
    base64 = base64.slice(dataUrl[0].length);
  }

  base64 = base64.replace(/\s+/g, '');

  if (!base64) {
    throw createAppError(400, 'Lampiran PDF wajib diunggah.');
  }

  let bytes;

  try {
    bytes = Utilities.base64Decode(base64);
  } catch (error) {
    throw createAppError(400, 'Lampiran PDF bukan Base64 yang valid.');
  }

  if (!bytes || bytes.length === 0) {
    throw createAppError(400, 'Lampiran PDF kosong.');
  }

  if (bytes.length > (5 * 1024 * 1024)) {
    throw createAppError(400, 'Ukuran lampiran PDF melebihi batas 5 MB.');
  }

  const folder = getWarehouseDriveFolder_(warehouseCode);
  const blob = Utilities.newBlob(bytes, 'application/pdf', sanitizeFileName_(pdfFileName));
  return folder.createFile(blob);
}

/**
 * Helper ringkas: simpan PDF lalu kembalikan URL-nya.
 *
 * @param {string} warehouseCode EPIC/GEA.
 * @param {string} pdfBase64 Base64 PDF.
 * @param {string} pdfFileName Nama file.
 * @return {string} URL file Drive.
 */
function savePdfToDrive_(warehouseCode, pdfBase64, pdfFileName) {
  return savePdfFile_(warehouseCode, pdfBase64, pdfFileName).getUrl();
}

/**
 * Peta kode SKU -> nama barang dari Master_Barang, dibangun sekali per request.
 * Pencarian berikutnya O(1) sehingga loop putaway/outbound/opname tidak lagi
 * membaca seluruh tab Master_Barang berulang kali.
 *
 * @return {Map<string, string>} Peta kode SKU (uppercase) ke nama barang.
 */
function getMasterItemNameMap_() {
  if (REQUEST_CACHE_.masterItemNames instanceof Map) {
    return REQUEST_CACHE_.masterItemNames;
  }

  const map = new Map();

  getMasterData().forEach(function (record) {
    const key = normalizeText_(record.Kode_SKU).toUpperCase();
    const name = normalizeText_(record.Nama_Barang);

    if (key && name && !map.has(key)) {
      map.set(key, name);
    }
  });

  REQUEST_CACHE_.masterItemNames = map;
  return map;
}

/**
 * Mencari nama barang di Master_Barang dengan fallback aman.
 *
 * @param {string} kodeSku Kode SKU.
 * @param {string} [fallback] Nilai cadangan.
 * @return {string} Nama barang.
 */
function resolveItemName_(kodeSku, fallback) {
  const key = normalizeText_(kodeSku).toUpperCase();

  if (key) {
    try {
      const name = getMasterItemNameMap_().get(key);

      if (name) {
        return name;
      }
    } catch (error) {
      console.warn('Gagal membaca Master_Barang: ' + error.message);
    }
  }

  return normalizeText_(fallback);
}

/**
 * Membuat error terstruktur yang dapat diterjemahkan Code.gs menjadi response
 * JSON standar (400/401/403/500).
 *
 * @param {number} code Kode error.
 * @param {string} message Pesan yang aman ditampilkan ke pengguna.
 * @param {*} [data] Detail tambahan opsional.
 * @return {Error} Error dengan properti isAppError, code, dan data.
 */
function createAppError(code, message, data) {
  const error = new Error(message);
  error.name = 'AppError';
  error.isAppError = true;
  error.code = Number(code) || 500;
  error.data = data === undefined ? null : data;
  return error;
}

/**
 * Normalisasi kode gudang (trim + uppercase).
 * @param {*} value Nilai mentah.
 * @return {string} Kode gudang ternormalisasi.
 */
function normalizeWarehouseCode_(value) {
  return String(value == null ? '' : value).trim().toUpperCase();
}

/**
 * Normalisasi teks (trim).
 * @param {*} value Nilai mentah.
 * @return {string} Teks ternormalisasi.
 */
function normalizeText_(value) {
  return String(value == null ? '' : value).trim();
}

/**
 * Format tanggal/waktu ke ISO-style Date/Time dengan zona waktu script.
 * Output: yyyy-MM-dd HH:mm:ss (contoh: 2026-11-16 14:15:00).
 *
 * @param {Date} date Tanggal yang akan diformat.
 * @return {string} Tanggal terformat.
 */
function formatDateTime_(date) {
  const value = date instanceof Date ? date : new Date();
  return Utilities.formatDate(value, CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
}
