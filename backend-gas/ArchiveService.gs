/**
 * ArchiveService.gs
 * ---------------------------------------------------------------------------
 * Arsip bulanan WMS Terpadu CV EPIC & PT GEA.
 *
 * Prinsip:
 * - Arsip = snapshot SALINAN spreadsheet per entitas ke Google Drive.
 * - TIDAK ada penghapusan/reset Inbound_Log, Outbound_Log, Stok_Gudang,
 *   Stock_Opname, maupun Kartu_Stok. Log aktif tetap utuh karena rebuild
 *   inventory bergantung pada riwayat log tersebut.
 * - Metadata arsip disimpan di tab Archive_Registry pada DB_MASTER.
 * - Periode default adalah bulan sebelumnya dalam timezone Asia/Makassar.
 */

const ARCHIVE_FOLDER_NAME = 'ARSIP_BULANAN_WMS';
const ARCHIVE_REGISTRY_TAB = 'Archive_Registry';
const ARCHIVE_FILE_PREFIX = 'ARSIP_WMS_';

const ARCHIVE_REGISTRY_HEADERS = [
  'ID_Arsip',
  'Entitas',
  'Periode_YYYYMM',
  'Nama_Bulan',
  'Spreadsheet_ID',
  'Nama_File',
  'Tanggal_Arsip',
  'Dibuat_Oleh'
];

const ARCHIVE_MONTH_NAMES = [
  '', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

/**
 * Nama bulan Indonesia.
 * @param {number} bulanAngka Bulan 1-12.
 * @return {string} Nama bulan.
 */
function getIndonesianMonthName_(bulanAngka) {
  return ARCHIVE_MONTH_NAMES[Number(bulanAngka)] || '';
}

/**
 * Mengambil komponen tahun/bulan/hari pada timezone tertentu.
 * Memakai Utilities.formatDate agar konsisten dengan runtime Apps Script.
 *
 * @param {Date} date Tanggal.
 * @param {string} timeZone Timezone IANA.
 * @return {{year: number, month: number, day: number}}
 */
function getDatePartsInTimeZone_(date, timeZone) {
  const value = date instanceof Date ? date : new Date(date);
  const formatted = Utilities.formatDate(
    value,
    timeZone || CONFIG.TIMEZONE,
    'yyyy-MM-dd'
  );
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(formatted));

  if (!match) {
    throw createAppError(500, 'Gagal membaca komponen tanggal arsip.');
  }

  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3])
  };
}

/**
 * Menggeser tahun/bulan sebanyak delta bulan.
 * @param {number} year Tahun.
 * @param {number} month Bulan 1-12.
 * @param {number} delta Jumlah bulan (negatif = mundur).
 * @return {{year: number, month: number}}
 */
function shiftYearMonth_(year, month, delta) {
  const index = Number(year) * 12 + (Number(month) - 1) + Number(delta);
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  return { year: nextYear, month: nextMonth };
}

/**
 * Membentuk objek periode dari tahun/bulan.
 * @param {number} year Tahun.
 * @param {number} month Bulan 1-12.
 * @return {{periodeYYYYMM: string, year: number, month: number, namaBulan: string, label: string}}
 */
function buildArchivePeriod_(year, month) {
  const namaBulan = getIndonesianMonthName_(month);
  return {
    periodeYYYYMM: String(year) + pad2_(month),
    year: Number(year),
    month: Number(month),
    namaBulan: namaBulan,
    label: namaBulan + ' ' + year
  };
}

/**
 * Periode bulan berjalan pada timezone Asia/Makassar.
 *
 * @param {Date} [now] Tanggal acuan.
 * @param {string} [timeZone] Timezone.
 * @return {{periodeYYYYMM: string, year: number, month: number, namaBulan: string, label: string}}
 */
function resolveActiveArchivePeriod_(now, timeZone) {
  const parts = getDatePartsInTimeZone_(now || new Date(), timeZone || CONFIG.TIMEZONE);
  return buildArchivePeriod_(parts.year, parts.month);
}

/**
 * Periode bulan sebelumnya pada timezone Asia/Makassar.
 * Menangani pergantian tahun: Januari -> Desember tahun sebelumnya.
 *
 * @param {Date} [now] Tanggal acuan.
 * @param {string} [timeZone] Timezone.
 * @return {{periodeYYYYMM: string, year: number, month: number, namaBulan: string, label: string}}
 */
function resolvePreviousArchivePeriod_(now, timeZone) {
  const parts = getDatePartsInTimeZone_(now || new Date(), timeZone || CONFIG.TIMEZONE);
  const previous = shiftYearMonth_(parts.year, parts.month, -1);
  return buildArchivePeriod_(previous.year, previous.month);
}

/**
 * Validasi dan normalisasi periode YYYYMM.
 *
 * @param {*} value Nilai periode.
 * @return {{periodeYYYYMM: string, year: number, month: number, namaBulan: string, label: string}}
 */
function parseArchivePeriod_(value) {
  const text = normalizeText_(value);

  if (!/^\d{4}(0[1-9]|1[0-2])$/.test(text)) {
    throw createAppError(400, 'Periode arsip harus berformat YYYYMM, contoh 202611.');
  }

  return buildArchivePeriod_(Number(text.slice(0, 4)), Number(text.slice(4, 6)));
}

/**
 * Folder Drive arsip bulanan. Dibuat jika belum tersedia.
 * @return {Folder} Folder arsip.
 */
function getOrCreateArchiveFolder_() {
  const folders = DriveApp.getFoldersByName(ARCHIVE_FOLDER_NAME);

  if (folders && folders.hasNext()) {
    return folders.next();
  }

  return DriveApp.createFolder(ARCHIVE_FOLDER_NAME);
}

/**
 * Mengecek apakah file Drive masih tersedia.
 * @param {string} fileId ID file.
 * @return {boolean} True jika file bisa dibuka.
 */
function archiveFileExists_(fileId) {
  const id = normalizeText_(fileId);

  if (!id) return false;

  try {
    DriveApp.getFileById(id);
    return true;
  } catch (error) {
    return false;
  }
}

/**
 * Nama file arsip: ARSIP_WMS_<ENTITAS>_<YYYYMM>_<NamaBulan>.
 * @param {string} entitas Kode entitas.
 * @param {{periodeYYYYMM: string, namaBulan: string}} period Objek periode.
 * @return {string} Nama file.
 */
function buildArchiveFileName_(entitas, period) {
  return ARCHIVE_FILE_PREFIX + entitas + '_' + period.periodeYYYYMM + '_' + period.namaBulan;
}

/**
 * Membaca nilai record dengan beberapa kemungkinan nama header (kompatibilitas
 * registry lama). Nama pertama yang tersedia dan tidak kosong yang dipakai.
 *
 * @param {Object} record Record.
 * @param {Array<string>} names Daftar nama header.
 * @return {string} Nilai teks.
 */
function getArchiveRecordValue_(record, names) {
  const source = record || {};

  for (let i = 0; i < names.length; i++) {
    const value = normalizeText_(source[names[i]]);

    if (value !== '') return value;
  }

  return '';
}

/**
 * Membentuk objek records untuk tab registry.
 * @param {Sheet} sheet Sheet registry.
 * @param {Array<string>} headers Header.
 * @return {{sheet: Sheet, sheetName: string, headers: Array<string>, headerIndex: Object, rows: Array<Object>}}
 */
function readArchiveRegistryRecords_(sheet, headers) {
  const headerList = (headers || []).slice();
  const lastRow = sheet.getLastRow();
  const lastColumn = Math.max(headerList.length, sheet.getLastColumn());
  const headerIndex = {};

  headerList.forEach(function (header, index) {
    if (header && !Object.prototype.hasOwnProperty.call(headerIndex, header)) {
      headerIndex[header] = index;
    }
  });

  const rows = [];

  if (lastRow >= 2 && lastColumn >= 1) {
    const values = sheet.getRange(2, 1, lastRow - 1, lastColumn).getValues();

    values.forEach(function (valuesRow, index) {
      const record = {};

      headerList.forEach(function (header, columnIndex) {
        if (!header) return;
        record[header] = normalizeText_(valuesRow[columnIndex]);
      });

      const hasValue = Object.keys(record).some(function (key) {
        return normalizeText_(record[key]) !== '';
      });

      if (hasValue) {
        rows.push({ rowNumber: index + 2, record: record });
      }
    });
  }

  return {
    sheet: sheet,
    sheetName: ARCHIVE_REGISTRY_TAB,
    headers: headerList,
    headerIndex: headerIndex,
    rows: rows
  };
}

/**
 * Memastikan tab Archive_Registry tersedia dan memiliki seluruh header kanonik.
 * Tab ini hanya metadata arsip, bukan sheet operasional.
 *
 * @param {Spreadsheet} masterSpreadsheet DB_MASTER.
 * @return {Object} Records registry.
 */
function ensureArchiveRegistry_(masterSpreadsheet) {
  let sheet = masterSpreadsheet.getSheetByName(ARCHIVE_REGISTRY_TAB);
  let headers = [];

  if (!sheet) {
    sheet = masterSpreadsheet.insertSheet(ARCHIVE_REGISTRY_TAB);
  }

  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();

  if (lastRow >= 1 && lastColumn >= 1) {
    headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(function (value) {
      return normalizeText_(value);
    });
  }

  if (headers.filter(function (header) { return header !== ''; }).length === 0) {
    headers = ARCHIVE_REGISTRY_HEADERS.slice();
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  }

  // Tambahkan header kanonik yang belum ada tanpa mengubah urutan kolom lama.
  ARCHIVE_REGISTRY_HEADERS.forEach(function (header) {
    if (headers.indexOf(header) === -1) {
      headers.push(header);
      sheet.getRange(1, headers.length).setValue(header);
    }
  });

  if (typeof sheet.setFrozenRows === 'function') {
    try { sheet.setFrozenRows(1); } catch (error) {}
  }

  invalidateSheetRecordsCache_(sheet);

  return readArchiveRegistryRecords_(sheet, headers);
}

/**
 * Mencari entry registry berdasarkan entitas + periode.
 * @param {Object} registry Records registry.
 * @param {string} entitas Kode entitas.
 * @param {string} periodeYYYYMM Periode.
 * @return {Object|null} Row registry atau null.
 */
function findArchiveRegistryEntry_(registry, entitas, periodeYYYYMM) {
  const targetEntity = normalizeWarehouseCode_(entitas);
  const targetPeriod = normalizeText_(periodeYYYYMM);

  return (registry.rows || []).find(function (row) {
    const currentEntity = normalizeWarehouseCode_(
      getArchiveRecordValue_(row.record, ['Entitas'])
    );
    const currentPeriod = getArchiveRecordValue_(row.record, ['Periode_YYYYMM']);

    return currentEntity === targetEntity && currentPeriod === targetPeriod;
  }) || null;
}

/**
 * Menyimpan entry registry baru atau memperbarui entry yang sudah ada.
 * @param {Object} registry Records registry.
 * @param {Object} record Metadata arsip.
 * @return {Object} Row registry hasil upsert.
 */
function upsertArchiveRegistryEntry_(registry, record) {
  const existing = findArchiveRegistryEntry_(registry, record.Entitas, record.Periode_YYYYMM);

  if (existing) {
    const fields = {};

    Object.keys(record).forEach(function (header) {
      if (Object.prototype.hasOwnProperty.call(registry.headerIndex, header)) {
        fields[header] = record[header];
      }
    });

    updateRecordFields_(registry, existing.rowNumber, fields);
    Object.keys(fields).forEach(function (header) {
      existing.record[header] = normalizeText_(fields[header]);
    });
    return existing;
  }

  const row = appendRecordToRecords_(registry, record);
  const created = {
    rowNumber: registry.sheet.getLastRow(),
    record: {}
  };

  registry.headers.forEach(function (header, index) {
    created.record[header] = normalizeText_(row[index]);
  });

  registry.rows.push(created);
  return created;
}

/**
 * Membaca registry bila tab sudah ada, tanpa membuat tab baru.
 * Dipakai oleh dry-run agar tidak menulis apa pun ke spreadsheet.
 *
 * @param {Spreadsheet} masterSpreadsheet DB_MASTER.
 * @return {Object} Records registry (kosong bila tab belum ada).
 */
function readArchiveRegistryIfExists_(masterSpreadsheet) {
  const sheet = masterSpreadsheet.getSheetByName(ARCHIVE_REGISTRY_TAB);

  if (!sheet) {
    return {
      sheet: null,
      sheetName: ARCHIVE_REGISTRY_TAB,
      headers: ARCHIVE_REGISTRY_HEADERS.slice(),
      headerIndex: {},
      rows: []
    };
  }

  const lastColumn = sheet.getLastColumn();
  const headers = lastColumn >= 1
    ? sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(function (value) {
        return normalizeText_(value);
      })
    : [];

  return readArchiveRegistryRecords_(sheet, headers);
}

/**
 * Metadata registry dari file arsip.
 * @param {string} entitas Kode entitas.
 * @param {Object} period Objek periode.
 * @param {File} copyFile File hasil makeCopy.
 * @param {string} dibuatOleh Nama pembuat arsip.
 * @return {Object} Record registry.
 */
function buildArchiveRegistryRecord_(entitas, period, copyFile, dibuatOleh) {
  return {
    ID_Arsip: 'ARSIP_' + period.periodeYYYYMM + '_' + entitas,
    Entitas: entitas,
    Periode_YYYYMM: period.periodeYYYYMM,
    Nama_Bulan: period.namaBulan,
    Spreadsheet_ID: copyFile.getId(),
    Nama_File: copyFile.getName(),
    Tanggal_Arsip: currentTimestamp_(),
    Dibuat_Oleh: normalizeText_(dibuatOleh) || 'Sistem WMS'
  };
}

/**
 * Menjalankan arsip bulanan: snapshot file per entitas + catat registry.
 * TIDAK menghapus atau mengosongkan log aktif apa pun.
 *
 * @param {{periodeYYYYMM?: string, dryRun?: boolean, dibuatOleh?: string}} [options] Opsi.
 * @return {Object} Ringkasan proses.
 */
function runMonthlyArchiveJob(options) {
  const opts = options || {};
  const period = opts.periodeYYYYMM
    ? parseArchivePeriod_(opts.periodeYYYYMM)
    : resolvePreviousArchivePeriod_(new Date(), CONFIG.TIMEZONE);
  const dryRun = opts.dryRun === true ||
    normalizeText_(opts.dryRun).toLowerCase() === 'true';
  const dibuatOleh = normalizeText_(opts.dibuatOleh || opts.createdBy) || 'Sistem WMS';
  const masterSpreadsheet = getMasterSpreadsheet_();
  const summary = {
    status: dryRun ? 'dry-run' : 'completed',
    periodeYYYYMM: period.periodeYYYYMM,
    namaBulan: period.namaBulan,
    label: period.label,
    dryRun: dryRun,
    folderName: ARCHIVE_FOLDER_NAME,
    entities: [],
    created: 0,
    skipped: 0,
    failed: 0
  };

  OPERATIONAL_WAREHOUSE_CODES.forEach(function (entitas) {
    const config = CONFIG.WAREHOUSES[entitas];
    const entityResult = {
      entitas: entitas,
      action: '',
      fileId: '',
      fileName: '',
      message: ''
    };

    if (!config || !normalizeText_(config.sheetId)) {
      entityResult.action = 'failed';
      entityResult.message = 'Konfigurasi spreadsheet entitas tidak ditemukan.';
      summary.failed++;
      summary.entities.push(entityResult);
      return;
    }

    // Fase 1 — lock singkat hanya untuk membaca/menyiapkan registry.
    // Pemeriksaan file Drive dilakukan di luar lock (lihat di bawah).
    let existing = null;
    let existingFileId = '';
    let existingFileName = '';
    let phase1Lock = LockService.getScriptLock();

    try {
      if (!phase1Lock.tryLock(15000)) {
        throw createAppError(409, 'Proses arsip bulanan sedang berjalan. Coba lagi beberapa saat.');
      }

      const registry = dryRun
        ? readArchiveRegistryIfExists_(masterSpreadsheet)
        : ensureArchiveRegistry_(masterSpreadsheet);
      existing = findArchiveRegistryEntry_(registry, entitas, period.periodeYYYYMM);

      if (existing) {
        existingFileId = getArchiveRecordValue_(existing.record, ['Spreadsheet_ID']);
        existingFileName = getArchiveRecordValue_(existing.record, ['Nama_File']);
      }
    } finally {
      try { phase1Lock.releaseLock(); } catch (error) {}
    }

    // Drive read di luar lock.
    if (existing && archiveFileExists_(existingFileId)) {
      entityResult.action = 'skipped';
      entityResult.fileId = existingFileId;
      entityResult.fileName = existingFileName;
      entityResult.message = 'Arsip periode ini sudah ada; tidak membuat copy ganda.';
      summary.skipped++;
      summary.entities.push(entityResult);
      return;
    }

    if (dryRun) {
      entityResult.action = existing ? 'would-replace' : 'would-create';
      entityResult.fileName = buildArchiveFileName_(entitas, period);
      entityResult.message = 'Dry-run: tidak ada file atau registry yang ditulis.';
      summary.entities.push(entityResult);
      return;
    }

    // Fase 2 — Drive I/O (copy file) sepenuhnya di luar ScriptLock.
    let copyFile;
    const fileName = buildArchiveFileName_(entitas, period);

    try {
      const folder = getOrCreateArchiveFolder_();
      const sourceFile = DriveApp.getFileById(config.sheetId);
      copyFile = sourceFile.makeCopy(fileName, folder);
    } catch (error) {
      entityResult.action = 'failed';
      entityResult.message = error && error.message ? error.message : String(error);
      summary.failed++;
      summary.entities.push(entityResult);
      return;
    }

    // Fase 3 — lock singkat hanya untuk upsert metadata registry.
    let phase3Lock = LockService.getScriptLock();

    try {
      if (!phase3Lock.tryLock(15000)) {
        throw createAppError(409, 'Proses arsip bulanan sedang berjalan. Coba lagi beberapa saat.');
      }

      const registry = ensureArchiveRegistry_(masterSpreadsheet);
      const existingNow = findArchiveRegistryEntry_(registry, entitas, period.periodeYYYYMM);
      const registryRecord = buildArchiveRegistryRecord_(entitas, period, copyFile, dibuatOleh);

      upsertArchiveRegistryEntry_(registry, registryRecord);

      entityResult.action = existingNow ? 'replaced' : 'created';
      entityResult.fileId = copyFile.getId();
      entityResult.fileName = copyFile.getName();
      entityResult.message = 'Snapshot arsip berhasil dibuat. Log aktif tidak diubah.';
      summary.created++;
      summary.entities.push(entityResult);
    } catch (error) {
      entityResult.action = 'failed';
      entityResult.message = error && error.message ? error.message : String(error);
      summary.failed++;
      summary.entities.push(entityResult);
    } finally {
      try { phase3Lock.releaseLock(); } catch (error) {}
    }
  });

  summary.status = summary.failed > 0
    ? (dryRun ? 'dry-run-with-errors' : 'completed-with-errors')
    : (dryRun ? 'dry-run' : 'completed');

  return summary;
}

/**
 * Menentukan entitas dari context API.
 * @param {Object} ctx Context router.
 * @return {string} EPIC, GEA, atau string kosong untuk semua.
 */
function resolveArchiveListEntity_(ctx) {
  const raw = getParam_(ctx, 'entity') ||
    getParam_(ctx, 'entitas') ||
    getParam_(ctx, 'warehouse') ||
    (ctx && ctx.session ? ctx.session.aksesGudang : '');
  const code = normalizeWarehouseCode_(raw);

  return OPERATIONAL_WAREHOUSE_CODES.indexOf(code) === -1 ? '' : code;
}

/**
 * Daftar arsip + periode aktif bulan berjalan.
 *
 * @param {Object} ctx Context router.
 * @return {{activePeriod: Object, archives: Array<Object>}}
 */
function archiveList(ctx) {
  const activePeriod = resolveActiveArchivePeriod_(new Date(), CONFIG.TIMEZONE);
  const masterSpreadsheet = getMasterSpreadsheet_();
  const sheet = masterSpreadsheet.getSheetByName(ARCHIVE_REGISTRY_TAB);

  if (!sheet) {
    return { activePeriod: activePeriod, archives: [] };
  }

  const lastColumn = sheet.getLastColumn();
  const headers = lastColumn >= 1
    ? sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(function (value) {
      return normalizeText_(value);
    })
    : [];
  const registry = readArchiveRegistryRecords_(sheet, headers);
  const entityFilter = resolveArchiveListEntity_(ctx);

  const archives = registry.rows.map(function (row) {
    const record = row.record;
    const spreadsheetId = getArchiveRecordValue_(record, ['Spreadsheet_ID']);

    return {
      archiveId: getArchiveRecordValue_(record, ['ID_Arsip', 'Archive_ID']),
      entitas: normalizeWarehouseCode_(getArchiveRecordValue_(record, ['Entitas'])),
      periode: getArchiveRecordValue_(record, ['Periode_YYYYMM']),
      periodeYYYYMM: getArchiveRecordValue_(record, ['Periode_YYYYMM']),
      labelBulan: getArchiveRecordValue_(record, ['Nama_Bulan', 'Label_Bulan']),
      spreadsheetId: spreadsheetId,
      fileExists: archiveFileExists_(spreadsheetId),
      namaFile: getArchiveRecordValue_(record, ['Nama_File']),
      waktuBackup: getArchiveRecordValue_(record, ['Tanggal_Arsip', 'Waktu_Backup']),
      dibuatOleh: getArchiveRecordValue_(record, ['Dibuat_Oleh', 'Sumber'])
    };
  }).filter(function (archive) {
    if (!archive.periode || !archive.entitas) return false;
    return entityFilter === '' || archive.entitas === entityFilter;
  }).sort(function (a, b) {
    const periodDiff = Number(b.periode) - Number(a.periode);

    if (periodDiff !== 0) return periodDiff;
    return a.entitas.localeCompare(b.entitas);
  });

  return {
    activePeriod: activePeriod,
    archives: archives
  };
}

/**
 * Pemetaan jenis laporan ke tab arsip dan kolom tanggal yang dipakai untuk
 * menyaring periode. `rekap-stok` adalah snapshot sehingga tidak difilter
 * tanggal; laporan transaksi memakai kolom tanggal pertama yang terisi.
 */
const ARCHIVE_PREVIEW_TYPES = {
  'rekap-stok': { tabKey: 'STOK_GUDANG', dateFields: [] },
  persediaan: { tabKey: 'STOK_GUDANG', dateFields: [] },
  mutasi: { tabKey: 'KARTU_STOK', dateFields: ['Tanggal'] },
  'kartu-stok': { tabKey: 'KARTU_STOK', dateFields: ['Tanggal'] },
  outbound: { tabKey: 'OUTBOUND_LOG', dateFields: ['Tanggal', 'Tanggal_Pick', 'Tanggal_Dispatch'] },
  'barang-keluar': { tabKey: 'OUTBOUND_LOG', dateFields: ['Tanggal', 'Tanggal_Pick', 'Tanggal_Dispatch'] },
  inbound: { tabKey: 'INBOUND_LOG', dateFields: ['Tanggal'] },
  penerimaan: { tabKey: 'INBOUND_LOG', dateFields: ['Tanggal'] }
};

/**
 * Tanggal kanonik dari record arsip berdasarkan daftar kolom kandidat.
 * @param {Object} record Record arsip.
 * @param {Array<string>} fields Kolom tanggal kandidat.
 * @return {string} yyyy-MM-dd atau string kosong.
 */
function archivePreviewDate_(record, fields) {
  for (let i = 0; i < fields.length; i++) {
    const raw = record ? record[fields[i]] : '';
    if (normalizeText_(raw) === '') continue;
    const parsed = parseDateOnly_(raw);
    if (parsed) return parsed;
  }
  return '';
}

/**
 * Pratinjau read-only data dari file arsip bulanan.
 *
 * Spreadsheet yang dibuka selalu berasal dari Archive_Registry (periode +
 * entitas), bukan dari ID yang dikirim klien, sehingga tidak ada pembacaan
 * spreadsheet arbitrer.
 *
 * @param {Object} ctx Context router.
 * @return {Object} { items, total, periode, tab, sourceArchive } atau respons
 *                  unsupportedArchiveType untuk BASO.
 */
function archivePreview(ctx) {
  const periode = normalizeText_(getParam_(ctx, 'periode') || getParam_(ctx, 'periodeYYYYMM'));

  if (!/^\d{4}(0[1-9]|1[0-2])$/.test(periode)) {
    throw createAppError(400, 'Periode arsip harus berformat YYYYMM, contoh 202611.');
  }

  const entity = normalizeWarehouseCode_(
    getParam_(ctx, 'entity') ||
    getParam_(ctx, 'entitas') ||
    getParam_(ctx, 'warehouse') ||
    (ctx && ctx.session ? ctx.session.aksesGudang : '')
  );

  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(entity) === -1) {
    throw createAppError(400, 'Entitas arsip harus EPIC atau GEA.');
  }

  const jenis = normalizeText_(getParam_(ctx, 'jenis') || 'rekap-stok').toLowerCase();
  const masterSpreadsheet = getMasterSpreadsheet_();
  const sheet = masterSpreadsheet.getSheetByName(ARCHIVE_REGISTRY_TAB);

  if (!sheet) {
    throw createAppError(404, 'Arsip ' + entity + ' periode ' + periode + ' belum tersedia.');
  }

  const lastColumn = sheet.getLastColumn();
  const headers = lastColumn >= 1
    ? sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(function (value) {
        return normalizeText_(value);
      })
    : [];
  const registry = readArchiveRegistryRecords_(sheet, headers);
  const entry = findArchiveRegistryEntry_(registry, entity, periode);

  if (!entry) {
    throw createAppError(404, 'Arsip ' + entity + ' periode ' + periode + ' tidak ditemukan di Archive_Registry.');
  }

  const spreadsheetId = getArchiveRecordValue_(entry.record, ['Spreadsheet_ID']);

  if (!spreadsheetId) {
    throw createAppError(404, 'Spreadsheet_ID arsip tidak tersedia di Archive_Registry.');
  }

  if (!archiveFileExists_(spreadsheetId)) {
    throw createAppError(404, 'File arsip tidak tersedia di Google Drive.');
  }

  const sourceArchive = {
    spreadsheetId: spreadsheetId,
    fileName: getArchiveRecordValue_(entry.record, ['Nama_File'])
  };

  if (jenis === 'baso' || jenis === 'so') {
    return {
      items: [],
      unsupportedArchiveType: true,
      message: 'Laporan SO/BASO membaca dari Rekap_SO_Master di database utama. Pilih Database Utama (Live) dengan filter tanggal periode untuk melihat histori SO.'
    };
  }

  const mapping = ARCHIVE_PREVIEW_TYPES[jenis];

  if (!mapping) {
    throw createAppError(400, 'Jenis laporan arsip tidak dikenal: ' + jenis + '.');
  }

  const tab = CONFIG.TABS[mapping.tabKey];
  const archiveSpreadsheet = SpreadsheetApp.openById(spreadsheetId);
  const records = getRequiredSheetRecords_(archiveSpreadsheet, tab);
  const targetMonth = periode.slice(0, 4) + '-' + periode.slice(4, 6);
  const from = normalizeText_(getParam_(ctx, 'dari'));
  const to = normalizeText_(getParam_(ctx, 'sampai'));
  const sku = normalizeText_(getParam_(ctx, 'kodeSku')).toUpperCase();

  const items = records.rows.map(function (row) {
    return row.record;
  }).filter(function (record) {
    if (sku && normalizeText_(record.Kode_SKU).toUpperCase() !== sku) return false;

    const dateOnly = archivePreviewDate_(record, mapping.dateFields);

    if (mapping.dateFields.length && (!dateOnly || dateOnly.slice(0, 7) !== targetMonth)) return false;
    if (dateOnly && from && dateOnly < from) return false;
    if (dateOnly && to && dateOnly > to) return false;

    return true;
  });

  return {
    items: items,
    total: items.length,
    periode: periode,
    tab: tab,
    sourceArchive: sourceArchive
  };
}

/**
 * Memasang trigger bulanan tanggal 1 pukul 03:00 Asia/Makassar.
 * Trigger lama dengan handler runMonthlyArchiveJob dihapus lebih dulu.
 *
 * @return {{success: boolean, removed: number, handler: string, timezone: string, hour: number, day: number}}
 */
function installMonthlyArchiveTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;

  triggers.forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'runMonthlyArchiveJob') {
      ScriptApp.deleteTrigger(trigger);
      removed++;
    }
  });

  ScriptApp.newTrigger('runMonthlyArchiveJob')
    .timeBased()
    .onMonthDay(1)
    .atHour(3)
    .nearMinute(0)
    .inTimezone(CONFIG.TIMEZONE)
    .create();

  return {
    success: true,
    removed: removed,
    handler: 'runMonthlyArchiveJob',
    timezone: CONFIG.TIMEZONE,
    hour: 3,
    day: 1
  };
}

/**
 * Status trigger arsip bulanan.
 * @return {{active: boolean, handler: string, count: number}}
 */
function archiveTriggerStatus() {
  const triggers = ScriptApp.getProjectTriggers().filter(function (trigger) {
    return trigger.getHandlerFunction() === 'runMonthlyArchiveJob';
  });

  return {
    active: triggers.length > 0,
    handler: 'runMonthlyArchiveJob',
    count: triggers.length
  };
}
