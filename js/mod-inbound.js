/**
 * mod-inbound.js — Modul 1 Inbound
 * Sumber data: seluruh Inbound_Log (PENDING_PUTAWAY & PUTAWAY_COMPLETED).
 */

(function (global) {
  'use strict';

  var WMS = global.WMS;
  if (!WMS || !WMS.registerModule) return;

  var ui = WMS.ui;
  var COLSPAN = 9;
  var state = { items: [], loaded: false, page: 1, pageSize: (ui.DEFAULT_PAGE_SIZE || 10) };
  var panel = null;
  var loadGen = 0;
  var activeStatusTab = 'PENDING_PUTAWAY';
  var activeQcFilter = '';
  var dateFrom = (ui.monthStartIsoWita && ui.monthStartIsoWita()) || (ui.todayIso ? (ui.currentMonthWita ? ui.currentMonthWita() + '-01' : '') : '');
  var dateTo = (ui.todayIsoWita && ui.todayIsoWita()) || (ui.todayIso && ui.todayIso()) || '';
  var searchQuery = '';

  function inboundMonthDate(item) {
    return item && item.Tanggal;
  }

  // Semua status selain PUTAWAY_COMPLETED selalu tampil lintas bulan agar
  // antrean putaway yang belum selesai tidak hilang saat mengganti bulan.
  function isAlwaysVisibleInbound(item) {
    return !isCompletedInbound(item);
  }

  function parseDateOnlyLocal(value) {
    var m = String(value == null ? '' : value).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? (m[1] + '-' + m[2] + '-' + m[3]) : '';
  }

  function monthFilteredItems() {
    if (!dateFrom && !dateTo) return (state.items || []).slice();
    return (state.items || []).filter(function (item) {
      if (isAlwaysVisibleInbound(item)) return true;
      var tgl = parseDateOnlyLocal(inboundMonthDate(item));
      if (!tgl) return false;
      if (dateFrom && tgl < dateFrom) return false;
      if (dateTo && tgl > dateTo) return false;
      return true;
    });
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
      list.push({ Tanggal: value, Tanggal_Order: value, tanggal: value, Last_Update: value });
    }
    return list;
  }

  function refreshMonthOptions() { /* month dropdown dihapus; rentang kalender digunakan */ }

  /**
   * Normalisasi status Inbound_Log. "PENDING" adalah alias historis untuk
   * PENDING_PUTAWAY (baris rencana dari approval pengajuan) sehingga tetap
   * tampil dan bisa diproses walau status tersimpan belum dinormalisasi.
   *
   * @param {*} value Nilai Status_Inbound.
   * @return {string} Status kanonik (uppercase).
   */
  function normalizeInboundStatus(value) {
    var status = String(value || '').trim().toUpperCase();
    return status === 'PENDING' ? 'PENDING_PUTAWAY' : status;
  }

  /**
   * True bila status Putaway Completed — spesifikasi kontrak:
   * String(item.Status_Inbound || '').trim().toUpperCase() === 'PUTAWAY_COMPLETED'.
   *
   * @param {*} item Item Inbound_Log.
   * @return {boolean} True bila status Putaway Completed.
   */
  function isCompletedInbound(item) {
    return String((item && item.Status_Inbound) || '').trim().toUpperCase() === 'PUTAWAY_COMPLETED';
  }

  /**
   * Angka pada tag supplier di Keterangan (mis. [LEBIH_SUPPLIER:3]).
   *
   * @param {*} text Nilai Keterangan.
   * @param {string} tagName Nama tag.
   * @return {number} Qty pada tag, atau 0 bila tidak ada.
   */
  function parseSupplierTagQty(text, tagName) {
    var wanted = String(tagName || '').trim();
    if (!wanted) return 0;
    var match = String(text || '').match(new RegExp(wanted + '(?:\\s*[:=]\\s*(\\d+(?:[.,]\\d+)?))?', 'i'));
    if (!match || !match[1]) return 0;
    return ui.num(match[1]);
  }

  /**
   * Ringkasan selisih PO dan rincian karantina satu baris inbound.
   * Dipakai untuk badge tabel maupun indikator modal.
   *
   * @param {Object} item Item Inbound_Log.
   * @return {{qtyRcv: number, qtyQcPass: number, qtyKarantina: number, rijek: number, lebih: number, kurang: number}}
   */
  function inboundDeltaSummary(item) {
    var data = item || {};
    var qtyRcv = ui.num(data.Qty_RCV);
    var qtyQcPass = ui.num(data.Qty_QC_Pass);
    var qtyKarantina = ui.num(data.Qty_Karantina);
    var qtyBasis = qtyRcv > 0 ? qtyRcv : (qtyQcPass + qtyKarantina);
    var taggedOver = Math.max(
      parseSupplierTagQty(data.Keterangan, 'LEBIH_SUPPLIER'),
      parseSupplierTagQty(data.Keterangan, 'OVER_SUPPLIER')
    );
    var diffOver = Math.max(0, (qtyQcPass + qtyKarantina) - qtyBasis);
    var lebih = Math.min(qtyKarantina, Math.max(taggedOver, diffOver));
    var rijek = Math.max(0, qtyKarantina - lebih);
    var taggedKurang = parseSupplierTagQty(data.Keterangan, 'KURANG_SUPPLIER');
    var diffKurang = Math.max(0, qtyBasis - (qtyQcPass + qtyKarantina));
    var kurang = Math.max(taggedKurang, diffKurang);

    return {
      qtyRcv: qtyRcv,
      qtyQcPass: qtyQcPass,
      qtyKarantina: qtyKarantina,
      rijek: rijek,
      lebih: lebih,
      kurang: kurang
    };
  }

  function template() {
    return '' +
      '<div class="module-head">' +
        '<div>' +
        '</div>' +
        '<div class="module-head__actions">' +
          '<button type="button" class="btn btn--ghost btn--sm" data-action="refresh">' + ui.ICONS.refresh + ' Muat Ulang</button>' +
          '<button type="button" class="btn btn--secondary btn--sm" data-action="sync-putaway">' + ui.ICONS.refresh + ' Sync Putaway AppSheet</button>' +
        '</div>' +
      '</div>' +

      '<div class="stat-grid">' +
        '<article class="stat-card stat-card--accent">' +
          '<span class="stat-card__label">Menunggu Putaway</span>' +
          '<strong class="stat-card__value" data-stat="pending">—</strong>' +
          '<span class="stat-card__meta">Transaksi PENDING_PUTAWAY</span>' +
        '</article>' +
        '<article class="stat-card">' +
          '<span class="stat-card__label">Total QC Pass</span>' +
          '<strong class="stat-card__value" data-stat="qc">—</strong>' +
          '<span class="stat-card__meta">Unit siap masuk stok aktif</span>' +
        '</article>' +
        '<article class="stat-card">' +
          '<span class="stat-card__label">Total Karantina</span>' +
          '<strong class="stat-card__value" data-stat="karantina">—</strong>' +
          '<span class="stat-card__meta">Unit reject menunggu keputusan</span>' +
        '</article>' +
        '<article class="stat-card">' +
          '<span class="stat-card__label">Supplier</span>' +
          '<strong class="stat-card__value" data-stat="supplier">—</strong>' +
          '<span class="stat-card__meta">Pemasok pada antrean ini</span>' +
        '</article>' +
      '</div>' +

      '<div class="card">' +
        '<div class="card__head">' +
          '<div>' +
            '<h3>Antrean Penerimaan</h3>' +
            '<p>Pilih transaksi lalu tentukan lokasi rak tujuan.</p>' +
          '</div>' +
          '<div class="btn-row">' +
            '<span class="pill" id="inbound-count">0 transaksi</span>' +
          '</div>' +
        '</div>' +
        '<div class="toolbar toolbar--inline">' +
          ui.searchField('inbound-search', 'Cari ID, PO, supplier, SKU…') +
          '<div class="status-tabs" role="tablist" aria-label="Filter status inbound">' +
            '<button type="button" class="status-tabs__tab is-active" role="tab" aria-selected="true" data-status="PENDING_PUTAWAY">Pending Putaway <span class="tab-badge tab-badge--task" data-tab-count="pending">0</span></button>' +
            '<button type="button" class="status-tabs__tab" role="tab" aria-selected="false" data-status="PUTAWAY_COMPLETED">Putaway Completed <span class="tab-badge" data-tab-count="completed">0</span></button>' +
            '<button type="button" class="status-tabs__tab" role="tab" aria-selected="false" data-status="">Semua <span class="tab-badge" data-tab-count="all">0</span></button>' +
          '</div>' +
          '<select id="inbound-qc-filter" class="select select--sm" aria-label="Filter kondisi QC">' +
            '<option value="">Semua kondisi QC</option>' +
            '<option value="karantina">Ada karantina</option>' +
            '<option value="lolos">Tanpa karantina</option>' +
          '</select>' +
          '<div class="date-range-group">' +
            '<label class="date-range-field"><span class="date-range-field__label">Dari</span><input type="date" id="inbound-date-from" class="input input--sm" aria-label="Dari Tanggal inbound" title="Dari Tanggal"></label>' +
            '<label class="date-range-field"><span class="date-range-field__label">Sampai</span><input type="date" id="inbound-date-to" class="input input--sm" aria-label="Sampai Tanggal inbound" title="Sampai Tanggal"></label>' +
            '<button type="button" id="inbound-date-reset" class="btn btn--ghost btn--sm">Semua</button>' +
          '</div>' +
        '</div>' +
        '<div class="table-wrap">' +
          '<table class="data-table data-table--compact" id="inbound-table">' +
            '<thead><tr>' +
              '<th>ID Inbound</th>' +
              '<th>No PO / Supplier</th>' +
              '<th>Barang</th>' +
              '<th class="num">Qty RCV</th>' +
              '<th class="num">QC Pass</th>' +
              '<th class="num">Karantina</th>' +
              '<th>Lokasi Rak</th>' +
              '<th>Status</th>' +
              '<th class="actions-cell">Aksi</th>' +
            '</tr></thead>' +
            '<tbody id="inbound-body">' +
              ui.tableLoadingRow(COLSPAN, 5) +
            '</tbody>' +
          '</table>' +
        '</div>' +
        '<div id="inbound-pagination" class="table-pagination" style="margin-top:10px;"></div>' +

      '</div>';
  }

  function setStats() {
    if (!panel) return;
    var pending = monthFilteredItems().filter(function (item) {
      return normalizeInboundStatus(item.Status_Inbound) === 'PENDING_PUTAWAY';
    });
    var qc = 0;
    var karantina = 0;
    var suppliers = {};
    pending.forEach(function (item) {
      qc += ui.num(item.Qty_QC_Pass);
      karantina += ui.num(item.Qty_Karantina);
      var supplier = String(item.Supplier || '').trim();
      if (supplier) suppliers[supplier.toLowerCase()] = true;
    });

    var values = {
      pending: pending.length,
      qc: ui.formatNumber(qc),
      karantina: ui.formatNumber(karantina),
      supplier: Object.keys(suppliers).length
    };

    Object.keys(values).forEach(function (key) {
      var el = panel.querySelector('[data-stat="' + key + '"]');
      if (el) el.textContent = values[key];
    });
  }

  function updateStatusTabs() {
    if (!panel) return;
    var visibleItems = monthFilteredItems();
    var counts = { pending: 0, completed: 0, all: visibleItems.length };
    visibleItems.forEach(function (item) {
      var status = normalizeInboundStatus(item.Status_Inbound);
      if (status === 'PENDING_PUTAWAY') counts.pending++;
      else if (isCompletedInbound(item)) counts.completed++;
    });
    Object.keys(counts).forEach(function (key) {
      var badge = panel.querySelector('[data-tab-count="' + key + '"]');
      if (badge) { badge.textContent = counts[key]; badge.classList.toggle('tab-badge--zero', counts[key] === 0); }
    });
  }

  function getFilteredData() {
    var status = String(activeStatusTab || '').trim().toUpperCase();
    var qc = String(activeQcFilter || '').trim().toLowerCase();
    var query = String(searchQuery || '').trim().toLowerCase();
    return monthFilteredItems().filter(function (item) {
      var itemStatus = normalizeInboundStatus(item.Status_Inbound);
      var isReceived = itemStatus === 'RECEIVED';
      var itemQc = (ui.num(item.Qty_Karantina) > 0 || isReceived) ? 'karantina' : 'lolos';
      var text = [item.ID_Inbound, item.No_PO_SJ, item.Supplier, item.Kode_SKU, item.Nama_Barang, item.Lokasi_Rak, item.Keterangan, itemStatus].join(' ').toLowerCase();
      // Filter tab "Putaway Completed" memakai spesifikasi kontrak langsung
      // dari Status_Inbound, bukan via normalizeInboundStatus.
      var statusMatch = status === 'PUTAWAY_COMPLETED'
        ? isCompletedInbound(item)
        : (!status || itemStatus === status);
      return statusMatch && (!qc || itemQc === qc) && (!query || text.indexOf(query) !== -1);
    });
  }

  /**
   * Bentuk satu baris <tr> Inbound_Log. Field kosong/null tidak boleh
   * merusak baris lain: setiap sel pakai fallback default, dan satu baris
   * yang gagal dibangun menjadi baris ganti dengan 9 sel kosong (aligned
   * dengan 9 header).
   *
   * @param {*} item Item Inbound_Log.
   * @return {string} HTML satu baris <tr>.
   */
  function buildInboundRow(item) {
    try {
      var data = item || {};
      var safeString = function (value) {
        try { return value == null ? '' : String(value); } catch (ignore) { return ''; }
      };
      var safeNum = function (value) {
        try { return ui.num(value); } catch (ignore) { return 0; }
      };
      var safeEsc = function (value) {
        try { return ui.esc(value == null ? '' : value); } catch (ignore) { return ''; }
      };
      var idText = safeString(data.ID_Inbound);
      var status = '';
      try { status = normalizeInboundStatus(data.Status_Inbound); } catch (ignore) { status = ''; }
      var karantina = safeNum(data.Qty_Karantina);
      var isPending = status === 'PENDING_PUTAWAY';
      var isReceived = status === 'RECEIVED';
      var isCancelled = status === 'CANCELLED' || status === 'CANCELED' || status === 'BATAL';
      var isCompleted = false;
      try { isCompleted = isCompletedInbound(data); } catch (ignore) { isCompleted = false; }
      var deltaSummary = null;
      try { deltaSummary = inboundDeltaSummary(data); } catch (ignore) { deltaSummary = null; }
      var tanggalText = '';
      try { tanggalText = ui.formatDate(data.Tanggal) || ''; } catch (ignore) { tanggalText = ''; }
      var poText = safeString(data.No_PO_SJ);
      var supplierText = safeString(data.Supplier);
      var skuText = safeString(data.Kode_SKU);
      var nameText = safeString(data.Nama_Barang);
      var rakText = safeString(data.Lokasi_Rak);
      var qtyRcv = safeNum(data.Qty_RCV);
      var qtyQcPass = safeNum(data.Qty_QC_Pass);
      var search = [idText, poText, supplierText, skuText, nameText, rakText, status].join(' ').toLowerCase();
      var action = (isPending || isReceived)
        ? '<button type="button" class="btn btn--primary btn--sm" data-putaway="' + safeEsc(idText) + '">' +
            (isReceived ? 'QC &amp; Putaway' : 'Alokasikan Rak') +
          '</button>'
        : (isCompleted ? '<span class="muted" style="font-size:11.5px">Selesai</span>'
          : (isCancelled ? '<span class="muted" style="font-size:11.5px">Dibatalkan</span>'
          : '<span class="muted">-</span>'));

      var cellStack = function (primary, secondary) {
        try { return ui.cellStack(primary == null ? '' : primary, secondary == null ? '' : secondary); }
        catch (ignore) { return safeEsc(primary) + (secondary ? '<br><small>' + safeEsc(secondary) + '</small>' : ''); }
      };
      var formatQty = function (value) {
        try { return ui.formatQty(value); } catch (ignore) { return String(safeNum(value)); }
      };
      var statusBadges = [];
      if (isReceived) statusBadges.push('Area QC / Belum Putaway');
      if (isCancelled) statusBadges.push('Pengajuan/PO dibatalkan');
      if (isCompleted && deltaSummary) {
        if (deltaSummary.rijek > 0) statusBadges.push('Rijek: ' + formatQty(deltaSummary.rijek));
        if (deltaSummary.lebih > 0) statusBadges.push('Lebih Supplier: ' + formatQty(deltaSummary.lebih));
        if (deltaSummary.kurang > 0) statusBadges.push('Kurang PO: ' + formatQty(deltaSummary.kurang));
      }
      var badge = '';
      try { badge = isCancelled ? '<span class="badge badge--danger">Dibatalkan</span>' : ui.badge(status); } catch (ignore) { badge = safeEsc(isCancelled ? 'Dibatalkan' : (status || '-')); }
      var statusCell = badge + (statusBadges.length
        ? '<div class="muted" style="font-size:10.5px;line-height:1.35;margin-top:3px">' +
            statusBadges.map(function (text) { return safeEsc(text); }).join('<br>') +
          '</div>'
        : '');
      var pdf = '';
      try { pdf = ui.pdfLink(data.Link_PDF); } catch (ignore) { pdf = ''; }

      return '<tr data-row data-inbound-id="' + safeEsc(idText) + '" data-status="' + safeEsc(status) + '" data-qc="' +
        ((karantina > 0 || isReceived) ? 'karantina' : 'lolos') + '" data-search="' + safeEsc(search) + '">' +
        '<td>' + cellStack(idText || '—', tanggalText) + '</td>' +
        '<td>' + cellStack(poText || '—', supplierText) + '</td>' +
        '<td>' + cellStack(skuText, nameText) + '</td>' +
        '<td class="num">' + formatQty(qtyRcv) + '</td>' +
        '<td class="num num--pos">' + formatQty(qtyQcPass) + '</td>' +
        '<td class="num ' + (karantina > 0 ? 'num--neg' : '') + '">' + formatQty(karantina) + '</td>' +
        '<td><span class="badge badge--muted">' + safeEsc(rakText || '-') + '</span></td>' +
        '<td>' + statusCell + '</td>' +
        '<td class="actions-cell">' +
          '<div class="table-actions">' +
            pdf +
            action +
          '</div>' +
        '</td>' +
      '</tr>';
    } catch (error) {
      return '<tr data-row data-inbound-id="" data-status="OTHER" data-qc="lolos" data-search="">' +
        '<td></td><td></td><td></td><td class="num"></td><td class="num num--pos"></td><td class="num"></td>' +
        '<td></td><td></td><td class="actions-cell"><div class="table-actions"><span class="muted">—</span></div></td>' +
      '</tr>';
    }
  }

  function renderRows() {
    updateStatusTabs();
    setStats();
    var tbody = panel && panel.querySelector('#inbound-body');
    if (!tbody) return;
    var paginationEl = panel.querySelector('#inbound-pagination');

    if (!state.items.length) {
      tbody.innerHTML = ui.tableEmptyRow(COLSPAN, 'Antrean putaway kosong', 'Semua penerimaan sudah difinalisasi atau belum ada data QC masuk.');
      var emptyCount = panel.querySelector('#inbound-count');
      if (emptyCount) emptyCount.textContent = '0 transaksi';
      ui.renderPagination(paginationEl, { total: 0, page: 1, pageSize: state.pageSize, totalPages: 1, start: 0, end: 0 }, { label: 'transaksi' });
      return;
    }

    var filteredRows = getFilteredData();
    var meta = ui.paginate(filteredRows, state.page, state.pageSize);
    state.page = meta.page;
    state.pageSize = meta.pageSize;
    tbody.innerHTML = meta.items.map(buildInboundRow).join('') +
      '<tr class="table-state" data-empty-row hidden><td colspan="' + COLSPAN + '">' +
        ui.emptyState('Tidak ada hasil', 'Ubah kata kunci pencarian atau filter status.') +
      '</td></tr>';
    var emptyRow = tbody.querySelector('[data-empty-row]');
    if (emptyRow) emptyRow.hidden = filteredRows.length > 0;
    var count = panel.querySelector('#inbound-count');
    if (count) count.textContent = filteredRows.length + ' transaksi';
    ui.renderPagination(paginationEl, meta, { label: 'transaksi' });
  }

  function renderError(error) {
    var tbody = panel && panel.querySelector('#inbound-body');
    if (!tbody) return;
    tbody.innerHTML = ui.tableErrorRow(COLSPAN, error && error.message);
    ui.bindRetry(tbody, function () { load({ silent: false }); });
  }

  async function load(options) {
    var gen = ++loadGen;
    var opts = options || {};
    var tbody = panel && panel.querySelector('#inbound-body');
    var fromEl = panel && panel.querySelector('#inbound-date-from');
    var toEl = panel && panel.querySelector('#inbound-date-to');
    if (fromEl && !fromEl.value && dateFrom) fromEl.value = dateFrom;
    if (toEl && !toEl.value && dateTo) toEl.value = dateTo;
    dateFrom = fromEl ? String(fromEl.value || '').trim() : dateFrom;
    dateTo = toEl ? String(toEl.value || '').trim() : dateTo;

    if (!opts.silent && !state.loaded && tbody) tbody.innerHTML = ui.tableLoadingRow(COLSPAN, 5);

    try {
      var params = {};
      if (dateFrom) params.dari = dateFrom;
      if (dateTo) params.sampai = dateTo;
      var data = await WMS.api.request('INBOUND_LIST', params);
      if (gen !== loadGen) return;
      state.items = data && Array.isArray(data.items) ? data.items : [];
      state.loaded = true;
      // Silent refresh mempertahankan halaman saat ini (di-clamp saat render).
      if (!opts.silent) state.page = 1;
      refreshMonthOptions();
      renderRows();
    } catch (error) {
      if (gen !== loadGen) return;
      if (WMS.api.isAuthError(error)) return;
      if (opts.silent && state.loaded) {
        ui.toast((error && error.message) || 'Gagal memuat antrean inbound.', 'danger');
        return;
      }
      renderError(error);
    }
  }

  function findItem(id) {
    return state.items.find(function (item) {
      return String(item.ID_Inbound) === String(id);
    }) || null;
  }

  function openPutaway(item) {
    if (!item) return;

    var qtyRcv = ui.num(item.Qty_RCV);
    var qtyKarantinaLama = ui.num(item.Qty_Karantina);
    var qtyQcLama = ui.num(item.Qty_QC_Pass);
    var defaultQcPass = qtyQcLama > 0 ? qtyQcLama : Math.max(0, qtyRcv - qtyKarantinaLama);
    var defaultRijek = qtyKarantinaLama;
    var defaultLebih = 0;
    var status = normalizeInboundStatus(item.Status_Inbound);
    var isReceived = status === 'RECEIVED';

    var detail =
      '<div class="detail-grid">' +
        '<div class="detail"><span class="detail__label">ID Inbound</span><span class="detail__value">' + ui.esc(item.ID_Inbound) + '</span></div>' +
        '<div class="detail"><span class="detail__label">No PO / Surat Jalan</span><span class="detail__value">' + ui.esc(item.No_PO_SJ || '—') + '</span></div>' +
        '<div class="detail"><span class="detail__label">Supplier</span><span class="detail__value">' + ui.esc(item.Supplier || '—') + '</span></div>' +
        '<div class="detail"><span class="detail__label">Tanggal</span><span class="detail__value">' + ui.esc(ui.formatDateTime(item.Tanggal)) + '</span></div>' +
        '<div class="detail detail--full"><span class="detail__label">Barang</span><span class="detail__value">' + ui.esc(item.Kode_SKU || '—') + ' · ' + ui.esc(item.Nama_Barang || '') + '</span></div>' +
        '<div class="detail"><span class="detail__label">Qty PO / RCV</span><span class="detail__value">' + ui.formatQty(qtyRcv) + '</span></div>' +
        '<div class="detail"><span class="detail__label">Status</span><span class="detail__value">' + ui.esc(isReceived ? 'Area QC / Belum Putaway' : status) + '</span></div>' +
        '<div class="detail detail--full"><span class="detail__label">Dokumen</span><span class="detail__value">' + ui.pdfLink(item.Link_PDF) + '</span></div>' +
      '</div>';

    var body =
      detail +
      '<form id="putaway-form" novalidate>' +
        '<div class="form-grid">' +
          '<div class="field">' +
            '<label for="putaway-qc">Qty Lolos QC → Stok Aktif</label>' +
            '<input class="input" id="putaway-qc" type="number" min="0" step="1" value="' + ui.esc(String(defaultQcPass)) + '">' +
            '<p class="field-hint">Unit yang lolos QC dan siap masuk rak.</p>' +
          '</div>' +
          '<div class="field">' +
            '<label for="putaway-rijek">Qty Rijek / Rusak → Karantina</label>' +
            '<input class="input" id="putaway-rijek" type="number" min="0" step="1" value="' + ui.esc(String(defaultRijek)) + '">' +
            '<p class="field-hint">Unit rusak yang tetap ditahan di karantina.</p>' +
          '</div>' +
          '<div class="field">' +
            '<label for="putaway-lebih">Qty Lebih dari Supplier → Karantina</label>' +
            '<input class="input" id="putaway-lebih" type="number" min="0" step="1" value="' + ui.esc(String(defaultLebih)) + '">' +
            '<p class="field-hint">Kelebihan kirim tidak dicampur ke Stok Aktif.</p>' +
          '</div>' +
        '</div>' +
        '<div id="putaway-po-summary" role="status" aria-live="polite" style="margin:2px 0 12px;padding:10px 12px;border-radius:10px;background:#f1f5f9;font-size:13px;font-weight:600;">' +
          'Sesuai PO' +
        '</div>' +
        '<div class="field">' +
          '<label for="putaway-rak">Lokasi Rak <span class="req">*</span></label>' +
          '<input class="input" id="putaway-rak" name="lokasiRak" type="text" placeholder="Contoh: RAK-A-03" maxlength="40" required autocomplete="off">' +
          '<p class="field-hint">Gunakan kode rak fisik yang berlaku di gudang. Lokasi ini tersimpan pada baris stok SKU.</p>' +
        '</div>' +
        '<div class="field">' +
          '<label for="putaway-keterangan">Catatan QC (Opsional)</label>' +
          '<input class="input" id="putaway-keterangan" type="text" maxlength="200" placeholder="Mis. 2 unit penyok, 1 unit lebih kirim" autocomplete="off">' +
        '</div>' +
        '<div class="field">' +
          '<label for="putaway-file">Lampiran Bukti / Surat Jalan PDF (Opsional)</label>' +
          '<input class="input" id="putaway-file" type="file" accept="application/pdf,.pdf">' +
          '<p class="field-hint">PDF maksimal 5 MB. Kosongkan jika tidak ada lampiran.</p>' +
        '</div>' +
        '<div class="form-alert" id="putaway-error" hidden role="alert"></div>' +
        '<div class="confirm-panel" id="putaway-confirm" style="margin-top:14px">' +
          ui.ICONS.info +
          '<span>Setelah diposting, <strong>' + ui.formatQty(defaultQcPass) + ' unit</strong> masuk ke <strong>Stok_Aktif</strong> dan transaksi berubah menjadi <strong>PUTAWAY_COMPLETED</strong>.</span>' +
        '</div>' +
      '</form>';

    var ref = ui.openModal({
      eyebrow: 'Inbound · QC Pass & Putaway',
      title: 'Alokasikan Lokasi Rak',
      subtitle: item.ID_Inbound + ' · ' + (item.No_PO_SJ || 'Tanpa PO'),
      size: 'lg',
      body: body,
      footer:
        '<button type="button" class="btn btn--ghost" data-modal-close>Batal</button>' +
        '<button type="submit" class="btn btn--primary" form="putaway-form" data-submit>Posting Putaway</button>',
      onMount: function (modal, close) {
        var form = modal.querySelector('#putaway-form');
        var input = modal.querySelector('#putaway-rak');
        var inputQc = modal.querySelector('#putaway-qc');
        var inputRijek = modal.querySelector('#putaway-rijek');
        var inputLebih = modal.querySelector('#putaway-lebih');
        var inputKeterangan = modal.querySelector('#putaway-keterangan');
        var summaryBox = modal.querySelector('#putaway-po-summary');
        var confirmPanel = modal.querySelector('#putaway-confirm');
        var errorBox = modal.querySelector('#putaway-error');
        var submit = modal.querySelector('[data-submit]');
        var fileInput = modal.querySelector('#putaway-file');

        var readQty = function (element) {
          var value = Number(element && element.value);
          return isFinite(value) && value > 0 ? Math.round(value) : 0;
        };

        var updateSummary = function () {
          var qc = readQty(inputQc);
          var rijek = readQty(inputRijek);
          var lebih = readQty(inputLebih);
          var total = qc + rijek + lebih;
          var text = '';
          var background = '#f1f5f9';
          var color = '#334155';

          if (total === qtyRcv) {
            text = 'Sesuai PO';
          } else if (total < qtyRcv) {
            text = 'Kurang dari PO: -' + ui.formatNumber(qtyRcv - total) + ' unit (tidak masuk stok)';
            background = '#fffbeb';
            color = '#92400e';
          } else {
            text = 'Lebih dari PO: +' + ui.formatNumber(total - qtyRcv) + ' unit';
            background = '#eff6ff';
            color = '#1d4ed8';
          }

          if (summaryBox) {
            summaryBox.textContent = text;
            summaryBox.style.background = background;
            summaryBox.style.color = color;
          }

          if (confirmPanel) {
            confirmPanel.innerHTML = ui.ICONS.info +
              '<span>Setelah diposting, <strong>' + ui.formatNumber(qc) + ' unit</strong> masuk ke <strong>Stok_Aktif</strong>' +
              (rijek + lebih > 0
                ? ', <strong>' + ui.formatNumber(rijek + lebih) + ' unit</strong> ditahan di <strong>Stok_Karantina</strong>'
                : '') +
              ', dan transaksi berubah menjadi <strong>PUTAWAY_COMPLETED</strong>.</span>';
          }
        };

        [inputQc, inputRijek, inputLebih].forEach(function (element) {
          if (element) element.addEventListener('input', updateSummary);
        });
        updateSummary();

        form.addEventListener('submit', async function (event) {
          event.preventDefault();
          ui.showInlineError(errorBox, '');

          var lokasi = String(input.value || '').trim();
          var qtyQcPass = readQty(inputQc);
          var qtyRijek = readQty(inputRijek);
          var qtyLebihSupplier = readQty(inputLebih);
          var keterangan = String(inputKeterangan && inputKeterangan.value || '').trim();

          if (lokasi.length < 2) {
            ui.showInlineError(errorBox, 'Lokasi rak wajib diisi minimal 2 karakter.');
            input.focus();
            return;
          }

          ui.setBusy(submit, true, 'Memposting…');

          try {
            var file = fileInput.files && fileInput.files[0];
            var prepared = file ? await WMS.file.prepare(file) : null;
            var result = await WMS.api.request('INBOUND_PUTAWAY', {
              idInbound: item.ID_Inbound,
              lokasiRak: lokasi,
              qtyQcPass: qtyQcPass,
              qtyRijek: qtyRijek,
              qtyLebihSupplier: qtyLebihSupplier,
              keterangan: keterangan,
              fileBase64: prepared ? prepared.base64 : '',
              fileName: prepared ? prepared.fileName : ''
            });
            if (WMS.touch) WMS.touch('inventory');
            if (WMS.master && WMS.master.invalidate) WMS.master.invalidate();

            close('saved');
            ui.toast(
              'Saldo aktif ' + (result.kodeSku || item.Kode_SKU) + ' menjadi ' + ui.formatNumber(ui.num(result.saldoAkhir)) + ' unit di ' + lokasi + '.',
              'success',
              'Putaway ' + item.ID_Inbound + ' selesai'
            );
            await load({ silent: true });
          } catch (error) {
            if (WMS.api.isAuthError(error)) {
              close('auth');
              return;
            }
            ui.setBusy(submit, false);
            ui.showInlineError(errorBox, (error && error.message) || 'Putaway gagal diproses.');
          } finally { ui.setBusy(submit, false); }
        });
      }
    });

    if (ref) {
      var input = ref.element.querySelector('#putaway-rak');
      if (input) {
        input.addEventListener('input', function () {
          input.value = input.value.toUpperCase();
        });
      }
    }
  }

  function mount(root) {
    panel = root;
    root.innerHTML = template();
    refreshMonthOptions();

    root.addEventListener('click', function (event) {
      var tab = event.target.closest ? event.target.closest('.status-tabs [data-status]') : null;
      if (!tab || !root.contains(tab)) return;
      activeStatusTab = String(tab.getAttribute('data-status') || '').trim().toUpperCase();
      state.page = 1;
      root.querySelectorAll('.status-tabs [data-status]').forEach(function (candidate) {
        var selected = candidate === tab;
        candidate.classList.toggle('is-active', selected);
        candidate.setAttribute('aria-selected', selected ? 'true' : 'false');
      });
      renderRows();
    });
    var searchInput = root.querySelector('#inbound-search');
    if (searchInput) searchInput.addEventListener('input', ui.debounce(function () {
      searchQuery = searchInput.value || '';
      state.page = 1;
      renderRows();
    }, 300));
    var qcFilter = root.querySelector('#inbound-qc-filter');
    if (qcFilter) qcFilter.addEventListener('change', function () {
      activeQcFilter = qcFilter.value || '';
      state.page = 1;
      renderRows();
    });
    var fromInput = root.querySelector('#inbound-date-from');
    var toInput = root.querySelector('#inbound-date-to');
    if (fromInput) { fromInput.value = dateFrom; fromInput.addEventListener('change', function () { dateFrom = String(fromInput.value || '').trim(); state.page = 1; load({ silent: true }); }); }
    if (toInput) { toInput.value = dateTo; toInput.addEventListener('change', function () { dateTo = String(toInput.value || '').trim(); state.page = 1; load({ silent: true }); }); }
    var resetDate = root.querySelector('#inbound-date-reset');
    if (resetDate) resetDate.addEventListener('click', function () { dateFrom=''; dateTo=''; if(fromInput) fromInput.value=''; if(toInput) toInput.value=''; state.page=1; load({ silent: true }); });
    var refreshButton = root.querySelector('[data-action="refresh"]');
    if (refreshButton) refreshButton.addEventListener('click', function () {
      if (WMS.master && WMS.master.invalidate) WMS.master.invalidate();
      load({ silent: false });
    });

    var syncButton = root.querySelector('[data-action="sync-putaway"]');
    if (syncButton) syncButton.addEventListener('click', async function (event) {
      var button = event.currentTarget;
      if (button.disabled) return;
      ui.setBusy(button, true, 'Menyinkronkan…');
      try {
        var result = await WMS.api.request('SYNC_INBOUND_PUTAWAY');
        var count = Number(result && result.syncedCount) || 0;
        ui.toast(
          count > 0
            ? count + ' transaksi Putaway berhasil disinkronkan ke Stok Gudang dan Kartu Stok.'
            : 'Semua data Putaway sudah sinkron.',
          'success',
          'Sinkronisasi selesai'
        );
        await load({ silent: false });
        var modules = WMS.router && WMS.router.getModules ? WMS.router.getModules() : {};
        var inventoryModule = modules.inventory;
        if (inventoryModule && typeof inventoryModule.refresh === 'function') {
          if (inventoryModule.refreshAllData) await inventoryModule.refreshAllData();
          else await inventoryModule.refresh();
        }
      } catch (error) {
        if (!WMS.api.isAuthError(error)) {
          ui.toast((error && error.message) || 'Gagal menyinkronkan Putaway AppSheet.', 'danger');
        }
      } finally {
        ui.setBusy(button, false);
      }
    });

    var inboundPagination = root.querySelector('#inbound-pagination');
    ui.bindPagination(inboundPagination, {
      onPageChange: function (page) { state.page = page; renderRows(); },
      onPageSizeChange: function (size) { state.pageSize = size; state.page = 1; renderRows(); }
    });
    var tbody = root.querySelector('#inbound-body');
    if (tbody) tbody.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('[data-putaway]') : null;
      if (!button) return;
      openPutaway(findItem(button.getAttribute('data-putaway')));
    });

    return load({ silent: false });
  }

  WMS.registerModule({
    id: 'inbound',
    label: 'Inbound',
    eyebrow: 'Modul 1 · Barang Masuk',
    title: 'Inbound',
    mount: mount,
    refresh: function () { if (WMS.consumeDirty) WMS.consumeDirty('inbound'); return load({ silent: true }); }
  });
})(window);
