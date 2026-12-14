/**
 * OpnameService.gs
 * ---------------------------------------------------------------------------
 * Modul 4 — Stock Opname.
 *
 * AppSheet membuat sesi dan menghitung fisik. WebApp hanya menangani approval
 * Supervisor serta automatic stock adjustment.
 */

/**
 * Status yang masih dianggap aktif untuk SO operasional berjalan. Status final
 * (APPROVED/REJECTED) tidak lagi terkena potongan pasca-hitung.
 */
const RUNNING_OPNAME_STATUSES_ = [
  'DRAFT', 'SUBMITTED', 'OPEN', 'PENDING', 'PENDING_APPROVAL'
];

/** @param {*} value Status SO. @return {boolean} True bila SO masih aktif. */
function isRunningOpnameStatus_(value) {
  return RUNNING_OPNAME_STATUSES_.indexOf(normalizeText_(value).toUpperCase()) >= 0;
}

/**
 * Nilai Nama_Barang yang dianggap belum terisi. AppSheet kadang menulis tanda
 * hubung atau em dash ketika nama produk tidak berhasil di-resolve.
 */
const OPNAME_ITEM_NAME_PLACEHOLDERS_ = [
  '', '-', '—', '–', 'N/A', 'NA', 'NULL', 'UNDEFINED'
];

/**
 * @param {*} value Nilai Nama_Barang.
 * @return {boolean} True bila nama masih kosong/placeholder.
 */
function isOpnameItemNameMissing_(value) {
  const normalized = normalizeText_(value);
  if (!normalized) return true;
  return OPNAME_ITEM_NAME_PLACEHOLDERS_.indexOf(normalized.toUpperCase()) >= 0;
}

/**
 * Cache peta nama per spreadsheet. WeakMap dipakai agar pergantian objek
 * spreadsheet (misalnya pada unit test) otomatis membuang cache lama.
 */
const OPNAME_ITEM_NAME_CACHE_ = typeof WeakMap === 'function' ? new WeakMap() : null;

/**
 * Bangun peta Kode_SKU -> Nama_Barang untuk Stock Opname.
 *
 * Prioritas sumber: Master_Barang, lalu tab opsional Master_SKU pada DB_MASTER,
 * lalu Stok_Gudang gudang aktif sebagai fallback. Normalisasi Kode_SKU memakai
 * trim + uppercase sehingga pencarian tidak sensitif huruf besar/kecil.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang aktif.
 * @return {Map<string, string>} Peta kode SKU ternormalisasi ke nama barang.
 */
function buildOpnameItemNameMap_(spreadsheet) {
  if (OPNAME_ITEM_NAME_CACHE_ && spreadsheet && OPNAME_ITEM_NAME_CACHE_.has(spreadsheet)) {
    return OPNAME_ITEM_NAME_CACHE_.get(spreadsheet);
  }

  const map = new Map();

  function addRecord(record) {
    if (!record) return;
    const key = normalizeText_(record.Kode_SKU).toUpperCase();
    let name = normalizeText_(record.Nama_Barang);
    if (isOpnameItemNameMissing_(name)) name = normalizeText_(record.Nama_SKU);
    if (!key || isOpnameItemNameMissing_(name) || map.has(key)) return;
    map.set(key, name);
  }

  function addSheet(source, sheetName) {
    if (!source || !sheetName) return;
    try {
      const records = readSheetRecords_(source, sheetName);
      records.rows.forEach(function (row) { addRecord(row.record); });
    } catch (error) {
      console.warn('Gagal membaca ' + sheetName + ' untuk nama Stock Opname: ' + error.message);
    }
  }

  try {
    const masterSpreadsheet = getMasterSpreadsheet_();
    addSheet(masterSpreadsheet, CONFIG.TABS.MASTER_BARANG);
    addSheet(masterSpreadsheet, 'Master_SKU');
  } catch (error) {
    console.warn('Gagal membuka DB_MASTER untuk nama Stock Opname: ' + error.message);
  }

  addSheet(spreadsheet, CONFIG.TABS.STOK_GUDANG);

  if (OPNAME_ITEM_NAME_CACHE_ && spreadsheet) {
    OPNAME_ITEM_NAME_CACHE_.set(spreadsheet, map);
  }

  return map;
}

/**
 * Resolve Nama_Barang dari master/fallback. Nama yang sudah valid dipertahankan;
 * nama kosong atau placeholder diisi dari peta lookup.
 *
 * @param {string} kodeSku Kode SKU.
 * @param {*} currentName Nama yang sudah ada pada baris/payload.
 * @param {Map<string, string>} itemNameMap Peta hasil buildOpnameItemNameMap_.
 * @return {string} Nama barang hasil resolve; string kosong bila tidak ditemukan.
 */
function resolveOpnameItemName_(kodeSku, currentName, itemNameMap) {
  const current = normalizeText_(currentName);
  if (!isOpnameItemNameMissing_(current)) return current;

  const key = normalizeText_(kodeSku).toUpperCase();
  if (!key || !itemNameMap) return '';

  return normalizeText_(itemNameMap.get(key));
}

/**
 * Lengkapi Nama_Barang pada satu baris Stock_Opname dan opsional backfill ke
 * sel yang masih kosong/placeholder tanpa mengubah urutan kolom sheet.
 *
 * @param {{rowNumber: number, record: Object}} row Baris hasil readSheetRecords_.
 * @param {Map<string, string>} itemNameMap Peta nama barang.
 * @param {Object} opnameRecords Hasil readSheetRecords_ Stock_Opname.
 * @param {boolean} allowBackfill True untuk menulis nama ke sel kosong.
 * @return {Object} Record baris yang sudah diperkaya.
 */
function applyOpnameItemName_(row, itemNameMap, opnameRecords, allowBackfill) {
  if (!row || !row.record) return row && row.record ? row.record : {};

  const record = row.record;
  const current = normalizeText_(record.Nama_Barang);
  const resolved = resolveOpnameItemName_(record.Kode_SKU, current, itemNameMap);

  if (!resolved) return record;

  if (isOpnameItemNameMissing_(current)) record.Nama_Barang = resolved;

  if (allowBackfill && isOpnameItemNameMissing_(current) &&
      opnameRecords && opnameRecords.headerIndex &&
      Object.prototype.hasOwnProperty.call(opnameRecords.headerIndex, 'Nama_Barang')) {
    try {
      updateRecordFields_(opnameRecords, row.rowNumber, { Nama_Barang: resolved });
    } catch (error) {
      console.warn('Gagal mengisi Nama_Barang Stock Opname: ' + error.message);
    }
  }

  return record;
}

/**
 * Urutkan log pasca-hitung dari transaksi terbaru ke terlama.
 *
 * @param {Array<Object>} logs Daftar log.
 * @return {Array<Object>} Daftar log terurut.
 */
function sortPostCountLogs_(logs) {
  return (logs || []).slice().sort(function (a, b) {
    const byDate = parseFlexibleDateMs_(b.Tanggal_Transaksi) - parseFlexibleDateMs_(a.Tanggal_Transaksi);
    if (byDate !== 0) return byDate;
    return normalizeText_(a.ID_Outbound).localeCompare(normalizeText_(b.ID_Outbound));
  });
}

/**
 * Deteksi komponen jam pada nilai tanggal. Date-only dan timestamp tengah
 * malam dianggap tidak memiliki jam agar perbandingan bisa diturunkan ke
 * granularity hari.
 *
 * @param {*} value Nilai tanggal mentah.
 * @param {string} text Versi string nilai tersebut.
 * @return {boolean} True bila ada jam selain 00:00:00.
 */
function hasOpnameTimeComponent_(value, text) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return value.getHours() !== 0 || value.getMinutes() !== 0 ||
      value.getSeconds() !== 0 || value.getMilliseconds() !== 0;
  }
  if (typeof value === 'number' && isFinite(value)) {
    return Math.abs(value - Math.floor(value)) > 0;
  }
  return /(?:^|[ T])\d{1,2}:\d{1,2}/.test(normalizeText_(text));
}

/**
 * Parsing tanggal sekaligus informasi apakah komponen jam tersedia.
 *
 * @param {*} value Nilai tanggal mentah.
 * @return {{ms: number, hasTime: boolean, text: string}} Hasil parsing.
 */
function parseOpnameDateValue_(value) {
  const text = normalizeText_(value);
  if (!text) return { ms: 0, hasTime: false, text: '' };

  const ms = parseFlexibleDateMs_(value);
  if (!(ms > 0)) return { ms: 0, hasTime: false, text: text };

  return {
    ms: ms,
    hasTime: hasOpnameTimeComponent_(value, text) && (ms % 86400000) !== 0,
    text: text
  };
}

const OPNAME_SNAPSHOT_TS_PREFIX_ = '[SNAP_TS:';
const OPNAME_SNAPSHOT_TS_SUFFIX_ = ']';
const OPNAME_SNAPSHOT_TS_REGEX_ = /\[SNAP_TS:([^\]]+)\]/i;

function formatOpnameSnapshotTs_(timestamp) {
  const text = normalizeText_(timestamp);
  if (!text) return '';
  return OPNAME_SNAPSHOT_TS_PREFIX_ + text + OPNAME_SNAPSHOT_TS_SUFFIX_;
}

function extractOpnameSnapshotTs_(value) {
  const text = normalizeText_(value);
  if (!text) return '';
  const match = text.match(OPNAME_SNAPSHOT_TS_REGEX_);
  return match ? normalizeText_(match[1]) : '';
}

function ensureOpnameSnapshotNote_(existingValue, timestamp) {
  const existing = normalizeText_(existingValue);
  if (extractOpnameSnapshotTs_(existing)) return existing;
  const marker = formatOpnameSnapshotTs_(timestamp);
  if (!marker) return existing;
  return existing ? (existing + ' ' + marker) : marker;
}

/**
 * Titik waktu baseline SO untuk post-count outbound.
 * Prioritas:
 *  1) Tgl_Aktual (waktu submit hitung fisik, valid; jam lebih presisi),
 *  2) [SNAP_TS:...] pada Catatan (waktu snapshot Stok_Sistem saat perintah SO dibuat),
 *  3) Tanggal_SO (hanya bila memiliki komponen jam eksplisit).
 *
 * Catatan: Tanggal_SO date-only (legacy/tanpa SNAP_TS) sengaja TIDAK dipakai
 * sebagai cutoff jam, agar outbound PICK same-day yang sudah tercermin pada
 * Stok_Aktif saat SO dibuat tidak dihitung ulang sebagai post-count.
 *
 * @param {Object} record Baris Stock_Opname.
 * @return {{ms: number, hasTime: boolean, text: string, source: string}} Cut-off.
 */
function resolveOpnameCountCutoff_(record) {
  if (!record) return { ms: 0, hasTime: false, text: '', source: '' };

  const aktual = parseOpnameDateValue_(record.Tgl_Aktual);
  if (aktual.ms > 0 && aktual.hasTime) {
    return { ms: aktual.ms, hasTime: true, text: aktual.text, source: 'Tgl_Aktual' };
  }

  const snapTs = extractOpnameSnapshotTs_(record.Catatan || record.catatan || '');
  if (snapTs) {
    const snap = parseOpnameDateValue_(snapTs);
    if (snap.ms > 0) {
      return { ms: snap.ms, hasTime: true, text: snap.text, source: 'SNAP_TS' };
    }
  }

  const tanggal = parseOpnameDateValue_(record.Tanggal_SO);
  if (tanggal.ms > 0 && tanggal.hasTime) {
    return { ms: tanggal.ms, hasTime: true, text: tanggal.text, source: 'Tanggal_SO' };
  }

  // Legacy date-only (tanpa jam / tanpa SNAP_TS): cutoff tidak dipakai untuk
  // menyertakan transaksi same-day.
  if (aktual.ms > 0) {
    return { ms: aktual.ms, hasTime: false, text: aktual.text, source: 'Tgl_Aktual_DATE_ONLY' };
  }
  if (tanggal.ms > 0) {
    return { ms: tanggal.ms, hasTime: false, text: tanggal.text, source: 'Tanggal_SO_DATE_ONLY' };
  }

  return { ms: 0, hasTime: false, text: '', source: '' };
}

/** @param {Object} record Baris Stock_Opname. @return {number} Milidetik cut-off. */
function resolveOpnameCountCutoffMs_(record) {
  return resolveOpnameCountCutoff_(record).ms;
}

/**
 * Waktu transaksi outbound. Semua kandidat dibaca: Tanggal_Pick,
 * Tanggal_Dispatch, Updated_At, Tanggal_Order, Tanggal, lalu pola YYYYMMDD
 * pada ID_Outbound. Prioritas: tanggal realisasi gudang (Pick/Dispatch) bila
 * valid, dengan memilih yang terbaru; jika tidak ada, timestamp proses
 * terbaru; terakhir date-only dari ID_Outbound.
 *
 * @param {Object} record Baris Outbound_Log.
 * @return {{ms: number, hasTime: boolean, text: string}} Waktu transaksi.
 */
function resolveOutboundTransaction_(record) {
  if (!record) return { ms: 0, hasTime: false, text: '' };

  function latest_(candidates) {
    const valid = candidates.filter(function (item) { return item.ms > 0; });
    if (!valid.length) return null;
    return valid.reduce(function (best, item) {
      return item.ms > best.ms ? item : best;
    });
  }

  const realization = latest_([
    parseOpnameDateValue_(record.Tanggal_Pick),
    parseOpnameDateValue_(record.Tanggal_Dispatch)
  ]);
  if (realization) return realization;

  const process = latest_([
    parseOpnameDateValue_(record.Updated_At),
    parseOpnameDateValue_(record.Tanggal_Order),
    parseOpnameDateValue_(record.Tanggal)
  ]);
  if (process) return process;

  const id = normalizeText_(record.ID_Outbound);
  const match = id.match(/(\d{4})(\d{2})(\d{2})/);

  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);

    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return {
        ms: Date.UTC(year, month - 1, day),
        hasTime: false,
        text: match[1] + '-' + match[2] + '-' + match[3]
      };
    }
  }

  return { ms: 0, hasTime: false, text: '' };
}

/**
 * Qty outbound yang memotong SO berjalan. Setiap kandidat dicek secara numerik
 * dan nilai pertama > 0 dipakai, sehingga Qty_Pick = "0" tidak mengunci
 * fallback ke Qty_Order / Qty.
 *
 * @param {Object} record Baris Outbound_Log.
 * @return {number} Qty valid (minimal 0).
 */
function resolveOutboundQty_(record) {
  const fields = ['Qty_Pick', 'Qty_Order', 'Qty'];

  for (let i = 0; i < fields.length; i++) {
    const raw = normalizeText_(record ? record[fields[i]] : '');
    if (!raw) continue;
    const value = toNumber_(raw);
    if (value > 0) return value;
  }

  return 0;
}

/**
 * Bentuk satu entri log transaksi pasca-hitung untuk response API.
 *
 * @param {Object} record Baris Outbound_Log.
 * @param {number} qty Qty yang dipotong.
 * @param {{ms: number, text: string}} transaction Waktu transaksi.
 * @param {string} warehouse Kode gudang operasional (EPIC/GEA).
 * @return {Object} Entri log.
 */
function buildPostCountLogEntry_(record, qty, transaction, warehouse) {
  return {
    Entitas: normalizeText_(warehouse).toUpperCase(),
    ID_Outbound: normalizeText_(record.ID_Outbound),
    No_DO: normalizeText_(record.No_DO),
    Nama_Outlet: normalizeText_(record.Tujuan_Customer || record.Nama_Outlet || record.Outlet),
    Kode_SKU: normalizeText_(record.Kode_SKU),
    Nama_Barang: normalizeText_(record.Nama_Barang),
    Qty: qty,
    Status_Kirim: normalizeText_(record.Status_Kirim || record.Status_Outbound || record.Status),
    Tanggal_Transaksi: transaction.text,
    PIC: normalizeText_(record.PIC),
    Keterangan_Potongan: 'Dipotong dari hitungan SO berjalan (' + qty + ' unit)'
  };
}

/**
 * Samakan bentuk cut-off. Pemanggil lama boleh mengirim angka milidetik;
 * dalam hal itu nilai dianggap date-only.
 *
 * @param {*} cutOff Objek cut-off atau milidetik.
 * @return {{ms: number, hasTime: boolean}} Cut-off ternormalisasi.
 */
function normalizeOpnameCutoff_(cutOff) {
  if (cutOff && typeof cutOff === 'object' && typeof cutOff.ms === 'number') {
    return { ms: cutOff.ms, hasTime: !!cutOff.hasTime };
  }
  return { ms: toNumber_(cutOff), hasTime: false };
}

/**
 * Transaksi outbound dihitung sebagai post-count hanya bila benar-benar terjadi
 * SETELAH baseline/hitung SO.
 *
 * Aturan anti double-deduction:
 * - Kedua waktu punya jam: hitung hanya jika transaction.ms > cutoff.ms.
 *   (<= cutoff berarti transaksi sudah tercermin pada Stok_Aktif saat snapshot SO.)
 * - Cutoff date-only (legacy, tanpa jam/SNAP_TS): JANGAN hitung transaksi same-day,
 *   karena Stok_Sistem SO sudah diambil dari Stok_Aktif yang sudah terpotong PICK.
 *   Transaksi hari berikutnya tetap dihitung.
 * - Cutoff punya jam tapi transaksi date-only: same-day tidak bisa dibuktikan setelah
 *   cutoff => exclude same-day; hari berikutnya dihitung.
 *
 * @param {{ms: number, hasTime: boolean}} transaction Waktu outbound.
 * @param {{ms: number, hasTime: boolean}} cutOff Waktu baseline/hitung fisik SO.
 * @return {boolean} True bila transaksi masuk perhitungan post-count.
 */
function isOutboundAfterCutoff_(transaction, cutOff) {
  if (!(transaction.ms > 0) || !(cutOff.ms > 0)) return false;

  if (cutOff.hasTime && transaction.hasTime) {
    return transaction.ms > cutOff.ms;
  }

  const dayMs = 86400000;
  const txDay = Math.floor(transaction.ms / dayMs);
  const cutDay = Math.floor(cutOff.ms / dayMs);

  // Cutoff date-only (legacy) atau transaksi date-only: same-day ambiguous => EXCLUDE.
  return txDay > cutDay;
}

/**
 * Kumpulkan transaksi outbound stock-out untuk satu SKU yang terjadi SETELAH
 * cutoff/baseline SO. Duplikat baris dengan ID_Outbound yang sama dihitung
 * sekali agar potongan tidak dobel.
 *
 * Guard anti double-deduction:
 * - Hanya transaksi dengan waktu > cutoff (aturan isOutboundAfterCutoff_).
 * - Jika Kartu_Stok sudah punya mutasi OUTBOUND untuk ID_Outbound+SKU dengan
 *   timestamp <= cutoff, transaksi dianggap sudah tercermin pada snapshot SO.
 *
 * @param {Object} outboundRecords Hasil readSheetRecords_ Outbound_Log.
 * @param {string} kodeSku Kode SKU SO.
 * @param {*} cutOff Objek cut-off dari resolveOpnameCountCutoff_ atau milidetik.
 * @param {string} warehouse Kode gudang operasional (EPIC/GEA).
 * @param {Object=} kartuRecords Opsional hasil readSheetRecords_ Kartu_Stok.
 * @return {Array<Object>} Log transaksi pasca-hitung terurut terbaru dulu.
 */
function collectPostCountOutboundLogs_(outboundRecords, kodeSku, cutOff, warehouse, kartuRecords) {
  const collected = [];
  const seen = {};
  const sku = normalizeText_(kodeSku).toUpperCase();
  const entitas = normalizeText_(warehouse).toUpperCase();
  const cutoff = normalizeOpnameCutoff_(cutOff);

  if (!outboundRecords || !outboundRecords.rows || !sku || !(cutoff.ms > 0)) return collected;

  // Guard ledger: OUTBOUND yang sudah tercatat di Kartu_Stok pada/ sebelum cutoff
  // berarti stok sudah terpotong sebelum snapshot SO -> jangan dihitung post-count.
  var outboundLedgerBeforeCutoff = {};
  if (kartuRecords && kartuRecords.rows && cutoff.ms > 0) {
    kartuRecords.rows.forEach(function (kRow) {
      var kRecord = kRow.record || {};
      var jenis = normalizeText_(kRecord.Jenis_Transaksi).toUpperCase();
      if (jenis !== 'OUTBOUND') return;
      if (normalizeText_(kRecord.Kode_SKU).toUpperCase() !== sku) return;
      var ref = normalizeText_(kRecord.Referensi_ID).toUpperCase();
      if (!ref) return;
      var t = parseOpnameDateValue_(kRecord.Tanggal);
      if (!(t.ms > 0)) return;
      if (t.ms <= cutoff.ms) outboundLedgerBeforeCutoff[ref + '|' + sku] = true;
    });
  }

  outboundRecords.rows.forEach(function (row) {
    const record = row.record || {};

    if (normalizeText_(record.Kode_SKU).toUpperCase() !== sku) return;

    const status = normalizeText_(
      record.Status_Kirim || record.Status_Outbound || record.Status
    ).toUpperCase();
    if (OUTBOUND_STATUS_GROUPS.STOCK_OUT.indexOf(status) === -1) return;

    const transaction = resolveOutboundTransaction_(record);
    if (!isOutboundAfterCutoff_(transaction, cutoff)) return;

    const qty = resolveOutboundQty_(record);
    if (!(qty > 0)) return;

    const id = normalizeText_(record.ID_Outbound).toUpperCase();
    const dedupeKey = entitas + '|' + (id || ('ROW-' + row.rowNumber)) + '|' + sku;
    if (seen[dedupeKey]) return;

    // Jika ledger OUTBOUND sudah tercatat <= cutoff, transaksi ini sudah
    // memotong stok sebelum snapshot SO dan tidak boleh jadi post-count.
    const noDo = normalizeText_(record.No_DO).toUpperCase();
    if (outboundLedgerBeforeCutoff[id + '|' + sku] || (noDo && outboundLedgerBeforeCutoff[noDo + '|' + sku])) {
      return;
    }

    seen[dedupeKey] = true;

    collected.push({
      ms: transaction.ms,
      entry: buildPostCountLogEntry_(record, qty, transaction, entitas)
    });
  });

  collected.sort(function (a, b) {
    if (b.ms !== a.ms) return b.ms - a.ms;
    return normalizeText_(a.entry.ID_Outbound).localeCompare(normalizeText_(b.entry.ID_Outbound));
  });

  return collected.map(function (item) { return item.entry; });
}

/**
 * Total qty dari log pasca-hitung.
 *
 * @param {Array<Object>} logs Daftar log.
 * @return {number} Total qty.
 */
function sumPostCountQty_(logs) {
  return (logs || []).reduce(function (sum, log) {
    return sum + Math.max(0, toNumber_(log.Qty));
  }, 0);
}

/**
 * Peta saldo Stok_Aktif per SKU pada spreadsheet gudang aktif. Sumber ini
 * identik dengan saldoAwal yang dipakai approveOrRejectOpname saat adjustment,
 * sehingga SO Web, Monitoring SO, dan approval memakai angka sistem yang sama.
 * Baris dengan Stok_Aktif kosong diabaikan agar tidak dianggap saldo nol.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang aktif.
 * @return {Object} Peta Kode_SKU (uppercase) -> Stok_Aktif.
 */
function buildOpnameSistemAktifMap_(spreadsheet) {
  const map = {};
  const records = readSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);

  records.rows.forEach(function (row) {
    const key = normalizeText_(row.record.Kode_SKU).toUpperCase();
    const raw = normalizeText_(row.record.Stok_Aktif);
    if (!key || !raw || Object.prototype.hasOwnProperty.call(map, key)) return;
    map[key] = toNumber_(raw);
  });

  return map;
}

/**
 * Hitung angka berjalan yang dipakai bersama oleh SO Web (getPendingOpname),
 * Monitoring SO (syncRekapSoMaster_) dan approval (approveOrRejectOpname).
 *
 *  - Sistem_Awal  = snapshot record.Stok_Sistem saat perintah SO dibuat.
 *  - Qty_Picked_Berjalan = akumulasi seluruh qty log pasca-hitung sejak
 *    cut-off (Tgl_Aktual / Tanggal_SO). Tidak ada log yang dibuang/di-reset.
 *  - Stok_Sistem berjalan = Sistem_Awal - Qty_Picked_Berjalan. Bila
 *    Stok_Gudang.Stok_Aktif tersedia dan lebih rendah, nilainya dipakai agar
 *    outbound sebelum hitung fisik ikut tercermin. Kandidat sistem selalu
 *    dibatasi oleh (Sistem_Awal - Qty_Picked_Berjalan), sehingga potongan
 *    pasca-hitung tidak pernah hilang walaupun Stok_Aktif belum diperbarui.
 *  - Stok_Fisik berjalan = Stok_Fisik_Input - Qty_Picked_Berjalan.
 *  - Selisih = Stok_Fisik berjalan - Stok_Sistem berjalan.
 *
 * @param {Object} record Baris Stock_Opname.
 * @param {Array<Object>} logs Log pasca-hitung.
 * @param {number} saldoAktif Stok_Aktif SKU terkini (opsional).
 * @return {Object} Nilai awal, berjalan, dan selisih monitoring.
 */
function buildRunningOpnameValues_(record, logs, saldoAktif) {
  const sistemAwal = toNumber_(record.Stok_Sistem);
  const fisikRaw = normalizeText_(record.Stok_Fisik);
  const fisikAwal = fisikRaw === '' ? sistemAwal : toNumber_(fisikRaw);
  const qtyBerjalan = sumPostCountQty_(logs);
  const sistemDariSnapshot = sistemAwal - qtyBerjalan;
  const sistem = typeof saldoAktif === 'number' && isFinite(saldoAktif)
    ? Math.min(saldoAktif, sistemDariSnapshot)
    : sistemDariSnapshot;
  const fisik = fisikAwal - qtyBerjalan;

  return {
    Stok_Sistem_Awal: sistemAwal,
    Stok_Fisik_Awal: fisikAwal,
    Qty_Picked_Berjalan: qtyBerjalan,
    Stok_Sistem: sistem,
    Stok_Fisik: fisik,
    Selisih: fisik - sistem,
    Stok_Sistem_Monitoring: sistem,
    Stok_Fisik_Monitoring: fisik,
    Selisih_Monitoring: fisik - sistem
  };
}

/**
 * Tambahkan field monitoring berjalan ke satu baris SO tanpa mengubah kolom
 * sheet sumber.
 *
 * @param {Object} record Baris Stock_Opname.
 * @param {Object} outboundRecords Outbound_Log yang sudah dibaca sekali.
 * @param {string} warehouse Kode gudang operasional (EPIC/GEA).
 * @param {number} saldoAktif Stok_Aktif SKU terkini (opsional).
 * @param {Object=} kartuRecords Opsional Kartu_Stok untuk guard anti double-deduction.
 * @return {Object} Baris SO yang diperkaya.
 */
function decorateOpnameRecord_(record, outboundRecords, warehouse, saldoAktif, kartuRecords) {
  const aktif = isRunningOpnameStatus_(record.Status_SO);
  const cutoff = aktif
    ? resolveOpnameCountCutoff_(record)
    : { ms: 0, hasTime: false, text: '', source: '' };
  const logs = aktif
    ? collectPostCountOutboundLogs_(outboundRecords, record.Kode_SKU, cutoff, warehouse, kartuRecords)
    : [];

  return Object.assign({}, record, buildRunningOpnameValues_(record, logs, saldoAktif), {
    Post_Count_Transactions: logs,
    Post_Count_Cutoff: cutoff.ms
  });
}

/**
 * Gabungkan log pasca-hitung seluruh item menjadi satu daftar unik.
 *
 * @param {Array<Object>} items Item SO yang sudah diperkaya.
 * @return {Array<Object>} Log unik terurut.
 */
function aggregatePostCountTransactions_(items) {
  const seen = {};
  const logs = [];

  (items || []).forEach(function (item) {
    (item.Post_Count_Transactions || []).forEach(function (log) {
      const key = normalizeText_(log.Entitas).toUpperCase() + '|' +
        normalizeText_(log.ID_Outbound).toUpperCase() + '|' +
        normalizeText_(log.Kode_SKU).toUpperCase();
      if (seen[key]) return;
      seen[key] = true;
      logs.push(log);
    });
  });

  return sortPostCountLogs_(logs);
}

/**
 * Ringkasan agregat log pasca-hitung.
 *
 * @param {Array<Object>} logs Daftar log.
 * @return {{totalTransaksi: number, totalQty: number, totalSku: number}} Ringkasan.
 */
function buildPostCountSummary_(logs) {
  const sku = {};
  (logs || []).forEach(function (log) {
    const key = normalizeText_(log.Kode_SKU).toUpperCase();
    if (key) sku[key] = true;
  });

  return {
    totalTransaksi: (logs || []).length,
    totalQty: sumPostCountQty_(logs),
    totalSku: Object.keys(sku).length
  };
}

/**
 * Daftar perintah DRAFT dan antrean yang menunggu approval. Angka sistem/fisik
 * pada SO aktif otomatis dikurangi outbound pasca-hitung, lengkap dengan log
 * transaksinya untuk audit trail.
 *
 * @param {Object} ctx Context router.
 * @return {{warehouse: string, items: Array<Object>, total: number, postCountTransactions: Array<Object>}}
 */
function getPendingOpname(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOCK_OPNAME);
  const outboundRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
  const kartuRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
  const itemNameMap = buildOpnameItemNameMap_(spreadsheet);
  const sistemAktifMap = buildOpnameSistemAktifMap_(spreadsheet);
  const decorated = records.rows.map(function (row) {
    const record = applyOpnameItemName_(row, itemNameMap, records, true);
    const saldoAktif = sistemAktifMap[normalizeText_(record.Kode_SKU).toUpperCase()];
    return decorateOpnameRecord_(record, outboundRecords, warehouse, saldoAktif, kartuRecords);
  });

  const pendingItems = decorated
    .filter(function (item) {
      return normalizeText_(item.Status_SO).toUpperCase() === 'PENDING_APPROVAL';
    })
    .map(function (item) {
      return Object.assign({ progressGroup: 'PENDING_APPROVAL' }, item);
    });
  const draftItems = decorated
    .filter(function (item) {
      return normalizeText_(item.Status_SO).toUpperCase() === 'DRAFT';
    })
    .map(function (item) {
      return Object.assign({ progressGroup: 'DRAFT' }, item);
    });
  const otherActiveItems = decorated.filter(function (item) {
    const status = normalizeText_(item.Status_SO).toUpperCase();
    return status !== 'DRAFT' && status !== 'PENDING_APPROVAL' && isRunningOpnameStatus_(status);
  });
  const activeItems = draftItems.concat(pendingItems, otherActiveItems);
  const postCountTransactions = aggregatePostCountTransactions_(activeItems);

  const total = draftItems.length + pendingItems.length;
  const counted = pendingItems.length;

  return {
    warehouse: warehouse,
    items: pendingItems,
    total: pendingItems.length,
    pendingItems: pendingItems,
    draftItems: draftItems,
    activeItems: activeItems,
    draftTotal: draftItems.length,
    postCountTransactions: postCountTransactions,
    postCountSummary: buildPostCountSummary_(postCountTransactions),
    progress: {
      total: total,
      counted: counted,
      remaining: draftItems.length,
      percent: total ? Math.round((counted / total) * 100) : 0
    }
  };
}

/**
 * Alias endpoint pembacaan perintah SO. Dipertahankan agar pemanggil lama yang
 * menggunakan nama getOpnameOrders tetap mendapat sumber data yang sama dengan
 * Daftar Perintah SO (getPendingOpname).
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan perintah SO aktif.
 */
function getOpnameOrders(ctx) {
  return getPendingOpname(ctx);
}

/**
 * Sinkronisasi hasil hitung fisik AppSheet ke perintah SO DRAFT aktif.
 *
 * AppSheet menulis baris baru berstatus PENDING_APPROVAL untuk setiap scan
 * tim lapangan, sementara WebApp sudah lebih dulu menerbitkan perintah DRAFT
 * untuk SKU yang sama. Fungsi ini menyatukan keduanya:
 *
 *  - Cari baris DRAFT pasangan berdasarkan Kode_SKU.
 *  - Salin Stok_Fisik, hitung ulang Selisih = Stok_Fisik - Stok_Sistem
 *    (snapshot DRAFT), salin PIC (Approved_By), lalu ubah Status_SO baris
 *    DRAFT menjadi PENDING_APPROVAL.
 *  - Hapus baris mentah AppSheet agar tidak terjadi double row.
 *  - Baris PENDING_APPROVAL tanpa pasangan DRAFT dibiarkan valid apa adanya.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan hasil sinkronisasi.
 */
function syncOpnameFromAppSheet(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const lock = LockService.getScriptLock();

  try {
    lock.waitLock(20000);

    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const opnameRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOCK_OPNAME);
    const itemNameMap = buildOpnameItemNameMap_(spreadsheet);
    const required = ['ID_SO', 'Tanggal_SO', 'Kode_SKU', 'Stok_Sistem', 'Stok_Fisik', 'Selisih', 'Status_SO', 'Approved_By', 'Tgl_Adjustment'];

    required.forEach(function (header) {
      if (opnameRecords.headerIndex[header] === undefined) {
        throw createAppError(500, 'Kolom ' + header + ' tidak ditemukan pada tab ' + CONFIG.TABS.STOCK_OPNAME + '.');
      }
    });

    const draftBySku = {};

    opnameRecords.rows.forEach(function (row) {
      if (normalizeText_(row.record.Status_SO).toUpperCase() !== 'DRAFT') return;
      const key = normalizeText_(row.record.Kode_SKU).toUpperCase();
      if (!key || draftBySku[key]) return;
      draftBySku[key] = row;
    });

    const pendingRows = opnameRecords.rows.filter(function (row) {
      return normalizeText_(row.record.Status_SO).toUpperCase() === 'PENDING_APPROVAL';
    });

    const sessionPic = normalizeText_(ctx && ctx.session ? ctx.session.namaLengkap : '') || 'AppSheet Mobile';
    const merged = [];
    const pendingWithoutDraft = [];
    const skipped = [];
    const rowsToDelete = [];
    let stockBalanceMap = null;

    /**
     * Stok_Sistem acuan: snapshot DRAFT, lalu baris AppSheet, lalu saldo
     * Stok_Gudang terkini (dibaca sekali untuk seluruh batch).
     */
    function resolveStokSistem(draftRow, appsheetRow) {
      const draftRaw = normalizeText_(draftRow.record.Stok_Sistem);
      if (draftRaw !== '') return { value: toNumber_(draftRaw), source: 'DRAFT' };

      const appsheetRaw = normalizeText_(appsheetRow.record.Stok_Sistem);
      if (appsheetRaw !== '') return { value: toNumber_(appsheetRaw), source: 'APPSHEET' };

      if (!stockBalanceMap) {
        stockBalanceMap = {};
        getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG).rows.forEach(function (row) {
          const key = normalizeText_(row.record.Kode_SKU).toUpperCase();
          if (!key || Object.prototype.hasOwnProperty.call(stockBalanceMap, key)) return;
          stockBalanceMap[key] = toNumber_(row.record.Stok_Aktif);
        });
      }

      const key = normalizeText_(draftRow.record.Kode_SKU).toUpperCase();
      return { value: stockBalanceMap[key] || 0, source: 'STOK_GUDANG' };
    }

    pendingRows.forEach(function (appsheetRow) {
      const sku = normalizeText_(appsheetRow.record.Kode_SKU);
      const key = sku.toUpperCase();
      const idSoAppSheet = normalizeText_(appsheetRow.record.ID_SO);
      const draftRow = key ? draftBySku[key] : null;

      if (!draftRow) {
        pendingWithoutDraft.push({ idSo: idSoAppSheet, kodeSku: sku });
        return;
      }

      const fisikRaw = normalizeText_(appsheetRow.record.Stok_Fisik);
      const stokFisik = toNumber_(fisikRaw);

      if (fisikRaw === '' || stokFisik < 0) {
        skipped.push({ idSo: idSoAppSheet, kodeSku: sku, reason: 'Stok_Fisik tidak valid' });
        return;
      }

      const stokSistem = resolveStokSistem(draftRow, appsheetRow);
      const selisih = stokFisik - stokSistem.value;
      const pic = normalizeText_(appsheetRow.record.Approved_By) || sessionPic;
      const idSoDraft = normalizeText_(draftRow.record.ID_SO);

      const fields = {
        Stok_Fisik: stokFisik,
        Selisih: selisih,
        Status_SO: 'PENDING_APPROVAL',
        Approved_By: pic
      };

      if (stokSistem.source !== 'DRAFT') fields.Stok_Sistem = stokSistem.value;

      const resolvedName = resolveOpnameItemName_(
        sku,
        appsheetRow.record.Nama_Barang || draftRow.record.Nama_Barang,
        itemNameMap
      );

      if (resolvedName && isOpnameItemNameMissing_(draftRow.record.Nama_Barang) &&
          Object.prototype.hasOwnProperty.call(opnameRecords.headerIndex, 'Nama_Barang')) {
        fields.Nama_Barang = resolvedName;
      }

      updateRecordFields_(opnameRecords, draftRow.rowNumber, fields);

      // Jaga konsistensi state lokal: satu baris DRAFT hanya boleh menerima
      // satu baris AppSheet meskipun AppSheet mengirim duplikat.
      draftRow.record.Stok_Fisik = stokFisik;
      draftRow.record.Selisih = selisih;
      draftRow.record.Stok_Sistem = stokSistem.value;
      draftRow.record.Status_SO = 'PENDING_APPROVAL';
      draftRow.record.Approved_By = pic;
      if (fields.Nama_Barang) draftRow.record.Nama_Barang = fields.Nama_Barang;
      delete draftBySku[key];

      rowsToDelete.push(appsheetRow.rowNumber);
      merged.push({
        idSoDraft: idSoDraft,
        idSoAppSheet: idSoAppSheet,
        kodeSku: sku,
        stokSistem: stokSistem.value,
        stokFisik: stokFisik,
        selisih: selisih,
        approvedBy: pic
      });
    });

    const deletedCount = deleteSheetRows_(opnameRecords, rowsToDelete);
    syncRekapSoMaster_(warehouse, null);

    return {
      warehouse: warehouse,
      syncedCount: merged.length,
      mergedCount: merged.length,
      deletedCount: deletedCount,
      merged: merged,
      pendingWithoutDraft: pendingWithoutDraft,
      skipped: skipped,
      message: merged.length + ' hasil hitung AppSheet digabung ke perintah SO DRAFT; ' +
        deletedCount + ' baris duplikat dihapus; ' +
        pendingWithoutDraft.length + ' baris PENDING_APPROVAL tanpa pasangan DRAFT dibiarkan.'
    };
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

/** Buat perintah Stock Opname DRAFT dari saldo stok gudang aktif. */
function createOpnameOrder(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    const scopeRaw = normalizeText_(getOptionalParam_(ctx, 'scope')).toUpperCase() || 'ALL';
    if (scopeRaw !== 'ALL' && scopeRaw !== 'SELECTED') {
      throw createAppError(400, 'Scope harus ALL atau SELECTED.');
    }
    let tanggalSo = normalizeText_(getOptionalParam_(ctx, 'tanggalSo'));
    if (!tanggalSo) tanggalSo = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
    if (!isValidIsoDate_(tanggalSo)) throw createAppError(400, 'Format tanggalSo harus yyyy-MM-dd.');
    const jenisSo = normalizeText_(getOptionalParam_(ctx, 'jenisSo')).toUpperCase() || 'MINGGUAN';
    if (jenisSo !== 'MINGGUAN' && jenisSo !== 'BULANAN') throw createAppError(400, 'jenisSo harus MINGGUAN atau BULANAN.');

    let skuList = getOptionalParam_(ctx, 'skuList');
    if (typeof skuList === 'string') {
      try { skuList = JSON.parse(skuList); } catch (error) { skuList = skuList.split(','); }
    }
    if (!Array.isArray(skuList)) skuList = [];

    const selected = {};
    const payloadNameBySku = {};

    function registerSkuPayload_(entry) {
      if (entry && typeof entry === 'object') {
        const code = normalizeText_(entry.Kode_SKU || entry.kodeSku || entry.sku);
        const key = code.toUpperCase();
        if (!key) return;
        selected[key] = true;
        const name = normalizeText_(entry.Nama_Barang || entry.namaBarang);
        if (!isOpnameItemNameMissing_(name)) payloadNameBySku[key] = name;
        return;
      }

      const key = normalizeText_(entry).toUpperCase();
      if (key) selected[key] = true;
    }

    skuList.forEach(registerSkuPayload_);

    let extraItems = getOptionalParam_(ctx, 'items');
    if (typeof extraItems === 'string' && extraItems) {
      try { extraItems = JSON.parse(extraItems); } catch (error) { extraItems = null; }
    }
    if (Array.isArray(extraItems)) extraItems.forEach(registerSkuPayload_);

    let extraNames = getOptionalParam_(ctx, 'namaBarang') || getOptionalParam_(ctx, 'namaBarangList');
    if (typeof extraNames === 'string' && extraNames) {
      try { extraNames = JSON.parse(extraNames); } catch (error) { extraNames = null; }
    }
    if (Array.isArray(extraNames)) {
      extraNames.forEach(registerSkuPayload_);
    } else if (extraNames && typeof extraNames === 'object') {
      Object.keys(extraNames).forEach(function (kode) {
        const key = normalizeText_(kode).toUpperCase();
        const name = normalizeText_(extraNames[kode]);
        if (key && !isOpnameItemNameMissing_(name)) payloadNameBySku[key] = name;
      });
    }

    if (scopeRaw === 'SELECTED' && !Object.keys(selected).length) {
      throw createAppError(400, 'skuList wajib berisi minimal satu SKU untuk scope SELECTED.');
    }

    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const stockRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);
    const opnameRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOCK_OPNAME);
    const itemNameMap = buildOpnameItemNameMap_(spreadsheet);
    const required = ['ID_SO', 'Tanggal_SO', 'Kode_SKU', 'Stok_Sistem', 'Stok_Fisik', 'Selisih', 'Status_SO', 'Approved_By', 'Tgl_Adjustment'];
    required.forEach(function (header) {
      if (opnameRecords.headerIndex[header] === undefined) {
        throw createAppError(500, 'Kolom ' + header + ' tidak ditemukan pada tab ' + CONFIG.TABS.STOCK_OPNAME + '.');
      }
    });

    const activeSkus = {};
    opnameRecords.rows.forEach(function (row) {
      const status = normalizeText_(row.record.Status_SO).toUpperCase();
      const sku = normalizeText_(row.record.Kode_SKU).toUpperCase();
      // CANCELLED/REJECTED sudah final dan tidak boleh memblokir perintah baru.
      // Status berjalan lain (SUBMITTED/OPEN/PENDING) tetap dihitung sebagai aktif.
      if (sku && isRunningOpnameStatus_(status)) activeSkus[sku] = true;
    });

    const candidates = stockRecords.rows.filter(function (row) {
      const sku = normalizeText_(row.record.Kode_SKU).toUpperCase();
      if (!sku) return false;
      return scopeRaw === 'ALL' || !!selected[sku];
    });
    if (scopeRaw === 'SELECTED') {
      const inStock = {};
      candidates.forEach(function (row) { inStock[normalizeText_(row.record.Kode_SKU).toUpperCase()] = true; });
      const missing = Object.keys(selected).filter(function (sku) { return !inStock[sku]; });
      if (missing.length) throw createAppError(400, 'SKU tidak ditemukan di Stok_Gudang: ' + missing.join(', '));
    }

    const skippedSkus = [];
    const toCreate = [];
    const snapshotTimestamp = currentTimestamp_();
    candidates.forEach(function (row) {
      const sku = normalizeText_(row.record.Kode_SKU);
      const key = sku.toUpperCase();
      if (activeSkus[key]) { skippedSkus.push(sku); return; }
      const record = {
        ID_SO: '',
        Tanggal_SO: tanggalSo,
        Kode_SKU: sku,
        Stok_Sistem: toNumber_(row.record.Stok_Aktif),
        Stok_Fisik: '',
        Selisih: '',
        Status_SO: 'DRAFT',
        Approved_By: '',
        Tgl_Adjustment: ''
      };

      // Simpan waktu snapshot baseline SO pada kolom Catatan (eksisting) agar
      // post-count tidak mengurangkan ulang outbound PICK same-day yang sudah
      // tercermin pada Stok_Aktif saat snapshot diambil.
      if (Object.prototype.hasOwnProperty.call(opnameRecords.headerIndex, 'Catatan')) {
        record.Catatan = ensureOpnameSnapshotNote_('', snapshotTimestamp);
      }

      if (Object.prototype.hasOwnProperty.call(opnameRecords.headerIndex, 'Nama_Barang')) {
        const payloadName = payloadNameBySku[key] || '';
        const resolvedName = resolveOpnameItemName_(sku, payloadName, itemNameMap);
        record.Nama_Barang = resolvedName || normalizeText_(row.record.Nama_Barang);
      }

      toCreate.push(record);
      activeSkus[key] = true;
    });

    let sequence = 0;
    const dateKey = tanggalSo.replace(/-/g, '');
    const prefix = 'SO-' + (jenisSo === 'MINGGUAN' ? 'M' : 'B') + '-' + dateKey + '-';
    opnameRecords.rows.forEach(function (row) {
      const id = normalizeText_(row.record.ID_SO);
      if (id.indexOf(prefix) !== 0) return;
      const n = parseInt(id.slice(prefix.length).split('-')[0], 10);
      if (!isNaN(n) && n > sequence) sequence = n;
    });
    sequence++;
    const sessionId = prefix + String(sequence).padStart(3, '0');
    toCreate.forEach(function (record) {
      record.ID_SO = sessionId + '-' + String(toCreate.indexOf(record) + 1).padStart(3, '0');
    });

    if (toCreate.length) {
      const values = toCreate.map(function (record) {
        return opnameRecords.headers.map(function (header) {
          return header && Object.prototype.hasOwnProperty.call(record, header) ? record[header] : '';
        });
      });
      opnameRecords.sheet.getRange(opnameRecords.sheet.getLastRow() + 1, 1, values.length, opnameRecords.headers.length).setValues(values);
      invalidateSheetRecordsCache_(opnameRecords);
    }

    syncRekapSoMaster_(warehouse, null);

    return {
      warehouse: warehouse,
      createdCount: toCreate.length,
      jenisSo: jenisSo,
      idSesiSo: toCreate.length ? sessionId : '',
      skippedCount: skippedSkus.length,
      skippedSkus: skippedSkus,
      message: toCreate.length + ' perintah SO dibuat; ' + skippedSkus.length + ' SKU dilewati karena masih memiliki SO aktif.'
    };
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

/**
 * Batalkan perintah Stock Opname yang masih berjalan. Pembatalan hanya mengubah
 * Status_SO (dan catatan bila kolomnya tersedia): Stok_Gudang dan Kartu_Stok
 * tidak disentuh sehingga perintah baru untuk SKU/periode yang sama bisa dibuat
 * kembali langsung setelah pembatalan.
 *
 * @param {Object} payload Parameter {ID_SO, Kode_SKU?, rowId?, alasan?} atau ctx router.
 * @param {Object} [ctx] Context router saat payload dikirim terpisah.
 * @return {Object} Ringkasan pembatalan.
 */
function cancelOpnameOrder(payload, ctx) {
  const direct = payload && typeof payload === 'object' ? payload : {};
  const isCtx = typeof direct.get === 'function' || typeof direct.require === 'function' || !!direct.params;
  const routerCtx = ctx && typeof ctx === 'object' ? ctx : (isCtx ? direct : null);
  const plain = isCtx && routerCtx === direct ? {} : direct;
  const params = (routerCtx && routerCtx.params) || (plain.params) || {};
  const effectiveCtx = routerCtx || { warehouse: plain.warehouse || params.warehouse, params: params, session: plain.session };

  function readParam_(name) {
    if (plain && Object.prototype.hasOwnProperty.call(plain, name)) return plain[name];
    if (params && Object.prototype.hasOwnProperty.call(params, name)) return params[name];
    if (routerCtx && typeof routerCtx.get === 'function') return routerCtx.get(name, '');
    return '';
  }

  const warehouse = resolveWarehouse_(effectiveCtx);
  const idRaw = normalizeText_(readParam_('ID_SO') || readParam_('idSo'));
  const sessionRaw = normalizeText_(readParam_('idSesiSo') || readParam_('ID_Sesi_SO'));
  let idListRaw = readParam_('idSoList');
  if (typeof idListRaw === 'string' && idListRaw) {
    try { idListRaw = JSON.parse(idListRaw); } catch (error) { idListRaw = idListRaw.split(','); }
  }
  const idList = (Array.isArray(idListRaw) ? idListRaw : []).map(function (value) {
    return normalizeText_(value);
  }).filter(Boolean);
  const skuRaw = normalizeText_(readParam_('Kode_SKU') || readParam_('kodeSku') || readParam_('sku'));
  const rowIdRaw = normalizeText_(readParam_('rowId') || readParam_('row_id'));
  const reason = normalizeText_(readParam_('alasan') || readParam_('catatan') || readParam_('reason'));
  const sessionPattern = /^SO-[MB]-\d{8}-\d{3}$/i;

  if (!idRaw && !sessionRaw && !idList.length && !skuRaw && !rowIdRaw) {
    throw createAppError(400, 'ID_SO, Kode_SKU, atau rowId wajib diisi untuk membatalkan perintah SO.');
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);

    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOCK_OPNAME);
    if (records.headerIndex['Status_SO'] === undefined) {
      throw createAppError(500, 'Kolom Status_SO tidak ditemukan pada tab ' + CONFIG.TABS.STOCK_OPNAME + '.');
    }

    const isRowNumber = /^\d+$/.test(rowIdRaw);
    const targets = records.rows.filter(function (entry) {
      const id = normalizeText_(entry.record.ID_SO);
      const sku = normalizeText_(entry.record.Kode_SKU).toUpperCase();

      // ID_SO yang benar-benar berformat ID sesi membatalkan seluruh item
      // sesi tersebut. ID item apa pun tetap dicocokkan persis.
      if (idRaw && id !== idRaw && !(sessionPattern.test(idRaw) && id.indexOf(idRaw + '-') === 0)) return false;
      if (sessionRaw && id !== sessionRaw && !(sessionPattern.test(sessionRaw) && id.indexOf(sessionRaw + '-') === 0)) return false;
      if (idList.length && idList.indexOf(id) < 0) return false;
      if (skuRaw && sku !== skuRaw.toUpperCase()) return false;
      if (rowIdRaw) {
        if (isRowNumber) {
          if (String(entry.rowNumber) !== rowIdRaw) return false;
        } else if (id !== rowIdRaw && !(sessionPattern.test(rowIdRaw) && id.indexOf(rowIdRaw + '-') === 0)) {
          return false;
        }
      }

      return true;
    });

    if (!targets.length) {
      throw createAppError(404, 'Perintah SO tidak ditemukan untuk dibatalkan pada gudang ' + warehouse + '.');
    }

    const invalid = targets.filter(function (entry) { return !isRunningOpnameStatus_(entry.record.Status_SO); });
    if (invalid.length) {
      const statuses = [];
      invalid.forEach(function (entry) {
        const status = normalizeText_(entry.record.Status_SO).toUpperCase();
        if (statuses.indexOf(status) < 0) statuses.push(status);
      });
      throw createAppError(409, 'Perintah SO tidak dapat dibatalkan karena statusnya ' + statuses.join(', ') +
        '. Hanya DRAFT, SUBMITTED, OPEN, PENDING, dan PENDING_APPROVAL yang dapat dibatalkan.');
    }

    let user = 'Sistem';
    try { user = getSessionPic_(effectiveCtx); } catch (error) {
      user = normalizeText_(effectiveCtx.session && effectiveCtx.session.namaLengkap) || 'Sistem';
    }
    const timestamp = currentTimestamp_();
    const noteHeader = records.headerIndex['Catatan'] !== undefined ? 'Catatan'
      : (records.headerIndex['Alasan_Reject'] !== undefined ? 'Alasan_Reject' : '');
    const note = '[DIBATALKAN oleh ' + user + ' pada ' + timestamp + ']' + (reason ? ': ' + reason : '');
    const fields = { Status_SO: 'CANCELLED' };
    if (noteHeader) fields[noteHeader] = note;

    targets.forEach(function (entry) { updateRecordFields_(records, entry.rowNumber, fields); });
    syncRekapSoMaster_(warehouse, null);

    return {
      warehouse: warehouse,
      status: 'CANCELLED',
      cancelledCount: targets.length,
      idSo: targets.map(function (entry) { return normalizeText_(entry.record.ID_SO); }),
      catatan: noteHeader ? note : ''
    };
  } finally {
    try { if (lock.hasLock()) lock.releaseLock(); } catch (error) {}
  }
}

/**
 * Approve/reject Stock Opname. Jika APPROVED, Stok_Aktif disetel ke Stok_Fisik
 * berjalan (Stok_Fisik_Awal dikurangi outbound pasca-hitung) dan selisih
 * terhadap saldo aktual dicatat sebagai ADJUSTMENT_SO.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan keputusan.
 */
function approveOrRejectOpname(ctx) {
  const lock = LockService.getScriptLock();
  try {
  if (!lock.tryLock(15000)) throw createAppError(409, 'Transaksi stock opname lain sedang diproses. Coba lagi beberapa saat.');
  const warehouse = resolveWarehouse_(ctx);
  const idSo = normalizeText_(getRequiredParam_(ctx, 'idSo'));
  const decision = normalizeText_(getRequiredParam_(ctx, 'decision')).toUpperCase();

  if (decision !== 'APPROVED' && decision !== 'REJECTED') {
    throw createAppError(400, 'Decision harus APPROVED atau REJECTED.');
  }

  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const opnameRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOCK_OPNAME);
  const opnameRow = findRowByValue_(opnameRecords, 'ID_SO', idSo, true);

  if (!opnameRow) {
    throw createAppError(400, 'Transaksi Stock Opname tidak ditemukan: ' + idSo);
  }

  const status = normalizeText_(opnameRow.record.Status_SO).toUpperCase();

  if (status !== 'PENDING_APPROVAL') {
    throw createAppError(400, 'Transaksi Stock Opname ' + idSo + ' tidak berada pada status PENDING_APPROVAL.');
  }

  const timestamp = currentTimestamp_();
  const pic = getSessionPic_(ctx);
  let selisih = null;
  let saldoAwal = null;
  let saldoAkhir = null;
  let idMutasi = null;
  let stokFisikAwal = null;
  let stokFisikBerjalan = null;
  let qtyPickedBerjalan = 0;
  let postCountLogs = [];

  if (decision === 'APPROVED') {
    const kodeSku = normalizeText_(opnameRow.record.Kode_SKU);

    if (!kodeSku) {
      throw createAppError(400, 'Transaksi Stock Opname ' + idSo + ' tidak memiliki Kode_SKU.');
    }

    stokFisikAwal = toNumber_(opnameRow.record.Stok_Fisik);

    if (stokFisikAwal < 0) {
      throw createAppError(400, 'Stok_Fisik pada transaksi ' + idSo + ' tidak valid.');
    }

    // Outbound PICK+ setelah hitung fisik sudah mengurangi stok gudang. Pakai
    // angka fisik berjalan agar approval tidak mengembalikan saldo ke angka
    // lama pada saat hitung fisik dilakukan.
    postCountLogs = collectPostCountOutboundLogs_(
      readSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG),
      kodeSku,
      resolveOpnameCountCutoff_(opnameRow.record),
      warehouse,
      readSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK)
    );
    qtyPickedBerjalan = sumPostCountQty_(postCountLogs);
    stokFisikBerjalan = Math.max(0, stokFisikAwal - qtyPickedBerjalan);

    const stock = getStockSnapshot_(spreadsheet, kodeSku);
    // Pakai sistem berjalan yang sama dengan SO Web/Monitoring. Dengan begitu
    // outbound pasca-hitung tidak dipotong dua kali melalui ADJUSTMENT_SO
    // walaupun transaksinya sudah tercatat di Outbound_Log/Kartu_Stok.
    saldoAwal = buildRunningOpnameValues_(opnameRow.record, postCountLogs, stock.saldoAwal).Stok_Sistem;
    saldoAkhir = stokFisikBerjalan;
    selisih = saldoAkhir - saldoAwal;

    if (stock.row) {
      updateRecordFields_(stock.records, stock.row.rowNumber, {
        ID_Gudang: warehouse,
        Stok_Aktif: stokFisikBerjalan,
        Last_Update: timestamp
      });
    } else {
      appendRecordToRecords_(stock.records, {
        ID_Gudang: warehouse,
        Kode_SKU: kodeSku,
        Nama_Barang: resolveItemName_(kodeSku, ''),
        Lokasi_Rak: 'UNASSIGNED',
        Stok_Aktif: stokFisikBerjalan,
        Stok_Karantina: 0,
        Last_Update: timestamp
      });
    }

    if (selisih !== 0) {
      const mutation = appendKartuStok_(warehouse, {
        kodeSku: kodeSku,
        referensiId: idSo,
        jenisTransaksi: 'ADJUSTMENT_SO',
        saldoAwal: saldoAwal,
        qtyMasuk: selisih > 0 ? selisih : 0,
        qtyKeluar: selisih < 0 ? Math.abs(selisih) : 0,
        saldoAkhir: saldoAkhir,
        pic: pic
      });

      idMutasi = mutation.idMutasi;

      try {
        if (typeof HppService !== 'undefined' && HppService) {
          if (selisih > 0 && typeof HppService.createLayer === 'function') {
            const hppHarga = (typeof resolveInboundUnitCost_ === 'function')
              ? resolveInboundUnitCost_({ entitas: warehouse, kodeSku: kodeSku, referensiPo: '' })
              : 0;
            HppService.createLayer({
              entitas: warehouse,
              layerKey: warehouse + '|ADJUSTMENT_SO|' + idSo + '|' + kodeSku + '|AKTIF',
              kodeSku: kodeSku,
              tanggalMasuk: timestamp,
              referensiId: idSo,
              jenisSumber: 'ADJUSTMENT_SO',
              statusStok: 'AKTIF',
              qtyMasuk: selisih,
              hargaHpp: hppHarga
            });
            if (typeof HppService.refresh === 'function') HppService.refresh(warehouse, kodeSku, pic);
          } else if (selisih < 0 && typeof HppService.consume === 'function') {
            HppService.consume({
              entitas: warehouse,
              kodeSku: kodeSku,
              jenisTransaksi: 'ADJUSTMENT_SO',
              referensiId: idSo,
              qtyKeluar: Math.abs(selisih),
              tanggal: timestamp,
              pic: pic
            });
            if (typeof HppService.refresh === 'function') HppService.refresh(warehouse, kodeSku, pic);
          }
        }
      } catch (hppError) {
        console.warn('[SO][HPP] Gagal memproses layer ' + idSo + ': ' +
          (hppError && hppError.message ? hppError.message : String(hppError)));
      }
    }
  }

  const approvalFields = {
    Status_SO: decision,
    Approved_By: pic,
    Tgl_Adjustment: timestamp
  };

  if (decision === 'APPROVED') {
    // Selisih, Stok_Sistem, dan Stok_Fisik pada header SO harus mengikuti
    // saldo yang benar-benar dipakai saat adjustment, bukan snapshot lama.
    approvalFields.Stok_Sistem = saldoAwal;
    approvalFields.Stok_Fisik = stokFisikBerjalan;
    approvalFields.Selisih = selisih;
  }

  updateRecordFields_(opnameRecords, opnameRow.rowNumber, approvalFields);

  syncRekapSoMaster_(warehouse, null);

  return {
    warehouse: warehouse,
    idSo: idSo,
    kodeSku: normalizeText_(opnameRow.record.Kode_SKU),
    decision: decision,
    statusSo: decision,
    selisih: selisih,
    saldoAwal: saldoAwal,
    saldoAkhir: saldoAkhir,
    stokFisikAwal: stokFisikAwal,
    stokFisikBerjalan: stokFisikBerjalan,
    qtyPickedBerjalan: qtyPickedBerjalan,
    postCountTransactions: postCountLogs,
    idMutasi: idMutasi,
    approvedBy: pic,
    tglAdjustment: timestamp
  };
  } finally { try { lock.releaseLock(); } catch (e) {} }
}

/**
 * Segarkan Stok_Sistem pada SO yang masih aktif dari Stok_Aktif terkini.
 * Selisih dihitung ulang bila Stok_Fisik sudah tersedia. Baris APPROVED/
 * REJECTED tidak diubah karena sudah merupakan catatan final.
 *
 * @param {Object} ctx Context router.
 * @return {{warehouse: string, refreshedCount: number, skippedCount: number}}
 */
function refreshOpnameStokSistem(ctx) {
  const lock = LockService.getScriptLock();

  try {
    if (!lock.tryLock(15000)) {
      throw createAppError(409, 'Penyegaran Stok_Sistem sedang berjalan. Coba lagi beberapa saat.');
    }

    const warehouse = resolveWarehouse_(ctx);
    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const opnameRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOCK_OPNAME);
    const stockRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);
    const saldoBySku = {};

    stockRecords.rows.forEach(function (row) {
      const key = normalizeText_(row.record.Kode_SKU).toUpperCase();
      if (!key || Object.prototype.hasOwnProperty.call(saldoBySku, key)) return;
      saldoBySku[key] = toNumber_(row.record.Stok_Aktif);
    });

    let refreshedCount = 0;
    let skippedCount = 0;
    const updates = {};

    opnameRecords.rows.forEach(function (row) {
      const status = normalizeText_(row.record.Status_SO).toUpperCase();
      if (status !== 'DRAFT' && status !== 'PENDING_APPROVAL') return;

      const key = normalizeText_(row.record.Kode_SKU).toUpperCase();
      if (!key || !Object.prototype.hasOwnProperty.call(saldoBySku, key)) {
        skippedCount++;
        return;
      }

      const sistem = saldoBySku[key];
      const fields = { Stok_Sistem: sistem };
      const fisikRaw = normalizeText_(row.record.Stok_Fisik);

      if (fisikRaw !== '') fields.Selisih = toNumber_(fisikRaw) - sistem;

      updates[row.rowNumber] = fields;
      Object.keys(fields).forEach(function (header) { row.record[header] = fields[header]; });
      refreshedCount++;
    });

    if (Object.keys(updates).length) {
      batchUpdateRecordFields_(opnameRecords, updates);
    }

    return { warehouse: warehouse, refreshedCount: refreshedCount, skippedCount: skippedCount };
  } finally {
    try { if (lock.hasLock()) lock.releaseLock(); } catch (error) {}
  }
}

const REKAP_SO_MASTER_HEADERS_ = [
  'ID_Sesi_SO', 'Entitas', 'Jenis_SO', 'Periode_SO', 'Tanggal_SO',
  'Total_SKU_Dihitung', 'Total_SKU_Sesuai', 'Total_SKU_Selisih',
  'Total_Qty_Sistem', 'Total_Qty_Fisik', 'Total_Selisih_Plus',
  'Total_Selisih_Minus', 'Akurasi_Persen', 'Status_Sesi', 'PIC_Hitung',
  'Approved_By', 'Updated_At', 'Detail_JSON'
];

/** Upsert rekap lintas gudang; hanya tab master yang ditambah, Stock_Opname tetap utuh. */
function syncRekapSoMaster_(workspaceKey, sessionSummary) {
  const warehouse = normalizeWarehouseCode_(workspaceKey);
  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(warehouse) < 0) throw createAppError(400, 'Gudang rekap SO tidak valid.');
  const master = getMasterSpreadsheet_();
  let sheet = master.getSheetByName(CONFIG.TABS.REKAP_SO_MASTER);
  if (!sheet) {
    sheet = master.insertSheet(CONFIG.TABS.REKAP_SO_MASTER);
  }
  if (sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) {
    sheet.getRange(1, 1, 1, REKAP_SO_MASTER_HEADERS_.length).setValues([REKAP_SO_MASTER_HEADERS_]);
    sheet.setFrozenRows(1);
    invalidateSheetRecordsCache_(sheet);
  } else {
    // Self-heal: tab rekap versi lama bisa belum memiliki seluruh kolom
    // kanonik. Header yang hilang ditambahkan di kolom berikutnya tanpa
    // mengubah urutan kolom yang sudah ada.
    const lastColumn = sheet.getLastColumn();
    const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(function (value) {
      return normalizeText_(value);
    });
    let width = headers.length;

    REKAP_SO_MASTER_HEADERS_.forEach(function (header) {
      if (headers.indexOf(header) !== -1) return;
      width++;
      sheet.getRange(1, width).setValue(header);
      headers.push(header);
    });
    invalidateSheetRecordsCache_(sheet);
  }
  const records = readSheetRecords_(master, CONFIG.TABS.REKAP_SO_MASTER);
  REKAP_SO_MASTER_HEADERS_.forEach(function (header) {
    if (records.headerIndex[header] === undefined) throw createAppError(500, 'Kolom ' + header + ' tidak ditemukan pada tab ' + CONFIG.TABS.REKAP_SO_MASTER + '.');
  });
  const warehouseSpreadsheet = getWarehouseSpreadsheet_(warehouse);
  const opnameRecords = getRequiredSheetRecords_(warehouseSpreadsheet, CONFIG.TABS.STOCK_OPNAME);
  const source = sessionSummary && sessionSummary.records
    ? sessionSummary.records : opnameRecords.rows;
  const outboundRecords = readSheetRecords_(warehouseSpreadsheet, CONFIG.TABS.OUTBOUND_LOG);
  const kartuRecords = readSheetRecords_(warehouseSpreadsheet, CONFIG.TABS.KARTU_STOK);
  const itemNameMap = buildOpnameItemNameMap_(warehouseSpreadsheet);
  const sistemAktifMap = buildOpnameSistemAktifMap_(warehouseSpreadsheet);
  const runningCache = {};

  // Samakan sumber nama dengan Daftar Perintah SO dan backfill sel kosong.
  if (!sessionSummary || !sessionSummary.records) {
    source.forEach(function (entry) {
      applyOpnameItemName_(entry, itemNameMap, opnameRecords, true);
    });
  }

  /**
   * Hitung angka berjalan per baris SKU. Cut-off diambil dari baris sendiri
   * agar Monitoring SO selalu identik dengan Daftar Perintah SO walaupun
   * item dalam satu ID_SO memiliki Tgl_Aktual / Tanggal_SO berbeda.
   */
  function runningData_(row) {
    const cutoff = resolveOpnameCountCutoff_(row);
    const saldoAktif = sistemAktifMap[normalizeText_(row.Kode_SKU).toUpperCase()];
    const key = [
      normalizeText_(row.ID_SO),
      normalizeText_(row.Kode_SKU).toUpperCase(),
      normalizeText_(row.Status_SO).toUpperCase(),
      cutoff.ms,
      normalizeText_(row.Stok_Sistem),
      normalizeText_(row.Stok_Fisik),
      saldoAktif
    ].join('|');

    if (!Object.prototype.hasOwnProperty.call(runningCache, key)) {
      const logs = isRunningOpnameStatus_(row.Status_SO)
        ? collectPostCountOutboundLogs_(outboundRecords, row.Kode_SKU, cutoff, warehouse, kartuRecords)
        : [];
      runningCache[key] = { logs: logs, values: buildRunningOpnameValues_(row, logs, saldoAktif) };
    }

    return runningCache[key];
  }

  const sessions = {};
  source.forEach(function (entry) {
    const row = entry.record || entry;
    const rawId = normalizeText_(row.ID_SO);
    // Perintah yang dibatalkan bukan sesi aktif dan harus hilang dari rekap.
    if (!rawId || normalizeText_(row.Status_SO).toUpperCase() === 'CANCELLED') return;
    const match = rawId.match(/^(SO-[MB]-\d{8}-\d{3})(?:-\d+)?$/i);
    const sessionId = match ? match[1] : rawId.replace(/-\d+$/, '');
    const dateMatch = rawId.match(/^SO-[MB]-(\d{8})-/i);
    const jenis = /^SO-B-/i.test(rawId) ? 'BULANAN' : (/^SO-M-/i.test(rawId) ? 'MINGGUAN' : 'MINGGUAN');
    const dateRaw = normalizeText_(row.Tanggal_SO);
    const tanggal = dateMatch ? dateMatch[1].slice(0, 4) + '-' + dateMatch[1].slice(4, 6) + '-' + dateMatch[1].slice(6, 8) : dateRaw.slice(0, 10);
    const key = sessionId + '|' + warehouse;
    if (!sessions[key]) sessions[key] = { id: sessionId, tanggal: tanggal, jenis: jenis, rows: [] };
    sessions[key].rows.push(row);
  });
  const writeRows = [];
  Object.keys(sessions).forEach(function (key) {
    const session = sessions[key];
    const counted = session.rows.filter(function (row) { return normalizeText_(row.Stok_Fisik) !== ''; });
    const matched = counted.filter(function (row) { return runningData_(row).values.Selisih_Monitoring === 0; });
    const different = counted.filter(function (row) { return runningData_(row).values.Selisih_Monitoring !== 0; });
    const statuses = session.rows.map(function (row) { return normalizeText_(row.Status_SO).toUpperCase(); });
    const statusOrder = ['PENDING_APPROVAL', 'DRAFT', 'SUBMITTED', 'OPEN', 'PENDING', 'REJECTED', 'APPROVED'];
    const status = statusOrder.find(function (candidate) { return statuses.indexOf(candidate) >= 0; }) || 'APPROVED';
    const detail = session.rows.map(function (row) {
      const running = runningData_(row);
      return { idSo: normalizeText_(row.ID_SO), kodeSku: normalizeText_(row.Kode_SKU),
        namaBarang: resolveOpnameItemName_(row.Kode_SKU, row.Nama_Barang, itemNameMap),
        stokSistem: running.values.Stok_Sistem_Monitoring,
        stokSistemAwal: running.values.Stok_Sistem_Awal,
        stokFisik: normalizeText_(row.Stok_Fisik) === '' ? null : running.values.Stok_Fisik_Monitoring,
        stokFisikAwal: normalizeText_(row.Stok_Fisik) === '' ? null : running.values.Stok_Fisik_Awal,
        selisih: normalizeText_(row.Selisih) === '' ? null : running.values.Selisih_Monitoring,
        qtyPickedBerjalan: running.values.Qty_Picked_Berjalan,
        postCountTransactions: running.logs,
        status: normalizeText_(row.Status_SO).toUpperCase(), jenisSo: session.jenis,
        catatanSesi: session.jenis === 'BULANAN' ? 'SO Bulanan' : 'SO Mingguan' };
    });
    const summary = {
      ID_Sesi_SO: session.id, Entitas: warehouse, Jenis_SO: session.jenis,
      Periode_SO: session.tanggal ? session.tanggal.slice(0, 7) : '', Tanggal_SO: session.tanggal,
      Total_SKU_Dihitung: counted.length, Total_SKU_Sesuai: matched.length, Total_SKU_Selisih: different.length,
      Total_Qty_Sistem: session.rows.reduce(function (sum, row) {
        return sum + runningData_(row).values.Stok_Sistem_Monitoring;
      }, 0),
      Total_Qty_Fisik: counted.reduce(function (sum, row) {
        return sum + runningData_(row).values.Stok_Fisik_Monitoring;
      }, 0),
      Total_Selisih_Plus: counted.reduce(function (sum, row) {
        return sum + Math.max(0, runningData_(row).values.Selisih_Monitoring);
      }, 0),
      Total_Selisih_Minus: counted.reduce(function (sum, row) {
        return sum + Math.max(0, -runningData_(row).values.Selisih_Monitoring);
      }, 0),
      Akurasi_Persen: counted.length ? Math.round(matched.length * 10000 / counted.length) / 100 : 0,
      Status_Sesi: status,
      PIC_Hitung: normalizeText_(session.rows.find(function (row) { return normalizeText_(row.Approved_By); })?.Approved_By),
      Approved_By: normalizeText_(session.rows.find(function (row) { return ['APPROVED', 'REJECTED'].indexOf(normalizeText_(row.Status_SO).toUpperCase()) >= 0; })?.Approved_By),
      Updated_At: currentTimestamp_(), Detail_JSON: JSON.stringify(detail)
    };
    const existingEnt = records.rows.find(function (entry) {
      return normalizeText_(entry.record.ID_Sesi_SO) === summary.ID_Sesi_SO &&
        normalizeText_(entry.record.Entitas).toUpperCase() === warehouse;
    });
    if (existingEnt) updateRecordFields_(records, existingEnt.rowNumber, summary);
    else appendRecordToRecords_(records, summary);
    writeRows.push(summary);
  });

  // Sinkronkan Monitoring SO dengan daftar perintah SO yang masih ada:
  // buang baris rekap gudang ini yang sesinya sudah tidak ada di Stock_Opname.
  if (!sessionSummary || !sessionSummary.records) {
    const activeSessionKeys = {};
    writeRows.forEach(function (summary) {
      activeSessionKeys[normalizeText_(summary.ID_Sesi_SO) + '|' + warehouse] = true;
    });

    const staleRowNumbers = records.rows.filter(function (entry) {
      if (normalizeText_(entry.record.Entitas).toUpperCase() !== warehouse) return false;
      const key = normalizeText_(entry.record.ID_Sesi_SO) + '|' + warehouse;
      return !activeSessionKeys[key];
    }).map(function (entry) { return entry.rowNumber; });

    if (staleRowNumbers.length) deleteSheetRows_(records, staleRowNumbers);
  }

  return { warehouse: warehouse, sessions: writeRows.length };
}

/**
 * Menyelaraskan ulang Rekap_SO_Master untuk seluruh gudang operasional.
 * Dipakai route SO_REKAP_RESYNC agar dashboard dapat memulihkan rekap tanpa
 * mengubah getSoDashboardSummary yang tetap pure read-only.
 *
 * @param {Object} [ctx] Context router (disediakan untuk handler route).
 * @return {Object} Ringkasan { EPIC, GEA, errors }.
 */
function resyncRekapSoMasterAll_(ctx) {
  const session = ctx && ctx.session ? ctx.session : null;
  const targets = OPERATIONAL_WAREHOUSE_CODES.filter(function (warehouse) {
    // Pemanggilan internal/manual tanpa sesi tetap menyelaraskan semua gudang.
    if (!session) return true;

    if (typeof hasWarehouseAccess_ === 'function') {
      return hasWarehouseAccess_(session.aksesGudang, warehouse);
    }

    const access = normalizeWarehouseCode_(session.aksesGudang);
    return access === 'ALL' || access === warehouse;
  });

  if (!targets.length) {
    throw createAppError(403, 'Akses ditolak untuk gudang tersebut.');
  }

  const lock = LockService.getScriptLock();
  const summary = { EPIC: null, GEA: null, errors: [] };

  try {
    if (!lock.tryLock(15000)) {
      throw createAppError(409, 'Proses selaraskan rekap SO sedang berjalan. Coba lagi beberapa saat.');
    }

    targets.forEach(function (warehouse) {
      try {
        summary[warehouse] = syncRekapSoMaster_(warehouse, null);
      } catch (error) {
        summary[warehouse] = null;
        summary.errors.push({
          entitas: warehouse,
          message: error && error.message ? error.message : String(error)
        });
      }
    });

    return summary;
  } finally {
    try { if (lock.hasLock()) lock.releaseLock(); } catch (error) {}
  }
}

/** @param {*} value Detail_JSON mentah. @return {Array<Object>} Detail terurai. */
function parseSoDetailJson_(value) {
  try {
    const parsed = JSON.parse(normalizeText_(value) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

/**
 * Kumpulkan log pasca-hitung dari Detail_JSON seluruh sesi rekap.
 *
 * @param {Array<Object>} rows Baris Rekap_SO_Master.
 * @return {Array<Object>} Log unik terurut.
 */
function collectPostCountFromSoDetails_(rows) {
  const logs = [];
  const seen = {};

  (rows || []).forEach(function (row) {
    parseSoDetailJson_(row.Detail_JSON).forEach(function (detail) {
      (detail.postCountTransactions || []).forEach(function (log) {
        const entitas = normalizeText_(log.Entitas).toUpperCase() ||
          normalizeText_(row.Entitas).toUpperCase();
        const key = entitas + '|' + normalizeText_(log.ID_Outbound).toUpperCase() + '|' +
          normalizeText_(log.Kode_SKU).toUpperCase();
        if ((!entitas && !normalizeText_(log.ID_Outbound)) || seen[key]) return;
        seen[key] = true;
        logs.push(Object.assign({}, log, { Entitas: entitas }));
      });
    });
  });

  return sortPostCountLogs_(logs);
}

/**
 * Ringkasan Monitoring SO lintas gudang, lengkap dengan agregat log transaksi
 * outbound setelah hitung fisik SO berjalan.
 *
 * @param {Object} ctx Context router.
 * @return {{items: Array<Object>, total: number, postCountTransactions: Array<Object>}}
 */
function getSoDashboardSummary(ctx) {
  // Jalur baca murni: Rekap_SO_Master hanya dibaca, tidak disinkronkan pada
  // setiap page-load. Sinkronisasi dijalankan oleh mutasi SO yang relevan.
  const refreshed = readSheetRecords_(getMasterSpreadsheet_(), CONFIG.TABS.REKAP_SO_MASTER);
  const items = refreshed.rows.map(function (row) { return row.record; });
  const postCountTransactions = collectPostCountFromSoDetails_(items);

  return {
    items: items,
    total: items.length,
    postCountTransactions: postCountTransactions,
    postCountSummary: buildPostCountSummary_(postCountTransactions)
  };
}

/**
 * Menambahkan banyak entri Kartu_Stok sekaligus dengan ID mutasi berurutan.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang.
 * @param {Array<Object>} entries Daftar entri mutasi.
 * @return {Array<Object>} Daftar {idMutasi, saldoAkhir}.
 */
function appendKartuStokBatch_(spreadsheet, entries) {
  if (!entries || !entries.length) return [];

  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
  const datePart = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd');
  const fullPrefix = 'MUT-' + datePart + '-';
  let maxSequence = 0;

  (records.rows || []).forEach(function (row) {
    const id = normalizeText_(row.record.ID_Mutasi);
    if (id.indexOf(fullPrefix) !== 0) return;
    const suffix = parseInt(id.slice(fullPrefix.length), 10);
    if (!isNaN(suffix) && suffix > maxSequence) maxSequence = suffix;
  });

  const timestamp = currentTimestamp_();
  const prepared = entries.map(function (entry) {
    maxSequence++;
    const saldoAwal = toNumber_(entry.saldoAwal);
    const qtyMasuk = toNumber_(entry.qtyMasuk);
    const qtyKeluar = toNumber_(entry.qtyKeluar);
    const saldoAkhir = entry.saldoAkhir === undefined
      ? saldoAwal + qtyMasuk - qtyKeluar
      : toNumber_(entry.saldoAkhir);
    const idMutasi = fullPrefix + String(maxSequence).padStart(3, '0');

    return {
      idMutasi: idMutasi,
      saldoAkhir: saldoAkhir,
      record: {
        ID_Mutasi: idMutasi,
        Tanggal: normalizeText_(entry.tanggal) || timestamp,
        Kode_SKU: normalizeText_(entry.kodeSku),
        Referensi_ID: normalizeText_(entry.referensiId),
        Jenis_Transaksi: normalizeText_(entry.jenisTransaksi).toUpperCase(),
        Saldo_Awal: saldoAwal,
        Qty_Masuk: qtyMasuk,
        Qty_Keluar: qtyKeluar,
        Saldo_Akhir: saldoAkhir,
        PIC: normalizeText_(entry.pic)
      }
    };
  });

  appendRecordsBatch_(records, prepared.map(function (item) { return item.record; }));

  return prepared.map(function (item) {
    return { idMutasi: item.idMutasi, saldoAkhir: item.saldoAkhir };
  });
}

/**
 * Snapshot seluruh isi sheet (termasuk header) untuk rollback kompensasi.
 *
 * @param {Sheet} sheet Sheet sumber.
 * @return {{lastRow: number, values: Array<Array<*>>}}
 */
function snapshotSheetRows_(sheet) {
  if (!sheet) return { lastRow: 0, values: [] };

  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();

  return {
    lastRow: lastRow,
    values: lastRow > 0 && lastColumn > 0
      ? sheet.getRange(1, 1, lastRow, lastColumn).getValues()
      : []
  };
}

/**
 * Mengembalikan isi sheet ke snapshot. Baris baru yang sempat ditambahkan
 * dihapus lebih dulu agar jumlah baris kembali seperti semula.
 *
 * @param {Sheet} sheet Sheet target.
 * @param {{lastRow: number, values: Array<Array<*>>}} snapshot Snapshot.
 * @return {void}
 */
function restoreSheetRows_(sheet, snapshot) {
  if (!sheet || !snapshot) return;

  const currentLastRow = sheet.getLastRow();

  if (currentLastRow > snapshot.lastRow) {
    sheet.deleteRows(snapshot.lastRow + 1, currentLastRow - snapshot.lastRow);
  }

  if (snapshot.values.length && snapshot.values[0].length) {
    sheet
      .getRange(1, 1, snapshot.values.length, snapshot.values[0].length)
      .setValues(snapshot.values);
  }

  invalidateSheetRecordsCache_(sheet);
}

/**
 * Approve/reject seluruh item PENDING_APPROVAL dalam satu sesi SO secara
 * atomik dan batch: satu script lock, satu kali baca Stock_Opname/Stok_Gudang,
 * satu kali tulis perubahan, dan satu kali sync Rekap_SO_Master.
 *
 * @param {Object} ctx Context router.
 * @return {{entitas: string, idSesiSo: string, decision: string, processedCount: number}}
 */
function decideSoDashboardSession(ctx) {
  const warehouse = normalizeWarehouseCode_(getRequiredParam_(ctx, 'entitas'));
  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(warehouse) < 0) throw createAppError(400, 'Entitas harus EPIC atau GEA.');
  const sessionId = normalizeText_(getRequiredParam_(ctx, 'idSesiSo'));
  const decision = normalizeText_(getRequiredParam_(ctx, 'decision')).toUpperCase();
  if (decision !== 'APPROVED' && decision !== 'REJECTED') throw createAppError(400, 'Decision harus APPROVED atau REJECTED.');

  const lock = LockService.getScriptLock();

  try {
    if (!lock.tryLock(15000)) {
      throw createAppError(409, 'Transaksi stock opname lain sedang diproses. Coba lagi beberapa saat.');
    }

    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const opnameRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOCK_OPNAME);
    const opnameSnapshot = snapshotSheetRows_(opnameRecords.sheet);
    const matches = opnameRecords.rows.filter(function (entry) {
      const id = normalizeText_(entry.record.ID_SO);
      return id === sessionId || id.indexOf(sessionId + '-') === 0;
    });
    const pending = matches.filter(function (entry) {
      return normalizeText_(entry.record.Status_SO).toUpperCase() === 'PENDING_APPROVAL';
    });

    if (!pending.length) {
      throw createAppError(409, 'Sesi SO tidak memiliki item PENDING_APPROVAL.');
    }

    const timestamp = currentTimestamp_();
    const pic = getSessionPic_(ctx);
    const opnameUpdates = {};
    const stockUpdates = {};
    const newStockRecords = [];
    const kartuEntries = [];
    const results = [];

    let stockRecords = null;
    let outboundRecords = null;
    let kartuRecords = null;
    let stockSnapshot = null;
    let kartuSheet = null;
    let kartuSnapshot = null;
    const stockBySku = {};

    if (decision === 'APPROVED') {
      stockRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);
      stockSnapshot = snapshotSheetRows_(stockRecords.sheet);
      kartuSheet = spreadsheet.getSheetByName(CONFIG.TABS.KARTU_STOK);
      kartuSnapshot = kartuSheet ? snapshotSheetRows_(kartuSheet) : null;
      stockRecords.rows.forEach(function (row) {
        const key = normalizeText_(row.record.Kode_SKU).toUpperCase();
        if (!key || Object.prototype.hasOwnProperty.call(stockBySku, key)) return;
        stockBySku[key] = row;
      });
      outboundRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
      kartuRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
    }

    pending.forEach(function (entry) {
      const idSo = normalizeText_(entry.record.ID_SO);
      const kodeSku = normalizeText_(entry.record.Kode_SKU);
      const approvalFields = {
        Status_SO: decision,
        Approved_By: pic,
        Tgl_Adjustment: timestamp
      };
      let selisih = null;
      let saldoAwal = null;
      let saldoAkhir = null;
      let idMutasi = null;
      let stokFisikAwal = null;
      let stokFisikBerjalan = null;
      let qtyPickedBerjalan = 0;
      let postCountLogs = [];

      if (decision === 'APPROVED') {
        if (!kodeSku) {
          throw createAppError(400, 'Transaksi Stock Opname ' + idSo + ' tidak memiliki Kode_SKU.');
        }

        stokFisikAwal = toNumber_(entry.record.Stok_Fisik);
        if (stokFisikAwal < 0) {
          throw createAppError(400, 'Stok_Fisik pada transaksi ' + idSo + ' tidak valid.');
        }

        postCountLogs = collectPostCountOutboundLogs_(
          outboundRecords,
          kodeSku,
          resolveOpnameCountCutoff_(entry.record),
          warehouse,
          kartuRecords
        );
        qtyPickedBerjalan = sumPostCountQty_(postCountLogs);
        stokFisikBerjalan = Math.max(0, stokFisikAwal - qtyPickedBerjalan);

        const key = kodeSku.toUpperCase();
        const stockRow = stockBySku[key] || null;
        const saldoAktif = stockRow ? toNumber_(stockRow.record.Stok_Aktif) : 0;
        saldoAwal = buildRunningOpnameValues_(entry.record, postCountLogs, saldoAktif).Stok_Sistem;
        saldoAkhir = stokFisikBerjalan;
        selisih = saldoAkhir - saldoAwal;

        if (stockRow) {
          if (stockRow.rowNumber) {
            const fields = stockUpdates[stockRow.rowNumber] || {};
            fields.ID_Gudang = warehouse;
            fields.Stok_Aktif = stokFisikBerjalan;
            fields.Last_Update = timestamp;
            stockUpdates[stockRow.rowNumber] = fields;
            stockRow.record.Stok_Aktif = stokFisikBerjalan;
            stockRow.record.Last_Update = timestamp;
          } else {
            stockRow.record.Stok_Aktif = stokFisikBerjalan;
            stockRow.record.Last_Update = timestamp;
          }
        } else {
          const newRecord = {
            ID_Gudang: warehouse,
            Kode_SKU: kodeSku,
            Nama_Barang: resolveItemName_(kodeSku, ''),
            Lokasi_Rak: 'UNASSIGNED',
            Stok_Aktif: stokFisikBerjalan,
            Stok_Karantina: 0,
            Last_Update: timestamp
          };
          newStockRecords.push(newRecord);
          stockBySku[key] = { rowNumber: null, record: newRecord };
        }

        if (selisih !== 0) {
          kartuEntries.push({
            kodeSku: kodeSku,
            referensiId: idSo,
            jenisTransaksi: 'ADJUSTMENT_SO',
            saldoAwal: saldoAwal,
            qtyMasuk: selisih > 0 ? selisih : 0,
            qtyKeluar: selisih < 0 ? Math.abs(selisih) : 0,
            saldoAkhir: saldoAkhir,
            pic: pic
          });

          // HPP FIFO: selisih plus menambah layer ADJUSTMENT_SO; selisih minus
          // mengonsumsi layer FIFO tertua. Kegagalan HPP tidak mengubah stok.
          try {
            if (typeof HppService !== 'undefined' && HppService) {
              if (selisih > 0 && typeof HppService.createLayer === 'function') {
                const hppHarga = (typeof resolveInboundUnitCost_ === 'function')
                  ? resolveInboundUnitCost_({ entitas: warehouse, kodeSku: kodeSku, referensiPo: '' })
                  : 0;
                HppService.createLayer({
                  entitas: warehouse,
                  layerKey: warehouse + '|ADJUSTMENT_SO|' + idSo + '|' + kodeSku + '|AKTIF',
                  kodeSku: kodeSku,
                  tanggalMasuk: timestamp,
                  referensiId: idSo,
                  jenisSumber: 'ADJUSTMENT_SO',
                  statusStok: 'AKTIF',
                  qtyMasuk: selisih,
                  hargaHpp: hppHarga
                });
                if (typeof HppService.refresh === 'function') HppService.refresh(warehouse, kodeSku, pic);
              } else if (selisih < 0 && typeof HppService.consume === 'function') {
                HppService.consume({
                  entitas: warehouse,
                  kodeSku: kodeSku,
                  jenisTransaksi: 'ADJUSTMENT_SO',
                  referensiId: idSo,
                  qtyKeluar: Math.abs(selisih),
                  tanggal: timestamp,
                  pic: pic
                });
                if (typeof HppService.refresh === 'function') HppService.refresh(warehouse, kodeSku, pic);
              }
            }
          } catch (hppError) {
            console.warn('[SO][HPP] Gagal memproses layer ' + idSo + ': ' +
              (hppError && hppError.message ? hppError.message : String(hppError)));
          }
        }

        approvalFields.Stok_Sistem = saldoAwal;
        approvalFields.Stok_Fisik = stokFisikBerjalan;
        approvalFields.Selisih = selisih;
      }

      opnameUpdates[entry.rowNumber] = approvalFields;
      results.push({
        idSo: idSo,
        kodeSku: kodeSku,
        decision: decision,
        statusSo: decision,
        selisih: selisih,
        saldoAwal: saldoAwal,
        saldoAkhir: saldoAkhir,
        stokFisikAwal: stokFisikAwal,
        stokFisikBerjalan: stokFisikBerjalan,
        qtyPickedBerjalan: qtyPickedBerjalan,
        postCountTransactions: postCountLogs,
        idMutasi: idMutasi,
        approvedBy: pic,
        tglAdjustment: timestamp
      });
    });

    try {
      if (decision === 'APPROVED') {
        if (Object.keys(stockUpdates).length) {
          batchUpdateRecordFields_(stockRecords, stockUpdates);
        }
        if (newStockRecords.length) {
          appendRecordsBatch_(stockRecords, newStockRecords);
        }

        const kartuResults = appendKartuStokBatch_(spreadsheet, kartuEntries);
        const mutationBySo = {};

        kartuResults.forEach(function (mutation, index) {
          const entry = kartuEntries[index];
          if (entry) mutationBySo[normalizeText_(entry.referensiId)] = mutation.idMutasi;
        });

        results.forEach(function (result) {
          if (result.selisih === 0) return;
          if (mutationBySo[normalizeText_(result.idSo)]) {
            result.idMutasi = mutationBySo[normalizeText_(result.idSo)];
          }
        });
      }

      batchUpdateRecordFields_(opnameRecords, opnameUpdates);
      syncRekapSoMaster_(warehouse, null);
    } catch (error) {
      // Rollback kompensasi: jangan biarkan Stok_Gudang/Kartu_Stok berubah
      // tanpa status SO dan rekap yang konsisten bila salah satu langkah gagal.
      if (decision === 'APPROVED') {
        try { restoreSheetRows_(stockRecords && stockRecords.sheet, stockSnapshot); } catch (rollbackStockError) {}
        try { restoreSheetRows_(kartuSheet, kartuSnapshot); } catch (rollbackKartuError) {}
      }
      try { restoreSheetRows_(opnameRecords.sheet, opnameSnapshot); } catch (rollbackOpnameError) {}
      throw error;
    }

    return {
      entitas: warehouse,
      idSesiSo: sessionId,
      decision: decision,
      processedCount: results.length
    };
  } finally {
    try { if (lock.hasLock()) lock.releaseLock(); } catch (error) {}
  }
}

/**
 * Alias kompatibilitas untuk pemanggil yang memakai nama mutasi SO versi
 * terbaru. Semua alias tetap melewati jalur mutasi kanonik yang sudah
 * menyinkronkan Rekap_SO_Master.
 */
function createOpnameSession(ctx) {
  return createOpnameOrder(ctx);
}

function submitOpnameCount(ctx) {
  return syncOpnameFromAppSheet(ctx);
}

function cancelOpnameSession(payload, ctx) {
  return cancelOpnameOrder(payload, ctx);
}

const OpnameService = {
  getPendingOpname: getPendingOpname,
  getOpnameOrders: getOpnameOrders,
  approveOrRejectOpname: approveOrRejectOpname,
  createOpnameOrder: createOpnameOrder,
  createOpnameSession: createOpnameSession,
  cancelOpnameOrder: cancelOpnameOrder,
  cancelOpnameSession: cancelOpnameSession,
  syncOpnameFromAppSheet: syncOpnameFromAppSheet,
  submitOpnameCount: submitOpnameCount,
  refreshOpnameStokSistem: refreshOpnameStokSistem,
  getSoDashboardSummary: getSoDashboardSummary,
  decideSoDashboardSession: decideSoDashboardSession,
  resyncRekapSoMasterAll: resyncRekapSoMasterAll_
};
