/**
 * mod-laporan.js
 * ---------------------------------------------------------------------------
 * Modul SPA "Laporan" â€” memasang Pusat Laporan PDF ke dalam panel
 * [data-module-panel="laporan"] sehingga berbagi sidebar, topbar, tema, dan
 * routing hash dengan modul operasional lainnya.
 *
 * Halaman standalone laporan.html tetap dipertahankan untuk kompatibilitas
 * tautan lama (?from=EPIC / ?from=GEA).
 */

(function (global) {
  'use strict';

  var WMS = global.WMS = global.WMS || {};

  function detectActiveEntity() {
    var code = '';
    try { code = String((global.document && global.document.body && global.document.body.getAttribute('data-warehouse')) || '').toUpperCase(); } catch (e) {}
    if (code !== 'EPIC' && code !== 'GEA') {
      code = String((global.WMS && global.WMS.warehouseCode) || '').toUpperCase();
    }
    return code === 'GEA' ? 'GEA' : 'EPIC';
  }

  function reportMarkup() {
    var entityCode = detectActiveEntity();
    var entityName = entityCode === 'GEA' ? 'PT GEA' : 'CV EPIC';
    var logoSrc = entityCode === 'GEA' ? 'assets/img/logo-gea.png' : 'assets/img/logo-epic.png';
    return '' +
      '<section class="laporan-menu" id="laporan-menu">' +
      '  <div class="laporan-entity-banner" id="laporan-entity-banner">' +
      '    <div class="laporan-entity-banner__brand">' +
      '      <img class="laporan-entity-banner__logo" id="laporan-entity-logo" src="' + logoSrc + '" alt="Logo ' + entityName + '">' +
      '      <span class="laporan-entity-banner__logo-fallback" id="laporan-entity-logo-fallback" aria-hidden="true" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 21h18"/><path d="M5 21V7l8-4 6 3v15"/><path d="M9 21v-6h6v6"/><path d="M9 10h.01M15 10h.01M15 14h.01"/></svg></span>' +
      '      <div class="laporan-entity-banner__identity">' +
      '        <p class="laporan-entity-banner__eyebrow">Pusat Laporan</p>' +
      '        <h2 class="laporan-entity-banner__title" id="laporan-entity-title">ENTITAS: ' + entityName + '</h2>' +
      '      </div>' +
      '    </div>' +
      '    <div class="laporan-entity-banner__actions">' +
      '      <button type="button" class="btn btn-outline laporan-hpp-btn" id="laporan-hpp-open-btn" onclick="WMS.laporan.bukaHppModal()" style="display:none"><span style="font-size: 11px;">Kelola Master HPP</span></button>' +
      '    </div>' +
      '  </div>' +
      '  <div class="laporan-menu__head">' +
      '    <h2 class="laporan-menu__title">Pilih Menu Laporan</h2>' +
      '  </div>' +
      '  <div class="laporan-menu__grid" id="laporan-menu-grid">' +
      '    <button type="button" class="laporan-menu-card" data-report-menu="so" data-requires-role="HPP">' +
      '      <span class="laporan-menu-card__icon laporan-menu-card__icon--so"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1.5"/><path d="m9 12 2 2 4-5"/><path d="M9 17h6"/></svg></span>' +
      '      <span class="laporan-menu-card__title">Laporan SO</span>' +
      '      <span class="laporan-menu-card__badge">Supervisor / Finance</span>' +
      '    </button>' +
      '    <button type="button" class="laporan-menu-card" data-report-menu="kartu-stok">' +
      '      <span class="laporan-menu-card__icon laporan-menu-card__icon--kartu"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/><path d="m16 13-2 2 2 2"/></svg></span>' +
      '      <span class="laporan-menu-card__title">Laporan Kartu Stok</span>' +
      '    </button>' +
      '    <button type="button" class="laporan-menu-card" data-report-menu="persediaan">' +
      '      <span class="laporan-menu-card__icon laporan-menu-card__icon--persediaan"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.29 7 12 12 20.71 7"/><line x1="12" y1="22" x2="12" y2="12"/><path d="M16 15.5h-2.5a1 1 0 1 0 0 2H15a1 1 0 1 1 0 2h-2.5"/><path d="M14.5 14.8v5.4"/></svg></span>' +
      '      <span class="laporan-menu-card__title">Laporan Rincian Persediaan</span>' +
      '    </button>' +
      '    <button type="button" class="laporan-menu-card" data-report-menu="penerimaan">' +
      '      <span class="laporan-menu-card__icon laporan-menu-card__icon--inbound"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l1-4h16l1 4"/><path d="M3 9v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9"/><path d="M12 12v7"/><path d="m9 16 3 3 3-3"/></svg></span>' +
      '      <span class="laporan-menu-card__title">Laporan Penerimaan Barang</span>' +
      '    </button>' +
      '    <button type="button" class="laporan-menu-card" data-report-menu="barang-keluar">' +
      '      <span class="laporan-menu-card__icon laporan-menu-card__icon--outbound"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1" y="3" width="15" height="13" rx="2"/><path d="M16 8h4l3 4v4h-7V8z"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/><path d="M8 10h4"/><path d="m10 8 2 2-2 2"/></svg></span>' +
      '      <span class="laporan-menu-card__title">Laporan Barang Keluar</span>' +
      '    </button>' +
      '  </div>' +
      '</section>' +
      '<section class="laporan-ctrl" id="laporan-filter" hidden>' +
      '  <div class="laporan-ctrl__section laporan-filter__topbar"><div><span class="laporan-menu__eyebrow">Langkah 2</span><h3 class="laporan-ctrl__title" id="laporan-selected-title">Laporan</h3><p class="muted" id="laporan-selected-desc" style="margin:6px 0 0;font-size:12px;">Pilih filter lalu tampilkan laporan.</p></div><button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" id="laporan-back-menu">Kembali ke Menu Laporan</button></div>' +
      '  <div class="laporan-ctrl__section"><h3 class="laporan-ctrl__title">Filter Laporan</h3><div class="laporan-ctrl__group">' +
      '    <div class="laporan-filter__row laporan-filter__row--range"><label class="laporan-filter__field" for="laporan-tgl-dari"><span class="laporan-filter__label">Tanggal Dari</span><input class="laporan-filter__input" type="date" id="laporan-tgl-dari" value=""></label><label class="laporan-filter__field" for="laporan-tgl-sampai"><span class="laporan-filter__label">Tanggal Sampai</span><input class="laporan-filter__input" type="date" id="laporan-tgl-sampai" value=""></label></div>' +
      '    <div class="laporan-filter__row"><label class="laporan-filter__field" for="laporan-produk"><span class="laporan-filter__label">Pilih Produk</span><select class="laporan-filter__input" id="laporan-produk"><option value="ALL">Semua Produk</option></select></label></div>' +
      '    <div class="laporan-filter__row"><label class="laporan-filter__field" for="laporan-periode"><span class="laporan-filter__label">Periode Database</span><select class="laporan-filter__input" id="laporan-periode" onchange="WMS.laporan.toggleArsipMode()"><option value="live">Database Utama (Live)</option></select></label></div>' +
      '    <p id="laporan-periode-status" class="muted" style="margin:8px 0 0;font-size:12px;display:none;" aria-live="polite"></p>' +
      '    <div class="laporan-filter__actions"><button type="button" class="laporan-filter__btn laporan-filter__btn--primary" id="laporan-preview-btn" aria-busy="false" onclick="WMS.laporan.tampilkanLaporan()"><span class="spinner" id="laporan-preview-spinner" aria-hidden="true" hidden></span>Tampilkan Laporan</button></div>' +
      '  </div></div>' +
      '  <div class="laporan-ctrl__section no-print" style="border-top: 1px solid var(--border); padding-top: 20px; margin-top: 20px;"><button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" style="margin-right: 8px;" onclick="WMS.laporan.cetak()">Cetak / Simpan PDF</button><button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" style="margin-right: 8px;" onclick="WMS.laporan.bukaPengaturanTTD()"><span style="font-size: 11px;">Pengaturan TTD</span></button></div>' +
      '  <input type="hidden" id="laporan-entitas" value="' + entityCode + '"><input type="hidden" id="laporan-entity-code" value="' + entityCode + '"><span id="laporan-periode-badge" style="display:none;"></span><span id="laporan-api-status" style="display:none;"></span><span id="laporan-api-status-label" style="display:none;"></span><a id="laporan-login-link" style="display:none;"></a>' +
      '</section>' +
      '<section class="laporan-preview" id="laporan-preview">' +
      '  <div class="laporan-preview__actions no-print" id="laporan-preview-actions" hidden>' +
      '    <button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" onclick="WMS.laporan.cetak()">Cetak / Simpan PDF</button>' +
      '    <button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" id="laporan-unduh-csv" onclick="WMS.laporan.unduhCsv()" disabled>Unduh CSV</button>' +
      '    <button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" id="laporan-unduh-excel" onclick="WMS.laporan.unduhExcel()" disabled>Unduh Excel (.xls)</button>' +
      '    <button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" id="laporan-wa-btn" data-slot="whatsapp" aria-disabled="true" title="Tampilkan pratinjau data terlebih dahulu" disabled>Kirim via WhatsApp</button>' +
      '  </div>' +
      '  <div id="laporan-mode-banner" class="no-print" style="display: none;" aria-live="polite"></div>' +
      '  <div class="laporan-preview__header" id="laporan-preview-header"></div>' +
      '  <div class="laporan-preview__kpi" id="laporan-preview-kpi"></div>' +
      '  <div class="laporan-preview__table" id="laporan-preview-table"><table><thead><tr><th>Loading...</th></tr></thead><tbody><tr><td class="laporan-preview__table__empty" colspan="10">Pilih menu laporan, isi filter, lalu klik Tampilkan Laporan.</td></tr></tbody></table></div>' +
      '  <div id="laporan-preview-pagination" class="table-pagination no-print"></div>' +
      '  <div class="laporan-ttd" id="laporan-ttd-preview" aria-live="polite"></div>' +
      '</section>' +
      '<div id="laporan-hpp-modal" class="modal-backdrop" aria-hidden="true" role="dialog" aria-modal="true"><div class="modal login-modal" role="dialog" aria-modal="true" aria-labelledby="hpp-modal-title" style="max-width: 1100px; width: min(96vw, 1100px);"><div class="modal__header"><h2 id="hpp-modal-title">Master HPP & Saldo Awal</h2><button type="button" class="icon-btn modal__close" data-hpp-close aria-label="Tutup"></button></div><div class="modal__body" style="max-height: 70vh; overflow: auto;"><p class="muted" id="laporan-hpp-subtitle" style="margin:0 0 12px;font-size:12px;">Kelola HPP FIFO aktif dan saldo awal per entitas.</p><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px;"><button type="button" class="btn btn--secondary" id="laporan-hpp-init-btn">Tarik Saldo Awal dari Stok Gudang</button><button type="button" class="btn btn--secondary" id="laporan-reconcile-transfer-btn">Rekonsiliasi Transfer &amp; HPP</button><button type="button" class="btn btn--ghost" id="laporan-hpp-refresh-btn">Muat Ulang</button><span id="laporan-hpp-status" class="muted" style="font-size:12px;"></span></div><div class="table-wrap"><table class="table" id="laporan-hpp-table"><thead><tr><th>Kode SKU</th><th>Nama Barang</th><th class="num">Qty Layer</th><th class="num">HPP FIFO Aktif</th><th class="num">HPP Override / Input Manual</th><th class="num">Total Nilai Persediaan</th><th>Status</th><th>Aksi</th></tr></thead><tbody id="laporan-hpp-tbody"><tr><td colspan="8" class="muted" style="text-align:center;padding:16px;">Memuat data HPP...</td></tr></tbody></table></div><div id="laporan-hpp-pagination" class="table-pagination"></div></div><div class="modal__footer" style="justify-content:flex-end;gap:12px;"><button type="button" class="btn btn--ghost" data-hpp-close>Tutup</button></div></div></div>' +
      '<div id="laporan-ttd-modal" class="modal-backdrop" aria-hidden="true" role="dialog" aria-modal="true"><div class="modal login-modal" role="dialog" aria-modal="true" aria-labelledby="ttd-modal-title"><div class="modal__header"><h2 id="ttd-modal-title">Pengaturan TTD</h2><button type="button" class="icon-btn modal__close" data-ttd-close aria-label="Tutup"></button></div><div class="modal__body" style="max-height: 400px; overflow-y: auto;"><div style="margin-bottom: 20px;"><h3 style="font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 8px; color: var(--text-soft);">Pengaju (Supervisor)</h3><div style="display: grid; grid-template-columns: 120px 1fr; gap: 8px; margin-bottom: 12px;"><span>Nama</span><input type="text" class="laporan-filter__input" id="ttd-pengaju-nama" placeholder="Nama Supervisor"><span>Jabatan</span><input type="text" class="laporan-filter__input" id="ttd-pengaju-jabatan" value="Warehouse Supervisor" readonly></div><div style="margin-bottom: 12px;"><span>Kota/Tanggal</span><input type="text" class="laporan-filter__input" id="ttd-pengaju-kotatgl" value="" placeholder="Denpasar, 4 Desember 2026"></div><div><span>Upload TTD PNG (opsional)</span><input type="file" class="laporan-filter__input" id="ttd-pengaju-gambar" accept="image/png, image/jpeg"><small style="font-size: 10px; color: var(--text-faint);">Maksimal 2MB, tampil di pojok kiri bawah.</small><button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" style="margin-top: 4px; padding: 4px 8px; font-size: 11px;" onclick="WMS.laporan.hapusTTDPengaju()">Hapus TTD</button></div></div><div style="margin-bottom: 20px;"><h3 style="font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 8px; color: var(--text-soft);">Menyetujui (HOD)</h3><div style="display: grid; grid-template-columns: 120px 1fr; gap: 8px; margin-bottom: 12px;"><span>Nama</span><input type="text" class="laporan-filter__input" id="ttd-hod-nama" placeholder="Nama HOD"><span>Jabatan</span><input type="text" class="laporan-filter__input" id="ttd-hod-jabatan" value="Head of Department" readonly></div><div style="margin-bottom: 12px;"><span>Kota/Tanggal</span><input type="text" class="laporan-filter__input" id="ttd-hod-kotatgl" value="" placeholder="Denpasar, 4 Desember 2026"></div><div><span>Upload TTD PNG (opsional)</span><input type="file" class="laporan-filter__input" id="ttd-hod-gambar" accept="image/png, image/jpeg"><small style="font-size: 10px; color: var(--text-faint);">Maksimal 2MB, tampil di pojok kanan bawah.</small><button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" style="margin-top: 4px; padding: 4px 8px; font-size: 11px;" onclick="WMS.laporan.hapusTTDHod()">Hapus TTD</button></div></div></div><div class="modal__footer" style="justify-content: flex-end; gap: 12px;"><button type="button" class="btn btn--ghost" data-ttd-close>Batal</button><button type="button" class="btn btn--primary" onclick="WMS.laporan.simpanTTD()">Simpan</button></div></div></div>' +
      '<div id="laporan-wa-modal" class="modal-backdrop" aria-hidden="true" role="dialog" aria-modal="true"><div class="modal login-modal" role="dialog" aria-modal="true" aria-labelledby="wa-modal-title"><div class="modal__header"><h2 id="wa-modal-title">Kirim Laporan via WhatsApp</h2><button type="button" class="icon-btn modal__close" data-wa-close aria-label="Tutup"></button></div><div class="modal__body"><p class="muted" style="margin:0 0 12px;font-size:12px;">Pratinjau pesan sebelum dikirim. Anda dapat mengedit teks dan mengisi nomor tujuan (opsional).</p><label class="field" for="laporan-wa-phone"><span class="field__label">Nomor WhatsApp Tujuan (opsional)</span><input type="tel" class="input" id="laporan-wa-phone" placeholder="0812xxxxxxxx" autocomplete="tel"><span class="field__hint">Nomor diawali 0 akan dinormalisasi menjadi 62. Kosongkan untuk membuka WhatsApp tanpa nomor tujuan.</span></label><label class="field" for="laporan-wa-text" style="margin-top:12px;"><span class="field__label">Pratinjau Pesan</span><textarea class="input laporan-wa-text" id="laporan-wa-text" rows="14" style="min-height:240px;resize:vertical;font-family:inherit;line-height:1.5;"></textarea></label><div class="laporan-wa-meta"><span id="laporan-wa-char-count">0 karakter</span><span class="muted">Cek kembali sebelum mengirim.</span></div></div><div class="modal__footer" style="justify-content:flex-end;gap:12px;flex-wrap:wrap;"><button type="button" class="btn btn--ghost" data-wa-close>Batal</button><button type="button" class="btn btn--secondary" id="laporan-wa-copy">Salin Teks</button><button type="button" class="btn btn--primary" id="laporan-wa-send">Buka &amp; Kirim via WhatsApp</button></div></div></div>';
  }

  function mount(panel) {
    if (!panel) return Promise.resolve();

    // Render sekali per panel; jika router mengosongkan panel saat logout,
    // mount berikutnya akan membangun ulang markup dan init dengan force.
    if (!panel.querySelector('#laporan-menu')) {
      panel.innerHTML = reportMarkup();
    }

    if (!WMS.laporan || typeof WMS.laporan.init !== 'function') {
      return Promise.reject(new Error('Modul laporan.js belum dimuat.'));
    }

    return WMS.laporan.init({ root: panel, force: true });
  }

  function refresh() {
    if (WMS.laporan && typeof WMS.laporan.syncShellEntity === 'function') {
      try { WMS.laporan.syncShellEntity(); } catch (e) {}
    }
    if (WMS.laporan && typeof WMS.laporan.loadArchiveList === 'function') {
      return WMS.laporan.loadArchiveList();
    }
    return Promise.resolve();
  }

  WMS.registerModule({
    id: 'laporan',
    label: 'Laporan',
    eyebrow: 'Operasional',
    title: 'Pusat Laporan PDF',
    description: 'Rekap stok, mutasi, inbound, outbound, dan BASO.',
    mount: mount,
    refresh: refresh
  });
})(window);

