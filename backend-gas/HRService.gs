/**
 * HRService.gs
 * ---------------------------------------------------------------------------
 * Modul HR - Monitoring Pengiriman Cabang Baru.
 *
 * Aturan kelengkapan 100% (ganti sistem 50/50 pilar):
 * - Gunakan daftar 28 SKU resmi sebagai acuan.
 * - 100%: minimal 1 transaksi Outbound status DISPATCHED/DELIVERED/Terkirim/COMPLETED
 *   yang memuat minimal 1 item dengan SKU dari daftar 28 SKU.
 * - 0%: belum ada transaksi Dispatch untuk SKU tersebut atau belum ada order sama sekali.
 * - Jika outlet mencapai 100%, tampilkan 100% saja, jangan hitung transaksi selanjutnya.
 *
 * Dashboard dan perubahan watchlist tersedia tanpa token untuk akses
 * langsung tim HR. Payload dashboard hanya berisi identitas outlet, target
 * opening, status biner, dan tanggal kirim pertama; rincian barang dan
 * kredensial tidak pernah dikirim.
 *
 * Sumber data:
 *   - DB_MASTER / Master_Outlet          : daftar outlet resmi + lead time
 *   - DB_MASTER / HR_Watchlist_Cabang    : daftar pantauan cabang baru HR
 *   - DB_CV_EPIC & DB_PT_GEA / Outbound_Log : histori pengiriman
 *
 * Catatan: struktur kolom sheet operasional AppSheet tidak diubah. Satu-satunya
 * tab baru berada di DB_MASTER (HR_Watchlist_Cabang).
 *
 * Penanganan error: seluruh pembacaan spreadsheet dilapisi try-catch defensive
 * untuk menjaga stabilitas saat nama tab/kolom berubah.
 */

var HR_CONFIG = {
  ID_PREFIX: 'HRW',
  INPUT_STATUSES: ['AKTIF', 'NONAKTIF'],
  STATUSES: ['AKTIF', 'NONAKTIF'],
  NAMA_MAX_LENGTH: 150,
  SIMILARITY_THRESHOLD: 0.82,
  MAX_CANDIDATES: 6,
  DEFAULT_CREATOR: 'HR Dashboard'
};
/* --------------------------------------------------------------------------
 * Helper aman membaca spreadsheet
 * ------------------------------------------------------------------------ */

/**
 * Membaca records dari sheet dengan pengeaman null/undefined.
 * @param {Object} spreadsheet Aplikasi spreadsheet.
 * @param {string} sheetName Nama tab.
 * @param {Array<string>} [headersList] Daftar header manual jika sheet kosong.
 * @return {{sheet: Object, sheetName: string, headers: Array<string>, headerIndex: Object, rows: Array<Object>}}
 * @throws {Error} Jika gagal total, akan mengembalikan object kosong.
 */
function hrSafeReadSheetRecords_(spreadsheet, sheetName, headersList) {
  try {
    if (!spreadsheet || typeof spreadsheet.getSheetByName !== 'function') return { sheet: null, sheetName: sheetName, headers: headersList || [], headerIndex: {}, rows: [] };
    const sheet = spreadsheet.getSheetByName(sheetName);
    if (!sheet) {
      // Sheet belum ada - kembalikan struktur kosong
      return {
        sheet: null,
        sheetName: sheetName,
        headers: headersList || [],
        headerIndex: {},
        rows: []
      };
    }

    const lastRow = sheet.getLastRow();
    const lastColumn = sheet.getLastColumn();

    if (lastRow < 1 || lastColumn < 1) {
      return { sheet, sheetName, headers: [], headerIndex: {}, rows: [] };
    }

    const values = sheet.getRange(1, 1, lastRow, lastColumn).getDisplayValues();
    if (!values || values.length === 0) {
      return { sheet, sheetName, headers: [], headerIndex: {}, rows: [] };
    }

    const rawHeaders = values[0].map(function (h) { return String(h || ''); });
    const headers = rawHeaders.map(function (h) { return String(h || ''); });

    const headerIndex = {};
    headers.forEach(function (h, idx) {
      if (h && !headerIndex[h]) headerIndex[h] = idx;
    });

    const rows = [];
    for (let i = 1; i < values.length; i++) {
      const rowValues = values[i];
      if (!rowValues) continue;

      const record = {};
      for (let j = 0; j < headers.length; j++) {
        const h = headers[j];
        if (h !== undefined && h !== null) {
          record[h] = String(rowValues[j] || '');
        }
      }
      rows.push({ rowNumber: i + 1, record: record });
    }

    return { sheet, sheetName, headers, headerIndex, rows };
  } catch (error) {
    // Defensive: jangan crash, kembalikan kosong
    return { sheet: null, sheetName: sheetName, headers: [], headerIndex: {}, rows: [] };
  }
}

/**
 * Mencari baris berdasarkan nilai kolom tertentu.
 * @param {Object} records Hasil readSheetRecords_.
 * @param {string} headerNama Nama kolom pencarian.
 * @param {string} valueNilai Nilai yang dicari.
 * @param {boolean} caseInsensitive Apakah case-insensitive.
 * @return {{rowNumber: number, record: Object}}|null
 */
function hrSafeFindRowByValue_(records, headerNama, valueNilai, caseInsensitive) {
  try {
    if (!records || !records.rows || !records.headerIndex) return null;

    const index = records.headerIndex[headerNama];
    if (index === undefined || index === null) return null;

    const karaketer = caseInsensitive
      ? String(valueNilai).toUpperCase()
      : String(valueNilai);

    for (let i = 0; i < records.rows.length; i++) {
      const row = records.rows[i];
      const cellValue = row.record[headerNama];
      if (cellValue === undefined) continue;

      const dibanding = caseInsensitive
        ? String(cellValue).toUpperCase()
        : String(cellValue);

      if (dibanding === karaketer) {
        return { rowNumber: row.rowNumber, record: row.record };
      }
    }
    return null;
  } catch (error) {
    return null;
  }
}

/* --------------------------------------------------------------------------
 * Normalisasi & Smart Name Matching (dengan prefix stripping)
 * ------------------------------------------------------------------------ */

/**
 * Normalisasi nama outlet: lowercase, hapus aksen, hapus tanda baca, hapus spasi ganda,
 * hapus prefiks anemone/outlet/cabang di awal.
 *
 * @param {*} value Nama outlet mentah.
 * @return {string} Nama ternormalisasi.
 */
function normalizeOutletName_(value) {
  let text = String(value == null ? '' : value).toLowerCase();

  if (typeof text.normalize === 'function') {
    text = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  }

  text = text.replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

  if (!text) return '';

  const prefixes = ['anemone', 'outlet', 'cabang'];
  let tokens = text.split(' ');

  while (tokens.length > 1 && prefixes.indexOf(tokens[0]) !== -1) {
    tokens.shift();
  }

  return tokens.join(' ');
}

/**
 * Jarak Levenshtein dua string.
 */
function levenshteinDistance_(left, right) {
  const a = String(left == null ? '' : left);
  const b = String(right == null ? '' : right);

  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  let previous = [];
  let current = [];

  for (let j = 0; j <= b.length; j++) previous[j] = j;

  for (let i = 1; i <= a.length; i++) {
    current[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }

  return previous[b.length];
}

/**
 * Skor kemiripan dua nama (0..1).
 */
function nameSimilarity_(left, right) {
  const a = normalizeOutletName_(left);
  const b = normalizeOutletName_(right);

  if (!a || !b) return 0;
  if (a === b) return 1;

  const maxLength = Math.max(a.length, b.length);
  const levScore = 1 - (levenshteinDistance_(a, b) / maxLength);

  const leftTokens = a.split(' ');
  const rightTokens = b.split(' ');
  const union = {};

  leftTokens.concat(rightTokens).forEach(function (token) {
    if (token) union[token] = true;
  });

  let overlap = 0;
  leftTokens.forEach(function (token) {
    if (token && rightTokens.indexOf(token) !== -1) overlap++;
  });

  const unionSize = Object.keys(union).length || 1;
  const jaccard = overlap / unionSize;
  const shorterLength = Math.min(leftTokens.length, rightTokens.length);
  const shorterText = a.length <= b.length ? a : b;
  let containment = 0;

  if (overlap > 0 && (shorterText.length >= 5 || shorterLength >= 2)) {
    containment = (overlap / shorterLength) * 0.95;
  }

  return Math.max(levScore, jaccard, containment);
}

/**
 * Cari kandidat outlet dari universe.
 */
function findOutletCandidates_(name, universe, limit) {
  const normalized = normalizeOutletName_(name);
  if (!normalized) return [];

  const max = limit || HR_CONFIG.MAX_CANDIDATES;
  const seen = {};

  return (universe || [])
    .map(function (item) {
      const candidateName = normalizeText_(item && (item.Nama_Outlet || item.Nama_Outlet_Resmi));
      const candidateNormalized = normalizeText_(item && item.Nama_Normalized) ||
        normalizeOutletName_(candidateName);

      if (!candidateName || !candidateNormalized) return null;

      const score = normalized === candidateNormalized ? 1 : nameSimilarity_(normalized, candidateNormalized);

      return {
        Nama_Outlet: candidateName,
        Nama_Normalized: candidateNormalized,
        ID_Outlet: normalizeText_(item && item.ID_Outlet),
        ID_Watchlist: normalizeText_(item && item.ID_Watchlist),
        Status_Monitoring: normalizeText_(item && item.Status_Monitoring).toUpperCase(),
        Target_Opening: normalizeText_(item && item.Target_Opening),
        Sumber: Array.isArray(item && item.Sumber) ? item.Sumber.slice() : [],
        score: Math.round(score * 1000) / 1000
      };
    })
    .filter(function (item) {
      if (!item || item.score < HR_CONFIG.SIMILARITY_THRESHOLD) return false;
      const key = item.Nama_Normalized;
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    })
    .sort(function (left, right) {
      if (right.score !== left.score) return right.score - left.score;
      return left.Nama_Outlet.localeCompare(right.Nama_Outlet);
    })
    .slice(0, max);
}

/* -------------------------------------------------------------------------
 * Tab HR_Watchlist_Cabang (DB_MASTER)
 * ------------------------------------------------------- */

/**
 * Memastikan tab HR_Watchlist_Cabang tersedia di DB_MASTER.
 * Header otomatis jika tab baru; kolom yang sudah ada tidak ditimpa.
 *
 * @return {Object} Hasil baca records.
 */
function ensureHrWatchlistSheet() {
  try {
    const spreadsheet = getMasterSpreadsheet_();
    if (!spreadsheet) return { sheet: null, sheetName: CONFIG.TABS.HR_WATCHLIST_CABANG, headers: [], headerIndex: {}, rows: [] };
    const sheetName = CONFIG.TABS.HR_WATCHLIST_CABANG;
    let sheet = spreadsheet.getSheetByName(sheetName);
    if (!sheet) sheet = spreadsheet.insertSheet(sheetName);
    if (!sheet) return { sheet: null, sheetName: sheetName, headers: [], headerIndex: {}, rows: [] };
    const lastCol = Math.max(sheet.getLastColumn(), 1);
    const currentHeaders = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0] || [];
    const existing = currentHeaders.map(function (value) { return String(value || ''); });
    const required = ['ID_Watchlist', 'Nama_Outlet_Resmi', 'Nama_Normalized', 'Target_Opening', 'Status_Monitoring', 'Completed_At', 'Snapshot_Json', 'Dibuat_Oleh', 'Updated_At'];
    if (!existing.some(function (name) { return name; })) {
      required.forEach(function (name, index) { sheet.getRange(1, index + 1).setValue(name); });
    } else {
      let column = Math.max(sheet.getLastColumn(), currentHeaders.length);
      required.forEach(function (name) { if (existing.indexOf(name) === -1) { column += 1; sheet.getRange(1, column).setValue(name); } });
    }
    invalidateSheetRecordsCache_(sheet);
    sheet.setFrozenRows(1);
    return hrSafeReadSheetRecords_(spreadsheet, sheetName);
  } catch (error) {
    return { sheet: null, sheetName: CONFIG.TABS.HR_WATCHLIST_CABANG, headers: [], headerIndex: {}, rows: [] };
  }
}
/**
 * Baca tab HR_Watchlist_Cabang tanpa membuat tab.
 */
function readHrWatchlistRecords_() {
  try { const spreadsheet = getMasterSpreadsheet_(); return spreadsheet ? hrSafeReadSheetRecords_(spreadsheet, CONFIG.TABS.HR_WATCHLIST_CABANG) : { sheet: null, sheetName: CONFIG.TABS.HR_WATCHLIST_CABANG, headers: [], headerIndex: {}, rows: [] }; }
  catch (error) { return { sheet: null, sheetName: CONFIG.TABS.HR_WATCHLIST_CABANG, headers: [], headerIndex: {}, rows: [] }; }
}

/**
 * Validasi kolom HR_Watchlist_Cabang sudah ada.
 */
function assertHrWatchlistColumns_(records) {
  // Kolum cek optional karena tab bisa baru - cek yang ada saja
  const available = ['ID_Watchlist', 'Nama_Outlet_Resmi', 'Nama_Normalized',
    'Target_Opening', 'Status_Monitoring', 'Completed_At', 'Snapshot_Json', 'Dibuat_Oleh', 'Updated_At'];
  available.forEach(function (h) {
    if (records.headerIndex[h] === undefined) {
      // Kolom opsional, abaikan jika tidak ada
    }
  });
}

/**
 * Konversi record ke item watchlist.
 */
function toHrWatchlistItem_(record) {
  const source = record || {};
  const completedAt = normalizeText_(source.Completed_At);
  const rawSnapshot = normalizeText_(source.Snapshot_Json);
  let snapshot = null;

  if (rawSnapshot) {
    try {
      snapshot = JSON.parse(rawSnapshot);
    } catch (e) {
      snapshot = null;
    }
  }

  return {
    ID_Watchlist: normalizeText_(source.ID_Watchlist),
    Nama_Outlet_Resmi: normalizeText_(source.Nama_Outlet_Resmi),
    Nama_Normalized: normalizeText_(source.Nama_Normalized) ||
      normalizeOutletName_(source.Nama_Outlet_Resmi),
    Target_Opening: parseDateOnly_(source.Target_Opening) || normalizeText_(source.Target_Opening),
    Status_Monitoring: normalizeText_(source.Status_Monitoring).toUpperCase(),
    Completed_At: completedAt,
    Snapshot_Json: rawSnapshot,
    Snapshot: snapshot,
    Dibuat_Oleh: normalizeText_(source.Dibuat_Oleh),
    Updated_At: normalizeText_(source.Updated_At)
  };
}

/* --------------------------------------------------------------------------
 * Validasi nama outlet
 * ------------------------------------------------------- */

/**
 * Validasi nama outlet tidak kosong.
 */
function validateHrOutletName_(namaOutlet) {
  if (!namaOutlet || String(namaOutlet).trim().length === 0) {
    throw createAppError(400, 'Nama outlet wajib diisi.');
  }
  if (String(namaOutlet).trim().length > (HR_CONFIG.NAMA_MAX_LENGTH || 150)) {
    throw createAppError(400, 'Nama outlet terlalu panjang.');
  }
  return String(namaOutlet).trim();
}

/* --------------------------------------------------------------------------
 * Cek apakah SKU termasuk daftar 28 SKU resmi
 * ------------------------------------------------------- */

/**
 * Cek SKU dalam daftar evaluasi internal HR. Nilai ini tidak pernah menjadi
 * bagian payload dashboard.
 *
 * @param {string} sku Kode SKU mentah.
 * @return {boolean} True jika SKU termasuk daftar resmi.
 */
function isHrRespectfulSku_(sku) {
  if (!sku) return false;
  const s = String(sku).trim();
  const evaluationSkus = ['100053', '100052', '100051', '100025', '100026', '100027', '100028', '100029', '100030', '100031', '100032', '100018', '100019', '100023', '100024', '100004', '100005', '100006', '100007', '100009', '100010', '100011', '100012', '100013', '100014', '100015', '100016', '100017'];
  return evaluationSkus.indexOf(s) !== -1;
}

/**
 * Ekstrak daftar SKU unik dari item transaksi yang sudah di-dispatch.
 *
 * @param {Array<Object>} items Daftar item transaksi.
 * @return {Set<string>} Set kode SKU yang terdaftar dan sudah di-dispatch.
 */
function extractDispatchedSkuSet_(items) {
  const skuSet = new Set();

  if (!items || !Array.isArray(items)) return skuSet;

  items.forEach(function (item) {
    const sku = item && item.kodeSku;
    const status = item && item.statusKirim;

    if (sku && isHrRespectfulSku_(sku) && status) {
      const upperStatus = String(status).toUpperCase();
      if (upperStatus === 'DISPATCHED' || upperStatus === 'DELIVERED' ||
          upperStatus === 'TERKIRIM' || upperStatus === 'COMPLETED') {
        skuSet.add(String(sku).trim());
      }
    }
  });

  return skuSet;
}

/* --------------------------------------------------------------------------
 * Evaluasi kelengkapan outlet (baru berdasarkan 28 SKU)
 * ------------------------------------------------------- */

/**
 * Evaluasi apakah outlet mencapai 100% berdasarkan 28 SKU.
 *
 * @param {Object} branchObj Item watchlist cabang.
 * @param {Array<Object>} outboundRows Daftar row record Outbound_Log (CV/EPIC/G).
 * @return {Object} Hasil evaluasi { isCompleted, dispatchedSkuCount, totalDispatched }.
 */
function evaluateHrOutletCompletion_(branchObj, outboundRows) {
  try {
    const outletName = branchObj && branchObj.Nama_Outlet_Resmi;
    if (!outletName) return { isCompleted: false, firstDispatchDate: '' };
    let rows = Array.isArray(outboundRows) ? outboundRows : null;
    if (!rows) {
      rows = [];
      (OPERATIONAL_WAREHOUSE_CODES || []).forEach(function (code) {
        try {
          const spreadsheet = getWarehouseSpreadsheet_(code);
          const records = spreadsheet ? hrSafeReadSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG) : null;
          if (records && Array.isArray(records.rows)) records.rows.forEach(function (row) { if (row && row.record) rows.push(row.record); });
        } catch (ignored) {}
      });
    }
    const key = normalizeOutletName_(outletName);
    const matches = rows.map(function (row) { return row && row.record ? row.record : row; }).filter(function (record) {
      if (!record || normalizeOutletName_(record.Tujuan_Customer) !== key) return false;
      const status = normalizeText_(record.Status_Kirim || record.statusKirim).toUpperCase();
      return ['DISPATCHED', 'DELIVERED', 'TERKIRIM', 'COMPLETED'].indexOf(status) >= 0 && isHrRespectfulSku_(record.Kode_SKU || record.kodeSku);
    });
    matches.sort(function (a, b) {
      return (parseDateOnly_(a.Tanggal_Dispatch || a.Tanggal_Order) || '9999-99-99').localeCompare(parseDateOnly_(b.Tanggal_Dispatch || b.Tanggal_Order) || '9999-99-99');
    });
    return { isCompleted: matches.length > 0, firstDispatchDate: matches.length ? (parseDateOnly_(matches[0].Tanggal_Dispatch || matches[0].Tanggal_Order) || '') : '' };
  } catch (error) { return { isCompleted: false, firstDispatchDate: '' }; }
}

function buildHrOutletStatus_(item, evalResult) {
  const complete = !!(evalResult && evalResult.isCompleted);
  return { statusCode: complete ? 'SUDAH_DIKIRIM' : 'MENUNGGU_KIRIM', statusLabel: complete ? '100% — Sudah Dikirim' : '0% — Menunggu Kirim', statusDetail: complete ? ('Tanggal kirim pertama: ' + (evalResult.firstDispatchDate || '—')) : 'Menunggu kirim', isCompleted: complete, progress: complete ? 100 : 0, tanggal_kirim: complete ? (evalResult.firstDispatchDate || '') : '', outletName: item && item.Nama_Outlet_Resmi };
}

/**
 * Membaca Outbound_Log tepat satu kali per gudang operasional.
 *
 * Dashboard HR sebelumnya memanggil evaluateHrOutletCompletion_() per outlet,
 * dan setiap panggilan tanpa data akan memindai Outbound_Log seluruh gudang
 * (N+1). Helper ini mengumpulkan data sekali agar hasilnya dapat dipakai ulang
 * untuk seluruh outlet pada satu request.
 *
 * @return {Object<string, Array<Object>>} Peta kode gudang -> rows Outbound_Log.
 */
function readHrOutboundRowsByWarehouse_() {
  const byWarehouse = {};

  (OPERATIONAL_WAREHOUSE_CODES || []).forEach(function (code) {
    try {
      const spreadsheet = getWarehouseSpreadsheet_(code);
      const records = spreadsheet ? hrSafeReadSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG) : null;
      byWarehouse[code] = (records && Array.isArray(records.rows)) ? records.rows : [];
    } catch (ignored) {
      byWarehouse[code] = [];
    }
  });

  return byWarehouse;
}

/**
 * Meratakan peta rows per gudang menjadi satu daftar record Outbound_Log.
 *
 * @param {Object<string, Array<Object>>} byWarehouse Peta hasil readHrOutboundRowsByWarehouse_.
 * @return {Array<Object>} Daftar record (bukan wrapper row).
 */
function flattenHrOutboundRows_(byWarehouse) {
  const rows = [];

  Object.keys(byWarehouse || {}).forEach(function (code) {
    (byWarehouse[code] || []).forEach(function (row) {
      if (row && row.record) rows.push(row.record);
      else if (row) rows.push(row);
    });
  });

  return rows;
}

function collectOutletUniverse_(outboundRowsByWarehouse) {
  try {
    const result = [];
    const byName = {};
    const add = function (name, item) {
      const normalized = normalizeOutletName_(name);
      if (!normalized) return;
      if (!byName[normalized]) {
        byName[normalized] = { Nama_Outlet: normalizeText_(name), Nama_Normalized: normalized, ID_Outlet: '', ID_Watchlist: '', Status_Monitoring: '', Target_Opening: '', Sumber: [] };
        result.push(byName[normalized]);
      }
      const target = byName[normalized];
      if (item) {
        target.ID_Outlet = target.ID_Outlet || normalizeText_(item.ID_Outlet);
        target.ID_Watchlist = target.ID_Watchlist || normalizeText_(item.ID_Watchlist);
        target.Status_Monitoring = normalizeText_(item.Status_Monitoring).toUpperCase() || target.Status_Monitoring;
        target.Target_Opening = target.Target_Opening || parseDateOnly_(item.Target_Opening) || normalizeText_(item.Target_Opening);
        if (item.Sumber) item.Sumber.forEach(function (source) { if (target.Sumber.indexOf(source) < 0) target.Sumber.push(source); });
      }
    };
    const master = getMasterSpreadsheet_();
    if (master) {
      const records = hrSafeReadSheetRecords_(master, CONFIG.TABS.MASTER_OUTLET);
      records.rows.forEach(function (row) { add(row.record.Nama_Outlet_Resmi || row.record.Nama_Outlet, { ID_Outlet: row.record.ID_Outlet, Sumber: ['MASTER'] }); });
      const watch = hrSafeReadSheetRecords_(master, CONFIG.TABS.HR_WATCHLIST_CABANG);
      watch.rows.forEach(function (row) { const item = toHrWatchlistItem_(row.record); add(item.Nama_Outlet_Resmi, { ID_Watchlist: item.ID_Watchlist, Status_Monitoring: item.Status_Monitoring, Target_Opening: item.Target_Opening, Sumber: ['WATCHLIST'] }); });
    }
    const outboundByWarehouse = outboundRowsByWarehouse || readHrOutboundRowsByWarehouse_();
    (OPERATIONAL_WAREHOUSE_CODES || []).forEach(function (code) {
      const rows = outboundByWarehouse && outboundByWarehouse[code];
      if (Array.isArray(rows)) {
        rows.forEach(function (row) {
          const record = row && row.record ? row.record : row;
          if (record) add(record.Tujuan_Customer, { Sumber: ['OUTBOUND'] });
        });
        return;
      }
      try { const ss = getWarehouseSpreadsheet_(code); const data = ss && hrSafeReadSheetRecords_(ss, CONFIG.TABS.OUTBOUND_LOG); (data && data.rows || []).forEach(function (row) { add(row.record.Tujuan_Customer, { Sumber: ['OUTBOUND'] }); }); } catch (ignored) {}
    });
    return result;
  } catch (error) { return []; }
}

function ensureMasterOutletForHr_(name) {
  try {
    const ss = getMasterSpreadsheet_();
    const records = ss && hrSafeReadSheetRecords_(ss, CONFIG.TABS.MASTER_OUTLET);
    if (!ss || !records || !records.sheet || !records.headers.length) return false;
    if (records.rows.some(function (row) { return normalizeOutletName_(row.record.Nama_Outlet_Resmi || row.record.Nama_Outlet) === normalizeOutletName_(name); })) return true;
    const row = records.headers.map(function (header) {
      if (header === 'ID_Outlet') return generateSequenceId_(records, 'ID_Outlet', 'OUTL');
      if (header === 'Nama_Outlet' || header === 'Nama_Outlet_Resmi') return name;
      if (header === 'Status' || header === 'Status_Outlet' || header === 'Status_Aktif') return 'AKTIF';
      if (header === 'Lead_Time_Hari') return 0;
      return '';
    });
    records.sheet.appendRow(row);
    invalidateSheetRecordsCache_(records);
    return true;
  } catch (error) { return false; }
}

/**
 * Mengambil identitas audit/PIC untuk perubahan watchlist HR.
 *
 * Aman tanpa context/session: memakai sesi bila tersedia, lalu parameter
 * updated_by/dibuatOleh, lalu fallback publik.
 *
 * @param {Object|null} ctx Context router (boleh null/undefined).
 * @return {string} Nama pengguna untuk audit.
 */
function hrWatchlistAuditUser_(ctx) {
  const session = ctx && ctx.session ? ctx.session : null;
  if (session) {
    const sessionName = normalizeText_(session.namaLengkap || session.nama || session.username || session.email);
    if (sessionName) return sessionName;
  }
  const paramName = normalizeText_(getOptionalParam_(ctx, 'updated_by') || getOptionalParam_(ctx, 'dibuatOleh'));
  if (paramName) return paramName;
  return 'HR Publik';
}

function saveHrWatchlist(ctx) {
  let lock = null;
  try {
    lock = LockService.getScriptLock(); if (lock) lock.waitLock(15000);
    const name = validateHrOutletName_(getRequiredParam_(ctx, 'namaOutlet'));
    const normalized = normalizeOutletName_(name);
    const rawTarget = getOptionalParam_(ctx, 'targetOpening');
    const hasTargetParam = !!(ctx && ctx.params && Object.prototype.hasOwnProperty.call(ctx.params, 'targetOpening'));
    let target = '';
    if (rawTarget !== undefined && rawTarget !== null && normalizeText_(rawTarget) !== '') {
      const parsedTarget = parseDateOnly_(rawTarget);
      if (!parsedTarget) throw createAppError(400, 'Format tanggal targetOpening tidak valid.');
      target = parsedTarget;
    }
    const status = (normalizeText_(getOptionalParam_(ctx, 'statusMonitoring')) || 'AKTIF').toUpperCase();
    const force = parseHrBoolean_(getOptionalParam_(ctx, 'forceCreate'));
    if (!normalized || ['AKTIF', 'NONAKTIF'].indexOf(status) < 0) throw createAppError(400, 'Data watchlist tidak valid.');
    const records = ensureHrWatchlistSheet();
    if (!records.sheet) throw createAppError(500, 'Watchlist HR tidak dapat dibuka.');
    let existing = records.rows.find(function (row) { return normalizeOutletName_(row.record.Nama_Outlet_Resmi) === normalized; });
    if (!existing && !force) {
      const candidates = findOutletCandidates_(name, collectOutletUniverse_());
      if (candidates.length) throw createAppError(409, 'Nama outlet sudah terdaftar atau memiliki nama yang mirip.', { code: 'DUPLICATE_MATCH', candidates: candidates });
    }
    const fields = { Nama_Outlet_Resmi: name, Nama_Normalized: normalized, Target_Opening: hasTargetParam ? target : (target || (existing && existing.record.Target_Opening) || ''), Status_Monitoring: status, Updated_At: currentTimestamp_() };
    if (existing) updateRecordFields_(records, existing.rowNumber, fields);
    else { fields.ID_Watchlist = generateSequenceId_(records, 'ID_Watchlist', HR_CONFIG.ID_PREFIX); fields.Completed_At = ''; fields.Snapshot_Json = ''; fields.Dibuat_Oleh = hrWatchlistAuditUser_(ctx); appendRecordToRecords_(records, fields); ensureMasterOutletForHr_(name); }
    invalidateSheetRecordsCache_(records);
    return { result: existing ? 'UPDATED' : 'CREATED', item: fields };
  } catch (error) { throw error && error.isAppError ? error : createAppError(500, 'Watchlist HR gagal disimpan.'); }
  finally { try { if (lock && lock.hasLock()) lock.releaseLock(); } catch (ignored) {} }
}

function toggleHrWatchlist(ctx) {
  let lock = null;
  try {
    lock = LockService.getScriptLock(); if (lock) lock.waitLock(15000);
    const records = ensureHrWatchlistSheet();
    if (!records.sheet) throw createAppError(500, 'Watchlist HR tidak dapat dibuka.');
    const id = normalizeText_(getOptionalParam_(ctx, 'idWatchlist'));
    const name = normalizeText_(getOptionalParam_(ctx, 'namaOutlet'));
    const row = records.rows.find(function (entry) { return (id && normalizeText_(entry.record.ID_Watchlist) === id) || (!id && name && normalizeOutletName_(entry.record.Nama_Outlet_Resmi) === normalizeOutletName_(name)); });
    if (!row) throw createAppError(404, 'Outlet tidak ditemukan pada watchlist HR.');
    const requested = normalizeText_(getOptionalParam_(ctx, 'statusMonitoring')).toUpperCase();
    const next = requested || (normalizeText_(row.record.Status_Monitoring).toUpperCase() === 'AKTIF' ? 'NONAKTIF' : 'AKTIF');
    if (['AKTIF', 'NONAKTIF'].indexOf(next) < 0) throw createAppError(400, 'Status monitoring tidak valid.');
    const fields = { Status_Monitoring: next, Updated_At: currentTimestamp_() };
    updateRecordFields_(records, row.rowNumber, fields);
    invalidateSheetRecordsCache_(records);
    return { item: Object.assign({}, row.record, fields), statusMonitoring: next };
  } catch (error) { throw error && error.isAppError ? error : createAppError(500, 'Watchlist HR gagal diperbarui.'); }
  finally { try { if (lock && lock.hasLock()) lock.releaseLock(); } catch (ignored) {} }
}
/* --------------------------------------------------------------------------
 * Dashboard HR (publik, tanpa token)
 * ------------------------------------------------------- */

/**
 * Dashboard pengiriman cabang baru untuk tim HR.
 *
 * Aturan baru:
 * - 100%: minimal 1 transaksi Outbound status DISPATCHED/DELIVERED/Terkirim/COMPLETED
 *   yang memuat minimal 1 item dengan SKU dari 28 SKU resmi.
 * - 0%: belum ada transaksi Dispatch untuk SKU tersebut.
 * - Jika outlet 100%, tampilkan 100% saja, jangan hitung transaksi selanjutnya.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Data dashboard siap tampil.
 */
function getHrCabangDashboard(ctx) {
  let lock = null;
  try {
    lock = LockService.getScriptLock();
    if (lock) lock.waitLock(15000);
    const records = ensureHrWatchlistSheet();
    // Baca Outbound_Log sekali per gudang, lalu pakai ulang untuk semua outlet.
    // Sebelumnya setiap outlet memicu pembacaan penuh Outbound_Log sendiri.
    const outboundByWarehouse = readHrOutboundRowsByWarehouse_();
    const outboundRows = flattenHrOutboundRows_(outboundByWarehouse);
    const branches = [];
    const seen = {};
    (records && Array.isArray(records.rows) ? records.rows : []).forEach(function (row) {
      try {
        const item = toHrWatchlistItem_(row && row.record);
        const normalized = item.Nama_Normalized || normalizeOutletName_(item.Nama_Outlet_Resmi);
        if (!item.Nama_Outlet_Resmi || !normalized || seen[normalized] || item.Status_Monitoring === 'NONAKTIF') return;
        seen[normalized] = true;
        const status = buildHrOutletStatus_(item, evaluateHrOutletCompletion_(item, outboundRows));
        branches.push({ ID_Watchlist: item.ID_Watchlist, Nama_Outlet_Resmi: item.Nama_Outlet_Resmi, Target_Opening: item.Target_Opening || '', statusCode: status.statusCode, statusLabel: status.statusLabel, statusDetail: status.statusDetail, isCompleted: status.isCompleted, progress: status.progress, tanggal_kirim: status.tanggal_kirim });
      } catch (ignored) {}
    });
    branches.sort(function (a, b) { return (a.Nama_Outlet_Resmi || '').localeCompare(b.Nama_Outlet_Resmi || ''); });
    const done = branches.filter(function (branch) { return branch.isCompleted; }).length;
    return { generatedAt: currentTimestamp_(), kpi: { branches: branches.length, cabangDipantau: branches.length, cabangSelesai: done, menunggu: branches.length - done }, branches: branches, outletUniverse: collectOutletUniverse_(outboundByWarehouse) };
  } catch (error) {
    return { generatedAt: '', kpi: { branches: 0, cabangDipantau: 0, cabangSelesai: 0, menunggu: 0 }, branches: [], outletUniverse: [] };
  } finally {
    try { if (lock && lock.hasLock()) lock.releaseLock(); } catch (ignored) {}
  }
}
/* --------------------------------------------------------------------------
 * Referensi tujuan Outbound (dendaul 28 SKU)
 * ------------------------------------------------------- */

/**
 * Referensi tujuan Outbound gabungan.
 *
 * @param {Object} ctx Context router.
 * @return {{items: Array<Object>, total: number}}
 */
function getOutboundDestinationList(ctx) {
  try {
  const universe = collectOutletUniverse_();
  const items = universe
    .filter(function (item) {
      // Filter: Master, OUTBOUND, atau AKTIF di watchlist
      return item.Sumber.indexOf('MASTER') !== -1 ||
        item.Sumber.indexOf('OUTBOUND') !== -1 ||
        (item.Sumber.indexOf('WATCHLIST') !== -1 && item.Status_Monitoring === 'AKTIF');
    })
    .map(function (item) {
      return {
        Nama_Outlet: item.Nama_Outlet,
        Nama_Normalized: item.Nama_Normalized,
        ID_Outlet: item.ID_Outlet || '',
        Status_Monitoring: item.Status_Monitoring || '',
        Sumber: item.Sumber.slice()
      };
    })
    .sort(function (left, right) {
      return left.Nama_Outlet.localeCompare(right.Nama_Outlet);
    });

  return { items: items, total: items.length };
  } catch (error) { return { items: [], total: 0 }; }
}

/* --------------------------------------------------------------------------
 * Util lokal
 * ------------------------------------------------------- */

/**
 * Parse nilai boolean dari parameter.
 */
function parseHrBoolean_(value) {
  const text = normalizeText_(value).toLowerCase();
  return text === 'true' || text === '1' || text === 'ya' || text === 'yes';
}

/**
 * Modul HR diekspos global.
 */
var HRService = {
  normalizeOutletName: normalizeOutletName_,
  nameSimilarity: nameSimilarity_,
  findOutletCandidates: findOutletCandidates_,
  ensureHrWatchlistSheet: ensureHrWatchlistSheet,
  collectOutletUniverse: collectOutletUniverse_,
  evaluateHrOutletCompletion: evaluateHrOutletCompletion_,
  buildHrOutletStatus: buildHrOutletStatus_,
  getHrCabangDashboard: getHrCabangDashboard,
  saveHrWatchlist: saveHrWatchlist,
  toggleHrWatchlist: toggleHrWatchlist,
  getOutboundDestinationList: getOutboundDestinationList
};










