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
  var state = { items: [], loaded: false, page: 1, pageSize: (ui.DEFAULT_PAGE_SIZE || 25) };
  var panel = null;
  var loadGen = 0;
  var activeStatusTab = 'PENDING_PUTAWAY';
  var activeQcFilter = '';
  var activeMonth = ui.currentMonthWita();
  var searchQuery = '';

  function inboundMonthDate(item) {
    return item && item.Tanggal;
  }

  // Semua status selain PUTAWAY_COMPLETED selalu tampil lintas bulan agar
  // antrean putaway yang belum selesai tidak hilang saat mengganti bulan.
  function isAlwaysVisibleInbound(item) {
    return !isCompletedInbound(item);
  }

  function monthFilteredItems() {
    return ui.filterByMonth(state.items, activeMonth, inboundMonthDate, isAlwaysVisibleInbound);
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

  function refreshMonthOptions() {
    var select = panel && panel.querySelector('#inbound-month-filter');
    if (!select) return;
    select.innerHTML = ui.monthOptionsHtml(monthSeedItems().concat(state.items), inboundMonthDate, activeMonth, 36);
    var values = Array.prototype.map.call(select.options, function (option) { return option.value; });
    if (activeMonth && values.indexOf(activeMonth) === -1) activeMonth = ui.currentMonthWita();
    select.value = activeMonth;
  }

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

  function template() {
    return '' +
      '<div class="module-head">' +
        '<div>' +
        '</div>' +
        '<div class="module-head__actions">' +
          '<button type="button" class="btn btn--ghost btn--sm" data-action="refresh">' + ui.ICONS.refresh + ' Muat Ulang</button>' +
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
            '<button type="button" class="btn btn--secondary btn--sm" data-action="sync-putaway">' + ui.ICONS.refresh + ' Sync Putaway AppSheet</button>' +
          '</div>' +
        '</div>' +
        '<div class="toolbar">' +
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
          '<select id="inbound-month-filter" class="select select--sm" aria-label="Filter bulan inbound">' +
            ui.monthOptionsHtml(monthSeedItems().concat(state.items), inboundMonthDate, activeMonth, 36) +
          '</select>' +
          '<span class="toolbar__spacer"></span>' +
          '<span class="toolbar__note">Sumber: <code>Inbound_Log</code></span>' +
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
      var itemQc = ui.num(item.Qty_Karantina) > 0 ? 'karantina' : 'lolos';
      var text = [item.ID_Inbound, item.No_PO_SJ, item.Supplier, item.Kode_SKU, item.Nama_Barang, item.Lokasi_Rak, itemStatus].join(' ').toLowerCase();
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
      var isCompleted = false;
      try { isCompleted = isCompletedInbound(data); } catch (ignore) { isCompleted = false; }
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
      var action = isPending
        ? '<button type="button" class="btn btn--primary btn--sm" data-putaway="' + safeEsc(idText) + '">Alokasikan Rak</button>'
        : (isCompleted ? '<span class="muted" style="font-size:11.5px">Selesai</span>'
          : '<span class="muted">—</span>');

      var cellStack = function (primary, secondary) {
        try { return ui.cellStack(primary == null ? '' : primary, secondary == null ? '' : secondary); }
        catch (ignore) { return safeEsc(primary) + (secondary ? '<br><small>' + safeEsc(secondary) + '</small>' : ''); }
      };
      var formatQty = function (value) {
        try { return ui.formatQty(value); } catch (ignore) { return String(safeNum(value)); }
      };
      var badge = '';
      try { badge = ui.badge(status); } catch (ignore) { badge = safeEsc(status || '—'); }
      var pdf = '';
      try { pdf = ui.pdfLink(data.Link_PDF); } catch (ignore) { pdf = ''; }

      return '<tr data-row data-inbound-id="' + safeEsc(idText) + '" data-status="' + safeEsc(status) + '" data-qc="' +
        (karantina > 0 ? 'karantina' : 'lolos') + '" data-search="' + safeEsc(search) + '">' +
        '<td>' + cellStack(idText || '—', tanggalText) + '</td>' +
        '<td>' + cellStack(poText || '—', supplierText) + '</td>' +
        '<td>' + cellStack(skuText, nameText) + '</td>' +
        '<td class="num">' + formatQty(qtyRcv) + '</td>' +
        '<td class="num num--pos">' + formatQty(qtyQcPass) + '</td>' +
        '<td class="num ' + (karantina > 0 ? 'num--neg' : '') + '">' + formatQty(karantina) + '</td>' +
        '<td><span class="badge badge--muted">' + safeEsc(rakText || '-') + '</span></td>' +
        '<td>' + badge + '</td>' +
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

    if (!opts.silent && !state.loaded && tbody) tbody.innerHTML = ui.tableLoadingRow(COLSPAN, 5);

    try {
      var data = await WMS.api.request('INBOUND_LIST', { bulan: activeMonth });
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

    var detail =
      '<div class="detail-grid">' +
        '<div class="detail"><span class="detail__label">ID Inbound</span><span class="detail__value">' + ui.esc(item.ID_Inbound) + '</span></div>' +
        '<div class="detail"><span class="detail__label">No PO / Surat Jalan</span><span class="detail__value">' + ui.esc(item.No_PO_SJ || '—') + '</span></div>' +
        '<div class="detail"><span class="detail__label">Supplier</span><span class="detail__value">' + ui.esc(item.Supplier || '—') + '</span></div>' +
        '<div class="detail"><span class="detail__label">Tanggal</span><span class="detail__value">' + ui.esc(ui.formatDateTime(item.Tanggal)) + '</span></div>' +
        '<div class="detail detail--full"><span class="detail__label">Barang</span><span class="detail__value">' + ui.esc(item.Kode_SKU || '—') + ' · ' + ui.esc(item.Nama_Barang || '') + '</span></div>' +
        '<div class="detail"><span class="detail__label">Qty RCV</span><span class="detail__value">' + ui.formatQty(item.Qty_RCV) + '</span></div>' +
        '<div class="detail"><span class="detail__label">QC Pass → Stok Aktif</span><span class="detail__value">' + ui.formatQty(item.Qty_QC_Pass) + '</span></div>' +
        '<div class="detail"><span class="detail__label">Karantina</span><span class="detail__value">' + ui.formatQty(item.Qty_Karantina) + '</span></div>' +
        '<div class="detail"><span class="detail__label">Dokumen</span><span class="detail__value">' + ui.pdfLink(item.Link_PDF) + '</span></div>' +
      '</div>';

    var body =
      detail +
      '<form id="putaway-form" novalidate>' +
        '<div class="field">' +
          '<label for="putaway-rak">Lokasi Rak <span class="req">*</span></label>' +
          '<input class="input" id="putaway-rak" name="lokasiRak" type="text" placeholder="Contoh: RAK-A-03" maxlength="40" required autocomplete="off">' +
          '<p class="field-hint">Gunakan kode rak fisik yang berlaku di gudang. Lokasi ini tersimpan pada baris stok SKU.</p>' +
        '</div>' +
        '<div class="field">' +
          '<label for="putaway-file">Lampiran Bukti / Surat Jalan PDF (Opsional)</label>' +
          '<input class="input" id="putaway-file" type="file" accept="application/pdf,.pdf">' +
          '<p class="field-hint">PDF maksimal 5 MB. Kosongkan jika tidak ada lampiran.</p>' +
        '</div>' +
        '<div class="form-alert" id="putaway-error" hidden role="alert"></div>' +
        '<div class="confirm-panel" style="margin-top:14px">' +
          ui.ICONS.info +
          '<span>Setelah diposting, <strong>' + ui.formatQty(item.Qty_QC_Pass) + ' unit</strong> masuk ke <strong>Stok_Aktif</strong> dan transaksi berubah menjadi <strong>PUTAWAY_COMPLETED</strong>.</span>' +
        '</div>' +
      '</form>';

    var ref = ui.openModal({
      eyebrow: 'Inbound · Putaway',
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
        var errorBox = modal.querySelector('#putaway-error');
        var submit = modal.querySelector('[data-submit]');
        var fileInput = modal.querySelector('#putaway-file');

        form.addEventListener('submit', async function (event) {
          event.preventDefault();
          ui.showInlineError(errorBox, '');

          var lokasi = String(input.value || '').trim();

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
    var monthFilter = root.querySelector('#inbound-month-filter');
    if (monthFilter) monthFilter.addEventListener('change', function () {
      activeMonth = String(monthFilter.value || '');
      state.page = 1;
      load({ silent: true });
    });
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
