/**
 * ExecutiveOverviewService.gs
 * ---------------------------------------------------------------------------
 * Agregasi real-time untuk halaman WAREHOUSE OVERVIEW (CV. EPIC & PT. GEA).
 *
 * Semua fungsi di sini READ-ONLY terhadap Google Sheets dan hanya memakai
 * readSheetRecords_() (cache per-request Tahap 1) sehingga sangat ringan.
 * Tidak ada perubahan struktur kolom pada sheet mana pun.
 *
 * Data yang diagregasi:
 *   1. Penyelesaian PO (tab Pengajuan_Order): totalPo, onProgress, done,
 *      completionRate, dan tren bulanan Jan-Des pada tahun aktif.
 *   2. Performa pengiriman & delay (tab Outbound_Log): totalDo, onTime,
 *      delay, onTimeRate, dan maksimal 5 DO terbaru yang tertunda/delay.
 *
 * Agregasi dilakukan simetris untuk kedua gudang operasional (EPIC & GEA).
 */

const EXECUTIVE_OVERVIEW_ENTITIES = ['EPIC', 'GEA'];

const EXECUTIVE_PO_ON_PROGRESS_STATUSES = [
  'DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIAL', 'PENDING', 'PENDING_APPROVAL'
];

const EXECUTIVE_PO_DONE_STATUSES = [
  'RECEIVED', 'COMPLETED', 'CLOSED', 'DONE', 'FINISHED', 'DELIVERED'
];

const EXECUTIVE_DELAY_STATUSES = ['DELAY', 'LATE', 'TERLAMBAT'];

/**
 * Mengembalikan bulan/tahun default sesuai WITA (Asia/Makassar).
 * @return {{bulan: string, tahun: string}} bulan 'YYYY-MM', tahun 'YYYY'.
 */
function executiveDefaultPeriod_() {
  const now = new Date();
  return {
    bulan: Utilities.formatDate(now, CONFIG.TIMEZONE, 'yyyy-MM'),
    tahun: Utilities.formatDate(now, CONFIG.TIMEZONE, 'yyyy')
  };
}

/**
 * Normalisasi parameter bulan/tahun; default ke periode berjalan WITA.
 * @param {*} bulanNilai Parameter bulan (YYYY-MM) atau undefined.
 * @param {*} tahunNilai Parameter tahun (YYYY) atau undefined.
 * @return {{bulan: string, tahun: string}}
 */
function normalizeExecutivePeriod_(bulanNilai, tahunNilai) {
  const bulanan = executiveDefaultPeriod_();
  const bulan = normalizeMonthYYYYMM_(bulanNilai) || bulanan.bulan;
  const tahun = String(tahunNilai == null ? '' : tahunNilai).trim();
  const tahunValid = /^\d{4}$/.test(tahun) ? tahun : bulanan.tahun;
  return { bulan: bulan, tahun: tahunValid };
}

/**
 * Normalisasi status pengajuan PO ke huruf besar tanpa spasi tepi.
 * @param {*} value Nilai status mentah.
 * @return {string}
 */
function executiveNormalizeStatus_(value) {
  return normalizeText_(value).toUpperCase();
}

/**
 * Apakah status PO termasuk kelompok "belum selesai" (on progress).
 * @param {string} status Status sudah dinormalisasi.
 * @return {boolean}
 */
function executiveIsPoOnProgress_(status) {
  return EXECUTIVE_PO_ON_PROGRESS_STATUSES.indexOf(status) !== -1;
}

/**
 * Apakah status PO termasuk kelompok "selesai/diterima penuh" (done).
 * @param {string} status Status sudah dinormalisasi.
 * @return {boolean}
 */
function executiveIsPoDone_(status) {
  return EXECUTIVE_PO_DONE_STATUSES.indexOf(status) !== -1;
}

/**
 * Hitung ringkasan PO untuk satu gudang pada satu spreadsheet.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang EPIC/GEA.
 * @param {string} tahun Target tahun 'YYYY'.
 * @param {string} [bulan] Filter bulan 'YYYY-MM' atau kosong untuk seluruh tahun.
 * @return {{totalPo: number, onProgress: number, done: number, completionRate: number, monthly: Array<number>}}
 */
function computeExecutivePoSummary_(spreadsheet, tahun, bulan) {
  const result = {
    totalPo: 0,
    onProgress: 0,
    done: 0,
    completionRate: 0,
    monthly: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  };

  const sheet = spreadsheet.getSheetByName(CONFIG.TABS.PENGAJUAN_ORDER);
  if (!sheet || sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) {
    return result;
  }

  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.PENGAJUAN_ORDER);
  const targetYear = String(tahun || '');
  const targetMonth = normalizeText_(bulan || '');

  const docs = {};
  const order = [];

  records.rows.forEach(function (row) {
    const record = row.record || {};
    const noSurat = normalizeText_(record.No_Surat);
    if (!noSurat) return;

    const tanggal = parseDateOnly_(record.Tanggal);
    if (!tanggal) return;

    // Hanya hitung dokumen pada tahun aktif.
    if (tanggal.slice(0, 4) !== targetYear) return;

    // Tren bulanan: hitung dokumen unik per bulan kalender tahun aktif.
    const monthIndex = Number(tanggal.slice(5, 7)) - 1;
    if (monthIndex >= 0 && monthIndex <= 11) {
      // Tandai bulan ini tercapai oleh setidaknya satu dokumen unik.
      if (!docs[noSurat]) {
        result.monthly[monthIndex]++;
        docs[noSurat] = true;
        order.push(noSurat);
      }
    }

    // Filter bulan aktif untuk scorecard.
    if (targetMonth && normalizeMonthYYYYMM_(tanggal) !== targetMonth) return;

    if (!docs[noSurat]) {
      // Jika sudah di-tandai di atas karena tren, hindari double count totalPo.
      // Hitung totalPo hanya sekali per dokumen unik pada periode yang diminta.
    }
  });

  // Hitung ulang totalPo/onProgress/done dengan filter periode yang sama,
  // tanpa bergantung pada penanda tren di atas (yang tidak memfilter bulan).
  const filteredKeys = {};
  records.rows.forEach(function (row) {
    const record = row.record || {};
    const noSurat = normalizeText_(record.No_Surat);
    if (!noSurat) return;
    const tanggal = parseDateOnly_(record.Tanggal);
    if (!tanggal || tanggal.slice(0, 4) !== targetYear) return;
    if (targetMonth && normalizeMonthYYYYMM_(tanggal) !== targetMonth) return;
    if (!filteredKeys[noSurat]) {
      filteredKeys[noSurat] = record;
    }
  });

  Object.keys(filteredKeys).forEach(function (noSurat) {
    const record = filteredKeys[noSurat];
    const status = executiveNormalizeStatus_(record.Status_Pengajuan);
    result.totalPo++;
    if (executiveIsPoDone_(status)) {
      result.done++;
    } else if (executiveIsPoOnProgress_(status)) {
      result.onProgress++;
    }
  });

  result.completionRate = result.totalPo > 0
    ? Math.round(result.done * 1000 / result.totalPo) / 10
    : 0;

  return result;
}

/**
 * Cari lead time hari outlet dari Master_Outlet (DB_MASTER).
 * @param {Spreadsheet} masterSpreadsheet Spreadsheet DB_MASTER.
 * @param {string} namaOutlet Nama outlet tujuan.
 * @return {number} Lead time hari (>= 0).
 */
function executiveOutletLeadTime_(masterSpreadsheet, namaOutlet) {
  const nama = normalizeText_(namaOutlet);
  if (!nama) return 0;
  try {
    const records = readSheetRecords_(masterSpreadsheet, CONFIG.TABS.MASTER_OUTLET);
    if (!records.sheet || !records.headerIndex.Nama_Outlet) return 0;
    const target = nama.toUpperCase();
    let found = null;
    for (let i = 0; i < records.rows.length; i++) {
      const record = records.rows[i].record || {};
      if (normalizeText_(record.Nama_Outlet).toUpperCase() === target) {
        found = record;
        break;
      }
    }
    if (!found) return 0;
    return Math.max(0, toNumber_(found.Lead_Time_Hari));
  } catch (error) {
    return 0;
  }
}

/**
 * Hitung keterlambatan hari satu DO.
 * Target = Tanggal_Dispatch (fallback Tanggal_Order) + lead time outlet.
 * @param {Object} record Record Outbound_Log.
 * @param {number} leadTime Hari lead time outlet.
 * @param {string} todayStr Tanggal referensi 'yyyy-MM-dd' (WITA).
 * @return {{target: string|null, actual: string|null, delayDays: number, overdue: boolean}}
 */
function executiveDelayDetail_(record, leadTime, todayStr) {
  const dispatch = parseDateOnly_(record.Tanggal_Dispatch) ||
    parseDateOnly_(record.Tanggal_Order) || '';
  const target = dispatch ? addCalendarDays_(dispatch, leadTime) : null;
  const actual = parseDateOnly_(record.Tgl_Aktual_Tiba) ||
    parseDateOnly_(record.Tgl_Target_Kirim) || '';
  const statusOtd = normalizeText_(record.Status_OTD).toUpperCase();
  const statusKirim = normalizeText_(record.Status_Kirim).toUpperCase();

  let delayDays = 0;
  let overdue = false;

  if (EXECUTIVE_DELAY_STATUSES.indexOf(statusOtd) !== -1 ||
      statusKirim === 'DELAY' || statusKirim === 'TERLAMBAT') {
    overdue = true;
  }

  if (target) {
    const compareDate = actual || todayStr;
    if (compareDate && compareDate > target) {
      const d1 = new Date(target + 'T00:00:00Z');
      const d2 = new Date(compareDate + 'T00:00:00Z');
      delayDays = Math.max(0, Math.ceil((d2 - d1) / 86400000));
      if (delayDays > 0) overdue = true;
    }
  }

  // PICKED yang sudah melewati target tanpa konfirmasi terima = tertunda.
  if (target && statusKirim === 'PICKED' && !actual) {
    const d1 = new Date(target + 'T00:00:00Z');
    const d2 = new Date(todayStr + 'T00:00:00Z');
    if (d2 > d1) {
      delayDays = Math.max(delayDays, Math.ceil((d2 - d1) / 86400000));
      overdue = true;
    }
  }

  return { target: target, actual: actual || null, delayDays: delayDays, overdue: overdue };
}

/**
 * Hitung ringkasan pengiriman & delay untuk satu gudang.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang EPIC/GEA.
 * @param {Spreadsheet} masterSpreadsheet Spreadsheet DB_MASTER (lead time).
 * @param {string} tahun Target tahun 'YYYY'.
 * @param {string} [bulan] Filter bulan 'YYYY-MM' atau kosong.
 * @param {string} todayStr Tanggal referensi WITA 'yyyy-MM-dd'.
 * @return {{totalDo: number, onTime: number, delay: number, onTimeRate: number, lateDos: Array<{noDo: string, tujuan: string, delayDays: number}>, monthly: Array<number>}}
 */
function computeExecutiveOutboundSummary_(spreadsheet, masterSpreadsheet, tahun, bulan, todayStr) {
  const result = {
    totalDo: 0,
    onTime: 0,
    delay: 0,
    onTimeRate: 0,
    lateDos: [],
    monthly: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  };

  const sheet = spreadsheet.getSheetByName(CONFIG.TABS.OUTBOUND_LOG);
  if (!sheet || sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) {
    return result;
  }

  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
  const targetYear = String(tahun || '');
  const targetMonth = normalizeText_(bulan || '');

  const dos = {};
  const dosOrder = [];

  records.rows.forEach(function (row) {
    const record = row.record || {};
    const noDo = normalizeText_(record.No_DO);
    if (!noDo) return;
    const tanggal = parseDateOnly_(
      record.Tanggal_Dispatch || record.Tanggal_Order || record.Tanggal
    );
    if (!tanggal || tanggal.slice(0, 4) !== targetYear) return;

    // Tren bulanan per No_DO unik.
    const monthIndex = Number(tanggal.slice(5, 7)) - 1;
    if (!dos[noDo] && monthIndex >= 0 && monthIndex <= 11) {
      result.monthly[monthIndex]++;
    }

    if (targetMonth && normalizeMonthYYYYMM_(tanggal) !== targetMonth) return;

    if (!dos[noDo]) {
      dos[noDo] = { record: record, firstSeen: tanggal };
      dosOrder.push(noDo);
    } else {
      // Pertahankan record dengan tanggal terbaru sebagai representasi DO.
      if (tanggal > dos[noDo].firstSeen) {
        dos[noDo].record = record;
        dos[noDo].firstSeen = tanggal;
      }
    }
  });

  const leadTimeCache = {};

  dosOrder.forEach(function (noDo) {
    const entry = dos[noDo];
    const record = entry.record;
    const statusOtd = normalizeText_(record.Status_OTD).toUpperCase();
    const namaOutlet = normalizeText_(record.Tujuan_Customer);

    let leadTime = leadTimeCache[namaOutlet];
    if (leadTime === undefined) {
      leadTime = executiveOutletLeadTime_(masterSpreadsheet, namaOutlet);
      leadTimeCache[namaOutlet] = leadTime;
    }

    const detail = executiveDelayDetail_(record, leadTime, todayStr);

    result.totalDo++;
    if (statusOtd === 'ON_TIME' || (!detail.overdue && statusOtd !== 'DELAY')) {
      result.onTime++;
    } else if (detail.overdue || statusOtd === 'DELAY') {
      result.delay++;
      if (result.lateDos.length < 5) {
        result.lateDos.push({
          noDo: noDo,
          tujuan: namaOutlet || '-',
          delayDays: detail.delayDays
        });
      }
    }
  });

  // Urutkan lateDos berdasarkan delayDays menurun, ambil maksimal 5 terlama.
  result.lateDos.sort(function (a, b) {
    return b.delayDays - a.delayDays;
  });
  result.lateDos = result.lateDos.slice(0, 5);

  result.onTimeRate = result.totalDo > 0
    ? Math.round(result.onTime * 1000 / result.totalDo) / 10
    : 0;

  return result;
}

/**
 * Handler utama endpoint WAREHOUSE_EXECUTIVE_OVERVIEW.
 *
 * @param {Object} ctx Context router.
 * @return {{generatedAt: string, bulan: string, tahun: string, entities: Array<{warehouse: string, name: string, po: Object, outbound: Object}>}}
 */
function getWarehouseExecutiveOverview(ctx) {
  const period = normalizeExecutivePeriod_(
    ctx.get('bulan', null),
    ctx.get('tahun', null)
  );
  const todayStr = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
  const masterSpreadsheet = getMasterSpreadsheet_();

  const entities = EXECUTIVE_OVERVIEW_ENTITIES.map(function (code) {
    const spreadsheet = getWarehouseSpreadsheet_(code);
    const po = computeExecutivePoSummary_(spreadsheet, period.tahun, period.bulan);
    const outbound = computeExecutiveOutboundSummary_(
      spreadsheet, masterSpreadsheet, period.tahun, period.bulan, todayStr
    );
    const config = CONFIG.WAREHOUSES[code] || {};
    return {
      warehouse: code,
      name: config.name || ('Gudang ' + code),
      po: po,
      outbound: outbound
    };
  });

  return {
    generatedAt: currentTimestamp_(),
    bulan: period.bulan,
    tahun: period.tahun,
    entities: entities
  };
}

const ExecutiveOverviewService = {
  getWarehouseExecutiveOverview: getWarehouseExecutiveOverview,
  computeExecutivePoSummary: computeExecutivePoSummary_,
  computeExecutiveOutboundSummary: computeExecutiveOutboundSummary_
};
