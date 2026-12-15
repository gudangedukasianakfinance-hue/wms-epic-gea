/**
 * ExecutiveOverviewService.gs
 * ---------------------------------------------------------------------------
 * Agregasi real-time untuk halaman WAREHOUSE OVERVIEW (CV. EPIC & PT. GEA).
 *
 * Semua fungsi di sini READ-ONLY terhadap Google Sheets dan hanya memakai
 * readSheetRecords_() (cache per-request Tahap 1) sehingga sangat ringan.
 * Tidak ada perubahan struktur kolom pada sheet mana pun.
 *
 * Data yang diagregasi (sumber: tab Outbound_Log, identifikasi per No. DO unik;
 * baris item/SKU ganda untuk No. DO yang sama tidak menambah total):
 *   1. Penyelesaians PO: totalPo, onProgress, done, completionRate, dan
 *      tren bulanan Jan-Des pada tahun aktif.
 *   2. Performa pengiriman & delay: totalDo, onTime, delay, onTimeRate,
 *      dan maksimal 5 DO terbaru yang tertunda/delay.
 *
 * Agregasi dilakukan simetris untuk kedua gudang operasional (EPIC & GEA).
 */

const EXECUTIVE_OVERVIEW_ENTITIES = ['EPIC', 'GEA'];

const EXECUTIVE_PO_DONE_STATUSES = [
  'DISPATCHED', 'DELIVERED', 'DONE', 'SELESAI', 'TERKIRIM'
];

const EXECUTIVE_PO_ON_PROGRESS_STATUSES = [
  'PICKED', 'DRAFT', 'PENDING', 'PACKING', 'ON_PROGRESS'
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
 * Normalisasi status Outbound_Log ke huruf besar tanpa spasi tepi.
 * @param {*} value Nilai status mentah.
 * @return {string}
 */
function executiveNormalizeStatus_(value) {
  return normalizeText_(value).toUpperCase();
}

/**
 * Apakah status Outbound_Log termasuk kelompok "belum selesai" (on progress).
 * @param {string} status Status sudah dinormalisasi.
 * @return {boolean}
 */
function executiveIsPoOnProgress_(status) {
  return EXECUTIVE_PO_ON_PROGRESS_STATUSES.indexOf(status) !== -1;
}

/**
 * Apakah status Outbound_Log termasuk kelompok "selesai/terkirim" (done).
 * @param {string} status Status sudah dinormalisasi.
 * @return {boolean}
 */
function executiveIsPoDone_(status) {
  return EXECUTIVE_PO_DONE_STATUSES.indexOf(status) !== -1;
}

/**
 * Tanggal efektif satu baris Outbound_Log untuk pengelompokan bulan.
 * Mengikuti prioritas kolom yang sama dengan OutboundService.gs
 * (Tanggal_Order -> Tanggal_Pick -> Tanggal_Dispatch), lalu Tanggal sebagai
 * fallback. Setiap nilai diparse dengan parseDateOnly_ sehingga berbagai
 * variasi format tanggal sheet tetap terbaca (zona WITA Asia/Makassar).
 * @param {Object} record Record Outbound_Log.
 * @return {string|null} Tanggal kanonik 'yyyy-MM-dd' atau null.
 */
function executiveOutboundRowDate_(record) {
  if (!record) return null;
  const candidates = [
    record.Tanggal_Order,
    record.Tanggal_Pick,
    record.Tanggal_Dispatch,
    record.Tanggal
  ];

  for (let i = 0; i < candidates.length; i++) {
    if (normalizeText_(candidates[i]) === '') continue;
    const tanggal = parseDateOnly_(candidates[i]);
    if (tanggal) return tanggal;
  }

  return null;
}

/**
 * Membaca tab Outbound_Log. Mengembalikan null bila tab tidak tersedia.
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang EPIC/GEA.
 * @return {Object|null} Hasil getRequiredSheetRecords_ atau null.
 */
function getExecutiveOutboundRecords_(spreadsheet) {
  if (!spreadsheet || typeof spreadsheet.getSheetByName !== 'function') return null;

  const sheet = spreadsheet.getSheetByName(CONFIG.TABS.OUTBOUND_LOG);
  if (!sheet || sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) return null;

  return getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
}

/**
 * Kelompokkan baris Outbound_Log per No. DO unik.
 *
 * Setiap No. DO menjadi satu entri; baris item/SKU ganda untuk No. DO yang
 * sama tidak menambah total. Tanggal entri adalah tanggal terendah antar
 * baris yang punya tanggal terbaca.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang EPIC/GEA.
 * @return {Array<{noDo: string, tanggal: string|null, rows: Array<Object>}>}
 */
function getExecutiveOutboundDoEntries_(spreadsheet) {
  const entries = [];
  const index = {};

  const records = getExecutiveOutboundRecords_(spreadsheet);
  if (!records) return entries;

  records.rows.forEach(function (row) {
    const record = row.record || {};
    const noDo = normalizeText_(record.No_DO);
    if (!noDo) return;

    const key = noDo.toUpperCase();
    if (!index[key]) {
      index[key] = { noDo: noDo, tanggal: null, rows: [] };
      entries.push(index[key]);
    }

    index[key].rows.push(record);

    const tanggal = executiveOutboundRowDate_(record);
    if (tanggal && (!index[key].tanggal || tanggal < index[key].tanggal)) {
      index[key].tanggal = tanggal;
    }
  });

  return entries;
}

/**
 * Apakah No. DO sudah selesai/terkirim berdasarkan salah satu baris itemnya:
 * status selesai/terkirim (DISPATCHED, DELIVERED, DONE, SELESAI, TERKIRIM)
 * atau memiliki tanggal kirim/dispatch terisi.
 * @param {Object} entry Entri No. DO hasil getExecutiveOutboundDoEntries_.
 * @return {boolean}
 */
function executiveOutboundDoIsDone_(entry) {
  for (let i = 0; i < entry.rows.length; i++) {
    const record = entry.rows[i] || {};

    if (executiveIsPoDone_(executiveNormalizeStatus_(record.Status_Kirim)) ||
        executiveIsPoDone_(executiveNormalizeStatus_(record.Status_OTD))) {
      return true;
    }

    if (parseDateOnly_(record.Tanggal_Dispatch) || parseDateOnly_(record.Tgl_Aktual_Tiba)) {
      return true;
    }
  }

  return false;
}

/**
 * Pilih representasi satu No. DO dari seluruh baris itemnya: baris dengan
 * tanggal terbaru; bila tertanggal sama, baris terakhir yang dipakai.
 * @param {Object} entry Entri No. DO.
 * @return {Object|null} Record representasi atau null.
 */
function executiveOutboundRepresentativeRecord_(entry) {
  let bestRecord = null;
  let bestDate = null;

  entry.rows.forEach(function (record) {
    const tanggal = executiveOutboundRowDate_(record);
    if (bestRecord === null || (tanggal && (!bestDate || tanggal >= bestDate))) {
      bestRecord = record;
      bestDate = tanggal;
    }
  });

  return bestRecord;
}

/**
 * Hitung ringkasan penyelesaian PO (pesanan masuk outlet) untuk satu gudang.
 *
 * Sumber data: tab Outbound_Log, dikelompokkan per No. DO unik. totalPo
 * menghitung No. DO unik pada periode yang dipilih; done/onProgress
 * dipisahkan berdasarkan status baris item No. DO (selesai/terkirim vs
 * masih dalam proses gudang).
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

  const entries = getExecutiveOutboundDoEntries_(spreadsheet);
  const targetYear = String(tahun || '');
  const targetMonth = normalizeText_(bulan || '');

  entries.forEach(function (entry) {
    if (!entry.tanggal) return;

    // Tren bulanan: satu No. DO unik per bulan pada tahun aktif.
    if (!targetYear || entry.tanggal.slice(0, 4) === targetYear) {
      const monthIndex = Number(entry.tanggal.slice(5, 7)) - 1;
      if (monthIndex >= 0 && monthIndex <= 11) {
        result.monthly[monthIndex]++;
      }
    }

    // Filter periode bulan untuk totalPo/done/onProgress.
    if (targetMonth && normalizeMonthYYYYMM_(entry.tanggal) !== targetMonth) return;
    if (targetYear && entry.tanggal.slice(0, 4) !== targetYear) return;

    result.totalPo++;
    if (executiveOutboundDoIsDone_(entry)) {
      result.done++;
    } else {
      result.onProgress++;
    }
  });

  result.completionRate = result.totalPo > 0
    ? Math.round((result.done / result.totalPo) * 100)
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
 * totalDo dihitung dari No. DO unik pada periode yang dipilih (bulan
 * sama dengan metrik penyelesaian PO); setiap No. DO dihitung sekali
 * tanpa duplikasi per item/SKU.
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

  const entries = getExecutiveOutboundDoEntries_(spreadsheet);
  const targetYear = String(tahun || '');
  const targetMonth = normalizeText_(bulan || '');

  const dos = {};

  entries.forEach(function (entry) {
    if (!entry.tanggal) return;

    // Tren bulanan: satu No. DO unik per bulan pada tahun aktif.
    if (!targetYear || entry.tanggal.slice(0, 4) === targetYear) {
      const monthIndex = Number(entry.tanggal.slice(5, 7)) - 1;
      if (monthIndex >= 0 && monthIndex <= 11) {
        result.monthly[monthIndex]++;
      }
    }

    if (targetMonth && normalizeMonthYYYYMM_(entry.tanggal) !== targetMonth) return;
    if (targetYear && entry.tanggal.slice(0, 4) !== targetYear) return;

    dos[entry.noDo] = entry;
  });

  const leadTimeCache = {};

  Object.keys(dos).forEach(function (noDo) {
    const entry = dos[noDo];
    const record = executiveOutboundRepresentativeRecord_(entry);
    if (!record) return;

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
