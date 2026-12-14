/**
 * OutboundService.gs
 * ---------------------------------------------------------------------------
 * Modul 2 — Outbound (Picking, Dispatch, OTD).
 *
 * Stok_Gudang dipotong dan Kartu_Stok dicatat pada saat order masuk tahap
 * PICK / PICKING / PICKED. Status lanjutan (PACKING, CHECKED, DISPATCHED,
 * DELIVERED) tidak memotong stok lagi. Pembatalan setelah picking mengembalikan
 * stok melalui baris OUTBOUND_ROLLBACK pada Kartu_Stok.
 */

/**
 * @param {*} value Status mentah.
 * @return {string} Status huruf besar tanpa spasi tepi.
 */
function normalizeOutboundStatus_(value) {
  return normalizeText_(value).toUpperCase();
}

/**
 * @param {*} value Status mentah.
 * @param {string} group Nama grup pada OUTBOUND_STATUS_GROUPS.
 * @return {boolean} True bila status termasuk grup.
 */
function isOutboundStatusIn_(value, group) {
  const status = normalizeOutboundStatus_(value);
  return status !== '' && (OUTBOUND_STATUS_GROUPS[group] || []).indexOf(status) !== -1;
}

/** @param {*} value Status. @return {boolean} True bila DRAFT/PENDING. */
function isOutboundPendingStatus_(value) {
  return isOutboundStatusIn_(value, 'PENDING');
}

/** @param {*} value Status. @return {boolean} True bila PICK/PICKING/PICKED. */
function isOutboundPickStatus_(value) {
  return isOutboundStatusIn_(value, 'PICK');
}

/** @param {*} value Status. @return {boolean} True bila stok sudah dianggap terpotong. */
function isOutboundStockOutStatus_(value) {
  return isOutboundStatusIn_(value, 'STOCK_OUT');
}

/** @param {*} value Status. @return {boolean} True bila CANCELLED/VOID/BATAL. */
function isOutboundCancelledStatus_(value) {
  return isOutboundStatusIn_(value, 'CANCELLED');
}

/** @param {*} value Status. @return {boolean} True bila DELIVERED/COMPLETED/TERKIRIM. */
function isOutboundDeliveredStatus_(value) {
  return isOutboundStatusIn_(value, 'DELIVERED');
}

/** @param {*} value Status. @return {boolean} True bila sudah dispatch/terkirim. */
function isOutboundDispatchFinalStatus_(value) {
  return isOutboundStatusIn_(value, 'DISPATCH') || isOutboundDeliveredStatus_(value);
}

/** @param {*} value Status. @return {boolean} True bila masih dapat didispatch. */
function isOutboundDispatchableStatus_(value) {
  const status = normalizeOutboundStatus_(value);
  return status !== '' && !isOutboundCancelledStatus_(status) && !isOutboundDispatchFinalStatus_(status);
}

/**
 * Kunci idempotensi baris Outbound pada Kartu_Stok.
 *
 * @param {*} reference ID_Outbound atau No_DO.
 * @param {*} kodeSku Kode SKU.
 * @return {string} Kunci "REF|SKU" atau "REF".
 */
function outboundLedgerKey_(reference, kodeSku) {
  const ref = normalizeText_(reference).toUpperCase();
  const sku = normalizeText_(kodeSku).toUpperCase();

  if (!ref) return '';
  return sku ? ref + '|' + sku : ref;
}

/**
 * Seluruh transaksi Outbound_Log pada gudang aktif.
 *
 * @param {Object} ctx Context router.
 * @return {{warehouse: string, items: Array<Object>, total: number}}
 */
function getOutboundList(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
  const bulan = normalizeText_(getParam_(ctx, 'bulan') || getParam_(ctx, 'periode'));
  const dari = parseDateOnly_(getParam_(ctx, 'dari') || getParam_(ctx, 'fromDate')) || '';
  const sampai = parseDateOnly_(getParam_(ctx, 'sampai') || getParam_(ctx, 'toDate')) || '';
  const search = normalizeText_(getParam_(ctx, 'search'));

  const rawItems = records.rows.map(function (row) {
    return row.record;
  });

  const searched = rawItems.filter(function (item) {
    return matchesSearchBackend_(item, search, [
      'ID_Outbound', 'No_DO', 'Tujuan_Customer', 'Kode_SKU',
      'Nama_Barang', 'Status_Kirim', 'Status_OTD'
    ]);
  });

  let items;
  if (dari || sampai) {
    items = searched.filter(function (item) {
      var tgl = parseDateOnly_(outboundEffectiveDate_(item));
      if (!tgl) return false;
      if (dari && tgl < dari) return false;
      if (sampai && tgl > sampai) return false;
      return true;
    });
  } else {
    items = filterOutboundByMonth_(searched, bulan);
  }
  const summary = summarizeOutboundOrders_(items);

  return {
    warehouse: warehouse,
    items: items,
    total: items.length,
    summary: summary,
    meta: buildListMeta_(bulan, rawItems.length, items.length)
  };
}

/**
 * Tanggal efektif satu baris Outbound_Log untuk pengelompokan bulan.
 * @param {Object} item Baris Outbound_Log.
 * @return {string} Tanggal mentah.
 */
function outboundEffectiveDate_(item) {
  if (!item) return '';
  return normalizeText_(item.Tanggal_Order) ||
    normalizeText_(item.Tanggal_Pick) ||
    normalizeText_(item.Tanggal_Dispatch);
}

/**
 * Status order yang masih terbuka sehingga selalu ditampilkan lintas bulan.
 * @param {string} status Status_Kirim ternormalisasi.
 * @return {boolean} True bila belum final.
 */
function isOutboundMonthOpenStatus_(status) {
  const value = normalizeOutboundStatus_(status);
  if (!value) return true;
  return !isOutboundDeliveredStatus_(value) && !isOutboundCancelledStatus_(value);
}

/**
 * Menyaring baris Outbound_Log per grup No_DO berdasarkan bulan efektif.
 * Grup yang memiliki order terbuka selalu dipertahankan.
 *
 * @param {Array<Object>} items Baris Outbound_Log.
 * @param {*} bulan Bulan YYYY-MM.
 * @return {Array<Object>} Baris hasil filter.
 */
function filterOutboundByMonth_(items, bulan) {
  const list = Array.isArray(items) ? items : [];
  const target = normalizeMonthYYYYMM_(bulan);

  if (!target) return list.slice();

  const groups = [];
  const index = {};

  list.forEach(function (item) {
    const noDo = normalizeText_(item.No_DO).toUpperCase();
    const idOutbound = normalizeText_(item.ID_Outbound).toUpperCase();
    const key = noDo || idOutbound || ('#ANON-' + groups.length);

    if (!index[key]) {
      index[key] = { key: key, items: [] };
      groups.push(index[key]);
    }

    index[key].items.push(item);
  });

  return groups.filter(function (group) {
    return group.items.some(function (item) {
      if (isOutboundMonthOpenStatus_(item.Status_Kirim)) return true;
      return normalizeMonthYYYYMM_(outboundEffectiveDate_(item)) === target;
    });
  }).reduce(function (all, group) {
    return all.concat(group.items);
  }, []);
}

function summarizeOutboundOrders_(items) {
  const orders = {};
  (items || []).forEach(function (item) {
    const noDo = normalizeText_(item.No_DO).toUpperCase();
    if (!noDo) return;
    if (!orders[noDo]) orders[noDo] = { statuses: {}, otd: {} };
    const status = normalizeText_(item.Status_Kirim).toUpperCase();
    if (status) orders[noDo].statuses[status] = true;
    const otd = normalizeText_(item.Status_OTD).toUpperCase();
    if (otd) orders[noDo].otd[otd] = true;
  });
  const summary = { totalOrder: 0, dalamProses: 0, delivered: 0, onTime: 0, delay: 0, otdRate: 0 };
  Object.keys(orders).forEach(function (key) {
    const order = orders[key];
    const statuses = Object.keys(order.statuses);
    const delivered = statuses.some(function (status) {
      return isOutboundDeliveredStatus_(status);
    });
    const inProgress = statuses.some(function (status) {
      return isOutboundStockOutStatus_(status) && !isOutboundDeliveredStatus_(status);
    });

    summary.totalOrder++;
    if (inProgress) summary.dalamProses++;
    if (delivered) {
      summary.delivered++;
      if (order.otd.ON_TIME) summary.onTime++;
      else if (order.otd.DELAY) summary.delay++;
    }
  });
  summary.otdRate = summary.delivered ? Math.round(summary.onTime * 100 / summary.delivered) : 0;
  return summary;
}

function getOutboundSummary(ctx) {
  const result = getOutboundList(ctx);
  return { warehouse: result.warehouse, summary: result.summary };
}

/* --------------------------------------------------------------------------
 * Master Lead Time per Outlet (DB_MASTER — tab Master_Outlet)
 * ------------------------------------------------------------------------ */

const OUTLET_CONFIG = {
  COLUMNS: ['ID_Outlet', 'Nama_Outlet', 'Wilayah_Kota', 'Lead_Time_Hari', 'Status_Aktif'],
  ID_PREFIX: 'OUTL-',
  ID_PATTERN: /^OUTL-(\d+)$/i,
  STATUSES: ['AKTIF', 'NONAKTIF'],
  DEFAULT_LEAD_TIME: 0,
  MAX_LEAD_TIME: 365,
  NAMA_MAX_LENGTH: 150,
  WILAYAH_MAX_LENGTH: 100,
  RECALC_SCOPES: ['ACTIVE_ONLY', 'ALL']
};

/**
 * Memastikan tab Master_Outlet tersedia pada DB_MASTER.
 * Tab hanya dibuat (beserta header A–E) jika belum ada; header yang sudah ada
 * tidak pernah ditimpa agar pengaturan lead time tidak hilang.
 *
 * @return {Object} Hasil readSheetRecords_ untuk Master_Outlet.
 * @throws {Error} AppError 500 jika kolom wajib tidak lengkap.
 */
function ensureMasterOutletSheet() {
  const spreadsheet = getMasterSpreadsheet_();
  const sheetName = CONFIG.TABS.MASTER_OUTLET;
  let sheet = spreadsheet.getSheetByName(sheetName);

  if (!sheet) {
    sheet = spreadsheet.insertSheet(sheetName);
  }

  const headerWidth = OUTLET_CONFIG.COLUMNS.length;
  const currentHeaders = sheet.getRange(1, 1, 1, headerWidth).getDisplayValues()[0] || [];
  const isBlank = currentHeaders.every(function (value) {
    return normalizeText_(value) === '';
  });

  if (isBlank) {
    sheet.getRange(1, 1, 1, headerWidth).setValues([OUTLET_CONFIG.COLUMNS.slice()]);
    sheet.setFrozenRows(1);
    invalidateSheetRecordsCache_(sheet);
  }

  const records = readSheetRecords_(spreadsheet, sheetName);
  assertOutletColumns_(records);
  return records;
}

/**
 * Membaca Master_Outlet tanpa membuat tab (aman dipakai pada jalur dispatch).
 * Jika tab belum ada, hasil berisi sheet = null.
 *
 * @return {Object} Hasil readSheetRecords_ untuk Master_Outlet.
 */
function readMasterOutletRecords_() {
  return readSheetRecords_(getMasterSpreadsheet_(), CONFIG.TABS.MASTER_OUTLET);
}

/**
 * Memastikan seluruh kolom Master_Outlet tersedia.
 *
 * @param {Object} records Hasil readSheetRecords_.
 * @throws {Error} AppError 500 jika ada kolom yang hilang.
 */
function assertOutletColumns_(records) {
  OUTLET_CONFIG.COLUMNS.forEach(function (header) {
    const columnIndex = records.headerIndex[header];

    if (columnIndex === undefined || columnIndex === null) {
      throw createAppError(
        500,
        'Kolom ' + header + ' tidak ditemukan pada tab ' + CONFIG.TABS.MASTER_OUTLET + ' di DB_MASTER.'
      );
    }
  });
}

/**
 * Menambahkan outlet baru dari kolom Tujuan_Customer Outbound_Log kedua gudang.
 *
 * Fungsi ini READ-ONLY terhadap DB_CV_EPIC & DB_PT_GEA: hanya membaca
 * Tujuan_Customer dan menulis ke Master_Outlet di DB_MASTER. Nama outlet yang
 * sudah terdaftar (case-insensitive) dilewati, outlet baru memakai
 * Lead_Time_Hari = 0 dan Status_Aktif = "AKTIF".
 *
 * @return {{addedCount: number, addedOutlets: Array<string>, total: number}}
 */
function syncMasterOutletsFromLogs() {
  const lock = LockService.getScriptLock();

  try {
    lock.waitLock(15000);

    const records = ensureMasterOutletSheet();
    const knownNames = {};
    let maxSequence = 0;

    records.rows.forEach(function (row) {
      const nameKey = normalizeText_(row.record.Nama_Outlet).toUpperCase();

      if (nameKey) knownNames[nameKey] = true;

      const idMatch = normalizeText_(row.record.ID_Outlet).match(OUTLET_CONFIG.ID_PATTERN);

      if (idMatch) {
        const sequence = parseInt(idMatch[1], 10);

        if (!isNaN(sequence) && sequence > maxSequence) maxSequence = sequence;
      }
    });

    const addedOutlets = [];
    const seenNames = {};

    OPERATIONAL_WAREHOUSE_CODES.forEach(function (code) {
      const spreadsheet = getWarehouseSpreadsheet_(code);
      const outbound = readSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);

      if (!outbound.sheet) return;

      outbound.rows.forEach(function (row) {
        const name = normalizeText_(row.record.Tujuan_Customer);

        if (!name) return;

        const nameKey = name.toUpperCase();

        if (knownNames[nameKey] || seenNames[nameKey]) return;

        seenNames[nameKey] = true;
        addedOutlets.push(name);
      });
    });

    if (addedOutlets.length) {
      const startRow = records.sheet.getLastRow() + 1;
      const newRows = addedOutlets.map(function (name) {
        maxSequence++;
        return [
          OUTLET_CONFIG.ID_PREFIX + String(maxSequence).padStart(3, '0'),
          name,
          '',
          OUTLET_CONFIG.DEFAULT_LEAD_TIME,
          'AKTIF'
        ];
      });

      records.sheet
        .getRange(startRow, 1, newRows.length, OUTLET_CONFIG.COLUMNS.length)
        .setValues(newRows);
      invalidateSheetRecordsCache_(records);
    }

    return {
      addedCount: addedOutlets.length,
      addedOutlets: addedOutlets,
      total: records.rows.length + addedOutlets.length
    };
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

/**
 * Peta lead time per nama outlet (key: nama uppercase + trim).
 * Nama duplikat memakai baris pertama agar hasil deterministik.
 *
 * @return {Object<string, number>} Peta lead time dalam hari kalender.
 */
function buildOutletLeadTimeMap_() {
  const records = readMasterOutletRecords_();
  const map = {};

  records.rows.forEach(function (row) {
    const nameKey = normalizeText_(row.record.Nama_Outlet).toUpperCase();

    if (!nameKey) return;
    if (Object.prototype.hasOwnProperty.call(map, nameKey)) return;

    const days = normalizeLeadTimeDays_(row.record.Lead_Time_Hari, OUTLET_CONFIG.DEFAULT_LEAD_TIME);
    map[nameKey] = days;
    const idKey = normalizeText_(row.record.ID_Outlet).toUpperCase();
    if (idKey && !Object.prototype.hasOwnProperty.call(map, idKey)) map[idKey] = days;
  });

  return map;
}

/**
 * Lead time satu outlet berdasarkan Tujuan_Customer.
 * Pencocokan case-insensitive dengan trim; outlet tidak dikenal = 0 hari.
 *
 * @param {Object} leadTimeMap Hasil buildOutletLeadTimeMap_.
 * @param {*} namaOutlet Nama outlet/tujuan customer.
 * @return {number} Lead time hari kalender.
 */
function lookupOutletLeadTime_(leadTimeMap, namaOutlet) {
  const nameKey = normalizeText_(namaOutlet).toUpperCase();

  if (!nameKey || !leadTimeMap) return OUTLET_CONFIG.DEFAULT_LEAD_TIME;

  return Object.prototype.hasOwnProperty.call(leadTimeMap, nameKey)
    ? leadTimeMap[nameKey]
    : OUTLET_CONFIG.DEFAULT_LEAD_TIME;
}

/** Ensure the warehouse log can persist the actual dispatch date. */
function ensureOutboundDispatchColumn_(records) {
  if (records.headerIndex.Tanggal_Dispatch !== undefined) return;
  const column = records.headers.length + 1;
  records.sheet.getRange(1, column).setValue('Tanggal_Dispatch');
  records.headers.push('Tanggal_Dispatch');
  records.headerIndex.Tanggal_Dispatch = column - 1;
  records.rows.forEach(function (row) { row.record.Tanggal_Dispatch = ''; });
  invalidateSheetRecordsCache_(records);
}

/**
 * @param {*} namaOutlet Nama outlet.
 * @return {number} Lead time hari kalender (default 0).
 */
function getOutletLeadTimeDays(namaOutlet) {
  return lookupOutletLeadTime_(buildOutletLeadTimeMap_(), namaOutlet);
}

/**
 * Normalisasi nilai lead time dari sheet menjadi bilangan bulat >= 0.
 *
 * @param {*} value Nilai mentah.
 * @param {number} [fallback] Nilai jika kosong/tidak valid.
 * @return {number} Lead time hari.
 */
function normalizeLeadTimeDays_(value, fallback) {
  const defaultValue = fallback === undefined ? OUTLET_CONFIG.DEFAULT_LEAD_TIME : fallback;

  if (normalizeText_(value) === '') return defaultValue;

  const number = toNumber_(value);

  if (!isFinite(number) || number < 0) return defaultValue;

  return Math.min(Math.round(number), OUTLET_CONFIG.MAX_LEAD_TIME);
}

/**
 * Menambahkan hari kalender pada tanggal ISO (YYYY-MM-DD).
 * Perhitungan memakai aritmetika UTC agar bebas pergeseran zona waktu.
 *
 * @param {*} tanggalAwal Tanggal awal (Date/serial/ISO/dd-mm-yyyy).
 * @param {number} hari Jumlah hari kalender.
 * @return {string} Tanggal hasil format YYYY-MM-DD ('' jika tidak valid).
 */
function addCalendarDays_(tanggalAwal, hari) {
  const baseIso = parseDateOnly_(tanggalAwal);

  if (!baseIso) return '';

  const parts = baseIso.split('-');
  const days = normalizeLeadTimeDays_(hari, 0);
  const millis = Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])) + (days * 86400000);
  const next = new Date(millis);

  if (isNaN(next.getTime())) return '';

  return next.getUTCFullYear() + '-' + pad2_(next.getUTCMonth() + 1) + '-' + pad2_(next.getUTCDate());
}

/**
 * Membandingkan tanggal murni (YYYY-MM-DD) aktual vs target.
 *
 * @param {*} tglAktual Tanggal aktual tiba.
 * @param {*} tglTarget Tanggal target kirim.
 * @return {string} "ON_TIME", "DELAY", atau "" jika salah satu tidak valid.
 */
function resolveOtdStatus_(tglAktual, tglTarget) {
  const actual = parseDateOnly_(tglAktual);
  const target = parseDateOnly_(tglTarget);

  if (!actual || !target) return '';

  return actual > target ? 'DELAY' : 'ON_TIME';
}

/**
 * Daftar seluruh outlet beserta lead time, diurutkan A–Z berdasarkan Nama_Outlet.
 * Selalu menyinkronkan nama outlet baru dari Outbound_Log lebih dulu.
 *
 * @param {Object} ctx Context router (tidak digunakan langsung).
 * @return {{items: Array<Object>, total: number, addedFromLogs: number}}
 */
function getOutletLeadTimeList(ctx) {
  const sync = syncMasterOutletsFromLogs();
  const records = readMasterOutletRecords_();

  const items = records.rows
    .map(function (row) {
      return toOutletItem_(row.record);
    })
    .filter(function (item) {
      return item.Nama_Outlet !== '';
    })
    .sort(function (a, b) {
      const left = a.Nama_Outlet.toUpperCase();
      const right = b.Nama_Outlet.toUpperCase();

      if (left < right) return -1;
      if (left > right) return 1;

      const leftId = a.ID_Outlet.toUpperCase();
      const rightId = b.ID_Outlet.toUpperCase();

      if (leftId < rightId) return -1;
      if (leftId > rightId) return 1;
      return 0;
    });

  return {
    items: items,
    total: items.length,
    addedFromLogs: sync.addedCount
  };
}

/**
 * Menambah outlet baru atau memperbarui lead time/wilayah/status outlet.
 *
 * Parameter: idOutlet, namaOutlet, wilayahKota, leadTimeHari, statusAktif.
 * Outlet dicari berdasarkan idOutlet lalu namaOutlet (case-insensitive).
 *
 * @param {Object} ctx Context router.
 * @return {{outlet: Object, created: boolean}}
 */
function saveOutletLeadTime(ctx) {
  const lock = LockService.getScriptLock();

  try {
    lock.waitLock(15000);

    const idInput = normalizeText_(getOptionalParam_(ctx, 'idOutlet'));
    const namaOutlet = validateOutletName_(getRequiredParam_(ctx, 'namaOutlet'));
    const wilayahInput = normalizeText_(getOptionalParam_(ctx, 'wilayahKota'));
    const leadTimeInput = parseLeadTimeInput_(getOptionalParam_(ctx, 'leadTimeHari'));
    const statusInput = normalizeText_(getOptionalParam_(ctx, 'statusAktif'));

    if (wilayahInput.length > OUTLET_CONFIG.WILAYAH_MAX_LENGTH) {
      throw createAppError(
        400,
        'Wilayah kota maksimal ' + OUTLET_CONFIG.WILAYAH_MAX_LENGTH + ' karakter.'
      );
    }

    const records = ensureMasterOutletSheet();
    let targetRow = idInput ? findRowByValue_(records, 'ID_Outlet', idInput, true) : null;

    if (!targetRow) {
      targetRow = findRowByValue_(records, 'Nama_Outlet', namaOutlet, true);
    }

    if (targetRow) {
      const fields = {};

      if (wilayahInput !== '') {
        fields.Wilayah_Kota = wilayahInput;
      }

      if (leadTimeInput !== null) {
        fields.Lead_Time_Hari = leadTimeInput;
      }

      if (statusInput !== '') {
        fields.Status_Aktif = validateOutletStatus_(statusInput);
      }

      if (Object.keys(fields).length === 0) {
        throw createAppError(
          400,
          'Tidak ada data perubahan yang dikirim. Isi leadTimeHari, wilayahKota, atau statusAktif.'
        );
      }

      updateRecordFields_(records, targetRow.rowNumber, fields);

      return {
        outlet: toOutletItem_(Object.assign({}, targetRow.record, fields)),
        created: false
      };
    }

    const newId = validateOutletId_(idInput || generateOutletId_(records));
    const record = {
      ID_Outlet: newId,
      Nama_Outlet: namaOutlet,
      Wilayah_Kota: wilayahInput,
      Lead_Time_Hari: leadTimeInput === null ? OUTLET_CONFIG.DEFAULT_LEAD_TIME : leadTimeInput,
      Status_Aktif: statusInput === ''
        ? 'AKTIF'
        : validateOutletStatus_(statusInput)
    };

    appendRecordToRecords_(records, record);

    return {
      outlet: toOutletItem_(record),
      created: true
    };
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

/**
 * Menghitung ulang target tiba dan Status_OTD pada Outbound_Log gudang aktif.
 *
 * Target = Tanggal_Dispatch (fallback Tanggal_Order historis) + Lead_Time_Hari outlet.
 *
 * @param {Object} ctx Context router.
 * @return {{warehouse: string, scope: string, processedCount: number, updatedCount: number, onTimeCount: number, delayCount: number}}
 */
function recalcOutboundOtd(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const scopeInput = normalizeText_(getOptionalParam_(ctx, 'scope')).toUpperCase();
  const scope = scopeInput || 'ACTIVE_ONLY';

  if (OUTLET_CONFIG.RECALC_SCOPES.indexOf(scope) === -1) {
    throw createAppError(400, 'Parameter scope harus ACTIVE_ONLY atau ALL.');
  }

  const lock = LockService.getScriptLock();

  try {
    lock.waitLock(20000);

    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
    ensureOutboundDispatchColumn_(records);
    const leadTimeMap = buildOutletLeadTimeMap_();
    const targetRows = records.rows.filter(function (row) {
      if (scope === 'ALL') return true;

      return normalizeText_(row.record.Status_Kirim).toUpperCase() !== 'DELIVERED';
    });

    let updatedCount = 0;
    let onTimeCount = 0;
    let delayCount = 0;

    const values = targetRows.map(function (row) {
      const record = row.record;
      const leadTime = lookupOutletLeadTime_(leadTimeMap, record.Tujuan_Customer || record.Kode_Outlet);
      const dispatchDate = parseDateOnly_(record.Tanggal_Dispatch) || resolveDispatchDate_(record);
      const targetDate = addCalendarDays_(dispatchDate, leadTime);
      const actualDate = parseDateOnly_(record.Tgl_Aktual_Tiba);
      const currentOtd = normalizeText_(record.Status_OTD).toUpperCase();
      let statusOtd = currentOtd;

      if (actualDate && targetDate) {
        statusOtd = resolveOtdStatus_(actualDate, targetDate);

        if (statusOtd === 'ON_TIME') onTimeCount++;
        else if (statusOtd === 'DELAY') delayCount++;
      }

      if (
        targetDate !== normalizeText_(record.Tgl_Target_Kirim) ||
        statusOtd !== currentOtd
      ) {
        updatedCount++;
      }

      const next = Object.assign({}, record, {
        Tanggal_Dispatch: dispatchDate,
        Tgl_Target_Kirim: targetDate,
        Status_OTD: statusOtd
      });

      return records.headers.map(function (header) {
        if (!header) return '';
        return Object.prototype.hasOwnProperty.call(next, header) ? next[header] : '';
      });
    });

    writeRecordRowsByNumber_(records, targetRows, values);

    return {
      warehouse: warehouse,
      scope: scope,
      processedCount: targetRows.length,
      updatedCount: updatedCount,
      onTimeCount: onTimeCount,
      delayCount: delayCount
    };
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

/**
 * Tanggal dasar historis perhitungan target pada Outbound_Log.
 * Tanggal_Order dipakai sebagai fallback untuk baris lama tanpa dispatch date.
 *
 * @param {Object} record Record Outbound_Log.
 * @return {string} Tanggal YYYY-MM-DD.
 */
function resolveDispatchDate_(record) {
  const source = record || {};

  return parseDateOnly_(source.Tanggal_Order) || currentDate_();
}

/**
 * @param {Object} record Record Master_Outlet.
 * @return {{ID_Outlet: string, Nama_Outlet: string, Wilayah_Kota: string, Lead_Time_Hari: number, Status_Aktif: string}}
 */
function toOutletItem_(record) {
  const source = record || {};

  return {
    ID_Outlet: normalizeText_(source.ID_Outlet),
    Nama_Outlet: normalizeText_(source.Nama_Outlet),
    Wilayah_Kota: normalizeText_(source.Wilayah_Kota),
    Lead_Time_Hari: normalizeLeadTimeDays_(source.Lead_Time_Hari, OUTLET_CONFIG.DEFAULT_LEAD_TIME),
    Status_Aktif: normalizeText_(source.Status_Aktif).toUpperCase()
  };
}

/**
 * Memvalidasi nama outlet.
 *
 * @param {*} value Nama outlet mentah.
 * @return {string} Nama tervalidasi.
 * @throws {Error} AppError 400 jika kosong/terlalu panjang.
 */
function validateOutletName_(value) {
  const name = normalizeText_(value);

  if (!name) {
    throw createAppError(400, 'Nama outlet wajib diisi.');
  }

  if (name.length > OUTLET_CONFIG.NAMA_MAX_LENGTH) {
    throw createAppError(400, 'Nama outlet maksimal ' + OUTLET_CONFIG.NAMA_MAX_LENGTH + ' karakter.');
  }

  return name;
}

/**
 * Memvalidasi status aktif outlet.
 *
 * @param {*} value Status mentah.
 * @return {string} AKTIF/NONAKTIF.
 * @throws {Error} AppError 400 jika di luar enum.
 */
function validateOutletStatus_(value) {
  const status = normalizeText_(value).toUpperCase();

  if (OUTLET_CONFIG.STATUSES.indexOf(status) === -1) {
    throw createAppError(400, 'Status aktif harus AKTIF atau NONAKTIF.');
  }

  return status;
}

/**
 * Memvalidasi ID outlet.
 *
 * @param {*} value ID mentah.
 * @return {string} ID tervalidasi.
 * @throws {Error} AppError 400 jika kosong/mengandung karakter tidak aman.
 */
function validateOutletId_(value) {
  const id = normalizeText_(value);

  if (!id) {
    throw createAppError(400, 'ID outlet wajib diisi.');
  }

  if (!/^[A-Za-z0-9._-]+$/.test(id)) {
    throw createAppError(400, 'Format idOutlet tidak valid.');
  }

  return id;
}

/**
 * Membaca parameter leadTimeHari.
 *
 * @param {*} value Nilai mentah.
 * @return {number|null} Null jika tidak dikirim, atau bilangan bulat 0..365.
 * @throws {Error} AppError 400 jika bukan bilangan bulat valid.
 */
function parseLeadTimeInput_(value) {
  const text = normalizeText_(value);

  if (text === '') return null;

  if (!/^\d+$/.test(text)) {
    throw createAppError(400, 'leadTimeHari harus berupa bilangan bulat 0 atau lebih.');
  }

  const days = parseInt(text, 10);

  if (days > OUTLET_CONFIG.MAX_LEAD_TIME) {
    throw createAppError(
      400,
      'leadTimeHari maksimal ' + OUTLET_CONFIG.MAX_LEAD_TIME + ' hari.'
    );
  }

  return days;
}

/**
 * Membuat ID_Outlet berikutnya, misal OUTL-001 -> OUTL-002.
 *
 * @param {Object} records Hasil readSheetRecords_ Master_Outlet.
 * @return {string} ID baru.
 */
function generateOutletId_(records) {
  let max = 0;

  records.rows.forEach(function (row) {
    const match = normalizeText_(row.record.ID_Outlet).match(OUTLET_CONFIG.ID_PATTERN);

    if (!match) return;

    const sequence = parseInt(match[1], 10);

    if (!isNaN(sequence) && sequence > max) max = sequence;
  });

  return OUTLET_CONFIG.ID_PREFIX + String(max + 1).padStart(3, '0');
}

/**
 * Membuat order picking baru (Status_Kirim = PICKED).
 *
 * @param {Object} ctx Context router.
 * @return {Object} Order yang dibuat.
 */
function createPicking(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const noDo = normalizeText_(getRequiredParam_(ctx, 'noDo'));
  const tujuanCustomer = normalizeText_(getRequiredParam_(ctx, 'tujuanCustomer'));
  const kodeSku = normalizeText_(getRequiredParam_(ctx, 'kodeSku'));
  const qty = parsePositiveQty_(getRequiredParam_(ctx, 'qty'), 'Qty');
  const tglTargetKirim = normalizeText_(getRequiredParam_(ctx, 'tglTargetKirim'));
  const pic = getSessionPic_(ctx);
  let deductionResult = null;

  if (!isValidIsoDate_(tglTargetKirim)) {
    throw createAppError(400, 'Format tglTargetKirim harus yyyy-MM-dd dan merupakan tanggal yang valid.');
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(15000)) {
    throw createAppError(409, 'Picking lain sedang diproses. Coba lagi beberapa saat.');
  }

  try {
    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const stock = getStockSnapshot_(spreadsheet, kodeSku);
    const totalTersedia = toNumber_(stock.saldoAwal) + toNumber_(stock.stokKarantina);

    if (!stock.row || totalTersedia < qty) {
      throw createAppError(
        400,
        'Stok untuk SKU ' + kodeSku + ' tidak mencukupi. Tersedia aktif: ' + toNumber_(stock.saldoAwal) +
        ', karantina: ' + toNumber_(stock.stokKarantina) + ', total: ' + totalTersedia + ', dibutuhkan: ' + qty + '.'
      );
    }

    const outboundRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
    ensureOutboundDispatchColumn_(outboundRecords);
    const idOutbound = generateSequenceId_(outboundRecords, 'ID_Outbound', 'OUT');
    const namaBarang = stock.namaBarang || resolveItemName_(kodeSku, '');
    const tanggalOrder = currentTimestamp_();
    const record = {
      ID_Outbound: idOutbound,
      Tanggal_Order: tanggalOrder,
      Tanggal_Pick: tanggalOrder,
      No_DO: noDo,
      Tujuan_Customer: tujuanCustomer,
      Kode_SKU: stock.kodeSku || kodeSku,
      Nama_Barang: namaBarang,
      Qty: qty,
      Tanggal_Dispatch: '',
      Tgl_Target_Kirim: tglTargetKirim,
      Tgl_Aktual_Tiba: '',
      Status_OTD: '',
      Status_Kirim: 'PICKED',
      Link_PDF: ''
    };

    appendRecordToRecords_(outboundRecords, record);
    const newRowNumber = outboundRecords.sheet.getLastRow();

    try {
      // Gunakan fungsi atomik potong stok untuk PICK
      const dedResult = applyOutboundPickStockDeduction_(spreadsheet, record, qty, {
        warehouse: warehouse,
        pic: pic,
        timestamp: tanggalOrder
      });

      if (!dedResult.deducted) {
        // Jika gagal dipotong (idempotens atau error), hapus order PICKED yang baru dibuat
        try { outboundRecords.sheet.deleteRow(newRowNumber); } catch (ignored) {}
        invalidateSheetRecordsCache_(outboundRecords);
        throw createAppError(
          400,
          dedResult.message || 'Gagal memotong stok saat membuat picking.'
        );
      }
      deductionResult = dedResult;
    } catch (error) {
      // Jangan tinggalkan order PICKED tanpa pemotongan stok jika penulisan gagal.
      try { outboundRecords.sheet.deleteRow(newRowNumber); } catch (ignored) {}
      invalidateSheetRecordsCache_(outboundRecords);
      throw error;
    }

    return {
      warehouse: warehouse,
      idOutbound: idOutbound,
      noDo: noDo,
      tujuanCustomer: tujuanCustomer,
      kodeSku: stock.kodeSku || kodeSku,
      namaBarang: namaBarang,
      qty: qty,
      tglTargetKirim: tglTargetKirim,
      statusKirim: 'PICKED',
      idMutasi: deductionResult.mutationId,
      stokTerpotong: deductionResult.deducted ? 1 : 0
    };
  } finally {
    try { lock.releaseLock(); } catch (error) {}
  }
}

/**
 * Dispatch order PICKED: simpan PDF, potong Stok_Aktif, catat OUTBOUND.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan dispatch.
 */
function dispatchOutbound(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const pdfBase64 = getOptionalParam_(ctx, 'fileBase64') || getOptionalParam_(ctx, 'pdfBase64');
  const pdfFileName = normalizeText_(getOptionalParam_(ctx, 'fileName') || getOptionalParam_(ctx, 'pdfFileName'));

  // Upload PDF diselesaikan sebelum ScriptLock diambil agar lock tidak
  // menahan seluruh transaksi stok selama operasi Drive.
  let linkPdf = '';
  if (pdfBase64 && pdfFileName) {
    linkPdf = savePdfFile_(warehouse, pdfBase64, pdfFileName).getUrl();
  }

  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(15000)) throw createAppError(409, 'Dispatch lain sedang diproses. Coba lagi beberapa saat.');
    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const outboundRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
    ensureOutboundDispatchColumn_(outboundRecords);
    const requestedDo = normalizeText_(getOptionalParam_(ctx, 'noDo'));
    const idOutbound = normalizeText_(getOptionalParam_(ctx, 'idOutbound'));
    let noDo = requestedDo;
    if (!noDo && idOutbound) {
      const idRow = findRowByValue_(outboundRecords, 'ID_Outbound', idOutbound, true);
      if (idRow) noDo = normalizeText_(idRow.record.No_DO);
    }
    if (!noDo) throw createAppError(400, 'Parameter noDo atau idOutbound wajib diisi.');

    // Semua baris yang belum final dapat didispatch. Baris PICKED sudah
    // terpotong stoknya pada tahap picking; baris PENDING yang langsung
    // didispatch akan dipotong sekali oleh applyOutboundStockMovements_.
    const dispatchRows = outboundRecords.rows.filter(function (row) {
      return normalizeText_(row.record.No_DO).toUpperCase() === noDo.toUpperCase() &&
        isOutboundDispatchableStatus_(row.record.Status_Kirim);
    });
    if (!dispatchRows.length) throw createAppError(400, 'Tidak ada item yang dapat didispatch untuk No_DO ' + noDo + '.');

    dispatchRows.forEach(function (row) {
      const sku = normalizeText_(row.record.Kode_SKU);
      const qty = toNumber_(row.record.Qty);
      if (!sku || !(qty > 0)) throw createAppError(400, 'SKU atau Qty tidak valid pada order ' + noDo + '.');
    });

    const dispatchInput = normalizeText_(getOptionalParam_(ctx, 'tglDispatch') || getOptionalParam_(ctx, 'tanggalDispatch') || getOptionalParam_(ctx, 'tglKirim'));
    if (dispatchInput && !isValidIsoDate_(dispatchInput)) throw createAppError(400, 'Format tanggal dispatch harus yyyy-MM-dd.');
    const pic = getSessionPic_(ctx);
    const timestamp = currentTimestamp_();
    const dispatchDate = parseDateOnly_(dispatchInput) || parseDateOnly_(timestamp) || currentDate_();
    const leadTimeMap = buildOutletLeadTimeMap_();

    // Idempotensi: baris PICKED dilewati karena stoknya sudah dipotong saat
    // picking. Baris PENDING/PICKING yang belum tercatat akan dipotong di sini.
    const movement = applyOutboundStockMovements_(spreadsheet, dispatchRows.map(function (row) {
      return {
        record: row.record,
        targetStatus: 'DISPATCHED',
        previousStatus: row.record.Status_Kirim
      };
    }), {
      warehouse: warehouse,
      pic: pic,
      timestamp: timestamp
    });

    const updates = dispatchRows.map(function (row) {
      const leadTime = lookupOutletLeadTime_(leadTimeMap, row.record.Tujuan_Customer || row.record.Kode_Outlet);
      const computedTarget = addCalendarDays_(dispatchDate, leadTime);
      return outboundRecords.headers.map(function (header) {
        let value = row.record[header] === undefined ? '' : row.record[header];
        if (header === 'Status_Kirim') value = 'DISPATCHED';
        if (header === 'Link_PDF' && linkPdf) value = linkPdf;
        if (header === 'Tanggal_Dispatch') value = dispatchDate;
        if (header === 'Tgl_Target_Kirim' || header === 'Target_Tiba') value = computedTarget;
        return value;
      });
    });
    writeRecordRowsByNumber_(outboundRecords, dispatchRows, updates);

    const firstLeadTime = lookupOutletLeadTime_(leadTimeMap, dispatchRows[0].record.Tujuan_Customer || dispatchRows[0].record.Kode_Outlet);

    return {
      warehouse: warehouse,
      noDo: noDo,
      syncedCount: dispatchRows.length,
      itemCount: dispatchRows.length,
      idMutasi: movement.mutationIds,
      linkPdf: linkPdf || null,
      tglDispatch: dispatchDate,
      tglTargetKirim: addCalendarDays_(dispatchDate, firstLeadTime),
      targetTiba: addCalendarDays_(dispatchDate, firstLeadTime),
      leadTimeHari: firstLeadTime,
      statusKirim: 'DISPATCHED',
      stokTerpotong: movement.deductedCount
    };
  } finally { try { lock.releaseLock(); } catch (e) {} }
}

/**
 * Menerapkan mutasi stok untuk satu atau beberapa transisi status Outbound.
 *
 * Aturan:
 *  - Target PICK/PICKING/PICKED atau status stok-keluar lain dari status
 *    non-stok-keluar -> potong stok sekali dan catat OUTBOUND.
 *  - Target status lanjutan dari status yang sudah stok-keluar -> tidak
 *    memotong lagi (idempoten).
 *  - Target CANCELLED/VOID -> kembalikan stok yang pernah dipotong melalui
 *    baris OUTBOUND_ROLLBACK.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang.
 * @param {Array<{record: Object, targetStatus: string, previousStatus?: string, forceDeduct?: boolean}>} operations Transisi.
 * @param {{warehouse?: string, pic?: string, timestamp?: string}} [options] Opsi audit.
 * @return {{deductedCount: number, rolledBackCount: number, skippedCount: number, mutationIds: Array<string>, details: Array<Object>}}
 */
/**
 * Konsumsi layer FIFO untuk satu baris outbound.
 *
 * Dipanggil setelah stok/Kartu_Stok tertulis. Bila HppService belum dimuat
 * (unit test lama), integrasi dilewati. Kegagalan HPP tidak boleh membatalkan
 * pemotongan stok operasional yang sudah selesai.
 *
 * @param {string} warehouse Kode EPIC/GEA.
 * @param {string} kodeSku Kode SKU.
 * @param {string} referensiId ID_Outbound/No_DO.
 * @param {number} qty Qty keluar.
 * @param {string} pic Nama pelaku.
 * @param {string} timestamp Waktu transaksi.
 */
function applyOutboundHppConsumption_(warehouse, kodeSku, referensiId, qty, pic, timestamp) {
  const entitas = normalizeText_(warehouse).toUpperCase();

  if (typeof HppService === 'undefined' || !HppService || typeof HppService.consume !== 'function') return;
  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(entitas) === -1) return;

  try {
    HppService.consume({
      entitas: entitas,
      kodeSku: kodeSku,
      jenisTransaksi: 'OUTBOUND',
      referensiId: referensiId,
      qtyKeluar: qty,
      tanggal: timestamp,
      pic: pic
    });
    HppService.refresh(entitas, kodeSku, pic);
  } catch (error) {
    console.warn('[OUTBOUND][HPP] Gagal mengonsumsi layer ' + referensiId + '/' + kodeSku + ': ' +
      (error && error.message ? error.message : String(error)));
  }
}

/**
 * Mengembalikan layer FIFO yang pernah dikonsumsi OUTBOUND (rollback/cancel).
 *
 * @param {string} warehouse Kode EPIC/GEA.
 * @param {string} kodeSku Kode SKU.
 * @param {string} referensiId ID_Outbound/No_DO.
 * @param {string} pic Nama pelaku.
 */
function applyOutboundHppRestore_(warehouse, kodeSku, referensiId, pic) {
  const entitas = normalizeText_(warehouse).toUpperCase();

  if (typeof HppService === 'undefined' || !HppService || typeof HppService.restore !== 'function') return;
  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(entitas) === -1) return;

  try {
    const result = HppService.restore({
      entitas: entitas,
      kodeSku: kodeSku,
      referensiId: referensiId,
      jenisTransaksiAsal: 'OUTBOUND',
      pic: pic
    });

    if (result && result.qtyRestored > 0) {
      HppService.refresh(entitas, kodeSku, pic);
    }
  } catch (error) {
    // 404 = outbound lama yang belum pernah mencatat mutasi HPP; stok tetap
    // dikembalikan oleh ledger operasional sehingga tidak perlu gagal.
    if (!error || error.code !== 404) {
      console.warn('[OUTBOUND][HPP] Gagal restore layer ' + referensiId + '/' + kodeSku + ': ' +
        (error && error.message ? error.message : String(error)));
    }
  }
}

function applyOutboundStockMovements_(spreadsheet, operations, options) {
  const opts = options || {};
  const pic = normalizeText_(opts.pic) || 'SYSTEM';
  const warehouse = normalizeText_(opts.warehouse);
  const timestamp = normalizeText_(opts.timestamp) || currentTimestamp_();
  const ops = (operations || []).filter(function (operation) {
    return operation && operation.record;
  });
  const result = {
    deductedCount: 0,
    rolledBackCount: 0,
    skippedCount: 0,
    mutationIds: [],
    details: []
  };

  if (!ops.length) return result;

  // Ledger WAJIB dibaca untuk setiap transisi. Optimasi lama yang melewati
  // pembacaan ledger pada transisi PICKED -> DISPATCHED membuat order lama
  // yang belum pernah dipotong saat PICK tetap tidak memotong stok.
  // Idempotensi dijaga oleh hasActiveOutboundDeduction_, bukan oleh status
  // sebelumnya, sehingga pembacaan ledger tidak boleh dilewati.
  const kartuRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
  const stockRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);
  const ledger = buildOutboundLedgerState_(kartuRecords);
  const stockState = buildOutboundStockState_(stockRecords);
  const nextMutationId = createOutboundMutationIdFactory_(kartuRecords);
  const mutationRows = [];
  const hppOperations = [];

  ops.forEach(function (operation) {
    const record = operation.record || {};
    const target = normalizeOutboundStatus_(operation.targetStatus || record.Status_Kirim);
    const idOutbound = normalizeText_(record.ID_Outbound);
    const noDo = normalizeText_(record.No_DO);
    const reference = idOutbound || noDo;
    const sku = normalizeText_(record.Kode_SKU);
    const qty = toNumber_(record.Qty);
    const key = outboundLedgerKey_(reference, sku);
    const refKey = normalizeText_(reference).toUpperCase();

    if (!reference || !sku || !(qty > 0)) {
      result.skippedCount++;
      return;
    }

    const activeDeduction = hasActiveOutboundDeduction_(ledger, refKey, key);

    if (isOutboundCancelledStatus_(target)) {
      if (!activeDeduction) {
        result.skippedCount++;
        return;
      }

      const state = ensureOutboundStockState_(stockState, stockRecords, sku, record.Nama_Barang, warehouse, true);
      const before = toNumber_(state.stokAktif);
      const after = before + qty;

      state.stokAktif = after;
      state.balance = after; // backward-compat
      // Stok_Karantina tidak diubah saat rollback (saldo dikembalikan ke Stok_Aktif).
      state.changed = true;
      markOutboundLedgerRollback_(ledger, refKey, key);

      const mutationId = nextMutationId();
      mutationRows.push(buildOutboundMutationRow_(
        kartuRecords, mutationId, timestamp, state.kodeSku || sku, reference,
        'OUTBOUND_ROLLBACK', before, qty, 0, after, pic
      ));
      result.mutationIds.push(mutationId);
      result.rolledBackCount++;
      result.details.push({ reference: reference, kodeSku: sku, action: 'ROLLBACK', qty: qty });
      hppOperations.push({ action: 'RESTORE', warehouse: warehouse, kodeSku: sku, reference: reference, pic: pic });
      return;
    }

    if (!isOutboundStockOutStatus_(target)) {
      result.skippedCount++;
      return;
    }

    // Target sudah terbukti stock-out. Jika belum ada pemotongan aktif di
    // ledger (termasuk kasus legacy PICKED/PACKING/DISPATCHED tanpa baris
    // OUTBOUND), wajib potong sekali sekarang. Status sebelumnya tidak
    // dijadikan jalan pintas karena bisa saja belum pernah memotong stok.
    const shouldDeduct = !activeDeduction;

    if (!shouldDeduct) {
      result.skippedCount++;
      return;
    }

    const state = ensureOutboundStockState_(stockState, stockRecords, sku, record.Nama_Barang, warehouse, false);
    const availableAktif = state ? toNumber_(state.stokAktif) : 0;
    const availableKarantina = state ? toNumber_(state.stokKarantina) : 0;
    const totalTersedia = availableAktif + availableKarantina;

    if (!state || totalTersedia < qty) {
      throw createAppError(
        400,
        'Stok untuk SKU ' + sku + ' tidak mencukupi. Tersedia aktif: ' + availableAktif +
        ', karantina: ' + availableKarantina + ', total: ' + totalTersedia + ', dibutuhkan: ' + qty + '.'
      );
    }

    const beforeAktif = availableAktif;
    const beforeKarantina = availableKarantina;
    const ambilAktif = Math.min(beforeAktif, qty);
    const sisa = qty - ambilAktif;
    const afterAktif = beforeAktif - ambilAktif;
    const afterKarantina = beforeKarantina - sisa;

    state.stokAktif = afterAktif;
    state.stokKarantina = afterKarantina;
    state.balance = afterAktif; // backward-compat
    state.changed = true;
    markOutboundLedgerDeduction_(ledger, refKey, key);

    const mutationId = nextMutationId();
    mutationRows.push(buildOutboundMutationRow_(
      kartuRecords, mutationId, timestamp, state.kodeSku || sku, reference,
      'OUTBOUND', beforeAktif, 0, qty, afterAktif, pic
    ));
    result.mutationIds.push(mutationId);
    result.deductedCount++;
    result.details.push({ reference: reference, kodeSku: sku, action: 'DEDUCT', qty: qty });
    hppOperations.push({ action: 'CONSUME', warehouse: warehouse, kodeSku: sku, reference: reference, qty: qty, pic: pic, timestamp: timestamp });
  });

  writeOutboundStockState_(stockRecords, stockState, timestamp);

  if (mutationRows.length) {
    kartuRecords.sheet
      .getRange(kartuRecords.sheet.getLastRow() + 1, 1, mutationRows.length, kartuRecords.headers.length)
      .setValues(mutationRows);
    invalidateSheetRecordsCache_(kartuRecords);
  }

  hppOperations.forEach(function (op) {
    if (op.action === 'CONSUME') {
      applyOutboundHppConsumption_(op.warehouse, op.kodeSku, op.reference, op.qty, op.pic, op.timestamp);
    } else if (op.action === 'RESTORE') {
      applyOutboundHppRestore_(op.warehouse, op.kodeSku, op.reference, op.pic);
    }
  });

  return result;
}

/**
 * Atomik: potong stok Aktif di Stok_Gudang & tulis mutasi OUTBOUND ke Kartu_Stok
 * hanya sekali per Referensi_ID + Kode_SKU (idempotensi).
 *
 * Aturan:
 * - PICK / PICKING / PICKED dari status non-stok-keluar (DRAFT, PENDING, dll.)
 *   ATAU langsung PENDING -> PACKING/DISPATCHED tanpa melewati PICK:
   * Cek guard idempotensi: Referensi_ID + Kode_SKU pada Kartu_Stok.
   * Jika sudah ada mutasi OUTBOUND -> JANGAN potong stok lagi (return skipped).
   * Jika belum ada:
     1. Kurangi Stok_Aktif di Stok_Gudang (balance -= qty).
     2. Tulis baris mutasi Jenis_Transaksi=OUTBOUND ke Kartu_Stok.
 * - Transisi PICK/PICKING/PICKED -> PACKING/CHECKING/DISPATCH/DISPATCHED/DELIVERED:
   * Jika target status sudah stok-keluar -> tidak memotong lagi (idempotens).
 * - Pembatalan CANCELLED/VOID setelah PICK:
   * Kembalikan qty ke Stok_Aktif dan tulis mutasi OUTBOUND_ROLLBACK/KELUAR BALIK
 *   pada Kartu_Stok (dengan guard idempotensi agar rollback hanya 1 kali).
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang.
 * @param {Object} record Record Outbound_Log yang akan dipotong stok-nya.
 * @param {number} qty Jumlah qty yang akan dipotong.
 * @param {Object} [options] Opsi tambahan: warehouse, pic, timestamp.
 * @return {{deducted: boolean, newBalance: number, mutationId: string, message: string}}
 */
function applyOutboundPickStockDeduction_(spreadsheet, record, qty, options) {
  const opts = options || {};
  const warehouse = normalizeText_(opts.warehouse) || resolveWarehouse_({ warehouse: '' });
  const pic = normalizeText_(opts.pic) || 'SYSTEM';
  const timestamp = normalizeText_(opts.timestamp) || currentTimestamp_();

  const idOutbound = normalizeText_(record.ID_Outbound);
  const sku = String(record.Kode_SKU == null ? '' : record.Kode_SKU).trim();
  const reference = idOutbound || normalizeText_(record.No_DO);
  const key = outboundLedgerKey_(reference, sku);
  const refKey = reference.toUpperCase();

  if (!idOutbound || !sku || !(qty > 0)) {
    return { deducted: false, newBalance: 0, mutationId: '', message: 'Parameter tidak valid.' };
  }

  // === 1. CEK IDEMPOTENSI per REF + SKU (DO multi-SKU tidak boleh terlewat) ===
  const kartuRecordsStok = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
  const ledgerStok = buildOutboundLedgerState_(kartuRecordsStok);
  const existingDeduction = kartuRecordsStok.rows.find(function (row) {
    const jenis = normalizeText_(row.record.Jenis_Transaksi).toUpperCase();
    return jenis === 'OUTBOUND' &&
      outboundLedgerKey_(row.record.Referensi_ID, row.record.Kode_SKU) === key;
  });

  if (hasActiveOutboundDeduction_(ledgerStok, refKey, key)) {
    // Sudah pernah dipotong stok untuk order ini -> return skipped (tidak potong lagi)
    const stockState = buildOutboundStockState_(
      getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG)
    );
    const state = stockState[sku.toUpperCase()];
    const currentBalance = state ? state.balance : 0;
    return {
      deducted: false,
      newBalance: currentBalance,
      mutationId: (existingDeduction.record && existingDeduction.record.ID_Mutasi) || '',
      message: 'Stok sudah dipotong sebelumnya (idempotens).',
    };
  }

  // === 2. AMBIL STATE STOK GUDANG ===
  const stockRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);
  const stockState = buildOutboundStockState_(stockRecords);
  const state = stockState[sku.toUpperCase()];

  if (!state) {
    return {
      deducted: false,
      newBalance: 0,
      mutationId: '',
      message: 'Stok_Gudang tidak ditemukan untuk SKU ' + sku + '.',
    };
  }

  const stokAktifSebelum = toNumber_(state.stokAktif);
  const stokKarantinaSebelum = toNumber_(state.stokKarantina);
  const totalTersedia = stokAktifSebelum + stokKarantinaSebelum;
  const stokSebelum = stokAktifSebelum; // saldo kartu mengikuti Stok_Aktif

  if (totalTersedia < qty) {
    return {
      deducted: false,
      newBalance: stokAktifSebelum,
      mutationId: '',
      message: 'Stok tidak mencukupi. Tersedia aktif: ' + stokAktifSebelum + ', karantina: ' + stokKarantinaSebelum + ', total: ' + totalTersedia + ', dibutuhkan: ' + qty + '.',
    };
  }

  const ambilAktif = Math.min(stokAktifSebelum, qty);
  const sisa = qty - ambilAktif;
  const stokAktifSesudah = stokAktifSebelum - ambilAktif;
  const stokKarantinaSesudah = stokKarantinaSebelum - sisa;
  const stokSesudah = stokAktifSesudah;

  // === 3. PERBARUI Stok_Aktif & Stok_Karantina di Stok_Gudang ===
  if (state.row) {
    updateRecordFields_(state.records, state.row.rowNumber, {
      Stok_Aktif: stokAktifSesudah,
      Stok_Karantina: stokKarantinaSesudah,
      Last_Update: timestamp,
    });
  } else {
    // Baris belum ada, buat baru
    appendRecordToRecords_(stockRecords, {
      ID_Gudang: warehouse,
      Kode_SKU: sku,
      Nama_Barang: record.Nama_Barang || '',
      Lokasi_Rak: record.Lokasi_Rak || 'UNASSIGNED',
      Stok_Aktif: stokAktifSesudah,
      Stok_Karantina: stokKarantinaSesudah,
      Last_Update: timestamp,
    });
  }

  // === 4. TULIS MUTASI KE KARTU_STOK ===
  const kartuRecordsBaru = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
  const mutationId = generateSequenceId_(kartuRecordsBaru, 'ID_Mutasi', 'MUT');

  // Pastikan kolom ada sebelum setValues
  const headers = kartuRecordsBaru.headers;
  const rowValues = [];
  for (let i = 1; i <= headers.length; i++) {
    const h = headers[i - 1];
    if (h === 'ID_Mutasi') rowValues[i - 1] = mutationId;
    else if (h === 'Tanggal') rowValues[i - 1] = normalizeKartuStokTanggal_(timestamp, currentTimestamp_());
    else if (h === 'Kode_SKU') rowValues[i - 1] = sku;
    else if (h === 'Referensi_ID') rowValues[i - 1] = idOutbound;
    else if (h === 'Jenis_Transaksi') rowValues[i - 1] = 'OUTBOUND';
    else if (h === 'Saldo_Awal') rowValues[i - 1] = stokSebelum;
    else if (h === 'Qty_Masuk') rowValues[i - 1] = 0;
    else if (h === 'Qty_Keluar') rowValues[i - 1] = qty;
    else if (h === 'Saldo_Akhir') rowValues[i - 1] = stokSesudah;
    else if (h === 'PIC') rowValues[i - 1] = pic;
    else rowValues[i - 1] = '';
  }

  const kartuSheet = kartuRecordsBaru.sheet;
  kartuSheet
    .getRange(kartuSheet.getLastRow() + 1, 1, 1, headers.length)
    .setValues([rowValues]);
  invalidateSheetRecordsCache_(kartuRecordsBaru);

  // === 5. CATAT DI LEDGER UNTUK IDEMPOTENSI LANJUTAN ===
  markOutboundLedgerDeduction_(
    buildOutboundLedgerState_(kartuRecordsBaru),
    refKey,
    key
  );

  applyOutboundHppConsumption_(warehouse, sku, idOutbound, qty, pic, timestamp);

  // === 6. KEMBALIKAN RESULT ===
  return {
    deducted: true,
    newBalance: stokAktifSesudah,
    mutationId: mutationId,
    message: 'Stok berhasil dipotong ' + qty + ' unit. Sisa Stok_Aktif: ' + stokAktifSesudah + ', Sisa Stok_Karantina: ' + stokKarantinaSesudah,
  };
}

/**
 * Indeks baris Kartu_Stok untuk idempotensi Outbound.
 *
 * @param {Object} kartuRecords Hasil getRequiredSheetRecords_ Kartu_Stok.
 * @return {{deductedByKey: Object, deductedByRef: Object, rolledBackByKey: Object, rolledBackByRef: Object}}
 */
function buildOutboundLedgerState_(kartuRecords) {
  const ledger = {
    deductedByKey: {},
    deductedByRef: {},
    rolledBackByKey: {},
    rolledBackByRef: {}
  };

  (kartuRecords.rows || []).forEach(function (row) {
    const jenis = normalizeText_(row.record.Jenis_Transaksi).toUpperCase();

    if (jenis !== 'OUTBOUND' && jenis !== 'OUTBOUND_ROLLBACK' && jenis !== 'OUTBOUND_CANCEL') return;

    const reference = normalizeText_(row.record.Referensi_ID).toUpperCase();
    if (!reference) return;

    const sku = normalizeText_(row.record.Kode_SKU).toUpperCase();
    const key = outboundLedgerKey_(reference, sku);
    const isRollback = jenis !== 'OUTBOUND';

    if (isRollback) {
      ledger.rolledBackByRef[reference] = (ledger.rolledBackByRef[reference] || 0) + 1;
      if (key) ledger.rolledBackByKey[key] = (ledger.rolledBackByKey[key] || 0) + 1;
    } else {
      ledger.deductedByRef[reference] = (ledger.deductedByRef[reference] || 0) + 1;
      if (key) ledger.deductedByKey[key] = (ledger.deductedByKey[key] || 0) + 1;
    }
  });

  return ledger;
}

/**
 * Idempotensi pemotongan stok Outbound selalu per REF + SKU. Fallback REF-only
 * dihapus karena DO multi-SKU akan menganggap SKU kedua sudah terpotong hanya
 * karena SKU pertama memiliki baris OUTBOUND pada Kartu_Stok.
 *
 * @param {Object} ledger State dari buildOutboundLedgerState_.
 * @param {string} refKey Referensi huruf besar (kompatibilitas caller lama).
 * @param {string} key Kunci REF|SKU.
 * @return {boolean} True bila masih ada pemotongan yang belum di-rollback.
 */
function hasActiveOutboundDeduction_(ledger, refKey, key) {
  if (!key) return false;

  return (ledger.deductedByKey[key] || 0) > (ledger.rolledBackByKey[key] || 0);
}

function markOutboundLedgerDeduction_(ledger, refKey, key) {
  ledger.deductedByRef[refKey] = (ledger.deductedByRef[refKey] || 0) + 1;
  if (key) ledger.deductedByKey[key] = (ledger.deductedByKey[key] || 0) + 1;
}

function markOutboundLedgerRollback_(ledger, refKey, key) {
  ledger.rolledBackByRef[refKey] = (ledger.rolledBackByRef[refKey] || 0) + 1;
  if (key) ledger.rolledBackByKey[key] = (ledger.rolledBackByKey[key] || 0) + 1;
}

/**
 * @param {Object} stockRecords Hasil getRequiredSheetRecords_ Stok_Gudang.
 * @return {Object<string, Object>} Peta SKU -> state stok.
 */
function buildOutboundStockState_(stockRecords) {
  const state = {};

  (stockRecords.rows || []).forEach(function (row) {
    const key = String(row.record.Kode_SKU == null ? '' : row.record.Kode_SKU).trim().toUpperCase();
    if (!key || Object.prototype.hasOwnProperty.call(state, key)) return;

    const stokAktif = toNumber_(row.record.Stok_Aktif);
    const stokKarantina = toNumber_(row.record.Stok_Karantina);
    state[key] = {
      key: key,
      row: row,
      records: stockRecords,
      kodeSku: normalizeText_(row.record.Kode_SKU),
      namaBarang: normalizeText_(row.record.Nama_Barang),
      balance: stokAktif, // backward-compat: saldo aktif
      stokAktif: stokAktif,
      stokKarantina: stokKarantina,
      changed: false,
      isNew: false,
      warehouse: ''
    };
  });

  return state;
}

/**
 * @param {Object} stockState Peta SKU -> state stok.
 * @param {Object} stockRecords Hasil getRequiredSheetRecords_ Stok_Gudang.
 * @param {string} kodeSku SKU.
 * @param {*} namaBarang Nama barang fallback.
 * @param {string} warehouse Kode gudang.
 * @param {boolean} allowCreate True untuk rollback SKU yang barisnya hilang.
 * @return {Object|null} State stok.
 */
function ensureOutboundStockState_(stockState, stockRecords, kodeSku, namaBarang, warehouse, allowCreate) {
  const key = normalizeText_(kodeSku).toUpperCase();

  if (Object.prototype.hasOwnProperty.call(stockState, key)) return stockState[key];
  if (!allowCreate) return null;

  const entry = {
    key: key,
    row: null,
    records: stockRecords,
    kodeSku: normalizeText_(kodeSku),
    namaBarang: normalizeText_(namaBarang),
    balance: 0,
    stokAktif: 0,
    stokKarantina: 0,
    changed: true,
    isNew: true,
    warehouse: normalizeText_(warehouse)
  };

  stockState[key] = entry;
  return entry;
}

/**
 * Menulis perubahan Stok_Gudang hasil mutasi Outbound.
 *
 * @param {Object} stockRecords Hasil getRequiredSheetRecords_ Stok_Gudang.
 * @param {Object} stockState Peta SKU -> state stok.
 * @param {string} timestamp Timestamp audit.
 */
function writeOutboundStockState_(stockRecords, stockState, timestamp) {
  const updateRows = [];
  const updateValues = [];
  const newEntries = [];

  Object.keys(stockState).forEach(function (key) {
    const entry = stockState[key];

    if (!entry.changed) return;

    if (entry.isNew) {
      newEntries.push(entry);
      return;
    }

    updateRows.push(entry.row);
    updateValues.push(stockRecords.headers.map(function (header) {
      if (header === 'Stok_Aktif') return toNumber_(entry.stokAktif);
      if (header === 'Stok_Karantina') return toNumber_(entry.stokKarantina);
      if (header === 'Last_Update') return timestamp;
      return entry.row.record[header] === undefined ? '' : entry.row.record[header];
    }));
  });

  if (updateRows.length) writeRecordRowsByNumber_(stockRecords, updateRows, updateValues);

  newEntries.forEach(function (entry) {
    appendRecordToRecords_(stockRecords, {
      ID_Gudang: entry.warehouse,
      Kode_SKU: entry.kodeSku,
      Nama_Barang: entry.namaBarang,
      Lokasi_Rak: 'UNASSIGNED',
      Stok_Aktif: toNumber_(entry.stokAktif),
      Stok_Karantina: toNumber_(entry.stokKarantina),
      Last_Update: timestamp
    });
  });
}

/**
 * @param {Object} kartuRecords Hasil getRequiredSheetRecords_ Kartu_Stok.
 * @return {Function} Generator ID mutasi berurutan.
 */
function createOutboundMutationIdFactory_(kartuRecords) {
  const baseMutationId = generateSequenceId_(kartuRecords, 'ID_Mutasi', 'MUT');
  const match = baseMutationId.match(/^(.*-)(\d+)$/);
  const prefix = match ? match[1] : baseMutationId.replace(/\d+$/, '');
  let sequence = match ? parseInt(match[2], 10) - 1 : 0;

  return function () {
    sequence++;
    return prefix + String(sequence).padStart(3, '0');
  };
}

/**
 * @return {Array<*>} Baris siap setValues untuk Kartu_Stok.
 */
function buildOutboundMutationRow_(kartuRecords, idMutasi, timestamp, kodeSku, reference, jenis, saldoAwal, qtyMasuk, qtyKeluar, saldoAkhir, pic) {
  const record = {
    ID_Mutasi: idMutasi,
    Tanggal: normalizeKartuStokTanggal_(timestamp, currentTimestamp_()),
    Kode_SKU: kodeSku,
    Referensi_ID: reference,
    Jenis_Transaksi: jenis,
    Saldo_Awal: saldoAwal,
    Qty_Masuk: qtyMasuk,
    Qty_Keluar: qtyKeluar,
    Saldo_Akhir: saldoAkhir,
    PIC: pic
  };

  return kartuRecords.headers.map(function (header) {
    return record[header] === undefined ? '' : record[header];
  });
}

/**
 * Konfirmasi barang tiba dan hitung KPI OTD.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan delivery.
 */
function confirmDelivery(ctx) {
  const lock = LockService.getScriptLock();
  try {
  if (!lock.tryLock(15000)) throw createAppError(409, 'Transaksi outbound lain sedang diproses. Coba lagi beberapa saat.');
  const warehouse = resolveWarehouse_(ctx);
  const idOutbound = normalizeText_(getOptionalParam_(ctx, 'idOutbound'));
  let noDo = normalizeText_(getOptionalParam_(ctx, 'noDo'));
  const tglAktualTiba = normalizeText_(getRequiredParam_(ctx, 'tglAktualTiba'));

  if (!isValidIsoDate_(tglAktualTiba)) {
    throw createAppError(400, 'Format tglAktualTiba harus yyyy-MM-dd dan merupakan tanggal yang valid.');
  }

  const actualDate = parseDateOnly_(tglAktualTiba);

  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const outboundRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
  if (!noDo && idOutbound) {
    const idRow = findRowByValue_(outboundRecords, 'ID_Outbound', idOutbound, true);
    if (idRow) noDo = normalizeText_(idRow.record.No_DO);
  }
  if (!noDo) throw createAppError(400, 'Parameter noDo atau idOutbound wajib diisi.');
  const orderRows = outboundRecords.rows.filter(function (row) {
    return normalizeText_(row.record.No_DO).toUpperCase() === noDo.toUpperCase();
  });
  if (!orderRows.length) throw createAppError(400, 'Order tidak ditemukan: ' + noDo);

  let targetDate = '';
  let aggregateOtd = '';
  orderRows.forEach(function (row) {
    const rawTargetDate = (outboundRecords.headerIndex.Target_Tiba !== undefined ? readRawCell_(outboundRecords, 'Target_Tiba', row.rowNumber) : '') ||
      (outboundRecords.headerIndex.Tgl_Target_Kirim !== undefined ? readRawCell_(outboundRecords, 'Tgl_Target_Kirim', row.rowNumber) : '');
    const target = parseDateOnly_(rawTargetDate) || parseDateOnly_(row.record.Target_Tiba) || parseDateOnly_(row.record.Tgl_Target_Kirim);
    if (!target) throw createAppError(500, 'Tgl_Target_Kirim pada order ' + noDo + ' tidak valid.');
    targetDate = target;
    const otd = resolveOtdStatus_(actualDate, target);
    if (aggregateOtd && aggregateOtd !== otd) aggregateOtd = 'MIXED';
    else if (!aggregateOtd) aggregateOtd = otd;
  });

  // Konfirmasi langsung ke DELIVERED tetap melalui inti perubahan status agar
  // order legacy PICKED/DISPATCHED tanpa baris OUTBOUND ikut memotong stok.
  const result = applyOutboundStatusChangeLocked_(spreadsheet, outboundRecords, [{
    rows: orderRows,
    targetStatus: 'DELIVERED',
    noDo: noDo,
    actualDate: tglAktualTiba
  }], {
    warehouse: warehouse,
    pic: getSessionPic_(ctx)
  })[0];

  return {
    warehouse: warehouse,
    noDo: noDo,
    tglTargetKirim: targetDate,
    tglAktualTiba: tglAktualTiba,
    statusOtd: aggregateOtd,
    statusKirim: result.statusKirim,
    itemCount: orderRows.length,
    idMutasi: result.idMutasi,
    stokTerpotong: result.stokTerpotong
  };
  } finally { try { lock.releaseLock(); } catch (e) {} }
}

/** Perbarui tanggal kirim/tiba dan OTD untuk seluruh item satu No_DO. */
function updateOutboundDates(ctx) {
  const lock = LockService.getScriptLock();
  try {
  if (!lock.tryLock(15000)) throw createAppError(409, 'Transaksi outbound lain sedang diproses. Coba lagi beberapa saat.');
  const warehouse = resolveWarehouse_(ctx);
  const noDo = normalizeText_(getRequiredParam_(ctx, 'noDo'));
  const dispatchInput = normalizeText_(getOptionalParam_(ctx, 'tglDispatch'));
  const actualInput = normalizeText_(getOptionalParam_(ctx, 'tglAktualTiba'));
  if (!dispatchInput && !actualInput) throw createAppError(400, 'tglDispatch atau tglAktualTiba wajib diisi.');
  if (dispatchInput && !isValidIsoDate_(dispatchInput)) throw createAppError(400, 'Format tglDispatch harus yyyy-MM-dd.');
  if (actualInput && !isValidIsoDate_(actualInput)) throw createAppError(400, 'Format tglAktualTiba harus yyyy-MM-dd.');
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
  ensureOutboundDispatchColumn_(records);
  const leadTimeMap = buildOutletLeadTimeMap_();
  const rows = records.rows.filter(function (row) { return normalizeText_(row.record.No_DO).toUpperCase() === noDo.toUpperCase(); });
  if (!rows.length) throw createAppError(400, 'Order tidak ditemukan: ' + noDo);
  const first = rows[0].record;
  const dispatchDate = parseDateOnly_(dispatchInput) || parseDateOnly_(first.Tanggal_Dispatch) || resolveDispatchDate_(first);
  const targetDate = addCalendarDays_(dispatchDate, lookupOutletLeadTime_(leadTimeMap, first.Tujuan_Customer || first.Kode_Outlet));
  let movement = { mutationIds: [], deductedCount: 0 };

  if (actualInput) {
    if (!targetDate) throw createAppError(400, 'Tanggal target kirim belum tersedia untuk order ' + noDo + '.');
    // Tanggal aktual tiba mengubah status ke DELIVERED; lewatkan helper status
    // agar transisi langsung ini tetap memotong stok order legacy.
    const result = applyOutboundStatusChangeLocked_(spreadsheet, records, [{
      rows: rows,
      targetStatus: 'DELIVERED',
      noDo: noDo,
      dispatchDate: dispatchInput,
      actualDate: actualInput,
      forceDispatchDate: !!dispatchInput
    }], {
      warehouse: warehouse,
      pic: getSessionPic_(ctx)
    })[0];
    movement = result;
  } else {
    // Hanya mengubah tanggal: status tidak berubah, jadi tidak ada mutasi stok.
    const updates = rows.map(function (row) {
      const rowDispatchDate = parseDateOnly_(dispatchInput) || parseDateOnly_(row.record.Tanggal_Dispatch) || resolveDispatchDate_(row.record);
      const target = addCalendarDays_(rowDispatchDate, lookupOutletLeadTime_(leadTimeMap, row.record.Tujuan_Customer || row.record.Kode_Outlet));
      return records.headers.map(function (header) {
        if (header === 'Tanggal_Dispatch') return rowDispatchDate;
        if (header === 'Tgl_Target_Kirim' || header === 'Target_Tiba') return target;
        return row.record[header] === undefined ? '' : row.record[header];
      });
    });
    writeRecordRowsByNumber_(records, rows, updates);
  }

  return {
    warehouse: warehouse,
    noDo: noDo,
    updatedCount: rows.length,
    tglDispatch: dispatchDate,
    tglTargetKirim: targetDate,
    tglAktualTiba: actualInput || null,
    idMutasi: movement.mutationIds,
    stokTerpotong: movement.deductedCount
  };
  } finally { try { lock.releaseLock(); } catch (e) {} }
}

/**
 * Daftar status Outbound yang boleh ditulis melalui endpoint perubahan status.
 */
const OUTBOUND_STATUS_ALLOWED = [].concat(
  OUTBOUND_STATUS_GROUPS.PENDING,
  OUTBOUND_STATUS_GROUPS.PICK,
  OUTBOUND_STATUS_GROUPS.PACKING,
  OUTBOUND_STATUS_GROUPS.CHECKING,
  OUTBOUND_STATUS_GROUPS.DISPATCH,
  OUTBOUND_STATUS_GROUPS.DELIVERED,
  OUTBOUND_STATUS_GROUPS.CANCELLED
);

/**
 * @param {*} value Status target.
 * @return {string} Status tervalidasi.
 * @throws {Error} AppError 400 bila status kosong/tidak dikenal.
 */
function validateOutboundTargetStatus_(value) {
  const status = normalizeOutboundStatus_(value);

  if (!status) throw createAppError(400, 'Parameter status wajib diisi.');
  if (OUTBOUND_STATUS_ALLOWED.indexOf(status) === -1) {
    throw createAppError(400, 'Status outbound tidak dikenal: ' + status + '.');
  }

  return status;
}

/**
 * Mengubah status satu order Outbound dan menjalankan mutasi stok yang
 * diperlukan. Stok dipotong saat pertama kali masuk status PICK/PICKING/PICKED
 * (atau langsung DISPATCHED dari PENDING), tidak dipotong lagi pada status
 * lanjutan, dan dikembalikan saat CANCELLED/VOID.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan perubahan status.
 */
function updateOutboundStatus(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const targetStatus = validateOutboundTargetStatus_(
    getOptionalParam_(ctx, 'status') || getOptionalParam_(ctx, 'statusKirim')
  );
  const selection = {
    noDo: normalizeText_(getOptionalParam_(ctx, 'noDo')),
    idOutbound: normalizeText_(getOptionalParam_(ctx, 'idOutbound'))
  };

  if (!selection.noDo && !selection.idOutbound) {
    throw createAppError(400, 'Parameter noDo atau idOutbound wajib diisi.');
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(15000)) {
    throw createAppError(409, 'Transaksi outbound lain sedang diproses. Coba lagi beberapa saat.');
  }

  try {
    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const outboundRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
    ensureOutboundDispatchColumn_(outboundRecords);
    const rows = selectOutboundRows_(outboundRecords, selection);

    if (!rows.length) {
      throw createAppError(400, 'Order tidak ditemukan: ' + (selection.noDo || selection.idOutbound));
    }

    const results = applyOutboundStatusChangeLocked_(spreadsheet, outboundRecords, [{
      rows: rows,
      targetStatus: targetStatus,
      noDo: selection.noDo || normalizeText_(rows[0].record.No_DO),
      dispatchDate: normalizeText_(getOptionalParam_(ctx, 'tglDispatch') || getOptionalParam_(ctx, 'tanggalDispatch')),
      actualDate: normalizeText_(getOptionalParam_(ctx, 'tglAktualTiba'))
    }], {
      warehouse: warehouse,
      pic: getSessionPic_(ctx)
    });

    return results[0];
  } finally {
    try { lock.releaseLock(); } catch (error) {}
  }
}

/**
 * Mengubah status beberapa order Outbound dalam satu lock.
 * Parameter `items` berupa array {noDo|idOutbound, status, tglDispatch?, tglAktualTiba?}.
 *
 * @param {Object} ctx Context router.
 * @return {{warehouse: string, updatedCount: number, items: Array<Object>}}
 */
function updateOutboundBatchStatus(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const requests = parseOutboundBatchRequests_(ctx);

  if (!requests.length) throw createAppError(400, 'Daftar perubahan status outbound wajib diisi.');

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(15000)) {
    throw createAppError(409, 'Transaksi outbound lain sedang diproses. Coba lagi beberapa saat.');
  }

  try {
    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const outboundRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
    ensureOutboundDispatchColumn_(outboundRecords);
    const changes = [];

    requests.forEach(function (request) {
      const targetStatus = validateOutboundTargetStatus_(request.status || request.statusKirim);
      const rows = selectOutboundRows_(outboundRecords, {
        noDo: normalizeText_(request.noDo),
        idOutbound: normalizeText_(request.idOutbound)
      });

      if (!rows.length) {
        throw createAppError(400, 'Order tidak ditemukan: ' + (request.noDo || request.idOutbound || '-'));
      }

      changes.push({
        rows: rows,
        targetStatus: targetStatus,
        noDo: normalizeText_(request.noDo) || normalizeText_(rows[0].record.No_DO),
        dispatchDate: normalizeText_(request.tglDispatch || request.tanggalDispatch),
        actualDate: normalizeText_(request.tglAktualTiba)
      });
    });

    const results = applyOutboundStatusChangeLocked_(spreadsheet, outboundRecords, changes, {
      warehouse: warehouse,
      pic: getSessionPic_(ctx)
    });

    return {
      warehouse: warehouse,
      updatedCount: results.reduce(function (sum, item) { return sum + item.updatedCount; }, 0),
      items: results
    };
  } finally {
    try { lock.releaseLock(); } catch (error) {}
  }
}

/**
 * @param {Object} ctx Context router.
 * @return {Array<Object>} Permintaan perubahan status.
 */
function parseOutboundBatchRequests_(ctx) {
  let items = getParam_(ctx, 'items');

  if (typeof items === 'string') {
    try {
      items = JSON.parse(items);
    } catch (error) {
      throw createAppError(400, 'Parameter items harus berupa JSON array yang valid.');
    }
  }

  if (!Array.isArray(items)) {
    const noDo = normalizeText_(getOptionalParam_(ctx, 'noDo'));
    const idOutbound = normalizeText_(getOptionalParam_(ctx, 'idOutbound'));

    if (!noDo && !idOutbound) return [];

    return [{
      noDo: noDo,
      idOutbound: idOutbound,
      status: getOptionalParam_(ctx, 'status') || getOptionalParam_(ctx, 'statusKirim'),
      tglDispatch: getOptionalParam_(ctx, 'tglDispatch'),
      tglAktualTiba: getOptionalParam_(ctx, 'tglAktualTiba')
    }];
  }

  return items.filter(function (item) {
    return item && typeof item === 'object';
  });
}

/**
 * @param {Object} records Hasil getRequiredSheetRecords_ Outbound_Log.
 * @param {{noDo?: string, idOutbound?: string}} selection Kriteria baris.
 * @return {Array<Object>} Baris Outbound_Log.
 */
function selectOutboundRows_(records, selection) {
  if (selection.idOutbound) {
    const row = findRowByValue_(records, 'ID_Outbound', selection.idOutbound, true);
    return row ? [row] : [];
  }

  const noDo = normalizeText_(selection.noDo).toUpperCase();
  if (!noDo) return [];

  return records.rows.filter(function (row) {
    return normalizeText_(row.record.No_DO).toUpperCase() === noDo;
  });
}

/**
 * Inti perubahan status: hitung mutasi stok, lalu tulis status + tanggal.
 * Pemanggil wajib sudah memegang ScriptLock.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang.
 * @param {Object} outboundRecords Hasil getRequiredSheetRecords_ Outbound_Log.
 * @param {Array<Object>} changes Daftar perubahan.
 * @param {{warehouse?: string, pic?: string}} [options] Opsi audit.
 * @return {Array<Object>} Ringkasan per perubahan.
 */
function applyOutboundStatusChangeLocked_(spreadsheet, outboundRecords, changes, options) {
  const opts = options || {};
  const pic = normalizeText_(opts.pic) || 'SYSTEM';
  const warehouse = normalizeText_(opts.warehouse);
  const timestamp = currentTimestamp_();
  const leadTimeMap = buildOutletLeadTimeMap_();
  const operations = [];
  const updateRows = [];
  const updateValues = [];
  const results = [];

  (changes || []).forEach(function (change) {
    const rows = change.rows || [];
    const targetStatus = validateOutboundTargetStatus_(change.targetStatus);
    const dispatchInput = normalizeText_(change.dispatchDate);
    const actualInput = normalizeText_(change.actualDate);

    if (dispatchInput && !isValidIsoDate_(dispatchInput)) {
      throw createAppError(400, 'Format tanggal dispatch harus yyyy-MM-dd.');
    }

    if (actualInput && !isValidIsoDate_(actualInput)) {
      throw createAppError(400, 'Format tglAktualTiba harus yyyy-MM-dd.');
    }

    const dispatchDate = parseDateOnly_(dispatchInput) || parseDateOnly_(timestamp) || currentDate_();
    const actualDate = parseDateOnly_(actualInput);
    const isDispatchStage = targetStatus === 'DISPATCH' || targetStatus === 'DISPATCHED' ||
      targetStatus === 'SHIPPED' || isOutboundDeliveredStatus_(targetStatus);

    rows.forEach(function (row) {
      operations.push({
        record: row.record,
        targetStatus: targetStatus,
        previousStatus: row.record.Status_Kirim
      });

      const values = outboundRecords.headers.map(function (header) {
        let value = row.record[header] === undefined ? '' : row.record[header];

        if (header === 'Status_Kirim') value = targetStatus;

        // Timestamp realisasi PICK: isi saat pertama kali masuk status PICK/PICKING/PICKED.
        // Jangan menimpa nilai yang sudah ada; tanpa perubahan header sheet.
        if (header === 'Tanggal_Pick' && isOutboundPickStatus_(targetStatus) && !normalizeText_(row.record.Tanggal_Pick)) {
          value = timestamp;
        }

        if (header === 'Tanggal_Dispatch' && isDispatchStage &&
            (change.forceDispatchDate || !normalizeText_(row.record.Tanggal_Dispatch))) {
          value = dispatchDate;
        }

        if (header === 'Tgl_Aktual_Tiba' && isOutboundDeliveredStatus_(targetStatus) && actualDate) {
          value = actualInput;
        }

        if (header === 'Status_OTD' && isOutboundDeliveredStatus_(targetStatus) && actualDate) {
          const leadTime = lookupOutletLeadTime_(leadTimeMap, row.record.Tujuan_Customer || row.record.Kode_Outlet);
          const recalculatedTarget = addCalendarDays_(dispatchDate, leadTime);
          const storedTarget = parseDateOnly_(row.record.Tgl_Target_Kirim) || parseDateOnly_(row.record.Target_Tiba);
          const target = dispatchInput ? recalculatedTarget : (storedTarget || recalculatedTarget);
          if (target) value = resolveOtdStatus_(actualDate, target);
        }

        if (header === 'Tgl_Target_Kirim' || header === 'Target_Tiba') {
          if (dispatchInput || !normalizeText_(row.record[header])) {
            const leadTime = lookupOutletLeadTime_(leadTimeMap, row.record.Tujuan_Customer || row.record.Kode_Outlet);
            value = addCalendarDays_(dispatchDate, leadTime);
          }
        }

        return value;
      });

      updateRows.push(row);
      updateValues.push(values);
    });

    results.push({
      warehouse: warehouse,
      noDo: normalizeText_(change.noDo) || normalizeText_(rows[0] && rows[0].record.No_DO),
      statusKirim: targetStatus,
      updatedCount: rows.length
    });
  });

  const movement = applyOutboundStockMovements_(spreadsheet, operations, {
    warehouse: warehouse,
    pic: pic,
    timestamp: timestamp
  });

  if (updateRows.length) writeRecordRowsByNumber_(outboundRecords, updateRows, updateValues);

  results.forEach(function (result) {
    result.idMutasi = movement.mutationIds;
    result.stokTerpotong = movement.deductedCount;
    result.stokDikembalikan = movement.rolledBackCount;
  });

  return results;
}

function writeRecordRowsByNumber_(records, rows, values) {
  if (!rows.length) return;
  const sorted = rows.map(function (row, index) { return { rowNumber: row.rowNumber, values: values[index] }; })
    .sort(function (a, b) { return a.rowNumber - b.rowNumber; });
  let start = 0;
  while (start < sorted.length) {
    let end = start + 1;
    while (end < sorted.length && sorted[end].rowNumber === sorted[end - 1].rowNumber + 1) end++;
    const block = sorted.slice(start, end);
    records.sheet.getRange(block[0].rowNumber, 1, block.length, records.headers.length)
      .setValues(block.map(function (entry) { return entry.values; }));
    start = end;
  }

  invalidateSheetRecordsCache_(records);
}

/* --------------------------------------------------------------------------
 * Sinkronisasi Staging_Order_Sales -> Outbound_Log (Full Upsert & Reconcile)
 *
 * Sumber kebenaran data pesanan adalah tab Staging_Order_Sales (IMPORTRANGE
 * divisi Sales). Setiap klik "Tarik Sales Order" menjalankan:
 *   INSERT  -> kunci SO belum ada di Outbound_Log.
 *   UPDATE  -> kunci SO ada dan status belum memotong stok, isi berubah.
 *   DELETE  -> kunci SO hilang dari sumber / sumber berstatus CANCEL dan
 *              baris Outbound_Log belum memotong stok.
 *
 * Baris Outbound_Log yang sudah memotong Stok_Gudang & tercatat di Kartu_Stok
 * (Status_Kirim DISPATCHED/DELIVERED/SHIPPED/COMPLETED) TIDAK PERNAH diubah
 * atau dihapus; perbedaannya dilaporkan lewat skippedShipped.
 * ------------------------------------------------------------------------ */

const STAGING_SYNC = {
  TAB: 'Staging_Order_Sales',
  LOCK_TIMEOUT_MS: 15000,
  // Order yang ditarik dari Staging langsung masuk tahap picking dan stoknya
  // dipotong pada transaksi yang sama.
  DEFAULT_STATUS: 'PICKED',
  REQUIRED_COLUMNS: [
    'ID_Outbound', 'Tanggal_Order', 'No_DO', 'Tujuan_Customer', 'Kode_SKU',
    'Nama_Barang', 'Qty', 'Tgl_Target_Kirim', 'Tgl_Aktual_Tiba', 'Status_OTD',
    'Status_Kirim', 'Link_PDF'
  ],
  // Kolom yang dikelola WMS sendiri dan tidak pernah ditimpa dari sheet sumber.
  WMS_MANAGED_COLUMNS: [
    'ID_Outbound', 'Tanggal_Pick', 'Tgl_Target_Kirim', 'Tgl_Aktual_Tiba',
    'Status_OTD', 'Status_Kirim', 'Link_PDF'
  ],
  // Status yang menandakan stok sudah terpotong / tercatat di Kartu_Stok.
  // Termasuk seluruh status picking dan status lanjutan setelahnya.
  PROTECTED_STATUSES: OUTBOUND_STATUS_GROUPS.STOCK_OUT.concat(OUTBOUND_STATUS_GROUPS.CANCELLED),
  // Status sumber yang berarti order dibatalkan oleh divisi Sales.
  CANCEL_STATUSES: OUTBOUND_STATUS_GROUPS.CANCELLED.slice(),
  // Referensi order yang bersifat spesifik per DO/order. No_PO sengaja tidak
  // dimasukkan karena bisa berulang untuk beberapa DO. No_DO dipakai sebagai
  // fallback terakhir melalui buildOrderRefIdentity_().
  ORDER_REFERENCE_COLUMNS: ['ID_Order_Staging', 'No_SO', 'ID_Order', 'No_Order'],
  NUMERIC_COLUMNS: ['Qty', 'Qty_Order'],
  DATE_COLUMNS: ['Tanggal_Order', 'Tanggal', 'Tanggal_Pick', 'Tanggal_Dispatch', 'Tgl_Target_Kirim', 'Target_Tiba', 'Tgl_Aktual_Tiba'],
  MAX_REPORT_ITEMS: 20
};

/** Sinkronkan order staging untuk gudang aktif. Aman untuk dipanggil manual. */
function syncStagingOutbound(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const sessionName = ctx && ctx.session ? normalizeText_(ctx.session.namaLengkap) : '';
  const pic = sessionName || 'SYSTEM_SYNC';
  return withStagingSyncLock_(function () {
    return syncStagingForWarehouseLocked_(warehouse, pic);
  });
}

/**
 * Sinkronisasi staging satu gudang untuk pemanggilan trigger tanpa sesi HTTP.
 * Fungsi ini mengambil ScriptLock sendiri agar aman dipanggil scheduler.
 * @param {string} warehouseCode EPIC atau GEA.
 * @return {{warehouse:string,insertedCount:number,updatedCount:number,deletedCount:number,skippedShippedCount:number,message:string}}
 */
function syncStagingForWarehouse(warehouseCode) {
  const warehouse = normalizeWarehouseCode_(warehouseCode);
  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(warehouse) === -1) {
    throw createAppError(400, 'Gudang operasional tidak valid: ' + (warehouseCode || '-'));
  }
  return withStagingSyncLock_(function () {
    return syncStagingForWarehouseLocked_(warehouse, 'SYSTEM_SYNC');
  });
}

/**
 * Menjalankan sinkronisasi di bawah ScriptLock dengan batas tunggu 15 detik.
 * tryLock() dipakai agar klik tombol bersamaan tidak menumpuk antrean.
 *
 * @param {Function} callback Pekerjaan yang dilindungi lock.
 * @return {*} Hasil callback.
 * @throws {Error} AppError 409 jika lock tidak didapat dalam batas waktu.
 */
function withStagingSyncLock_(callback) {
  const lock = LockService.getScriptLock();

  if (!lock.tryLock(STAGING_SYNC.LOCK_TIMEOUT_MS)) {
    throw createAppError(
      409,
      'Sinkronisasi Sales Order lain sedang berjalan. Coba lagi beberapa saat lagi.'
    );
  }

  try {
    return callback();
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

/**
 * Inti Full Upsert & Reconcile satu gudang.
 * Pemanggil wajib sudah memegang ScriptLock.
 *
 * @param {string} warehouse Kode gudang EPIC/GEA.
 * @param {string} [pic] PIC audit untuk rollback pembatalan.
 * @return {Object} Ringkasan hasil sinkronisasi.
 */
function syncStagingForWarehouseLocked_(warehouse, pic) {
  const actor = normalizeText_(pic) || 'SYSTEM_SYNC';
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const staging = getRequiredSheetRecords_(spreadsheet, STAGING_SYNC.TAB);
  const outbound = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);

  STAGING_SYNC.REQUIRED_COLUMNS.forEach(function (name) {
    if (staging.headerIndex[name] === undefined) {
      throw createAppError(
        500,
        'Kolom ' + name + ' tidak ditemukan pada tab ' + STAGING_SYNC.TAB + '.'
      );
    }
  });

  // Kolom sumber yang boleh memperbarui Outbound_Log (Tanggal, No_SO, Customer,
  // Kode_SKU, Nama_Barang, Qty, Keterangan, dst.). Kolom yang dikelola WMS
  // (ID, target kirim, OTD, status, lampiran) selalu dipertahankan.
  const sourceFields = staging.headers.filter(function (header) {
    if (!header) return false;
    if (outbound.headerIndex[header] === undefined) return false;
    return STAGING_SYNC.WMS_MANAGED_COLUMNS.indexOf(header) === -1;
  });

  // ---------- Indeks Outbound_Log ----------
  // Kunci utama memakai referensi order spesifik + Kode_SKU. Indeks generik
  // No_DO + Kode_SKU hanya dipakai sebagai fallback untuk baris Outbound_Log
  // yang belum memiliki referensi spesifik dan belum memotong stok.
  const outboundByKey = {};
  const outboundByGenericKey = {};
  const usedIds = {};

  outbound.rows.forEach(function (row) {
    const id = normalizeText_(row.record.ID_Outbound).toUpperCase();
    if (id) usedIds[id] = true;

    const identity = buildOrderRefIdentity_(row.record);
    if (!identity) return;

    if (!Object.prototype.hasOwnProperty.call(outboundByKey, identity.key)) {
      outboundByKey[identity.key] = [];
    }
    outboundByKey[identity.key].push(row);

    if (identity.genericKey) {
      if (!Object.prototype.hasOwnProperty.call(outboundByGenericKey, identity.genericKey)) {
        outboundByGenericKey[identity.genericKey] = [];
      }
      outboundByGenericKey[identity.genericKey].push(row);
    }
  });

  // ---------- Indeks sumber (dedup + buang baris rusak/CANCEL) ----------
  const sourceByKey = {};
  const sourceIdentityByKey = {};
  const sourceKeys = [];
  const cancelledSourceByKey = {};
  const invalidSourceRows = [];
  const duplicateSourceRows = [];

  staging.rows.forEach(function (row) {
    const record = row.record;

    if (hasFormulaErrorRecord_(record)) {
      invalidSourceRows.push(row);
      return;
    }

    const identity = buildOrderRefIdentity_(record);

    if (!identity) {
      invalidSourceRows.push(row);
      return;
    }

    // Baris CANCEL: order yang belum memotong stok dihapus, sedangkan order
    // yang sudah PICK/PICKING/PICKED dibatalkan dan stoknya di-rollback.
    if (isCancelledSourceRecord_(record)) {
      if (!Object.prototype.hasOwnProperty.call(cancelledSourceByKey, identity.key)) {
        cancelledSourceByKey[identity.key] = { record: record, identity: identity };
      }
      return;
    }

    if (Object.prototype.hasOwnProperty.call(sourceByKey, identity.key)) {
      duplicateSourceRows.push(row);
      return;
    }

    sourceByKey[identity.key] = record;
    sourceIdentityByKey[identity.key] = identity;
    sourceKeys.push(identity.key);
  });

  // ---------- Jalankan INSERT / UPDATE ----------
  const updates = [];
  const inserts = [];
  const deleteRowNumbers = [];
  const retainedOutboundRows = {};
  const skippedShipped = [];
  const deductionOperations = [];
  const syncTimestamp = currentTimestamp_();
  let insertedCount = 0;
  let updatedCount = 0;
  let skippedShippedCount = 0;
  let cancelledCount = 0;
  let stockDeductedCount = 0;

  const idState = {
    prefix: 'OUT-' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd') + '-',
    maxSequence: 0
  };
  Object.keys(usedIds).forEach(function (id) {
    if (id.indexOf(idState.prefix) !== 0) return;
    const seq = parseInt(id.slice(idState.prefix.length), 10);
    if (!isNaN(seq) && seq > idState.maxSequence) idState.maxSequence = seq;
  });

  sourceKeys.forEach(function (key) {
    const source = sourceByKey[key];
    const matches = collectMatchedOutboundRows_(
      sourceIdentityByKey[key], outboundByKey, outboundByGenericKey
    );
    const protectedMatches = matches.filter(isProtectedOutboundRow_);
    const mutableMatches = matches.filter(function (row) {
      return !isProtectedOutboundRow_(row);
    });

    if (protectedMatches.length) {
      // Baris sudah memotong stok: jangan diubah. Laporkan bila sumber berbeda.
      protectedMatches.forEach(function (row) {
        retainedOutboundRows[row.rowNumber] = true;
      });
      const protectedRow = protectedMatches[0];

      if (hasSourceChanges_(source, protectedRow.record, sourceFields)) {
        skippedShippedCount++;
        skippedShipped.push(buildSkippedShippedEntry_(source, protectedRow, 'sumber_berubah'));
      }

      // Baris kembar yang belum diproses tetap dibersihkan agar tidak dobel.
      mutableMatches.forEach(function (row) {
        deleteRowNumbers.push(row.rowNumber);
      });
      return;
    }

    if (!mutableMatches.length) {
      // INSERT: referensi order belum ada di Outbound_Log gudang ini.
      const values = buildStagingInsertRow_(source, outbound.headers, usedIds, idState);
      inserts.push(values);

      const insertedRecord = recordFromHeaderValues_(outbound.headers, values);
      const targetStatus = normalizeText_(insertedRecord.Status_Kirim).toUpperCase();

      if (isOutboundStockOutStatus_(targetStatus)) {
        deductionOperations.push({
          record: insertedRecord,
          targetStatus: targetStatus,
          previousStatus: 'PENDING'
        });
      }

      insertedCount++;
      return;
    }

    // UPDATE: baris pertama dipakai, sisa duplikat dihapus.
    const target = mutableMatches[0];
    retainedOutboundRows[target.rowNumber] = true;

    for (let i = 1; i < mutableMatches.length; i++) {
      deleteRowNumbers.push(mutableMatches[i].rowNumber);
    }

    if (!hasSourceChanges_(source, target.record, sourceFields)) return;

    const merged = Object.assign({}, target.record);
    sourceFields.forEach(function (header) {
      merged[header] = source[header] === undefined ? '' : source[header];
    });

    updates.push({
      row: target,
      values: outbound.headers.map(function (header) {
        if (!header) return '';
        return toOutboundSheetValue_(header, merged[header]);
      })
    });
    updatedCount++;
  });

  // ---------- CANCEL dari sumber: rollback stok yang sudah terpotong ----------
  Object.keys(cancelledSourceByKey).forEach(function (key) {
    const cancelled = cancelledSourceByKey[key];
    const matches = collectMatchedOutboundRows_(
      cancelled.identity, outboundByKey, outboundByGenericKey
    );
    const cancelRows = [];

    matches.forEach(function (row) {
      if (isProtectedOutboundRow_(row)) {
        retainedOutboundRows[row.rowNumber] = true;
        if (isOutboundCancelledStatus_(row.record.Status_Kirim)) return;
        cancelRows.push(row);
        return;
      }

      deleteRowNumbers.push(row.rowNumber);
    });

    if (!cancelRows.length) return;

    applyOutboundStockMovements_(spreadsheet, cancelRows.map(function (row) {
      return {
        record: row.record,
        targetStatus: 'CANCELLED',
        previousStatus: row.record.Status_Kirim
      };
    }), {
      warehouse: warehouse,
      pic: actor,
      timestamp: currentTimestamp_()
    });

    cancelRows.forEach(function (row) {
      updates.push({
        row: row,
        values: outbound.headers.map(function (header) {
          if (!header) return '';
          let value = row.record[header] === undefined ? '' : row.record[header];
          if (header === 'Status_Kirim') value = 'CANCELLED';
          return value;
        })
      });
      cancelledCount++;
    });
  });

  // ---------- DELETE: referensi order sumber sudah tidak ada ----------
  // Iterasi seluruh baris Outbound_Log, bukan per kunci, agar baris dengan
  // No_DO generik yang ternyata bukan order yang sama tidak ikut terhapus.
  outbound.rows.forEach(function (row) {
    if (retainedOutboundRows[row.rowNumber]) return;
    if (deleteRowNumbers.indexOf(row.rowNumber) !== -1) return;

    if (isProtectedOutboundRow_(row)) {
      skippedShippedCount++;
      skippedShipped.push(buildSkippedShippedEntry_(null, row, 'tidak_ada_di_sumber'));
      return;
    }

    deleteRowNumbers.push(row.rowNumber);
  });

  // ---------- Potong stok order baru sebelum baris ditulis ----------
  // Idempotensi dijaga oleh Referensi_ID + Kode_SKU pada Kartu_Stok, sehingga
  // sinkronisasi ulang DO yang sama tidak memotong stok dua kali.
  if (deductionOperations.length) {
    const movement = applyOutboundStockMovements_(spreadsheet, deductionOperations, {
      warehouse: warehouse,
      pic: actor,
      timestamp: syncTimestamp
    });
    stockDeductedCount += movement.deductedCount;
  }

  // ---------- Terapkan perubahan (update -> insert -> delete) ----------
  // Update lebih dulu memakai nomor baris asli; delete dijalankan paling akhir
  // dan selalu dari baris bawah ke atas agar indeks tidak bergeser.
  if (updates.length) {
    writeRecordRowsByNumber_(
      outbound,
      updates.map(function (entry) { return entry.row; }),
      updates.map(function (entry) { return entry.values; })
    );
  }

  if (inserts.length) {
    outbound.sheet
      .getRange(outbound.sheet.getLastRow() + 1, 1, inserts.length, outbound.headers.length)
      .setValues(inserts);
    invalidateSheetRecordsCache_(outbound);
  }

  const deletedCount = deleteSheetRows_(outbound, deleteRowNumbers);
  const skippedCount = invalidSourceRows.length + duplicateSourceRows.length;
  const summary = {
    insertedCount: insertedCount,
    updatedCount: updatedCount,
    deletedCount: deletedCount,
    skippedShippedCount: skippedShippedCount,
    skippedCount: skippedCount,
    cancelledCount: cancelledCount,
    stockDeductedCount: stockDeductedCount
  };

  Logger.log(
    '[SYNC_SO][' + warehouse + '] +' + insertedCount + ' / ~' + updatedCount +
    ' / -' + deletedCount + ' / cancel ' + cancelledCount +
    ' / potongStok ' + stockDeductedCount +
    ' / skipSHIPPED ' + skippedShippedCount +
    ' / skipSumber ' + skippedCount
  );

  return {
    warehouse: warehouse,
    status: 'success',
    insertedCount: insertedCount,
    updatedCount: updatedCount,
    deletedCount: deletedCount,
    cancelledCount: cancelledCount,
    stockDeductedCount: stockDeductedCount,
    skippedShippedCount: skippedShippedCount,
    skippedCount: skippedCount,
    // Kompatibilitas klien lama yang masih membaca syncedCount.
    syncedCount: insertedCount,
    skippedShipped: skippedShipped.slice(0, STAGING_SYNC.MAX_REPORT_ITEMS),
    message: buildStagingSyncMessage_(summary)
  };
}

/**
 * Ambil referensi order yang spesifik (bukan No_PO / outlet / customer).
 * @param {Object} record Record Staging_Order_Sales atau Outbound_Log.
 * @return {string} Referensi order dalam huruf besar, atau string kosong.
 */
function findSpecificOrderReference_(record) {
  for (let i = 0; i < STAGING_SYNC.ORDER_REFERENCE_COLUMNS.length; i++) {
    const column = STAGING_SYNC.ORDER_REFERENCE_COLUMNS[i];
    const value = normalizeText_(record && record[column]).toUpperCase();
    if (value) return value;
  }

  return '';
}

/**
 * Kunci generik No_DO + Kode_SKU. Dipakai hanya sebagai fallback untuk baris
 * Outbound_Log yang belum memiliki referensi order spesifik dan belum diproses.
 * @param {*} noDo Nomor DO/SO generik.
 * @param {*} kodeSku Kode SKU.
 * @return {string} Kunci atau string kosong bila salah satu kosong.
 */
function buildGenericOutboundKey_(noDo, kodeSku) {
  const no = normalizeText_(noDo).toUpperCase();
  const sku = normalizeText_(kodeSku).toUpperCase();

  if (!no || !sku) return '';

  return 'DO:' + no + '|' + sku;
}

/**
 * Identitas unik satu baris order.
 * Prioritas: referensi order spesifik + Kode_SKU, lalu No_DO + Kode_SKU.
 * No_PO sengaja tidak dipakai karena dapat berulang pada DO berbeda.
 *
 * @param {Object} record Record Staging_Order_Sales atau Outbound_Log.
 * @param {*} [kodeSku] override Kode_SKU (opsional).
 * @return {{key:string, genericKey:string, hasSpecificRef:boolean, reference:string}|null} Identitas.
 */
function buildOrderRefIdentity_(record, kodeSku) {
  const sku = normalizeText_(
    kodeSku === undefined ? (record && record.Kode_SKU) : kodeSku
  ).toUpperCase();

  if (!sku) return null;

  const genericKey = buildGenericOutboundKey_(record && record.No_DO, sku);
  const reference = findSpecificOrderReference_(record);

  if (reference) {
    return {
      key: 'REF:' + reference + '|' + sku,
      genericKey: genericKey,
      hasSpecificRef: true,
      reference: reference
    };
  }

  if (!genericKey) return null;

  return {
    key: genericKey,
    genericKey: genericKey,
    hasSpecificRef: false,
    reference: normalizeText_(record && record.No_DO).toUpperCase()
  };
}

/**
 * Kompatibilitas pemanggil lama: menerima record maupun pasangan No_DO + SKU.
 * @param {Object|*} recordOrNoDo Record order atau nomor DO.
 * @param {*} kodeSku Kode SKU.
 * @return {string} Kunci utama atau string kosong.
 */
function buildOutboundKey_(recordOrNoDo, kodeSku) {
  const record = recordOrNoDo && typeof recordOrNoDo === 'object'
    ? recordOrNoDo
    : { No_DO: recordOrNoDo };
  const identity = buildOrderRefIdentity_(record, kodeSku);
  return identity ? identity.key : '';
}

/**
 * Kumpulkan baris Outbound_Log yang benar-benar bersesuaian dengan sumber.
 * Fallback No_DO hanya dipakai bila sumber memiliki referensi spesifik dan
 * baris Outbound_Log tidak memiliki referensi spesifik serta belum memotong
 * stok. Dengan demikian DO baru tidak tersamarkan oleh DO lama DISPATCHED.
 *
 * @param {Object} identity Identitas sumber dari buildOrderRefIdentity_().
 * @param {Object<string,Array<Object>>} outboundByKey Indeks kunci utama.
 * @param {Object<string,Array<Object>>} outboundByGenericKey Indeks No_DO + SKU.
 * @return {Array<Object>} Baris yang cocok.
 */
function collectMatchedOutboundRows_(identity, outboundByKey, outboundByGenericKey) {
  if (!identity) return [];

  const rows = (outboundByKey[identity.key] || []).slice();
  const seen = {};

  rows.forEach(function (row) {
    seen[row.rowNumber] = true;
  });

  if (identity.hasSpecificRef && identity.genericKey) {
    (outboundByGenericKey[identity.genericKey] || []).forEach(function (row) {
      if (seen[row.rowNumber]) return;

      const rowIdentity = buildOrderRefIdentity_(row.record);

      if (!rowIdentity || rowIdentity.hasSpecificRef) return;
      if (isProtectedOutboundRow_(row)) return;

      seen[row.rowNumber] = true;
      rows.push(row);
    });
  }

  return rows;
}

/**
 * @param {Object} row Baris hasil readSheetRecords_ Outbound_Log.
 * @return {boolean} True bila status sudah memotong stok / tercatat di Kartu_Stok.
 */
function isProtectedOutboundRow_(row) {
  const status = normalizeText_(row && row.record ? row.record.Status_Kirim : '').toUpperCase();
  return STAGING_SYNC.PROTECTED_STATUSES.indexOf(status) !== -1;
}

/**
 * @param {Object} record Record Staging_Order_Sales.
 * @return {boolean} True bila order dibatalkan di sumber.
 */
function isCancelledSourceRecord_(record) {
  const status = normalizeText_(record && record.Status_Kirim).toUpperCase();
  return STAGING_SYNC.CANCEL_STATUSES.indexOf(status) !== -1;
}

/**
 * Mendeteksi sel error spreadsheet (#REF!, #N/A, #ERROR!, dst.).
 * @param {Object} record Record staging.
 * @return {boolean} True bila ada kolom wajib bernilai error.
 */
function hasFormulaErrorRecord_(record) {
  return STAGING_SYNC.REQUIRED_COLUMNS.some(function (name) {
    return /^#(?:REF!|N\/A|ERROR!|VALUE!|DIV\/0!|NAME\?)$/i.test(normalizeText_(record[name]));
  });
}

/**
 * Membandingkan seluruh kolom milik sumber.
 * @param {Object} source Record staging terbaru.
 * @param {Object} target Record Outbound_Log saat ini.
 * @param {Array<string>} fields Kolom yang dibandingkan.
 * @return {boolean} True bila ada satu nilai pun yang berbeda.
 */
function hasSourceChanges_(source, target, fields) {
  return fields.some(function (header) {
    return sourceValuesDiffer_(header, source[header], target[header]);
  });
}

/**
 * Perbandingan nilai sumber vs Outbound_Log.
 * Qty dibandingkan sebagai angka, tanggal sebagai tanggal+jam kanonik, teks
 * dibandingkan apa adanya (trim) agar perubahan satu karakter pun terdeteksi.
 *
 * @param {string} header Nama kolom.
 * @param {*} left Nilai sumber.
 * @param {*} right Nilai Outbound_Log.
 * @return {boolean} True bila berbeda.
 */
function sourceValuesDiffer_(header, left, right) {
  if (STAGING_SYNC.NUMERIC_COLUMNS.indexOf(header) !== -1) {
    const leftText = normalizeText_(left);
    const rightText = normalizeText_(right);

    if (leftText === '' && rightText === '') return false;

    return toNumber_(left) !== toNumber_(right);
  }

  if (STAGING_SYNC.DATE_COLUMNS.indexOf(header) !== -1) {
    return canonicalDateValue_(left) !== canonicalDateValue_(right);
  }

  return normalizeText_(left) !== normalizeText_(right);
}

/**
 * Normalisasi tanggal/timestamp untuk perbandingan yang stabil antar format
 * tampilan (mis. "2026-11-20 08:00:00" vs "20/11/2026 08:00").
 *
 * @param {*} value Nilai tanggal.
 * @return {string} "yyyy-MM-dd HH:mm:ss" atau teks asli bila tidak dikenali.
 */
function canonicalDateValue_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) return formatDateTime_(value);

  const text = normalizeText_(value);

  if (!text) return '';

  const iso = parseDateOnly_(text);

  if (!iso) return text;

  const time = text.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);

  if (!time) return iso;

  return iso + ' ' + pad2_(Number(time[1])) + ':' + time[2] + ':' + (time[3] || '00');
}

/**
 * Menyiapkan nilai sel Outbound_Log. Qty selalu ditulis sebagai angka murni
 * sehingga sel yang sebelumnya terkunci rumus tetap dapat diperbarui.
 *
 * @param {string} header Nama kolom.
 * @param {*} value Nilai.
 * @return {*} Nilai siap tulis.
 */
function toOutboundSheetValue_(header, value) {
  if (STAGING_SYNC.NUMERIC_COLUMNS.indexOf(header) !== -1) {
    return normalizeText_(value) === '' ? '' : toNumber_(value);
  }

  return value === undefined || value === null ? '' : value;
}

/**
 * Ubah baris nilai sheet menjadi record berdasarkan header.
 * @param {Array<string>} headers Header sheet.
 * @param {Array<*>} values Nilai baris.
 * @return {Object} Record dengan kunci sesuai header.
 */
function recordFromHeaderValues_(headers, values) {
  const record = {};

  headers.forEach(function (header, index) {
    if (!header) return;
    record[header] = values[index] === undefined || values[index] === null ? '' : values[index];
  });

  return record;
}

/**
 * Status order hasil tarikan Staging. Status awal/kosong langsung dianggap
 * PICKED agar stok dipotong pada transaksi yang sama. Status proses lanjut
 * dari Staging tetap dipertahankan.
 *
 * @param {*} status Status dari sheet Staging.
 * @return {string} Status Outbound_Log.
 */
function resolveStagingImportStatus_(status) {
  const value = normalizeText_(status).toUpperCase();

  if (!value || value === 'PENDING' || value === 'OPEN' || value === 'DRAFT' ||
      value === 'SUBMITTED' || value === 'PENDING_APPROVAL') {
    return STAGING_SYNC.DEFAULT_STATUS;
  }

  return value;
}

/**
 * Membentuk baris INSERT baru dari data staging.
 * ID memakai ID sumber bila masih bebas, atau ID baru OUT-yyyyMMdd-###.
 * Status awal PICKED dan tanggal pick/order diisi dari sumber atau waktu sync.
 *
 * @param {Object} source Record staging.
 * @param {Array<string>} headers Header Outbound_Log.
 * @param {Object<string, boolean>} usedIds ID yang sudah dipakai.
 * @param {{prefix: string, maxSequence: number}} idState Counter ID harian.
 * @return {Array<*>} Baris siap setValues.
 */
function buildStagingInsertRow_(source, headers, usedIds, idState) {
  let id = normalizeText_(source.ID_Outbound);

  if (!id || usedIds[id.toUpperCase()]) {
    do {
      idState.maxSequence++;
      id = idState.prefix + String(idState.maxSequence).padStart(3, '0');
    } while (usedIds[id.toUpperCase()]);
  }

  usedIds[id.toUpperCase()] = true;

  const timestamp = currentTimestamp_();
  const status = resolveStagingImportStatus_(source.Status_Kirim);
  const mapped = Object.assign({}, source, {
    ID_Outbound: id,
    Tanggal_Order: canonicalDateValue_(source.Tanggal_Order) || timestamp,
    Tanggal_Pick: canonicalDateValue_(source.Tanggal_Pick) || timestamp,
    Status_Kirim: status
  });

  if (status === 'DISPATCHED' && !normalizeText_(mapped.Tanggal_Dispatch)) {
    mapped.Tanggal_Dispatch = timestamp;
  }

  return headers.map(function (header) {
    if (!header) return '';
    return toOutboundSheetValue_(header, mapped[header]);
  });
}

/**
 * Entri laporan untuk baris yang dilewati karena sudah memotong stok.
 *
 * @param {Object|null} source Record staging (null bila hilang dari sumber).
 * @param {Object} outboundRow Baris Outbound_Log.
 * @param {string} reason Alasan: sumber_berubah / tidak_ada_di_sumber.
 * @return {{idOutbound: string, noDo: string, kodeSku: string, statusKirim: string, reason: string}}
 */
function buildSkippedShippedEntry_(source, outboundRow, reason) {
  const record = outboundRow && outboundRow.record ? outboundRow.record : {};
  const sourceRecord = source || {};

  return {
    idOutbound: normalizeText_(record.ID_Outbound),
    noDo: normalizeText_(record.No_DO) || normalizeText_(sourceRecord.No_DO),
    kodeSku: normalizeText_(record.Kode_SKU) || normalizeText_(sourceRecord.Kode_SKU),
    statusKirim: normalizeText_(record.Status_Kirim).toUpperCase(),
    reason: reason
  };
}

/**
 * Pesan ringkas untuk notifikasi WebApp.
 *
 * @param {{insertedCount:number,updatedCount:number,deletedCount:number,cancelledCount?:number,skippedShippedCount:number,skippedCount:number}} summary Ringkasan.
 * @return {string} Pesan.
 */
function buildStagingSyncMessage_(summary) {
  const parts = [
    '+' + summary.insertedCount + ' baru',
    summary.updatedCount + ' diperbarui',
    summary.deletedCount + ' dihapus'
  ];

  if (summary.cancelledCount) {
    parts.push(summary.cancelledCount + ' dibatalkan & stok dikembalikan');
  }

  if (summary.skippedShippedCount) {
    parts.push(summary.skippedShippedCount + ' dilewati (sudah diproses stok)');
  }

  if (summary.skippedCount) {
    parts.push(summary.skippedCount + ' baris sumber tidak valid');
  }

  const noChange = !summary.insertedCount && !summary.updatedCount && !summary.deletedCount &&
    !summary.cancelledCount;

  return 'Sync SO selesai: ' + parts.join(', ') + '.' +
    (noChange ? ' Outbound_Log sudah sesuai dengan Staging Order Sales.' : '');
}

/** Trigger handler: sinkronisasi kedua gudang secara berurutan. */
function cronSyncAllStagingOutbound() {
  return {
    EPIC: syncStagingForWarehouse('EPIC'),
    GEA: syncStagingForWarehouse('GEA')
  };
}

/**
 * Rekonsiliasi Outbound_Log manual/AppSheet yang sudah berada pada status
 * PICK/PICKING/PICKED/PACKING/CHECKED/DISPATCHED/DELIVERED agar tercatat pada
 * Kartu_Stok dan memotong Stok_Gudang. Baris CANCELLED yang stoknya sudah
 * terpotong akan di-rollback.
 *
 * Aman dipanggil berulang: Referensi_ID + Kode_SKU pada Kartu_Stok dipakai
 * sebagai penanda idempotensi sehingga transaksi tidak dipotong dua kali.
 *
 * @param {string} warehouseCode Kode gudang EPIC/GEA.
 * @param {{dryRun?: boolean}} [options] dryRun=true hanya menghitung yang akan diperbaiki.
 * @return {{warehouse: string, reconciledCount: number, skippedCount: number, message: string}}
 */
function reconcileWarehouseOutbound(warehouseCode, options) {
  const warehouse = normalizeWarehouseCode_(warehouseCode);
  const dryRun = !!(options && (options.dryRun === true || options.dryRun === 'true'));

  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(warehouse) === -1) {
    throw createAppError(400, 'Gudang operasional tidak valid: ' + (warehouseCode || '-'));
  }

  const lock = LockService.getScriptLock();

  try {
    lock.waitLock(20000);

    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const outboundRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
    const operations = [];
    let skippedCount = 0;

    outboundRecords.rows.forEach(function (row) {
      const status = normalizeOutboundStatus_(row.record.Status_Kirim);

      if (!isOutboundStockOutStatus_(status) && !isOutboundCancelledStatus_(status)) return;

      const idOutbound = normalizeText_(row.record.ID_Outbound);
      const sku = normalizeText_(row.record.Kode_SKU);
      const qty = toNumber_(row.record.Qty);

      if (!idOutbound || !sku || !(qty > 0)) {
        skippedCount++;
        return;
      }

      operations.push({
        record: row.record,
        targetStatus: status,
        previousStatus: '',
        forceDeduct: isOutboundStockOutStatus_(status)
      });
    });

    let movement;

    if (dryRun) {
      // Pratinjau tanpa penulisan: gunakan ledger yang sama dengan jalur nyata.
      const kartuRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
      const ledger = buildOutboundLedgerState_(kartuRecords);
      let wouldDeduct = 0;
      let wouldRollback = 0;

      operations.forEach(function (operation) {
        const record = operation.record;
        const reference = normalizeText_(record.ID_Outbound) || normalizeText_(record.No_DO);
        const key = outboundLedgerKey_(reference, record.Kode_SKU);
        const refKey = normalizeText_(reference).toUpperCase();
        const active = hasActiveOutboundDeduction_(ledger, refKey, key);

        if (isOutboundCancelledStatus_(operation.targetStatus)) {
          if (active) wouldRollback++;
        } else if (!active) {
          wouldDeduct++;
        }
      });

      movement = {
        deductedCount: wouldDeduct,
        rolledBackCount: wouldRollback,
        skippedCount: 0,
        mutationIds: []
      };
    } else {
      movement = applyOutboundStockMovements_(spreadsheet, operations, {
        warehouse: warehouse,
        pic: 'SYSTEM_RECONCILE',
        timestamp: currentTimestamp_()
      });
    }

    const reconciledCount = movement.deductedCount + movement.rolledBackCount;
    const totalSkipped = skippedCount + movement.skippedCount;

    Logger.log(
      '[RECONCILE][' + warehouse + '] ' + reconciledCount + ' transaksi berhasil direkonsiliasi' +
      (totalSkipped ? ', ' + totalSkipped + ' baris dilewati' : '') + '.'
    );

    const label = dryRun ? 'akan direkonsiliasi' : 'berhasil direkonsiliasi';

    return {
      warehouse: warehouse,
      dryRun: dryRun,
      reconciledCount: reconciledCount,
      deductedCount: movement.deductedCount,
      rolledBackCount: movement.rolledBackCount,
      skippedCount: totalSkipped,
      message: reconciledCount
        ? reconciledCount + ' transaksi ' + label +
          (totalSkipped ? '; ' + totalSkipped + ' baris dilewati.' : '.')
        : 'Tidak ada transaksi outbound manual yang perlu direkonsiliasi' +
          (totalSkipped ? '; ' + totalSkipped + ' baris dilewati.' : '.')
    };
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

/**
 * Nilai tanggal Outbound_Log menjadi string timestamp kanonik.
 * Nilai kosong/tidak valid memakai fallback.
 *
 * @param {*} value Nilai sel Tanggal_Order.
 * @param {string} fallback Timestamp pengganti.
 * @return {string} yyyy-MM-dd HH:mm:ss atau teks aslinya.
 */
function toReconcileTimestamp_(value, fallback) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return formatDateTime_(value);
  }

  const text = normalizeText_(value);
  return text || fallback;
}

/**
 * Rekonsiliasi outbound manual untuk kedua gudang operasional secara berurutan.
 *
 * @return {string} Pesan ringkasan hasil rekonsiliasi.
 */
function reconcileAllManualOutbound() {
  const epic = reconcileWarehouseOutbound('EPIC');
  const gea = reconcileWarehouseOutbound('GEA');
  const results = [epic, gea];
  const total = results.reduce(function (sum, result) {
    return sum + result.reconciledCount;
  }, 0);

  const lines = results.map(function (result) {
    return result.warehouse + ': ' + result.message;
  });

  return 'Rekonsiliasi outbound manual selesai. Total ' + total + ' transaksi. ' + lines.join(' ');
}

const OutboundService = {
  getOutboundList: getOutboundList,
  getOutboundSummary: getOutboundSummary,
  createPicking: createPicking,
  dispatchOutbound: dispatchOutbound,
  confirmDelivery: confirmDelivery,
  updateOutboundDates: updateOutboundDates,
  updateOutboundStatus: updateOutboundStatus,
  updateOutboundBatchStatus: updateOutboundBatchStatus,
  syncStagingOutbound: syncStagingOutbound,
  syncStagingForWarehouse: syncStagingForWarehouse,
  getOutletLeadTimeList: getOutletLeadTimeList,
  saveOutletLeadTime: saveOutletLeadTime,
  recalcOutboundOtd: recalcOutboundOtd,
  ensureMasterOutletSheet: ensureMasterOutletSheet,
  syncMasterOutletsFromLogs: syncMasterOutletsFromLogs,
  reconcileWarehouseOutbound: reconcileWarehouseOutbound,
  reconcileAllManualOutbound: reconcileAllManualOutbound
};
