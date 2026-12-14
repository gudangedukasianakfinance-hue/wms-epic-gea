/**
 * InboundService.gs
 * ---------------------------------------------------------------------------
 * Modul 1 — Inbound (Penerimaan / Putaway).
 *
 * Data RCV/QC dibuat oleh AppSheet. WebApp menampilkan seluruh transaksi
 * inbound (PENDING_PUTAWAY maupun PUTAWAY_COMPLETED), terbaru di atas, lalu
 * memposting stok aktif + karantina secara final untuk transaksi pending.
 *
 * Putaway mendukung kolom L (Lokasi_Rak) pada Inbound_Log:
 *   lokasiRak parameter -> kolom L baris tersebut -> fallback "STAGING".
 * Lokasi hasil resolusi selalu disimpan kembali ke kolom L.
 * Kartu_Stok menjadi sumber kebenaran idempotensi, sebab AppSheet dapat
 * mengubah status sebelum webhook mulai memperbarui saldo gudang.
 */

/**
 * Skema kanonik tab Inbound_Log (A–L). Kolom L wajib Lokasi_Rak agar AppSheet
 * dan WebApp menulis ke sel yang sama.
 */
const INBOUND_LOG_HEADERS = [
  'ID_Inbound',
  'Tanggal',
  'No_PO_SJ',
  'Supplier',
  'Kode_SKU',
  'Nama_Barang',
  'Qty_RCV',
  'Qty_QC_Pass',
  'Qty_Karantina',
  'Status_Inbound',
  'Link_PDF',
  'Lokasi_Rak'
];

const INBOUND_LOKASI_COLUMN = 12;

/**
 * Status yang dianggap "belum RCV/QC final" (masih boleh di-putaway).
 * PENDING adalah alias kompatibilitas untuk baris rencana dari approval
 * pengajuan; status kanonik AppSheet tetap PENDING_PUTAWAY.
 */
const INBOUND_PENDING_STATUSES = ['PENDING_PUTAWAY', 'PENDING'];

/**
 * Qty yang masih "ditahan" sebagai Stok_Karantina untuk satu baris Inbound_Log.
 *
 * Aturan:
 * - Status belum putaway (RECEIVED / PENDING_PUTAWAY / PENDING): qty yang akan
 *   dipindahkan saat putaway dihitung sebagai karantina/hold agar bisa dipakai
 *   outbound (dengan prioritas potong Stok_Aktif dulu).
 * - Status PUTAWAY_COMPLETED / selesai: qty putaway sudah pindah ke Stok_Aktif,
 *   sehingga hold pending = 0. Sisa Qty_Karantina (damage) tetap dihitung agar
 *   stok karantina kerusakan tidak hilang.
 */
function resolveInboundPendingQuarantineQty_(record) {
  const source = record || {};
  const status = normalizeText_(source.Status_Inbound).toUpperCase();
  const damageQty = Math.max(0, toNumber_(source.Qty_Karantina));

  // PENDING = rencana PO dari approval pengajuan; barang belum tiba sehingga
  // tidak boleh menambah stok aktif maupun karantina.
  if (status === 'PENDING') return 0;

  if (status === 'RECEIVED' || status === 'PENDING_PUTAWAY') {
    // Seluruh unit yang sudah tiba masih berada di area QC/Belum Putaway.
    return Math.max(0, resolveInboundReceivedQty_(source));
  }

  if (COMPLETED_INBOUND_STATUSES.indexOf(status) !== -1) {
    // Sudah putaway: yang tersisa hanya karantina permanen (rijek/lebih supp).
    return damageQty;
  }

  return 0;
}

/**
 * Hitung hasil putaway/QC dari satu baris Inbound_Log.
 *
 * Tanpa opsi eksplisit (jalur AppSheet lama) qty aktif mengikuti
 * resolveInboundPutawayQty_ = Qty_RCV - Qty_Karantina agar kompatibel dengan
 * data yang Qty_QC_Pass-nya tidak ikut diperbarui saat Qty_RCV diedit.
 *
 * Dengan opsi eksplisit (payload INBOUND_PUTAWAY / sync terstruktur):
 * - qtyQcPass        -> Stok_Aktif
 * - qtyRijek         -> Karantina Rijek/Rusak
 * - qtyLebihSupplier -> Karantina Lebih dari Supplier
 *
 * @param {Object} record Baris Inbound_Log.
 * @param {Object} [options] Opsi qtyQcPass/qtyRijek/qtyKarantina/qtyLebihSupplier.
 * @return {{qtyRcv: number, qtyQcPass: number, qtyRijek: number, qtyLebihSupplier: number, qtyKarantina: number, lebihQty: number, kurangQty: number, structured: boolean}}
 */
function resolveInboundPutawayOutcome_(record, options) {
  const source = record || {};
  const opts = options || {};
  const qtyRcv = Math.max(0, resolveInboundReceivedQty_(source));
  const existingQcPass = Math.max(0, toNumber_(source.Qty_QC_Pass));
  const existingKarantina = Math.max(0, toNumber_(source.Qty_Karantina));
  const structured = hasInboundOptionValue_(opts.qtyQcPass) ||
    hasInboundOptionValue_(opts.qtyRijek) ||
    hasInboundOptionValue_(opts.qtyKarantina) ||
    hasInboundOptionValue_(opts.qtyLebihSupplier);

  let qtyQcPass;
  let qtyRijek;
  let qtyLebihSupplier;

  if (structured) {
    qtyRijek = hasInboundOptionValue_(opts.qtyRijek)
      ? Math.max(0, toNumber_(opts.qtyRijek))
      : (hasInboundOptionValue_(opts.qtyKarantina) ? Math.max(0, toNumber_(opts.qtyKarantina)) : existingKarantina);
    qtyLebihSupplier = hasInboundOptionValue_(opts.qtyLebihSupplier)
      ? Math.max(0, toNumber_(opts.qtyLebihSupplier))
      : 0;
    qtyQcPass = hasInboundOptionValue_(opts.qtyQcPass)
      ? Math.max(0, toNumber_(opts.qtyQcPass))
      : (existingQcPass > 0 ? existingQcPass : Math.max(0, qtyRcv - existingKarantina));
  } else {
    qtyQcPass = Math.max(0, resolveCanonicalInboundActiveQty_(source));
    qtyRijek = existingKarantina;
    qtyLebihSupplier = 0;
  }

  const qtyKarantina = qtyRijek + qtyLebihSupplier;
  const qtyAccounted = qtyQcPass + qtyKarantina;
  // Bila Qty_RCV kosong, jangan menghasilkan tag selisih palsu.
  const qtyBasis = qtyRcv > 0 ? qtyRcv : qtyAccounted;
  const lebihQty = qtyAccounted > qtyBasis
    ? Math.max(qtyLebihSupplier, qtyAccounted - qtyBasis)
    : 0;
  const kurangQty = qtyAccounted < qtyBasis ? qtyBasis - qtyAccounted : 0;

  return {
    qtyRcv: qtyRcv,
    qtyQcPass: qtyQcPass,
    qtyRijek: qtyRijek,
    qtyLebihSupplier: qtyLebihSupplier,
    qtyKarantina: qtyKarantina,
    lebihQty: lebihQty,
    kurangQty: kurangQty,
    structured: structured
  };
}

/**
 * Susun teks Keterangan final: pertahankan catatan lama, buang tag supplier
 * lama agar idempoten, lalu tambahkan tag LEBIH/KURANG yang baru.
 *
 * @param {*} existing Keterangan tersimpan.
 * @param {*} provided Keterangan dari payload (opsional).
 * @param {number} lebihQty Selisih lebih terhadap PO.
 * @param {number} kurangQty Selisih kurang terhadap PO.
 * @return {string} Keterangan final (boleh kosong).
 */
function composeInboundKeterangan_(existing, provided, lebihQty, kurangQty) {
  const base = stripInboundSupplierTags_(
    hasInboundOptionValue_(provided) ? provided : existing
  );
  const parts = [];

  if (base) parts.push(base);
  if (lebihQty > 0) parts.push('[LEBIH_SUPPLIER:' + lebihQty + ']');
  if (kurangQty > 0) parts.push('[KURANG_SUPPLIER:' + kurangQty + ']');

  return parts.join(' ').trim();
}

/** Jumlah karantina/hold valid dari seluruh log inbound untuk satu SKU. */
function sumInboundQuarantineBySku_(inboundRecords, kodeSku) {
  const skuKey = normalizeText_(kodeSku).toUpperCase();
  return (inboundRecords.rows || []).reduce(function (sum, row) {
    if (normalizeText_(row.record.Kode_SKU).toUpperCase() !== skuKey) return sum;
    return sum + resolveInboundPendingQuarantineQty_(row.record);
  }, 0);
}

function sumInboundQuarantineExcludingId_(inboundRecords, kodeSku, idInbound) {
  const skuKey = normalizeText_(kodeSku).toUpperCase();
  const idKey = normalizeText_(idInbound).toUpperCase();
  return (inboundRecords.rows || []).reduce(function (sum, row) {
    if (normalizeText_(row.record.Kode_SKU).toUpperCase() !== skuKey || normalizeText_(row.record.ID_Inbound).toUpperCase() === idKey) return sum;
    return sum + resolveInboundPendingQuarantineQty_(row.record);
  }, 0);
}

/**
 * Kolom referensi kanonik/alias pada Kartu_Stok yang dipakai pagar idempotensi.
 * Keterangan tidak termasuk karena berupa teks bebas: mencocokkannya dapat
 * memblokir penulisan KARANTINA ketika baris INBOUND untuk ID yang sama sudah
 * tercatat (kasus IN-20261123-023 / SKU 100031).
 */
const KARTU_STOK_REFERENCE_HEADERS = [
  'Referensi_ID',
  'ID_Referensi',
  'Referensi',
  'No_Ref',
  'No_Referensi',
  'ID_Transaksi',
  'ID_Ref',
  'Ref'
];

/**
 * Memastikan tab Inbound_Log memiliki 12 kolom A–L dengan L = Lokasi_Rak.
 *
 * - Tab/header dibuat otomatis bila belum ada.
 * - Header lain hanya diisi pada sel kosong sehingga kolom yang sudah dipakai
 *   AppSheet tidak ditimpa atau diacak.
 * - Bila sel L kosong, header Lokasi_Rak ditulis di L.
 * - Bila L berisi header lain dan Lokasi_Rak belum ada, kolom disisipkan
 *   sebelum L agar data lama bergeser ke M tanpa hilang.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang EPIC/GEA.
 * @return {Sheet} Tab Inbound_Log.
 */
function ensureInboundLogLayout_(spreadsheet) {
  if (!spreadsheet) {
    throw createAppError(500, 'Spreadsheet gudang tidak tersedia.');
  }

  const tabName = CONFIG.TABS.INBOUND_LOG;
  let sheet = spreadsheet.getSheetByName(tabName);

  if (!sheet) {
    try {
      sheet = spreadsheet.insertSheet(tabName);
    } catch (error) {
      sheet = spreadsheet.getSheetByName(tabName);
      if (!sheet) throw error;
    }
  }

  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();

  if (lastRow < 1 || lastColumn < 1) {
    sheet.getRange(1, 1, 1, INBOUND_LOG_HEADERS.length).setValues([INBOUND_LOG_HEADERS]);
    invalidateSheetRecordsCache_(sheet);
    return sheet;
  }

  const headers = sheet
    .getRange(1, 1, 1, Math.max(lastColumn, INBOUND_LOG_HEADERS.length))
    .getDisplayValues()[0]
    .map(function (header) {
      return normalizeText_(header);
    });

  const lokasiIndex = headers.findIndex(function (header) {
    return header.toUpperCase() === 'LOKASI_RAK';
  });

  if (normalizeText_(headers[INBOUND_LOKASI_COLUMN - 1]).toUpperCase() !== 'LOKASI_RAK') {
    const currentLokasiColumn = normalizeText_(headers[INBOUND_LOKASI_COLUMN - 1]);

    if (!currentLokasiColumn) {
      // Kolom L kosong: aman menulis header langsung.
      sheet.getRange(1, INBOUND_LOKASI_COLUMN).setValue('Lokasi_Rak');
    } else if (lokasiIndex === -1) {
      // L dipakai header lain: sisipkan agar header/data lama bergeser ke M.
      let inserted = false;

      try {
        sheet.insertColumnBefore(INBOUND_LOKASI_COLUMN);
        inserted = true;
      } catch (error) {
        inserted = false;
      }

      if (inserted) {
        invalidateSheetRecordsCache_(sheet);
        sheet.getRange(1, INBOUND_LOKASI_COLUMN).setValue('Lokasi_Rak');
        invalidateSheetRecordsCache_(sheet);
      }
      // Jika penyisipan gagal, header L lama tidak ditimpa. Pembacaan tetap
      // berbasis nama header sehingga data tidak salah dipetakan.
    }
    // Jika Lokasi_Rak sudah ada di kolom lain, biarkan agar tidak duplikat.
  }

  // Lengkapi header kanonik lain hanya pada sel kosong; jangan menimpa header
  // atau memindahkan data yang sudah diisi AppSheet.
  INBOUND_LOG_HEADERS.forEach(function (header, index) {
    if (index === INBOUND_LOKASI_COLUMN - 1) return;

    const current = normalizeText_(headers[index]);

    if (current) return;

    const existsElsewhere = headers.some(function (candidate) {
      return candidate.toUpperCase() === header.toUpperCase();
    });

    if (!existsElsewhere) {
      sheet.getRange(1, index + 1).setValue(header);
      invalidateSheetRecordsCache_(sheet);
    }
  });

  return sheet;
}

/**
 * Menormalkan nama header sheet menjadi kunci pembanding: uppercase tanpa
 * karakter non-alfanumerik (Referensi_ID -> REFERENSIID, No_Ref -> NOREF).
 *
 * @param {*} value Nama header.
 * @return {string} Kunci header ternormalisasi.
 */
function normalizeSheetHeaderKey_(value) {
  return normalizeText_(value).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Mencari baris Kartu_Stok yang sudah memuat referensi ID inbound.
 *
 * Pengecekan dibatasi pada kolom referensi kanonik (Referensi_ID dan aliasnya)
 * dan dapat difilter menurut Jenis_Transaksi. Kolom Keterangan sengaja tidak
 * dipakai: teks bebas dapat memuat ID dari transaksi lain dan pernah membuat
 * KARANTINA diblokir hanya karena baris INBOUND sudah ada.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang.
 * @param {string} referenceId ID inbound (ID_Inbound).
 * @param {string} [jenisTransaksi] Filter Jenis_Transaksi (INBOUND/KARANTINA).
 * @return {Object|null} Baris Kartu_Stok yang cocok atau null.
 */
function findKartuStokReference_(spreadsheet, referenceId, jenisTransaksi) {
  const reference = normalizeText_(referenceId).toUpperCase();
  const wantedJenis = normalizeText_(jenisTransaksi).toUpperCase();

  if (!reference) return null;

  const records = readSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);

  if (!records || !records.sheet || records.headers.length === 0) return null;

  const wantedKeys = {};
  KARTU_STOK_REFERENCE_HEADERS.forEach(function (header) {
    wantedKeys[normalizeSheetHeaderKey_(header)] = true;
  });

  const referenceColumns = records.headers.filter(function (header) {
    if (!header) return false;
    return wantedKeys[normalizeSheetHeaderKey_(header)] === true;
  });

  if (referenceColumns.length === 0) return null;

  for (let i = 0; i < records.rows.length; i++) {
    const row = records.rows[i];
    const record = row.record;

    if (wantedJenis && normalizeText_(record.Jenis_Transaksi).toUpperCase() !== wantedJenis) continue;

    for (let j = 0; j < referenceColumns.length; j++) {
      if (normalizeText_(record[referenceColumns[j]]).toUpperCase() === reference) {
        return row;
      }
    }
  }

  return null;
}

/**
 * Kuantitas efektif yang masuk ke Stok_Aktif saat putaway.
 *
 * Qty_RCV adalah sumber utama (termasuk saat diedit ulang), sedangkan
 * Qty_Karantina tidak boleh ikut menambah stok aktif. Qty_QC_Pass dipakai
 * sebagai fallback untuk data lama/AppSheet yang belum mengisi Qty_RCV.
 *
 * @param {Object} record Baris Inbound_Log.
 * @return {number} Qty efektif (>= 0).
 */
function resolveInboundPutawayQty_(record) {
  const source = record || {};
  const hasQtyRcv = normalizeText_(source.Qty_RCV) !== '';
  const qtyRcv = Math.max(0, toNumber_(hasQtyRcv ? source.Qty_RCV : source.Qty_Terima));
  const qtyKarantina = Math.max(0, toNumber_(source.Qty_Karantina));

  if (qtyRcv > 0) {
    return Math.max(0, qtyRcv - qtyKarantina);
  }

  return Math.max(0, toNumber_(source.Qty_QC_Pass));
}

/**
 * Menyimpan status PUTAWAY_COMPLETED dan Lokasi_Rak hasil resolusi ke baris
 * Inbound_Log. Hanya kolom yang berubah yang ditulis.
 *
 * @param {Object} records Hasil getRequiredSheetRecords_ tab Inbound_Log.
 * @param {Object} inboundRow Baris inbound (rowNumber + record).
 * @param {string} lokasiRak Lokasi rak hasil resolusi.
 * @param {Object} [extraFields] Kolom tambahan, mis. { Link_PDF: url }.
 * @return {Object} Field yang benar-benar ditulis.
 */
function persistInboundCompletion_(records, inboundRow, lokasiRak, extraFields) {
  const updates = {};
  const currentStatus = normalizeText_(inboundRow.record.Status_Inbound).toUpperCase();

  if (currentStatus !== 'PUTAWAY_COMPLETED') {
    updates.Status_Inbound = 'PUTAWAY_COMPLETED';
  }

  if (records.headerIndex.Lokasi_Rak !== undefined && records.headerIndex.Lokasi_Rak !== null) {
    if (normalizeText_(inboundRow.record.Lokasi_Rak) !== lokasiRak) {
      updates.Lokasi_Rak = lokasiRak;
    }
  }

  if (extraFields && typeof extraFields === 'object') {
    Object.keys(extraFields).forEach(function (header) {
      updates[header] = extraFields[header];
    });
  }

  if (Object.keys(updates).length > 0) {
    updateRecordFields_(records, inboundRow.rowNumber, updates);
  }

  return updates;
}

/**
 * Daftar seluruh transaksi inbound valid pada gudang aktif, terbaru di atas.
 *
 * @param {Object} ctx Context router (wajib memiliki ctx.warehouse).
 * @return {{warehouse: string, items: Array<Object>, total: number, pendingCount: number, completedCount: number}}
 */
function getInboundList(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);

  // Jalur baca tidak boleh memigrasikan/menulis header. Migrasi layout tetap
  // dijalankan oleh createInbound/executePutaway pada jalur mutasi.
  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.INBOUND_LOG);
  const tanggalColumn = records.headerIndex.Tanggal;
  const bulan = normalizeText_(getParam_(ctx, 'bulan') || getParam_(ctx, 'periode'));
  const dari = parseDateOnly_(getParam_(ctx, 'dari') || getParam_(ctx, 'fromDate')) || '';
  const sampai = parseDateOnly_(getParam_(ctx, 'sampai') || getParam_(ctx, 'toDate')) || '';
  const search = normalizeText_(getParam_(ctx, 'search'));

  // Nilai mentah Tanggal dipakai agar pengurutan tetap akurat untuk sel Date.
  const timeByRow = {};
  const lastRow = records.sheet.getLastRow();

  if (tanggalColumn !== undefined && lastRow > 1) {
    records.sheet.getRange(2, tanggalColumn + 1, lastRow - 1, 1).getValues()
      .forEach(function (row, index) {
        timeByRow[index + 2] = inboundSortTime_(row[0]);
      });
  }

  const entries = records.rows.filter(function (row) {
    const idInbound = normalizeText_(row.record.ID_Inbound);
    return idInbound !== '' && !/^#(?:REF!|N\/A|ERROR!|VALUE!|DIV\/0!)$/i.test(idInbound);
  });

  entries.sort(function (a, b) {
    const timeA = timeByRow[a.rowNumber] || 0;
    const timeB = timeByRow[b.rowNumber] || 0;
    if (timeA !== timeB) return timeB - timeA;
    return b.rowNumber - a.rowNumber;
  });

  const searched = entries.filter(function (row) {
    return matchesSearchBackend_(row.record, search, [
      'ID_Inbound', 'No_PO_SJ', 'Supplier', 'Kode_SKU',
      'Nama_Barang', 'Status_Inbound', 'Lokasi_Rak'
    ]);
  });

  let visibleEntries;
  if (dari || sampai) {
    visibleEntries = searched.filter(function (row) {
      var tgl = parseDateOnly_(row.record.Tanggal);
      if (!tgl) return false;
      if (dari && tgl < dari) return false;
      if (sampai && tgl > sampai) return false;
      return true;
    });
  } else {
    // Antrean yang belum PUTAWAY_COMPLETED selalu tampil lintas bulan.
    visibleEntries = filterRecordsByMonthBackend_(searched, bulan, function (record) {
      return record.Tanggal;
    }, function (record) {
      return normalizeText_(record.Status_Inbound).toUpperCase() !== 'PUTAWAY_COMPLETED';
    });
  }

  let pendingCount = 0;
  let completedCount = 0;

  visibleEntries.forEach(function (row) {
    const status = normalizeText_(row.record.Status_Inbound).toUpperCase();
    if (INBOUND_PENDING_STATUSES.indexOf(status) !== -1) pendingCount++;
    else if (COMPLETED_INBOUND_STATUSES.indexOf(status) !== -1) completedCount++;
  });

  return {
    warehouse: warehouse,
    items: visibleEntries.map(function (row) {
      return row.record;
    }),
    total: visibleEntries.length,
    pendingCount: pendingCount,
    completedCount: completedCount,
    meta: buildListMeta_(bulan, entries.length, visibleEntries.length)
  };
}

/**
 * Alias kompatibilitas: dahulu hanya mengembalikan transaksi PENDING_PUTAWAY.
 * Kini meneruskan seluruh daftar inbound agar frontend dapat menampilkan riwayat.
 *
 * @param {Object} ctx Context router.
 * @return {{warehouse: string, items: Array<Object>, total: number, pendingCount: number, completedCount: number}}
 */
function getPendingPutaway(ctx) {
  return getInboundList(ctx);
}

/**
 * Mengubah nilai Tanggal (Date, serial number, atau teks) menjadi milidetik
 * untuk pengurutan. Nilai kosong/tidak valid menjadi 0.
 *
 * @param {*} value Nilai mentah sel Tanggal.
 * @return {number} Nilai waktu yang dapat dibandingkan.
 */
function inboundSortTime_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return value.getTime();
  }

  if (typeof value === 'number' && isFinite(value)) {
    return Math.round((value - 25569) * 86400 * 1000);
  }

  const text = normalizeText_(value);

  if (!text) return 0;

  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);

  if (match) {
    return Date.UTC(
      Number(match[1]), Number(match[2]) - 1, Number(match[3]),
      Number(match[4] || 0), Number(match[5] || 0), Number(match[6] || 0)
    );
  }

  match = text.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);

  if (match) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    const day = first > 12 ? first : (second > 12 ? second : first);
    const month = first > 12 ? second : (second > 12 ? first : second);

    return Date.UTC(
      Number(match[3]), month - 1, day,
      Number(match[4] || 0), Number(match[5] || 0), Number(match[6] || 0)
    );
  }

  const parsed = new Date(text);
  return isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}

/**
 * Finalisasi putaway:
 *  - Qty_QC_Pass     -> Stok_Aktif
 *  - Qty_Karantina   -> Stok_Karantina
 *  - Qty_QC_Pass > 0 -> baris INBOUND pada Kartu_Stok
 *  - Status_Inbound  -> PUTAWAY_COMPLETED
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan hasil putaway.
 */
function executePutaway(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const idInbound = normalizeText_(getRequiredParam_(ctx, 'idInbound'));
  const requestedLokasiRak = normalizeText_(getOptionalParam_(ctx, 'lokasiRak'));
  const pdfBase64 = normalizeText_(getOptionalParam_(ctx, 'fileBase64')) || normalizeText_(getOptionalParam_(ctx, 'pdfBase64'));
  const pdfFileName = normalizeText_(getOptionalParam_(ctx, 'fileName') || getOptionalParam_(ctx, 'pdfFileName'));

  // Input QC terstruktur (opsional). Bila tidak dikirim, perilaku lama tetap
  // dipakai agar webhook/AppSheet versi lama tidak berubah.
  const qtyQcPassInput = getOptionalParam_(ctx, 'qtyQcPass');
  const qtyRijekInput = getOptionalParam_(ctx, 'qtyRijek');
  const qtyKarantinaInput = getOptionalParam_(ctx, 'qtyKarantina');
  const qtyLebihSupplierInput = getOptionalParam_(ctx, 'qtyLebihSupplier');
  const keteranganInput = getOptionalParam_(ctx, 'keterangan');

  // Drive I/O tidak boleh berjalan sambil memegang ScriptLock: upload PDF
  // diselesaikan lebih dulu, lalu URL-nya dicatat saat mutasi sheet.
  let linkPdf = '';
  if (pdfBase64 && pdfFileName) {
    linkPdf = savePdfFile_(warehouse, pdfBase64, pdfFileName).getUrl();
  }

  const lock = LockService.getScriptLock();
  try {
  if (!lock.tryLock(15000)) throw createAppError(409, 'Transaksi stok lain sedang diproses. Coba lagi beberapa saat.');
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);

  ensureInboundLogLayout_(spreadsheet);
  const inboundRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.INBOUND_LOG);
  const inboundRow = findRowByValue_(inboundRecords, 'ID_Inbound', idInbound, true);

  if (!inboundRow) {
    throw createAppError(400, 'Transaksi inbound tidak ditemukan: ' + idInbound);
  }

  let status = normalizeText_(inboundRow.record.Status_Inbound).toUpperCase();
  const kodeSku = normalizeText_(inboundRow.record.Kode_SKU);
  const namaBarangTersimpan = normalizeText_(inboundRow.record.Nama_Barang);

  // Kolom L (Lokasi_Rak) pada Inbound_Log menjadi sumber utama ketika
  // webhook/AppSheet tidak mengirim lokasiRak. Fallback terakhir: STAGING.
  const lokasiRak = requestedLokasiRak ||
    normalizeText_(inboundRow.record.Lokasi_Rak) ||
    'STAGING';

  if (INBOUND_PENDING_STATUSES.indexOf(status) === -1 &&
      COMPLETED_INBOUND_STATUSES.indexOf(status) === -1) {
    throw createAppError(400, 'Transaksi inbound ' + idInbound + ' tidak berada pada status PENDING_PUTAWAY maupun status selesai yang dikenal.');
  }

  if (!kodeSku) {
    throw createAppError(400, 'Transaksi inbound ' + idInbound + ' tidak memiliki Kode_SKU.');
  }

  const qtyRcvRaw = resolveInboundReceivedQty_(inboundRow.record);
  const qtyQcPassRaw = toNumber_(inboundRow.record.Qty_QC_Pass);
  const qtyKarantinaRaw = toNumber_(inboundRow.record.Qty_Karantina);

  if (qtyRcvRaw < 0 || qtyQcPassRaw < 0 || qtyKarantinaRaw < 0) {
    throw createAppError(400, 'Kuantitas RCV/QC/karantina pada transaksi ' + idInbound + ' tidak valid.');
  }

  const outcome = resolveInboundPutawayOutcome_(inboundRow.record, {
    qtyQcPass: qtyQcPassInput,
    qtyRijek: qtyRijekInput,
    qtyKarantina: qtyKarantinaInput,
    qtyLebihSupplier: qtyLebihSupplierInput
  });
  const qtyBaru = outcome.qtyQcPass;
  const qtyKarantinaFinal = outcome.qtyKarantina;
  const keteranganFinal = composeInboundKeterangan_(
    inboundRow.record.Keterangan,
    keteranganInput,
    outcome.lebihQty,
    outcome.kurangQty
  );

  // Kolom H/I/Keterangan hanya ditulis bila header-nya memang sudah ada.
  const inboundFieldUpdates = {};
  if (inboundRecords.headerIndex.Qty_QC_Pass !== undefined &&
      Math.max(0, toNumber_(inboundRow.record.Qty_QC_Pass)) !== qtyBaru) {
    inboundFieldUpdates.Qty_QC_Pass = qtyBaru;
  }
  if (inboundRecords.headerIndex.Qty_Karantina !== undefined &&
      Math.max(0, toNumber_(inboundRow.record.Qty_Karantina)) !== qtyKarantinaFinal) {
    inboundFieldUpdates.Qty_Karantina = qtyKarantinaFinal;
  }
  if (inboundRecords.headerIndex.Keterangan !== undefined &&
      keteranganFinal &&
      keteranganFinal !== normalizeText_(inboundRow.record.Keterangan)) {
    inboundFieldUpdates.Keterangan = keteranganFinal;
  }

  const existingInboundRow = findKartuStokReference_(spreadsheet, idInbound, 'INBOUND');
  const existingQuarantineRow = findKartuStokReference_(spreadsheet, idInbound, 'KARANTINA');
  const qtyLama = existingInboundRow ? Math.max(0, toNumber_(existingInboundRow.record.Qty_Masuk)) : 0;
  const deltaInbound = existingInboundRow ? qtyBaru - qtyLama : (qtyBaru > 0 ? qtyBaru : 0);
  const qtyKarantinaLama = existingQuarantineRow
    ? Math.max(0, toNumber_(existingQuarantineRow.record.Qty_Masuk))
    : 0;

  // Upsert: bila baris INBOUND sudah ada, jangan menambah baris baru. Hanya
  // selisih Qty_RCV yang diterapkan ke Stok_Gudang dan baris Kartu_Stok lama.
  const needsInbound = !existingInboundRow && qtyBaru > 0;
  const needsInboundUpdate = !!existingInboundRow && deltaInbound !== 0;
  const needsQuarantine = qtyKarantinaFinal > 0 && !existingQuarantineRow;
  const needsQuarantineUpdate = !!existingQuarantineRow && qtyKarantinaLama !== qtyKarantinaFinal;
  const hasInboundFieldUpdates = Object.keys(inboundFieldUpdates).length > 0;

  if (!needsInbound && !needsInboundUpdate && !needsQuarantine &&
      !needsQuarantineUpdate && !hasInboundFieldUpdates &&
      COMPLETED_INBOUND_STATUSES.indexOf(status) !== -1) {
    return inboundPutawayAlreadyCompleted_(warehouse, spreadsheet, {
      idInbound: idInbound, kodeSku: kodeSku, namaBarang: namaBarangTersimpan, lokasiRak: lokasiRak
    });
  }

  const namaBarang = namaBarangTersimpan || resolveItemName_(kodeSku, '');
  const stock = getStockSnapshot_(spreadsheet, kodeSku);
  const saldoAwal = stock.saldoAwal;
  // Stok aktif hanya berubah sebesar qty baru (baris baru) atau delta (upsert).
  const stokDelta = needsInbound ? qtyBaru : (needsInboundUpdate ? deltaInbound : 0);
  const saldoAkhir = saldoAwal + stokDelta;
  const karantinaAkhir = sumInboundQuarantineExcludingId_(inboundRecords, kodeSku, idInbound) + qtyKarantinaFinal;
  const timestamp = currentTimestamp_();

  if (stock.row) {
    updateRecordFields_(stock.records, stock.row.rowNumber, {
      ID_Gudang: warehouse,
      Nama_Barang: namaBarang || stock.namaBarang,
      Lokasi_Rak: lokasiRak,
      Stok_Aktif: saldoAkhir,
      Stok_Karantina: karantinaAkhir,
      Last_Update: timestamp
    });
  } else if (stokDelta !== 0 || karantinaAkhir !== 0) {
    appendRecordToRecords_(stock.records, {
      ID_Gudang: warehouse,
      Kode_SKU: kodeSku,
      Nama_Barang: namaBarang,
      Lokasi_Rak: lokasiRak,
      Stok_Aktif: saldoAkhir,
      Stok_Karantina: karantinaAkhir,
      Last_Update: timestamp
    });
  }

  let idMutasi = existingInboundRow ? existingInboundRow.record.ID_Mutasi : null;
  const tanggalSumber = normalizeText_(inboundRow.record.Tanggal);

  if (needsInbound) {
    const mutation = appendKartuStok_(warehouse, {
      kodeSku: kodeSku,
      referensiId: idInbound,
      jenisTransaksi: 'INBOUND',
      tanggal: tanggalSumber,
      saldoAwal: saldoAwal,
      qtyMasuk: qtyBaru,
      qtyKeluar: 0,
      saldoAkhir: saldoAkhir,
      pic: getSessionPic_(ctx),
      keterangan: keteranganFinal
    });

    idMutasi = mutation.idMutasi;
  } else if (needsInboundUpdate) {
    const kartuRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
    const saldoAkhirLama = toNumber_(existingInboundRow.record.Saldo_Akhir);
    const updates = {
      Qty_Masuk: qtyBaru,
      Saldo_Akhir: saldoAkhirLama + deltaInbound
    };

    if (kartuRecords.headerIndex.Keterangan !== undefined && keteranganFinal) {
      updates.Keterangan = keteranganFinal;
    }

    updateRecordFields_(kartuRecords, existingInboundRow.rowNumber, updates);
  }

  // Catat karantina ke Kartu_Stok jika Qty_Karantina > 0.
  // Saldo kartu tetap mengikuti Stok_Aktif: karantina TIDAK menambah saldo aktif.
  if (needsQuarantine) {
    const saldoAwalKartu = saldoAwal;

    appendKartuStok_(warehouse, {
      kodeSku: kodeSku,
      referensiId: idInbound,
      jenisTransaksi: 'KARANTINA',
      tanggal: tanggalSumber,
      saldoAwal: saldoAwalKartu,
      qtyMasuk: qtyKarantinaFinal,
      qtyKeluar: 0,
      saldoAkhir: saldoAwalKartu,
      pic: getSessionPic_(ctx),
      keterangan: keteranganFinal
    });
  } else if (needsQuarantineUpdate) {
    const kartuRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
    const updates = { Qty_Masuk: qtyKarantinaFinal };

    if (kartuRecords.headerIndex.Keterangan !== undefined && keteranganFinal) {
      updates.Keterangan = keteranganFinal;
    }

    updateRecordFields_(kartuRecords, existingQuarantineRow.rowNumber, updates);
  }

  // Stok_Karantina sudah ditulis sekali di blok update Stok_Gudang di atas
  // memakai karantinaAkhir = SUM(Qty_Karantina) semua baris Inbound_Log valid
  // untuk SKU ini (baris saat ini dihitung sebagai final). Jangan hitung ulang
  // dari status lama: status Inbound_Log baru diubah ke PUTAWAY_COMPLETED di
  // bawah, sehingga pembacaan kedua akan menghasilkan 0 dan merusak akumulasi.

  const inboundUpdate = Object.assign({ Status_Inbound: 'PUTAWAY_COMPLETED' }, inboundFieldUpdates);

  // Simpan kembali lokasi rak hasil resolusi ke kolom L agar baris Inbound_Log
  // tetap konsisten meskipun webhook tidak mengirim lokasiRak.
  if (inboundRecords.headerIndex.Lokasi_Rak !== undefined && inboundRecords.headerIndex.Lokasi_Rak !== null) {
    inboundUpdate.Lokasi_Rak = lokasiRak;
  }

  if (linkPdf) {
    inboundUpdate.Link_PDF = linkPdf;
  }
  updateRecordFields_(inboundRecords, inboundRow.rowNumber, inboundUpdate);

  // Layer FIFO dibuat SETELAH stok/kartu tertulis. Tab HPP_Layer baru hanya
  // dibuat oleh HppService, sehingga skema Inbound_Log/Kartu_Stok tidak berubah.
  try {
    writeInboundHppLayers_(warehouse, [{
      idInbound: idInbound,
      kodeSku: kodeSku,
      qtyAktif: qtyBaru,
      qtyKarantina: qtyKarantinaFinal,
      tanggal: tanggalSumber,
      referensiPo: inboundRow.record.No_PO_SJ
    }], getOptionalParam_(ctx, 'hargaHpp') || getOptionalParam_(ctx, 'hargaSatuan'), normalizeText_(
      ctx && ctx.session && (ctx.session.namaLengkap || ctx.session.nama || ctx.session.email || ctx.session.username)
    ) || 'Sistem HPP');
  } catch (hppError) {
    console.warn('[INBOUND][HPP] Gagal membuat layer ' + idInbound + ': ' +
      (hppError && hppError.message ? hppError.message : String(hppError)));
  }

  return {
    warehouse: warehouse,
    idInbound: idInbound,
    kodeSku: kodeSku,
    namaBarang: namaBarang,
    lokasiRak: lokasiRak,
    saldoAwal: saldoAwal,
    qtyMasuk: qtyBaru,
    qtyQcPass: qtyBaru,
    qtyDelta: stokDelta,
    qtySebelumnya: qtyLama,
    qtyKarantina: qtyKarantinaFinal,
    qtyRijek: outcome.qtyRijek,
    qtyLebihSupplier: outcome.qtyLebihSupplier,
    lebihQty: outcome.lebihQty,
    kurangQty: outcome.kurangQty,
    saldoAkhir: saldoAkhir,
    stokKarantinaAkhir: karantinaAkhir,
    idMutasi: idMutasi,
    status: 'PUTAWAY_COMPLETED',
    alreadyProcessed: false,
    idempotent: false,
    upserted: needsInboundUpdate
  };
  } finally {
    try { SpreadsheetApp.flush(); } catch (e) {}
    try { lock.releaseLock(); } catch (e) {}
  }
}

/**
 * Ringkasan idempoten untuk putaway yang sudah pernah diproses.
 *
 * Tidak ada stok, kartu stok, atau kolom Inbound_Log yang diubah. Snapshot
 * stok hanya dibaca untuk pelaporan (best-effort) agar retry webhook AppSheet
 * tetap sukses tanpa memproses stok dua kali.
 *
 * @param {string} warehouse Kode gudang EPIC/GEA.
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang.
 * @param {{idInbound: string, kodeSku: string, namaBarang: string, lokasiRak: string}} summary Data baris inbound.
 * @return {Object} Ringkasan putaway idempoten.
 */
function inboundPutawayAlreadyCompleted_(warehouse, spreadsheet, summary) {
  let saldoAktif = 0;
  let stokKarantina = 0;

  if (summary.kodeSku) {
    try {
      const stock = getStockSnapshot_(spreadsheet, summary.kodeSku);
      saldoAktif = stock.saldoAwal;
      stokKarantina = stock.stokKarantina;
    } catch (error) {
      // Snapshot bersifat informatif; kegagalan baca tidak boleh membuat retry gagal.
    }
  }

  return {
    warehouse: warehouse,
    idInbound: summary.idInbound,
    kodeSku: summary.kodeSku,
    namaBarang: summary.namaBarang,
    lokasiRak: summary.lokasiRak,
    saldoAwal: saldoAktif,
    qtyMasuk: 0,
    qtyKarantina: 0,
    saldoAkhir: saldoAktif,
    stokKarantinaAkhir: stokKarantina,
    idMutasi: null,
    status: 'PUTAWAY_COMPLETED',
    message: 'Sudah diproses sebelumnya',
    alreadyProcessed: true,
    idempotent: true
  };
}

/**
 * Entry point semantik untuk putaway inbound.
 *
 * Dipakai routing INBOUND_PUTAWAY (WebApp maupun webhook AppSheet) dan
 * meneruskan seluruh perilaku ke executePutaway, termasuk validasi idempoten.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan hasil putaway.
 */
function putawayInbound(ctx) {
  return executePutaway(ctx);
}

/**
 * Sinkronisasi massal inbound yang lebih dulu ditandai selesai oleh AppSheet.
 * Referensi pada Kartu_Stok menjadi pagar idempotensi selama seluruh batch.
 *
 * @param {string} dbId ID spreadsheet gudang atau kode EPIC/GEA.
 * @param {string} userEmail PIC pencatat mutasi.
 * @return {{syncedCount: number, processedIds: Array<string>}}
 */
function syncCompletedPutawayFromSheet(dbId, userEmail, options) {
  const putawayOptions = options && typeof options === 'object' ? options : null;
  const lock = LockService.getScriptLock();

  try {
    if (!lock.tryLock(15000)) {
      throw createAppError(503, 'Sinkronisasi putaway sedang berjalan. Coba lagi beberapa saat.');
    }

    let warehouse = '';
    let spreadsheet;
    const requestedDbId = normalizeText_(dbId);
    OPERATIONAL_WAREHOUSE_CODES.some(function (code) {
      const config = getWarehouseConfig(code);
      if (requestedDbId.toUpperCase() === code || requestedDbId === config.sheetId) {
        warehouse = code;
        spreadsheet = SpreadsheetApp.openById(config.sheetId);
        return true;
      }
      return false;
    });

    if (!spreadsheet) {
      throw createAppError(400, 'dbId gudang operasional tidak valid.');
    }

    const inboundSheet = ensureInboundLogLayout_(spreadsheet);
    const inboundRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.INBOUND_LOG);
    const kartuRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
    const kartuSheet = kartuRecords.sheet;
    const stokRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);
    const stokSheet = stokRecords.sheet;
    const inboundLastRow = inboundSheet.getLastRow();
    const inboundValues = inboundLastRow > 1
      ? inboundSheet.getRange(2, 1, inboundLastRow - 1, 12).getValues()
      : [];
    const recordedRefs = new Set();
    const recordedByType = {};
    const referenceColumns = kartuRecords.headers
      .map(function (header, index) {
        return KARTU_STOK_REFERENCE_HEADERS.some(function (candidate) {
          return normalizeSheetHeaderKey_(candidate) === normalizeSheetHeaderKey_(header);
        }) ? index : -1;
      })
      .filter(function (index) { return index >= 0; });
    const keteranganColumn = kartuRecords.headers
      .map(function (header, index) {
        return normalizeSheetHeaderKey_(header) === normalizeSheetHeaderKey_('Keterangan') ? index : -1;
      })
      .filter(function (index) { return index >= 0; })[0];
    const kartuLastRow = kartuSheet.getLastRow();
    const existingInboundByRefSku = {};
    const duplicateInboundByRefSku = {};
    const kartuQtyIndex = kartuRecords.headerIndex.Qty_Masuk;
    const kartuSaldoIndex = kartuRecords.headerIndex.Saldo_Akhir;
    const kartuSkuIndex = kartuRecords.headerIndex.Kode_SKU;
    const kartuDisplayValues = kartuLastRow > 1
      ? kartuSheet.getRange(2, 1, kartuLastRow - 1, kartuRecords.headers.length).getDisplayValues()
      : [];

    if (kartuDisplayValues.length && referenceColumns.length) {
      kartuDisplayValues.forEach(function (row, rowIndex) {
        const jenisIndex = kartuRecords.headerIndex.Jenis_Transaksi;
        const jenisKey = jenisIndex === undefined ? '' : normalizeText_(row[jenisIndex]).toUpperCase();
        const rowSku = kartuSkuIndex === undefined ? '' : normalizeText_(row[kartuSkuIndex]).toUpperCase();
        const typedReferences = [];

        if (referenceColumns.length && (jenisKey === 'INBOUND' || jenisKey === 'KARANTINA' || jenisKey === 'DUPLICATE_INBOUND')) {
          referenceColumns.forEach(function (index) {
            const refValue = normalizeText_(row[index]).toUpperCase();
            if (refValue) typedReferences.push(refValue);
          });
        }

        // Dedupe KARANTINA/INBOUND juga mengenali referensi pada kolom legacy.
        typedReferences.forEach(function (refKey) {
          if (!recordedByType[jenisKey]) recordedByType[jenisKey] = new Set();
          recordedByType[jenisKey].add(refKey);
        });

        referenceColumns.forEach(function (index) {
          const value = normalizeText_(row[index]);
          if (!value) return;

          const upper = value.toUpperCase();
          recordedRefs.add(upper);

          const refSkuKey = upper + '|' + rowSku;

          // Baris DUPLICATE_INBOUND tetap dianggap "sudah tercatat" agar sync
          // tidak membuat baris INBOUND baru lagi.
          if (jenisKey === 'DUPLICATE_INBOUND' && rowSku) {
            duplicateInboundByRefSku[refSkuKey] = true;
          }

          // Peta baris INBOUND eksisting dipakai untuk upsert Qty_RCV:
          // jangan menambah baris baru, cukup sesuaikan baris lama + delta.
          if (jenisKey === 'INBOUND' && rowSku && !existingInboundByRefSku[refSkuKey]) {
            existingInboundByRefSku[refSkuKey] = {
              rowNumber: rowIndex + 2,
              values: row.slice(),
              qty: kartuQtyIndex === undefined ? 0 : toNumber_(row[kartuQtyIndex]),
              saldoAkhir: kartuSaldoIndex === undefined ? 0 : toNumber_(row[kartuSaldoIndex]),
              sku: rowSku
            };
          }

          // Simpan token utuh agar pencocokan teks bebas seperti
          // "Putaway INB-1 selesai" tetap sadar batas ID tanpa .some() O(n).
          upper.split(/[^A-Z0-9_-]+/).forEach(function (token) {
            if (token) recordedRefs.add(token);
          });
        });
      });
    }

    /**
     * True bila ID sudah pernah tercatat pada referensi/keterangan Kartu_Stok.
     * Pencocokan memakai batas token agar "INB-1" tidak dianggap sama dengan
     * "INB-10" pada kolom teks bebas.
     *
     * @param {string} idInbound ID inbound yang diperiksa.
     * @return {boolean} True bila mutasi sudah pernah dicatat.
     */
    function isAlreadyRecorded_(idInbound) {
      return recordedRefs.has(normalizeText_(idInbound).toUpperCase());
    }

    const stockMap = {};
    stokRecords.rows.forEach(function (row) {
      const key = normalizeText_(row.record.Kode_SKU).toUpperCase();
      if (!key || stockMap[key]) return;
      stockMap[key] = {
        rowNumber: row.rowNumber,
        record: row.record,
        balance: toNumber_(row.record.Stok_Aktif)
      };
    });

    const processedIds = [];
    const processedBatchRefSku = new Set();
    const timestamp = currentTimestamp_();
    const pic = normalizeText_(userEmail) || 'AppSheet Mobile';
    const newKartuRows = [];
    const changedKartuRows = [];
    const changedKartuValues = [];
    const changedStockRows = [];
    const changedStockValues = [];
    const pendingStockRowsByKey = {};
    const changedInboundRows = [];
    const changedInboundValues = [];
    const quarantineOverrideByRef = {};
    const inboundFieldUpdatesByRow = {};
    const baseMutasiId = generateSequenceId_(kartuRecords, 'ID_Mutasi', 'MUT');
    const mutasiMatch = baseMutasiId.match(/^(.*-)(\d+)$/);
    const mutasiPrefix = mutasiMatch ? mutasiMatch[1] : baseMutasiId.replace(/\d+$/, '');
    let mutasiSequence = mutasiMatch ? parseInt(mutasiMatch[2], 10) : 0;

    /**
     * ID mutasi berikutnya tanpa membaca ulang Kartu_Stok pada setiap baris.
     * @return {string} ID mutasi berurutan.
     */
    function nextMutasiId_() {
      const id = mutasiPrefix + String(mutasiSequence).padStart(3, '0');
      mutasiSequence += 1;
      return id;
    }

    // RECEIVED masih transit/QC (belum putaway final) sehingga tidak boleh
    // otomatis menambah Stok_Aktif lewat sync.
    const SYNC_ACTIVE_STATUSES = ['PUTAWAY_COMPLETED', 'QC_COMPLETED', 'COMPLETED'];

    inboundValues.forEach(function (row, index) {
      if (SYNC_ACTIVE_STATUSES.indexOf(normalizeText_(row[9]).toUpperCase()) === -1) return;
      const idInbound = normalizeText_(row[0]);
      if (!idInbound) return;

      const sku = normalizeText_(row[4]);
      const idKey = idInbound.toUpperCase();
      const skuKey = sku.toUpperCase();
      const refSkuKey = idKey + '|' + skuKey;
      if (!sku || processedBatchRefSku.has(refSkuKey)) return;

      // Qty_RCV menjadi sumber utama (termasuk saat diedit ulang). Untuk baris
      // INBOUND yang sudah ada, terapkan hanya selisihnya agar tidak dobel.
      const inboundRecordRow = inboundRecords.rows.filter(function (item) { return item.rowNumber === index + 2; })[0];
      const sourceRecord = inboundRecordRow ? inboundRecordRow.record : {
        Qty_RCV: row[6],
        Qty_QC_Pass: row[7],
        Qty_Karantina: row[8]
      };
      const outcome = resolveInboundPutawayOutcome_(sourceRecord, putawayOptions || {});
      const qtyBaru = outcome.qtyQcPass;
      const qtyKarantinaBaru = putawayOptions
        ? outcome.qtyKarantina
        : Math.max(0, toNumber_(sourceRecord.Qty_Karantina));
      const keteranganFinal = putawayOptions
        ? composeInboundKeterangan_(
            sourceRecord.Keterangan,
            putawayOptions.keterangan,
            outcome.lebihQty,
            outcome.kurangQty
          )
        : '';
      const inboundFieldUpdates = {};

      if (putawayOptions) {
        if (inboundRecords.headerIndex.Qty_QC_Pass !== undefined &&
            Math.max(0, toNumber_(sourceRecord.Qty_QC_Pass)) !== qtyBaru) {
          inboundFieldUpdates.Qty_QC_Pass = qtyBaru;
        }
        if (inboundRecords.headerIndex.Qty_Karantina !== undefined &&
            Math.max(0, toNumber_(sourceRecord.Qty_Karantina)) !== qtyKarantinaBaru) {
          inboundFieldUpdates.Qty_Karantina = qtyKarantinaBaru;
        }
        if (inboundRecords.headerIndex.Keterangan !== undefined &&
            keteranganFinal &&
            keteranganFinal !== normalizeText_(sourceRecord.Keterangan)) {
          inboundFieldUpdates.Keterangan = keteranganFinal;
        }

        quarantineOverrideByRef[idKey] = qtyKarantinaBaru;
        inboundFieldUpdatesByRow[index + 2] = inboundFieldUpdates;
      }

      const hasFieldUpdates = Object.keys(inboundFieldUpdates).length > 0;
      const existingInbound = existingInboundByRefSku[refSkuKey] || null;
      const hasDuplicateInbound = duplicateInboundByRefSku[refSkuKey] === true;
      const deltaInbound = existingInbound ? qtyBaru - existingInbound.qty : qtyBaru;

      processedBatchRefSku.add(refSkuKey);
      // Jika pasangan ID+SKU sudah ditandai DUPLICATE_INBOUND oleh reconcile,
      // jangan append baris INBOUND baru lagi.
      if (!existingInbound && hasDuplicateInbound) return;
      if (!existingInbound && qtyBaru <= 0 && !hasFieldUpdates) return;
      // No-op total: tidak tulis Kartu_Stok dan tidak ubah Stok_Gudang.
      if (existingInbound && deltaInbound === 0 && !hasFieldUpdates) return;

      // Untuk baris baru qty = qtyBaru; untuk upsert qty = delta yang
      // diterapkan ke Stok_Gudang.
      const qty = deltaInbound;

      const key = sku.toUpperCase();
      let stock = stockMap[key];
      const existingLocation = stock ? normalizeText_(stock.record.Lokasi_Rak) : '';
      const lokasiRak = String(row[11] == null ? '' : row[11]).trim() || existingLocation || 'STAGING';

      if (!stock) {
        const newRecord = {
          ID_Gudang: warehouse,
          Kode_SKU: sku,
          Nama_Barang: normalizeText_(row[5]),
          Lokasi_Rak: lokasiRak,
          Stok_Aktif: 0,
          Stok_Karantina: 0,
          Last_Update: timestamp
        };
        const rowNumber = stokSheet.getLastRow() + 1 + Object.keys(pendingStockRowsByKey).length;
        stock = {
          rowNumber: rowNumber,
          record: newRecord,
          balance: 0
        };
        stockMap[key] = stock;
        pendingStockRowsByKey[key] = true;
        changedStockRows.push({ rowNumber: rowNumber });
        changedStockValues.push(null);
      }

      const saldoAwal = stock.balance;
      const saldoAkhir = saldoAwal + qty;
      const stockUpdate = {
        ID_Gudang: warehouse,
        Nama_Barang: normalizeText_(row[5]) || stock.record.Nama_Barang,
        Lokasi_Rak: lokasiRak,
        Stok_Aktif: saldoAkhir,
        Last_Update: timestamp
      };
      const existingStockRow = pendingStockRowsByKey[key] ? null : stokRecords.rows.filter(function (item) { return item.rowNumber === stock.rowNumber; })[0];
      if (existingStockRow) {
        const index = changedStockRows.findIndex(function (item) { return item.rowNumber === stock.rowNumber; });
        const values = stokRecords.headers.map(function (header) {
          return Object.prototype.hasOwnProperty.call(stockUpdate, header) ? stockUpdate[header] : (existingStockRow.record[header] === undefined ? '' : existingStockRow.record[header]);
        });
        if (index >= 0) changedStockValues[index] = values;
        else { changedStockRows.push(existingStockRow); changedStockValues.push(values); }
      } else {
        Object.keys(stockUpdate).forEach(function (header) { stock.record[header] = stockUpdate[header]; });
        const pendingIndex = changedStockRows.findIndex(function (item) { return item.rowNumber === stock.rowNumber; });
        changedStockValues[pendingIndex] = stokRecords.headers.map(function (header) { return stock.record[header] === undefined ? '' : stock.record[header]; });
      }
      stock.balance = saldoAkhir;
      stock.record.Lokasi_Rak = lokasiRak;
      stock.record.Nama_Barang = normalizeText_(row[5]) || stock.record.Nama_Barang;

      if (existingInbound) {
        if (kartuQtyIndex === undefined || kartuSaldoIndex === undefined) {
          throw createAppError(500, 'Kolom Qty_Masuk/Saldo_Akhir tidak ditemukan pada tab Kartu_Stok.');
        }

        const values = existingInbound.values.slice();
        values[kartuQtyIndex] = qtyBaru;
        values[kartuSaldoIndex] = existingInbound.saldoAkhir + deltaInbound;
        changedKartuRows.push({ rowNumber: existingInbound.rowNumber });
        changedKartuValues.push(values);

        existingInbound.qty = qtyBaru;
        existingInbound.saldoAkhir += deltaInbound;
      } else {
        const kartuRecord = {
          ID_Mutasi: nextMutasiId_(),
          Tanggal: normalizeKartuStokTanggal_(row[1], timestamp),
          Kode_SKU: normalizeText_(sku),
          Referensi_ID: normalizeText_(idInbound),
          Jenis_Transaksi: 'INBOUND',
          Saldo_Awal: saldoAwal,
          Qty_Masuk: qtyBaru,
          Qty_Keluar: 0,
          Saldo_Akhir: saldoAkhir,
          PIC: pic
        };

        // Keterangan diisi hanya bila kolomnya tersedia agar skema 10 kolom lama
        // tetap valid tanpa perubahan struktur.
        if (keteranganColumn !== undefined) {
          const fieldUpdate = inboundFieldUpdatesByRow[index + 2];
          kartuRecord[kartuRecords.headers[keteranganColumn]] =
            (fieldUpdate && fieldUpdate.Keterangan)
              ? fieldUpdate.Keterangan
              : ('Putaway ke ' + lokasiRak);
        }

        newKartuRows.push(kartuRecords.headers.map(function (header) {
          if (!header) return '';
          return Object.prototype.hasOwnProperty.call(kartuRecord, header) ? kartuRecord[header] : '';
        }));
      }

      if (inboundRecordRow) {
        const inboundValuesRow = inboundRecords.headers.map(function (header) {
          if (header === 'Lokasi_Rak') return lokasiRak;
          if (inboundFieldUpdates[header] !== undefined) return inboundFieldUpdates[header];
          return inboundRecordRow.record[header] === undefined ? '' : inboundRecordRow.record[header];
        });
        changedInboundRows.push(inboundRecordRow);
        changedInboundValues.push(inboundValuesRow);
      }
      recordedRefs.add(idInbound.toUpperCase());
      if (!recordedByType.INBOUND) recordedByType.INBOUND = new Set();
      recordedByType.INBOUND.add(idInbound.toUpperCase());
      processedIds.push(idInbound);
    });

    // ------- Backfill karantina dari Inbound_Log ke Kartu_Stok & Stok_Gudang -------
    // Scan baris Inbound_Log status selesai dengan Qty_Karantina > 0 yang belum
    // memiliki catatan KARANTINA di Kartu_Stok, lalu catat dan perbarui saldo.
    {
      const kartuValues = kartuDisplayValues;

      // Dapatkan indeks kolom Referensi_ID dan Jenis_Transaksi di Kartu_Stok
      const refIdx = kartuRecords.headers.indexOf('Referensi_ID');
      const jenisIdx = kartuRecords.headers.indexOf('Jenis_Transaksi');

      inboundValues.forEach(function (row, index) {
        const status = normalizeText_(row[9]).toUpperCase(); // Status_Inbound
        if (SYNC_ACTIVE_STATUSES.indexOf(status) === -1) return;
        const idInbound = normalizeText_(row[0]);
        if (!idInbound) return;
        const qtyKarantina = Object.prototype.hasOwnProperty.call(quarantineOverrideByRef, idInbound.toUpperCase())
          ? quarantineOverrideByRef[idInbound.toUpperCase()]
          : toNumber_(row[8]); // Qty_Karantina
        if (!qtyKarantina || qtyKarantina <= 0) return;

        // Cek apakah baris KARANTINA sudah ada berdasarkan Referensi_ID
        const alreadyKarantina = kartuValues.some(function (kr) {
          if (refIdx >= 0 && jenisIdx >= 0) {
            const ref = normalizeText_(kr[refIdx]).toUpperCase();
            const jenis = normalizeText_(kr[jenisIdx]).toUpperCase();
            return ref === normalizeText_(idInbound).toUpperCase() && jenis === 'KARANTINA';
          }
          return false;
        });
        if (alreadyKarantina || (recordedByType.KARANTINA && recordedByType.KARANTINA.has(idInbound.toUpperCase()))) return;

        // Dapatkan SKU dan lokasi dari baris inbound
        const sku = normalizeText_(row[4]);
        if (!sku) return;

        const lokasiRak = String(row[11] == null ? '' : row[11]).trim() || 'STAGING';

        // Cari atau buat baris Stok_Gudang untuk SKU ini
        let stock = stockMap[sku.toUpperCase()];
        if (!stock) {
          const newRecord = {
            ID_Gudang: warehouse,
            Kode_SKU: sku,
            Nama_Barang: normalizeText_(row[5]),
            Lokasi_Rak: lokasiRak,
            Stok_Aktif: 0,
            Stok_Karantina: 0,
            Last_Update: timestamp
          };
          const rowNumber = stokSheet.getLastRow() + 1 + Object.keys(pendingStockRowsByKey).length;
          stock = {
            rowNumber: rowNumber,
            record: newRecord,
            balance: 0
          };
          stockMap[sku.toUpperCase()] = stock;
          pendingStockRowsByKey[sku.toUpperCase()] = true;
          changedStockRows.push({ rowNumber: rowNumber });
          changedStockValues.push(null);
        }

        const saldoAwalGudang = stock.balance;
        const karantinaBaru = inboundValues.reduce(function (sum, inboundRow) {
          const statusInbound = normalizeText_(inboundRow[9]).toUpperCase();
          if (normalizeText_(inboundRow[4]).toUpperCase() !== sku.toUpperCase()) return sum;
          if (SYNC_ACTIVE_STATUSES.indexOf(statusInbound) === -1) return sum;
          const refKey = normalizeText_(inboundRow[0]).toUpperCase();
          const qtyRow = Object.prototype.hasOwnProperty.call(quarantineOverrideByRef, refKey)
            ? quarantineOverrideByRef[refKey]
            : Math.max(0, toNumber_(inboundRow[8]));
          return sum + qtyRow;
        }, 0);

        // Perbarui Stok_Karantina di Stok_Gudang.
        // Stok_Aktif harus memakai saldo aktif hasil putaway (stock.balance),
        // bukan stock.record.Stok_Aktif yang belum tentu tersinkron setelah
        // batch INBOUND ditulis ke sheet.
        const stockUpdate = {
          ID_Gudang: warehouse,
          Nama_Barang: normalizeText_(row[5]) || stock.record.Nama_Barang,
          Lokasi_Rak: lokasiRak,
          Stok_Aktif: stock.balance,
          Stok_Karantina: karantinaBaru,
          Last_Update: timestamp
        };
        const existingStockRow = pendingStockRowsByKey[sku.toUpperCase()] ? null : stokRecords.rows.filter(function (item) { return item.rowNumber === stock.rowNumber; })[0];
        if (existingStockRow) {
          const idx = changedStockRows.findIndex(function (item) { return item.rowNumber === stock.rowNumber; });
          const values = stokRecords.headers.map(function (header) {
            return Object.prototype.hasOwnProperty.call(stockUpdate, header) ? stockUpdate[header] : (existingStockRow.record[header] === undefined ? '' : existingStockRow.record[header]);
          });
          if (idx >= 0) changedStockValues[idx] = values;
          else { changedStockRows.push(existingStockRow); changedStockValues.push(values); }
        } else {
          Object.keys(stockUpdate).forEach(function (header) { stock.record[header] = stockUpdate[header]; });
          const pendingIdx = changedStockRows.findIndex(function (item) { return item.rowNumber === stock.rowNumber; });
          changedStockValues[pendingIdx] = stokRecords.headers.map(function (header) { return stock.record[header] === undefined ? '' : stock.record[header]; });
        }
        stock.record.Stok_Aktif = stock.balance;
        stock.record.Stok_Karantina = karantinaBaru;

        // Tulis baris KARANTINA ke Kartu_Stok
        const kartuRecord = {
          ID_Mutasi: nextMutasiId_(),
          Tanggal: normalizeKartuStokTanggal_(row[1], timestamp),
          Kode_SKU: sku,
          Referensi_ID: normalizeText_(idInbound),
          Jenis_Transaksi: 'KARANTINA',
          Saldo_Awal: saldoAwalGudang,
          Qty_Masuk: qtyKarantina,
          Qty_Keluar: 0,
          Saldo_Akhir: saldoAwalGudang,
          PIC: pic
        };

        // Keterangan opsional
        if (keteranganColumn !== undefined) {
          const fieldUpdate = inboundFieldUpdatesByRow[index + 2];
          kartuRecord[kartuRecords.headers[keteranganColumn]] =
            (fieldUpdate && fieldUpdate.Keterangan)
              ? fieldUpdate.Keterangan
              : ('Karantina dari ' + idInbound);
        }

        newKartuRows.push(kartuRecords.headers.map(function (header) {
          if (!header) return '';
          return Object.prototype.hasOwnProperty.call(kartuRecord, header) ? kartuRecord[header] : '';
        }));
        if (!recordedByType.KARANTINA) recordedByType.KARANTINA = new Set();
        recordedByType.KARANTINA.add(idInbound.toUpperCase());

        recordedRefs.add(idInbound.toUpperCase());
        processedIds.push(idInbound);
      });
    }

    // Baris Stok_Gudang duplikat untuk SKU yang sama tidak boleh menyimpan
    // saldo basi. Baris pertama tetap menjadi baris kanonik; semua baris
    // duplikatnya dikoreksi ke 0 agar tidak dihitung dua kali oleh pembacaan
    // stok maupun Kartu_Stok.
    Object.keys(stockMap).forEach(function (key) {
      const canonical = stockMap[key];
      stokRecords.rows.forEach(function (row) {
        if (normalizeText_(row.record.Kode_SKU).toUpperCase() !== key) return;
        if (row.rowNumber === canonical.rowNumber) return;
        if (changedStockRows.some(function (item) { return item.rowNumber === row.rowNumber; })) return;

        const values = stokRecords.headers.map(function (header) {
          if (header === 'Stok_Aktif' || header === 'Stok_Karantina') return 0;
          if (header === 'Last_Update') return timestamp;
          return row.record[header] === undefined ? '' : row.record[header];
        });
        changedStockRows.push(row);
        changedStockValues.push(values);
      });
    });

    // Tulis seluruh mutasi baru dalam satu panggilan agar tidak terjadi
    // pembacaan/pengurutan ulang Kartu_Stok per baris (O(n²)).
    if (changedKartuRows.length > 0) {
      writeInboundRowsByNumber_(kartuRecords, changedKartuRows, changedKartuValues);
    }
    if (newKartuRows.length > 0) {
      kartuSheet
        .getRange(kartuLastRow + 1, 1, newKartuRows.length, kartuRecords.headers.length)
        .setValues(newKartuRows);
      invalidateSheetRecordsCache_(kartuRecords);
    }
    writeInboundRowsByNumber_(stokRecords, changedStockRows, changedStockValues);
    writeInboundRowsByNumber_(inboundRecords, changedInboundRows, changedInboundValues);

    // Backfill/refresh layer FIFO untuk seluruh inbound final. Layer_Key
    // idempoten sehingga sync berulang tidak menambah qty. Baris yang sudah
    // ditandai DUPLICATE_INBOUND dikecualikan karena tidak menambah stok.
    try {
      const inboundRecordByRowNumber = {};
      inboundRecords.rows.forEach(function (entry) {
        inboundRecordByRowNumber[entry.rowNumber] = entry.record;
      });

      const hppPlans = [];

      inboundValues.forEach(function (row, index) {
        if (SYNC_ACTIVE_STATUSES.indexOf(normalizeText_(row[9]).toUpperCase()) === -1) return;

        const idInbound = normalizeText_(row[0]);
        const sku = normalizeText_(row[4]);
        if (!idInbound || !sku) return;

        const refSkuKey = idInbound.toUpperCase() + '|' + sku.toUpperCase();
        if (duplicateInboundByRefSku[refSkuKey] === true) return;

        const sourceRecord = inboundRecordByRowNumber[index + 2] || {
          Qty_RCV: row[6],
          Qty_QC_Pass: row[7],
          Qty_Karantina: row[8]
        };
        const outcome = resolveInboundPutawayOutcome_(sourceRecord, putawayOptions || {});
        const idKey = idInbound.toUpperCase();
        const qtyKarantina = Object.prototype.hasOwnProperty.call(quarantineOverrideByRef, idKey)
          ? quarantineOverrideByRef[idKey]
          : Math.max(0, toNumber_(sourceRecord.Qty_Karantina));

        hppPlans.push({
          idInbound: idInbound,
          kodeSku: sku,
          qtyAktif: outcome.qtyQcPass,
          qtyKarantina: qtyKarantina,
          tanggal: row[1],
          referensiPo: row[2]
        });
      });

      writeInboundHppLayers_(warehouse, hppPlans, putawayOptions && putawayOptions.hargaHpp, pic);
    } catch (hppError) {
      console.warn('[INBOUND][HPP][SYNC] Gagal menyinkronkan layer: ' +
        (hppError && hppError.message ? hppError.message : String(hppError)));
    }

    return {
      status: 'success',
      syncedCount: processedIds.length,
      processedIds: processedIds
    };
  } finally {
    try { SpreadsheetApp.flush(); } catch (e) {}
    try { if (lock.hasLock()) lock.releaseLock(); } catch (e) {}
  }
}

/**
 * Membuat layer FIFO inbound secara idempoten untuk satu atau beberapa baris.
 *
 * Aman dipanggil ketika HppService belum dimuat (unit test lama): integrasi
 * dilewati tanpa mengubah perilaku stok. Layer AKTIF dan KARANTINA memakai
 * Layer_Key ENTITAS|INBOUND|ID_Inbound|Kode_SKU|Status sehingga putaway ulang
 * atau retry sync tidak menggandakan qty.
 *
 * @param {string} warehouse Kode EPIC/GEA.
 * @param {Array<Object>} rows Baris { idInbound, kodeSku, qtyAktif, qtyKarantina, tanggal, referensiPo }.
 * @param {*} hargaInput Harga eksplisit opsional.
 * @param {string} pic Nama pelaku.
 * @return {{created: number, skipped: number}} Ringkasan.
 */
function writeInboundHppLayers_(warehouse, rows, hargaInput, pic) {
  const result = { created: 0, skipped: 0 };
  const entitas = normalizeText_(warehouse).toUpperCase();

  if (typeof HppService === 'undefined' || !HppService || typeof HppService.createLayer !== 'function') {
    return result;
  }

  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(entitas) === -1) return result;

  if (typeof resolveInboundUnitCost_ !== 'function') return result;

  const actor = normalizeText_(pic) || 'Sistem HPP';
  const skuSet = {};

  (rows || []).forEach(function (item) {
    const sku = normalizeText_(item.kodeSku).toUpperCase();
    const idInbound = normalizeText_(item.idInbound);

    if (!sku || !idInbound) return;

    const hargaHpp = resolveInboundUnitCost_({
      entitas: entitas,
      kodeSku: sku,
      referensiPo: item.referensiPo,
      hargaInput: hargaInput
    });
    const tanggalMasuk = normalizeText_(item.tanggal) || currentTimestamp_();
    const entries = [
      { status: 'AKTIF', qty: Math.max(0, toNumber_(item.qtyAktif)) },
      { status: 'KARANTINA', qty: Math.max(0, toNumber_(item.qtyKarantina)) }
    ];

    entries.forEach(function (entry) {
      if (!(entry.qty > 0)) return;

      const layer = HppService.createLayer({
        entitas: entitas,
        layerKey: entitas + '|INBOUND|' + idInbound + '|' + sku + '|' + entry.status,
        kodeSku: sku,
        tanggalMasuk: tanggalMasuk,
        referensiId: idInbound,
        jenisSumber: 'INBOUND',
        statusStok: entry.status,
        qtyMasuk: entry.qty,
        hargaHpp: hargaHpp
      });

      if (layer && layer.created) result.created++;
      else if (layer && layer.existed) result.skipped++;
    });

    skuSet[sku] = true;
  });

  Object.keys(skuSet).forEach(function (sku) {
    HppService.refresh(entitas, sku, actor);
  });

  return result;
}

/** Batch write blok baris kontigu untuk sinkronisasi inbound. */
function writeInboundRowsByNumber_(records, rows, values) {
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

const InboundService = {
  getInboundList: getInboundList,
  getPendingPutaway: getPendingPutaway,
  executePutaway: executePutaway,
  putawayInbound: putawayInbound,
  syncCompletedPutawayFromSheet: syncCompletedPutawayFromSheet
};
