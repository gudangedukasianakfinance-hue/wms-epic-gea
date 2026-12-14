/**
 * HppService.gs
 * ---------------------------------------------------------------------------
 * Fondasi HPP & valuasi FIFO WMS.
 *
 * Desain:
 *  - Master_HPP adalah materialized reference per (Entitas, Kode_SKU) di
 *    DB_MASTER. Tab ini tidak ditulis pada jalur baca operasional.
 *  - HPP_Layer dan HPP_Mutasi berada di spreadsheet masing-masing entitas
 *    (EPIC/GEA) agar transaksi tidak berebut lock pada DB_MASTER.
 *  - Layer FIFO adalah sumber kebenaran qty/nilai persediaan:
 *      SUM(Qty_Sisa)                 = stok aktif + karantina
 *      SUM(Qty_Sisa * Harga_HPP)     = nilai persediaan
 *
 * Tab baru hanya dibuat saat endpoint HPP dipanggil atau operasi tulis HPP
 * dijalankan. Jalur baca lama (INVENTORY_LIST/KARTU_STOK/SO_DASHBOARD_SUMMARY/
 * GET_MASTER_DATA) tidak memanggil ensure* sehingga tetap murni read-only.
 */

const HPP_CONFIG = {
  DEFAULT_LAYER_STATUS: 'AKTIF',
  DEFAULT_SOURCE: 'INBOUND',
  RESTORE_PREFIX: 'RESTORE_',
  LOCK_TIMEOUT_MS: 15000
};

/**
 * Normalisasi kode entitas EPIC/GEA.
 * @param {*} value Kode atau nama entitas.
 * @return {string} Kode entitas atau string kosong.
 */
function normalizeHppEntity_(value) {
  const text = normalizeText_(value).toUpperCase();

  if (!text) return '';
  if (text.indexOf('EPIC') !== -1) return 'EPIC';
  if (text.indexOf('GEA') !== -1) return 'GEA';

  return OPERATIONAL_WAREHOUSE_CODES.indexOf(text) !== -1 ? text : '';
}

/**
 * @param {*} value Status stok layer.
 * @return {string} AKTIF/KARANTINA.
 */
function normalizeHppLayerStatus_(value) {
  const status = normalizeText_(value).toUpperCase();
  return status === 'KARANTINA' ? 'KARANTINA' : 'AKTIF';
}

/**
 * @param {*} value Nilai boolean dari sheet/parameter.
 * @param {boolean} fallback Nilai default.
 * @return {boolean} Boolean tervalidasi.
 */
function parseHppBoolean_(value, fallback) {
  if (value === true) return true;
  if (value === false) return false;

  const text = normalizeText_(value).toUpperCase();

  if (text === 'TRUE' || text === '1' || text === 'YA' || text === 'YES') return true;
  if (text === 'FALSE' || text === '0' || text === 'TIDAK' || text === 'NO') return false;

  return fallback === undefined ? false : fallback;
}

/**
 * Pembulatan nilai uang HPP (2 desimal) agar hasil tidak menampung noise float.
 * @param {*} value Nilai mentah.
 * @return {number} Nilai terbulatkan.
 */
function roundHpp_(value) {
  return Math.round((toNumber_(value) + Number.EPSILON) * 100) / 100;
}

/**
 * Kunci idempotensi layer. Contoh:
 * EPIC|IN-20261210-001|SKU-A|AKTIF
 *
 * @param {{entitas: string, kodeSku: string, referensiId: string, jenisSumber: string, statusStok: string}} options Opsi.
 * @return {string} Layer key.
 */
function buildHppLayerKey_(options) {
  const data = options || {};
  return [
    normalizeHppEntity_(data.entitas),
    normalizeText_(data.referensiId).toUpperCase(),
    normalizeText_(data.kodeSku).toUpperCase(),
    normalizeText_(data.jenisSumber || HPP_CONFIG.DEFAULT_SOURCE).toUpperCase(),
    normalizeHppLayerStatus_(data.statusStok)
  ].join('|');
}

/**
 * Membuat tab beserta header bila belum ada. Header eksisting tidak pernah
 * ditimpa agar tidak melanggar aturan "jangan ubah header sheet".
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet target.
 * @param {string} sheetName Nama tab.
 * @param {Array<string>} headers Header exact.
 * @return {Sheet} Sheet target.
 */
function ensureHppSheet_(spreadsheet, sheetName, headers) {
  let sheet = spreadsheet.getSheetByName(sheetName);

  if (!sheet && typeof spreadsheet.insertSheet === 'function') {
    sheet = spreadsheet.insertSheet(sheetName);
  }

  if (!sheet) {
    throw createAppError(500, 'Tab ' + sheetName + ' tidak dapat dibuat.');
  }

  if (sheet.getLastRow() < 1) {
    const range = sheet.getRange(1, 1, 1, headers.length);
    range.setValues([headers]);

    if (typeof range.setFontWeight === 'function') {
      try { range.setFontWeight('bold'); } catch (error) {}
    }

    if (typeof sheet.setFrozenRows === 'function') {
      try { sheet.setFrozenRows(1); } catch (error) {}
    }

    invalidateSheetRecordsCache_(sheet);
  }

  return sheet;
}

/**
 * Pastikan tab Master_HPP tersedia di DB_MASTER.
 * @return {Sheet} Sheet Master_HPP.
 */
function ensureMasterHppSheet_() {
  return ensureHppSheet_(getMasterSpreadsheet_(), CONFIG.TABS.MASTER_HPP, MASTER_HPP_HEADERS);
}

/**
 * Pastikan HPP_Layer dan HPP_Mutasi tersedia pada spreadsheet entitas.
 *
 * @param {string} warehouse Kode EPIC/GEA.
 * @return {{spreadsheet: Spreadsheet, layerSheet: Sheet, mutasiSheet: Sheet}}
 */
function ensureHppWarehouseSheets_(warehouse) {
  const entitas = normalizeHppEntity_(warehouse);

  if (!entitas) {
    throw createAppError(400, 'Entitas HPP tidak valid: ' + (warehouse || '-'));
  }

  const spreadsheet = getWarehouseSpreadsheet_(entitas);
  const layerSheet = ensureHppSheet_(spreadsheet, CONFIG.TABS.HPP_LAYER, HPP_LAYER_HEADERS);
  const mutasiSheet = ensureHppSheet_(spreadsheet, CONFIG.TABS.HPP_MUTASI, HPP_MUTASI_HEADERS);

  return { spreadsheet: spreadsheet, layerSheet: layerSheet, mutasiSheet: mutasiSheet };
}

/**
 * @param {string} warehouse Kode EPIC/GEA.
 * @return {Object} Records HPP_Layer.
 */
function getHppLayerRecords_(warehouse) {
  const entitas = normalizeHppEntity_(warehouse);
  ensureHppWarehouseSheets_(entitas);
  return getRequiredSheetRecords_(getWarehouseSpreadsheet_(entitas), CONFIG.TABS.HPP_LAYER);
}

/**
 * @param {string} warehouse Kode EPIC/GEA.
 * @return {Object} Records HPP_Mutasi.
 */
function getHppMutasiRecords_(warehouse) {
  const entitas = normalizeHppEntity_(warehouse);
  ensureHppWarehouseSheets_(entitas);
  return getRequiredSheetRecords_(getWarehouseSpreadsheet_(entitas), CONFIG.TABS.HPP_MUTASI);
}

/**
 * @return {Object} Records Master_HPP di DB_MASTER.
 */
function getMasterHppRecords_() {
  ensureMasterHppSheet_();
  return getRequiredSheetRecords_(getMasterSpreadsheet_(), CONFIG.TABS.MASTER_HPP);
}

/**
 * @param {Object} layer Layer ternormalisasi.
 * @return {number} Ranking status (AKTIF lebih dulu).
 */
function hppStatusRank_(layer) {
  return layer.statusStok === 'KARANTINA' ? 1 : 0;
}

/**
 * Urutan FIFO: status AKTIF dulu, lalu Tanggal_Masuk ASC, lalu ID_Layer ASC.
 * @param {Object} left Layer kiri.
 * @param {Object} right Layer kanan.
 * @return {number} Hasil compare.
 */
function compareHppLayers_(left, right) {
  const statusDiff = hppStatusRank_(left) - hppStatusRank_(right);
  if (statusDiff !== 0) return statusDiff;

  if (left.tanggalMasuk !== right.tanggalMasuk) {
    return left.tanggalMasuk < right.tanggalMasuk ? -1 : 1;
  }

  if (left.idLayer !== right.idLayer) {
    return left.idLayer < right.idLayer ? -1 : 1;
  }

  return 0;
}

/**
 * Mengubah records HPP_Layer menjadi layer ternormalisasi.
 *
 * @param {Object} records Records HPP_Layer.
 * @param {string} entitas Kode entitas.
 * @return {Array<Object>} Layer.
 */
function normalizeHppLayerRows_(records, entitas) {
  const entity = normalizeHppEntity_(entitas);
  const layers = [];

  (records && records.rows ? records.rows : []).forEach(function (row) {
    const record = row.record || {};
    const rowEntity = normalizeHppEntity_(record.Entitas);

    if (rowEntity && rowEntity !== entity) return;

    const kodeSku = normalizeText_(record.Kode_SKU).toUpperCase();
    if (!kodeSku) return;

    const qtySisa = Math.max(0, toNumber_(record.Qty_Sisa));
    const hargaHpp = Math.max(0, toNumber_(record.Harga_HPP));

    layers.push({
      rowNumber: row.rowNumber,
      idLayer: normalizeText_(record.ID_Layer),
      layerKey: normalizeText_(record.Layer_Key),
      entitas: rowEntity || entity,
      kodeSku: kodeSku,
      tanggalMasuk: normalizeKartuStokTanggal_(record.Tanggal_Masuk, ''),
      referensiId: normalizeText_(record.Referensi_ID),
      jenisSumber: normalizeText_(record.Jenis_Sumber).toUpperCase(),
      statusStok: normalizeHppLayerStatus_(record.Status_Stok),
      qtyMasuk: Math.max(0, toNumber_(record.Qty_Masuk)),
      qtySisa: qtySisa,
      hargaHpp: hargaHpp,
      nilaiSisa: roundHpp_(qtySisa * hargaHpp)
    });
  });

  return layers;
}

/**
 * Agregasi layer per SKU.
 *
 * @param {Array<Object>} layers Layer ternormalisasi.
 * @return {Object} Peta { KODE_SKU: ringkasan }.
 */
function summarizeHppLayers_(layers) {
  const bySku = {};

  (layers || []).forEach(function (layer) {
    if (!layer.kodeSku) return;

    const summary = bySku[layer.kodeSku] || (bySku[layer.kodeSku] = {
      kodeSku: layer.kodeSku,
      layers: [],
      qtyAktif: 0,
      qtyKarantina: 0,
      qtyTotal: 0,
      nilaiPersediaan: 0,
      hargaFifo: 0,
      hargaRata2: 0,
      tanggalTertua: '',
      sumber: '',
      statusReview: false
    });

    summary.layers.push(layer);

    if (!summary.sumber && layer.jenisSumber) summary.sumber = layer.jenisSumber;

    if (layer.qtySisa > 0) {
      if (layer.statusStok === 'KARANTINA') summary.qtyKarantina += layer.qtySisa;
      else summary.qtyAktif += layer.qtySisa;

      summary.qtyTotal += layer.qtySisa;
      summary.nilaiPersediaan += layer.qtySisa * layer.hargaHpp;

      if (layer.hargaHpp <= 0) summary.statusReview = true;
    }
  });

  Object.keys(bySku).forEach(function (sku) {
    const summary = bySku[sku];
    const openLayers = summary.layers.filter(function (layer) {
      return layer.qtySisa > 0;
    }).sort(compareHppLayers_);

    const fifo = openLayers[0] || null;
    summary.hargaFifo = fifo ? roundHpp_(fifo.hargaHpp) : 0;
    summary.tanggalTertua = fifo ? fifo.tanggalMasuk : '';
    summary.hargaRata2 = summary.qtyTotal > 0
      ? roundHpp_(summary.nilaiPersediaan / summary.qtyTotal)
      : 0;
    summary.nilaiPersediaan = roundHpp_(summary.nilaiPersediaan);
  });

  return bySku;
}

function parseHppDateMs_(value) {
  if (!value) return -1;
  if (value instanceof Date) {
    var t = value.getTime();
    return isNaN(t) ? -1 : t;
  }
  var d = new Date(value);
  var ms = d.getTime();
  if (!isNaN(ms)) return ms;
  // try dd/mm/yyyy
  var s = String(value || '').trim();
  var m = s.match(/^(d{1,2})[/-](d{1,2})[/-](d{2,4})$/);
  if (m) {
    var y = Number(m[3]); if (y < 100) y += 2000;
    ms = new Date(y, Number(m[2]) - 1, Number(m[1])).getTime();
    return isNaN(ms) ? -1 : ms;
  }
  return -1;
}

function buildHppMasterBarangLookup_() {
  const map = {};
  let records;
  try { records = readSheetRecords_(getMasterSpreadsheet_(), CONFIG.TABS.MASTER_BARANG); } catch (e) { return map; }
  if (!records || !records.sheet) return map;
  (records.rows || []).forEach(function (row) {
    const rec = row.record || {};
    const sku = normalizeText_(rec.Kode_SKU).toUpperCase();
    if (!sku) return;
    map[sku] = {
      Kode_SKU: sku,
      Nama_Barang: normalizeText_(rec.Nama_Barang),
      Kategori: normalizeText_(rec.Kategori),
      Satuan: normalizeText_(rec.Satuan)
    };
  });
  return map;
}

function findLatestApprovedProcurementPrice_(entitas, kodeSku) {
  const entity = normalizeHppEntity_(entitas);
  const sku = normalizeText_(kodeSku).toUpperCase();
  if (!entity || !sku) return 0;
  let records;
  try { records = readSheetRecords_(getWarehouseSpreadsheet_(entity), CONFIG.TABS.PENGAJUAN_ORDER); } catch (e) { return 0; }
  if (!records || !records.sheet) return 0;

  let best = 0;
  let bestTime = -1;
  (records.rows || []).forEach(function (row) {
    const record = row.record || {};
    if (normalizeText_(record.Kode_SKU).toUpperCase() !== sku) return;
    if (normalizeText_(record.Status_Pengajuan).toUpperCase() !== 'APPROVED') return;
    const price = roundHpp_(record.Harga_Satuan);
    if (!(price > 0)) return;
    const t = parseHppDateMs_(record.Tanggal);
    if (t >= bestTime) { bestTime = t; best = price; }
  });
  if (best > 0) return best;
  // fallback to existing behavior
  return findApprovedProcurementPrice_(entity, sku, '');
}

function findLatestNonZeroLayerPrice_(layerRecords, entitas, kodeSku) {
  const entity = normalizeHppEntity_(entitas);
  const sku = normalizeText_(kodeSku).toUpperCase();
  let best = 0;
  let bestTime = -1;
  (layerRecords && layerRecords.rows ? layerRecords.rows : []).forEach(function (row) {
    const rec = row.record || {};
    if (entity && normalizeHppEntity_(rec.Entitas) !== entity) return;
    if (normalizeText_(rec.Kode_SKU).toUpperCase() !== sku) return;
    const price = roundHpp_(rec.Harga_HPP);
    if (!(price > 0)) return;
    const t = parseHppDateMs_(rec.Tanggal_Masuk);
    if (t >= bestTime) { bestTime = t; best = price; }
  });
  return best;
}

/**
 * Membentuk item Master_HPP dari data master eksisting + ringkasan layer.
 *
 * @param {string} entitas Kode entitas.
 * @param {string} kodeSku Kode SKU.
 * @param {Object|null} masterRow Record Master_HPP eksisting.
 * @param {Object|null} summary Ringkasan layer.
 * @return {Object} Item Master_HPP lengkap.
 */
function buildHppMasterItem_(entitas, kodeSku, masterRow, summary, masterLookup) {
  const master = masterRow || {};
  const agg = summary || null;
  const sku = normalizeText_(kodeSku).toUpperCase();
  const lookup = (masterLookup && masterLookup[sku]) || (masterLookup && typeof masterLookup === 'object' && !masterLookup[sku] ? null : null);
  const lookupRow = (masterLookup && masterLookup[sku]) ? masterLookup[sku] : {};
  const override = master.Harga_HPP_Override === '' || master.Harga_HPP_Override === undefined
    ? 0
    : roundHpp_(master.Harga_HPP_Override);
  const pakaiOverride = parseHppBoolean_(master.Pakai_Override, false);
  const hargaFifo = agg ? roundHpp_(agg.hargaFifo) : roundHpp_(master.Harga_HPP_FIFO);
  const hargaRata2 = agg ? roundHpp_(agg.hargaRata2) : roundHpp_(master.Harga_HPP_Rata2);
  const masterAktif = roundHpp_(master.Harga_HPP_Aktif);
  const hargaAktif = pakaiOverride
    ? override
    : (hargaFifo > 0 ? hargaFifo : masterAktif);
  const qtyAktif = agg ? roundHpp_(agg.qtyAktif) : 0;
  const qtyKarantina = agg ? roundHpp_(agg.qtyKarantina) : 0;
  const qtyTotal = qtyAktif + qtyKarantina;
  const nilaiPersediaan = agg ? roundHpp_(agg.nilaiPersediaan) : 0;
  let status = 'AKTIF';

  if (pakaiOverride) status = 'OVERRIDE';
  else if (qtyTotal > 0 && hargaFifo <= 0) status = 'PERLU_REVIEW';
  else if (master.Status) status = normalizeText_(master.Status).toUpperCase();

  return {
    Entitas: normalizeHppEntity_(entitas),
    Kode_SKU: sku,
    Nama_Barang: normalizeText_(master.Nama_Barang) || normalizeText_(lookupRow.Nama_Barang) || '',
    Kategori: normalizeText_(master.Kategori) || normalizeText_(lookupRow.Kategori) || '',
    Satuan: normalizeText_(master.Satuan) || normalizeText_(lookupRow.Satuan) || '',
    Harga_HPP_FIFO: hargaFifo,
    Harga_HPP_Rata2: hargaRata2,
    Harga_HPP_Override: override,
    Pakai_Override: pakaiOverride,
    Harga_HPP_Aktif: roundHpp_(hargaAktif),
    Qty_Layer_Aktif: qtyAktif,
    Qty_Layer_Karantina: qtyKarantina,
    Nilai_Persediaan: nilaiPersediaan,
    Metode: pakaiOverride ? 'MANUAL' : 'FIFO',
    Sumber: agg && agg.sumber ? agg.sumber : (normalizeText_(master.Sumber) || 'MANUAL'),
    Status: status,
    Berlaku_Mulai: agg && agg.tanggalTertua
      ? agg.tanggalTertua
      : (normalizeText_(master.Berlaku_Mulai) || currentDate_()),
    Updated_At: normalizeText_(master.Updated_At) || currentTimestamp_(),
    Updated_By: normalizeText_(master.Updated_By) || 'Sistem HPP',
    Catatan: normalizeText_(master.Catatan)
  };
}

/**
 * Mencari baris Master_HPP untuk (Entitas, Kode_SKU).
 *
 * @param {Object} records Records Master_HPP.
 * @param {string} entitas Kode entitas.
 * @param {string} kodeSku Kode SKU.
 * @return {Object|null} Baris pertama yang cocok.
 */
function findHppMasterRow_(records, entitas, kodeSku) {
  const entity = normalizeHppEntity_(entitas);
  const sku = normalizeText_(kodeSku).toUpperCase();
  const rows = records && records.rows ? records.rows : [];

  return rows.find(function (row) {
    return normalizeHppEntity_(row.record.Entitas) === entity
      && normalizeText_(row.record.Kode_SKU).toUpperCase() === sku;
  }) || null;
}

/**
 * Harga satuan item Pengajuan_Order yang sudah APPROVED untuk satu SKU.
 *
 * Referensi dicocokkan dengan No_Surat atau ID_Pengajuan. Nilai inilah yang
 * ditulis ke Inbound_Log->No_PO_SJ saat approval membuat rencana penerimaan.
 * Bila referensi tidak dikirim, harga approved pertama untuk SKU dipakai agar
 * inbound manual tetap mendapat acuan biaya.
 *
 * @param {string} entitas Kode EPIC/GEA.
 * @param {string} kodeSku Kode SKU.
 * @param {string} [referensiPo] No_Surat/ID_Pengajuan pada No_PO_SJ.
 * @return {number} Harga satuan approved (0 bila tidak ditemukan).
 */
function findApprovedProcurementPrice_(entitas, kodeSku, referensiPo) {
  const entity = normalizeHppEntity_(entitas);
  const sku = normalizeText_(kodeSku).toUpperCase();
  const reference = normalizeText_(referensiPo).toUpperCase();

  if (!entity || !sku) return 0;

  let records;

  try {
    records = readSheetRecords_(getWarehouseSpreadsheet_(entity), CONFIG.TABS.PENGAJUAN_ORDER);
  } catch (error) {
    return 0;
  }

  if (!records || !records.sheet) return 0;

  let fallback = 0;

  for (let index = 0; index < (records.rows || []).length; index++) {
    const record = records.rows[index].record || {};

    if (normalizeText_(record.Kode_SKU).toUpperCase() !== sku) continue;
    if (normalizeText_(record.Status_Pengajuan).toUpperCase() !== 'APPROVED') continue;

    const price = roundHpp_(record.Harga_Satuan);

    if (!(price > 0)) continue;

    if (!reference) {
      if (!(fallback > 0)) fallback = price;
      continue;
    }

    const noSurat = normalizeText_(record.No_Surat).toUpperCase();
    const idPengajuan = normalizeText_(record.ID_Pengajuan).toUpperCase();

    if (noSurat === reference || idPengajuan === reference) return price;
  }

  return fallback;
}

/**
 * Menentukan harga satuan masuk untuk satu SKU.
 *
 * Prioritas:
 *  1. hargaInput eksplisit dari pemanggil (mis. QC/putaway mengirim harga).
 *  2. Harga_Satuan item Pengajuan_Order APPROVED (No_Surat/ID_Pengajuan).
 *  3. Harga_HPP_Aktif pada Master_HPP (termasuk override).
 *  4. 0 -> layer tetap dibuat dan Master_HPP berstatus PERLU_REVIEW.
 *
 * @param {{entitas?: string, warehouse?: string, kodeSku: string, referensiPo?: string, hargaInput?: *}} options Opsi.
 * @return {number} Harga satuan HPP (>= 0).
 */
function resolveInboundUnitCost_(options) {
  const data = options || {};
  const entitas = normalizeHppEntity_(data.entitas || data.warehouse);
  const kodeSku = normalizeText_(data.kodeSku).toUpperCase();
  const hargaInput = roundHpp_(data.hargaInput);

  if (hargaInput > 0) return hargaInput;
  if (!entitas || !kodeSku) return 0;

  const procurementPrice = findApprovedProcurementPrice_(entitas, kodeSku, data.referensiPo);

  if (procurementPrice > 0) return procurementPrice;

  const masterRecords = getMasterHppRecords_();
  const masterRow = findHppMasterRow_(masterRecords, entitas, kodeSku);

  if (masterRow) {
    const master = masterRow.record || {};
    const pakaiOverride = parseHppBoolean_(master.Pakai_Override, false);
    const override = roundHpp_(master.Harga_HPP_Override);

    if (pakaiOverride && override > 0) return override;

    const aktif = roundHpp_(master.Harga_HPP_Aktif);

    if (aktif > 0) return aktif;
  }

  return 0;
}

/**
 * Membuat layer baru secara idempoten berdasarkan Layer_Key.
 *
 * Pemanggil transaksi (Inbound/Transfer/SO) wajib sudah memegang ScriptLock.
 *
 * @param {{entitas: string, layerKey?: string, kodeSku: string, tanggalMasuk?: *, referensiId?: string, jenisSumber?: string, statusStok?: string, qtyMasuk: *, hargaHpp: *, records?: Object}} options Opsi layer.
 * @return {{created: boolean, existed: boolean, layer: Object|null}} Hasil.
 */
function createInboundLayer_(options) {
  const data = options || {};
  const entitas = normalizeHppEntity_(data.entitas || data.warehouse);
  const kodeSku = normalizeText_(data.kodeSku).toUpperCase();
  const qtyMasuk = Math.max(0, toNumber_(data.qtyMasuk));
  const hargaHpp = toNumber_(data.hargaHpp);

  if (!entitas) throw createAppError(400, 'Entitas HPP tidak valid.');
  if (!kodeSku) throw createAppError(400, 'Parameter kodeSku wajib diisi.');
  if (hargaHpp < 0) throw createAppError(400, 'Harga HPP tidak boleh negatif.');

  if (qtyMasuk <= 0) {
    return { created: false, existed: false, layer: null };
  }

  const records = data.records || getHppLayerRecords_(entitas);
  const layerKey = normalizeText_(data.layerKey) || buildHppLayerKey_({
    entitas: entitas,
    kodeSku: kodeSku,
    referensiId: data.referensiId || '',
    jenisSumber: data.jenisSumber || HPP_CONFIG.DEFAULT_SOURCE,
    statusStok: data.statusStok || HPP_CONFIG.DEFAULT_LAYER_STATUS
  });

  const existing = (records.rows || []).find(function (row) {
    return normalizeText_(row.record.Layer_Key) === layerKey;
  });

  if (existing) {
    return {
      created: false,
      existed: true,
      layer: Object.assign({}, existing.record, { rowNumber: existing.rowNumber })
    };
  }

  const now = currentTimestamp_();
  const record = {
    ID_Layer: generateSequenceId_(records, 'ID_Layer', 'LYR'),
    Layer_Key: layerKey,
    Entitas: entitas,
    Kode_SKU: kodeSku,
    Tanggal_Masuk: normalizeKartuStokTanggal_(data.tanggalMasuk, now),
    Referensi_ID: normalizeText_(data.referensiId),
    Jenis_Sumber: normalizeText_(data.jenisSumber || HPP_CONFIG.DEFAULT_SOURCE).toUpperCase(),
    Status_Stok: normalizeHppLayerStatus_(data.statusStok),
    Qty_Masuk: qtyMasuk,
    Qty_Sisa: qtyMasuk,
    Harga_HPP: roundHpp_(hargaHpp),
    Nilai_Sisa: roundHpp_(qtyMasuk * hargaHpp),
    Updated_At: now
  };

  // Mode defer: record ditampung dulu agar pemanggil bisa menulis seluruh layer
  // baru dalam satu appendRecordsBatch_ (initOpeningHpp_). Record tetap masuk
  // records.rows supaya generateSequenceId_ dan dedup Layer_Key akurat, lalu
  // placeholder-nya dibuang sebelum batch write.
  if (data.deferWrite && Array.isArray(data.pendingRecords)) {
    data.pendingRecords.push(record);
    if (records.rows) {
      records.rows.push({ rowNumber: 0, record: record, pendingWrite: true });
    }
    return { created: true, existed: false, layer: record };
  }

  appendRecordToRecords_(records, record);

  // Pertahankan cache records dalam satu request agar ID berikutnya unik.
  if (records.rows) {
    records.rows.push({
      rowNumber: records.sheet.getLastRow(),
      record: record
    });
  }

  return { created: true, existed: false, layer: record };
}

/**
 * Mengonsumsi layer FIFO secara idempoten.
 *
 * Idempotensi memakai (Entitas, Referensi_ID, Kode_SKU, Jenis_Transaksi) di
 * HPP_Mutasi. Pemanggil wajib sudah memegang ScriptLock.
 *
 * @param {{entitas: string, kodeSku: string, jenisTransaksi: string, referensiId: string, qtyKeluar: *, tanggal?: *, pic?: string}} options Opsi konsumsi.
 * @return {{qtyConsumed: number, totalNilai: number, unitPriceFifo: number, details: Array<Object>, qtyShortfall: number, idempotent: boolean}} Hasil.
 */
function consumeFifoLayers_(options) {
  const data = options || {};
  const entitas = normalizeHppEntity_(data.entitas || data.warehouse);
  const kodeSku = normalizeText_(data.kodeSku).toUpperCase();
  const jenisTransaksi = normalizeText_(data.jenisTransaksi).toUpperCase() || 'OUTBOUND';
  const referensiId = normalizeText_(data.referensiId);
  const qtyKeluar = Math.max(0, toNumber_(data.qtyKeluar));

  if (!entitas) throw createAppError(400, 'Entitas HPP tidak valid.');
  if (!kodeSku) throw createAppError(400, 'Parameter kodeSku wajib diisi.');
  if (!referensiId) throw createAppError(400, 'Parameter referensiId wajib diisi.');

  if (qtyKeluar <= 0) {
    return {
      qtyConsumed: 0, totalNilai: 0, unitPriceFifo: 0,
      details: [], qtyShortfall: 0, idempotent: false
    };
  }

  const layerRecords = getHppLayerRecords_(entitas);
  const mutasiRecords = getHppMutasiRecords_(entitas);

  const existing = (mutasiRecords.rows || []).find(function (row) {
    return normalizeHppEntity_(row.record.Entitas) === entitas
      && normalizeText_(row.record.Referensi_ID) === referensiId
      && normalizeText_(row.record.Kode_SKU).toUpperCase() === kodeSku
      && normalizeText_(row.record.Jenis_Transaksi).toUpperCase() === jenisTransaksi;
  });

  if (existing) {
    const details = parseHppDetailJson_(existing.record.Detail_Layer_JSON);
    return {
      qtyConsumed: toNumber_(existing.record.Qty),
      totalNilai: roundHpp_(existing.record.Total_Nilai),
      unitPriceFifo: toNumber_(existing.record.Qty) > 0
        ? roundHpp_(toNumber_(existing.record.Total_Nilai) / toNumber_(existing.record.Qty))
        : 0,
      details: details,
      qtyShortfall: 0,
      idempotent: true
    };
  }

  const layers = normalizeHppLayerRows_(layerRecords, entitas).filter(function (layer) {
    return layer.kodeSku === kodeSku && layer.qtySisa > 0;
  }).sort(compareHppLayers_);

  let remaining = qtyKeluar;
  let totalNilai = 0;
  let qtyConsumed = 0;
  const details = [];
  const updates = {};

  layers.forEach(function (layer) {
    if (remaining <= 0) return;

    const take = Math.min(layer.qtySisa, remaining);
    if (take <= 0) return;

    const nextQty = Math.max(0, layer.qtySisa - take);
    const nextValue = roundHpp_(nextQty * layer.hargaHpp);

    updates[layer.rowNumber] = {
      Qty_Sisa: nextQty,
      Nilai_Sisa: nextValue,
      Updated_At: currentTimestamp_()
    };

    details.push({
      idLayer: layer.idLayer,
      kodeSku: layer.kodeSku,
      qty: take,
      hargaHpp: layer.hargaHpp,
      statusStok: layer.statusStok
    });

    qtyConsumed += take;
    totalNilai += take * layer.hargaHpp;
    remaining -= take;
  });

  if (qtyConsumed > 0) {
    batchUpdateRecordFields_(layerRecords, updates);

    const now = currentTimestamp_();
    appendRecordToRecords_(mutasiRecords, {
      ID_HPP_Mutasi: generateSequenceId_(mutasiRecords, 'ID_HPP_Mutasi', 'HPM'),
      Tanggal: normalizeKartuStokTanggal_(data.tanggal, now),
      Entitas: entitas,
      Kode_SKU: kodeSku,
      Jenis_Transaksi: jenisTransaksi,
      Referensi_ID: referensiId,
      Qty: qtyConsumed,
      Total_Nilai: roundHpp_(totalNilai),
      Detail_Layer_JSON: JSON.stringify(details),
      PIC: normalizeText_(data.pic) || 'Sistem HPP'
    });

    if (mutasiRecords.rows) {
      mutasiRecords.rows.push({
        rowNumber: mutasiRecords.sheet.getLastRow(),
        record: {}
      });
    }
  }

  return {
    qtyConsumed: qtyConsumed,
    totalNilai: roundHpp_(totalNilai),
    unitPriceFifo: qtyConsumed > 0 ? roundHpp_(totalNilai / qtyConsumed) : 0,
    details: details,
    qtyShortfall: remaining,
    idempotent: false
  };
}

/**
 * @param {*} raw JSON detail layer.
 * @return {Array<Object>} Detail tervalidasi.
 */
function parseHppDetailJson_(raw) {
  if (Array.isArray(raw)) return raw;
  const text = normalizeText_(raw);
  if (!text) return [];

  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

/**
 * Mengembalikan Qty_Sisa ke layer asal dari Detail_Layer_JSON.
 *
 * @param {{entitas: string, kodeSku: string, referensiId: string, jenisTransaksiAsal: string, pic?: string}} options Opsi restore.
 * @return {{restored: boolean, qtyRestored: number, idempotent: boolean}} Hasil.
 */
function restoreFifoLayers_(options) {
  const data = options || {};
  const entitas = normalizeHppEntity_(data.entitas || data.warehouse);
  const kodeSku = normalizeText_(data.kodeSku).toUpperCase();
  const referensiId = normalizeText_(data.referensiId);
  const asal = normalizeText_(data.jenisTransaksiAsal).toUpperCase() || 'OUTBOUND';
  const restoreType = HPP_CONFIG.RESTORE_PREFIX + asal;

  if (!entitas) throw createAppError(400, 'Entitas HPP tidak valid.');
  if (!kodeSku) throw createAppError(400, 'Parameter kodeSku wajib diisi.');
  if (!referensiId) throw createAppError(400, 'Parameter referensiId wajib diisi.');

  const mutasiRecords = getHppMutasiRecords_(entitas);
  const existingRestore = (mutasiRecords.rows || []).find(function (row) {
    return normalizeHppEntity_(row.record.Entitas) === entitas
      && normalizeText_(row.record.Referensi_ID) === referensiId
      && normalizeText_(row.record.Kode_SKU).toUpperCase() === kodeSku
      && normalizeText_(row.record.Jenis_Transaksi).toUpperCase() === restoreType;
  });

  if (existingRestore) {
    return {
      restored: true,
      qtyRestored: toNumber_(existingRestore.record.Qty),
      idempotent: true
    };
  }

  const source = (mutasiRecords.rows || []).find(function (row) {
    return normalizeHppEntity_(row.record.Entitas) === entitas
      && normalizeText_(row.record.Referensi_ID) === referensiId
      && normalizeText_(row.record.Kode_SKU).toUpperCase() === kodeSku
      && normalizeText_(row.record.Jenis_Transaksi).toUpperCase() === asal;
  });

  if (!source) {
    throw createAppError(404, 'Mutasi HPP asal tidak ditemukan untuk restore.');
  }

  const details = parseHppDetailJson_(source.record.Detail_Layer_JSON);
  const layerRecords = getHppLayerRecords_(entitas);
  const layers = normalizeHppLayerRows_(layerRecords, entitas);
  const byId = {};

  layers.forEach(function (layer) {
    byId[layer.idLayer] = layer;
  });

  const updates = {};
  const restoredDetails = [];
  let qtyRestored = 0;

  details.forEach(function (detail) {
    const idLayer = normalizeText_(detail.idLayer || detail.ID_Layer);
    const qty = Math.max(0, toNumber_(detail.qty || detail.Qty));

    if (!idLayer || qty <= 0) return;

    const layer = byId[idLayer];

    if (!layer) return;

    const nextQty = layer.qtySisa + qty;
    updates[layer.rowNumber] = {
      Qty_Sisa: nextQty,
      Nilai_Sisa: roundHpp_(nextQty * layer.hargaHpp),
      Updated_At: currentTimestamp_()
    };

    restoredDetails.push({
      idLayer: idLayer,
      kodeSku: kodeSku,
      qty: qty,
      hargaHpp: layer.hargaHpp,
      statusStok: layer.statusStok
    });
    qtyRestored += qty;
  });

  if (qtyRestored > 0) {
    batchUpdateRecordFields_(layerRecords, updates);

    appendRecordToRecords_(mutasiRecords, {
      ID_HPP_Mutasi: generateSequenceId_(mutasiRecords, 'ID_HPP_Mutasi', 'HPM'),
      Tanggal: currentTimestamp_(),
      Entitas: entitas,
      Kode_SKU: kodeSku,
      Jenis_Transaksi: restoreType,
      Referensi_ID: referensiId,
      Qty: qtyRestored,
      Total_Nilai: roundHpp_(restoredDetails.reduce(function (total, item) {
        return total + (item.qty * item.hargaHpp);
      }, 0)),
      Detail_Layer_JSON: JSON.stringify(restoredDetails),
      PIC: normalizeText_(data.pic) || 'Sistem HPP'
    });
  }

  return { restored: qtyRestored > 0, qtyRestored: qtyRestored, idempotent: false };
}

/**
 * Menghitung ulang Master_HPP dari HPP_Layer entitas.
 *
 * @param {string} entitas Kode EPIC/GEA.
 * @param {string} [kodeSkuFilter] Filter satu SKU.
 * @param {string} [updatedBy] Nama pelaku.
 * @return {{entitas: string, updated: number, inserted: number, total: number}} Ringkasan.
 */
function refreshMasterHpp_(entitas, kodeSkuFilter, updatedBy) {
  const entity = normalizeHppEntity_(entitas);

  if (!entity) throw createAppError(400, 'Entitas HPP tidak valid.');

  const filter = normalizeText_(kodeSkuFilter).toUpperCase();
  const layerRecords = getHppLayerRecords_(entity);
  const summaryBySku = summarizeHppLayers_(normalizeHppLayerRows_(layerRecords, entity));
  const masterRecords = getMasterHppRecords_();
  const masterBarangLookup = buildHppMasterBarangLookup_();
  const now = currentTimestamp_();
  const actor = normalizeText_(updatedBy) || 'Sistem HPP';

  const existingByKey = {};
  (masterRecords.rows || []).forEach(function (row) {
    const rowEntity = normalizeHppEntity_(row.record.Entitas);
    if (rowEntity !== entity) return;
    const sku = normalizeText_(row.record.Kode_SKU).toUpperCase();
    if (!sku || existingByKey[sku]) return;
    existingByKey[sku] = row;
  });

  const keys = {};
  Object.keys(summaryBySku).forEach(function (sku) { keys[sku] = true; });
  Object.keys(existingByKey).forEach(function (sku) { keys[sku] = true; });

  let updated = 0;
  let inserted = 0;
  const skuList = Object.keys(keys).filter(function (sku) {
    return !filter || sku === filter;
  }).sort();
  const updatesByRow = {};
  const newItems = [];

  skuList.forEach(function (sku) {
    const existing = existingByKey[sku] || null;
    const item = buildHppMasterItem_(entity, sku, existing ? existing.record : null, summaryBySku[sku] || null, masterBarangLookup);

    item.Updated_At = now;
    item.Updated_By = actor;

    if (existing) {
      const fields = {};
      MASTER_HPP_HEADERS.forEach(function (header) {
        if (header === 'Entitas' || header === 'Kode_SKU') return;
        fields[header] = item[header];
      });
      updatesByRow[existing.rowNumber] = fields;
      updated++;
      return;
    }

    newItems.push(item);
    inserted++;
  });

  // Satu setValues untuk seluruh baris lama, satu setValues untuk baris baru.
  if (Object.keys(updatesByRow).length) {
    batchUpdateRecordFields_(masterRecords, updatesByRow);
  }
  if (newItems.length) {
    appendRecordsBatch_(masterRecords, newItems);
  }

  return { entitas: entity, updated: updated, inserted: inserted, total: updated + inserted };
}

/**
 * Lookup HPP satu SKU untuk auto-fill harga pengajuan.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan HPP.
 */
function lookupHpp_(ctx) {
  const entitas = normalizeHppEntity_(resolveWarehouse_(ctx));
  const kodeSku = normalizeText_(getRequiredParam_(ctx, 'kodeSku')).toUpperCase();
  const layerRecords = getHppLayerRecords_(entitas);
  const summary = summarizeHppLayers_(normalizeHppLayerRows_(layerRecords, entitas))[kodeSku] || null;
  const masterRecords = getMasterHppRecords_();
  const masterRow = findHppMasterRow_(masterRecords, entitas, kodeSku);
  const masterBarangLookup = buildHppMasterBarangLookup_();
  const item = buildHppMasterItem_(entitas, kodeSku, masterRow ? masterRow.record : null, summary, masterBarangLookup);

  return {
    entitas: entitas,
    kodeSku: kodeSku,
    hargaHppAktif: item.Harga_HPP_Aktif,
    hargaHppFifo: item.Harga_HPP_FIFO,
    hargaHppRata2: item.Harga_HPP_Rata2,
    hargaHppOverride: item.Harga_HPP_Override,
    pakaiOverride: item.Pakai_Override,
    berlakuMulai: item.Berlaku_Mulai,
    sumber: item.Sumber,
    status: item.Status,
    qtyLayerAktif: item.Qty_Layer_Aktif,
    qtyLayerKarantina: item.Qty_Layer_Karantina,
    nilaiPersediaan: item.Nilai_Persediaan
  };
}

/**
 * Daftar HPP per entitas.
 *
 * @param {Object} ctx Context router.
 * @return {{entitas: string, items: Array<Object>, total: number, generatedAt: string}} Daftar.
 */
function listHpp_(ctx) {
  const entitas = normalizeHppEntity_(resolveWarehouse_(ctx));
  const layerRecords = getHppLayerRecords_(entitas);
  const summaryBySku = summarizeHppLayers_(normalizeHppLayerRows_(layerRecords, entitas));
  const masterRecords = getMasterHppRecords_();
  const masterBarangLookup = buildHppMasterBarangLookup_();
  const masterBySku = {};
  const skuFilter = normalizeText_(getOptionalParam_(ctx, 'kodeSku')).toUpperCase();

  (masterRecords.rows || []).forEach(function (row) {
    if (normalizeHppEntity_(row.record.Entitas) !== entitas) return;
    const sku = normalizeText_(row.record.Kode_SKU).toUpperCase();
    if (!sku || masterBySku[sku]) return;
    masterBySku[sku] = row.record;
  });

  const keys = {};
  Object.keys(masterBySku).forEach(function (sku) { keys[sku] = true; });
  Object.keys(summaryBySku).forEach(function (sku) { keys[sku] = true; });

  const items = Object.keys(keys).filter(function (sku) {
    return !skuFilter || sku === skuFilter;
  }).sort().map(function (sku) {
    return buildHppMasterItem_(entitas, sku, masterBySku[sku] || null, summaryBySku[sku] || null, masterBarangLookup);
  });

  return {
    entitas: entitas,
    items: items,
    total: items.length,
    generatedAt: currentTimestamp_()
  };
}

/**
 * Menjalankan callback di dalam ScriptLock.
 *
 * @param {Function} callback Fungsi yang dijalankan.
 * @return {*} Hasil callback.
 */
function withHppLock_(callback) {
  const lock = LockService.getScriptLock();

  if (!lock.tryLock(HPP_CONFIG.LOCK_TIMEOUT_MS)) {
    throw createAppError(409, 'Transaksi HPP lain sedang diproses. Coba lagi beberapa saat.');
  }

  try {
    return callback();
  } finally {
    try { if (lock.hasLock()) lock.releaseLock(); } catch (error) {}
  }
}

/**
 * Upsert HPP manual/override.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Item yang disimpan.
 */
function upsertHpp_(ctx) {
  const entitas = normalizeHppEntity_(resolveWarehouse_(ctx));
  const kodeSku = normalizeText_(getRequiredParam_(ctx, 'kodeSku')).toUpperCase();
  let hargaRaw = getOptionalParam_(ctx, 'hargaHpp');

  if (normalizeText_(hargaRaw) === '') hargaRaw = getOptionalParam_(ctx, 'hargaHppOverride');
  if (normalizeText_(hargaRaw) === '') hargaRaw = getOptionalParam_(ctx, 'hargaHppAktif');
  if (normalizeText_(hargaRaw) === '') hargaRaw = getOptionalParam_(ctx, 'harga');

  if (normalizeText_(hargaRaw) === '') {
    throw createAppError(400, 'Parameter hargaHpp wajib diisi.');
  }

  const harga = toNumber_(hargaRaw);

  if (harga < 0) throw createAppError(400, 'Harga HPP tidak boleh negatif.');

  const pakaiOverrideRaw = getOptionalParam_(ctx, 'pakaiOverride');
  const pakaiOverride = normalizeText_(pakaiOverrideRaw) === ''
    ? true
    : parseHppBoolean_(pakaiOverrideRaw, true);
  const updateOpening = parseHppBoolean_(getOptionalParam_(ctx, 'updateOpeningLayer'), false);
  const catatan = normalizeText_(getOptionalParam_(ctx, 'catatan'));
  const actor = getSessionPic_(ctx);

  return withHppLock_(function () {
    const masterRecords = getMasterHppRecords_();
    const layerRecords = getHppLayerRecords_(entitas);
    const now = currentTimestamp_();

    if (updateOpening) {
      const layers = normalizeHppLayerRows_(layerRecords, entitas);
      const updates = {};

      layers.forEach(function (layer) {
        if (layer.kodeSku !== kodeSku) return;
        if (layer.jenisSumber !== 'OPENING') return;

        updates[layer.rowNumber] = {
          Harga_HPP: roundHpp_(harga),
          Nilai_Sisa: roundHpp_(layer.qtySisa * harga),
          Updated_At: now
        };
      });

      batchUpdateRecordFields_(layerRecords, updates);
    }

    const existing = findHppMasterRow_(masterRecords, entitas, kodeSku);
    const summary = summarizeHppLayers_(normalizeHppLayerRows_(layerRecords, entitas))[kodeSku] || null;
    const masterBarangLookup = buildHppMasterBarangLookup_();
    const item = buildHppMasterItem_(entitas, kodeSku, existing ? existing.record : null, summary, masterBarangLookup);

    item.Harga_HPP_Override = roundHpp_(harga);
    item.Pakai_Override = pakaiOverride;
    item.Harga_HPP_Aktif = pakaiOverride
      ? roundHpp_(harga)
      : roundHpp_(item.Harga_HPP_FIFO > 0 ? item.Harga_HPP_FIFO : harga);
    item.Metode = pakaiOverride ? 'MANUAL' : 'FIFO';
    item.Sumber = 'MANUAL';
    item.Status = pakaiOverride ? 'OVERRIDE' : (item.Status || 'AKTIF');
    item.Updated_At = now;
    item.Updated_By = actor;
    item.Catatan = catatan || item.Catatan;

    if (existing) {
      const fields = {};
      MASTER_HPP_HEADERS.forEach(function (header) {
        if (header === 'Entitas' || header === 'Kode_SKU') return;
        fields[header] = item[header];
      });
      updateRecordFields_(masterRecords, existing.rowNumber, fields);
    } else {
      appendRecordToRecords_(masterRecords, item);
    }

    return {
      entitas: entitas,
      kodeSku: kodeSku,
      updated: true,
      item: item,
      openingLayersUpdated: updateOpening
    };
  });
}

/**
 * Mengurai input harga opening dari parameter items.
 *
 * Format yang didukung:
 *  - [{ kodeSku, hargaHpp, hargaHppKarantina? }]
 *  - { "SKU-A": 10000, "SKU-B": { hargaHpp: 20000 } }
 *
 * @param {*} value Nilai parameter items.
 * @return {Object} Peta harga per SKU.
 */
function parseHppOpeningItems_(value) {
  let source = value;

  if (typeof source === 'string') {
    const text = normalizeText_(source);
    if (!text) return {};

    try {
      source = JSON.parse(text);
    } catch (error) {
      throw createAppError(400, 'Parameter items bukan JSON yang valid.');
    }
  }

  const map = {};

  if (Array.isArray(source)) {
    source.forEach(function (item) {
      if (!item || typeof item !== 'object') return;
      const sku = normalizeText_(item.kodeSku || item.Kode_SKU || item.sku).toUpperCase();
      if (!sku) return;
      map[sku] = {
        hargaHpp: toNumber_(item.hargaHpp !== undefined ? item.hargaHpp : item.harga),
        hargaHppKarantina: item.hargaHppKarantina === undefined
          ? null
          : toNumber_(item.hargaHppKarantina)
      };
    });
    return map;
  }

  if (source && typeof source === 'object') {
    Object.keys(source).forEach(function (key) {
      const sku = normalizeText_(key).toUpperCase();
      const item = source[key];

      if (!sku) return;

      if (item && typeof item === 'object') {
        map[sku] = {
          hargaHpp: toNumber_(item.hargaHpp !== undefined ? item.hargaHpp : item.harga),
          hargaHppKarantina: item.hargaHppKarantina === undefined
            ? null
            : toNumber_(item.hargaHppKarantina)
        };
      } else {
        map[sku] = { hargaHpp: toNumber_(item), hargaHppKarantina: null };
      }
    });
  }

  return map;
}

/**
 * Menentukan harga opening untuk satu SKU/status.
 *
 * @param {Object} priceMap Peta harga input.
 * @param {Object} masterBySku Peta Master_HPP per SKU.
 * @param {string} kodeSku Kode SKU.
 * @param {string} statusStok AKTIF/KARANTINA.
 * @return {number} Harga HPP.
 */
function resolveHppOpeningPrice_(priceMap, masterBySku, kodeSku, statusStok) {
  const input = priceMap[kodeSku] || null;

  if (input) {
    if (statusStok === 'KARANTINA' && input.hargaHppKarantina !== null) {
      return Math.max(0, roundHpp_(input.hargaHppKarantina));
    }

    if (input.hargaHpp > 0) return roundHpp_(input.hargaHpp);
  }

  const master = masterBySku[kodeSku] || null;

  if (master) {
    const pakai = parseHppBoolean_(master.Pakai_Override, false);
    const override = toNumber_(master.Harga_HPP_Override);
    const aktif = toNumber_(master.Harga_HPP_Aktif);

    if (pakai && override > 0) return roundHpp_(override);
    if (aktif > 0) return roundHpp_(aktif);
  }

  return 0;
}

/**
 * Opening balance cutover dari Stok_Gudang saat ini.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan proses.
 */
function initOpeningHpp_(ctx) {
  const entitas = normalizeHppEntity_(resolveWarehouse_(ctx));
  const priceMap = parseHppOpeningItems_(getOptionalParam_(ctx, 'items'));
  const tanggal = getOptionalParam_(ctx, 'tanggal');
  const actor = getSessionPic_(ctx);

  return withHppLock_(function () {
    ensureHppWarehouseSheets_(entitas);
    ensureMasterHppSheet_();

    const spreadsheet = getWarehouseSpreadsheet_(entitas);
    const stockRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);
    const layerRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.HPP_LAYER);
    const masterRecords = getMasterHppRecords_();
    const masterBarangLookup = buildHppMasterBarangLookup_();
    const masterBySku = {};

    (masterRecords.rows || []).forEach(function (row) {
      if (normalizeHppEntity_(row.record.Entitas) !== entitas) return;
      const sku = normalizeText_(row.record.Kode_SKU).toUpperCase();
      if (sku) masterBySku[sku] = row.record;
    });

    let created = 0;
    let skipped = 0;
    let updatedZeroLayers = 0;
    const items = [];
    const pendingLayers = [];
    const zeroLayerUpdates = {};

    (stockRecords.rows || []).forEach(function (row) {
      const record = row.record || {};
      const kodeSku = normalizeText_(record.Kode_SKU).toUpperCase();
      if (!kodeSku) return;

      const qtyAktif = Math.max(0, toNumber_(record.Stok_Aktif));
      const qtyKarantina = Math.max(0, toNumber_(record.Stok_Karantina));
      if (qtyAktif <= 0 && qtyKarantina <= 0) return;

      // seed nama/kategori/satuan dari stok gudang bila master belum punya
      const masterLookupRow = masterBarangLookup[kodeSku] || (masterBarangLookup[kodeSku] = {});
      if (!normalizeText_(masterLookupRow.Nama_Barang)) masterLookupRow.Nama_Barang = normalizeText_(record.Nama_Barang);
      if (!normalizeText_(masterLookupRow.Kategori)) masterLookupRow.Kategori = normalizeText_(record.Kategori);
      if (!normalizeText_(masterLookupRow.Satuan)) masterLookupRow.Satuan = normalizeText_(record.Satuan);

      const statuses = [
        { status: 'AKTIF', qty: qtyAktif },
        { status: 'KARANTINA', qty: qtyKarantina }
      ];

      statuses.forEach(function (entry) {
        if (entry.qty <= 0) return;

        let price = resolveHppOpeningPrice_(priceMap, masterBySku, kodeSku, entry.status);
        if (!(price > 0)) price = roundHpp_(findLatestApprovedProcurementPrice_(entitas, kodeSku));
        if (!(price > 0)) price = roundHpp_(findLatestNonZeroLayerPrice_(layerRecords, entitas, kodeSku));
        if (price < 0) price = 0;

        const layerKey = 'OPENING|' + entitas + '|' + kodeSku + '|' + entry.status;
        const result = createInboundLayer_({
          entitas: entitas,
          layerKey: layerKey,
          kodeSku: kodeSku,
          tanggalMasuk: tanggal,
          referensiId: 'OPENING',
          jenisSumber: 'OPENING',
          statusStok: entry.status,
          qtyMasuk: entry.qty,
          hargaHpp: price,
          records: layerRecords,
          deferWrite: true,
          pendingRecords: pendingLayers
        });

        // Jika layer OPENING sudah ada tapi masih 0 dan sekarang ada harga otomatis, update.
        if (!result.created && result.existed && price > 0 && result.layer && result.layer.rowNumber) {
          const existingHarga = roundHpp_(result.layer.Harga_HPP);
          if (!(existingHarga > 0)) {
            const qtySisa = Math.max(0, toNumber_(result.layer.Qty_Sisa));
            zeroLayerUpdates[result.layer.rowNumber] = {
              Harga_HPP: roundHpp_(price),
              Nilai_Sisa: roundHpp_(qtySisa * price),
              Updated_At: currentTimestamp_()
            };
            // keep in-memory record consistent for subsequent lookups
            result.layer.Harga_HPP = roundHpp_(price);
            result.layer.Nilai_Sisa = roundHpp_(qtySisa * price);
            updatedZeroLayers++;
          }
        }

        if (result.created) created++;
        else skipped++;

        items.push({
          kodeSku: kodeSku,
          statusStok: entry.status,
          qty: entry.qty,
          hargaHpp: price,
          layerKey: layerKey,
          created: result.created,
          updatedZeroLayer: (!result.created && result.existed && price > 0 && roundHpp_(result.layer && result.layer.Harga_HPP) === roundHpp_(price))
        });
      });
    });

    // Tulis seluruh layer baru dalam satu batch, dan update layer lama sekali.
    if (Object.keys(zeroLayerUpdates).length) {
      batchUpdateRecordFields_(layerRecords, zeroLayerUpdates);
    }
    if (pendingLayers.length) {
      // Buang placeholder pending (rowNumber 0) agar tidak dobel saat batch append.
      layerRecords.rows = (layerRecords.rows || []).filter(function (entry) {
        return !entry || !entry.pendingWrite;
      });
      appendRecordsBatch_(layerRecords, pendingLayers);
    }

    const refreshed = refreshMasterHpp_(entitas, null, actor);

    return {
      entitas: entitas,
      created: created,
      skipped: skipped,
      updatedZeroLayers: updatedZeroLayers,
      items: items,
      refreshed: refreshed
    };
  });
}

/**
 * Rekonsiliasi Qty_Sisa layer terhadap Stok_Gudang.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Hasil rekonsiliasi.
 */
function reconcileHpp_(ctx) {
  const entitas = normalizeHppEntity_(resolveWarehouse_(ctx));
  const layerRecords = getHppLayerRecords_(entitas);
  const summaries = summarizeHppLayers_(normalizeHppLayerRows_(layerRecords, entitas));
  const stockRecords = getRequiredSheetRecords_(getWarehouseSpreadsheet_(entitas), CONFIG.TABS.STOK_GUDANG);
  const stockBySku = {};

  (stockRecords.rows || []).forEach(function (row) {
    const sku = normalizeText_(row.record.Kode_SKU).toUpperCase();
    if (!sku) return;

    stockBySku[sku] = {
      stokAktif: Math.max(0, toNumber_(row.record.Stok_Aktif)),
      stokKarantina: Math.max(0, toNumber_(row.record.Stok_Karantina))
    };
  });

  const keys = {};
  Object.keys(stockBySku).forEach(function (sku) { keys[sku] = true; });
  Object.keys(summaries).forEach(function (sku) { keys[sku] = true; });

  const items = Object.keys(keys).sort().map(function (sku) {
    const stock = stockBySku[sku] || { stokAktif: 0, stokKarantina: 0 };
    const layer = summaries[sku] || { qtyAktif: 0, qtyKarantina: 0 };
    const stokTotal = roundHpp_(stock.stokAktif + stock.stokKarantina);
    const layerTotal = roundHpp_(layer.qtyAktif + layer.qtyKarantina);
    const delta = roundHpp_(layerTotal - stokTotal);

    return {
      kodeSku: sku,
      stokAktif: roundHpp_(stock.stokAktif),
      stokKarantina: roundHpp_(stock.stokKarantina),
      layerAktif: roundHpp_(layer.qtyAktif),
      layerKarantina: roundHpp_(layer.qtyKarantina),
      stokTotal: stokTotal,
      layerTotal: layerTotal,
      delta: delta,
      status: delta === 0 ? 'OK' : 'DELTA'
    };
  });

  const deltaItems = items.filter(function (item) { return item.delta !== 0; });

  return {
    entitas: entitas,
    items: items,
    total: items.length,
    deltaCount: deltaItems.length,
    hasDelta: deltaItems.length > 0,
    generatedAt: currentTimestamp_()
  };
}


function isHppRestoreType_(jenis) {
  return normalizeText_(jenis).toUpperCase().indexOf(HPP_CONFIG.RESTORE_PREFIX) === 0;
}

function inDateRangeIso_(dateOnly, dari, sampai) {
  var d = parseDateOnly_(dateOnly);
  if (!d) return false;
  if (isValidIsoDate_(dari) && d < dari) return false;
  if (isValidIsoDate_(sampai) && d > sampai) return false;
  return true;
}

function isAfterIso_(dateOnly, sampai) {
  var d = parseDateOnly_(dateOnly);
  if (!d || !isValidIsoDate_(sampai)) return false;
  return d > sampai;
}

/**
 * Agregasi valuasi HPP periode per SKU untuk laporan persediaan.
 * @param {{entitas:string,dari:string,sampai:string}} options
 * @return {Object} map sku -> valuation
 */
function getPeriodValuation_(options) {
  var data = options || {};
  var entitas = normalizeHppEntity_(data.entitas || data.warehouse);
  var dari = isValidIsoDate_(data.dari) ? data.dari : '';
  var sampai = isValidIsoDate_(data.sampai) ? data.sampai : '';
  var result = {};
  if (!entitas) return result;

  var layerRecords, mutasiRecords, masterRecords;
  try { layerRecords = getHppLayerRecords_(entitas); } catch (e) { layerRecords = { rows: [] }; }
  try { mutasiRecords = getHppMutasiRecords_(entitas); } catch (e) { mutasiRecords = { rows: [] }; }
  try { masterRecords = getMasterHppRecords_(); } catch (e) { masterRecords = { rows: [] }; }

  function ensure(sku) {
    var k = normalizeText_(sku).toUpperCase();
    if (!k) return null;
    if (!result[k]) {
      result[k] = {
        sku: k,
        hasHppData: false,
        hargaHppAktif: 0,
        nilaiSaatIni: 0,
        nilaiMasukPeriod: 0,
        nilaiKeluarPeriod: 0,
        nilaiMasukAfterEnd: 0,
        nilaiKeluarAfterEnd: 0
      };
    }
    return result[k];
  }

  (masterRecords.rows || []).forEach(function (row) {
    var rec = row.record || {};
    if (normalizeHppEntity_(rec.Entitas) !== entitas) return;
    var item = ensure(rec.Kode_SKU);
    if (!item) return;
    item.hargaHppAktif = toNumber_(rec.Harga_HPP_Aktif != null ? rec.Harga_HPP_Aktif : rec.Harga_HPP);
    item.qtySisaMaster = toNumber_(rec.Qty_Sisa);
    item.nilaiSisaMaster = roundHpp_(rec.Nilai_Sisa);
    if (toNumber_(rec.Qty_Sisa) > 0 || toNumber_(rec.Nilai_Sisa) > 0 || toNumber_(rec.Harga_HPP_Aktif) > 0) item.hasHppData = true;
  });

  (layerRecords.rows || []).forEach(function (row) {
    var rec = row.record || {};
    if (normalizeHppEntity_(rec.Entitas) !== entitas) return;
    var item = ensure(rec.Kode_SKU);
    if (!item) return;
    item.hasHppData = true;
    var qtySisa = toNumber_(rec.Qty_Sisa);
    var harga = toNumber_(rec.Harga_HPP);
    item.nilaiSaatIni = roundHpp_(item.nilaiSaatIni + (qtySisa * harga));

    var tgl = rec.Tanggal_Masuk;
    var qtyMasuk = toNumber_(rec.Qty_Masuk);
    var nilaiMasuk = roundHpp_(qtyMasuk * harga);
    var jenisSumber = normalizeText_(rec.Jenis_Sumber || rec.JenisSumber).toUpperCase();
    var isOpeningAfterEnd = (jenisSumber === 'OPENING' && sampai && isAfterIso_(tgl, sampai));

    if (!dari && !sampai) {
      // no period: treat all as in-period
      item.nilaiMasukPeriod = roundHpp_(item.nilaiMasukPeriod + nilaiMasuk);
    } else {
      if (inDateRangeIso_(tgl, dari, sampai)) {
        item.nilaiMasukPeriod = roundHpp_(item.nilaiMasukPeriod + nilaiMasuk);
      } else if (sampai && isAfterIso_(tgl, sampai) && !isOpeningAfterEnd) {
        item.nilaiMasukAfterEnd = roundHpp_(item.nilaiMasukAfterEnd + nilaiMasuk);
      }
      // OPENING setelah akhir periode tidak dianggap masuk baru setelah periode.
    }
  });

  (mutasiRecords.rows || []).forEach(function (row) {
    var rec = row.record || {};
    if (normalizeHppEntity_(rec.Entitas) !== entitas) return;
    var item = ensure(rec.Kode_SKU);
    if (!item) return;
    item.hasHppData = true;
    var tgl = rec.Tanggal;
    var nilai = Math.abs(toNumber_(rec.Total_Nilai));
    var isRestore = isHppRestoreType_(rec.Jenis_Transaksi);
    var signed = isRestore ? -nilai : nilai; // consumption positive, restore reduces

    if (!dari && !sampai) {
      if (!isRestore) item.nilaiKeluarPeriod = roundHpp_(item.nilaiKeluarPeriod + nilai);
      else item.nilaiKeluarPeriod = roundHpp_(item.nilaiKeluarPeriod - nilai);
    } else {
      if (inDateRangeIso_(tgl, dari, sampai)) {
        item.nilaiKeluarPeriod = roundHpp_(item.nilaiKeluarPeriod + signed);
      } else if (sampai && isAfterIso_(tgl, sampai)) {
        item.nilaiKeluarAfterEnd = roundHpp_(item.nilaiKeluarAfterEnd + signed);
      }
    }
  });

  Object.keys(result).forEach(function (sku) {
    var item = result[sku];
    var nilaiSaatIni = roundHpp_(item.nilaiSaatIni);
    // prefer live layer sum; fallback master nilai sisa if no layers but master has value
    if (nilaiSaatIni === 0 && toNumber_(item.nilaiSisaMaster) > 0) nilaiSaatIni = roundHpp_(item.nilaiSisaMaster);
    var nilaiSaldoAkhir = roundHpp_(nilaiSaatIni - item.nilaiMasukAfterEnd + item.nilaiKeluarAfterEnd);
    if (nilaiSaldoAkhir < 0) nilaiSaldoAkhir = 0;
    var nilaiMasukPeriod = roundHpp_(Math.max(0, item.nilaiMasukPeriod));
    var nilaiKeluarPeriod = roundHpp_(Math.max(0, item.nilaiKeluarPeriod));
    var nilaiSaldoAwal = roundHpp_(nilaiSaldoAkhir - nilaiMasukPeriod + nilaiKeluarPeriod);
    // guard floating residue
    if (Math.abs(nilaiSaldoAwal) < 0.01) nilaiSaldoAwal = 0;
    if (nilaiSaldoAwal < 0) nilaiSaldoAwal = 0;

    item.nilaiSaatIni = nilaiSaatIni;
    item.nilaiSaldoAkhir = nilaiSaldoAkhir;
    item.nilaiMasukPeriod = nilaiMasukPeriod;
    item.nilaiKeluarPeriod = nilaiKeluarPeriod;
    item.nilaiSaldoAwal = nilaiSaldoAwal;
  });

  return result;
}
const HppService = {
  ensureMasterHppSheet: ensureMasterHppSheet_,
  ensureWarehouseSheets: ensureHppWarehouseSheets_,
  resolveInboundUnitCost: resolveInboundUnitCost_,
  createLayer: createInboundLayer_,
  consume: consumeFifoLayers_,
  restore: restoreFifoLayers_,
  refresh: refreshMasterHpp_,
  lookup: lookupHpp_,
  list: listHpp_,
  upsert: upsertHpp_,
  initOpening: initOpeningHpp_,
  reconcile: reconcileHpp_,
  getPeriodValuation: getPeriodValuation_
};
