/**
 * mod-laporan.js
 * ---------------------------------------------------------------------------
 * Modul SPA "Laporan" — memasang Pusat Laporan PDF ke dalam panel
 * [data-module-panel="laporan"] sehingga berbagi sidebar, topbar, tema, dan
 * routing hash dengan modul operasional lainnya.
 *
 * Halaman standalone laporan.html tetap dipertahankan untuk kompatibilitas
 * tautan lama (?from=EPIC / ?from=GEA).
 */

(function (global) {
  'use strict';

  var WMS = global.WMS = global.WMS || {};

  function reportMarkup() {
    return '' +
      '<!-- Control Panel -->' +
      '<section class="laporan-ctrl" id="laporan-ctrl">' +
      '  <div class="laporan-ctrl__section">' +
      '    <h3 class="laporan-ctrl__title">Entitas Gudang</h3>' +
      '    <div class="laporan-ctrl__group">' +
      '      <div class="laporan-filter__row">' +
      '        <label class="laporan-filter__field" for="laporan-entitas">' +
      '          <span class="laporan-filter__label">Entitas</span>' +
      '          <select class="laporan-filter__input" id="laporan-entitas" onchange="WMS.laporan.loadEntityData()">' +
      '            <option value="EPIC">CV EPIC</option>' +
      '            <option value="GEA">PT GEA</option>' +
      '            <option value="" selected>Auto (dari sesi)</option>' +
      '          </select>' +
      '        </label>' +
      '      </div>' +
      '      <input type="hidden" id="laporan-entity-code" value="">' +
      '    </div>' +
      '  </div>' +
      '' +
      '  <div class="laporan-ctrl__section">' +
      '    <h3 class="laporan-ctrl__title">Periode Database</h3>' +
      '    <div class="laporan-filter__row">' +
      '      <label class="laporan-filter__field" for="laporan-periode">' +
      '        <span class="laporan-filter__label">Pilih Periode</span>' +
      '        <select class="laporan-filter__input" id="laporan-periode" onchange="WMS.laporan.tampilkanPratinjau()">' +
      '          <option value="active">Bulan Berjalan (Aktif)</option>' +
      '        </select>' +
      '      </label>' +
      '    </div>' +
      '    <small id="laporan-periode-status" style="font-size: 10px; color: var(--text-faint);">Memuat daftar arsip dari backend...</small>' +
      '  </div>' +
      '' +
      '  <div class="laporan-ctrl__section">' +
      '    <h3 class="laporan-ctrl__title">Jenis Laporan</h3>' +
      '    <div class="laporan-tabs" id="laporan-tabs">' +
      '      <button type="button" class="laporan-tab is-active" data-type="rekap-stok" onclick="WMS.laporan.switchType(this)">Rekapitulasi Stok Akhir</button>' +
      '      <button type="button" class="laporan-tab" data-type="mutasi" onclick="WMS.laporan.switchType(this)">Mutasi Barang (Kartu Stok)</button>' +
      '      <button type="button" class="laporan-tab" data-type="outbound" onclick="WMS.laporan.switchType(this)">Outbound & Kinerja OTD</button>' +
      '      <button type="button" class="laporan-tab" data-type="inbound" onclick="WMS.laporan.switchType(this)">Penerimaan Barang Masuk (Inbound)</button>' +
      '      <button type="button" class="laporan-tab" data-type="baso" data-requires-role="SUPERVISOR" hidden onclick="WMS.laporan.switchType(this)">BASO (Selisih Stock Opname)</button>' +
      '    </div>' +
      '  </div>' +
      '' +
      '  <div class="laporan-ctrl__section">' +
      '    <h3 class="laporan-ctrl__title">Rentang Tanggal</h3>' +
      '    <div class="laporan-filter__row laporan-filter__row--range">' +
      '      <label class="laporan-filter__field" for="laporan-tgl-dari">' +
      '        <span class="laporan-filter__label">Dari</span>' +
      '        <input class="laporan-filter__input" type="date" id="laporan-tgl-dari" value="">' +
      '      </label>' +
      '      <label class="laporan-filter__field" for="laporan-tgl-sampai">' +
      '        <span class="laporan-filter__label">Sampai</span>' +
      '        <input class="laporan-filter__input" type="date" id="laporan-tgl-sampai" value="">' +
      '      </label>' +
      '    </div>' +
      '    <div class="laporan-filter__actions">' +
      '      <button type="button" class="laporan-filter__btn laporan-filter__btn--primary" id="laporan-preview-btn" aria-busy="false" onclick="WMS.laporan.tampilkanPratinjau()">' +
      '        <span class="spinner" id="laporan-preview-spinner" aria-hidden="true" hidden></span>' +
      '        Tampilkan Pratinjau' +
      '      </button>' +
      '      <button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" id="laporan-wa-btn" data-slot="whatsapp" aria-disabled="true" title="Tampilkan pratinjau data terlebih dahulu" disabled>' +
      '        Kirim via WhatsApp' +
      '      </button>' +
      '    </div>' +
      '  </div>' +
      '' +
      '  <div class="laporan-ctrl__section no-print" style="border-top: 1px solid var(--border); padding-top: 20px; margin-top: 20px;">' +
      '    <button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" style="margin-right: 8px;" onclick="WMS.laporan.cetak()">' +
      '      Cetak / Simpan PDF' +
      '    </button>' +
      '    <button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" onclick="WMS.laporan.bukaPengaturanTTD()">' +
      '      <span style="font-size: 11px;">Pengaturan TTD</span>' +
      '    </button>' +
      '  </div>' +
      '</section>' +
      '' +
      '<!-- Preview Area -->' +
      '<section class="laporan-preview" id="laporan-preview">' +
      '  <div class="laporan-preview__actions no-print" id="laporan-preview-actions" hidden>' +
      '    <button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" onclick="WMS.laporan.cetak()">' +
      '      Cetak / Simpan PDF' +
      '    </button>' +
      '    <button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" id="laporan-unduh-csv" onclick="WMS.laporan.unduhCsv()" disabled>' +
      '      Unduh CSV' +
      '    </button>' +
      '  </div>' +
      '' +
      '  <div id="laporan-mode-banner" class="no-print" style="display: none;" aria-live="polite"></div>' +
      '' +
      '  <div class="laporan-preview__header" id="laporan-preview-header"></div>' +
      '  <div class="laporan-preview__kpi" id="laporan-preview-kpi"></div>' +
      '  <div class="laporan-preview__table" id="laporan-preview-table">' +
      '    <table>' +
      '      <thead><tr><th>Loading...</th></tr></thead>' +
      '      <tbody><tr><td class="laporan-preview__table__empty" colspan="10">Silakan pilih entitas, jenis laporan, dan rentang tanggal untuk memuat data.</td></tr></tbody>' +
      '    </table>' +
      '  </div>' +
      '  <div class="laporan-ttd" id="laporan-ttd-preview" aria-live="polite"></div>' +
      '</section>' +
      '' +
      '<!-- Modal TTD -->' +
      '<div id="laporan-ttd-modal" class="modal-backdrop" aria-hidden="true" role="dialog" aria-modal="true">' +
      '  <div class="modal login-modal" role="dialog" aria-modal="true" aria-labelledby="ttd-modal-title">' +
      '    <div class="modal__header">' +
      '      <h2 id="ttd-modal-title">Pengaturan TTD</h2>' +
      '      <button type="button" class="icon-btn modal__close" data-ttd-close aria-label="Tutup"></button>' +
      '    </div>' +
      '    <div class="modal__body" style="max-height: 400px; overflow-y: auto;">' +
      '      <div style="margin-bottom: 20px;">' +
      '        <h3 style="font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 8px; color: var(--text-soft);">Pengaju (SPV)</h3>' +
      '        <div style="display: grid; grid-template-columns: 120px 1fr; gap: 8px; margin-bottom: 12px;">' +
      '          <span>Nama</span>' +
      '          <input type="text" class="laporan-filter__input" id="ttd-pengaju-nama" placeholder="Nama SPV">' +
      '          <span>Jabatan</span>' +
      '          <input type="text" class="laporan-filter__input" id="ttd-pengaju-jabatan" value="Warehouse Supervisor" readonly>' +
      '        </div>' +
      '        <div style="margin-bottom: 12px;">' +
      '          <span>Kota/Tanggal</span>' +
      '          <input type="text" class="laporan-filter__input" id="ttd-pengaju-kotatgl" value="" placeholder="Denpasar, 4 Desember 2026">' +
      '        </div>' +
      '        <div>' +
      '          <span>Upload TTD PNG (opsional)</span>' +
      '          <input type="file" class="laporan-filter__input" id="ttd-pengaju-gambar" accept="image/png, image/jpeg">' +
      '          <small style="font-size: 10px; color: var(--text-faint);">Maksimal 2MB, tampil di pojok kiri bawah.</small>' +
      '          <button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" style="margin-top: 4px; padding: 4px 8px; font-size: 11px;" onclick="WMS.laporan.hapusTTDPengaju()">Hapus TTD</button>' +
      '        </div>' +
      '      </div>' +
      '      <div style="margin-bottom: 20px;">' +
      '        <h3 style="font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 8px; color: var(--text-soft);">Menyetujui (HOD)</h3>' +
      '        <div style="display: grid; grid-template-columns: 120px 1fr; gap: 8px; margin-bottom: 12px;">' +
      '          <span>Nama</span>' +
      '          <input type="text" class="laporan-filter__input" id="ttd-hod-nama" placeholder="Nama HOD">' +
      '          <span>Jabatan</span>' +
      '          <input type="text" class="laporan-filter__input" id="ttd-hod-jabatan" value="Head of Department" readonly>' +
      '        </div>' +
      '        <div style="margin-bottom: 12px;">' +
      '          <span>Kota/Tanggal</span>' +
      '          <input type="text" class="laporan-filter__input" id="ttd-hod-kotatgl" value="" placeholder="Denpasar, 4 Desember 2026">' +
      '        </div>' +
      '        <div>' +
      '          <span>Upload TTD PNG (opsional)</span>' +
      '          <input type="file" class="laporan-filter__input" id="ttd-hod-gambar" accept="image/png, image/jpeg">' +
      '          <small style="font-size: 10px; color: var(--text-faint);">Maksimal 2MB, tampil di pojok kanan bawah.</small>' +
      '          <button type="button" class="laporan-filter__btn laporan-filter__btn--ghost" style="margin-top: 4px; padding: 4px 8px; font-size: 11px;" onclick="WMS.laporan.hapusTTDHod()">Hapus TTD</button>' +
      '        </div>' +
      '      </div>' +
      '    </div>' +
      '    <div class="modal__footer" style="justify-content: flex-end; gap: 12px;">' +
      '      <button type="button" class="btn btn--ghost" data-ttd-close>Batal</button>' +
      '      <button type="button" class="btn btn--primary" onclick="WMS.laporan.simpanTTD()">Simpan</button>' +
      '    </div>' +
      '  </div>' +
      '</div>' +
      '' +
      '<!-- Modal WhatsApp -->' +
      '<div id="laporan-wa-modal" class="modal-backdrop" aria-hidden="true" role="dialog" aria-modal="true">' +
      '  <div class="modal login-modal" role="dialog" aria-modal="true" aria-labelledby="wa-modal-title">' +
      '    <div class="modal__header">' +
      '      <h2 id="wa-modal-title">Kirim Laporan via WhatsApp</h2>' +
      '      <button type="button" class="icon-btn modal__close" data-wa-close aria-label="Tutup"></button>' +
      '    </div>' +
      '    <div class="modal__body">' +
      '      <p class="muted" style="margin:0 0 12px;font-size:12px;">Pratinjau pesan sebelum dikirim. Anda dapat mengedit teks dan mengisi nomor tujuan (opsional).</p>' +
      '      <label class="field" for="laporan-wa-phone">' +
      '        <span class="field__label">Nomor WhatsApp Tujuan (opsional)</span>' +
      '        <input type="tel" class="input" id="laporan-wa-phone" placeholder="0812xxxxxxxx" autocomplete="tel">' +
      '        <span class="field__hint">Nomor diawali 0 akan dinormalisasi menjadi 62. Kosongkan untuk membuka WhatsApp tanpa nomor tujuan.</span>' +
      '      </label>' +
      '      <label class="field" for="laporan-wa-text" style="margin-top:12px;">' +
      '        <span class="field__label">Pratinjau Pesan</span>' +
      '        <textarea class="input laporan-wa-text" id="laporan-wa-text" rows="14" style="min-height:240px;resize:vertical;font-family:inherit;line-height:1.5;"></textarea>' +
      '      </label>' +
      '      <div class="laporan-wa-meta"><span id="laporan-wa-char-count">0 karakter</span><span class="muted">Cek kembali sebelum mengirim.</span></div>' +
      '    </div>' +
      '    <div class="modal__footer" style="justify-content:flex-end;gap:12px;flex-wrap:wrap;">' +
      '      <button type="button" class="btn btn--ghost" data-wa-close>Batal</button>' +
      '      <button type="button" class="btn btn--secondary" id="laporan-wa-copy">Salin Teks</button>' +
      '      <button type="button" class="btn btn--primary" id="laporan-wa-send">Buka &amp; Kirim via WhatsApp</button>' +
      '    </div>' +
      '  </div>' +
      '</div>';
  }

  function mount(panel) {
    if (!panel) return Promise.resolve();

    // Render sekali per panel; jika router mengosongkan panel saat logout,
    // mount berikutnya akan membangun ulang markup dan init dengan force.
    if (!panel.querySelector('#laporan-ctrl')) {
      panel.innerHTML = reportMarkup();
    }

    if (!WMS.laporan || typeof WMS.laporan.init !== 'function') {
      return Promise.reject(new Error('Modul laporan.js belum dimuat.'));
    }

    return WMS.laporan.init({ root: panel, force: true });
  }

  function refresh() {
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
