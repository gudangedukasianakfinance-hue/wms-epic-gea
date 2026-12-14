/**
 * ProcurementService.gs
 * ---------------------------------------------------------------------------
 * Modul 6 — Pengajuan Pemesanan & Surat Kesepakatan.
 *
 * Satu dokumen pengajuan direpresentasikan oleh beberapa baris item pada tab
 * Pengajuan_Order yang berbagi No_Surat yang sama. Nomor surat dibuat otomatis
 * berurutan per tahun dengan format:
 *   XX/GEA-SK/WRH/BULAN_ROMAWI/TAHUN   (DENGAN_KESEPAKATAN, gudang GEA)
 *   XX/GEA-PR/WRH/BULAN_ROMAWI/TAHUN   (TANPA_KESEPAKATAN, gudang GEA)
 *   XX/EPIC-SK/WRH/BULAN_ROMAWI/TAHUN  (DENGAN_KESEPAKATAN, gudang EPIC)
 *   XX/EPIC-PR/WRH/BULAN_ROMAWI/TAHUN  (TANPA_KESEPAKATAN, gudang EPIC)
 */

const PROCUREMENT_HEADERS = [
  'ID_Pengajuan',
  'No_Surat',
  'Jenis_Pengajuan',
  'Tanggal',
  'Perihal',
  'Pihak_Pertama_Nama',
  'Pihak_Pertama_Jabatan',
  'Pihak_Kedua_Nama',
  'Pihak_Kedua_Jabatan',
  'Kode_SKU',
  'Nama_Barang',
  'Qty',
  'Harga_Satuan',
  'Subtotal',
  'Persen_DP',
  'Durasi_Hari',
  'Status_Pengajuan',
  'Diajukan_Oleh',
  'Approved_By'
];

const PROCUREMENT_ROMAN_MONTHS = [
  'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'
];

const PROCUREMENT_JENIS = {
  TANPA_KESEPAKATAN: 'TANPA_KESEPAKATAN',
  DENGAN_KESEPAKATAN: 'DENGAN_KESEPAKATAN'
};

const PROCUREMENT_JENIS_SUFFIX = {
  TANPA_KESEPAKATAN: 'PR',
  DENGAN_KESEPAKATAN: 'SK'
};

const PROCUREMENT_DEFAULT_JENIS = PROCUREMENT_JENIS.DENGAN_KESEPAKATAN;

/** Batas tunggu ScriptLock saat approval (klik ganda / bersamaan). */
const PROCUREMENT_LOCK_TIMEOUT_MS = 15000;

/**
 * Status Inbound_Log untuk baris rencana terima hasil approval pengajuan.
 *
 * Baris ditulis dengan status "PENDING" (belum RCV & QC). InboundService
 * mengenali "PENDING" dan "PENDING_PUTAWAY" sebagai status pending, sehingga
 * putaway WebApp dan baris hasil AppSheet (PENDING_PUTAWAY/PUTAWAY_COMPLETED)
 * tetap berjalan normal.
 */
const PROCUREMENT_INBOUND_PENDING_STATUS = 'PENDING';

/**
 * Memastikan tab Pengajuan_Order tersedia pada spreadsheet gudang.
 *
 * Jika tab belum ada, tab dibuat beserta header kolom A–S. Jika tab sudah ada
 * tetapi belum memiliki kolom Jenis_Pengajuan (data lama), kolom disisipkan
 * sebelum Tanggal dan seluruh baris lama diisi default DENGAN_KESEPAKATAN.
 * Dengan begitu data lama tetap terbaca tanpa kehilangan kolom.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang EPIC/GEA.
 * @return {Sheet} Tab Pengajuan_Order.
 */
function ensureProcurementSheet(spreadsheet) {
  if (!spreadsheet) {
    throw createAppError(500, 'Spreadsheet gudang tidak tersedia.');
  }

  const tabName = CONFIG.TABS.PENGAJUAN_ORDER;
  let sheet = spreadsheet.getSheetByName(tabName);

  if (!sheet) {
    try {
      sheet = spreadsheet.insertSheet(tabName);
    } catch (error) {
      sheet = spreadsheet.getSheetByName(tabName);
      if (!sheet) throw error;
    }
  }

  if (sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) {
    sheet.getRange(1, 1, 1, PROCUREMENT_HEADERS.length).setValues([PROCUREMENT_HEADERS]);
  } else {
    migrateProcurementSheet_(sheet);
  }
  invalidateSheetRecordsCache_(sheet);

  if (!sheet.getFrozenRows || sheet.getFrozenRows() < 1) {
    sheet.setFrozenRows(1);
  }

  return sheet;
}

/**
 * Menyelaraskan header tab Pengajuan_Order lama tanpa menghapus data.
 *
 * Langkah:
 * 1. Sisipkan kolom Jenis_Pengajuan sebelum Tanggal (atau setelah No_Surat)
 *    bila belum ada, lalu isi baris lama dengan DENGAN_KESEPAKATAN.
 * 2. Tambahkan header wajib lain yang belum ada di kolom paling kanan.
 *
 * @param {Sheet} sheet Tab Pengajuan_Order.
 * @return {void}
 */
function migrateProcurementSheet_(sheet) {
  let headers = readProcurementHeaders_(sheet);

  if (!hasProcurementHeader_(headers, 'Jenis_Pengajuan')) {
    ensureProcurementJenisColumn_(sheet, headers);
    headers = readProcurementHeaders_(sheet);
  }

  const missing = PROCUREMENT_HEADERS.filter(function (header) {
    return !hasProcurementHeader_(headers, header);
  });

  if (missing.length) {
    sheet
      .getRange(1, Math.max(headers.length, 1) + 1, 1, missing.length)
      .setValues([missing]);
    invalidateSheetRecordsCache_(sheet);
  }
}

/**
 * Menambahkan kolom Jenis_Pengajuan pada tab lama.
 *
 * Percobaan pertama menyisipkan kolom di posisi semestinya (sebelum Tanggal).
 * Bila penyisipan tidak dapat dilakukan, kolom ditambahkan di paling kanan
 * agar data lama tetap utuh dan pembacaan berbasis header tetap bekerja.
 *
 * @param {Sheet} sheet Tab Pengajuan_Order.
 * @param {Array<string>} headers Header saat ini.
 * @return {void}
 */
function ensureProcurementJenisColumn_(sheet, headers) {
  const insertPosition = resolveProcurementJenisPosition_(headers);
  let inserted = false;

  try {
    sheet.insertColumnBefore(insertPosition);
    inserted = true;
  } catch (error) {
    inserted = false;
  }

  const column = inserted ? insertPosition : Math.max(headers.length, 1) + 1;

  sheet.getRange(1, column).setValue('Jenis_Pengajuan');
  blankFillProcurementColumn_(sheet, column, PROCUREMENT_DEFAULT_JENIS);
  invalidateSheetRecordsCache_(sheet);
}

/**
 * @param {Sheet} sheet Tab sumber.
 * @return {Array<string>} Header baris pertama (sudah dinormalisasi).
 */
function readProcurementHeaders_(sheet) {
  const lastColumn = sheet.getLastColumn();

  if (lastColumn < 1) return [];

  return sheet
    .getRange(1, 1, 1, lastColumn)
    .getDisplayValues()[0]
    .map(function (header) {
      return normalizeText_(header);
    });
}

/**
 * @param {Array<string>} headers Daftar header.
 * @param {string} name Nama header yang dicari.
 * @return {boolean} True jika header tersedia (case-insensitive).
 */
function hasProcurementHeader_(headers, name) {
  const target = normalizeText_(name).toUpperCase();

  return headers.some(function (header) {
    return normalizeText_(header).toUpperCase() === target;
  });
}

/**
 * Menentukan posisi kolom (1-based) untuk Jenis_Pengajuan.
 *
 * @param {Array<string>} headers Header saat ini.
 * @return {number} Posisi kolom sebelum Tanggal, setelah No_Surat, atau 3.
 */
function resolveProcurementJenisPosition_(headers) {
  for (let i = 0; i < headers.length; i++) {
    if (normalizeText_(headers[i]).toUpperCase() === 'TANGGAL') return i + 1;
  }

  for (let i = 0; i < headers.length; i++) {
    if (normalizeText_(headers[i]).toUpperCase() === 'NO_SURAT') return i + 2;
  }

  return 3;
}

/**
 * Mengisi sel kosong pada satu kolom (mulai baris 2) dengan nilai default.
 * Baris yang benar-benar kosong dibiarkan kosong agar tidak menjadi record palsu.
 *
 * @param {Sheet} sheet Tab sumber.
 * @param {number} column Posisi kolom 1-based.
 * @param {string} defaultValue Nilai pengganti untuk sel kosong pada baris berisi data.
 * @return {void}
 */
function blankFillProcurementColumn_(sheet, column, defaultValue) {
  const lastRow = sheet.getLastRow();

  if (lastRow < 2) return;

  const lastColumn = sheet.getLastColumn();
  const rows = sheet.getRange(2, 1, lastRow - 1, lastColumn).getDisplayValues();
  const values = rows.map(function (cells) {
    const hasData = cells.some(function (cell, index) {
      return index !== column - 1 && normalizeText_(cell) !== '';
    });
    const current = normalizeText_(cells[column - 1]);

    return [hasData && !current ? defaultValue : current];
  });

  sheet.getRange(2, column, values.length, 1).setValues(values);
}

/**
 * Daftar seluruh dokumen pengajuan pada gudang aktif, dikelompokkan per No_Surat.
 *
 * @param {Object} ctx Context router.
 * @return {{warehouse: string, items: Array<Object>, total: number}}
 */
function getProcurementList(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const bulan = normalizeText_(getParam_(ctx, 'bulan') || getParam_(ctx, 'periode'));
  const dari = parseDateOnly_(getParam_(ctx, 'dari') || getParam_(ctx, 'fromDate')) || '';
  const sampai = parseDateOnly_(getParam_(ctx, 'sampai') || getParam_(ctx, 'toDate')) || '';
  const search = normalizeText_(getParam_(ctx, 'search'));

  // Jalur baca murni: jangan membuat tab atau memigrasikan header di sini.
  // Migrasi tetap dilakukan oleh createProcurement/approve pada jalur mutasi.
  const sheet = spreadsheet.getSheetByName(CONFIG.TABS.PENGAJUAN_ORDER);

  if (!sheet || sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) {
    return {
      warehouse: warehouse,
      items: [],
      total: 0,
      meta: buildListMeta_(bulan, 0, 0)
    };
  }

  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.PENGAJUAN_ORDER);

  const groups = {};
  const order = [];

  records.rows.forEach(function (row) {
    const record = row.record;
    const noSurat = normalizeText_(record.No_Surat).toUpperCase();

    if (!noSurat) return;

    if (!groups[noSurat]) {
      groups[noSurat] = { first: record, rows: [] };
      order.push(noSurat);
    }

    groups[noSurat].rows.push(record);
  });

  const allItems = order.map(function (key) {
    return buildProcurementDocument_(groups[key]);
  });

  const searched = allItems.filter(function (doc) {
    if (!normalizeText_(search)) return true;

    const text = [
      doc.noSurat, doc.perihal, doc.statusPengajuan, doc.diajukanOleh,
      doc.approvedBy, doc.pihakPertamaNama, doc.pihakKeduaNama
    ].concat((doc.items || []).map(function (item) {
      return [item.kodeSku, item.namaBarang].join(' ');
    })).join(' ');

    return matchesSearchBackend_({ text: text }, search, ['text']);
  });

  let items;
  if (dari || sampai) {
    items = searched.filter(function (doc) {
      var tgl = parseDateOnly_(doc.tanggal);
      if (!tgl) return false;
      if (dari && tgl < dari) return false;
      if (sampai && tgl > sampai) return false;
      return true;
    });
  } else {
    // Pengajuan yang masih menunggu approval selalu tampil lintas bulan.
    items = filterRecordsByMonthBackend_(searched, bulan, function (doc) {
      return doc.tanggal;
    }, function (doc) {
      return normalizeText_(doc.statusPengajuan).toUpperCase() === 'PENDING_APPROVAL';
    });
  }

  return {
    warehouse: warehouse,
    items: items,
    total: items.length,
    meta: buildListMeta_(bulan, allItems.length, items.length)
  };
}

/**
 * Membuat satu dokumen pengajuan beserta seluruh baris item-nya.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan dokumen yang dibuat.
 */
function createProcurement(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const tanggal = normalizeText_(getRequiredParam_(ctx, 'tanggal'));

  if (!isValidIsoDate_(tanggal)) {
    throw createAppError(400, 'Format tanggal harus yyyy-MM-dd dan merupakan tanggal yang valid.');
  }

  const perihal = normalizeText_(getRequiredParam_(ctx, 'perihal'));
  const jenisPengajuan = normalizeProcurementJenis_(getOptionalParam_(ctx, 'jenisPengajuan'));
  const tanpaKesepakatan = jenisPengajuan === PROCUREMENT_JENIS.TANPA_KESEPAKATAN;
  const pihakPertamaNama = normalizeText_(getRequiredParam_(ctx, 'pihakPertamaNama'));
  const pihakPertamaJabatan = normalizeText_(getRequiredParam_(ctx, 'pihakPertamaJabatan'));
  const pihakKeduaNama = normalizeText_(getRequiredParam_(ctx, 'pihakKeduaNama'));
  const pihakKeduaJabatan = tanpaKesepakatan
    ? '-'
    : normalizeText_(getRequiredParam_(ctx, 'pihakKeduaJabatan'));
  let persenDp = 0;
  let durasiHari = 0;

  if (!tanpaKesepakatan) {
    const persenDpRaw = getOptionalParam_(ctx, 'persenDp');
    const durasiHariRaw = getOptionalParam_(ctx, 'durasiHari');
    persenDp = normalizeText_(persenDpRaw) === '' ? 50 : toNumber_(persenDpRaw);
    durasiHari = normalizeText_(durasiHariRaw) === '' ? 21 : toNumber_(durasiHariRaw);
  }

  if (!(persenDp >= 0 && persenDp <= 100)) {
    throw createAppError(400, 'persenDp harus berada pada rentang 0 sampai 100.');
  }

  if (!(durasiHari >= 0)) {
    throw createAppError(400, 'durasiHari harus berupa angka 0 atau lebih.');
  }

  const items = parseProcurementItems_(getParam_(ctx, 'items'));
  const pic = getSessionPic_(ctx);
  const lock = LockService.getScriptLock();

  try {
    lock.waitLock(20000);

    const spreadsheet = getWarehouseSpreadsheet_(warehouse);

    ensureProcurementSheet(spreadsheet);
    const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.PENGAJUAN_ORDER);
    const noSurat = buildProcurementLetterNumber_(records, warehouse, tanggal, jenisPengajuan);
    const nextId = buildProcurementIdGenerator_(records);
    const dataRows = items.map(function (item) {
      return {
        ID_Pengajuan: nextId(),
        No_Surat: noSurat,
        Jenis_Pengajuan: jenisPengajuan,
        Tanggal: tanggal,
        Perihal: perihal,
        Pihak_Pertama_Nama: pihakPertamaNama,
        Pihak_Pertama_Jabatan: pihakPertamaJabatan,
        Pihak_Kedua_Nama: pihakKeduaNama,
        Pihak_Kedua_Jabatan: pihakKeduaJabatan,
        Kode_SKU: item.kodeSku,
        Nama_Barang: item.namaBarang,
        Qty: item.qty,
        Harga_Satuan: item.hargaSatuan,
        Subtotal: item.subtotal,
        Persen_DP: persenDp,
        Durasi_Hari: durasiHari,
        Status_Pengajuan: 'PENDING_APPROVAL',
        Diajukan_Oleh: pic,
        Approved_By: ''
      };
    });

    const values = dataRows.map(function (record) {
      return records.headers.map(function (header) {
        return header && Object.prototype.hasOwnProperty.call(record, header)
          ? record[header]
          : '';
      });
    });

    records.sheet
      .getRange(records.sheet.getLastRow() + 1, 1, values.length, records.headers.length)
      .setValues(values);
    invalidateSheetRecordsCache_(records);

    const totalQty = items.reduce(function (sum, item) {
      return sum + item.qty;
    }, 0);
    const totalHarga = items.reduce(function (sum, item) {
      return sum + item.subtotal;
    }, 0);

    return {
      warehouse: warehouse,
      noSurat: noSurat,
      jenisPengajuan: jenisPengajuan,
      tanggal: tanggal,
      perihal: perihal,
      pihakPertamaNama: pihakPertamaNama,
      pihakPertamaJabatan: pihakPertamaJabatan,
      pihakKeduaNama: pihakKeduaNama,
      pihakKeduaJabatan: pihakKeduaJabatan,
      persenDp: persenDp,
      durasiHari: durasiHari,
      statusPengajuan: 'PENDING_APPROVAL',
      diajukanOleh: pic,
      itemCount: items.length,
      totalQty: totalQty,
      totalHarga: totalHarga,
      nominalDp: procurementNominalDp_(totalHarga, persenDp),
      tglJatuhTempo: procurementAddDays_(tanggal, durasiHari),
      tanggalJatuhTempo: procurementAddDays_(tanggal, durasiHari),
      items: items.map(function (item, index) {
        return {
          idPengajuan: dataRows[index].ID_Pengajuan,
          kodeSku: item.kodeSku,
          namaBarang: item.namaBarang,
          qty: item.qty,
          hargaSatuan: item.hargaSatuan,
          subtotal: item.subtotal
        };
      })
    };
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

/**
 * Menyetujui atau menolak seluruh baris item satu dokumen pengajuan.
 *
 * Saat APPROVED, seluruh item pengajuan (Qty > 0) otomatis diteruskan menjadi
 * baris rencana penerimaan di Inbound_Log dengan status PENDING.
 * Saldo Stok_Gudang TIDAK disentuh di sini — stok baru bertambah ketika proses
 * Putaway selesai di AppSheet/WebApp (perilaku lama tidak berubah).
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan keputusan beserta jumlah item yang diteruskan.
 */
function approveProcurement(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const noSurat = normalizeText_(getRequiredParam_(ctx, 'noSurat'));
  const decision = normalizeText_(getRequiredParam_(ctx, 'decision')).toUpperCase();

  if (decision !== 'APPROVED' && decision !== 'REJECTED') {
    throw createAppError(400, 'Keputusan harus bernilai APPROVED atau REJECTED.');
  }

  const supervisor = getSessionPic_(ctx);
  const lock = LockService.getScriptLock();

  try {
    if (!lock.tryLock(15000)) {
      throw createAppError(
        409,
        'Approval pengajuan lain sedang berjalan. Coba lagi beberapa saat lagi.'
      );
    }

    const spreadsheet = getWarehouseSpreadsheet_(warehouse);

    ensureProcurementSheet(spreadsheet);
    const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.PENGAJUAN_ORDER);
    const target = noSurat.toUpperCase();
    const rows = records.rows.filter(function (row) {
      return normalizeText_(row.record.No_Surat).toUpperCase() === target;
    });

    if (!rows.length) {
      throw createAppError(400, 'Dokumen pengajuan tidak ditemukan: ' + noSurat);
    }

    const statusColumn = records.headerIndex.Status_Pengajuan;
    const approvedColumn = records.headerIndex.Approved_By;

    if (statusColumn === undefined || approvedColumn === undefined) {
      throw createAppError(500, 'Kolom Status_Pengajuan atau Approved_By tidak ditemukan pada tab Pengajuan_Order.');
    }

    // Rencana inbound dibuat lebih dulu agar bila penulisan Inbound_Log gagal,
    // dokumen tetap PENDING_APPROVAL dan supervisor dapat mencoba lagi.
    const inboundPlan = decision === 'APPROVED'
      ? createInboundPlanFromProcurement_(spreadsheet, rows, supervisor)
      : { createdCount: 0, skippedCount: 0, ids: [] };

    const approvalValues = rows.map(function (row) {
      return records.headers.map(function (header) {
        if (header === 'Status_Pengajuan') return decision;
        if (header === 'Approved_By') return supervisor;
        return row.record[header] === undefined ? '' : row.record[header];
      });
    });
    writeProcurementRowsByNumber_(records, rows, approvalValues);

    const documentNo = normalizeText_(rows[0].record.No_Surat);

    return {
      warehouse: warehouse,
      noSurat: documentNo,
      decision: decision,
      statusPengajuan: decision,
      approvedBy: supervisor,
      updatedCount: rows.length,
      inboundCreatedCount: inboundPlan.createdCount,
      inboundSkippedCount: inboundPlan.skippedCount,
      inboundIds: inboundPlan.ids,
      message: buildProcurementApprovalMessage_(documentNo, decision, inboundPlan)
    };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/**
 * Membatalkan dokumen pengajuan (HOD/SUPERVISOR) dan membatalkan antrean
 * Inbound_Log pending yang masih terhubung.
 *
 * @param {Object} context Context route.
 * @return {Object} Ringkasan pembatalan.
 */
function cancelProcurement(context) {
  const warehouse = resolveWarehouse_(context);
  const role = normalizeText_(context && context.session && context.session.role).toUpperCase();
  const allowedRoles = ['HOD', 'SUPERVISOR'];
  if (allowedRoles.indexOf(role) === -1) {
    throw createAppError(403, 'Akses ditolak: hanya role HOD atau SUPERVISOR yang dapat membatalkan pengajuan.');
  }

  const payload = (context && context.payload && typeof context.payload === 'object')
    ? context.payload
    : ((context && context.params && typeof context.params === 'object') ? context.params : {});
  const noSurat = normalizeText_(payload.noSurat || payload.No_Surat || getOptionalParam_(context, 'noSurat'));
  const idPengajuan = normalizeText_(payload.idPengajuan || payload.ID_Pengajuan || getOptionalParam_(context, 'idPengajuan'));
  const reason = normalizeText_(payload.alasan || payload.reason || payload.keterangan || getOptionalParam_(context, 'alasan'));

  if (!noSurat && !idPengajuan) {
    throw createAppError(400, 'No_Surat atau ID_Pengajuan wajib diisi.');
  }
  if (!reason) {
    throw createAppError(400, 'Alasan pembatalan wajib diisi.');
  }

  const pic = getSessionPic_(context);
  const lock = LockService.getScriptLock();

  try {
    if (!lock.tryLock(15000)) {
      throw createAppError(409, 'Proses pembatalan pengajuan sedang berjalan. Coba lagi beberapa saat lagi.');
    }

    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    ensureProcurementSheet(spreadsheet);
    const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.PENGAJUAN_ORDER);
    const targetNo = noSurat.toUpperCase();
    const targetId = idPengajuan.toUpperCase();

    const rows = records.rows.filter(function (row) {
      const record = row.record || {};
      const rowNo = normalizeText_(record.No_Surat).toUpperCase();
      const rowId = normalizeText_(record.ID_Pengajuan).toUpperCase();
      return (targetNo && rowNo === targetNo) || (targetId && rowId === targetId);
    });

    if (!rows.length) {
      throw createAppError(404, 'Dokumen pengajuan tidak ditemukan.');
    }

    const currentStatus = normalizeText_(rows[0].record.Status_Pengajuan).toUpperCase();
    if (currentStatus === 'CANCELLED' || currentStatus === 'CANCELED' || currentStatus === 'BATAL') {
      throw createAppError(400, 'Pengajuan ini sudah dibatalkan.');
    }
    if (currentStatus === 'REJECTED') {
      throw createAppError(400, 'Pengajuan yang sudah ditolak tidak dapat dibatalkan.');
    }
    if (currentStatus !== 'PENDING_APPROVAL' && currentStatus !== 'PENDING' && currentStatus !== 'APPROVED') {
      throw createAppError(400, 'Status pengajuan tidak dapat dibatalkan: ' + (currentStatus || '-'));
    }

    const references = { no: {}, ids: {} };
    const skuSet = {};
    rows.forEach(function (row) {
      const record = row.record || {};
      const rowNo = normalizeText_(record.No_Surat).toUpperCase();
      const rowId = normalizeText_(record.ID_Pengajuan).toUpperCase();
      const sku = normalizeText_(record.Kode_SKU).toUpperCase();
      if (rowNo) references.no[rowNo] = true;
      if (rowId) references.ids[rowId] = true;
      if (sku) skuSet[sku] = true;
    });

    const inbound = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.INBOUND_LOG);
    const pendingInboundStatuses = { 'PENDING': true, 'PENDING_PUTAWAY': true };
    const matchedInboundRows = inbound.rows.filter(function (row) {
      const record = row.record || {};
      const noPoSj = normalizeText_(record.No_PO_SJ).toUpperCase();
      const keterangan = normalizeText_(record.Keterangan);
      const sku = normalizeText_(record.Kode_SKU).toUpperCase();
      const referenceMatched = (noPoSj && (references.no[noPoSj] === true || references.ids[noPoSj] === true)) ||
        (keterangan !== '' && procurementReferenceMatches_(keterangan, references));
      if (!referenceMatched) return false;
      if (Object.keys(skuSet).length && sku && !skuSet[sku]) return false;
      return true;
    });

    const blocked = matchedInboundRows.filter(function (row) {
      const status = normalizeText_(row.record.Status_Inbound).toUpperCase();
      return status && !pendingInboundStatuses[status] && status !== 'CANCELLED' && status !== 'CANCELED' && status !== 'BATAL';
    });

    if (blocked.length) {
      const blockedStatus = normalizeText_(blocked[0].record.Status_Inbound).toUpperCase() || '-';
      throw createAppError(
        409,
        'Pengajuan tidak dapat dibatalkan karena barang sudah diterima/diproses di Inbound (status: ' + blockedStatus + ').'
      );
    }

    const timestamp = currentTimestamp_();
    const cancelNote = '[CANCELLED oleh ' + pic + ' (' + role + ') ' + timestamp + ': ' + reason + ']';

    // Update Inbound_Log pending terkait saja (tanpa sentuh Stok/Kartu_Stok).
    const inboundRowsToUpdate = [];
    const inboundValuesToUpdate = [];
    matchedInboundRows.forEach(function (row) {
      const status = normalizeText_(row.record.Status_Inbound).toUpperCase();
      if (status === 'CANCELLED' || status === 'CANCELED' || status === 'BATAL') return;
      if (status && !pendingInboundStatuses[status]) return;

      const values = inbound.headers.map(function (header) {
        if (header === 'Status_Inbound') return 'CANCELLED';
        if (header === 'Keterangan' && Object.prototype.hasOwnProperty.call(inbound.headerIndex, 'Keterangan')) {
          const old = normalizeText_(row.record.Keterangan);
          return old ? (old + ' ' + cancelNote) : cancelNote;
        }
        return row.record[header] === undefined ? '' : row.record[header];
      });
      inboundRowsToUpdate.push(row);
      inboundValuesToUpdate.push(values);
    });

    if (inboundRowsToUpdate.length) {
      writeProcurementRowsByNumber_(inbound, inboundRowsToUpdate, inboundValuesToUpdate);
    }

    // Update Pengajuan_Order.
    const procurementValues = rows.map(function (row) {
      return records.headers.map(function (header) {
        if (header === 'Status_Pengajuan') return 'CANCELLED';
        if (header === 'Approved_By') return pic;
        if (header === 'Keterangan') {
          const old = normalizeText_(row.record.Keterangan);
          return old ? (old + ' ' + cancelNote) : cancelNote;
        }
        return row.record[header] === undefined ? '' : row.record[header];
      });
    });
    writeProcurementRowsByNumber_(records, rows, procurementValues);

    return {
      warehouse: warehouse,
      noSurat: normalizeText_(rows[0].record.No_Surat) || noSurat || idPengajuan,
      statusPengajuan: 'CANCELLED',
      cancelledBy: pic,
      role: role,
      reason: reason,
      updatedCount: rows.length,
      inboundCancelledCount: inboundRowsToUpdate.length
    };
  } finally {
    try { SpreadsheetApp.flush(); } catch (e) {}
    try { if (lock && typeof lock.releaseLock === 'function') lock.releaseLock(); } catch (e) {}
  }
}

/** Batch write blok baris kontigu untuk status approval dokumen. */
function writeProcurementRowsByNumber_(records, rows, values) {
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

/**
 * Membuat baris rencana penerimaan (PENDING) di Inbound_Log dari item
 * pengajuan yang disetujui.
 *
 * Aturan:
 *  - Kolom mengikuti urutan kanonik Inbound_Log A–L (tanpa perubahan struktur).
 *  - Qty pengajuan ditulis ke Qty_RCV (kolom G, qty RCV rencana);
 *    Qty_QC_Pass & Qty_Karantina = 0.
 *  - No_PO_SJ diisi ID/nomor pengajuan sebagai jejak audit referensi.
 *  - Idempoten: baris dengan referensi + SKU yang sama tidak dibuat ulang.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang EPIC/GEA.
 * @param {Array<Object>} procurementRows Baris Pengajuan_Order dokumen tersebut.
 * @param {string} pic Nama supervisor penyetuju.
 * @return {{createdCount: number, skippedCount: number, ids: Array<string>}}
 */
function createInboundPlanFromProcurement_(spreadsheet, procurementRows, pic) {
  const result = { createdCount: 0, skippedCount: 0, ids: [] };
  const references = { no: {}, ids: {} };
  const items = [];
  const skuIndex = {};

  procurementRows.forEach(function (row) {
    const record = row.record || {};
    const idPengajuan = normalizeText_(record.ID_Pengajuan);
    const noDokumen = normalizeText_(record.No_Surat);

    if (idPengajuan) references.ids[idPengajuan.toUpperCase()] = true;
    if (noDokumen) references.no[noDokumen.toUpperCase()] = true;

    const kodeSku = normalizeText_(record.Kode_SKU);
    const qty = toNumber_(record.Qty);

    if (!kodeSku || !(qty > 0)) {
      result.skippedCount++;
      return;
    }

    const key = kodeSku.toUpperCase();

    // Baris pengajuan dengan SKU sama digabung qty-nya agar tidak membuat
    // dua baris inbound dengan kunci referensi + SKU yang identik.
    if (Object.prototype.hasOwnProperty.call(skuIndex, key)) {
      items[skuIndex[key]].qty += qty;
      return;
    }

    skuIndex[key] = items.length;
    items.push({
      kodeSku: kodeSku,
      namaBarang: normalizeText_(record.Nama_Barang) || resolveItemName_(kodeSku, ''),
      qty: qty,
      supplier: resolveProcurementSupplier_(record),
      idPengajuan: idPengajuan,
      noDokumen: noDokumen,
      // No_PO_SJ memakai nomor dokumen pengajuan ("No_Pengajuan") sebagai
      // referensi utama; ID_Pengjuan dipakai sebagai fallback bila nomor
      // dokumen belum tersedia.
      reference: noDokumen || idPengjuan
    });
  });

  if (!items.length) return result;

  ensureInboundLogLayout_(spreadsheet);
  const inbound = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.INBOUND_LOG);
  const nextId = buildInboundIdGenerator_(inbound);
  const tanggal = currentDate_();
  const toAppend = [];
  const hasKeterangan = inbound.headerIndex.Keterangan !== undefined;
  // Kolom G memakai nama 'Qty_RCV' (spesifikasi/frontend); skema kode lama
  // memakai 'Qty_Terima'. Dipilih dari header sheet aktif agar nilai qty
  // disimpan ke kolom yang benar tanpa mengubah struktur tab.
  const qtyColumn = Object.prototype.hasOwnProperty.call(inbound.headerIndex, 'Qty_RCV')
    ? 'Qty_RCV'
    : 'Qty_Terima';

  items.forEach(function (item) {
    if (inboundPlanExists_(inbound, references, item.kodeSku)) {
      result.skippedCount++;
      return;
    }

    const idInbound = nextId();
    const record = {
      ID_Inbound: idInbound,
      Tanggal: tanggal,
      No_PO_SJ: item.reference,
      Supplier: item.supplier,
      Kode_SKU: item.kodeSku,
      Nama_Barang: item.namaBarang,
      [qtyColumn]: item.qty,
      Qty_QC_Pass: 0,
      Qty_Karantina: 0,
      Status_Inbound: PROCUREMENT_INBOUND_PENDING_STATUS,
      Link_PDF: '',
      Lokasi_Rak: ''
    };

    // Kolom Keterangan bukan bagian skema kanonik; hanya diisi bila sudah ada
    // agar referensi ID_Pengajuan tetap terekam tanpa mengubah struktur tab.
    if (hasKeterangan) {
      record.Keterangan = 'Pengajuan ' + (item.idPengajuan || item.reference) +
        (item.noDokumen ? ' (' + item.noDokumen + ')' : '');
    }

    toAppend.push(inbound.headers.map(function (header) {
      if (!header) return '';
      return Object.prototype.hasOwnProperty.call(record, header) ? record[header] : '';
    }));

    result.createdCount++;
    result.ids.push(idInbound);
  });

  if (toAppend.length) {
    inbound.sheet
      .getRange(inbound.sheet.getLastRow() + 1, 1, toAppend.length, inbound.headers.length)
      .setValues(toAppend);
    invalidateSheetRecordsCache_(inbound);
  }

  Logger.log(
    '[APPROVE_PENGAJUAN] ' + pic + ' -> ' + result.createdCount +
    ' baris Inbound_Log dibuat, ' + result.skippedCount + ' dilewati.'
  );

  return result;
}

/**
 * Generator ID_Inbound harian: IN-yyyyMMdd-XXX.
 * Memindai ID yang sudah ada agar tidak bentrok dalam satu hari.
 *
 * @param {Object} records Hasil getRequiredSheetRecords_ Inbound_Log.
 * @return {function(): string} Fungsi pembuat ID berikutnya.
 */
function buildInboundIdGenerator_(records) {
  const prefix = 'IN-' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd') + '-';
  const used = {};
  let maxSequence = 0;

  records.rows.forEach(function (row) {
    const id = normalizeText_(row.record.ID_Inbound).toUpperCase();

    if (!id) return;
    used[id] = true;
    if (id.indexOf(prefix) !== 0) return;

    const sequence = parseInt(id.slice(prefix.length), 10);

    if (!isNaN(sequence) && sequence > maxSequence) maxSequence = sequence;
  });

  return function () {
    let id;

    do {
      maxSequence++;
      id = prefix + String(maxSequence).padStart(3, '0');
    } while (used[id.toUpperCase()]);

    used[id.toUpperCase()] = true;
    return id;
  };
}

/**
 * Anti-duplikat: apakah item pengajuan sudah pernah dibuatkan baris inbound.
 * Referensi diperiksa pada No_PO_SJ dan (bila ada) kolom Keterangan.
 *
 * @param {Object} inboundRecords Hasil getRequiredSheetRecords_ Inbound_Log.
 * @param {{no: Object, ids: Object}} references Referensi dokumen.
 * @param {string} kodeSku Kode SKU item.
 * @return {boolean} True bila baris rencana sudah ada.
 */
function inboundPlanExists_(inboundRecords, references, kodeSku) {
  const targetSku = normalizeText_(kodeSku).toUpperCase();

  return inboundRecords.rows.some(function (row) {
    const record = row.record || {};
    const noPoSj = normalizeText_(record.No_PO_SJ).toUpperCase();
    const keterangan = normalizeText_(record.Keterangan);
    const referenceMatched = (noPoSj && (references.no[noPoSj] === true || references.ids[noPoSj] === true)) ||
      (keterangan !== '' && procurementReferenceMatches_(keterangan, references));

    if (!referenceMatched) return false;
    if (!targetSku) return true;

    return normalizeText_(record.Kode_SKU).toUpperCase() === targetSku;
  });
}

/**
 * Mencari referensi pengajuan sebagai token utuh di teks bebas Keterangan.
 *
 * @param {string} text Isi kolom Keterangan.
 * @param {{no: Object, ids: Object}} references Referensi dokumen.
 * @return {boolean} True bila salah satu referensi ditemukan.
 */
function procurementReferenceMatches_(text, references) {
  const haystack = normalizeText_(text).toUpperCase();

  if (!haystack) return false;

  return Object.keys(references.no).some(function (reference) {
    return procurementTextHasToken_(haystack, reference);
  }) || Object.keys(references.ids).some(function (reference) {
    return procurementTextHasToken_(haystack, reference);
  });
}

/**
 * @param {string} haystack Teks (sudah uppercase).
 * @param {string} needle Token yang dicari.
 * @return {boolean} True bila token muncul dengan batas non-ID.
 */
function procurementTextHasToken_(haystack, needle) {
  if (!haystack || !needle) return false;

  let index = haystack.indexOf(needle);

  while (index !== -1) {
    const before = index === 0 ? '' : haystack.charAt(index - 1);
    const after = haystack.charAt(index + needle.length);
    const boundary = /[A-Z0-9_-]/;

    if (!boundary.test(before) && !boundary.test(after)) return true;

    index = haystack.indexOf(needle, index + 1);
  }

  return false;
}

/**
 * Supplier untuk Inbound_Log: nama vendor/pihak kedua, atau "-" bila internal.
 *
 * @param {Object} record Record Pengajuan_Order.
 * @return {string} Nama supplier.
 */
function resolveProcurementSupplier_(record) {
  const supplier = normalizeText_(record && record.Pihak_Kedua_Nama);

  return supplier && supplier !== '-' ? supplier : '-';
}

/**
 * Pesan approval untuk notifikasi WebApp.
 *
 * @param {string} noSurat Nomor dokumen.
 * @param {string} decision APPROVED/REJECTED.
 * @param {{createdCount: number, skippedCount: number}} plan Ringkasan inbound.
 * @return {string} Pesan.
 */
function buildProcurementApprovalMessage_(noSurat, decision, plan) {
  const base = 'Pengajuan ' + noSurat + ' ' +
    (decision === 'APPROVED' ? 'disetujui' : 'ditolak') + '.';

  if (decision !== 'APPROVED') return base;

  if (plan.createdCount > 0) {
    return base + ' ' + plan.createdCount +
      ' item otomatis masuk antrean Inbound (PENDING).';
  }

  return base + ' Tidak ada item baru diteruskan ke Inbound' +
    (plan.skippedCount > 0 ? ' (sudah pernah dibuat atau qty tidak valid).' : '.');
}

/**
 * Normalisasi array item pengajuan dari body JSON maupun string JSON.
 *
 * @param {*} raw Nilai parameter items.
 * @return {Array<{kodeSku: string, namaBarang: string, qty: number, hargaSatuan: number, subtotal: number}>}
 */
function parseProcurementItems_(raw) {
  let list = raw;

  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch (error) {
      throw createAppError(400, 'Parameter items harus berupa array JSON yang valid.');
    }
  }

  if (!Array.isArray(list) || !list.length) {
    throw createAppError(400, 'Minimal satu item pengajuan wajib diisi.');
  }

  return list.map(function (item, index) {
    const source = item && typeof item === 'object' ? item : {};
    const kodeSku = normalizeText_(
      source.kodeSku !== undefined ? source.kodeSku : source.Kode_SKU
    );
    const namaBarang = normalizeText_(
      source.namaBarang !== undefined ? source.namaBarang : source.Nama_Barang
    );
    const qty = toNumber_(source.qty !== undefined ? source.qty : source.Qty);
    const hargaSatuan = toNumber_(
      source.hargaSatuan !== undefined ? source.hargaSatuan : source.Harga_Satuan
    );
    const label = 'item #' + (index + 1);

    if (!kodeSku) {
      throw createAppError(400, 'Kode SKU ' + label + ' wajib diisi.');
    }

    if (!(qty > 0)) {
      throw createAppError(400, 'Qty ' + label + ' harus berupa angka lebih besar dari 0.');
    }

    if (!(hargaSatuan >= 0)) {
      throw createAppError(400, 'Harga satuan ' + label + ' tidak valid.');
    }

    return {
      kodeSku: kodeSku,
      namaBarang: namaBarang || resolveItemName_(kodeSku, ''),
      qty: qty,
      hargaSatuan: hargaSatuan,
      subtotal: qty * hargaSatuan
    };
  });
}

/**
 * Memvalidasi jenis pengajuan dari input pengguna.
 *
 * Nilai kosong dianggap DENGAN_KESEPAKATAN agar klien lama tetap kompatibel.
 *
 * @param {*} value Nilai parameter jenisPengajuan.
 * @return {string} Jenis pengajuan tervalidasi.
 * @throws {Error} AppError 400 jika nilai tidak dikenal.
 */
function normalizeProcurementJenis_(value) {
  const key = normalizeText_(value).toUpperCase();

  if (!key) return PROCUREMENT_DEFAULT_JENIS;

  if (!Object.prototype.hasOwnProperty.call(PROCUREMENT_JENIS, key)) {
    throw createAppError(400, 'jenisPengajuan harus TANPA_KESEPAKATAN atau DENGAN_KESEPAKATAN.');
  }

  return key;
}

/**
 * Membaca jenis pengajuan dari sheet; nilai kosong/tak dikenal menjadi
 * DENGAN_KESEPAKATAN (fallback data lama).
 *
 * @param {*} value Nilai sel Jenis_Pengajuan.
 * @return {string} Jenis pengajuan.
 */
function resolveProcurementJenis_(value) {
  const key = normalizeText_(value).toUpperCase();

  return Object.prototype.hasOwnProperty.call(PROCUREMENT_JENIS, key)
    ? key
    : PROCUREMENT_DEFAULT_JENIS;
}

/**
 * Membentuk nomor surat berurutan per tahun untuk gudang dan jenis tertentu.
 *
 * Format:
 *   DENGAN_KESEPAKATAN: 01/GEA-SK/WRH/XI/2026
 *   TANPA_KESEPAKATAN:  01/GEA-PR/WRH/XI/2026
 *
 * @param {Object} records Hasil getRequiredSheetRecords_ tab Pengajuan_Order.
 * @param {string} warehouse EPIC/GEA.
 * @param {string} tanggalIso Tanggal pengajuan yyyy-MM-dd.
 * @param {string} [jenisPengajuan] DENGAN_KESEPAKATAN/TANPA_KESEPAKATAN.
 * @return {string} Nomor surat berikutnya.
 */
function buildProcurementLetterNumber_(records, warehouse, tanggalIso, jenisPengajuan) {
  const year = tanggalIso.slice(0, 4);
  const jenis = resolveProcurementJenis_(jenisPengajuan);
  const entity = warehouse + '-' + PROCUREMENT_JENIS_SUFFIX[jenis];
  let maxSequence = 0;

  records.rows.forEach(function (row) {
    const noSurat = normalizeText_(row.record.No_Surat).toUpperCase();

    if (!noSurat) return;

    const parts = noSurat.split('/');

    if (parts.length !== 5 || parts[1] !== entity || parts[4] !== year) return;

    const sequence = parseInt(parts[0], 10);

    if (!isNaN(sequence) && sequence > maxSequence) maxSequence = sequence;
  });

  const month = PROCUREMENT_ROMAN_MONTHS[Number(tanggalIso.slice(5, 7)) - 1] || '';

  return String(maxSequence + 1).padStart(2, '0') + '/' + entity + '/WRH/' + month + '/' + year;
}

/**
 * Generator ID_Pengajuan berurutan untuk satu request (PR-yyyyMMdd-XXX).
 *
 * @param {Object} records Hasil getRequiredSheetRecords_ tab Pengajuan_Order.
 * @return {function(): string} Fungsi pembuat ID berikutnya.
 */
function buildProcurementIdGenerator_(records) {
  const prefix = 'PR-' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd') + '-';
  let maxSequence = 0;

  records.rows.forEach(function (row) {
    const id = normalizeText_(row.record.ID_Pengajuan).toUpperCase();

    if (id.indexOf(prefix) !== 0) return;

    const sequence = parseInt(id.slice(prefix.length), 10);

    if (!isNaN(sequence) && sequence > maxSequence) maxSequence = sequence;
  });

  return function () {
    maxSequence++;
    return prefix + String(maxSequence).padStart(3, '0');
  };
}

/**
 * Menyusun objek dokumen dari sekumpulan baris dengan No_Surat yang sama.
 *
 * @param {{first: Object, rows: Array<Object>}} group Kelompok baris.
 * @return {Object} Dokumen pengajuan lengkap dengan item dan total.
 */
function buildProcurementDocument_(group) {
  const first = group.first;
  const persenDp = toNumber_(first.Persen_DP);
  const durasiHari = toNumber_(first.Durasi_Hari);
  const items = group.rows.map(function (record) {
    const qty = toNumber_(record.Qty);
    const hargaSatuan = toNumber_(record.Harga_Satuan);
    const subtotalRaw = normalizeText_(record.Subtotal);

    return {
      idPengajuan: normalizeText_(record.ID_Pengajuan),
      kodeSku: normalizeText_(record.Kode_SKU),
      namaBarang: normalizeText_(record.Nama_Barang),
      qty: qty,
      hargaSatuan: hargaSatuan,
      subtotal: subtotalRaw === '' ? qty * hargaSatuan : toNumber_(subtotalRaw)
    };
  });

  const totalQty = items.reduce(function (sum, item) {
    return sum + item.qty;
  }, 0);
  const totalHarga = items.reduce(function (sum, item) {
    return sum + item.subtotal;
  }, 0);
  const tanggal = parseDateOnly_(first.Tanggal);
  const jenisPengajuan = resolveProcurementJenis_(first.Jenis_Pengajuan);

  return {
    noSurat: normalizeText_(first.No_Surat),
    jenisPengajuan: jenisPengajuan,
    tanggal: tanggal || normalizeText_(first.Tanggal),
    perihal: normalizeText_(first.Perihal),
    pihakPertamaNama: normalizeText_(first.Pihak_Pertama_Nama),
    pihakPertamaJabatan: normalizeText_(first.Pihak_Pertama_Jabatan),
    pihakKeduaNama: normalizeText_(first.Pihak_Kedua_Nama),
    pihakKeduaJabatan: normalizeText_(first.Pihak_Kedua_Jabatan),
    persenDp: persenDp,
    durasiHari: durasiHari,
    statusPengajuan: normalizeText_(first.Status_Pengajuan).toUpperCase(),
    diajukanOleh: normalizeText_(first.Diajukan_Oleh),
    approvedBy: normalizeText_(first.Approved_By),
    totalQty: totalQty,
    totalHarga: totalHarga,
    nominalDp: procurementNominalDp_(totalHarga, persenDp),
    tglJatuhTempo: tanggal ? procurementAddDays_(tanggal, durasiHari) : '',
    tanggalJatuhTempo: tanggal ? procurementAddDays_(tanggal, durasiHari) : '',
    items: items
  };
}

/**
 * @param {number} totalHarga Total harga dokumen.
 * @param {number} persenDp Persentase DP.
 * @return {number} Nominal DP (dibulatkan ke rupiah).
 */
function procurementNominalDp_(totalHarga, persenDp) {
  return Math.round(totalHarga * persenDp / 100);
}

/**
 * Menambahkan sejumlah hari pada tanggal ISO.
 *
 * @param {string} tanggalIso Tanggal yyyy-MM-dd.
 * @param {number} days Jumlah hari.
 * @return {string} Tanggal hasil yyyy-MM-dd.
 */
function procurementAddDays_(tanggalIso, days) {
  const date = new Date(tanggalIso + 'T00:00:00Z');

  if (isNaN(date.getTime())) return '';

  date.setUTCDate(date.getUTCDate() + Math.round(days));

  return date.getUTCFullYear() + '-' +
    pad2_(date.getUTCMonth() + 1) + '-' +
    pad2_(date.getUTCDate());
}

const PROCUREMENT_PDF_FOLDER_NAME = 'WMS_Procurement_PDF';

/**
 * Escape teks untuk HTML server-side (surat PDF pengajuan).
 * @param {*} value Nilai mentah.
 * @return {string} Teks aman untuk HTML.
 */
function escapeProcurementHtml_(value) {
  return normalizeText_(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Subfolder PDF pengajuan di dalam folder Drive gudang aktif.
 * Dibuat sekali bila belum ada; tidak pernah menulis ke Google Sheets.
 * @param {string} warehouse Kode gudang EPIC/GEA.
 * @return {Folder} Folder WMS_Procurement_PDF.
 */
function getOrCreateProcurementPdfFolder_(warehouse) {
  const baseFolder = getWarehouseDriveFolder_(warehouse);
  const existing = baseFolder.getFoldersByName(PROCUREMENT_PDF_FOLDER_NAME);

  if (existing && existing.hasNext()) {
    return existing.next();
  }

  return baseFolder.createFolder(PROCUREMENT_PDF_FOLDER_NAME);
}

/**
 * HTML surat pengajuan TANPA HARGA untuk konversi PDF di server.
 * Hanya memuat No, Kode SKU, Nama Barang, dan Qty (tanpa harga/DP/subtotal).
 * @param {Object} doc Dokumen dari buildProcurementDocument_.
 * @param {string} warehouse Kode gudang EPIC/GEA.
 * @return {string} HTML lengkap siap konversi PDF.
 */
function buildProcurementPdfHtml_(doc, warehouse) {
  const safeDoc = doc || {};
  const entityLabel = warehouse === 'GEA' ? 'PT GEA' : (warehouse === 'EPIC' ? 'CV EPIC' : warehouse);
  const jenisLabel = safeDoc.jenisPengajuan === 'TANPA_KESEPAKATAN'
    ? 'Pengajuan Internal'
    : 'Surat Kesepakatan';
  const items = Array.isArray(safeDoc.items) ? safeDoc.items : [];
  const supplier = normalizeText_(safeDoc.pihakKeduaNama);
  const supplierText = supplier && supplier !== '-' ? supplier : '-';
  const rows = items.map(function (item, index) {
    return '<tr>' +
      '<td style="text-align:center;">' + (index + 1) + '</td>' +
      '<td>' + escapeProcurementHtml_(item.kodeSku || '-') + '</td>' +
      '<td>' + escapeProcurementHtml_(item.namaBarang || item.kodeSku || '-') + '</td>' +
      '<td style="text-align:right;">' + escapeProcurementHtml_(item.qty) + '</td>' +
    '</tr>';
  }).join('');
  const totalQty = items.reduce(function (sum, item) {
    return sum + toNumber_(item.qty);
  }, 0);

  return '<!DOCTYPE html>' +
    '<html lang="id"><head><meta charset="utf-8">' +
    '<title>SURAT PENGAJUAN ORDER (TANPA HARGA) ' + escapeProcurementHtml_(safeDoc.noSurat || '') + '</title>' +
    '<style>' +
      'body { font-family: Arial, Helvetica, sans-serif; font-size: 12px; color: #111; margin: 24px; }' +
      'h1 { font-size: 16px; text-align: center; text-transform: uppercase; margin: 4px 0 2px; }' +
      '.entity { text-align: center; font-size: 13px; font-weight: bold; letter-spacing: 1px; padding-bottom: 8px; border-bottom: 3px double #111; }' +
      'table.meta { width: 100%; border-collapse: collapse; margin: 14px 0; }' +
      'table.meta th, table.meta td { padding: 4px 6px; text-align: left; vertical-align: top; }' +
      'table.meta th { width: 170px; font-weight: bold; }' +
      'table.items { width: 100%; border-collapse: collapse; margin-top: 8px; }' +
      'table.items th, table.items td { border: 1px solid #444; padding: 5px 6px; }' +
      'table.items thead th { background: #eef1f4; }' +
      '.note { margin-top: 14px; font-size: 10.5px; color: #444; }' +
    '</style></head><body>' +
    '<div class="entity">' + escapeProcurementHtml_(entityLabel) + '</div>' +
    '<h1>SURAT PENGAJUAN ORDER (TANPA HARGA)</h1>' +
    '<table class="meta">' +
      '<tr><th>Nomor Surat</th><td>' + escapeProcurementHtml_(safeDoc.noSurat || '-') + '</td></tr>' +
      '<tr><th>Tanggal</th><td>' + escapeProcurementHtml_(safeDoc.tanggal || '-') + '</td></tr>' +
      '<tr><th>Jenis Pengajuan</th><td>' + escapeProcurementHtml_(jenisLabel) + '</td></tr>' +
      '<tr><th>Perihal</th><td>' + escapeProcurementHtml_(safeDoc.perihal || '-') + '</td></tr>' +
      '<tr><th>Supplier / Pihak Kedua</th><td>' + escapeProcurementHtml_(supplierText) + '</td></tr>' +
    '</table>' +
    '<table class="items">' +
      '<thead><tr>' +
        '<th style="text-align:center;">No</th><th>Kode SKU</th><th>Nama Barang</th>' +
        '<th style="text-align:right;">Qty</th>' +
      '</tr></thead>' +
      '<tbody>' + rows + '</tbody>' +
      '<tfoot><tr>' +
        '<td colspan="3" style="text-align:right;font-weight:bold;">Total Qty</td>' +
        '<td style="text-align:right;font-weight:bold;">' + escapeProcurementHtml_(totalQty) + '</td>' +
      '</tr></tfoot>' +
    '</table>' +
    '<p class="note">Dokumen ini merupakan salinan pengajuan tanpa mencantumkan harga. Dicetak dari WMS Terpadu.</p>' +
    '</body></html>';
}

/**
 * Membuat (atau memakai ulang) link PDF Google Drive TANPA HARGA untuk satu
 * dokumen pengajuan APPROVED. Jalur ini read-only terhadap Google Sheets:
 * tidak memanggil ensureProcurementSheet dan tidak menulis baris mana pun.
 *
 * @param {Object} context Context route (payload/params: noSurat atau idPengajuan).
 * @return {{warehouse: string, noSurat: string, fileName: string, pdfUrl: string}}
 */
function generateProcurementPdfLink(context) {
  const warehouse = resolveWarehouse_(context);
  const payload = (context && context.payload && typeof context.payload === 'object')
    ? context.payload
    : ((context && context.params && typeof context.params === 'object') ? context.params : {});
  const noSurat = normalizeText_(payload.noSurat || payload.No_Surat || getOptionalParam_(context, 'noSurat'));
  const idPengajuan = normalizeText_(payload.idPengajuan || payload.ID_Pengajuan || getOptionalParam_(context, 'idPengajuan'));

  if (!noSurat && !idPengajuan) {
    throw createAppError(400, 'No_Surat atau ID_Pengajuan wajib diisi.');
  }

  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const sheet = spreadsheet.getSheetByName(CONFIG.TABS.PENGAJUAN_ORDER);

  if (!sheet) {
    throw createAppError(404, 'Dokumen pengajuan tidak ditemukan.');
  }

  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.PENGAJUAN_ORDER);
  let targetNo = noSurat.toUpperCase();

  if (!targetNo && idPengajuan) {
    const targetId = idPengajuan.toUpperCase();
    const idRow = records.rows.find(function (row) {
      return normalizeText_(row.record && row.record.ID_Pengajuan).toUpperCase() === targetId;
    });
    if (idRow && idRow.record) {
      targetNo = normalizeText_(idRow.record.No_Surat).toUpperCase();
    }
  }

  const docRows = records.rows.filter(function (row) {
    return normalizeText_(row.record && row.record.No_Surat).toUpperCase() === targetNo && !!targetNo;
  });

  if (!docRows.length) {
    throw createAppError(404, 'Dokumen pengajuan tidak ditemukan.');
  }

  const doc = buildProcurementDocument_({
    first: docRows[0].record,
    rows: docRows.map(function (row) { return row.record; })
  });

  if (normalizeText_(doc.statusPengajuan).toUpperCase() !== 'APPROVED') {
    throw createAppError(400, 'Dokumen pengajuan harus berstatus APPROVED sebelum dibuatkan link PDF.');
  }

  const fileName = sanitizeFileName_(
    'Pengajuan_' + normalizeText_(doc.noSurat).replace(/[\\/:*?"<>|]/g, '_') + '_TanpaHarga.pdf'
  );
  const pdfFolder = getOrCreateProcurementPdfFolder_(warehouse);
  const existingFiles = pdfFolder.getFilesByName(fileName);
  let file = null;

  if (existingFiles && existingFiles.hasNext()) {
    file = existingFiles.next();
  } else {
    const html = buildProcurementPdfHtml_(doc, warehouse);
    const blob = Utilities.newBlob(html, 'text/html', fileName).getAs('application/pdf');
    blob.setName(fileName);
    file = pdfFolder.createFile(blob);
  }

  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  return {
    warehouse: warehouse,
    noSurat: doc.noSurat,
    fileName: fileName,
    pdfUrl: file.getUrl()
  };
}

const ProcurementService = {
  ensureProcurementSheet: ensureProcurementSheet,
  getProcurementList: getProcurementList,
  createProcurement: createProcurement,
  approveProcurement: approveProcurement,
  cancelProcurement: cancelProcurement,
  generateProcurementPdfLink: generateProcurementPdfLink
};
