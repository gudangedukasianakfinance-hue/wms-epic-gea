/**
 * mod-inventory.js - Modul 3 Inventory & Transfer
 * Sub-tab: Stok real-time, Kartu Stok, Transfer antar gudang.
 */

(function (global) {
  'use strict';

  var WMS = global.WMS;
  if (!WMS || !WMS.registerModule) return;

  var ui = WMS.ui;
  var STOCK_COLSPAN = 8;
  var KARTU_COLSPAN = 9;
  var KARTU_STOK_ALL_MAX_ROWS = 300;
  var state = {
    sub: 'stock',
    stockItems: [],
    stockLoaded: false,
    stockPage: 1,
    stockPageSize: (ui.DEFAULT_PAGE_SIZE || 10),
    kartuItems: [],
    kartuLoaded: false,
    kartuVisibleLimit: 100,
    kartuCriteria: null,
    kartuSku: '',
    kartuDari: '',
    kartuSampai: '',
    kartuMonth: ui.currentMonthWita(),
    kartuType: '',
    kartuPage: 1,
    kartuPageSize: (ui.DEFAULT_PAGE_SIZE || 10),
    stockFilter: null,
    kartuFilter: null,
    transferSubmitting: false
  };
  var panel = null;
  var stockLoadGen = 0;
  var kartuLoadGen = 0;
  var transferFile = null;

  function entity(code) {
    return WMS.warehouses[code] || null;
  }

  function otherWarehouse() {
    return WMS.warehouseCode === 'EPIC' ? 'GEA' : 'EPIC';
  }

  function canRebuildStock() {
    return !!(WMS.auth && typeof WMS.auth.isSoApprover === 'function' && WMS.auth.isSoApprover());
  }

  function template() {
    var target = otherWarehouse();
    var sourceEntity = WMS.entity || {};
    var targetEntity = entity(target) || {};

    return '' +
      '<div class="module-head">' +
        '<div>' +
        '</div>' +
        '<div class="module-head__actions">' +
          (canRebuildStock()
            ? '<button type="button" class="btn btn--danger-ghost btn--sm" data-action="rebuild-stock">' +
                ui.ICONS.lock + ' Rekonsiliasi Stok</button>'
            : '') +
          '<button type="button" class="btn btn--ghost btn--sm" data-action="refresh">' + ui.ICONS.refresh + ' Muat Ulang</button>' +
        '</div>' +
      '</div>' +

      '<div class="subnav" role="tablist" aria-label="Sub-modul inventory">' +
        '<button type="button" class="subnav__btn is-active" data-sub="stock" role="tab" aria-selected="true">Stok Real-time</button>' +
        '<button type="button" class="subnav__btn" data-sub="kartu" role="tab" aria-selected="false">Kartu Stok</button>' +
        '<button type="button" class="subnav__btn" data-sub="transfer" role="tab" aria-selected="false">Transfer Antar Gudang</button>' +
      '</div>' +

      '<section class="subpanel" data-subpanel="stock">' +
        '<div class="stat-grid">' +
          '<article class="stat-card stat-card--accent">' +
            '<span class="stat-card__label">SKU Terdaftar</span>' +
            '<strong class="stat-card__value" data-stat="sku">-</strong>' +
            '<span class="stat-card__meta">Baris pada Stok_Gudang</span>' +
          '</article>' +
          '<article class="stat-card">' +
            '<span class="stat-card__label">Total Stok Aktif</span>' +
            '<strong class="stat-card__value" data-stat="aktif">-</strong>' +
            '<span class="stat-card__meta">Unit siap dialokasikan</span>' +
          '</article>' +
          '<article class="stat-card">' +
            '<span class="stat-card__label">Total Karantina</span>' +
            '<strong class="stat-card__value" data-stat="karantina">-</strong>' +
            '<span class="stat-card__meta" data-stat-meta="karantina">QC/Belum Putaway: 0 · Rijek: 0 · Lebih Supp: 0</span>' +
          '</article>' +
          '<article class="stat-card">' +
            '<span class="stat-card__label">Stok Menipis</span>' +
            '<strong class="stat-card__value" data-stat="menipis">-</strong>' +
            '<span class="stat-card__meta">&lt;= ' + ui.esc(String((WMS.config && WMS.config.LOW_STOCK_THRESHOLD) || 10)) + ' unit aktif</span>' +
          '</article>' +
        '</div>' +

        '<div class="card">' +
          '<div class="card__head">' +
            '<div><h3>Rincian Stok</h3><p>Posisi stok terkini per SKU. Klik nama barang untuk membuka Kartu Stok Detail.</p></div>' +
            '<span class="pill" id="stock-count">0 SKU</span>' +
          '</div>' +
          '<div class="toolbar">' +
            ui.searchField('stock-search', 'Cari Kode SKU, nama barang, atau lokasi rak...') +
            '<select id="stock-filter" class="form-select">' +
              '<option value="">Semua Status</option>' +
              '<option value="TERSEDIA">Tersedia</option>' +
              '<option value="MENIPIS">Stok Menipis</option>' +
              '<option value="KARANTINA">Ada Karantina</option>' +
            '</select>' +
          '</div>' +
          '<div class="table-wrap">' +
            '<table class="data-table" id="stock-table">' +
              '<thead><tr>' +
                '<th>Kode SKU</th>' +
                '<th>Nama Barang</th>' +
                '<th>Lokasi Rak</th>' +
                '<th class="num">Stok Aktif</th>' +
                '<th class="num">Stok Karantina</th>' +
                '<th class="num">Total Stok</th>' +
                '<th>Status</th>' +
                '<th>Last Update</th>' +
              '</tr></thead>' +
              '<tbody id="stock-body">' + ui.tableLoadingRow(STOCK_COLSPAN, 5) + '</tbody>' +
            '</table>' +
        '</div>' +
          '<div id="stock-pagination" class="table-pagination" style="margin-top:10px;"></div>' +

        '</div>' +
      '</section>' +

      '<section class="subpanel" data-subpanel="kartu" hidden>' +
        '<div class="card">' +
          '<div class="card__head">' +
            '<div><h3>Buku Besar Kartu Stok</h3><p>Setiap baris mencatat Saldo_Awal, Qty_Masuk, Qty_Keluar, dan Saldo_Akhir.</p></div>' +
            '<span class="pill" id="kartu-count">0 mutasi</span>' +
          '</div>' +
          '<div class="toolbar">' +
            '<select id="kartu-sku" class="select select--sm" data-sku-select data-sku-all="true" aria-label="Filter SKU kartu stok" style="min-width:240px">' +
              ui.skuSelectOptions('', true, 'Semua SKU') +
            '</select>' +
            ui.searchField('kartu-search', 'Cari outlet, referensi, jenis, PIC...') +
            '<select id="kartu-type-filter" class="select select--sm" aria-label="Filter jenis transaksi kartu stok">' +
              '<option value="">Semua Jenis (Inbound &amp; Outbound)</option>' +
              '<option value="INBOUND">Inbound (Barang Masuk)</option>' +
              '<option value="OUTBOUND">Outbound (Barang Keluar)</option>' +
              '<option value="TRANSFER">Transfer Antar-Gudang</option>' +
              '<option value="OPNAME">Stock Opname / Adjustment</option>' +
            '</select>' +
            '<input type="date" id="kartu-dari" class="input input--sm" aria-label="Tanggal dari kartu stok" title="Tanggal dari">' +
            '<input type="date" id="kartu-sampai" class="input input--sm" aria-label="Tanggal sampai kartu stok" title="Tanggal sampai">' +
            '<select id="kartu-month-filter" class="select select--sm" aria-label="Filter bulan kartu stok">' +
              ui.monthOptionsHtml(monthSeedItems().concat(state.kartuItems), kartuMonthDate, state.kartuMonth, 36) +
            '</select>' +
            '<span class="toolbar__spacer"></span>' +
            '<span class="toolbar__note">Urut kronologis - <code>Kartu_Stok</code> - Tanpa filter spesifik dibatasi 300 mutasi terbaru. Gunakan Dari/Sampai atau SKU untuk mempersempit data.</span>' +
          '</div>' +
          '<div id="kartu-limit-banner" role="status" aria-live="polite" hidden style="margin:12px 0;padding:12px 14px;border:1px solid #f59e0b;border-left:4px solid #f59e0b;border-radius:10px;background:#fffbeb;color:#92400e;font-size:13px;line-height:1.45;">' +
            '<strong>Data dibatasi 300 mutasi terbaru (batas server).</strong> Gunakan filter Tanggal Dari/Sampai atau pilih SKU tertentu untuk mempersempit riwayat.' +
          '</div>' +
          '<div class="table-wrap">' +
            '<table class="data-table" id="kartu-table">' +
              '<thead><tr>' +
                '<th class="nowrap">Tanggal</th><th>SKU</th><th>Tujuan / Keterangan</th><th>Jenis</th>' +
                '<th class="num">SALDO AWAL</th><th class="num">MASUK</th><th class="num">KELUAR</th>' +
                '<th class="num">SALDO AKHIR</th><th>PIC</th>' +
              '</tr></thead>' +
              '<tbody id="kartu-body">' + ui.tableLoadingRow(KARTU_COLSPAN, 4) + '</tbody>' +
            '</table>' +
          '</div>' +
          '<div id="kartu-pagination" class="table-pagination" style="margin-top:10px;"></div>' +
        '</div>' +
      '</section>' +

      '<section class="subpanel" data-subpanel="transfer" hidden>' +
        '<div class="split-grid">' +
          '<div class="card">' +
            '<div class="card__head">' +
              '<div><h3>Form Transfer Antar Gudang</h3><p>Stok asal dipotong dan stok tujuan ditambahkan secara langsung (Direct Transfer).</p></div>' +
            '</div>' +
            '<div class="card__body">' +
              '<form id="transfer-form" novalidate>' +
                '<div class="form-grid">' +
                  '<div class="field">' +
                    '<label for="transfer-source">Gudang Asal</label>' +
                    '<input class="input" id="transfer-source" type="text" value="' + ui.esc(sourceEntity.name || WMS.warehouseCode) + ' (' + ui.esc(WMS.warehouseCode) + ')" readonly>' +
                  '</div>' +
                  '<div class="field">' +
                    '<label for="transfer-target">Gudang Tujuan <span class="req">*</span></label>' +
                    '<select class="select" id="transfer-target" required>' +
                      '<option value="' + ui.esc(target) + '">' + ui.esc(targetEntity.name || target) + ' (' + ui.esc(target) + ')</option>' +
                    '</select>' +
                  '</div>' +
                  '<div class="field">' +
                    '<label for="transfer-sku">Kode SKU <span class="req">*</span></label>' +
                    '<input class="input" id="transfer-sku" type="text" list="transfer-sku-list" placeholder="Pilih atau ketik SKU" required autocomplete="off">' +
                    ui.skuDatalist('transfer-sku-list') +
                    '<p class="field-hint" data-transfer-stock>Stok asal akan ditampilkan setelah SKU dipilih.</p>' +
                  '</div>' +
                  '<div class="field">' +
                    '<label for="transfer-qty">Qty Transfer <span class="req">*</span></label>' +
                    '<input class="input" id="transfer-qty" type="number" min="1" step="1" placeholder="0" required>' +
                  '</div>' +
                  '<div class="field field--full">' +
                    '<label>Surat Jalan / Bukti Transfer <span class="req">*</span></label>' +
                    '<div class="file-drop" data-transfer-drop>' +
                      '<input type="file" id="transfer-file" accept="application/pdf,.pdf">' +
                      '<span class="file-drop__icon">' + ui.ICONS.file + '</span>' +
                      '<span class="file-drop__title">Pilih atau tarik berkas PDF ke sini</span>' +
                      '<span class="file-drop__hint">Wajib PDF - maksimal 5 MB - disalin ke kedua GDrive</span>' +
                    '</div>' +
                    '<div class="file-chip" data-transfer-chip hidden></div>' +
                  '</div>' +
                '</div>' +
                '<div class="form-alert" id="transfer-error" hidden role="alert"></div>' +
                '<div class="form-actions">' +
                  '<button type="button" class="btn btn--ghost" data-transfer-reset>Reset</button>' +
                  '<button type="submit" class="btn btn--primary">Lanjut ke Konfirmasi</button>' +
                '</div>' +
              '</form>' +
            '</div>' +
          '</div>' +

          '<div class="card">' +
            '<div class="card__head"><div><h3>Ketentuan Transfer</h3><p>Operasi dual-write atomik.</p></div></div>' +
            '<div class="card__body">' +
              '<ul class="info-list">' +
                '<li>' + ui.ICONS.info + '<span><strong>Direct Transfer.</strong> Stok asal langsung dipotong <code>-Qty</code> dan stok tujuan ditambah <code>+Qty</code>, status transaksi <code>SELESAI</code>.</span></li>' +
                '<li>' + ui.ICONS.info + '<span><strong>Dual-write.</strong> Tercatat <code>TRANSFER_OUT</code> pada Kartu_Stok gudang asal dan <code>TRANSFER_IN</code> pada gudang tujuan.</span></li>' +
                '<li>' + ui.ICONS.file + '<span><strong>Multi-Drive.</strong> PDF disimpan ke GDrive gudang asal lalu disalin ke GDrive gudang tujuan.</span></li>' +
                '<li>' + ui.ICONS.lock + '<span><strong>LockService.</strong> Backend mengunci proses agar saldo tidak bentrok saat transaksi bersamaan.</span></li>' +
              '</ul>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</section>';
  }

  /* ------------------------------------------------------------------------
   * Stok real-time
   * ---------------------------------------------------------------------- */

  function stockStatus(item) {
    var karantina = ui.num(item.Stok_Karantina);
    if (karantina > 0) return 'KARANTINA';
    var threshold = (WMS.config && WMS.config.LOW_STOCK_THRESHOLD) || 10;
    return ui.num(item.Stok_Aktif) <= threshold ? 'MENIPIS' : 'TERSEDIA';
  }

  /**
   * Format angka kartu stok. Sel saldo kosong dari sheet lama harus tampil 0,
   * bukan em-dash, agar saldo selalu terbaca sebagai angka.
   *
   * @param {*} value Nilai sel.
   * @return {string} Angka terformat.
   */
  function qtyOrZero(value) {
    var empty = value === null || value === undefined || String(value).trim() === '';
    return ui.formatQty(empty ? 0 : value);
  }

  function compareStockRows(a, b) {
    var namaA = String(a.Nama_Barang || '').trim();
    var namaB = String(b.Nama_Barang || '').trim();
    var byName = namaA.localeCompare(namaB, undefined, { sensitivity: 'base' });

    if (byName !== 0) return byName;

    return String(a.Kode_SKU || '').trim().localeCompare(
      String(b.Kode_SKU || '').trim(),
      undefined,
      { sensitivity: 'base' }
    );
  }

  function stockSort(items) {
    return items.slice().sort(compareStockRows);
  }

  function setStockStats() {
    if (!panel) return;
    var totalAktif = 0;
    var totalKarantina = 0;
    var menipis = 0;
    var detailTotals = { qcPending: 0, rijek: 0, overSupplier: 0 };

    state.stockItems.forEach(function (item) {
      totalAktif += ui.num(item.Stok_Aktif);
      totalKarantina += ui.num(item.Stok_Karantina);
      if (stockStatus(item) === 'MENIPIS') menipis++;

      var detail = item.karantinaDetail || {};
      detailTotals.qcPending += ui.num(detail.qcPending);
      detailTotals.rijek += ui.num(detail.rijek);
      detailTotals.overSupplier += ui.num(detail.overSupplier);
    });

    var values = {
      sku: state.stockItems.length,
      aktif: ui.formatNumber(totalAktif),
      karantina: ui.formatNumber(totalKarantina),
      menipis: menipis
    };

    Object.keys(values).forEach(function (key) {
      var el = panel.querySelector('[data-stat="' + key + '"]');
      if (el) el.textContent = values[key];
    });

    var metaEl = panel.querySelector('[data-stat-meta="karantina"]');
    if (metaEl) {
      metaEl.textContent =
        'QC/Belum Putaway: ' + ui.formatNumber(detailTotals.qcPending) +
        ' · Rijek: ' + ui.formatNumber(detailTotals.rijek) +
        ' · Lebih Supp: ' + ui.formatNumber(detailTotals.overSupplier);
    }
  }

  /**
   * Teks pencarian satu baris stok (dipakai filter dari array penuh).
   *
   * @param {Object} item Baris Stok_Gudang.
   * @return {string} Teks gabungan huruf kecil.
   */
  function stockSearchText(item) {
    return [item.Kode_SKU, item.Nama_Barang, item.Lokasi_Rak, stockStatus(item)].join(' ').toLowerCase();
  }

  /**
   * Cocokkan teks baris dengan kriteria pencarian ui.filterTable.
   *
   * @param {string} text Teks baris (huruf kecil).
   * @param {Object} criteria Kriteria dari ui.filterTable.
   * @return {boolean} True bila cocok.
   */
  function matchesCriteria(text, criteria) {
    if (!criteria) return true;
    var query = String(criteria.query || '').trim().toLowerCase();
    if (!query) return true;
    return String(text || '').toLowerCase().indexOf(query) !== -1;
  }

  function renderStock() {
    var tbody = panel && panel.querySelector('#stock-body');
    if (!tbody) return;
    var paginationEl = panel.querySelector('#stock-pagination');

    var count = panel.querySelector('#stock-count');

    if (!state.stockItems.length) {
      tbody.innerHTML = ui.tableEmptyRow(STOCK_COLSPAN, 'Belum ada posisi stok', 'Stok akan muncul setelah putaway inbound pertama diposting.');
      if (count) count.textContent = '0 SKU';
      ui.renderPagination(paginationEl, { total: 0, page: 1, pageSize: state.stockPageSize, totalPages: 1, start: 0, end: 0 }, { label: 'SKU' });
      return;
    }

    var criteria = state.stockCriteria || null;
    var statusFilter = String((criteria && criteria.values && criteria.values['data-status']) || '').trim();
    var filtered = state.stockItems.filter(function (item) {
      if (statusFilter && stockStatus(item) !== statusFilter) return false;
      return matchesCriteria(stockSearchText(item), criteria);
    });
    var meta = ui.paginate(filtered, state.stockPage, state.stockPageSize);
    state.stockPage = meta.page;
    state.stockPageSize = meta.pageSize;
    var visible = meta.items;

    tbody.innerHTML = visible.map(function (item) {
      var status = stockStatus(item);
      var kodeSku = String(item.Kode_SKU || '').trim();
      var namaBarang = String(item.Nama_Barang || '').trim();
      var search = stockSearchText(item);
      var namaCell = kodeSku
        ? '<button type="button" class="table-link" data-kartu-sku="' + ui.esc(kodeSku) + '" title="Buka Kartu Stok ' + ui.esc(namaBarang || kodeSku) + '">' +
            ui.esc(namaBarang || '-') +
          '</button>'
        : ui.esc(namaBarang || '-');

      var stokAktif = Number(item.Stok_Aktif || 0);
      var stokKarantina = Number(item.Stok_Karantina || 0);
      var totalStok = stokAktif + stokKarantina;
      var karantinaClass = stokKarantina > 0 ? 'num--karantina' : '';
      var detail = item.karantinaDetail || {};
      var detailParts = [];
      if (ui.num(detail.qcPending) > 0) {
        detailParts.push('QC/Belum Putaway: ' + ui.formatNumber(ui.num(detail.qcPending)));
      }
      if (ui.num(detail.rijek) > 0) {
        detailParts.push('Rijek/Rusak: ' + ui.formatNumber(ui.num(detail.rijek)));
      }
      if (ui.num(detail.overSupplier) > 0) {
        detailParts.push('Lebih Supplier: ' + ui.formatNumber(ui.num(detail.overSupplier)));
      }
      var karantinaHtml = qtyOrZero(stokKarantina) +
        (detailParts.length
          ? '<div class="muted" style="font-size:10.5px;line-height:1.35;margin-top:2px;white-space:normal">' + detailParts.join('<br>') + '</div>'
          : '');

      return '<tr data-row data-kartu-sku="' + ui.esc(kodeSku) + '" data-status="' + ui.esc(status) + '" data-search="' + ui.esc(search) + '">' +
        '<td class="nowrap">' + ui.esc(kodeSku || '-') + '</td>' +
        '<td>' + namaCell + '</td>' +
        '<td class="nowrap"><code>' + ui.esc(item.Lokasi_Rak || '-') + '</code></td>' +
        '<td class="num">' + qtyOrZero(stokAktif) + '</td>' +
        '<td class="num ' + karantinaClass + '">' + karantinaHtml + '</td>' +
        '<td class="num"><strong>' + qtyOrZero(totalStok) + '</strong></td>' +
        '<td class="center"><span class="pill pill--neutral stock-status stock-status--' + status.toLowerCase() + '">' + ui.esc(status) + '</span></td>' +
        '<td class="num nowrap muted">' + ui.esc(ui.formatDateTime(item.Last_Update)) + '</td>' +
      '</tr>';
    }).join('') +
      '<tr class="table-state" data-empty-row hidden><td colspan="' + STOCK_COLSPAN + '">' +
        ui.emptyState('Tidak ada hasil', 'Ubah kata kunci pencarian atau filter status.') +
      '</td></tr>';

    var emptyRow = tbody.querySelector('[data-empty-row]');
    if (emptyRow) emptyRow.hidden = filtered.length > 0;
    if (count) count.textContent = filtered.length + ' SKU';
    ui.renderPagination(paginationEl, meta, { label: 'SKU' });
  }

  function renderStockError(error) {
    var tbody = panel && panel.querySelector('#stock-body');
    if (!tbody) return;
    tbody.innerHTML = ui.tableErrorRow(STOCK_COLSPAN, error && error.message);
    ui.bindRetry(tbody, function () { loadStock({ silent: false }); });
  }

  async function loadStock(options) {
    var gen = ++stockLoadGen;
    var opts = options || {};
    var tbody = panel && panel.querySelector('#stock-body');

    if (!opts.silent && !state.stockLoaded && tbody) tbody.innerHTML = ui.tableLoadingRow(STOCK_COLSPAN, 5);

    try {
      var data = await WMS.api.request('INVENTORY_LIST');
      if (gen !== stockLoadGen) return;
      state.stockItems = stockSort(data && Array.isArray(data.items) ? data.items : []);
      state.stockLoaded = true;
      // Silent refresh mempertahankan halaman saat ini (di-clamp saat render).
      if (!opts.silent) state.stockPage = 1;
      setStockStats();
      renderStock();
      updateTransferHint();
    } catch (error) {
      if (gen !== stockLoadGen) return;
      if (WMS.api.isAuthError(error)) return;
      if (opts.silent && state.stockLoaded) {
        ui.toast((error && error.message) || 'Gagal memuat stok.', 'danger');
        return;
      }
      renderStockError(error);
    }
  }

  /* ------------------------------------------------------------------------
   * Kartu stok
   * ---------------------------------------------------------------------- */

  function kartuSort(items) {
    // Backend sudah mengurutkan memakai tanggal yang diparse. Urutan string
    // di sini akan merusaknya ("3 November" vs "25 November"), jadi pertahankan
    // urutan respons apa adanya.
    return (items || []).slice();
  }

  function kartuMonthDate(item) {
    return item && item.Tanggal;
  }

  // Seed 24 bulan historis agar dropdown tetap lengkap walau payload server
  // hanya berisi bulan berjalan.
  function monthSeedItems() {
    var current = ui.currentMonthWita();
    var year = Number(current.slice(0, 4));
    var month = Number(current.slice(5, 7));
    var list = [];
    for (var i = 0; i < 25; i++) {
      var y = year;
      var m = month - i;
      while (m <= 0) { m += 12; y -= 1; }
      var value = y + '-' + String(m).padStart(2, '0') + '-01';
      list.push({ Tanggal: value, Last_Update: value });
    }
    return list;
  }

  function kartuMonthFilteredItems() {
    return ui.filterByMonth(state.kartuItems, state.kartuMonth, kartuMonthDate);
  }

  function refreshKartuMonthOptions() {
    var select = panel && panel.querySelector('#kartu-month-filter');
    if (!select) return;
    select.innerHTML = ui.monthOptionsHtml(monthSeedItems().concat(state.kartuItems), kartuMonthDate, state.kartuMonth, 36);
    ensureKartuAllMonthOption(select);
    var values = Array.prototype.map.call(select.options, function (option) { return option.value; });
    if (state.kartuMonth && values.indexOf(state.kartuMonth) === -1) state.kartuMonth = ui.currentMonthWita();
    select.value = state.kartuMonth;
  }

  /**
   * Pastikan dropdown bulan Kartu Stok selalu punya opsi "Semua Bulan"
   * (value="") agar user dapat melihat seluruh histori lintas bulan. Opsi ini
   * biasanya sudah dibuat oleh ui.monthOptionsHtml; guard ini mencegah
   * duplikasi sekaligus menjamin ketersediaannya.
   *
   * @param {HTMLSelectElement} select Dropdown filter bulan.
   */
  function ensureKartuAllMonthOption(select) {
    if (!select) return;
    var hasAll = Array.prototype.some.call(select.options, function (option) {
      return String(option.value) === '';
    });
    if (hasAll) return;
    var option = document.createElement('option');
    option.value = '';
    option.textContent = 'Semua Bulan';
    select.insertBefore(option, select.firstChild);
  }

  /**
   * Teks pencarian satu baris kartu stok (dipakai filter dari array penuh).
   *
   * @param {Object} item Baris Kartu_Stok.
   * @return {string} Teks gabungan huruf kecil.
   */
  function kartuSearchText(item) {
    var referensi = String(item.Referensi_ID || '').trim();
    var namaOutlet = String(item.namaOutlet || '').trim() || referensi;
    var noDokumen = String(item.noDokumen || '').trim();
    return [
      item.ID_Mutasi, item.Kode_SKU, referensi, namaOutlet, noDokumen,
      item.Jenis_Transaksi, item.PIC, item.isVirtual ? 'VIRTUAL' : ''
    ].join(' ').toLowerCase();
  }

  function matchesKartuType(item, type) {
    var t = String(type || '').toUpperCase();
    if (!t) return true;
    var jenis = String(item && item.Jenis_Transaksi || '').toUpperCase();
    if (t === 'INBOUND') return jenis.indexOf('INBOUND') !== -1 || jenis.indexOf('PUTAWAY') !== -1;
    if (t === 'OUTBOUND') return jenis.indexOf('OUTBOUND') !== -1;
    if (t === 'TRANSFER') return jenis.indexOf('TRANSFER') !== -1;
    if (t === 'OPNAME') return jenis.indexOf('OPNAME') !== -1 || jenis.indexOf('ADJUSTMENT') !== -1;
    return true;
  }


  /**
   * Baris virtual hanya indikator audit bagi order yang belum punya ledger.
   * Saldonya tidak nyata, jadi tampilkan "-" alih-alih angka 0.
   *
   * @param {Object} item Baris Kartu_Stok.
   * @param {*} value Nilai saldo dari backend.
   * @return {string} Saldo tampilan.
   */
  function balanceOrDash(item, value) {
    return item && item.isVirtual ? '-' : qtyOrZero(value);
  }

  /**
   * Peringatkan pengguna bahwa payload tanpa filter SKU dipotong server.
   * Banner hanya muncul bila server benar-benar mengembalikan batas penuh.
   */
  function renderKartuLimitBanner() {
    var banner = panel && panel.querySelector('#kartu-limit-banner');
    if (!banner) return;

    var capped = !state.kartuSku && state.kartuItems.length >= KARTU_STOK_ALL_MAX_ROWS;
    banner.hidden = !capped;
    banner.style.display = capped ? 'block' : 'none';
  }

  function renderKartuPagination(totalFiltered, page, pageSize, totalPages) {
    var wrap = panel && panel.querySelector('#kartu-pagination');
    if (!wrap) return;
    if (!totalFiltered) {
      ui.renderPagination(wrap, { total: 0, page: 1, pageSize: pageSize, totalPages: 1, start: 0, end: 0 }, { label: 'mutasi' });
      return;
    }
    var startItem = ((page - 1) * pageSize) + 1;
    var endItem = Math.min(page * pageSize, totalFiltered);
    ui.renderPagination(wrap, { total: totalFiltered, page: page, pageSize: pageSize, totalPages: totalPages, start: startItem, end: endItem }, { label: 'mutasi' });
  }

  function renderKartu() {
    var tbody = panel && panel.querySelector('#kartu-body');
    if (!tbody) return;

    var count = panel.querySelector('#kartu-count');
    renderKartuLimitBanner();

    if (!state.kartuItems.length) {
      tbody.innerHTML = ui.tableEmptyRow(KARTU_COLSPAN, 'Belum ada mutasi', state.kartuSku
        ? 'Tidak ada pergerakan stok untuk SKU ' + ui.esc(state.kartuSku) + '.'
        : 'Mutasi akan tercatat setelah ada transaksi inbound, outbound, transfer, atau adjustment SO.');
      if (count) count.textContent = '0 mutasi';
      renderKartuPagination(0, 1, state.kartuPageSize || ui.DEFAULT_PAGE_SIZE || 10, 1);
      return;
    }

    var criteria = state.kartuCriteria || null;
    var filtered = kartuMonthFilteredItems().filter(function (item) {
      if (!matchesKartuType(item, state.kartuType)) return false;
      return matchesCriteria(kartuSearchText(item), criteria);
    });

    var pageSize = Math.max(1, Number(state.kartuPageSize) || ui.DEFAULT_PAGE_SIZE || 10);
    var totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    var page = Math.min(Math.max(1, Number(state.kartuPage) || 1), totalPages);
    state.kartuPage = page;
    state.kartuPageSize = pageSize;

    var startIndex = (page - 1) * pageSize;
    var visible = filtered.slice(startIndex, startIndex + pageSize);

    tbody.innerHTML = visible.map(function (item) {
      var referensi = String(item.Referensi_ID || '').trim();
      var namaOutlet = String(item.namaOutlet || '').trim() || referensi;
      var noDokumen = String(item.noDokumen || '').trim();
      var subtext = noDokumen || referensi;

      // Hindari sub-teks yang mengulang nama outlet/keterangan utama.
      if (subtext && namaOutlet.toUpperCase().indexOf(subtext.toUpperCase()) !== -1) {
        subtext = '';
      }

      var search = kartuSearchText(item);

      var namaBarang = String(item.Nama_Barang || '').trim();
      if (!namaBarang && WMS.master && typeof WMS.master.find === 'function') {
        var master = WMS.master.find(item.Kode_SKU);
        namaBarang = master ? String(master.Nama_Barang || master.namaBarang || '').trim() : '';
      }

      return '<tr data-row data-search="' + ui.esc(search) + '">' +
        '<td class="nowrap muted">' + ui.esc(ui.formatDateTime(item.Tanggal)) + '</td>' +
        '<td class="nowrap">' + ui.cellStack(item.Kode_SKU || '-', namaBarang) + '</td>' +
        '<td>' + ui.cellStack(namaOutlet || '-', subtext) + '</td>' +
        '<td>' + ui.badge(item.Jenis_Transaksi) +
          (item.isVirtual ? ' ' + ui.badge('VIRTUAL') : '') + '</td>' +
        '<td class="num">' + balanceOrDash(item, item.Saldo_Awal) + '</td>' +
        '<td class="num ' + (ui.num(item.Qty_Masuk) > 0 ? 'num--pos' : '') + '">' + qtyOrZero(item.Qty_Masuk) + '</td>' +
        '<td class="num ' + (ui.num(item.Qty_Keluar) > 0 ? 'num--neg' : '') + '">' + qtyOrZero(item.Qty_Keluar) + '</td>' +
        '<td class="num"><strong>' + balanceOrDash(item, item.Saldo_Akhir) + '</strong></td>' +
        '<td class="nowrap">' + ui.esc(item.PIC || '-') + '</td>' +
      '</tr>';
    }).join('') +
      '<tr class="table-state" data-empty-row hidden><td colspan="' + KARTU_COLSPAN + '">' +
        ui.emptyState('Tidak ada hasil', 'Ubah kata kunci pencarian, jenis transaksi, atau pilih SKU lain.') +
      '</td></tr>';

    var emptyRow = tbody.querySelector('[data-empty-row]');
    if (emptyRow) emptyRow.hidden = filtered.length > 0;
    if (count) count.textContent = filtered.length + ' mutasi';
    renderKartuPagination(filtered.length, page, pageSize, totalPages);
  }

  function renderKartuError(error) {
    var tbody = panel && panel.querySelector('#kartu-body');
    if (!tbody) return;
    tbody.innerHTML = ui.tableErrorRow(KARTU_COLSPAN, error && error.message);
    ui.bindRetry(tbody, function () { loadKartu({ silent: false }); });
  }

  async function loadKartu(options) {
    var gen = ++kartuLoadGen;
    var opts = options || {};
    var tbody = panel && panel.querySelector('#kartu-body');
    var select = panel && panel.querySelector('#kartu-sku');
    var dariEl = panel && panel.querySelector('#kartu-dari');
    var sampaiEl = panel && panel.querySelector('#kartu-sampai');
    state.kartuSku = select ? String(select.value || '').trim().toUpperCase() : '';
    state.kartuDari = dariEl ? String(dariEl.value || '').trim() : '';
    state.kartuSampai = sampaiEl ? String(sampaiEl.value || '').trim() : '';

    if (!opts.silent && !state.kartuLoaded && tbody) tbody.innerHTML = ui.tableLoadingRow(KARTU_COLSPAN, 4);

    try {
      var kartuParams = { bulan: state.kartuMonth };
      if (state.kartuSku) kartuParams.kodeSku = state.kartuSku;
      if (state.kartuDari) kartuParams.dari = state.kartuDari;
      if (state.kartuSampai) kartuParams.sampai = state.kartuSampai;
      var data = await WMS.api.request('KARTU_STOK', kartuParams);
      if (gen !== kartuLoadGen) return;
      state.kartuItems = kartuSort(data && Array.isArray(data.items) ? data.items : []);
      state.kartuLoaded = true;
      // Silent refresh mempertahankan halaman/posisi yang sedang dibuka user.
      if (!opts.silent) {
        state.kartuPage = 1;
      }
      refreshKartuMonthOptions();
      renderKartu();
    } catch (error) {
      if (gen !== kartuLoadGen) return;
      if (WMS.api.isAuthError(error)) return;
      if (opts.silent && state.kartuLoaded) {
        ui.toast((error && error.message) || 'Gagal memuat kartu stok.', 'danger');
        return;
      }
      renderKartuError(error);
    }
  }

  /**
   * Buka sub-tab Kartu Stok dan terapkan filter SKU secara otomatis.
   *
   * @param {string} kodeSku Kode SKU dari baris stok yang diklik.
   */
  function openKartuForSku(kodeSku) {
    var sku = String(kodeSku || '').trim().toUpperCase();
    if (!sku || !panel) return;

    var select = panel.querySelector('#kartu-sku');

    if (select) {
      var matched = null;

      Array.prototype.some.call(select.options, function (option) {
        if (String(option.value || '').trim().toUpperCase() === sku) {
          matched = option.value;
          return true;
        }
        return false;
      });

      if (matched === null) {
        var option = document.createElement('option');
        option.value = sku;
        option.textContent = sku;
        select.appendChild(option);
        matched = sku;
      }

      select.value = matched;
    }

    showSub('kartu');
  }

  /* ------------------------------------------------------------------------
   * Transfer antar gudang
   * ---------------------------------------------------------------------- */

  function findStock(kodeSku) {
    var key = String(kodeSku || '').trim().toUpperCase();
    if (!key) return null;
    return state.stockItems.find(function (item) {
      return String(item.Kode_SKU || '').trim().toUpperCase() === key;
    }) || null;
  }

  function updateTransferHint() {
    var hint = panel && panel.querySelector('[data-transfer-stock]');
    var input = panel && panel.querySelector('#transfer-sku');
    if (!hint || !input) return;

    var code = String(input.value || '').trim().toUpperCase();

    if (!code) {
      hint.textContent = 'Stok asal akan ditampilkan setelah SKU dipilih.';
      hint.classList.remove('field-error');
      return;
    }

    var item = findStock(code);

    if (!item) {
      hint.textContent = 'SKU tidak ditemukan pada Stok_Gudang gudang asal.';
      hint.classList.add('field-error');
      return;
    }

    hint.classList.remove('field-error');
    var aktif = ui.num(item.Stok_Aktif);
    var karantina = ui.num(item.Stok_Karantina);
    var total = aktif + karantina;
    hint.textContent = 'Tersedia: ' + ui.formatNumber(aktif) + ' Aktif + ' + ui.formatNumber(karantina) + ' Karantina (Total ' + ui.formatNumber(total) + ' unit)' +
      (item.Lokasi_Rak ? ' di ' + item.Lokasi_Rak : '') +
      (item.Nama_Barang ? ' - ' + item.Nama_Barang : '') + '.';
  }

  function renderTransferChip() {
    var chip = panel && panel.querySelector('[data-transfer-chip]');
    if (!chip) return;

    if (!transferFile) {
      chip.hidden = true;
      chip.innerHTML = '';
      return;
    }

    chip.hidden = false;
    chip.innerHTML =
      '<span class="file-chip__icon">' + ui.ICONS.file + '</span>' +
      '<span class="file-chip__name">' + ui.esc(transferFile.name) + '</span>' +
      '<span class="file-chip__meta">' + ui.esc(WMS.file.formatSize(transferFile.size)) + '</span>' +
      '<button type="button" class="file-chip__remove" data-transfer-file-remove aria-label="Hapus berkas">' + ui.ICONS.close + '</button>';

    var removeButton = chip.querySelector('[data-transfer-file-remove]');
    if (!removeButton) return;
    removeButton.addEventListener('click', function () {
      transferFile = null;
      var input = panel.querySelector('#transfer-file');
      if (input) input.value = '';
      renderTransferChip();
    });
  }

  function resetTransferForm() {
    transferFile = null;
    var input = panel && panel.querySelector('#transfer-file');
    var qty = panel && panel.querySelector('#transfer-qty');
    if (input) input.value = '';
    if (qty) qty.value = '';
    ui.showInlineError(panel && panel.querySelector('#transfer-error'), '');
    renderTransferChip();
    updateTransferHint();
  }

  function bindTransferFile() {
    var input = panel && panel.querySelector('#transfer-file');
    var drop = panel && panel.querySelector('[data-transfer-drop]');
    if (!input) return;

    function setFile(file) {
      if (!file) return;
      try {
        WMS.file.validate(file);
        transferFile = file;
        ui.showInlineError(panel.querySelector('#transfer-error'), '');
        renderTransferChip();
      } catch (error) {
        transferFile = null;
        input.value = '';
        renderTransferChip();
        ui.toast(error.message, 'danger', 'Berkas ditolak');
      }
    }

    input.addEventListener('change', function () {
      setFile(input.files && input.files[0]);
    });

    if (drop) {
      ['dragenter', 'dragover'].forEach(function (name) {
        drop.addEventListener(name, function (event) {
          event.preventDefault();
          drop.classList.add('is-dragover');
        });
      });
      drop.addEventListener('dragleave', function () {
        drop.classList.remove('is-dragover');
      });
      drop.addEventListener('drop', function (event) {
        event.preventDefault();
        drop.classList.remove('is-dragover');
        var dropped = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
        setFile(dropped);
      });
    }
  }

  function openTransferConfirm(data) {
    var source = WMS.warehouseCode;
    var target = data.targetWarehouse;
    var sourceEntity = entity(source) || {};
    var targetEntity = entity(target) || {};

    var body =
      '<div class="transfer-route">' +
        '<div class="transfer-node">' +
          '<span class="transfer-node__label">Gudang Asal</span>' +
          '<span class="transfer-node__code">' + ui.esc(source) + '</span>' +
          '<span class="transfer-node__name">' + ui.esc(sourceEntity.name || source) + '</span>' +
        '</div>' +
        '<div class="transfer-arrow">' + ui.ICONS.arrow + '</div>' +
        '<div class="transfer-node transfer-node--target">' +
          '<span class="transfer-node__label">Gudang Tujuan</span>' +
          '<span class="transfer-node__code">' + ui.esc(target) + '</span>' +
          '<span class="transfer-node__name">' + ui.esc(targetEntity.name || target) + '</span>' +
        '</div>' +
      '</div>' +
      '<div class="transfer-summary">' +
        '<div class="detail"><span class="detail__label">SKU / Barang</span><span class="detail__value">' + ui.esc(data.kodeSku) + ' - ' + ui.esc(data.namaBarang || '-') + '</span></div>' +
        '<div class="detail"><span class="detail__label">Qty Transfer</span><span class="detail__value">' + ui.formatNumber(data.qty) + ' unit</span></div>' +
        '<div class="detail"><span class="detail__label">Stok Asal Tersedia</span><span class="detail__value">' + ui.formatNumber(ui.num(data.sourceAktif)) + ' Aktif + ' + ui.formatNumber(ui.num(data.sourceKarantina)) + ' Karantina (Total ' + ui.formatNumber(data.sourceNow) + ')</span></div>' +
        '<div class="detail"><span class="detail__label">Stok Asal Setelah</span><span class="detail__value">' + ui.formatNumber(data.sourceAfter) + ' unit (total)</span></div>' +
        '<div class="detail"><span class="detail__label">Penambahan Stok Tujuan</span><span class="detail__value">+' + ui.formatNumber(data.qty) + ' unit (Stok Aktif)</span></div>' +
        '<div class="detail detail--full"><span class="detail__label">Surat Jalan</span><span class="detail__value">' + ui.esc(data.file.name) + ' - ' + ui.esc(WMS.file.formatSize(data.file.size)) + '</span></div>' +
      '</div>' +
      '<div class="confirm-panel confirm-panel--warning">' +
        ui.ICONS.alert +
        '<span>Arah transfer <strong>' + ui.esc(source) + ' -> ' + ui.esc(target) + '</strong> tidak dapat dibatalkan. Sistem akan memotong <strong>Stok Aktif dulu</strong>, lalu <strong>Stok Karantina</strong> bila perlu. Pastikan gudang asal dan tujuan sudah benar.</span>' +
      '</div>';

    ui.confirm({
      eyebrow: 'Inventory - Transfer',
      title: 'Konfirmasi Transfer',
      subtitle: 'Periksa arah perpindahan stok sebelum eksekusi.',
      body: body,
      confirmLabel: 'Eksekusi Transfer',
      cancelLabel: 'Periksa Kembali',
      busyLabel: 'Memproses dual-write...',
      onConfirm: async function () {
        var prepared = await WMS.file.prepare(data.file);
        var result = await WMS.api.request('TRANSFER_GUDANG', {
          targetWarehouse: data.targetWarehouse,
          kodeSku: data.kodeSku,
          qty: data.qty,
          pdfBase64: prepared.base64,
          pdfFileName: prepared.fileName
        }, { timeout: (WMS.config && WMS.config.UPLOAD_TIMEOUT) || 120000 });

        resetTransferForm();
        state.kartuLoaded = false;
        if (WMS.touch) WMS.touch('inventory');
        ui.toast(
          (result.idTransfer || 'Transfer') + ': ' + data.kodeSku + ' ' + ui.formatNumber(data.qty) +
          ' unit dari ' + source + ' ke ' + target + ' selesai.',
          'success',
          'Transfer berhasil'
        );
        loadStock({ silent: true });
        return true;
      }
    });
  }

  function submitTransfer(event) {
    event.preventDefault();
    if (state.transferSubmitting) return;
    var errorBox = panel.querySelector('#transfer-error');
    ui.showInlineError(errorBox, '');

    var targetSelect = panel.querySelector('#transfer-target');
    var skuInput = panel.querySelector('#transfer-sku');
    var qtyInput = panel.querySelector('#transfer-qty');
    var target = String((targetSelect && targetSelect.value) || '').trim().toUpperCase();
    var kodeSku = String((skuInput && skuInput.value) || '').trim().toUpperCase();
    var qty = ui.num(qtyInput && qtyInput.value);

    if (!target) {
      ui.showInlineError(errorBox, 'Gudang tujuan wajib dipilih.');
      return;
    }

    if (target === WMS.warehouseCode) {
      ui.showInlineError(errorBox, 'Gudang tujuan harus berbeda dari gudang asal.');
      return;
    }

    if (!kodeSku) {
      ui.showInlineError(errorBox, 'Kode SKU wajib diisi.');
      return;
    }

    var stock = findStock(kodeSku);

    if (!stock) {
      ui.showInlineError(errorBox, 'SKU ' + kodeSku + ' tidak ditemukan pada stok gudang asal.');
      return;
    }

    if (!(qty > 0)) {
      ui.showInlineError(errorBox, 'Qty transfer harus lebih besar dari 0.');
      return;
    }

    var availableAktif = ui.num(stock.Stok_Aktif);
    var availableKarantina = ui.num(stock.Stok_Karantina);
    var available = availableAktif + availableKarantina;

    if (qty > available) {
      ui.showInlineError(errorBox, 'Stok tidak mencukupi. Tersedia: ' + ui.formatNumber(availableAktif) + ' Aktif + ' + ui.formatNumber(availableKarantina) + ' Karantina (Total ' + ui.formatNumber(available) + ' unit).');
      return;
    }

    if (!transferFile) {
      ui.showInlineError(errorBox, 'Surat jalan PDF wajib diunggah.');
      return;
    }

    try {
      WMS.file.validate(transferFile);
    } catch (error) {
      ui.showInlineError(errorBox, error.message);
      return;
    }

    state.transferSubmitting = true;
    try {
      openTransferConfirm({
        targetWarehouse: target,
        kodeSku: kodeSku,
        namaBarang: String(stock.Nama_Barang || ''),
        qty: qty,
        sourceNow: available,
        sourceAktif: availableAktif,
        sourceKarantina: availableKarantina,
        sourceAfter: available - qty,
        targetNow: 0,
        file: transferFile
      });
    } finally {
      // Modal konfirmasi mengelola proses async sendiri; flag ini hanya mencegah double-open klik cepat.
      state.transferSubmitting = false;
    }
  }

  /* ------------------------------------------------------------------------
   * Sub-tab & mount
   * ---------------------------------------------------------------------- */

  function showSub(name) {
    state.sub = name;
    var forceFresh = WMS.consumeDirty && WMS.consumeDirty('inventory');

    panel.querySelectorAll('[data-sub]').forEach(function (button) {
      var active = button.getAttribute('data-sub') === name;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    panel.querySelectorAll('[data-subpanel]').forEach(function (section) {
      section.hidden = section.getAttribute('data-subpanel') !== name;
    });

    if (name === 'stock') {
      // SWR: saat kembali ke sub-tab yang sudah punya data, tampilkan data lama
      // dan perbarui diam-diam di latar belakang.
      if (forceFresh || !state.stockLoaded) loadStock({ silent: false });
      else loadStock({ silent: true });
    } else if (name === 'kartu') {
      if (forceFresh || !state.kartuLoaded) loadKartu({ silent: false });
      else loadKartu({ silent: true });
    } else if (name === 'transfer') {
      if (!state.stockLoaded) loadStock({ silent: true });
      updateTransferHint();
    }
  }

  function refreshCurrent() {
    if (WMS.master && WMS.master.invalidate) WMS.master.invalidate();
    if (WMS.consumeDirty) WMS.consumeDirty('inventory');
    if (state.sub === 'kartu') return loadKartu({ silent: false });
    return loadStock({ silent: false });
  }

  /**
   * Ringkasan singkat hasil rebuild untuk notifikasi UI.
   *
   * @param {*} result Respons INVENTORY_REBUILD.
   * @return {string} Ringkasan per gudang.
   */
  function rebuildSummary(result) {
    var items = Array.isArray(result) ? result : (result ? [result] : []);

    return items.map(function (item) {
      return ui.esc(String(item.warehouse || '')) + ': ' +
        ui.formatNumber(ui.num(item.jumlahSku)) + ' SKU';
    }).join(', ');
  }

  function confirmRebuildStock() {
    var warehouse = String(WMS.warehouseCode || '');

    ui.confirm({
      eyebrow: 'Inventory - Rekonsiliasi',
      title: 'Rekonsiliasi Stok',
      subtitle: warehouse + ' - rebuild dari log sumber',
      size: 'sm',
      body:
        '<div class="confirm-panel confirm-panel--warning">' +
          ui.ICONS.alert +
          '<span>Proses ini <strong>menimpa</strong> <code>Kartu_Stok</code> dan <code>Stok_Gudang</code> gudang ' +
          ui.esc(warehouse) + ' dari <code>Inbound_Log</code>, <code>Outbound_Log</code>, ' +
          '<code>Stock_Opname</code> yang disetujui, dan <code>Transfer_Gudang</code> selesai. ' +
          'Saldo dihitung ulang dari log sumber tanpa membuat tab backup.</span>' +
        '</div>',
      confirmLabel: 'Rebuild Sekarang',
      cancelLabel: 'Batal',
      confirmClass: 'btn--danger',
      busyLabel: 'Merekonsiliasi stok…',
      onConfirm: async function () {
        var result = await WMS.api.request('INVENTORY_REBUILD', {}, { timeout: 180000 });
        var summary = rebuildSummary(result);

        if (WMS.touch) WMS.touch('inventory');
        if (WMS.master && WMS.master.invalidate) WMS.master.invalidate();

        state.stockLoaded = false;
        state.kartuLoaded = false;
        await refreshCurrent();

        ui.toast(
          (summary ? summary + '. ' : '') + 'Saldo dihitung ulang dari log sumber.',
          'success',
          'Rekonsiliasi Stok'
        );
        return true;
      }
    });
  }

  function mount(root) {
    panel = root;
    root.innerHTML = template();
    refreshKartuMonthOptions();

    state.stockFilter = ui.filterTable({
      table: '#stock-table',
      search: '#stock-search',
      count: '#stock-count',
      countLabel: 'SKU',
      filters: [{ selector: '#stock-filter', attr: 'data-status' }],
      onFilter: function (criteria) {
        // Filter dari seluruh array, lalu render ulang dengan paginasi.
        state.stockCriteria = criteria;
        state.stockPage = 1;
        renderStock();
      }
    });

    state.kartuFilter = ui.filterTable({
      table: '#kartu-table',
      search: '#kartu-search',
      count: '#kartu-count',
      countLabel: 'mutasi',
      onFilter: function (criteria) {
        state.kartuCriteria = criteria;
        state.kartuPage = 1;
        renderKartu();
      }
    });

    root.querySelectorAll('[data-sub]').forEach(function (button) {
      button.addEventListener('click', function () {
        showSub(button.getAttribute('data-sub'));
      });
    });

    var stockPagination = root.querySelector('#stock-pagination');
    ui.bindPagination(stockPagination, {
      onPageChange: function (page) { state.stockPage = page; renderStock(); },
      onPageSizeChange: function (size) { state.stockPageSize = size; state.stockPage = 1; renderStock(); }
    });
    var stockBody = root.querySelector('#stock-body');
    if (stockBody) {
      stockBody.addEventListener('click', function (event) {
        var trigger = event.target.closest ? event.target.closest('[data-kartu-sku]') : null;
        if (!trigger) return;
        openKartuForSku(trigger.getAttribute('data-kartu-sku'));
      });
    }

    var kartuPagination = root.querySelector('#kartu-pagination');
    ui.bindPagination(kartuPagination, {
      onPageChange: function (page) { state.kartuPage = page; renderKartu(); },
      onPageSizeChange: function (size) { state.kartuPageSize = size; state.kartuPage = 1; renderKartu(); }
    });

    var refreshButton = root.querySelector('[data-action="refresh"]');
    if (refreshButton) refreshButton.addEventListener('click', refreshCurrent);

    var rebuildButton = root.querySelector('[data-action="rebuild-stock"]');
    if (rebuildButton) rebuildButton.addEventListener('click', confirmRebuildStock);

    var kartuSelect = root.querySelector('#kartu-sku');
    if (kartuSelect) {
      kartuSelect.addEventListener('change', function () {
        state.kartuPage = 1;
        loadKartu({ silent: false });
      });
    }

    var kartuTypeFilter = root.querySelector('#kartu-type-filter');
    if (kartuTypeFilter) {
      kartuTypeFilter.addEventListener('change', function () {
        state.kartuType = String(kartuTypeFilter.value || '').toUpperCase();
        state.kartuPage = 1;
        renderKartu();
      });
    }

    var kartuMonthFilter = root.querySelector('#kartu-month-filter');
    if (kartuMonthFilter) {
      kartuMonthFilter.addEventListener('change', function () {
        state.kartuMonth = String(kartuMonthFilter.value || '');
        state.kartuPage = 1;
        loadKartu({ silent: true });
      });
    }

    var kartuDari = root.querySelector('#kartu-dari');
    if (kartuDari) {
      kartuDari.addEventListener('change', function () {
        state.kartuDari = String(kartuDari.value || '').trim();
        state.kartuPage = 1;
        loadKartu({ silent: true });
      });
    }
    var kartuSampai = root.querySelector('#kartu-sampai');
    if (kartuSampai) {
      kartuSampai.addEventListener('change', function () {
        state.kartuSampai = String(kartuSampai.value || '').trim();
        state.kartuPage = 1;
        loadKartu({ silent: true });
      });
    }

    var skuInput = root.querySelector('#transfer-sku');
    if (skuInput) {
      skuInput.addEventListener('input', function () {
        skuInput.value = skuInput.value.toUpperCase();
        updateTransferHint();
      });
    }

    var transferForm = root.querySelector('#transfer-form');
    if (transferForm) transferForm.addEventListener('submit', submitTransfer);
    var resetButton = root.querySelector('[data-transfer-reset]');
    if (resetButton) resetButton.addEventListener('click', resetTransferForm);

    bindTransferFile();

    return loadStock({ silent: false });
  }

  WMS.registerModule({
    id: 'inventory',
    label: 'Inventory & Transfer',
    eyebrow: 'Modul 3 - Persediaan',
    title: 'Inventory & Transfer',
    mount: mount,
    refresh: function () {
      if (WMS.consumeDirty) WMS.consumeDirty('inventory');
      if (state.sub === 'kartu') return loadKartu({ silent: true });
      return loadStock({ silent: true });
    },
    refreshAllData: async function () {
      await Promise.all([
        loadStock({ silent: true }),
        loadKartu({ silent: true })
      ]);
    }
  });
})(window);
