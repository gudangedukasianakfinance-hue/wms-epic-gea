/**
 * InventoryService.gs
 * ---------------------------------------------------------------------------
 * Modul 3 — Inventory (Stok real-time, Kartu Stok, Transfer Antar Gudang).
 *
 * Transfer menggunakan LockService dan Dual-Write:
 *  - Gudang asal : Stok_Aktif - qty, TRANSFER_OUT, baris Transfer_Gudang OUTBOUND.
 *  - Gudang tujuan: Stok_Aktif + qty, TRANSFER_IN, baris Transfer_Gudang INBOUND.
 */

/**
 * Seluruh posisi stok pada gudang aktif, terurut Nama_Barang A–Z.
 *
 * @param {Object} ctx Context router.
 * @return {{warehouse: string, items: Array<Object>, total: number}}
 */
function getInventoryStock(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  // Jalur baca murni: Stok_Gudang dibaca apa adanya tanpa rekonsiliasi
  // otomatis. Rekonsiliasi hanya dijalankan eksplisit lewat INVENTORY_REBUILD
  // atau pemanggilan reconcileInventoryMaster_ dari jalur mutasi.
  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);
  // Inbound_Log dibaca read-only untuk memecah Stok_Karantina menjadi
  // qcPending (Belum Putaway/Area QC), rijek, dan overSupplier.
  const inboundRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.INBOUND_LOG);
  const karantinaBySku = buildInboundKarantinaDetailBySku_(inboundRecords);

  const items = records.rows.map(function (row) {
    const item = row.record;
    const sku = normalizeText_(item.Kode_SKU).toUpperCase();
    const rawDetail = karantinaBySku[sku] || { qcPending: 0, rijek: 0, overSupplier: 0 };
    // Samakan total rincian dengan Stok_Gudang aktual (proporsional bila
    // sebagian karantina sudah terpotong Outbound/Transfer).
    item.karantinaDetail = reconcileKarantinaDetailTotal_(
      rawDetail,
      Math.max(0, toNumber_(item.Stok_Karantina))
    );
    return item;
  });

  items.sort(compareStockItems_);

  return {
    warehouse: warehouse,
    items: items,
    total: items.length
  };
}

/**
 * Agregasi rincian 3 jenis karantina per SKU dari Inbound_Log.
 *
 * - qcPending   : RECEIVED / PENDING_PUTAWAY -> max(0, Qty_RCV - Qty_Karantina)
 * - overSupplier: baris selesai -> tag [LEBIH_SUPPLIER:N] atau selisih
 *                 (Qty_QC_Pass + Qty_Karantina) - Qty_RCV, dibatasi Qty_Karantina
 * - rijek       : sisa Qty_Karantina baris selesai setelah overSupplier
 *
 * Status PENDING (rencana PO, barang belum tiba) tidak dihitung.
 *
 * @param {Object} inboundRecords Hasil readSheetRecords_ tab Inbound_Log.
 * @return {Object} Peta { SKU: { qcPending, rijek, overSupplier } }.
 */
function buildInboundKarantinaDetailBySku_(inboundRecords) {
  const bySku = {};
  const rows = inboundRecords && inboundRecords.rows ? inboundRecords.rows : [];

  rows.forEach(function (row) {
    const record = row.record || {};
    const status = normalizeText_(record.Status_Inbound).toUpperCase();
    const sku = normalizeText_(record.Kode_SKU).toUpperCase();

    if (!sku || !status || status === 'PENDING') return;

    const detail = bySku[sku] || (bySku[sku] = { qcPending: 0, rijek: 0, overSupplier: 0 });
    const qtyRcv = Math.max(0, resolveInboundReceivedQty_(record));
    const qtyQcPass = Math.max(0, toNumber_(record.Qty_QC_Pass));
    const qtyKarantina = Math.max(0, toNumber_(record.Qty_Karantina));

    if (status === 'RECEIVED' || status === 'PENDING_PUTAWAY') {
      detail.qcPending += Math.max(0, qtyRcv - qtyKarantina);
      detail.rijek += qtyKarantina;
      return;
    }

    if (COMPLETED_INBOUND_STATUSES.indexOf(status) === -1) return;

    const taggedOver = Math.max(
      parseInboundTagQty_(record.Keterangan, 'LEBIH_SUPPLIER'),
      parseInboundTagQty_(record.Keterangan, 'OVER_SUPPLIER')
    );
    const diffOver = Math.max(0, (qtyQcPass + qtyKarantina) - qtyRcv);
    const overSupplier = Math.min(qtyKarantina, Math.max(taggedOver, diffOver));

    detail.overSupplier += overSupplier;
    detail.rijek += Math.max(0, qtyKarantina - overSupplier);
  });

  return bySku;
}

/**
 * Sesuaikan total rincian karantina agar sama dengan Stok_Karantina aktual.
 * Bila total mentah lebih besar/kecil (mis. sudah terpotong Outbound), setiap
 * kategori diskalakan proporsional memakai metode sisa terbesar.
 *
 * @param {{qcPending: number, rijek: number, overSupplier: number}} detail Rincian mentah.
 * @param {number} actualTotal Stok_Karantina aktual.
 * @return {{qcPending: number, rijek: number, overSupplier: number}} Rincian selaras.
 */
function reconcileKarantinaDetailTotal_(detail, actualTotal) {
  const keys = ['qcPending', 'rijek', 'overSupplier'];
  const source = detail || {};
  const result = {
    qcPending: Math.max(0, toNumber_(source.qcPending)),
    rijek: Math.max(0, toNumber_(source.rijek)),
    overSupplier: Math.max(0, toNumber_(source.overSupplier))
  };
  const rawTotal = result.qcPending + result.rijek + result.overSupplier;
  const target = Math.max(0, toNumber_(actualTotal));

  if (rawTotal === target) return result;

  if (rawTotal === 0) {
    // Stok karantina ada tetapi log inbound tidak memberi rincian: klasifikasikan
    // sebagai Belum Putaway agar total tetap terbaca.
    result.qcPending = target;
    return result;
  }

  const factor = target / rawTotal;
  const scaled = {};
  const fractions = [];
  let allocated = 0;

  keys.forEach(function (key) {
    const value = result[key] * factor;
    scaled[key] = Math.floor(value);
    allocated += scaled[key];
    fractions.push({ key: key, fraction: value - scaled[key] });
  });

  fractions.sort(function (a, b) { return b.fraction - a.fraction; });

  let remainder = target - allocated;
  let cursor = 0;
  while (remainder > 0 && fractions.length) {
    scaled[fractions[cursor % fractions.length].key] += 1;
    remainder -= 1;
    cursor += 1;
  }

  return {
    qcPending: scaled.qcPending,
    rijek: scaled.rijek,
    overSupplier: scaled.overSupplier
  };
}

/**
 * Kode gudang untuk rekonsiliasi: menerima kode EPIC/GEA maupun nama entitas
 * ("CV EPIC", "PT GEA") yang dikirim caller manual.
 *
 * @param {*} entitas Kode/nama gudang.
 * @return {string} Kode gudang operasional.
 */
function resolveReconcileWarehouse_(entitas) {
  const text = normalizeText_(entitas).toUpperCase();

  for (let i = 0; i < OPERATIONAL_WAREHOUSE_CODES.length; i++) {
    const code = OPERATIONAL_WAREHOUSE_CODES[i];
    if (text === code || text.indexOf(code) !== -1) return code;
  }

  return resolveWarehouse_({ warehouse: normalizeText_(entitas) });
}

/** @param {*} value Saldo kartu. @return {boolean} True bila sel saldo kosong. */
function isBlankBalance_(value) {
  return value === null || value === undefined || String(value).trim() === '';
}

/**
 * Rekonsiliasi karantina dan saldo ledger ke master stok. Aman dipanggil
 * berulang (dari getInventoryStock maupun manual dari GAS):
 *  - Stok_Karantina = SUM(Qty_Karantina) Inbound_Log yang valid, BUKAN saldo.
 *  - Baris KARANTINA/INBOUND ganda untuk satu ID_Inbound dinonaktifkan.
 *  - Saldo_Awal/Saldo_Akhir kosong dihitung ulang secara kronologis.
 *  - Stok_Aktif disamakan dengan Saldo_Akhir terakhir per SKU.
 *
 * @param {*} entitas Kode/nama gudang.
 * @return {Object} Ringkasan jumlah perbaikan.
 */
function reconcileInventoryMaster_(entitas) {
  const lock = LockService.getScriptLock();
  const alreadyLocked = typeof lock.hasLock === 'function' && lock.hasLock();

  // Aman dipanggil langsung dari trigger/editor maupun dari jalur mutasi yang
  // sudah memegang ScriptLock: jangan mengambil/melepas lock dua kali.
  if (alreadyLocked) return reconcileInventoryMasterBody_(entitas);

  try {
    if (!lock.tryLock(15000)) {
      throw createAppError(409, 'Rekonsiliasi stok sedang berjalan. Coba lagi beberapa saat.');
    }

    return reconcileInventoryMasterBody_(entitas);
  } finally {
    try { SpreadsheetApp.flush(); } catch (error) {}
    try { lock.releaseLock(); } catch (error) {}
  }
}

/**
 * Inti rekonsiliasi; selalu dipanggil dengan ScriptLock sudah dipegang.
 *
 * @param {*} entitas Kode/nama gudang.
 * @return {Object} Ringkasan jumlah perbaikan.
 */
function reconcileInventoryMasterBody_(entitas) {
  const warehouse = resolveReconcileWarehouse_(entitas);
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const stockRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);
  // Inbound_Log/Kartu_Stok bersifat opsional pada spreadsheet lama; bila tab
  // belum ada, rekonsiliasi tetap sukses tanpa menghapus data yang ada.
  const inboundRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.INBOUND_LOG);
  const kartuRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
  const timestamp = currentTimestamp_();
  const stats = {
    warehouse: warehouse,
    skuCount: 0,
    quarantineFixed: 0,
    duplicateFixed: 0,
    balanceFixed: 0,
    stockSynced: 0,
    reconciled: true
  };

  const stockBySku = {};
  (stockRecords.rows || []).forEach(function (row) {
    const sku = normalizeText_(row.record.Kode_SKU).toUpperCase();
    if (!sku || Object.prototype.hasOwnProperty.call(stockBySku, sku)) return;
    stockBySku[sku] = row;
  });
  stats.skuCount = Object.keys(stockBySku).length;

  // ---------- 1. Akumulasi Qty_Karantina murni dari Inbound_Log ----------
  const quarantineBySku = {};
  const inboundById = {};
  if (inboundRecords.sheet) {
    (inboundRecords.rows || []).forEach(function (row) {
      const status = normalizeText_(row.record.Status_Inbound).toUpperCase();
      const sku = normalizeText_(row.record.Kode_SKU).toUpperCase();
      if (!sku) return;

      // RECEIVED/PENDING_PUTAWAY: seluruh qty yang sudah tiba ditahan sebagai
      // Stok_Karantina (area QC / Belum Putaway). PENDING (rencana PO) = 0.
      // PUTAWAY_COMPLETED/selesai: hanya sisa Qty_Karantina (permanen) yang tetap.
      let pendingHold = 0;
      if (status === 'RECEIVED' || status === 'PENDING_PUTAWAY') {
        pendingHold = Math.max(0, resolveInboundReceivedQty_(row.record));
      } else if (status !== 'PENDING' && COMPLETED_INBOUND_STATUSES.indexOf(status) !== -1) {
        pendingHold = Math.max(0, toNumber_(row.record.Qty_Karantina));
      } else {
        // Status tidak dikenal: jangan ganggu akumulasi.
        pendingHold = 0;
      }

      quarantineBySku[sku] = (quarantineBySku[sku] || 0) + pendingHold;
      const id = normalizeText_(row.record.ID_Inbound).toUpperCase();
      if (id && status !== 'RECEIVED' && COMPLETED_INBOUND_STATUSES.indexOf(status) !== -1) inboundById[id] = row.record;
    });
  }

  Object.keys(stockBySku).forEach(function (sku) {
    if (!inboundRecords.sheet) return;
    const row = stockBySku[sku];
    const expected = quarantineBySku[sku] || 0;
    if (toNumber_(row.record.Stok_Karantina) !== expected) {
      updateRecordFields_(stockRecords, row.rowNumber, { Stok_Karantina: expected, Last_Update: timestamp });
      row.record.Stok_Karantina = expected;
      row.record.Last_Update = timestamp;
      stats.quarantineFixed++;
    }
  });

  // ---------- 2. Dedupe referensi & kumpulkan ledger aktif ----------
  const ledgerTypes = {
    INBOUND: true,
    OUTBOUND: true,
    OUTBOUND_ROLLBACK: true,
    OUTBOUND_CANCEL: true,
    TRANSFER_IN: true,
    TRANSFER_OUT: true,
    ADJUSTMENT_SO: true
  };
  const seenReference = {};
  const quarantineRows = [];
  const ledgerBySku = {};
  const canWriteKartu = kartuRecords.sheet && kartuRecords.headerIndex.Jenis_Transaksi !== undefined;
  const rows = (kartuRecords.rows || []).slice().sort(function (a, b) {
    // Perbandingan string membuat "3 November 2026" tampil setelah "25 November".
    const byDate = parseFlexibleDateMs_(a.record.Tanggal) - parseFlexibleDateMs_(b.record.Tanggal);
    return byDate || a.rowNumber - b.rowNumber;
  });

  // Pass 1: tentukan keeper per kunci (Jenis|Ref|SKU) dengan prioritas Qty_Masuk > 0.
  const dedupeKeeperByKey = {};
  rows.forEach(function (row) {
    const record = row.record;
    const type = normalizeText_(record.Jenis_Transaksi).toUpperCase();
    const ref = normalizeText_(record.Referensi_ID).toUpperCase();
    if ((type !== 'KARANTINA' && type !== 'INBOUND') || !ref) return;
    const skuKey = normalizeText_(record.Kode_SKU).toUpperCase();
    const dedupeKey = type + '|' + ref + '|' + skuKey;
    const qtyMasuk = Math.max(0, toNumber_(record.Qty_Masuk));
    const current = dedupeKeeperByKey[dedupeKey];
    if (!current) {
      dedupeKeeperByKey[dedupeKey] = { rowNumber: row.rowNumber, qtyMasuk: qtyMasuk };
      return;
    }
    // Prioritaskan baris bernilai Qty_Masuk > 0 di atas baris 0.
    if (current.qtyMasuk <= 0 && qtyMasuk > 0) {
      dedupeKeeperByKey[dedupeKey] = { rowNumber: row.rowNumber, qtyMasuk: qtyMasuk };
    }
  });

  rows.forEach(function (row) {
    const record = row.record;
    const type = normalizeText_(record.Jenis_Transaksi).toUpperCase();
    const ref = normalizeText_(record.Referensi_ID).toUpperCase();

    if ((type === 'KARANTINA' || type === 'INBOUND') && ref) {
      const skuKey = normalizeText_(record.Kode_SKU).toUpperCase();
      const dedupeKey = type + '|' + ref + '|' + skuKey;
      const keeper = dedupeKeeperByKey[dedupeKey];

      if (keeper && row.rowNumber !== keeper.rowNumber) {
        if (canWriteKartu) {
          // Dinonaktifkan, bukan dihapus: audit trail tetap ada tetapi tidak
          // dihitung sebagai transaksi INBOUND/KARANTINA ganda.
          const duplicateType = 'DUPLICATE_' + type;
          updateRecordFields_(kartuRecords, row.rowNumber, { Jenis_Transaksi: duplicateType });
          record.Jenis_Transaksi = duplicateType;
          stats.duplicateFixed++;
        }
        return;
      }
    }

    if (type === 'KARANTINA') {
      quarantineRows.push(row);
      return; // Karantina tidak ikut mengubah saldo stok aktif.
    }

    const sku = normalizeText_(record.Kode_SKU).toUpperCase();
    if (!sku || !ledgerTypes[type]) return;
    if (!ledgerBySku[sku]) ledgerBySku[sku] = [];
    ledgerBySku[sku].push(row);
  });

  // ---------- 3. Saldo berjalan kronologis + sinkron Stok_Aktif ----------
  Object.keys(ledgerBySku).forEach(function (sku) {
    const entries = ledgerBySku[sku];
    const deltas = entries.map(function (row) {
      const record = row.record;
      return Math.max(0, toNumber_(record.Qty_Masuk)) - Math.max(0, toNumber_(record.Qty_Keluar));
    });
    const before = [];
    const after = [];
    let anchor = -1;

    // Jangkar = baris yang saldonya sudah valid (Akhir - Awal = delta).
    for (let i = 0; i < entries.length; i++) {
      const record = entries[i].record;
      if (!isBlankBalance_(record.Saldo_Awal) && !isBlankBalance_(record.Saldo_Akhir) &&
          toNumber_(record.Saldo_Akhir) - toNumber_(record.Saldo_Awal) === deltas[i]) {
        anchor = i;
        break;
      }
    }

    if (anchor >= 0) {
      before[anchor] = toNumber_(entries[anchor].record.Saldo_Awal);
      after[anchor] = before[anchor] + deltas[anchor];
      for (let i = anchor + 1; i < entries.length; i++) {
        before[i] = after[i - 1];
        after[i] = before[i] + deltas[i];
      }
      for (let i = anchor - 1; i >= 0; i--) {
        after[i] = before[i + 1];
        before[i] = after[i] - deltas[i];
      }
    } else {
      // Tanpa jangkar, Saldo_Akhir terakhir berangkat dari Stok_Aktif sistem.
      const stock = stockBySku[sku];
      const last = entries.length - 1;
      after[last] = stock ? toNumber_(stock.record.Stok_Aktif) : 0;
      before[last] = after[last] - deltas[last];
      for (let i = last - 1; i >= 0; i--) {
        after[i] = before[i + 1];
        before[i] = after[i] - deltas[i];
      }
    }

    entries.forEach(function (row, index) {
      const record = row.record;
      if (isBlankBalance_(record.Saldo_Awal) || isBlankBalance_(record.Saldo_Akhir) ||
          toNumber_(record.Saldo_Awal) !== before[index] || toNumber_(record.Saldo_Akhir) !== after[index]) {
        if (kartuRecords.sheet && kartuRecords.headerIndex.Saldo_Awal !== undefined && kartuRecords.headerIndex.Saldo_Akhir !== undefined) {
          updateRecordFields_(kartuRecords, row.rowNumber, { Saldo_Awal: before[index], Saldo_Akhir: after[index] });
          record.Saldo_Awal = before[index];
          record.Saldo_Akhir = after[index];
          stats.balanceFixed++;
        }
      }
    });

    const stock = stockBySku[sku];
    const finalBalance = after[entries.length - 1];
    if (stock && toNumber_(stock.record.Stok_Aktif) !== finalBalance) {
      updateRecordFields_(stockRecords, stock.rowNumber, { Stok_Aktif: finalBalance, Last_Update: timestamp });
      stock.record.Stok_Aktif = finalBalance;
      stock.record.Last_Update = timestamp;
      stats.stockSynced++;
    }
  });

  // ---------- 4. Baris KARANTINA: qty murni, saldo = Stok_Aktif akhir ----------
  if (kartuRecords.sheet) {
    quarantineRows.forEach(function (row) {
      const record = row.record;
      const ref = normalizeText_(record.Referensi_ID).toUpperCase();
      const inbound = inboundById[ref];
      const stock = stockBySku[normalizeText_(record.Kode_SKU).toUpperCase()];
      const activeBalance = stock ? toNumber_(stock.record.Stok_Aktif) : 0;
      const fields = {};

      if (inbound && kartuRecords.headerIndex.Qty_Masuk !== undefined && kartuRecords.headerIndex.Qty_Keluar !== undefined) {
        const expectedQty = Math.max(0, toNumber_(inbound.Qty_Karantina));
        if (toNumber_(record.Qty_Masuk) !== expectedQty || toNumber_(record.Qty_Keluar) !== 0) {
          fields.Qty_Masuk = expectedQty;
          fields.Qty_Keluar = 0;
        }
      }

      if (kartuRecords.headerIndex.Saldo_Awal !== undefined && kartuRecords.headerIndex.Saldo_Akhir !== undefined &&
          (isBlankBalance_(record.Saldo_Awal) || isBlankBalance_(record.Saldo_Akhir) ||
           toNumber_(record.Saldo_Awal) !== activeBalance || toNumber_(record.Saldo_Akhir) !== activeBalance)) {
        fields.Saldo_Awal = activeBalance;
        fields.Saldo_Akhir = activeBalance;
      }

      const names = Object.keys(fields);
      if (!names.length) return;
      updateRecordFields_(kartuRecords, row.rowNumber, fields);
      names.forEach(function (name) { record[name] = fields[name]; });
      stats.balanceFixed++;
    });
  }

  return stats;
}

/**
 * Parser tanggal fleksibel untuk pengurutan Kronologis Kartu_Stok.
 * Mendukung Date, serial Spreadsheet, ISO, dd/mm/yyyy, format Inggris, dan
 * nama bulan Bahasa Indonesia (contoh: "25 November 2026").
 *
 * @param {*} value Nilai tanggal mentah.
 * @return {number} Milidetik UTC yang dapat dibandingkan; 0 bila tidak valid.
 */
function parseFlexibleDateMs_(value) {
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

  const monthNames = {
    january: 1, januari: 1, february: 2, februari: 2, march: 3, maret: 3,
    april: 4, may: 5, mei: 5, june: 6, juni: 6, july: 7, juli: 7,
    august: 8, agustus: 8, september: 9, october: 10, oktober: 10,
    november: 11, december: 12, desember: 12
  };
  match = text.match(/^(\d{1,2})\s+([A-Za-z]+)\.?\s+(\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);

  if (match && monthNames[match[2].toLowerCase()]) {
    return Date.UTC(
      Number(match[3]), Number(monthNames[match[2].toLowerCase()]) - 1, Number(match[1]),
      Number(match[4] || 0), Number(match[5] || 0), Number(match[6] || 0)
    );
  }

  match = text.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);

  if (match && monthNames[match[1].toLowerCase()]) {
    return Date.UTC(
      Number(match[3]), Number(monthNames[match[1].toLowerCase()]) - 1, Number(match[2]),
      Number(match[4] || 0), Number(match[5] || 0), Number(match[6] || 0)
    );
  }

  const parsed = new Date(text);
  return isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}

/**
 * Prioritas urutan mutasi khi tanggal identik (lebih kecil = lebih dulu).
 *
 * @param {string} jenis Jenis transaksi.
 * @return {number} Prioritas urutan.
 */
function rebuildTransactionPriority_(jenis) {
  const type = normalizeText_(jenis).toUpperCase();

  if (type === 'INBOUND') return 0;
  if (type === 'KARANTINA') return 1;
  if (type === 'STOCK_OPNAME' || type.indexOf('ADJUSTMENT') === 0) return 2;
  if (type === 'OUTBOUND') return 3;

  return 4;
}

/**
 * Bangun satu baris sheet berdasarkan urutan header yang sudah ada.
 * Kolom yang tidak dikirim tetap diisi string kosong agar struktur sheet
 * tidak berubah.
 *
 * @param {Array<string>} headers Header sheet.
 * @param {Object} record Nilai per nama kolom.
 * @return {Array<*>} Baris siap untuk setValues.
 */
function buildSheetRowFromRecord_(headers, record) {
  return (headers || []).map(function (header) {
    if (!header) return '';
    return record && Object.prototype.hasOwnProperty.call(record, header)
      ? record[header]
      : '';
  });
}

/**
 * Bersihkan baris data sheet (baris 2 ke bawah) tanpa menyentuh header.
 * Memakai clearContent sekali panggil bila tersedia; fallback untuk mock/test
 * memakai deleteRow dari bawah.
 *
 * @param {Object} sheet Sheet yang akan dibersihkan.
 */
function clearSheetDataRows_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return;

  const lastColumn = Math.max(1, sheet.getLastColumn());
  const range = sheet.getRange(2, 1, lastRow - 1, lastColumn);

  if (typeof range.clearContent === 'function') {
    range.clearContent();
    invalidateSheetRecordsCache_(sheet);
    return;
  }

  for (let rowNumber = lastRow; rowNumber >= 2; rowNumber--) {
    sheet.deleteRow(rowNumber);
  }

  invalidateSheetRecordsCache_(sheet);
}

/**
 * Rebuild Kartu_Stok dan Stok_Gudang dari sumber kebenaran Inbound_Log dan
 * Outbound_Log. Tidak ada tab backup yang dibuat: baris data Kartu_Stok
 * dibersihkan dari baris 2, lalu hasil rolling dari nol ditulis sekali dengan
 * setValues. Stok_Aktif/Stok_Karantina disinkronkan ke Stok_Gudang dalam satu
 * batch write. Header baris 1 dan urutan kolom tidak diubah. Script lock
 * dilepas di finally.
 *
 * @param {string} [targetEntitas] EPIC, GEA, atau kosong untuk keduanya.
 * @return {Object|Array<Object>} Ringkasan per gudang (array jika keduanya).
 */
function rebuildInventoryFromSourceLogs(targetEntitas) {
  const lock = LockService.getScriptLock();

  try {
    if (!lock.tryLock(30000)) {
      throw createAppError(409, 'Rebuild stok sedang berjalan. Coba lagi beberapa saat.');
    }

    const text = normalizeText_(targetEntitas).toUpperCase();
    const targets = [];

    if (!text) {
      OPERATIONAL_WAREHOUSE_CODES.forEach(function (code) { targets.push(code); });
    } else if (text === 'EPIC' || text === 'GEA') {
      targets.push(text);
    } else {
      // Nama entitas ("CV EPIC"/"PT GEA") diterima seperti pada reconcile.
      targets.push(resolveReconcileWarehouse_(targetEntitas));
    }

    const results = targets.map(function (warehouse) {
      return rebuildInventoryForWarehouse_(warehouse);
    });

    return results.length === 1 ? results[0] : results;
  } finally {
    try { SpreadsheetApp.flush(); } catch (error) {}
    // Dipanggil tanpa syarat: bila tryLock gagal pun tidak boleh ada sisa lock.
    try { lock.releaseLock(); } catch (error) {}
  }
}

/**
 * Satu pasang rebuild untuk satu gudang operasional.
 *
 * @param {string} warehouse Kode gudang EPIC/GEA.
 * @return {Object} Ringkasan hasil rebuild.
 */
function rebuildInventoryForWarehouse_(warehouse) {
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const timestamp = currentTimestamp_();
  const summary = {
    warehouse: warehouse,
    jumlahSku: 0,
    totalBarisKartuStok: 0,
    totalInbound: 0,
    totalOutbound: 0,
    totalKarantina: 0,
    totalOpname: 0,
    totalTransfer: 0,
    duplicateStokFixed: 0
  };

  // 1. Baca sumber kebenaran dan Kartu_Stok lama (untuk mutasi manual).
  // Tidak ada sheet backup yang dibuat atau ditulis selama rebuild.
  const kartuRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
  const stockRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.STOK_GUDANG);
  const inboundRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.INBOUND_LOG);
  const outboundRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
  const opnameRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.STOCK_OPNAME);
  const transferRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.TRANSFER_GUDANG);
  const mutations = [];

  const seenInbound = {};
  const seenOutbound = {};
  const seenManual = {};
  const quarantineBySku = {};
  const skuMetaBySku = {};
  const observedSkuBySku = {};

  /**
   * Simpan metadata SKU untuk baris Stok_Gudang yang harus dibuat ulang.
   * Nama_Barang lebih diutamakan dari Inbound_Log; Lokasi_Rak selalu mengikuti
   * nilai terakhir yang terisi pada Inbound_Log.
   */
  function noteSkuMeta_(sku, namaBarang, lokasiRak, fromInbound) {
    const key = normalizeText_(sku).trim();
    if (!key) return;

    const meta = skuMetaBySku[key] || (skuMetaBySku[key] = { nama: '', lokasi: '' });
    const nama = normalizeText_(namaBarang);

    if (nama && (fromInbound || !meta.nama)) meta.nama = nama;
    if (fromInbound) {
      const lokasi = normalizeText_(lokasiRak);
      if (lokasi) meta.lokasi = lokasi;
    }
  }

  // 1a. Inbound_Log -> INBOUND dan KARANTINA.
  (inboundRecords.rows || []).forEach(function (row) {
    const record = row.record;
    const sku = normalizeText_(record.Kode_SKU).trim();

    // Metadata dikumpulkan dari seluruh baris agar lokasi rak terakhir tetap
    // dipakai walaupun baris terakhir bukan sumber saldo.
    noteSkuMeta_(sku, record.Nama_Barang, record.Lokasi_Rak, true);

    const status = normalizeText_(record.Status_Inbound).toUpperCase();
    const incomingHold = status === 'RECEIVED' || status === 'PENDING_PUTAWAY';
    const completed = !incomingHold && status !== 'PENDING' &&
      COMPLETED_INBOUND_STATUSES.indexOf(status) !== -1;

    if (!incomingHold && !completed) return;
    if (!sku) return;

    observedSkuBySku[sku] = true;

    const id = normalizeText_(record.ID_Inbound).trim();
    if (!id) return;

    // Hitung qty lebih dulu agar kunci deduplikasi dapat membedakan
    // partial receipt (ID + SKU sama, qty/No_PO berbeda).
    const qtyRcv = Math.max(0, resolveInboundReceivedQty_(record));
    const qtyKarantina = Math.max(0, toNumber_(record.Qty_Karantina));
    const rawQcPass = Math.max(0, toNumber_(record.Qty_QC_Pass));
    // Qty aktif kanonik (sama dengan executePutaway/sync) agar tidak ada drift.
    const qtyQcPass = Math.max(0, resolveCanonicalInboundActiveQty_(record));
    const noPo = normalizeText_(record.No_PO_SJ);

    // Sertakan No_PO_SJ dan qty agar penerimaan bertahap (partial receipt)
    // tidak dianggap duplikat. Hanya baris yang benar-benar identik dibuang.
    const dedupeKey = [id, sku, noPo, qtyRcv, qtyQcPass, qtyKarantina].join('|');
    if (seenInbound[dedupeKey]) return;
    seenInbound[dedupeKey] = true;

    const common = {
      // Tanggal kosong tidak boleh menghasilkan baris yang tidak akan lolos
      // filter bulan di Kartu Stok. Format juga diseragamkan.
      Tanggal: normalizeKartuStokTanggal_(record.Tanggal, timestamp),
      Kode_SKU: sku,
      Referensi_ID: id,
      PIC: normalizeText_(record.PIC) || 'System'
    };

    // Barang sudah tiba tetapi belum QC pass: seluruh Qty_RCV masih berada di
    // area QC/Belum Putaway sehingga hanya dicatat sebagai KARANTINA.
    if (incomingHold) {
      if (qtyRcv > 0) {
        mutations.push(Object.assign({}, common, {
          Jenis_Transaksi: 'KARANTINA',
          Qty_Masuk: qtyRcv,
          Qty_Keluar: 0
        }));
        summary.totalKarantina++;
        quarantineBySku[sku] = (quarantineBySku[sku] || 0) + qtyRcv;
      }
      return;
    }

    if (qtyQcPass > 0) {
      mutations.push(Object.assign({}, common, {
        Jenis_Transaksi: 'INBOUND',
        Qty_Masuk: qtyQcPass,
        Qty_Keluar: 0
      }));
      summary.totalInbound++;
    }

    if (qtyKarantina > 0) {
      mutations.push(Object.assign({}, common, {
        Jenis_Transaksi: 'KARANTINA',
        Qty_Masuk: qtyKarantina,
        Qty_Keluar: 0
      }));
      summary.totalKarantina++;
      quarantineBySku[sku] = (quarantineBySku[sku] || 0) + qtyKarantina;
    }
  });

  // 1b. Outbound_Log -> OUTBOUND hanya untuk status PICK ke atas.
  (outboundRecords.rows || []).forEach(function (row) {
    const record = row.record;
    const sku = normalizeText_(record.Kode_SKU).trim();

    noteSkuMeta_(sku, record.Nama_Barang, '', false);

    const status = normalizeText_(
      record.Status_Kirim || record.Status_Outbound || record.Status
    ).toUpperCase();

    if (OUTBOUND_STATUS_GROUPS.STOCK_OUT.indexOf(status) === -1) return;
    if (!sku) return;

    observedSkuBySku[sku] = true;

    const id = normalizeText_(record.ID_Outbound).trim();
    if (!id) return;

    const dedupeKey = id + '|' + sku;
    if (seenOutbound[dedupeKey]) return;
    seenOutbound[dedupeKey] = true;

    const qtyValue = normalizeText_(record.Qty_Pick) || normalizeText_(record.Qty_Order) || normalizeText_(record.Qty);
    const qtyKeluar = Math.max(0, toNumber_(qtyValue));
    if (!(qtyKeluar > 0)) return;

    mutations.push({
      Tanggal: normalizeKartuStokTanggal_(record.Tanggal_Pick || record.Tanggal_Dispatch || record.Tanggal, timestamp),
      Kode_SKU: sku,
      Referensi_ID: id,
      Jenis_Transaksi: 'OUTBOUND',
      Qty_Masuk: 0,
      Qty_Keluar: qtyKeluar,
      PIC: normalizeText_(record.PIC) || 'System'
    });
    summary.totalOutbound++;
  });

  // 1c. Stock_Opname yang sudah APPROVED -> ADJUSTMENT_SO. Selisih menjadi
  // sumber kebenaran adjustment agar rebuild tidak bergantung pada Kartu lama.
  (opnameRecords.rows || []).forEach(function (row) {
    const record = row.record;
    const status = normalizeText_(record.Status_SO).toUpperCase();

    if (status !== 'APPROVED') return;

    const sku = normalizeText_(record.Kode_SKU).trim();
    const id = normalizeText_(record.ID_SO).trim();
    if (!sku || !id) return;

    const rawSelisih = normalizeText_(record.Selisih);
    const selisih = rawSelisih !== ''
      ? toNumber_(rawSelisih)
      : toNumber_(record.Stok_Fisik) - toNumber_(record.Stok_Sistem);
    if (!selisih) return;

    const jenis = 'ADJUSTMENT_SO';
    const dedupeKey = id + '|' + sku + '|' + jenis;
    if (seenManual[dedupeKey]) return;
    seenManual[dedupeKey] = true;

    mutations.push({
      Tanggal: normalizeKartuStokTanggal_(record.Tgl_Adjustment || record.Tanggal_SO, timestamp),
      Kode_SKU: sku,
      Referensi_ID: id,
      Jenis_Transaksi: jenis,
      Qty_Masuk: selisih > 0 ? selisih : 0,
      Qty_Keluar: selisih < 0 ? Math.abs(selisih) : 0,
      PIC: normalizeText_(record.Approved_By) || 'System'
    });
    summary.totalOpname++;
  });

  // 1d. Transfer_Gudang SELESAI -> TRANSFER_OUT/TRANSFER_IN sesuai peran gudang.
  (transferRecords.rows || []).forEach(function (row) {
    const record = row.record;
    const status = normalizeText_(record.Status).toUpperCase();

    if (status !== 'SELESAI' && status !== 'COMPLETED' && status !== 'APPROVED') return;

    const tipe = normalizeText_(record.Tipe).toUpperCase();
    const asal = normalizeText_(record.Gudang_Asal).toUpperCase();
    const tujuan = normalizeText_(record.Gudang_Tujuan).toUpperCase();
    let jenis = '';

    if ((tipe === 'OUTBOUND' || tipe === 'TRANSFER_OUT') && asal === warehouse) {
      jenis = 'TRANSFER_OUT';
    } else if ((tipe === 'INBOUND' || tipe === 'TRANSFER_IN') && tujuan === warehouse) {
      jenis = 'TRANSFER_IN';
    }

    if (!jenis) return;

    const sku = normalizeText_(record.Kode_SKU).trim();
    const id = normalizeText_(record.ID_Transfer).trim();
    const qty = Math.max(0, toNumber_(record.Qty));
    if (!sku || !id || !(qty > 0)) return;

    const dedupeKey = id + '|' + sku + '|' + jenis;
    if (seenManual[dedupeKey]) return;
    seenManual[dedupeKey] = true;

    mutations.push({
      Tanggal: normalizeKartuStokTanggal_(record.Tanggal, timestamp),
      Kode_SKU: sku,
      Referensi_ID: id,
      Jenis_Transaksi: jenis,
      Qty_Masuk: jenis === 'TRANSFER_IN' ? qty : 0,
      Qty_Keluar: jenis === 'TRANSFER_OUT' ? qty : 0,
      PIC: normalizeText_(record.PIC) || 'System'
    });
    summary.totalTransfer++;
  });

  // 1e. Mutasi manual/opname dari Kartu_Stok lama tetap dipertahankan.
  (kartuRecords.rows || []).forEach(function (row) {
    const record = row.record;
    const jenis = normalizeText_(record.Jenis_Transaksi).toUpperCase();
    if (jenis !== 'STOCK_OPNAME' && jenis.indexOf('ADJUSTMENT') !== 0) return;

    const sku = normalizeText_(record.Kode_SKU).trim();
    const referensi = normalizeText_(record.Referensi_ID).trim();
    if (!sku) return;

    const dedupeKey = referensi + '|' + sku + '|' + jenis;
    if (seenManual[dedupeKey]) return;
    seenManual[dedupeKey] = true;

    mutations.push({
      Tanggal: normalizeKartuStokTanggal_(record.Tanggal, timestamp),
      Kode_SKU: sku,
      Referensi_ID: referensi,
      Jenis_Transaksi: jenis,
      Qty_Masuk: Math.max(0, toNumber_(record.Qty_Masuk)),
      Qty_Keluar: Math.max(0, toNumber_(record.Qty_Keluar)),
      PIC: normalizeText_(record.PIC) || 'System'
    });
  });

  // 2. Urutkan kronologis per SKU dengan tie-priority yang ditentukan.
  mutations.sort(function (a, b) {
    const bySku = a.Kode_SKU.localeCompare(b.Kode_SKU, undefined, { sensitivity: 'base' });
    if (bySku !== 0) return bySku;

    const byDate = parseFlexibleDateMs_(a.Tanggal) - parseFlexibleDateMs_(b.Tanggal);
    if (byDate !== 0) return byDate;

    const byPriority = rebuildTransactionPriority_(a.Jenis_Transaksi) - rebuildTransactionPriority_(b.Jenis_Transaksi);
    if (byPriority !== 0) return byPriority;

    return a.Referensi_ID.localeCompare(b.Referensi_ID, undefined, { sensitivity: 'base' });
  });

  // 3. Bersihkan baris data Kartu_Stok (baris 1 header tetap utuh), hitung saldo
  //    berjalan dari nol, lalu tulis seluruh baris dalam sekali setValues.
  clearSheetDataRows_(kartuRecords.sheet);

  const stockBySku = {};
  (stockRecords.rows || []).forEach(function (row) {
    const sku = normalizeText_(row.record.Kode_SKU).trim();
    if (!sku) return;

    if (!Object.prototype.hasOwnProperty.call(stockBySku, sku)) {
      // Baris pertama menjadi kanonik; duplikatnya ikut dikoreksi di langkah 4.
      stockBySku[sku] = { row: row, duplicates: [] };
      return;
    }

    stockBySku[sku].duplicates.push(row);
  });

  const finalSaldoBySku = {};
  const sequenceByDate = {};
  const kartuRows = [];
  let totalBaris = 0;
  let previousSku = null;
  let runningSaldo = 0;

  mutations.forEach(function (mutation) {
    if (mutation.Kode_SKU !== previousSku) {
      previousSku = mutation.Kode_SKU;
      runningSaldo = 0;
    }

    const saldoAwal = runningSaldo;
    if (mutation.Jenis_Transaksi === 'KARANTINA') {
      runningSaldo = saldoAwal;
    } else {
      runningSaldo = saldoAwal + mutation.Qty_Masuk - mutation.Qty_Keluar;
    }

    totalBaris++;
    const isoDate = parseFlexibleDateMs_(mutation.Tanggal) || parseFlexibleDateMs_(timestamp);
    const datePart = Utilities.formatDate(new Date(isoDate), CONFIG.TIMEZONE, 'yyyyMMdd');
    if (!sequenceByDate[datePart]) sequenceByDate[datePart] = 0;
    sequenceByDate[datePart]++;
    const idMutasi = 'MUT-' + datePart + '-' + String(sequenceByDate[datePart]).padStart(4, '0');

    kartuRows.push(buildSheetRowFromRecord_(kartuRecords.headers, {
      ID_Mutasi: idMutasi,
      Tanggal: mutation.Tanggal,
      Kode_SKU: mutation.Kode_SKU,
      Referensi_ID: mutation.Referensi_ID,
      Jenis_Transaksi: mutation.Jenis_Transaksi,
      Saldo_Awal: saldoAwal,
      Qty_Masuk: mutation.Qty_Masuk,
      Qty_Keluar: mutation.Qty_Keluar,
      Saldo_Akhir: runningSaldo,
      PIC: mutation.PIC
    }));

    finalSaldoBySku[mutation.Kode_SKU] = runningSaldo;
  });

  if (kartuRows.length > 0) {
    kartuRecords.sheet
      .getRange(2, 1, kartuRows.length, kartuRecords.headers.length)
      .setValues(kartuRows);
    invalidateSheetRecordsCache_(kartuRecords);
  }

  summary.totalBarisKartuStok = totalBaris;

  // 4. Sinkronkan Stok_Gudang (termasuk SKU tanpa mutasi -> 0). Baris existing
  //    dipertahankan posisinya, duplikat dinolkan, SKU baru ditambahkan, lalu
  //    seluruh baris ditulis sekali dengan setValues.
  const allSkus = {};
  Object.keys(stockBySku).forEach(function (sku) { allSkus[sku] = true; });
  Object.keys(finalSaldoBySku).forEach(function (sku) { allSkus[sku] = true; });
  // Sheet bisa saja dikosongkan manual sampai baris 2 ke bawah. SKU dari log
  // tetap harus muncul kembali dengan saldo akhir hasil rebuild.
  Object.keys(observedSkuBySku).forEach(function (sku) { allSkus[sku] = true; });

  const stockHeaderCount = Math.max(1, stockRecords.headers.length);
  const stockLastRow = stockRecords.sheet.getLastRow();
  const stockValues = stockLastRow > 1
    ? stockRecords.sheet.getRange(2, 1, stockLastRow - 1, stockHeaderCount).getValues()
    : [];

  function setStockValue_(rowNumber, header, value) {
    const columnIndex = stockRecords.headerIndex[header];
    if (columnIndex === undefined || columnIndex === null) {
      throw createAppError(500, 'Kolom ' + header + ' tidak ditemukan pada tab ' + stockRecords.sheetName + '.');
    }

    const valuesIndex = rowNumber - 2;
    if (valuesIndex < 0 || valuesIndex >= stockValues.length) return;

    const line = stockValues[valuesIndex] || (stockValues[valuesIndex] = []);
    while (line.length < stockHeaderCount) line.push('');
    line[columnIndex] = value;
  }

  Object.keys(allSkus).forEach(function (sku) {
    const finalSaldo = Object.prototype.hasOwnProperty.call(finalSaldoBySku, sku) ? finalSaldoBySku[sku] : 0;
    const karantina = quarantineBySku[sku] || 0;
    const canonical = stockBySku[sku];
    const row = canonical ? canonical.row : null;

    if (row) {
      setStockValue_(row.rowNumber, 'Stok_Aktif', finalSaldo);
      setStockValue_(row.rowNumber, 'Stok_Karantina', karantina);
      setStockValue_(row.rowNumber, 'Last_Update', timestamp);
      row.record.Stok_Aktif = finalSaldo;
      row.record.Stok_Karantina = karantina;
      row.record.Last_Update = timestamp;

      // Baris duplikat untuk SKU yang sama tidak boleh menyimpan saldo basi.
      (canonical.duplicates || []).forEach(function (duplicate) {
        setStockValue_(duplicate.rowNumber, 'Stok_Aktif', 0);
        setStockValue_(duplicate.rowNumber, 'Stok_Karantina', 0);
        setStockValue_(duplicate.rowNumber, 'Last_Update', timestamp);
        duplicate.record.Stok_Aktif = 0;
        duplicate.record.Stok_Karantina = 0;
        duplicate.record.Last_Update = timestamp;
        summary.duplicateStokFixed++;
      });
    } else {
      // SKU baru dari log ditambahkan lengkap sesuai schema Stok_Gudang.
      // Urutan header sheet tidak diubah; buildSheetRowFromRecord_ mengisi
      // kolom berdasarkan nama header.
      const meta = skuMetaBySku[sku] || {};
      stockValues.push(buildSheetRowFromRecord_(stockRecords.headers, {
        ID_Gudang: warehouse,
        Kode_SKU: sku,
        Nama_Barang: meta.nama || sku,
        Lokasi_Rak: meta.lokasi || 'UNASSIGNED',
        Stok_Aktif: finalSaldo,
        Stok_Karantina: karantina,
        Last_Update: timestamp
      }));
    }
  });

  if (stockValues.length > 0) {
    stockRecords.sheet
      .getRange(2, 1, stockValues.length, stockHeaderCount)
      .setValues(stockValues);
    invalidateSheetRecordsCache_(stockRecords);
  }

  summary.jumlahSku = Object.keys(allSkus).length;
  return summary;
}

/**
 * Wrapper tanpa argumen untuk menjalankan rebuild EPIC dari dropdown editor GAS.
 *
 * @return {Object} Ringkasan rebuild EPIC.
 */
function rebuildInventoryEpic() {
  return rebuildInventoryFromSourceLogs('EPIC');
}

/**
 * Wrapper tanpa argumen untuk menjalankan rebuild GEA dari dropdown editor GAS.
 *
 * @return {Object} Ringkasan rebuild GEA.
 */
function rebuildInventoryGea() {
  return rebuildInventoryFromSourceLogs('GEA');
}

/** Alias kompatibilitas untuk getInventoryStock. */
function getInventorySummary(ctx) {
  return getInventoryStock(ctx);
}

/**
 * Pembanding stok real-time: Nama_Barang A–Z, lalu Kode_SKU.
 *
 * @param {Object} a Item pertama.
 * @param {Object} b Item kedua.
 * @return {number} Hasil localeCompare.
 */
function compareStockItems_(a, b) {
  const namaA = normalizeText_(a.Nama_Barang);
  const namaB = normalizeText_(b.Nama_Barang);
  const byName = namaA.localeCompare(namaB, undefined, { sensitivity: 'base' });

  if (byName !== 0) return byName;

  return normalizeText_(a.Kode_SKU).localeCompare(
    normalizeText_(b.Kode_SKU),
    undefined,
    { sensitivity: 'base' }
  );
}

/**
 * Batas jumlah transaksi pada tampilan Kartu_Stok tanpa filter SKU. Payload
 * dibatasi agar browser tidak memuat seluruh riwayat gudang sekaligus.
 */
const KARTU_STOK_ALL_MAX_ROWS = 300;

/**
 * Peta master barang untuk enrichment laporan/kartu stok.
 * @return {Object<string,{Nama_Barang:string,Kategori:string,Satuan:string}>}
 */
function buildMasterBarangMap_() {
  if (REQUEST_CACHE_.masterBarangMap) return REQUEST_CACHE_.masterBarangMap;

  var map = {};
  try {
    var rows = (typeof getMasterData === 'function') ? getMasterData() : [];
    (rows || []).forEach(function (row) {
      var sku = normalizeText_(row.Kode_SKU || row.sku || '').toUpperCase();
      if (!sku) return;
      map[sku] = {
        Nama_Barang: normalizeText_(row.Nama_Barang || row.namaBarang || ''),
        Kategori: normalizeText_(row.Kategori || row.kategori || ''),
        Satuan: normalizeText_(row.Satuan || row.satuan || '')
      };
    });
  } catch (error) {
    map = {};
  }
  REQUEST_CACHE_.masterBarangMap = map;
  return map;
}

function normalizeDateOnlyString_(value) {
  var raw = normalizeText_(value);
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  var parsed = parseDateOnly_(raw);
  return parsed || raw;
}

/**
 * Riwayat Kartu_Stok, opsional difilter berdasarkan kodeSku. Setiap baris
 * diperkaya dengan nama outlet/supplier/keterangan transfer serta nomor dokumen.
 *
 * Tanpa filter SKU, hanya 300 transaksi terbaru yang dikembalikan (terbaru di
 * atas). Bila SKU diisi, seluruh riwayat SKU tersebut dikembalikan. Tab
 * referensi (Outbound_Log/Inbound_Log/Transfer_Gudang) hanya dibaca bila jenis
 * transaksi yang dikembalikan memang membutuhkannya.
 *
 * @param {Object} ctx Context router.
 * @return {{warehouse: string, kodeSku: string|null, items: Array<Object>, total: number}}
 */
function getStockCard(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const filterSku = normalizeText_(getOptionalParam_(ctx, 'kodeSku'));
  const bulan = normalizeText_(getParam_(ctx, 'bulan') || getParam_(ctx, 'periode'));
  const dari = normalizeText_(getParam_(ctx, 'dari') || getParam_(ctx, 'fromDate'));
  const sampai = normalizeText_(getParam_(ctx, 'sampai') || getParam_(ctx, 'toDate'));
  const search = normalizeText_(getParam_(ctx, 'search'));
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
  const targetSku = filterSku.toUpperCase();

  // Outbound_Log dipakai untuk dua hal:
  //  1. Menyembunyikan mutasi OUTBOUND yang ordernya sudah CANCELLED/PENDING.
  //  2. Menampilkan baris Outbound yang sudah PICK+ tetapi belum tercatat pada
  //     Kartu_Stok (data lama/AppSheet) sebagai mutasi KELUAR.
  const outboundState = buildOutboundStockCardState_(spreadsheet);
  const ledgerState = buildKartuStokLedgerState_(records);

  const ledgerRows = records.rows.filter(function (row) {
    const jenis = normalizeText_(row.record.Jenis_Transaksi).toUpperCase();

    if (jenis !== 'OUTBOUND' && jenis !== 'OUTBOUND_ROLLBACK') return true;

    const reference = normalizeText_(row.record.Referensi_ID).toUpperCase();
    const source = outboundState.byId[reference] || outboundState.byDo[reference];

    if (!source) return true;

    const status = normalizeOutboundStatus_(source.Status_Kirim);

    if (isOutboundCancelledStatus_(status)) return false;
    if (jenis === 'OUTBOUND' && isOutboundPendingStatus_(status)) return false;

    return true;
  });

  const virtualRows = buildVirtualOutboundKartuRows_(outboundState, ledgerState, targetSku);
  const allRows = ledgerRows.concat(virtualRows.map(function (record) {
    return { rowNumber: null, record: record, virtual: true };
  }));

  const filtered = allRows.filter(function (row) {
    if (!targetSku) return true;
    return normalizeText_(row.record.Kode_SKU).toUpperCase() === targetSku;
  });

  const searched = search
    ? filtered.filter(function (row) {
        return matchesSearchBackend_(row.record, search, [
          'Kode_SKU', 'Jenis_Transaksi', 'Referensi_ID', 'PIC'
        ]);
      })
    : filtered;

  // Filter tanggal/bulan dilakukan SEBELUM pemotongan batas baris agar riwayat
  // periode lama tetap ditemukan penuh. Saldo tetap dihitung dari seluruh mutasi.
  let periodFiltered = searched;

  if (dari || sampai) {
    const fromDate = isValidIsoDate_(dari) ? dari : '';
    const toDate = isValidIsoDate_(sampai) ? sampai : '';
    periodFiltered = searched.filter(function (row) {
      const dateOnly = parseDateOnly_(row.record.Tanggal);
      if (!dateOnly) return false;
      if (fromDate && dateOnly < fromDate) return false;
      if (toDate && dateOnly > toDate) return false;
      return true;
    });
  } else {
    periodFiltered = filterRecordsByMonthBackend_(searched, bulan, function (record) {
      return record.Tanggal;
    });
  }

  const maxRows = targetSku ? null : KARTU_STOK_ALL_MAX_ROWS;
  const selected = maxRows
    ? periodFiltered.slice(Math.max(0, periodFiltered.length - maxRows))
    : periodFiltered;

  selected.sort(compareKartuStokNewestFirst_);

  // Saldo pada sheet lama bisa basi/blank. Hitung ulang dari nol mengikuti
  // urutan kronologis seluruh mutasi per SKU, lalu tempelkan pada baris yang
  // dikembalikan. Baris virtual ikut dihitung agar angkanya konsisten; UI tetap
  // menandainya sebagai "VIRTUAL" dan menampilkan saldo sebagai "—".
  const balances = recomputeKartuStokBalances_(allRows);

  const requiredTypes = {};
  selected.forEach(function (row) {
    const jenis = normalizeText_(row.record.Jenis_Transaksi).toUpperCase();
    if (jenis) requiredTypes[jenis] = true;
  });

  const lookup = buildKartuStokLookup_(spreadsheet, requiredTypes);

  const masterMap = buildMasterBarangMap_();

  const items = selected.map(function (row) {
    const balance = balances[kartuStokBalanceKey_(row)];
    const source = balance
      ? Object.assign({}, row.record, {
          Saldo_Awal: balance.awal,
          Saldo_Akhir: balance.akhir
        })
      : row.record;
    const item = enrichKartuStokRow_(source, lookup);
    // Normalisasi tampilan agar data historis campuran tetap seragam di UI.
    item.Tanggal = normalizeKartuStokTanggal_(item.Tanggal, '');
    if (row.virtual) item.isVirtual = true;

    var sku = normalizeText_(item.Kode_SKU).toUpperCase();
    var master = masterMap[sku] || null;
    item.Nama_Barang = normalizeText_(item.Nama_Barang) || (master ? master.Nama_Barang : '') || '';
    item.Tujuan = normalizeText_(item.Tujuan) || normalizeText_(item.namaOutlet) || normalizeText_(item.Keterangan) || normalizeText_(item.noDokumen) || normalizeText_(item.Referensi_ID) || '';
    // Keterangan tambahan (dokumen/keterangan sumber) untuk audit; jangan timpa Tujuan.
    item.Keterangan = normalizeText_(item.Keterangan) || normalizeText_(item.noDokumen) || '';
    item.namaOutlet = normalizeText_(item.namaOutlet) || item.Tujuan;
    item.noDokumen = normalizeText_(item.noDokumen) || normalizeText_(item.Referensi_ID);
    return item;
  });

  const truncated = !!(maxRows && periodFiltered.length > maxRows);

  return {
    warehouse: warehouse,
    kodeSku: filterSku || null,
    dari: isValidIsoDate_(dari) ? dari : '',
    sampai: isValidIsoDate_(sampai) ? sampai : '',
    items: items,
    total: items.length,
    truncated: truncated,
    meta: Object.assign(buildListMeta_(bulan, filtered.length, items.length), {
      total: items.length,
      totalRaw: filtered.length,
      totalPeriod: periodFiltered.length,
      truncated: truncated,
      maxRows: maxRows,
      dateField: 'Tanggal'
    })
  };
}

/**
 * Indeks Outbound_Log untuk pembacaan Kartu_Stok.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang.
 * @return {{byId: Object, byDo: Object, rows: Array<Object>}}
 */
function buildOutboundStockCardState_(spreadsheet) {
  const records = readSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
  const state = { byId: {}, byDo: {}, rows: records.rows || [] };

  state.rows.forEach(function (row) {
    const record = row.record;
    const id = normalizeText_(record.ID_Outbound).toUpperCase();
    const noDo = normalizeText_(record.No_DO).toUpperCase();

    if (id && !Object.prototype.hasOwnProperty.call(state.byId, id)) {
      state.byId[id] = record;
    }

    if (noDo && !Object.prototype.hasOwnProperty.call(state.byDo, noDo)) {
      state.byDo[noDo] = record;
    }
  });

  return state;
}

/**
 * @param {Object} records Hasil getRequiredSheetRecords_ Kartu_Stok.
 * @return {{outboundByKey: Object, outboundByRef: Object}} Referensi OUTBOUND yang sudah ada.
 */
function buildKartuStokLedgerState_(records) {
  const state = { outboundByKey: {}, outboundByRef: {} };

  (records.rows || []).forEach(function (row) {
    const jenis = normalizeText_(row.record.Jenis_Transaksi).toUpperCase();
    if (jenis !== 'OUTBOUND') return;

    const reference = normalizeText_(row.record.Referensi_ID).toUpperCase();
    if (!reference) return;

    const sku = normalizeText_(row.record.Kode_SKU).toUpperCase();
    state.outboundByRef[reference] = true;
    if (sku) state.outboundByKey[outboundLedgerKey_(reference, sku)] = true;
  });

  return state;
}

/**
 * Membentuk baris Kartu_Stok virtual untuk Outbound_Log yang sudah PICK+ tetapi
 * belum memiliki mutasi OUTBOUND pada ledger.
 *
 * @param {{rows: Array<Object>}} outboundState State dari buildOutboundStockCardState_.
 * @param {{outboundByKey: Object, outboundByRef: Object}} ledgerState State ledger.
 * @param {string} targetSku Filter SKU huruf besar ('' = semua).
 * @return {Array<Object>} Baris virtual.
 */
function buildVirtualOutboundKartuRows_(outboundState, ledgerState, targetSku) {
  const virtual = [];

  (outboundState.rows || []).forEach(function (row) {
    const record = row.record;
    const status = normalizeOutboundStatus_(record.Status_Kirim);

    if (!isOutboundStockOutStatus_(status) || isOutboundCancelledStatus_(status)) return;

    const sku = normalizeText_(record.Kode_SKU);
    if (!sku) return;
    if (targetSku && sku.toUpperCase() !== targetSku) return;

    const idOutbound = normalizeText_(record.ID_Outbound);
    const noDo = normalizeText_(record.No_DO);
    const reference = idOutbound || noDo;
    const refKey = reference.toUpperCase();
    const key = outboundLedgerKey_(refKey, sku);

    if (!refKey) return;
    // Dedup hanya per Referensi_ID + Kode_SKU agar DO multi-SKU yang sebagian
    // sudah punya ledger tidak melewatkan SKU lain.
    if (ledgerState.outboundByKey[key]) return;

    const qty = toNumber_(record.Qty);
    if (!(qty > 0)) return;

    virtual.push({
      ID_Mutasi: 'VIRTUAL-' + refKey + '-' + sku.toUpperCase(),
      Tanggal: normalizeText_(record.Tanggal_Pick) || normalizeText_(record.Tanggal_Order) || normalizeText_(record.Tanggal_Dispatch) || normalizeText_(record.Tanggal),
      Kode_SKU: sku,
      Referensi_ID: reference,
      Jenis_Transaksi: 'OUTBOUND',
      Saldo_Awal: '',
      Qty_Masuk: 0,
      Qty_Keluar: qty,
      Saldo_Akhir: '',
      PIC: normalizeText_(record.PIC) || 'SYSTEM'
    });
  });

  return virtual;
}

/**
 * Kunci unik saldo hasil hitung ulang. Baris virtual tidak memiliki rowNumber,
 * sehingga memakai ID_Mutasi sintetisnya.
 *
 * @param {Object} row Baris Kartu_Stok (nyata atau virtual).
 * @return {string} Kunci unik.
 */
function kartuStokBalanceKey_(row) {
  return row.virtual
    ? 'V|' + normalizeText_(row.record.ID_Mutasi).toUpperCase()
    : 'R|' + Number(row.rowNumber);
}

/**
 * Urutan kronologis Kartu_Stok berdasarkan waktu yang sudah diparse.
 * Dipakai untuk menghitung saldo berjalan, bukan untuk tampilan terbaru-dulu.
 *
 * @param {Object} a Baris pertama.
 * @param {Object} b Baris kedua.
 * @return {number} Hasil perbandingan menaik.
 */
function compareKartuStokChronological_(a, b) {
  const byDate = parseFlexibleDateMs_(a.record.Tanggal) - parseFlexibleDateMs_(b.record.Tanggal);
  if (byDate !== 0) return byDate;

  const byId = normalizeText_(a.record.ID_Mutasi).localeCompare(
    normalizeText_(b.record.ID_Mutasi),
    undefined,
    { sensitivity: 'base' }
  );
  if (byId !== 0) return byId;

  return (Number(a.rowNumber) || 0) - (Number(b.rowNumber) || 0);
}

/**
 * Hitung ulang Saldo_Awal/Saldo_Akhir dari 0 untuk tiap SKU.
 *
 * @param {Array<Object>} rows Seluruh baris Kartu_Stok yang relevan.
 * @return {Object} Peta { kunci baris: {awal, akhir} }.
 */
function recomputeKartuStokBalances_(rows) {
  const balances = {};
  const runningBySku = {};

  (rows || []).slice().sort(compareKartuStokChronological_).forEach(function (row) {
    const sku = normalizeText_(row.record.Kode_SKU).toUpperCase();
    const awal = runningBySku[sku] || 0;
    const masuk = Math.max(0, toNumber_(row.record.Qty_Masuk));
    const keluar = Math.max(0, toNumber_(row.record.Qty_Keluar));
    const isKarantina = normalizeText_(row.record.Jenis_Transaksi).toUpperCase() === 'KARANTINA';
    // Baris KARANTINA adalah audit hold: tidak menambah saldo aktif berjalan.
    const akhir = isKarantina ? awal : awal + masuk - keluar;

    balances[kartuStokBalanceKey_(row)] = { awal: awal, akhir: akhir };
    runningBySku[sku] = akhir;
  });

  return balances;
}

/**
 * Pembanding Kartu_Stok terbaru di atas (Tanggal yang diparse, lalu ID_Mutasi).
 *
 * @param {Object} a Baris pertama.
 * @param {Object} b Baris kedua.
 * @return {number} Hasil perbandingan menurun.
 */
function compareKartuStokNewestFirst_(a, b) {
  const byDate = parseFlexibleDateMs_(b.record.Tanggal) - parseFlexibleDateMs_(a.record.Tanggal);
  if (byDate !== 0) return byDate;

  const byId = normalizeText_(b.record.ID_Mutasi).localeCompare(
    normalizeText_(a.record.ID_Mutasi),
    undefined,
    { sensitivity: 'base' }
  );
  if (byId !== 0) return byId;

  return (Number(b.rowNumber) || 0) - (Number(a.rowNumber) || 0);
}

/** Alias kompatibilitas untuk getStockCard. */
function getKartuStok(ctx) {
  return getStockCard(ctx);
}

/**
 * Membangun peta referensi Kartu_Stok dalam sekali baca per tab yang benar-benar
 * dibutuhkan:
 *  - Outbound_Log    : ID_Outbound & No_DO -> Tujuan_Customer / No_DO
 *  - Inbound_Log     : ID_Inbound -> Supplier / No_PO_SJ
 *  - Transfer_Gudang : ID_Transfer -> "Transfer ASAL → TUJUAN"
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet gudang.
 * @param {Object} [requiredTypes] Peta jenis transaksi yang perlu diperkaya.
 *   Bila kosong/undefined, semua tab referensi dibaca (perilaku lama).
 * @return {{outboundById: Object, outboundByDo: Object, inboundById: Object, transferById: Object}}
 */
function buildKartuStokLookup_(spreadsheet, requiredTypes) {
  const lookup = {
    outboundById: {},
    outboundByDo: {},
    inboundById: {},
    transferById: {}
  };
  const needs = requiredTypes || null;

  function isNeeded_(jenis) {
    return !needs || needs[jenis] === true;
  }

  if (isNeeded_('OUTBOUND') || isNeeded_('OUTBOUND_ROLLBACK')) {
    const outbound = readSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
    outbound.rows.forEach(function (row) {
      const id = normalizeText_(row.record.ID_Outbound).toUpperCase();
      const noDo = normalizeText_(row.record.No_DO);
      const noDoKey = noDo.toUpperCase();
      const namaOutlet = normalizeText_(row.record.Tujuan_Customer);

      if (id && !Object.prototype.hasOwnProperty.call(lookup.outboundById, id)) {
        lookup.outboundById[id] = { namaOutlet: namaOutlet, noDokumen: noDo };
      }

      if (noDoKey && !Object.prototype.hasOwnProperty.call(lookup.outboundByDo, noDoKey)) {
        lookup.outboundByDo[noDoKey] = { namaOutlet: namaOutlet, noDokumen: noDo };
      }
    });
  }

  if (isNeeded_('INBOUND')) {
    const inbound = readSheetRecords_(spreadsheet, CONFIG.TABS.INBOUND_LOG);
    inbound.rows.forEach(function (row) {
      const id = normalizeText_(row.record.ID_Inbound).toUpperCase();

      if (!id || Object.prototype.hasOwnProperty.call(lookup.inboundById, id)) return;

      lookup.inboundById[id] = {
        supplier: normalizeText_(row.record.Supplier),
        noDokumen: normalizeText_(row.record.No_PO_SJ)
      };
    });
  }

  if (isNeeded_('TRANSFER_IN') || isNeeded_('TRANSFER_OUT')) {
    const transfer = readSheetRecords_(spreadsheet, CONFIG.TABS.TRANSFER_GUDANG);
    transfer.rows.forEach(function (row) {
      const id = normalizeText_(row.record.ID_Transfer).toUpperCase();

      if (!id || Object.prototype.hasOwnProperty.call(lookup.transferById, id)) return;

      const asal = normalizeText_(row.record.Gudang_Asal);
      const tujuan = normalizeText_(row.record.Gudang_Tujuan);

      if (asal || tujuan) {
        lookup.transferById[id] = 'Transfer ' + asal + ' → ' + tujuan;
      }
    });
  }

  return lookup;
}

/**
 * Menambahkan namaOutlet dan noDokumen pada satu baris Kartu_Stok.
 *
 * @param {Object} record Baris Kartu_Stok.
 * @param {Object} lookup Hasil buildKartuStokLookup_.
 * @return {Object} Salinan record yang diperkaya.
 */
function enrichKartuStokRow_(record, lookup) {
  const referensiId = normalizeText_(record.Referensi_ID);
  const refKey = referensiId.toUpperCase();
  const jenis = normalizeText_(record.Jenis_Transaksi).toUpperCase();
  let namaOutlet = referensiId;
  let noDokumen = referensiId;

  if (jenis === 'OUTBOUND' || jenis === 'OUTBOUND_ROLLBACK') {
    const outbound = lookup.outboundById[refKey] || lookup.outboundByDo[refKey];

    if (outbound) {
      namaOutlet = outbound.namaOutlet || referensiId;
      noDokumen = outbound.noDokumen || referensiId;
    }
  } else if (jenis === 'INBOUND') {
    const inbound = lookup.inboundById[refKey];

    if (inbound) {
      namaOutlet = inbound.supplier ? 'Supplier: ' + inbound.supplier : referensiId;
      noDokumen = inbound.noDokumen || referensiId;
    }
  } else if (jenis === 'TRANSFER_IN' || jenis === 'TRANSFER_OUT') {
    namaOutlet = lookup.transferById[refKey] || referensiId;
  } else if (jenis === 'ADJUSTMENT_SO') {
    namaOutlet = referensiId ? 'Stock Opname (' + referensiId + ')' : 'Stock Opname';
  }

  return Object.assign({}, record, {
    namaOutlet: namaOutlet,
    noDokumen: noDokumen
  });
}

/**
 * Memulihkan sebagian field record tanpa menggagalkan rollback bila header
 * opsional tidak tersedia pada sheet lama.
 *
 * @param {Object} records Hasil readSheetRecords_.
 * @param {number} rowNumber Nomor baris.
 * @param {Object} values Nilai lama yang akan dipulihkan.
 */
function restoreRecordFields_(records, rowNumber, values) {
  if (!records || !records.sheet || !rowNumber) return;

  const fields = {};
  Object.keys(values || {}).forEach(function (header) {
    if (records.headerIndex[header] !== undefined) fields[header] = values[header];
  });

  if (Object.keys(fields).length) updateRecordFields_(records, rowNumber, fields);
}

/**
 * Menghapus baris pada tab tertentu berdasarkan nilai satu kolom.
 *
 * @param {Spreadsheet} spreadsheet Spreadsheet sumber.
 * @param {string} sheetName Nama tab.
 * @param {string} headerName Kolom kunci.
 * @param {*} value Nilai yang dicari.
 * @return {number} Jumlah baris yang dihapus.
 */
function deleteRowsByField_(spreadsheet, sheetName, headerName, value) {
  const records = readSheetRecords_(spreadsheet, sheetName);
  if (!records.sheet || records.headerIndex[headerName] === undefined) return 0;

  const target = normalizeText_(value);
  if (!target) return 0;

  const rowNumbers = records.rows.filter(function (row) {
    return normalizeText_(row.record[headerName]) === target;
  }).map(function (row) {
    return row.rowNumber;
  });

  return deleteSheetRows_(records, rowNumbers);
}

/**
 * Kompensasi transfer: pulihkan stok/baris yang terlanjur ditulis. Setiap
 * langkah dibungkus agar kegagalan satu langkah tidak menggagalkan rollback
 * langkah lain.
 *
 * @param {Object} state Snapshot data sebelum mutasi.
 * @return {Array<string>} Daftar error rollback yang tidak dapat diselesaikan.
 */
function rollbackTransferWrites_(state) {
  const errors = [];

  function attempt_(label, action) {
    try {
      action();
    } catch (error) {
      errors.push(label + ': ' + (error && error.message ? error.message : String(error)));
    }
  }

  attempt_('pulihkan Stok_Gudang asal', function () {
    restoreRecordFields_(state.sourceStock.records, state.sourceStock.row.rowNumber, {
      Stok_Aktif: state.sourceSaldoAwal,
      Stok_Karantina: state.sourceKarantinaAwal !== undefined ? state.sourceKarantinaAwal : state.sourceStock.row.record.Stok_Karantina,
      Last_Update: state.sourceLastUpdate
    });
  });
  attempt_('hapus Kartu_Stok asal', function () {
    deleteRowsByField_(state.sourceSpreadsheet, CONFIG.TABS.KARTU_STOK, 'Referensi_ID', state.idTransfer);
  });
  attempt_('hapus Transfer_Gudang asal', function () {
    deleteRowsByField_(state.sourceSpreadsheet, CONFIG.TABS.TRANSFER_GUDANG, 'ID_Transfer', state.idTransfer);
  });

  if (state.targetStock.row) {
    attempt_('pulihkan Stok_Gudang tujuan', function () {
      restoreRecordFields_(state.targetStock.records, state.targetStock.row.rowNumber, {
        ID_Gudang: state.targetStock.row.record.ID_Gudang,
        Nama_Barang: state.targetStock.row.record.Nama_Barang,
        Stok_Aktif: state.targetSaldoAwal,
        Stok_Karantina: state.targetKarantinaAwal !== undefined ? state.targetKarantinaAwal : state.targetStock.row.record.Stok_Karantina,
        Last_Update: state.targetLastUpdate
      });
    });
  } else {
    attempt_('hapus Stok_Gudang tujuan baru', function () {
      deleteRowsByField_(state.targetSpreadsheet, CONFIG.TABS.STOK_GUDANG, 'Kode_SKU', state.kodeSku);
    });
  }

  attempt_('hapus Kartu_Stok tujuan', function () {
    deleteRowsByField_(state.targetSpreadsheet, CONFIG.TABS.KARTU_STOK, 'Referensi_ID', state.idTransfer);
  });
  attempt_('hapus Transfer_Gudang tujuan', function () {
    deleteRowsByField_(state.targetSpreadsheet, CONFIG.TABS.TRANSFER_GUDANG, 'ID_Transfer', state.idTransfer);
  });

  return errors;
}

/**
 * Transfer stok antar gudang EPIC <-> GEA dengan audit trail lengkap.
 *
 * Alur:
 *  1. Validasi gudang, tab, dan kecukupan stok sebelum ada penulisan.
 *  2. Buat/salin PDF surat jalan di luar ScriptLock agar I/O Drive tidak
 *     menahan lock.
 *  3. Di dalam ScriptLock, tulis gudang asal lalu gudang tujuan. Jika gudang
 *     tujuan gagal, kompensasi otomatis mengembalikan stok dan menghapus baris
 *     audit yang terlanjur ditulis.
 *
 * @param {Object} ctx Context router.
 * @return {Object} Ringkasan transfer.
 */
function transferAntarGudang(ctx) {
  const sourceWarehouse = resolveWarehouse_(ctx);
  const targetWarehouse = normalizeWarehouseCode_(getRequiredParam_(ctx, 'targetWarehouse'));
  const kodeSku = normalizeText_(getRequiredParam_(ctx, 'kodeSku'));
  const qty = parsePositiveQty_(getRequiredParam_(ctx, 'qty'), 'Qty');
  const pdfBase64 = getRequiredParam_(ctx, 'pdfBase64');
  const pdfFileName = normalizeText_(getRequiredParam_(ctx, 'pdfFileName'));

  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(sourceWarehouse) === -1) {
    throw createAppError(400, 'Gudang asal tidak valid: ' + sourceWarehouse);
  }

  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(targetWarehouse) === -1) {
    throw createAppError(400, 'Gudang tujuan tidak valid. Gunakan EPIC atau GEA.');
  }

  if (sourceWarehouse === targetWarehouse) {
    throw createAppError(400, 'Gudang tujuan harus berbeda dari gudang asal.');
  }

  // ---------- Validasi awal tanpa penulisan ----------
  const sourceSpreadsheet = getWarehouseSpreadsheet_(sourceWarehouse);
  const targetSpreadsheet = getWarehouseSpreadsheet_(targetWarehouse);
  const preflightSourceStock = getStockSnapshot_(sourceSpreadsheet, kodeSku);
  const preflightAktif = toNumber_(preflightSourceStock.saldoAwal);
  const preflightKarantina = toNumber_(preflightSourceStock.stokKarantina);

  if (!preflightSourceStock.row || preflightAktif < qty) {
    throw createAppError(
      400,
      'Stok aktif tidak mencukupi untuk transfer (Aktif: ' + preflightAktif +
      ', Diminta: ' + qty + ', Karantina: ' + preflightKarantina +
      '). Silakan release stok karantina melalui QC terlebih dahulu.'
    );
  }

  getRequiredSheetRecords_(sourceSpreadsheet, CONFIG.TABS.TRANSFER_GUDANG);
  getRequiredSheetRecords_(targetSpreadsheet, CONFIG.TABS.TRANSFER_GUDANG);
  getRequiredSheetRecords_(sourceSpreadsheet, CONFIG.TABS.KARTU_STOK);
  getRequiredSheetRecords_(targetSpreadsheet, CONFIG.TABS.KARTU_STOK);
  getStockSnapshot_(targetSpreadsheet, kodeSku);

  // ---------- I/O Drive di luar ScriptLock ----------
  const targetFolder = getWarehouseDriveFolder_(targetWarehouse);
  const sourceFile = savePdfFile_(sourceWarehouse, pdfBase64, pdfFileName);
  const copiedFile = sourceFile.makeCopy(sourceFile.getName(), targetFolder);
  const sourcePdfUrl = sourceFile.getUrl();
  const targetPdfUrl = copiedFile.getUrl();

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);

  let idTransfer = '';
  let rollbackState = null;

  try {
    // Baca ulang di dalam lock agar saldo yang dipakai adalah saldo terkini.
    const sourceStock = getStockSnapshot_(sourceSpreadsheet, kodeSku);
    const sourceAktifAwal = toNumber_(sourceStock.saldoAwal);
    const sourceKarantinaAwal = toNumber_(sourceStock.stokKarantina);

    if (!sourceStock.row || sourceAktifAwal < qty) {
      throw createAppError(
        400,
        'Stok aktif tidak mencukupi untuk transfer (Aktif: ' + sourceAktifAwal +
        ', Diminta: ' + qty + ', Karantina: ' + sourceKarantinaAwal +
        '). Silakan release stok karantina melalui QC terlebih dahulu.'
      );
    }

    const targetStock = getStockSnapshot_(targetSpreadsheet, kodeSku);
    const sourceTransferRecords = getRequiredSheetRecords_(sourceSpreadsheet, CONFIG.TABS.TRANSFER_GUDANG);
    const targetTransferRecords = getRequiredSheetRecords_(targetSpreadsheet, CONFIG.TABS.TRANSFER_GUDANG);
    getRequiredSheetRecords_(sourceSpreadsheet, CONFIG.TABS.KARTU_STOK);
    getRequiredSheetRecords_(targetSpreadsheet, CONFIG.TABS.KARTU_STOK);

    const namaBarang = sourceStock.namaBarang || resolveItemName_(kodeSku, '');
    idTransfer = generateSequenceId_(
      [sourceTransferRecords, targetTransferRecords],
      'ID_Transfer',
      'TRX'
    );
    const timestamp = currentTimestamp_();
    const sourceSaldoAwal = sourceAktifAwal;
    const sourceSaldoAkhir = sourceAktifAwal - qty;
    const sourceKarantinaAkhir = sourceKarantinaAwal; // Transfer hanya mengambil Stok_Aktif; karantina tidak berubah.
    const targetSaldoAwal = toNumber_(targetStock.saldoAwal);
    const targetSaldoAkhir = targetSaldoAwal + qty;
    const pic = getSessionPic_(ctx);

    rollbackState = {
      sourceSpreadsheet: sourceSpreadsheet,
      targetSpreadsheet: targetSpreadsheet,
      sourceStock: sourceStock,
      targetStock: targetStock,
      sourceSaldoAwal: sourceSaldoAwal,
      sourceKarantinaAwal: sourceKarantinaAwal,
      targetSaldoAwal: targetSaldoAwal,
      targetKarantinaAwal: toNumber_(targetStock.stokKarantina),
      sourceLastUpdate: sourceStock.row.record.Last_Update,
      targetLastUpdate: targetStock.row ? targetStock.row.record.Last_Update : '',
      idTransfer: idTransfer,
      kodeSku: kodeSku
    };

    let writeStage = 'gudang asal';

    try {
      // ---------- Gudang asal ----------
      updateRecordFields_(sourceStock.records, sourceStock.row.rowNumber, {
        Stok_Aktif: sourceSaldoAkhir,
        Stok_Karantina: sourceKarantinaAkhir,
        Last_Update: timestamp
      });

      appendKartuStok_(sourceWarehouse, {
        kodeSku: kodeSku,
        referensiId: idTransfer,
        jenisTransaksi: 'TRANSFER_OUT',
        saldoAwal: sourceSaldoAwal,
        qtyMasuk: 0,
        qtyKeluar: qty,
        saldoAkhir: sourceSaldoAkhir,
        pic: pic
      });

      appendRecordToRecords_(sourceTransferRecords, {
        ID_Transfer: idTransfer,
        Tanggal: timestamp,
        Tipe: 'OUTBOUND',
        Gudang_Asal: sourceWarehouse,
        Gudang_Tujuan: targetWarehouse,
        Kode_SKU: kodeSku,
        Nama_Barang: namaBarang,
        Qty: qty,
        Status: 'SELESAI',
        Link_PDF: sourcePdfUrl
      });

      // ---------- Gudang tujuan ----------
      writeStage = 'gudang tujuan';

      if (targetStock.row) {
        updateRecordFields_(targetStock.records, targetStock.row.rowNumber, {
          ID_Gudang: targetWarehouse,
          Nama_Barang: targetStock.namaBarang || namaBarang,
          Stok_Aktif: targetSaldoAkhir,
          Last_Update: timestamp
        });
      } else {
        appendRecordToRecords_(targetStock.records, {
          ID_Gudang: targetWarehouse,
          Kode_SKU: kodeSku,
          Nama_Barang: namaBarang,
          Lokasi_Rak: 'UNASSIGNED',
          Stok_Aktif: targetSaldoAkhir,
          Stok_Karantina: 0,
          Last_Update: timestamp
        });
      }

      appendKartuStok_(targetWarehouse, {
        kodeSku: kodeSku,
        referensiId: idTransfer,
        jenisTransaksi: 'TRANSFER_IN',
        saldoAwal: targetSaldoAwal,
        qtyMasuk: qty,
        qtyKeluar: 0,
        saldoAkhir: targetSaldoAkhir,
        pic: pic
      });

      appendRecordToRecords_(targetTransferRecords, {
        ID_Transfer: idTransfer,
        Tanggal: timestamp,
        Tipe: 'INBOUND',
        Gudang_Asal: sourceWarehouse,
        Gudang_Tujuan: targetWarehouse,
        Kode_SKU: kodeSku,
        Nama_Barang: namaBarang,
        Qty: qty,
        Status: 'SELESAI',
        Link_PDF: targetPdfUrl
      });

      // HPP FIFO: pindahkan nilai layer dari gudang asal ke tujuan.
      // Kegagalan HPP tidak membatalkan transfer stok yang sudah sah, tapi wajib memberi peringatan eksplisit.
      var hppWarning = '';
      try {
        if (typeof HppService !== 'undefined' && HppService &&
            typeof HppService.consume === 'function' && typeof HppService.createLayer === 'function') {
          const hppConsume = HppService.consume({
            entitas: sourceWarehouse,
            kodeSku: kodeSku,
            jenisTransaksi: 'TRANSFER_OUT',
            referensiId: idTransfer,
            qtyKeluar: qty,
            tanggal: timestamp,
            pic: pic
          });

          const details = (hppConsume && hppConsume.details && hppConsume.details.length)
            ? hppConsume.details.slice()
            : [];

          if (!details.length) {
            details.push({ qty: qty, hargaHpp: 0 });
          } else if (hppConsume && hppConsume.qtyShortfall > 0) {
            details.push({ qty: hppConsume.qtyShortfall, hargaHpp: 0 });
          }

          let detailIndex = 0;
          details.forEach(function (detail) {
            const dQty = Math.max(0, toNumber_(detail.qty));
            if (!(dQty > 0)) return;
            detailIndex++;
            let harga = roundHpp_(detail.hargaHpp);
            if (!(harga > 0) && typeof resolveInboundUnitCost_ === 'function') {
              harga = resolveInboundUnitCost_({ entitas: sourceWarehouse, kodeSku: kodeSku, referensiPo: '' });
            }

            HppService.createLayer({
              entitas: targetWarehouse,
              layerKey: targetWarehouse + '|TRANSFER_IN|' + idTransfer + '|' + kodeSku + '|AKTIF|' + detailIndex,
              kodeSku: kodeSku,
              tanggalMasuk: timestamp,
              referensiId: idTransfer,
              jenisSumber: 'TRANSFER_IN',
              statusStok: 'AKTIF',
              qtyMasuk: dQty,
              hargaHpp: harga
            });
          });

          HppService.refresh(sourceWarehouse, kodeSku, pic);
          HppService.refresh(targetWarehouse, kodeSku, pic);
        }
      } catch (hppError) {
        hppWarning = 'Transfer stok berhasil, tetapi sinkronisasi HPP gagal: ' +
          (hppError && hppError.message ? hppError.message : String(hppError)) +
          '. Jalankan Rekonsiliasi Transfer & HPP.';
        console.warn('[TRANSFER][HPP] Gagal memindahkan layer ' + idTransfer + ': ' +
          (hppError && hppError.message ? hppError.message : String(hppError)));
      }
    } catch (writeError) {
      const rollbackErrors = rollbackTransferWrites_(rollbackState);
      const detail = rollbackErrors.length
        ? ' Langkah rollback yang gagal: ' + rollbackErrors.join('; ') + '.'
        : '';

      console.error('[TRANSFER] ' + idTransfer + ' gagal pada ' + writeStage + ': ' +
        (writeError && writeError.stack ? writeError.stack : String(writeError)));

      throw createAppError(
        500,
        'Transfer ' + idTransfer + ' gagal saat menulis ' + writeStage + '. ' +
        'Stok gudang asal dikembalikan otomatis.' + detail +
        ' Penyebab: ' + (writeError && writeError.message ? writeError.message : String(writeError)),
        { idTransfer: idTransfer, rollbackErrors: rollbackErrors }
      );
    }

    return {
      idTransfer: idTransfer,
      sourceWarehouse: sourceWarehouse,
      targetWarehouse: targetWarehouse,
      kodeSku: kodeSku,
      namaBarang: namaBarang,
      qty: qty,
      sourceSaldoAwal: sourceSaldoAwal,
      sourceSaldoAkhir: sourceSaldoAkhir,
      targetSaldoAwal: targetSaldoAwal,
      targetSaldoAkhir: targetSaldoAkhir,
      linkPdf: sourcePdfUrl,
      targetLinkPdf: targetPdfUrl,
      status: 'SELESAI',
      hppWarning: hppWarning
    };
  } finally {
    try { lock.releaseLock(); } catch (error) {}
  }
}

function normalizeReportJenis_(value) {
  const raw = normalizeText_(value).toLowerCase();
  if (raw === 'so' || raw === 'stock-opname' || raw === 'opname') return 'so';
  if (raw === 'kartu-stok' || raw === 'kartu_stok' || raw === 'mutasi') return 'kartu-stok';
  if (raw === 'persediaan' || raw === 'rincian-persediaan' || raw === 'inventory') return 'persediaan';
  if (raw === 'penerimaan' || raw === 'inbound') return 'penerimaan';
  if (raw === 'barang-keluar' || raw === 'outbound') return 'barang-keluar';
  return raw;
}

function filterRowsByDateSku_(rows, dateFields, dari, sampai, kodeSku) {
  const fromDate = isValidIsoDate_(dari) ? dari : '';
  const toDate = isValidIsoDate_(sampai) ? sampai : '';
  const sku = normalizeText_(kodeSku).toUpperCase();
  const fields = Array.isArray(dateFields) ? dateFields : [dateFields];

  return (rows || []).filter(function (row) {
    const record = row.record || row;
    if (sku && sku !== 'ALL' && normalizeText_(record.Kode_SKU).toUpperCase() !== sku) return false;

    if (!fromDate && !toDate) return true;

    let dateOnly = '';
    for (let i = 0; i < fields.length; i++) {
      dateOnly = parseDateOnly_(record[fields[i]]);
      if (dateOnly) break;
    }
    if (!dateOnly) return false;
    if (fromDate && dateOnly < fromDate) return false;
    if (toDate && dateOnly > toDate) return false;
    return true;
  });
}

function resolveOutboundRealizationDate_(outboundState, reference, sku) {
  var ref = normalizeText_(reference).toUpperCase();
  var skuKey = normalizeText_(sku).toUpperCase();
  if (!ref) return '';
  var source = (outboundState.byId && outboundState.byId[ref]) || (outboundState.byDo && outboundState.byDo[ref]) || null;
  if (source && skuKey && normalizeText_(source.Kode_SKU).toUpperCase() && normalizeText_(source.Kode_SKU).toUpperCase() !== skuKey) {
    source = null;
  }
  if (!source) {
    var rows = (outboundState && outboundState.rows) || [];
    for (var i = 0; i < rows.length; i++) {
      var rec = rows[i].record || rows[i] || {};
      var id = normalizeText_(rec.ID_Outbound).toUpperCase();
      var noDo = normalizeText_(rec.No_DO).toUpperCase();
      if (id !== ref && noDo !== ref) continue;
      if (skuKey && normalizeText_(rec.Kode_SKU).toUpperCase() !== skuKey) continue;
      source = rec;
      break;
    }
  }
  if (!source) return '';
  return normalizeText_(source.Tanggal_Pick) || normalizeText_(source.Tanggal_Order) || normalizeText_(source.Tanggal_Dispatch) || normalizeText_(source.Tanggal) || '';
}

function reportPersediaan_(ctx, warehouse, dari, sampai, kodeSku) {
  const stock = getInventoryStock(ctx);
  const canViewValue = typeof canAccessHppFinance === 'function' && canAccessHppFinance(ctx && ctx.session && ctx.session.role);
  const skuFilter = normalizeText_(kodeSku).toUpperCase();
  const dariDate = isValidIsoDate_(dari) ? dari : '';
  const sampaiDate = isValidIsoDate_(sampai) ? sampai : '';
  const masterMap = buildMasterBarangMap_();

  // Full-scan movement source (never 300-row limited)
  const spreadsheet = getWarehouseSpreadsheet_(warehouse);
  const kartuRecords = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.KARTU_STOK);
  const outboundState = buildOutboundStockCardState_(spreadsheet);
  const ledgerState = buildKartuStokLedgerState_(kartuRecords);
  const virtualRows = buildVirtualOutboundKartuRows_(outboundState, ledgerState, '');
  const allMovementRows = (kartuRecords.rows || []).map(function (row) { return row.record; })
    .concat(virtualRows || []);

  function classifyMovement(record) {
    var jenis = normalizeText_(record.Jenis_Transaksi).toUpperCase();
    var qtyMasuk = Math.max(0, toNumber_(record.Qty_Masuk));
    var qtyKeluar = Math.max(0, toNumber_(record.Qty_Keluar));

    if (jenis === 'DUPLICATE_INBOUND' || jenis === 'INFO' || jenis === '') {
      return { masuk: 0, keluar: 0, jenis: jenis };
    }

    if (jenis === 'OUTBOUND_ROLLBACK' || jenis === 'CANCEL_ROLLBACK') {
      var rollback = qtyMasuk;
      if (qtyKeluar > 0 && qtyMasuk === 0) rollback = qtyKeluar;
      return { masuk: 0, keluar: -rollback, jenis: jenis };
    }

    if (jenis === 'KARANTINA') {
      // Mutasi KARANTINA fisik masuk (total persediaan) tetap dihitung sebagai Masuk.
      return { masuk: qtyMasuk, keluar: 0, jenis: jenis };
    }

    if (jenis === 'INBOUND' || jenis === 'TRANSFER_IN') {
      return { masuk: qtyMasuk, keluar: 0, jenis: jenis };
    }

    if (jenis === 'OUTBOUND' || jenis === 'TRANSFER_OUT') {
      return { masuk: 0, keluar: qtyKeluar, jenis: jenis };
    }

    if (jenis === 'ADJUSTMENT_SO' || jenis === 'ADJUSTMENT' || jenis === 'STOCK_OPNAME') {
      if (qtyMasuk > 0) return { masuk: qtyMasuk, keluar: 0, jenis: jenis };
      if (qtyKeluar > 0) return { masuk: 0, keluar: qtyKeluar, jenis: jenis };
      return { masuk: 0, keluar: 0, jenis: jenis };
    }

    return { masuk: qtyMasuk, keluar: qtyKeluar, jenis: jenis };
  }

  function movementDate_(record, cm) {
    var jenis = cm && cm.jenis ? cm.jenis : normalizeText_(record.Jenis_Transaksi).toUpperCase();
    if (jenis === 'OUTBOUND') {
      var realized = resolveOutboundRealizationDate_(outboundState, record.Referensi_ID, record.Kode_SKU);
      if (realized) return parseDateOnly_(realized);
    }
    return parseDateOnly_(record.Tanggal);
  }

  const movementBySku = {};
  allMovementRows.forEach(function (record) {
    var sku = normalizeText_(record.Kode_SKU).toUpperCase();
    if (!sku) return;
    if (skuFilter && skuFilter !== 'ALL' && sku !== skuFilter) return;

    var m = movementBySku[sku] || (movementBySku[sku] = {
      masukPeriod: 0,
      keluarPeriod: 0,
      netBeforeStart: 0,
      netAll: 0
    });
    var cm = classifyMovement(record);
    var tgl = movementDate_(record, cm);
    var delta = (cm.masuk - cm.keluar);
    m.netAll += delta;

    if (!dariDate && !sampaiDate) {
      m.masukPeriod += cm.masuk;
      m.keluarPeriod += cm.keluar;
      return;
    }

    if (!tgl) {
      // Tanggal tidak terbaca: jangan geser saldo awal periode secara liar.
      // Perlakukan sebagai mutasi periode hanya jika tidak ada batas tanggal spesifik.
      return;
    }

    var beforeStart = dariDate ? (tgl < dariDate) : false;
    var inPeriod = (!dariDate || tgl >= dariDate) && (!sampaiDate || tgl <= sampaiDate);

    if (beforeStart) {
      m.netBeforeStart += delta;
    } else if (inPeriod) {
      m.masukPeriod += cm.masuk;
      m.keluarPeriod += cm.keluar;
    }
    // after end: tidak memengaruhi saldo akhir periode (forward ledger).
  });

  // Valuation
  let valuationBySku = {};
  if (canViewValue && typeof HppService !== 'undefined' && HppService && typeof HppService.getPeriodValuation === 'function') {
    try {
      valuationBySku = HppService.getPeriodValuation({ entitas: warehouse, dari: dariDate, sampai: sampaiDate }) || {};
    } catch (e) { valuationBySku = {}; }
  }

  const items = (stock.items || []).filter(function (item) {
    var key = normalizeText_(item.Kode_SKU).toUpperCase();
    return !skuFilter || skuFilter === 'ALL' || key === skuFilter;
  }).map(function (item) {
    var key = normalizeText_(item.Kode_SKU).toUpperCase();
    var master = masterMap[key] || null;
    var mov = movementBySku[key] || { masukPeriod: 0, keluarPeriod: 0, netBeforeStart: 0, netAll: 0 };
    var saldoSekarang = toNumber_(item.Stok_Aktif) + toNumber_(item.Stok_Karantina);
    var masuk = roundHpp_(mov.masukPeriod);
    var keluar = roundHpp_(mov.keluarPeriod);
    var saldoAwal = 0;
    var saldoAkhir = 0;

    if (!dariDate && !sampaiDate) {
      // Tanpa filter tanggal: gunakan posisi stok terkini entitas aktif.
      saldoAkhir = roundHpp_(saldoSekarang);
      saldoAwal = 0;
    } else {
      // Forward ledger: saldo awal dari mutasi bersih sebelum periode.
      saldoAwal = roundHpp_(mov.netBeforeStart);
      if (saldoAwal < 0) saldoAwal = 0;
      if (Math.abs(saldoAwal) < 0.0001) saldoAwal = 0;
      saldoAkhir = roundHpp_(saldoAwal + masuk - keluar);
    }

    if (Math.abs(saldoAkhir) < 0.0001) saldoAkhir = 0;

    var stokAktif = roundHpp_(toNumber_(item.Stok_Aktif));
    var stokKarantina = roundHpp_(toNumber_(item.Stok_Karantina));
    var totalStokGudang = roundHpp_(stokAktif + stokKarantina);
    // Tanpa filter: saldo akhir = posisi gudang aktual. Dengan filter: forward ledger.
    if (!dariDate && !sampaiDate) {
      saldoAkhir = totalStokGudang;
    }

    var row = {
      Kode_SKU: key,
      Nama_Barang: normalizeText_(item.Nama_Barang) || (master ? master.Nama_Barang : '') || '',
      Kategori: normalizeText_(item.Kategori || item.Category) || (master ? master.Kategori : '') || '',
      Satuan: normalizeText_(item.Satuan || item.Unit) || (master ? master.Satuan : '') || '',
      Lokasi_Rak: normalizeText_(item.Lokasi_Rak),
      Saldo_Awal: saldoAwal,
      Masuk: masuk,
      Keluar: keluar,
      Saldo_Akhir: saldoAkhir,
      Stok_Aktif: stokAktif,
      Stok_Karantina: stokKarantina,
      Total_Stok_Gudang: totalStokGudang
    };

    if (canViewValue) {
      var v = valuationBySku[key] || null;
      var hasHppData = !!(v && v.hasHppData);
      if (!hasHppData) {
        row.Nilai_Saldo_Awal = null;
        row.Nilai_Masuk = null;
        row.Nilai_Keluar = null;
        row.Nilai_Saldo_Akhir = null;
        row.Harga_HPP = null;
      } else {
        var hargaHppAktif = toNumber_(v.hargaHppAktif || 0);
        var nilaiMasuk = roundHpp_(v.nilaiMasukPeriod || 0);
        var nilaiKeluar = roundHpp_(v.nilaiKeluarPeriod || 0);

        if (masuk > 0 && hargaHppAktif > 0) {
          var expectedMasuk = roundHpp_(masuk * hargaHppAktif);
          if (nilaiMasuk === 0 || nilaiMasuk + 0.01 < expectedMasuk) nilaiMasuk = expectedMasuk;
        }
        if (keluar > 0 && hargaHppAktif > 0) {
          var expectedKeluar = roundHpp_(keluar * hargaHppAktif);
          // Selaraskan nilai keluar dengan qty keluar periode aktual bila HPP_Mutasi
          // periode belum mencakup virtual outbound yang baru terdeteksi.
          if (nilaiKeluar === 0 || nilaiKeluar + 0.01 < expectedKeluar) nilaiKeluar = expectedKeluar;
        }

        var nilaiSaldoAwal = 0;
        if (saldoAwal <= 0) {
          nilaiSaldoAwal = 0;
        } else if (hargaHppAktif > 0) {
          nilaiSaldoAwal = roundHpp_(saldoAwal * hargaHppAktif);
        } else {
          nilaiSaldoAwal = roundHpp_(Math.max(0, toNumber_(v.nilaiSaldoAwal || 0)));
        }

        var nilaiSaldoAkhir = roundHpp_(nilaiSaldoAwal + nilaiMasuk - nilaiKeluar);
        if (nilaiSaldoAkhir < 0) nilaiSaldoAkhir = 0;
        if (saldoAkhir <= 0) {
          nilaiSaldoAkhir = 0;
        } else if (saldoAkhir > 0 && nilaiSaldoAkhir === 0 && hargaHppAktif > 0) {
          nilaiSaldoAkhir = roundHpp_(saldoAkhir * hargaHppAktif);
        }

        // Guard: saldo awal 0 => nilai awal 0
        if (saldoAwal === 0) nilaiSaldoAwal = 0;

        row.Nilai_Saldo_Awal = nilaiSaldoAwal;
        row.Nilai_Masuk = nilaiMasuk;
        row.Nilai_Keluar = nilaiKeluar;
        row.Nilai_Saldo_Akhir = nilaiSaldoAkhir;
        row.Harga_HPP = hargaHppAktif;
      }
    }

    return row;
  });

  const summary = {
    totalSku: items.length,
    totalSaldoAwal: items.reduce(function (s, i) { return s + toNumber_(i.Saldo_Awal); }, 0),
    totalMasuk: items.reduce(function (s, i) { return s + toNumber_(i.Masuk); }, 0),
    totalKeluar: items.reduce(function (s, i) { return s + toNumber_(i.Keluar); }, 0),
    totalSaldoAkhir: items.reduce(function (s, i) { return s + toNumber_(i.Saldo_Akhir); }, 0)
  };

  if (canViewValue) {
    summary.totalNilaiSaldoAwal = roundHpp_(items.reduce(function (s, i) { return s + toNumber_(i.Nilai_Saldo_Awal); }, 0));
    summary.totalNilaiMasuk = roundHpp_(items.reduce(function (s, i) { return s + toNumber_(i.Nilai_Masuk); }, 0));
    summary.totalNilaiKeluar = roundHpp_(items.reduce(function (s, i) { return s + toNumber_(i.Nilai_Keluar); }, 0));
    summary.totalNilaiSaldoAkhir = roundHpp_(items.reduce(function (s, i) { return s + toNumber_(i.Nilai_Saldo_Akhir); }, 0));
    summary.totalNilaiPersediaan = summary.totalNilaiSaldoAkhir;
  }

  return {
    entitas: warehouse,
    jenis: 'persediaan',
    dari: dariDate,
    sampai: sampaiDate,
    kodeSku: kodeSku || 'ALL',
    canViewValue: canViewValue,
    items: items,
    total: items.length,
    summary: summary
  };
}

function getReportData(ctx) {
  const warehouse = resolveWarehouse_(ctx);
  const jenis = normalizeReportJenis_(getParam_(ctx, 'jenis') || getParam_(ctx, 'reportType'));
  const dari = normalizeText_(getParam_(ctx, 'dari') || getParam_(ctx, 'fromDate'));
  const sampai = normalizeText_(getParam_(ctx, 'sampai') || getParam_(ctx, 'toDate'));
  const kodeSku = normalizeText_(getParam_(ctx, 'kodeSku') || getParam_(ctx, 'sku') || 'ALL');
  const role = ctx && ctx.session ? ctx.session.role : '';

  // Enforce entitas isolation explicitly.
  const requestedEntity = normalizeWarehouseCode_(getParam_(ctx, 'entitas') || getParam_(ctx, 'entity') || warehouse);
  if (requestedEntity && requestedEntity !== warehouse) {
    throw createAppError(403, 'Akses lintas entitas tidak diizinkan.');
  }

  if (jenis === 'so') {
    if (!(typeof canAccessHppFinance === 'function' && canAccessHppFinance(role))) {
      throw createAppError(403, 'Laporan SO hanya untuk Supervisor / Finance.');
    }
    const soRecords = getRequiredSheetRecords_(getMasterSpreadsheet_(), CONFIG.TABS.REKAP_SO_MASTER);
    const masterMap = buildMasterBarangMap_();
    const skuFilter = (kodeSku && kodeSku !== 'ALL') ? normalizeText_(kodeSku).toUpperCase() : '';
    const items = [];

    (soRecords.rows || []).forEach(function (row) {
      const record = row.record || {};
      if (normalizeWarehouseCode_(record.Entitas || record.Gudang) !== warehouse) return;

      const dateOnly = parseDateOnly_(record.Tanggal_Mulai || record.Tanggal_SO || record.Last_Updated || record.Last_Updated_At) || '';
      if (isValidIsoDate_(dari) && (!dateOnly || dateOnly < dari)) return;
      if (isValidIsoDate_(sampai) && (!dateOnly || dateOnly > sampai)) return;

      const base = {
        ID_SO: normalizeText_(record.ID_Sesi || record.ID_SO || ''),
        Tanggal_SO: normalizeDateOnlyString_(record.Tanggal_Mulai || record.Tanggal_SO || record.Tanggal || ''),
        Status: normalizeText_(record.Status_Sesi || record.Status_SO || record.Status || ''),
        PIC: normalizeText_(record.PIC || record.Created_By || record.CreatedBy || ''),
        Approved_By: normalizeText_(record.Approved_By || record.Disetujui_Oleh || record.Updated_By || record.PIC || '')
      };

      var details = [];
      var rawDetail = record.Detail_JSON || record.DetailJson || record.detail_json || '';
      if (rawDetail) {
        try {
          var parsed = typeof rawDetail === 'string' ? JSON.parse(rawDetail) : rawDetail;
          if (Array.isArray(parsed)) details = parsed;
          else if (parsed && Array.isArray(parsed.items)) details = parsed.items;
          else if (parsed && Array.isArray(parsed.details)) details = parsed.details;
        } catch (e) { details = []; }
      }

      if (details.length) {
        details.forEach(function (d) {
          var detail = d || {};
          var sku = normalizeText_(detail.Kode_SKU || detail.sku || detail.kodeSku || detail.SKU || '').toUpperCase();
          if (skuFilter && sku !== skuFilter) return;
          var master = masterMap[sku] || null;
          var stokSistem = toNumber_(detail.Stok_Sistem != null ? detail.Stok_Sistem : (detail.stokSistem != null ? detail.stokSistem : (detail.systemQty != null ? detail.systemQty : detail.qtySistem)));
          var stokFisik = toNumber_(detail.Stok_Fisik != null ? detail.Stok_Fisik : (detail.stokFisik != null ? detail.stokFisik : (detail.physicalQty != null ? detail.physicalQty : detail.qtyFisik)));
          var selisih = (detail.Selisih != null || detail.selisih != null) ? toNumber_(detail.Selisih != null ? detail.Selisih : detail.selisih) : (stokFisik - stokSistem);
          items.push({
            ID_SO: base.ID_SO,
            Tanggal_SO: base.Tanggal_SO,
            Kode_SKU: sku,
            Nama_Barang: normalizeText_(detail.Nama_Barang || detail.namaBarang || (master ? master.Nama_Barang : '') || ''),
            Stok_Sistem: stokSistem,
            Stok_Fisik: stokFisik,
            Selisih: selisih,
            Status: normalizeText_(detail.Status || detail.status || base.Status || ''),
            PIC: base.PIC,
            Approved_By: base.Approved_By
          });
        });
      } else {
        // Fallback: ringkasan sesi bila Detail_JSON kosong
        var sku = normalizeText_(record.Kode_SKU || '').toUpperCase();
        if (skuFilter && sku && sku !== skuFilter) return;
        if (skuFilter && !sku) return;
        var master = masterMap[sku] || null;
        items.push({
          ID_SO: base.ID_SO,
          Tanggal_SO: base.Tanggal_SO,
          Kode_SKU: sku,
          Nama_Barang: normalizeText_(record.Nama_Barang || (master ? master.Nama_Barang : '') || ''),
          Stok_Sistem: toNumber_(record.Total_Item || record.Stok_Sistem || 0),
          Stok_Fisik: toNumber_(record.Stok_Fisik || 0),
          Selisih: toNumber_(record.Selisih != null ? record.Selisih : (toNumber_(record.Total_Selisih_Plus) - toNumber_(record.Total_Selisih_Minus))),
          Status: base.Status,
          PIC: base.PIC,
          Approved_By: base.Approved_By
        });
      }
    });

    return { entitas: warehouse, jenis: 'so', dari: dari, sampai: sampai, kodeSku: kodeSku, items: items, total: items.length };
  }

  if (jenis === 'kartu-stok') {
    return getStockCard({ warehouse: warehouse, session: ctx.session, params: { warehouse: warehouse, kodeSku: kodeSku === 'ALL' ? '' : kodeSku, dari: dari, sampai: sampai } });
  }

  if (jenis === 'persediaan') {
    return reportPersediaan_(ctx, warehouse, dari, sampai, kodeSku);
  }

  if (jenis === 'penerimaan') {
    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.INBOUND_LOG);
    const masterMap = buildMasterBarangMap_();
    const canViewValue = typeof canAccessHppFinance === 'function' && canAccessHppFinance(role);
    var hppLayerByRefSku = {};
    if (canViewValue) {
      try {
        var layerRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.HPP_LAYER);
        (layerRecords.rows || []).forEach(function (row) {
          var rec = row.record || {};
          var ref = normalizeText_(rec.Referensi_ID || rec.ID_Inbound || '').toUpperCase();
          var sku = normalizeText_(rec.Kode_SKU || '').toUpperCase();
          if (!ref || !sku) return;
          hppLayerByRefSku[ref + '|' + sku] = rec;
        });
      } catch (e) { hppLayerByRefSku = {}; }
    }
    const items = filterRowsByDateSku_(records.rows, ['Tanggal'], dari, sampai, kodeSku).map(function (row) {
      var rec = Object.assign({}, row.record);
      var sku = normalizeText_(rec.Kode_SKU).toUpperCase();
      var master = masterMap[sku] || null;
      rec.Nama_Barang = normalizeText_(rec.Nama_Barang) || (master ? master.Nama_Barang : '') || '';
      rec.Tanggal = normalizeDateOnlyString_(rec.Tanggal);
      rec.No_PO_SJ = normalizeText_(rec.No_PO_SJ || rec.No_PO || rec.No_SJ || '');
      if (canViewValue) {
        var layer = hppLayerByRefSku[(normalizeText_(rec.ID_Inbound).toUpperCase() + '|' + sku)] || null;
        var qty = toNumber_(rec.Qty_RCV != null ? rec.Qty_RCV : rec.Qty_Terima);
        var harga = layer ? toNumber_(layer.Harga_Per_Unit || layer.Harga_Satuan || 0) : 0;
        rec.Harga_Satuan = (layer && harga > 0) ? harga : null;
        rec.Total_Nilai = (layer && harga > 0) ? roundHpp_(harga * qty) : null;
      }
      return rec;
    });
    return { entitas: warehouse, jenis: 'penerimaan', dari: dari, sampai: sampai, kodeSku: kodeSku, canViewValue: canViewValue, items: items, total: items.length };
  }

  if (jenis === 'barang-keluar') {
    const spreadsheet = getWarehouseSpreadsheet_(warehouse);
    const records = getRequiredSheetRecords_(spreadsheet, CONFIG.TABS.OUTBOUND_LOG);
    const masterMap = buildMasterBarangMap_();
    const canViewValue = typeof canAccessHppFinance === 'function' && canAccessHppFinance(role);
    var hppMutasiByRefSku = {};
    if (canViewValue) {
      try {
        var mutasiRecords = readSheetRecords_(spreadsheet, CONFIG.TABS.HPP_MUTASI);
        (mutasiRecords.rows || []).forEach(function (row) {
          var rec = row.record || {};
          var ref = normalizeText_(rec.Referensi_ID || '').toUpperCase();
          var sku = normalizeText_(rec.Kode_SKU || '').toUpperCase();
          var tipe = normalizeText_(rec.Tipe_Mutasi || '').toUpperCase();
          if (!ref || !sku) return;
          if (tipe && tipe !== 'OUTBOUND' && tipe !== 'TRANSFER_OUT' && tipe !== 'ADJUSTMENT_SO_MINUS') return;
          var key = ref + '|' + sku;
          if (!hppMutasiByRefSku[key]) hppMutasiByRefSku[key] = { total: 0, qty: 0 };
          hppMutasiByRefSku[key].total += Math.abs(toNumber_(rec.Total_Nilai || rec.Nilai || 0));
          hppMutasiByRefSku[key].qty += Math.abs(toNumber_(rec.Qty || 0));
        });
      } catch (e) { hppMutasiByRefSku = {}; }
    }
    const items = filterRowsByDateSku_(records.rows, ['Tanggal_Dispatch', 'Tanggal_Pick', 'Tanggal_Order'], dari, sampai, kodeSku).map(function (row) {
      var rec = Object.assign({}, row.record);
      var sku = normalizeText_(rec.Kode_SKU).toUpperCase();
      var master = masterMap[sku] || null;
      rec.Nama_Barang = normalizeText_(rec.Nama_Barang) || (master ? master.Nama_Barang : '') || '';
      var tgl = normalizeDateOnlyString_(rec.Tanggal_Dispatch || rec.Tanggal_Pick || rec.Tanggal_Order || rec.Tanggal || '');
      rec.Tanggal_Dispatch = tgl;
      rec.Tanggal = tgl;
      if (canViewValue) {
        var ref = normalizeText_(rec.ID_Outbound || rec.No_DO || '').toUpperCase();
        var m = hppMutasiByRefSku[ref + '|' + sku] || null;
        var qty = toNumber_(rec.Qty || 0);
        if (m && m.total > 0) {
          rec.Harga_HPP = m.qty > 0 ? roundHpp_(m.total / m.qty) : null;
          rec.Total_Nilai = roundHpp_(m.total);
        } else {
          rec.Harga_HPP = null;
          rec.Total_Nilai = null;
        }
      }
      return rec;
    });
    return { entitas: warehouse, jenis: 'barang-keluar', dari: dari, sampai: sampai, kodeSku: kodeSku, canViewValue: canViewValue, items: items, total: items.length };
  }

  throw createAppError(400, 'Jenis laporan tidak dikenal: ' + (jenis || '-'));
}

function reconcileTransferAndHpp(ctx) {
  const session = ctx && ctx.session ? ctx.session : {};
  const role = normalizeRole_(session.role || '');
  if (['SUPERVISOR', 'HOD', 'FINANCE'].indexOf(role) === -1) {
    throw createAppError(403, 'Akses rekonsiliasi transfer/HPP ditolak.');
  }

  const requestedRaw = normalizeText_(getOptionalParam_(ctx, 'targetEntitas') || getOptionalParam_(ctx, 'warehouse') || getOptionalParam_(ctx, 'entitas'));
  const requested = typeof normalizeRouteWarehouseTarget_ === 'function'
    ? normalizeRouteWarehouseTarget_(requestedRaw)
    : normalizeWarehouseCode_(requestedRaw);
  const access = normalizeWarehouseCode_(session.aksesGudang);
  let targets = [];
  if (requested) {
    targets = [requested];
  } else if (access === 'ALL') {
    targets = (typeof OPERATIONAL_WAREHOUSE_CODES !== 'undefined' && OPERATIONAL_WAREHOUSE_CODES && OPERATIONAL_WAREHOUSE_CODES.slice)
      ? OPERATIONAL_WAREHOUSE_CODES.slice()
      : ['EPIC', 'GEA'];
  } else {
    targets = [normalizeWarehouseCode_(resolveWarehouse_(ctx))];
  }

  const summary = {
    targets: targets.slice(),
    kartuTransferAdjusted: 0,
    hppMutasiCreated: 0,
    hppLayerCreated: 0,
    details: []
  };

  targets.forEach(function (warehouse) {
    const ss = getWarehouseSpreadsheet_(warehouse);
    const kartu = readSheetRecords_(ss, CONFIG.TABS.KARTU_STOK);
    let adjustedThisWh = 0;

    (kartu.rows || []).forEach(function (row) {
      const rec = row.record || {};
      if (normalizeText_(rec.Jenis_Transaksi).toUpperCase() !== 'TRANSFER_OUT') return;
      const awal = toNumber_(rec.Saldo_Awal);
      const akhir = toNumber_(rec.Saldo_Akhir);
      const qtyKeluar = toNumber_(rec.Qty_Keluar);
      if (isBlankBalance_(rec.Saldo_Awal) || isBlankBalance_(rec.Saldo_Akhir)) return;
      const porsiAktif = roundHpp_(awal - akhir);
      if (!(porsiAktif >= 0)) return;
      if (!(qtyKeluar > porsiAktif + 0.0001)) return;
      const porsiKarantina = roundHpp_(qtyKeluar - porsiAktif);
      if (!(porsiKarantina > 0)) return;

      const existingKet = normalizeText_(rec.Keterangan);
      const marker = '[REKONSILIASI_TRANSFER]';
      if (existingKet.indexOf(marker) !== -1) return;
      const note = marker + ' Qty_Keluar disesuaikan ' + qtyKeluar + '->' + porsiAktif +
        ' (porsi karantina ' + porsiKarantina + ' tidak mengurangi saldo aktif; stok karantina historis tetap tercatat di Stok_Gudang).';
      const newKet = existingKet ? (existingKet + ' ' + note) : note;

      const fields = { Qty_Keluar: porsiAktif };
      if (kartu.headerIndex && kartu.headerIndex.Keterangan !== undefined) {
        fields.Keterangan = newKet;
      }
      updateRecordFields_(kartu, row.rowNumber, fields);
      rec.Qty_Keluar = porsiAktif;
      if (fields.Keterangan !== undefined) rec.Keterangan = newKet;
      adjustedThisWh++;
      summary.kartuTransferAdjusted++;
    });

    summary.details.push({ warehouse: warehouse, kartuTransferAdjusted: adjustedThisWh });
  });

  // Langkah 2: sinkronisasi HPP transfer yang tertinggal berdasarkan Transfer_Gudang.
  const transferRowsByKey = {};
  targets.forEach(function (warehouse) {
    const ss = getWarehouseSpreadsheet_(warehouse);
    const transfer = readSheetRecords_(ss, CONFIG.TABS.TRANSFER_GUDANG);
    (transfer.rows || []).forEach(function (row) {
      const rec = row.record || {};
      if (normalizeText_(rec.Status).toUpperCase() !== 'SELESAI') return;
      const id = normalizeText_(rec.ID_Transfer);
      const sku = normalizeText_(rec.Kode_SKU).toUpperCase();
      const asal = normalizeWarehouseCode_(rec.Gudang_Asal);
      const tujuan = normalizeWarehouseCode_(rec.Gudang_Tujuan);
      if (!id || !sku || !asal || !tujuan) return;
      const key = id.toUpperCase() + '|' + sku;
      if (!transferRowsByKey[key]) {
        transferRowsByKey[key] = {
          idTransfer: id,
          kodeSku: sku,
          sourceWarehouse: asal,
          targetWarehouse: tujuan,
          tanggal: normalizeText_(rec.Tanggal),
          pic: normalizeText_(rec.PIC) || 'SYSTEM',
          qty: toNumber_(rec.Qty)
        };
      }
    });
  });

  function hasHppMutasi(entitas, idTransfer, sku, jenis) {
    const ss = getWarehouseSpreadsheet_(entitas);
    const rows = readSheetRecords_(ss, CONFIG.TABS.HPP_MUTASI).rows || [];
    const idU = normalizeText_(idTransfer).toUpperCase();
    const skuU = normalizeText_(sku).toUpperCase();
    const jenisU = normalizeText_(jenis).toUpperCase();
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i].record || {};
      if (normalizeText_(r.Referensi_ID).toUpperCase() !== idU) continue;
      if (normalizeText_(r.Kode_SKU).toUpperCase() !== skuU) continue;
      if (normalizeText_(r.Jenis_Transaksi).toUpperCase() !== jenisU) continue;
      if (normalizeHppEntity_(r.Entitas) && normalizeHppEntity_(r.Entitas) !== normalizeHppEntity_(entitas)) continue;
      return true;
    }
    return false;
  }

  function hasHppLayer(entitas, idTransfer, sku, jenisSumber) {
    const ss = getWarehouseSpreadsheet_(entitas);
    const rows = readSheetRecords_(ss, CONFIG.TABS.HPP_LAYER).rows || [];
    const idU = normalizeText_(idTransfer).toUpperCase();
    const skuU = normalizeText_(sku).toUpperCase();
    const jenisU = normalizeText_(jenisSumber).toUpperCase();
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i].record || {};
      if (normalizeText_(r.Referensi_ID).toUpperCase() !== idU) continue;
      if (normalizeText_(r.Kode_SKU).toUpperCase() !== skuU) continue;
      if (normalizeText_(r.Jenis_Sumber).toUpperCase() !== jenisU) continue;
      if (normalizeHppEntity_(r.Entitas) && normalizeHppEntity_(r.Entitas) !== normalizeHppEntity_(entitas)) continue;
      return true;
    }
    return false;
  }

  Object.keys(transferRowsByKey).forEach(function (key) {
    var t = transferRowsByKey[key];
    if (!t.sourceWarehouse || !t.targetWarehouse) return;
    if (targets.indexOf(t.sourceWarehouse) === -1 && targets.indexOf(t.targetWarehouse) === -1) return;
    var qty = Math.max(0, toNumber_(t.qty));
    if (!(qty > 0)) return;

    var consumeResult = null;
    var sourceHasMutasi = false;
    try { sourceHasMutasi = hasHppMutasi(t.sourceWarehouse, t.idTransfer, t.kodeSku, 'TRANSFER_OUT'); } catch (e) { sourceHasMutasi = true; }

    if (!sourceHasMutasi && typeof HppService !== 'undefined' && HppService && typeof HppService.consume === 'function') {
      try {
        consumeResult = HppService.consume({
          entitas: t.sourceWarehouse,
          kodeSku: t.kodeSku,
          jenisTransaksi: 'TRANSFER_OUT',
          referensiId: t.idTransfer,
          qtyKeluar: qty,
          tanggal: t.tanggal || currentTimestamp_(),
          pic: t.pic || 'SYSTEM'
        });
        summary.hppMutasiCreated++;
      } catch (e) {
        summary.details.push({ type: 'hpp_consume_error', idTransfer: t.idTransfer, sku: t.kodeSku, message: e && e.message ? e.message : String(e) });
      }
    }

    var targetHasLayer = false;
    try { targetHasLayer = hasHppLayer(t.targetWarehouse, t.idTransfer, t.kodeSku, 'TRANSFER_IN'); } catch (e2) { targetHasLayer = true; }

    if (!targetHasLayer && typeof HppService !== 'undefined' && HppService && typeof HppService.createLayer === 'function') {
      try {
        var details = (consumeResult && consumeResult.details && consumeResult.details.length) ? consumeResult.details.slice() : [];
        if (!details.length) {
          var fallbackHarga = 0;
          try {
            if (typeof HppService.getSummary === 'function') {
              var srcSummary = HppService.getSummary({ entitas: t.sourceWarehouse, kodeSku: t.kodeSku });
              fallbackHarga = roundHpp_(toNumber_(srcSummary && srcSummary.Harga_HPP_Aktif));
            }
          } catch (e3) { fallbackHarga = 0; }
          details.push({ qty: qty, hargaHpp: fallbackHarga });
        }
        var detailIndex = 0;
        details.forEach(function (detail) {
          var dQty = Math.max(0, toNumber_(detail.qty));
          if (!(dQty > 0)) return;
          detailIndex++;
          var harga = roundHpp_(detail.hargaHpp);
          HppService.createLayer({
            entitas: t.targetWarehouse,
            layerKey: t.targetWarehouse + '|TRANSFER_IN|' + t.idTransfer + '|' + t.kodeSku + '|AKTIF|' + detailIndex,
            kodeSku: t.kodeSku,
            tanggalMasuk: t.tanggal || currentTimestamp_(),
            referensiId: t.idTransfer,
            jenisSumber: 'TRANSFER_IN',
            statusStok: 'AKTIF',
            qtyMasuk: dQty,
            hargaHpp: harga
          });
        });
        if (detailIndex > 0) summary.hppLayerCreated += detailIndex;
        if (typeof HppService.refresh === 'function') {
          HppService.refresh(t.sourceWarehouse, t.kodeSku, t.pic || 'SYSTEM');
          HppService.refresh(t.targetWarehouse, t.kodeSku, t.pic || 'SYSTEM');
        }
      } catch (e4) {
        summary.details.push({ type: 'hpp_layer_error', idTransfer: t.idTransfer, sku: t.kodeSku, message: e4 && e4.message ? e4.message : String(e4) });
      }
    }
  });

  return summary;
}

/**
 * Alias kompatibilitas untuk pemanggil yang memakai nama transfer versi lain.
 * Semua alias melewati jalur atomik + rollback yang sama.
 */
function transferStock(ctx) {
  return transferAntarGudang(ctx);
}

function createTransferGudang(ctx) {
  return transferAntarGudang(ctx);
}

const InventoryService = {
  getInventoryStock: getInventoryStock,
  getInventorySummary: getInventorySummary,
  getStockCard: getStockCard,
  getKartuStok: getKartuStok,
  getReportData: getReportData,
  reconcileInventoryMaster: reconcileInventoryMaster_,
  rebuildInventoryFromSourceLogs: rebuildInventoryFromSourceLogs,
  rebuildInventoryEpic: rebuildInventoryEpic,
  rebuildInventoryGea: rebuildInventoryGea,
  reconcileTransferAndHpp: reconcileTransferAndHpp,
  transferAntarGudang: transferAntarGudang,
  transferStock: transferStock,
  createTransferGudang: createTransferGudang
};
