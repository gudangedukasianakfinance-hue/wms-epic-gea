/**
 * laporan.js — Pusat Laporan PDF Resmi untuk CV EPIC & PT GEA
 * ---------------------------------------------------------------------------
 * Fitur:
 * - 5 jenis laporan dengan filter entitas & rentang tanggal.
 * - Pemilih periode dinamis: bulan berjalan (aktif) + arsip bulanan dari
 *   endpoint ARCHIVE_LIST.
 * - Mode arsip read-only (snapshot Drive) tanpa mengubah data live.
 * - Pengaturan TTD (nama, jabatan, kota/tanggal, gambar) via localStorage.
 * - Cetak / Export PDF memakai @media print bawaan browser.
 *
 * DILARANG: library eksternal (jsPDF, html2canvas).
 */

(function (global) {
  'use strict';

  var WMS = global.WMS = global.WMS || {};
  WMS.laporan = WMS.laporan || {};

  /* ========================================================================
   * Konstanta & state
   * ===================================================================== */

  var BULAN_INDONESIA = [
    '', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
  ];

  var STORAGE_KEYS = {
    TTD: 'wms.laporan.ttd.v1',
    ENTITAS: 'wms.laporan.entitas.v1',
    JENIS: 'wms.laporan.jenis.v1',
    WA_PHONE: 'wms.laporan.wa.phone.v1'
  };

  // FINANCE boleh membuka Pusat Laporan (lihat whitelist laporan.html), tetapi
  // pengaturan tanda tangan/arsip tetap khusus role operasional.
  var ROLE_DITERIMA = ['STAFF', 'SUPERVISOR', 'HOD'];

  var state = {
    root: null,
    entityCode: '',
    entity: null,
    jenisSaatIni: 'persediaan',
    selectedReport: '',
    reportLoaded: false,
    isArchiveMode: false,
    archiveId: '',
    archiveSpreadsheetId: '',
    activePeriod: null,
    archives: [],
    loaded: false,
    initialized: false,
    sessionEventsBound: false,
    userRole: '',
    data: [],
    summary: null,
    canViewValue: false,
    reportItems: [],
    reportPage: 1,
    reportPageSize: 10,
    hppItems: [],
    hppPage: 1,
    hppPageSize: 10
  };

  // Draft input HPP yang belum disimpan. Dipakai agar nilai yang diketik
  // pengguna tidak hilang saat berpindah halaman atau tabel dirender ulang.
  var hppDraftMap = {};

  var REPORT_MENU = [
    { key: 'so', label: 'Laporan SO', desc: 'Berita Acara & Hasil Stock Opname', requiresHpp: true },
    { key: 'kartu-stok', label: 'Laporan Kartu Stok', desc: 'Riwayat Mutasi Masuk, Keluar & Saldo Berjalan' },
    { key: 'persediaan', label: 'Laporan Rincian Persediaan', desc: 'Posisi Stok & Valuasi Nilai Persediaan Finance' },
    { key: 'penerimaan', label: 'Laporan Penerimaan Barang', desc: 'Rekap Inbound, QC Pass & Karantina' },
    { key: 'barang-keluar', label: 'Laporan Barang Keluar', desc: 'Rekap Outbound Pengiriman Outlet & OTD' }
  ];

  /**
   * Definisi 5 jenis laporan fase 3 + alias kompatibilitas.
   */
  var JENIS_LAPORAN = {
    'so': {
      nama: 'Laporan SO',
      route: 'REPORT_DATA',
      reportType: 'so',
      archiveType: 'so',
      kolom: [
        { field: 'ID_SO', header: 'ID SO' },
        { field: 'Tanggal_SO', header: 'Tanggal SO' },
        { field: 'Kode_SKU', header: 'Kode SKU' },
        { field: 'Nama_Barang', header: 'Nama Barang' },
        { field: 'Stok_Sistem', header: 'Stok Sistem', type: 'number' },
        { field: 'Stok_Fisik', header: 'Stok Fisik', type: 'number' },
        { field: 'Selisih', header: 'Selisih', type: 'number' },
        { field: 'Status', header: 'Status' },
        { field: 'PIC', header: 'PIC' },
        { field: 'Approved_By', header: 'Approved By' }
      ]
    },
    'kartu-stok': {
      nama: 'Laporan Kartu Stok',
      route: 'KARTU_STOK',
      reportType: 'kartu-stok',
      archiveType: 'kartu-stok',
      kolom: [
        { field: 'Tanggal', header: 'Tanggal' },
        { field: 'Kode_SKU', header: 'Kode SKU' },
        { field: 'Jenis_Transaksi', header: 'Jenis' },
        { field: 'Referensi_ID', header: 'Referensi' },
        { field: 'Tujuan', fallbackFields: ['namaOutlet', 'Keterangan', 'noDokumen', 'Referensi_ID'], header: 'Tujuan / Keterangan' },
        { field: 'Saldo_Awal', header: 'Saldo Awal', type: 'number' },
        { field: 'Qty_Masuk', header: 'Masuk', type: 'number' },
        { field: 'Qty_Keluar', header: 'Keluar', type: 'number' },
        { field: 'Saldo_Akhir', header: 'Saldo Akhir', type: 'number' }
      ]
    },
    'persediaan': {
      nama: 'Laporan Rincian Persediaan',
      route: 'REPORT_DATA',
      reportType: 'persediaan',
      archiveType: 'persediaan',
      kolom: [
        { field: 'Kode_SKU', header: 'Kode SKU' },
        { field: 'Nama_Barang', header: 'Nama Barang' },
        { field: 'Kategori', header: 'Kategori' },
        { field: 'Satuan', header: 'Satuan' },
        { field: 'Lokasi_Rak', header: 'Lokasi Rak' },
        { field: 'Saldo_Awal', header: 'Saldo Awal', type: 'number' },
        { field: 'Nilai_Saldo_Awal', header: 'Nilai Saldo Awal', type: 'currency', financeOnly: true },
        { field: 'Masuk', fallbackField: 'Qty_Masuk', header: 'Masuk', type: 'number' },
        { field: 'Nilai_Masuk', header: 'Nilai Masuk', type: 'currency', financeOnly: true },
        { field: 'Keluar', fallbackField: 'Qty_Keluar', header: 'Keluar', type: 'number' },
        { field: 'Nilai_Keluar', header: 'Nilai Keluar', type: 'currency', financeOnly: true },
        { field: 'Saldo_Akhir', header: 'Saldo Akhir', type: 'number' },
        { field: 'Stok_Aktif', header: 'Stok Aktif', type: 'number' },
        { field: 'Stok_Karantina', header: 'Stok Karantina', type: 'number' },
        { field: 'Nilai_Saldo_Akhir', header: 'Nilai Saldo Akhir', type: 'currency', financeOnly: true }
      ]
    },
    'penerimaan': {
      nama: 'Laporan Penerimaan Barang',
      route: 'REPORT_DATA',
      reportType: 'penerimaan',
      archiveType: 'penerimaan',
      kolom: [
        { field: 'ID_Inbound', header: 'ID Inbound' },
        { field: 'Tanggal', header: 'Tanggal' },
        { field: 'No_PO_SJ', header: 'No. PO / SJ' },
        { field: 'Supplier', header: 'Supplier' },
        { field: 'Kode_SKU', header: 'Kode SKU' },
        { field: 'Nama_Barang', header: 'Nama Barang' },
        { field: 'Qty_RCV', fallbackField: 'Qty_Terima', header: 'Qty Terima', type: 'number' },
        { field: 'Qty_QC_Pass', header: 'QC Pass', type: 'number' },
        { field: 'Qty_Karantina', header: 'Karantina', type: 'number' },
        { field: 'Status_Inbound', header: 'Status' },
        { field: 'Total_Nilai', header: 'Total Nilai', type: 'currency', financeOnly: true }
      ]
    },
    'barang-keluar': {
      nama: 'Laporan Barang Keluar',
      route: 'REPORT_DATA',
      reportType: 'barang-keluar',
      archiveType: 'barang-keluar',
      kolom: [
        { field: 'No_DO', header: 'No. DO' },
        { field: 'Tanggal_Dispatch', fallbackFields: ['Tanggal_Pick', 'Tanggal_Order', 'Tanggal'], header: 'Tanggal' },
        { field: 'Tujuan_Customer', header: 'Tujuan' },
        { field: 'Kode_SKU', header: 'Kode SKU' },
        { field: 'Nama_Barang', header: 'Nama Barang' },
        { field: 'Qty', header: 'Qty', type: 'number' },
        { field: 'Status_Kirim', header: 'Status Kirim' },
        { field: 'Status_OTD', header: 'Status OTD' },
        { field: 'Total_Nilai', header: 'Total Nilai', type: 'currency', financeOnly: true }
      ]
    }
  };

  // Alias kompatibilitas lama
  JENIS_LAPORAN['rekap-stok'] = {
    nama: 'Laporan Rincian Persediaan',
    route: 'INVENTORY_LIST',
    reportType: 'persediaan',
    archiveType: 'persediaan',
    kolom: JENIS_LAPORAN.persediaan.kolom
  };
  JENIS_LAPORAN.mutasi = {
    nama: 'Laporan Kartu Stok',
    route: 'KARTU_STOK',
    reportType: 'kartu-stok',
    archiveType: 'kartu-stok',
    kolom: JENIS_LAPORAN['kartu-stok'].kolom
  };
  JENIS_LAPORAN.outbound = Object.assign({}, JENIS_LAPORAN['barang-keluar'], { nama: 'Laporan Barang Keluar', route: 'OUTBOUND_LIST' });
  JENIS_LAPORAN.inbound = Object.assign({}, JENIS_LAPORAN.penerimaan, { nama: 'Laporan Penerimaan Barang', route: 'INBOUND_LIST' });
  JENIS_LAPORAN.baso = {
    nama: 'Laporan SO',
    route: 'SO_DASHBOARD_SUMMARY',
    reportType: 'so',
    archiveType: 'so',
    kolom: [
      { field: 'ID_SO', header: 'ID SO' },
      { field: 'Tanggal_SO', header: 'Tanggal SO' },
      { field: 'Kode_SKU', header: 'Kode SKU' },
      { field: 'Nama_Barang', header: 'Nama Barang' },
      { field: 'Stok_Sistem', header: 'Stok Sistem', type: 'number' },
      { field: 'Stok_Fisik', header: 'Stok Fisik', type: 'number' },
      { field: 'Selisih', header: 'Selisih', type: 'number' },
      { field: 'Status_SO', header: 'Status' }
    ]
  };

  /* ========================================================================
   * Helper umum
   * ===================================================================== */

  function log(message) {
    try {
      if (global.console && typeof global.console.log === 'function') {
        global.console.log('[LAPORAN] ' + message);
      }
    } catch (error) {
      // abaikan kegagalan logging
    }
  }

  function toast(message, type) {
    try {
      if (WMS.ui && typeof WMS.ui.toast === 'function') {
        WMS.ui.toast(message, type || 'info');
        return;
      }
    } catch (error) {}
    try {
      if (type === 'danger' || type === 'warning') {
        if (global.alert) global.alert(String(message || ''));
        return;
      }
      log(String(message || ''));
    } catch (error2) {}
  }

  /**
   * Resolver DOM yang mendukung dua mode:
   * - standalone: seluruh dokumen laporan.html;
   * - modul SPA: panel yang diberikan oleh mod-laporan.js.
   * Dengan begitu ID laporan tidak perlu diubah dan pencarian selalu
   * diprioritaskan ke panel aktif agar tidak bentrok dengan elemen lain.
   */
  function getRoot() {
    return state.root && state.root.nodeType === 1 ? state.root : null;
  }

  function byId(id) {
    var root = getRoot();
    if (root && typeof root.querySelector === 'function') {
      var scoped = root.querySelector('[id="' + String(id) + '"]');
      if (scoped) return scoped;
    }
    return typeof document !== 'undefined' && document.getElementById
      ? document.getElementById(id)
      : null;
  }

  function queryOne(selector) {
    var root = getRoot();
    if (root && typeof root.querySelector === 'function') {
      var scoped = root.querySelector(selector);
      if (scoped) return scoped;
    }
    return typeof document !== 'undefined' && document.querySelector
      ? document.querySelector(selector)
      : null;
  }

  function queryAll(selector) {
    var root = getRoot();
    var scoped = root && typeof root.querySelectorAll === 'function'
      ? root.querySelectorAll(selector)
      : null;
    if (scoped && scoped.length) return scoped;
    return typeof document !== 'undefined' && document.querySelectorAll
      ? document.querySelectorAll(selector)
      : [];
  }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toNumber(value) {
    var number = Number(String(value === undefined || value === null ? '' : value)
      .replace(/[^0-9.-]/g, ''));
    return isFinite(number) ? number : 0;
  }

  function pad2(value) {
    return String(value < 10 ? '0' + value : value);
  }

  function resolveSessionData() {
    var session = WMS.auth && typeof WMS.auth.getSession === 'function'
      ? WMS.auth.getSession()
      : null;

    if (session && session.user) return session;

    // Fallback: halaman laporan dapat dibuka dari sesi tersimpan saat router
    // utama belum melakukan boot. Token tetap diambil dari sesi yang sama.
    try {
      var key = (WMS.config && WMS.config.SESSION_KEY) || 'wms.session.v1';
      var raw = global.sessionStorage ? global.sessionStorage.getItem(key) : null;
      if (!raw) return null;
      var stored = JSON.parse(raw);
      return stored && stored.user ? stored : null;
    } catch (error) {
      return null;
    }
  }

  function getSessionUser() {
    var session = resolveSessionData();
    return (session && session.user) || null;
  }

  function getSessionToken() {
    var session = resolveSessionData();
    return String((session && session.token) || '');
  }

  function formatRoleLabel(role) {
    var value = String(role || '').toUpperCase();
    var map = {
      SUPERVISOR: 'Supervisor',
      SPV: 'Supervisor',
      HOD: 'HOD',
      FINANCE: 'Staff Finance',
      ADMIN: 'Admin',
      OWNER: 'Owner',
      STAFF: 'Staff'
    };
    return map[value] || value;
  }

  function resolveSessionEntity(session) {
    // Entitas yang sedang dipilih di halaman adalah konteks paling akurat,
    // karena request API juga memakai state.entityCode.
    if (state.entityCode === 'EPIC' || state.entityCode === 'GEA') return state.entityCode;

    var access = String((session && session.user && session.user.aksesGudang) || '').toUpperCase();
    if (access === 'EPIC' || access === 'GEA') return access;

    var warehouse = String((session && session.warehouse) || '').toUpperCase();
    if (warehouse === 'EPIC' || warehouse === 'GEA') return warehouse;

    return resolveContextEntity();
  }

  /**
   * Memperbarui badge status di header laporan.
   * Sebelumnya badge statis "Menunggu login" meski sesi sudah aktif karena
   * api.js hanya memperbarui elemen #api-status (bukan #laporan-api-status).
   * - Sesi aktif  -> "<Nama> • <Role> • <Entitas>" (hijau/online).
   * - Tanpa sesi  -> "Belum login" (merah) + tautan "Login Ulang" ke index.html.
   */
  function updateSessionBadge() {
    var badge = byId('laporan-api-status');
    var label = byId('laporan-api-status-label');
    var loginLink = byId('laporan-login-link');
    var session = resolveSessionData();
    var user = (session && session.user) || null;

    if (!label && badge && typeof badge.querySelector === 'function') {
      label = badge.querySelector('.api-status__label');
    }

    if (!user) {
      if (badge) {
        badge.setAttribute('data-api-status', 'offline');
        badge.setAttribute('title', 'Sesi login tidak ditemukan');
      }
      if (label) label.textContent = 'Belum login';

      if (loginLink) {
        loginLink.hidden = false;
        loginLink.removeAttribute('aria-hidden');
      }
      return false;
    }

    var name = String(user.namaLengkap || user.username || 'Pengguna').trim();
    var role = String(user.role || user.jabatan || '').trim();
    var entity = resolveSessionEntity(session);
    var text = name +
      (role ? ' • ' + formatRoleLabel(role) : '') +
      ' • ' + entity;

    if (badge) {
      badge.setAttribute('data-api-status', 'online');
      badge.setAttribute('title', text);
    }
    if (label) label.textContent = text;
    if (loginLink) {
      loginLink.hidden = true;
      loginLink.setAttribute('aria-hidden', 'true');
    }

    return true;
  }

  /**
   * Badge ikut berubah saat login baru, sesi kedaluwarsa, atau logout.
   * auth.js mengirim event custom `wms:session` / `wms:logout`.
   */
  function bindSessionEvents() {
    if (state.sessionEventsBound || typeof document === 'undefined' ||
        typeof document.addEventListener !== 'function') {
      return;
    }

    state.sessionEventsBound = true;

    document.addEventListener('wms:session', function () {
      updateSessionBadge();
      syncBasoTabVisibility();
    });
    document.addEventListener('wms:auth-ready', function () {
      updateSessionBadge();
      syncBasoTabVisibility();
    });
    document.addEventListener('wms:logout', function () {
      updateSessionBadge();
      syncBasoTabVisibility();
    });
  }

  /**
   * Memastikan WMS.auth sudah diinisialisasi. auth.js menyimpan token di
   * sessionStorage; api.js otomatis menyisipkan token tersebut ke setiap
   * request selama sesi aktif tersedia.
   */
  function ensureApiSession() {
    if (!WMS.auth || typeof WMS.auth.init !== 'function' ||
        typeof WMS.auth.getSession !== 'function') {
      return null;
    }

    var session = WMS.auth.getSession();

    if (!session) {
      try {
        WMS.auth.init();
      } catch (error) {
        log('Gagal inisialisasi sesi: ' + (error && error.message ? error.message : error));
      }
      session = WMS.auth.getSession();
    }

    updateSessionBadge();
    return session;
  }

  function readUrlEntity() {
    try {
      var params = new URLSearchParams(global.location ? global.location.search : '');
      var code = String(params.get('from') || params.get('entity') || '').toUpperCase();
      return code === 'EPIC' || code === 'GEA' ? code : '';
    } catch (error) {
      return '';
    }
  }

  function resolveContextEntity() {
    var fromUrl = readUrlEntity();
    if (fromUrl) return fromUrl;

    var session = resolveSessionData();
    var access = String((session && session.user && session.user.aksesGudang) || '').toUpperCase();

    if (access === 'EPIC' || access === 'GEA') return access;

    var sessionWarehouse = String((session && session.warehouse) || '').toUpperCase();
    if (sessionWarehouse === 'EPIC' || sessionWarehouse === 'GEA') return sessionWarehouse;

    try {
      var saved = String(global.localStorage.getItem(STORAGE_KEYS.ENTITAS) || '').toUpperCase();
      if (saved === 'EPIC' || saved === 'GEA') return saved;
    } catch (error) {
      // abaikan
    }

    if (WMS.warehouseCode === 'EPIC' || WMS.warehouseCode === 'GEA') {
      return WMS.warehouseCode;
    }

    return 'EPIC';
  }

  function normalizeEntityCode(code) {
    var value = String(code || '').trim().toUpperCase();
    return (value === 'EPIC' || value === 'GEA') ? value : '';
  }

  function resolveShellEntity() {
    var bodyCode = '';
    try {
      bodyCode = normalizeEntityCode(global.document && global.document.body && global.document.body.getAttribute('data-warehouse'));
      if (bodyCode) return bodyCode;
    } catch (error) {}

    // Fallback ke WMS/router hanya bila benar-benar dalam konteks SPA mount
    // (root panel ada). Jangan mengunci standalone laporan.html hanya karena
    // WMS.warehouseCode global terset.
    if (getRoot()) {
      var wm = global.WMS || WMS || {};
      var wmCode = normalizeEntityCode(wm.warehouseCode);
      if (wmCode) return wmCode;
      try {
        var routerCode = normalizeEntityCode(wm.router && wm.router.state && wm.router.state.warehouse);
        if (routerCode) return routerCode;
      } catch (error2) {}
    }

    return '';
  }

  function isSpaShellContext() {
    return !!getRoot() || !!normalizeEntityCode(global.document && global.document.body && global.document.body.getAttribute('data-warehouse'));
  }

  function applyEntityContext(code) {
    var entity = normalizeEntityCode(code) || 'EPIC';
    state.entityCode = entity;
    state.entity = (WMS.warehouses && WMS.warehouses[entity]) || null;

    // Di mode modul SPA, pilihan entitas laporan tidak boleh mengubah
    // WMS.warehouseCode / data-warehouse shell karena modul lain memakai
    // konteks gudang dari sesi. Halaman standalone tetap memakai perilaku lama.
    if (!getRoot()) {
      WMS.warehouseCode = entity;
      WMS.entity = state.entity;

      try {
        if (global.document && global.document.body) {
          global.document.body.setAttribute('data-warehouse', entity);
        }
      } catch (error) {
        // abaikan
      }
    }

    return entity;
  }

  function syncEntityContextFromShell(options) {
    var opts = options || {};
    var shellEntity = resolveShellEntity();
    var inSpa = !!getRoot() || !!shellEntity;
    var next = '';

    if (inSpa && shellEntity) {
      next = shellEntity;
    } else {
      next = normalizeEntityCode(opts.fallback) || normalizeEntityCode(state.entityCode) || resolveContextEntity();
    }

    var changed = normalizeEntityCode(state.entityCode) !== next;
    applyEntityContext(next);
    setEntityOption(next);
    syncEntitySwitch();
    updateSessionBadge();

    if (changed) {
      state.archives = [];
      state.data = [];
      state.reportLoaded = false;
      state.summary = null;
    }

    return next;
  }

  /**
   * Pembungkus tunggal WMS.api.request:
   * - memastikan sesi auth sudah diinisialisasi,
   * - menyisipkan token sesi aktif dari auth/sessionStorage,
   * - mengirim warehouse sesuai entitas yang dipilih.
   */
  function requestApi(action, params) {
    // Kunci entitas ke shell SPA aktif sebelum request keluar.
    var shellEntity = resolveShellEntity();
    if ((!!getRoot() || !!shellEntity) && shellEntity) {
      applyEntityContext(shellEntity);
      setEntityOption(shellEntity);
    }

    var entity = normalizeEntityCode(state.entityCode) || applyEntityContext(resolveSelectedEntity());
    applyEntityContext(entity);
    ensureApiSession();

    var payload = Object.assign({}, params || {});
    var token = getSessionToken();

    if (!token) {
      return Promise.reject(new Error('Sesi login tidak ditemukan. Silakan login ulang.'));
    }

    payload.token = token;
    payload.warehouse = entity;
    if (payload.entitas === undefined || payload.entitas === null || payload.entitas === '') {
      payload.entitas = entity;
    }
    if (payload.entity === undefined || payload.entity === null || payload.entity === '') {
      payload.entity = entity;
    }

    if (!WMS.api || typeof WMS.api.request !== 'function') {
      return Promise.reject(new Error('API WMS belum siap.'));
    }

    // options.warehouse memastikan api.js memakai entitas yang sedang dipilih,
    // bukan warehouse lama yang mungkin tersimpan di sesi.
    return WMS.api.request(action, payload, { warehouse: entity });
  }

  function getUserRole() {
    var user = getSessionUser();
    return String((user && (user.role || user.jabatan)) || '').trim().toUpperCase();
  }

  function canManageArchive() {
    return ROLE_DITERIMA.indexOf(getUserRole()) !== -1;
  }

  /**
   * Laporan SO / valuasi finance hanya untuk SUPERVISOR/HOD/FINANCE.
   */
  function canViewBaso() {
    return canAccessHppFinance();
  }

  function syncBasoTabVisibility() {
    var allowed = canViewBaso();
    var tabs = queryAll('#laporan-tabs .laporan-tab');

    Array.prototype.forEach.call(tabs, function (tab) {
      if (tab.getAttribute('data-type') !== 'baso') return;
      tab.hidden = !allowed;
      tab.setAttribute('aria-hidden', allowed ? 'false' : 'true');
    });

    if (!allowed && state.jenisSaatIni === 'baso') {
      state.jenisSaatIni = 'rekap-stok';
      var fallback = queryOne('#laporan-tabs .laporan-tab[data-type="rekap-stok"]');

      Array.prototype.forEach.call(tabs, function (tab) {
        tab.classList.toggle('is-active', tab === fallback);
      });

      try {
        global.localStorage.setItem(STORAGE_KEYS.JENIS, 'rekap-stok');
      } catch (error) {
        // abaikan
      }
    }

    return allowed;
  }

  function setEntityBanner() {
    var title = byId('laporan-entity-title');
    var logo = byId('laporan-entity-logo');
    var fallback = byId('laporan-entity-logo-fallback');
    var entity = state.entity || (WMS.warehouses && WMS.warehouses[state.entityCode]) || {};
    var name = entity.company || entity.name || (state.entityCode === 'GEA' ? 'PT GEA' : 'CV EPIC');
    var code = String(state.entityCode || 'EPIC').toUpperCase() === 'GEA' ? 'GEA' : 'EPIC';
    var logoSrc = code === 'GEA' ? 'assets/img/logo-gea.png' : 'assets/img/logo-epic.png';

    if (title) title.textContent = 'ENTITAS: ' + name;
    if (logo) {
      logo.alt = 'Logo ' + name;
      if (logo.getAttribute('src') !== logoSrc) logo.setAttribute('src', logoSrc);
      logo.style.display = '';
      logo.onerror = function () {
        logo.style.display = 'none';
        if (fallback) fallback.hidden = false;
      };
      // if image already failed/cached-missing, keep fallback logic simple
      if (logo.complete && logo.naturalWidth === 0 && logo.getAttribute('src')) {
        logo.style.display = 'none';
        if (fallback) fallback.hidden = false;
      } else if (fallback) {
        fallback.hidden = true;
      }
    } else if (fallback) {
      fallback.hidden = false;
    }
  }

  function syncEntitySwitch() {
    // Fase 3 UI disederhanakan: satu entitas aktif saja (tanpa switcher ganda).
    var wrap = byId('laporan-entity-switch');
    if (wrap) wrap.hidden = true;
    setEntityBanner();
  }

  async function loadProductOptions() {
    var select = byId('laporan-produk');
    if (!select) return;
    var current = String(select.value || 'ALL');
    var items = [];
    try {
      if (WMS.master && typeof WMS.master.load === 'function') {
        items = await WMS.master.load();
      } else {
        var res = await requestApi('GET_MASTER_DATA', {});
        items = extractItems(res);
      }
    } catch (error) { items = []; }
    var options = ['<option value="ALL">Semua Produk</option>'];
    (items || []).forEach(function (item) {
      var sku = String((item && (item.Kode_SKU || item.kodeSku)) || '').trim().toUpperCase();
      var nama = String((item && (item.Nama_Barang || item.namaBarang)) || '').trim();
      if (!sku) return;
      options.push('<option value="' + escapeHtml(sku) + '">' + escapeHtml(sku + (nama ? ' - ' + nama : '')) + '</option>');
    });
    select.innerHTML = options.join('');
    if (current && Array.prototype.some.call(select.options, function (o) { return o.value === current; })) {
      select.value = current;
    }
  }

  function showReportMenu() {
    var menu = byId('laporan-menu');
    var filter = byId('laporan-filter');
    var preview = byId('laporan-preview');
    if (menu) menu.hidden = false;
    if (filter) filter.hidden = true;
    if (preview) preview.hidden = true;
    state.selectedReport = '';
    state.reportLoaded = false;
    state.data = [];
    state.reportItems = [];
    state.reportPage = 1;
    setPreviewActionsVisible(false, 0);
    syncEntitySwitch();
  }

  function showReportFilter(jenis) {
    var menu = byId('laporan-menu');
    var filter = byId('laporan-filter');
    var preview = byId('laporan-preview');
    var config = JENIS_LAPORAN[jenis] || JENIS_LAPORAN.persediaan;
    state.jenisSaatIni = jenis;
    state.selectedReport = jenis;
    state.reportLoaded = false;
    state.data = [];
    state.reportItems = [];
    state.reportPage = 1;
    if (menu) menu.hidden = true;
    if (filter) filter.hidden = false;
    if (preview) preview.hidden = false;
    var title = byId('laporan-selected-title');
    var desc = byId('laporan-selected-desc');
    if (title) title.textContent = config.nama || jenis;
    if (desc) desc.textContent = 'Pilih periode dan produk, lalu klik Tampilkan Laporan. Data tidak dimuat sebelum tombol diklik.';
    renderPreviewHeader('');
    renderTable([], jenis);
    renderKpi([]);
    setPreviewActionsVisible(false, 0);
    syncEntitySwitch();
    loadProductOptions().catch(function () {});
  }

  function bindReportMenu() {
    Array.prototype.forEach.call(queryAll('[data-report-menu]'), function (btn) {
      if (btn.getAttribute('data-bound') === '1') return;
      btn.setAttribute('data-bound', '1');
      var jenis = String(btn.getAttribute('data-report-menu') || '');
      var requiresHpp = btn.getAttribute('data-requires-role') === 'HPP';
      if (requiresHpp && !canViewBaso()) {
        btn.hidden = true;
        btn.style.display = 'none';
      }
      btn.addEventListener('click', function () {
        if (requiresHpp && !canViewBaso()) {
          toast('Laporan ini hanya untuk Supervisor / Finance.', 'warning');
          return;
        }
        showReportFilter(jenis);
      });
    });

    var back = byId('laporan-back-menu');
    if (back && back.getAttribute('data-bound') !== '1') {
      back.setAttribute('data-bound', '1');
      back.addEventListener('click', function () { showReportMenu(); });
    }

    Array.prototype.forEach.call(queryAll('[data-entity-switch]'), function (btn) {
      if (btn.getAttribute('data-bound') === '1') return;
      btn.setAttribute('data-bound', '1');
      btn.addEventListener('click', async function () {
        var code = String(btn.getAttribute('data-entity-switch') || '').toUpperCase();
        if (code !== 'EPIC' && code !== 'GEA') return;
        setEntityOption(code);
        syncEntitySwitch();
        await loadProductOptions();
        state.data = [];
        state.reportItems = [];
        state.reportPage = 1;
        state.reportLoaded = false;
        renderTable([], state.jenisSaatIni);
        renderKpi([]);
        setPreviewActionsVisible(false, 0);
        showBanner('<div style="background:#eff6ff;color:#1e40af;padding:10px 14px;border-radius:8px;margin-bottom:16px;font-weight:700;">Entitas aktif: ' + escapeHtml(code === 'GEA' ? 'PT GEA' : 'CV EPIC') + '. Data ditampilkan terpisah.</div>');
      });
    });
  }

  function setPreviewLoading(loading) {
    var button = byId('laporan-preview-btn');
    var spinner = byId('laporan-preview-spinner');

    if (button) {
      button.disabled = !!loading;
      button.setAttribute('aria-busy', loading ? 'true' : 'false');
    }

    if (spinner) spinner.hidden = !loading;
    if (loading) setWhatsAppReady(0);
  }

  function finishPreviewLoading(promise) {
    return promise.then(function (value) {
      setPreviewLoading(false);
      return value;
    }, function (error) {
      setPreviewLoading(false);
      throw error;
    });
  }

  /**
   * Tanggal hari ini dalam format "Kota, 4 Desember 2026" (Asia/Makassar).
   * Fallback manual dipakai bila Intl tidak tersedia.
   */
  function formatTanggalIndonesia(date, kota) {
    var value = date instanceof Date ? date : new Date();
    var city = String(kota || 'Denpasar').trim() || 'Denpasar';
    var tanggal;

    try {
      tanggal = new Intl.DateTimeFormat('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Asia/Makassar'
      }).format(value);
    } catch (error) {
      tanggal = '';
    }

    if (!tanggal) {
      var shifted = new Date(value.getTime() + 8 * 60 * 60 * 1000);
      tanggal = shifted.getUTCDate() + ' ' +
        BULAN_INDONESIA[shifted.getUTCMonth() + 1] + ' ' +
        shifted.getUTCFullYear();
    }

    return city + ', ' + tanggal;
  }

  function getActivePeriodFromClient() {
    var now = new Date();
    var shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    var year = shifted.getUTCFullYear();
    var month = shifted.getUTCMonth() + 1;

    return {
      periodeYYYYMM: String(year) + pad2(month),
      label: BULAN_INDONESIA[month] + ' ' + year
    };
  }

  function isArchiveValue(value) {
    return String(value || '').indexOf('archive:') === 0;
  }

  /* ========================================================================
   * Loader arsip & pemilih periode
   * ===================================================================== */

  function resolveSelectedEntity() {
    var shellEntity = resolveShellEntity();
    if ((!!getRoot() || !!shellEntity) && shellEntity) return shellEntity;

    var select = byId('laporan-entitas');
    var value = normalizeEntityCode(select ? select.value : '');
    var hidden = byId('laporan-entity-code');

    if (value) return value;
    if (normalizeEntityCode(state.entityCode)) return normalizeEntityCode(state.entityCode);

    var fromUrl = readUrlEntity();
    if (fromUrl) return fromUrl;

    var hiddenCode = normalizeEntityCode(hidden && hidden.value);
    if (hiddenCode) return hiddenCode;

    return resolveContextEntity();
  }

  function setEntityOption(code) {
    var select = byId('laporan-entitas');
    var hidden = byId('laporan-entity-code');
    var entity = applyEntityContext(code);

    if (select) select.value = entity;
    if (hidden) hidden.value = entity;

    try {
      global.localStorage.setItem(STORAGE_KEYS.ENTITAS, entity);
    } catch (error) {
      // localStorage bisa diblokir; abaikan.
    }
  }

  function renderPeriodeOptions(activePeriod, archives) {
    var select = byId('laporan-periode-select') || byId('laporan-periode');
    if (!select) return;

    var previous = select.value;
    var active = activePeriod || getActivePeriodFromClient();
    var activeLabel = 'Bulan Berjalan — ' + active.label + ' (Aktif)';
    var list = Array.isArray(archives) ? archives : [];

    select.innerHTML = '';

    var firstOption = document.createElement('option');
    firstOption.value = 'live';
    firstOption.textContent = activeLabel;
    select.appendChild(firstOption);

    var seenArchives = {};

    list.forEach(function (archive) {
      if (!archive || !archive.periode) return;

      var periode = String(archive.periode);
      var entitas = String(archive.entitas || '').toUpperCase();
      var archiveKey = entitas + '|' + periode;

      if (seenArchives[archiveKey]) return;
      seenArchives[archiveKey] = true;

      var bulan = archive.labelBulan || BULAN_INDONESIA[Number(periode.slice(4, 6))] || '';
      var option = document.createElement('option');
      option.value = 'archive:' + periode;
      option.textContent = 'Arsip: ' + bulan + ' ' + periode.slice(0, 4) +
        ' (' + periode.slice(4, 6) + '/' + periode.slice(0, 4) + ')' +
        (archive.fileExists === false ? ' (File Tidak Tersedia)' : '');
      option.setAttribute('data-archive-id', archive.archiveId || '');
      option.setAttribute('data-spreadsheet-id', archive.spreadsheetId || '');
      option.setAttribute('data-entity', entitas);
      option.setAttribute('data-periode', periode);
      option.setAttribute('data-file-exists', archive.fileExists === false ? '0' : '1');
      select.appendChild(option);
    });

    if (previous && previous !== 'active' && previous !== 'live') {
      var exists = Array.prototype.some.call(select.options, function (option) {
        return option.value === previous;
      });
      select.value = exists ? previous : 'live';
    } else {
      select.value = 'live';
    }
  }

  WMS.laporan.loadArchiveList = function () {
    var select = byId('laporan-periode-select') || byId('laporan-periode');

    var entity = resolveSelectedEntity();
    setEntityOption(entity);

    if (!WMS.api || typeof WMS.api.request !== 'function') {
      renderPeriodeOptions(getActivePeriodFromClient(), []);
      if (select) {
        select.options[0].textContent =
          'Bulan Berjalan — ' + getActivePeriodFromClient().label + ' (Aktif)';
      }
      return Promise.resolve(null);
    }

    return requestApi('ARCHIVE_LIST', { entity: entity })
      .then(function (res) {
        var payload = res || {};
        var activePeriod = payload.activePeriod || getActivePeriodFromClient();
        var archives = Array.isArray(payload.archives) ? payload.archives : [];

        state.activePeriod = activePeriod;
        state.archives = archives;
        state.loaded = true;

        renderPeriodeOptions(activePeriod, archives);
        renderTTD();
        return payload;
      })
      .catch(function (error) {
        log('Gagal memuat daftar arsip: ' + (error && error.message ? error.message : error));
        renderPeriodeOptions(getActivePeriodFromClient(), []);

        var status = byId('laporan-periode-status');
        if (status) {
          status.textContent = 'Daftar arsip belum dapat dimuat. Menampilkan bulan berjalan saja.';
        }

        return null;
      });
  };

  WMS.laporan.loadEntityData = function () {
    var entity = resolveSelectedEntity();
    setEntityOption(entity);
    state.isArchiveMode = false;
    state.archiveId = '';
    state.archiveSpreadsheetId = '';

    return WMS.laporan.loadArchiveList();
  };

  /* ========================================================================
   * Pratinjau laporan
   * ===================================================================== */

  function showBanner(html) {
    var banner = byId('laporan-mode-banner');
    if (!banner) return;

    if (html) {
      banner.innerHTML = html;
      banner.style.display = 'block';
    } else {
      banner.innerHTML = '';
      banner.style.display = 'none';
    }
  }

  function renderPreviewHeader(periodeText) {
    var header = byId('laporan-preview-header');
    if (!header) return;

    var entity = state.entity || {};
    var accent = entity.accent || '#0F172A';
    var entityName = entity.company || entity.name || state.entityCode || 'Gudang';
    var jenis = JENIS_LAPORAN[state.jenisSaatIni] || { nama: 'Laporan' };
    var info = periodeText || '';

    header.innerHTML = ''
      + '<div style="text-align:center;padding:24px 16px;background:' + escapeHtml(accent) + ';color:#ffffff;border-radius:12px 12px 0 0;margin-bottom:24px;">'
      + '<div style="max-width:640px;margin:0 auto;">'
      + '<div style="font-size:24px;font-weight:700;letter-spacing:-0.02em;margin-bottom:8px;">'
      + escapeHtml(entityName + ' — ' + jenis.nama)
      + '</div>'
      + (info ? '<div style="font-size:13px;opacity:0.9;">' + escapeHtml(info) + '</div>' : '')
      + '</div></div>';
  }

  /**
   * Nilai kolom laporan dengan dukungan fallback nama field lama.
   * Contoh: Qty_RCV (skema baru) -> Qty_Terima (data lama).
   *
   * @param {Object} item Baris data.
   * @param {{field: string, fallbackField?: string}} column Definisi kolom.
   * @return {*} Nilai kolom.
   */
  function columnValue(item, column) {
    if (!item || !column) return '';

    var value = item[column.field];

    if (value === undefined || value === null || value === '') {
      var fallbacks = [];
      if (column.fallbackField) fallbacks.push(column.fallbackField);
      if (Array.isArray(column.fallbackFields)) fallbacks = fallbacks.concat(column.fallbackFields);
      for (var i = 0; i < fallbacks.length; i++) {
        var fb = item[fallbacks[i]];
        if (fb !== undefined && fb !== null && fb !== '') {
          value = fb;
          break;
        }
      }
    }

    return value;
  }

  function formatDisplayValue(column, value) {
    if (value === undefined || value === null || value === '') return '—';
    if (column && column.type === 'currency') return formatRupiah(value);
    if (column && column.type === 'number') {
      var n = toNumber(value);
      return Number.isFinite(n) ? String(n) : String(value);
    }
    return value;
  }

  function paginateWithUi(items, page, pageSize) {
    if (WMS.ui && typeof WMS.ui.paginate === 'function') {
      return WMS.ui.paginate(items, page, pageSize);
    }
    var list = Array.isArray(items) ? items : [];
    var total = list.length;
    var size = Math.max(1, Number(pageSize) || 10);
    var totalPages = Math.max(1, Math.ceil(total / size));
    var current = Math.min(Math.max(1, Number(page) || 1), totalPages);
    var startIndex = (current - 1) * size;
    var endIndex = Math.min(startIndex + size, total);
    return {
      items: list.slice(startIndex, endIndex),
      total: total,
      page: current,
      pageSize: size,
      totalPages: totalPages,
      start: total ? startIndex + 1 : 0,
      end: endIndex
    };
  }

  function renderPaginationWithUi(container, meta, options) {
    if (!container) return;
    if (WMS.ui && typeof WMS.ui.renderPagination === 'function') {
      WMS.ui.renderPagination(container, meta, options);
      return;
    }
    if (!meta || !meta.total) {
      container.innerHTML = '';
      container.hidden = true;
      return;
    }
    container.hidden = false;
    container.innerHTML = '<div class="pagination"><div class="pagination__meta">' +
      meta.start + '&ndash;' + meta.end + ' dari ' + meta.total +
      '</div></div>';
  }

  function bindPaginationWithUi(container, callbacks) {
    if (!container) return;
    if (WMS.ui && typeof WMS.ui.bindPagination === 'function') {
      WMS.ui.bindPagination(container, callbacks);
      return;
    }
    if (container.__wmsPaginationBound) return;
    container.__wmsPaginationBound = true;
    var cb = callbacks || {};
    container.addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('[data-page]') : null;
      if (!btn || btn.disabled || !container.contains(btn)) return;
      var page = parseInt(btn.getAttribute('data-page'), 10);
      if (page > 0 && typeof cb.onPageChange === 'function') cb.onPageChange(page);
    });
    container.addEventListener('change', function (event) {
      var sel = event.target.closest ? event.target.closest('[data-page-size]') : null;
      if (!sel || !container.contains(sel)) return;
      var size = parseInt(sel.value, 10);
      if (size > 0 && typeof cb.onPageSizeChange === 'function') cb.onPageSizeChange(size);
    });
  }

  function setRowPaged(row, paged) {
    if (!row) return;
    if (paged) {
      if (row.classList && typeof row.classList.add === 'function') {
        row.classList.add('laporan-row--paged-out');
      }
      row.hidden = true;
    } else {
      if (row.classList && typeof row.classList.remove === 'function') {
        row.classList.remove('laporan-row--paged-out');
      }
      row.hidden = false;
    }
  }

  function applyReportPage(items) {
    var list = Array.isArray(items) ? items : [];
    var table = byId('laporan-preview-table');
    var container = byId('laporan-preview-pagination');
    var meta = paginateWithUi(list, state.reportPage, state.reportPageSize);
    state.reportPage = meta.page;
    state.reportPageSize = meta.pageSize;

    if (table && typeof table.querySelectorAll === 'function') {
      var rows = table.querySelectorAll('tbody tr');
      var start = meta.start - 1;
      var end = meta.end;
      Array.prototype.forEach.call(rows, function (row, index) {
        if (!row || typeof row.getAttribute !== 'function') return;
        if (row.getAttribute('data-report-row') === null) return;
        setRowPaged(row, index < start || index >= end);
      });
    }

    renderPaginationWithUi(container, meta, { label: 'baris' });
  }

  function bindReportPagination() {
    var container = byId('laporan-preview-pagination');
    if (!container) return;
    bindPaginationWithUi(container, {
      onPageChange: function (page) {
        state.reportPage = page;
        applyReportPage(state.reportItems);
      },
      onPageSizeChange: function (size) {
        state.reportPageSize = size;
        state.reportPage = 1;
        applyReportPage(state.reportItems);
      }
    });
  }

  function renderTable(items) {
    var table = byId('laporan-preview-table');
    if (!table) return;

    var list = Array.isArray(items) ? items : [];
    state.reportItems = list;
    bindReportPagination();

    var noteEl = byId('laporan-preview-note');
    if (noteEl) {
      if (state.jenisSaatIni === 'persediaan') {
        noteEl.style.display = '';
        noteEl.textContent = 'Keterangan: kolom Stok Aktif menampilkan posisi aktif yang selaras dengan saldo akhir Kartu Stok; Saldo Akhir Total = Stok Aktif + Stok Karantina.';
      } else {
        noteEl.style.display = 'none';
        noteEl.textContent = '';
      }
    }

    var columns = visibleColumns(state.jenisSaatIni);

    if (!columns.length) {
      table.innerHTML = '<table><tbody><tr><td class="laporan-preview__table__empty">Jenis laporan belum dikenali.</td></tr></tbody></table>';
      renderPaginationWithUi(byId('laporan-preview-pagination'), { total: 0 }, { label: 'baris' });
      return;
    }

    var head = '<tr>' + columns.map(function (column) {
      return '<th>' + escapeHtml(column.header) + '</th>';
    }).join('') + '</tr>';

    var body = '';

    if (!list.length) {
      var emptyMsg = state.selectedReport ? 'Tidak ada data untuk periode yang dipilih.' : 'Pilih menu laporan, isi filter, lalu klik Tampilkan Laporan.';
      body = '<tr><td colspan="' + columns.length + '" class="laporan-preview__table__empty">' + escapeHtml(emptyMsg) + '</td></tr>';
    } else {
      body = list.map(function (item, index) {
        return '<tr data-report-row="' + index + '">' + columns.map(function (column) {
          var raw = columnValue(item, column);
          var display = formatDisplayValue(column, raw);
          if (column && column.field === 'Jenis_Transaksi' && item && item.isVirtual) {
            display = (display && display !== '—' ? display : 'MUTASI') + ' [VIRTUAL]';
          }
          return '<td>' + escapeHtml(display) + '</td>';
        }).join('') + '</tr>';
      }).join('');
    }

    table.innerHTML = '<table><thead>' + head + '</thead><tbody>' + body + '</tbody></table>';

    var rows = table.querySelectorAll('tbody tr');
    Array.prototype.forEach.call(rows, function (row) {
      row.style.pageBreakInside = 'avoid';
    });

    applyReportPage(list);
  }

  function buildKpiCards(metrics) {
    return metrics.map(function (metric) {
      var cls = 'kpi-card' + (metric.tone === 'highlight' ? ' kpi-card--highlight' : '');
      return '<div class="' + cls + '">'
        + '<div class="kpi-value">' + escapeHtml(metric.value) + '</div>'
        + '<div class="kpi-label">' + escapeHtml(metric.label) + '</div>'
        + '</div>';
    }).join('');
  }

  function buildKpiMetrics(items, jenisKey) {
    var list = Array.isArray(items) ? items : [];
    var jenis = jenisKey || state.jenisSaatIni;
    var metrics = [];

    if (jenis === 'rekap-stok' || jenis === 'persediaan') {
      var totalSaldoAwal = 0;
      var totalMasuk = 0;
      var totalKeluar = 0;
      var totalSaldoAkhir = 0;
      var totalNilaiSaldoAwal = 0;
      var totalNilaiMasuk = 0;
      var totalNilaiKeluar = 0;
      var totalNilaiSaldoAkhir = 0;
      list.forEach(function (item) {
        totalSaldoAwal += toNumber(item.Saldo_Awal);
        totalMasuk += toNumber(item.Masuk != null ? item.Masuk : item.Qty_Masuk);
        totalKeluar += toNumber(item.Keluar != null ? item.Keluar : item.Qty_Keluar);
        totalSaldoAkhir += toNumber(item.Saldo_Akhir);
        totalNilaiSaldoAwal += toNumber(item.Nilai_Saldo_Awal);
        totalNilaiMasuk += toNumber(item.Nilai_Masuk);
        totalNilaiKeluar += toNumber(item.Nilai_Keluar);
        totalNilaiSaldoAkhir += toNumber(item.Nilai_Saldo_Akhir != null ? item.Nilai_Saldo_Akhir : item.Total_Nilai_Persediaan);
      });
      if (jenis === 'persediaan' && canViewBaso()) {
        metrics = [
          { label: 'Nilai Saldo Akhir (Rp)', value: formatRupiah(totalNilaiSaldoAkhir), tone: 'highlight' },
          { label: 'Nilai Masuk (Rp)', value: formatRupiah(totalNilaiMasuk) },
          { label: 'Nilai Keluar (Rp)', value: formatRupiah(totalNilaiKeluar) },
          { label: 'Total Saldo Akhir (Qty)', value: totalSaldoAkhir }
        ];
      } else {
        metrics = [
          { label: 'Total SKU', value: list.length },
          { label: 'Total Saldo Awal', value: totalSaldoAwal },
          { label: 'Total Masuk', value: totalMasuk },
          { label: 'Total Keluar', value: totalKeluar },
          { label: 'Total Saldo Akhir', value: totalSaldoAkhir }
        ];
      }
    } else if (jenis === 'mutasi' || jenis === 'kartu-stok') {
      var masuk = 0;
      var keluar = 0;
      list.forEach(function (item) {
        masuk += toNumber(item.Qty_Masuk);
        keluar += toNumber(item.Qty_Keluar);
      });
      metrics = [
        { label: 'Total Mutasi', value: list.length },
        { label: 'Qty Masuk', value: masuk },
        { label: 'Qty Keluar', value: keluar }
      ];
    } else if (jenis === 'outbound' || jenis === 'barang-keluar') {
      var orders = {};
      var delivered = 0;
      var onTime = 0;
      list.forEach(function (item) {
        var key = String(item.No_DO || item.ID_Outbound || '').toUpperCase();
        if (key) orders[key] = true;
        var status = String(item.Status_Kirim || '').toUpperCase();
        var otd = String(item.Status_OTD || '').toUpperCase();
        if (status === 'DELIVERED' || status === 'COMPLETED' || status === 'TERKIRIM') delivered++;
        if (otd === 'ONTIME' || otd === 'ON_TIME' || otd === 'TEPAT WAKTU') onTime++;
      });
      metrics = [
        { label: 'Total Order', value: Object.keys(orders).length },
        { label: 'Baris Terkirim', value: delivered },
        { label: 'Baris Tepat Waktu', value: onTime }
      ];
    } else if (jenis === 'inbound' || jenis === 'penerimaan') {
      var pending = 0;
      var selesai = 0;
      list.forEach(function (item) {
        var status = String(item.Status_Inbound || '').toUpperCase();
        if (status === 'PUTAWAY_COMPLETED' || status === 'QC_COMPLETED' || status === 'RECEIVED' || status === 'COMPLETED') {
          selesai++;
        } else {
          pending++;
        }
      });
      metrics = [
        { label: 'Total Penerimaan', value: list.length },
        { label: 'Selesai', value: selesai },
        { label: 'Belum Selesai', value: pending }
      ];
    } else if (jenis === 'baso' || jenis === 'so') {
      var selisih = 0;
      list.forEach(function (item) {
        if (toNumber(item.Selisih) !== 0) selisih++;
      });
      metrics = [
        { label: 'Total Item Diperiksa', value: list.length },
        { label: 'Item Berselisih', value: selisih }
      ];
    } else {
      metrics = [{ label: 'Total Baris Data', value: list.length }];
    }
    return metrics;
  }

  function renderKpi(items) {
    var container = byId('laporan-preview-kpi');
    if (!container) return;
    container.innerHTML = buildKpiCards(buildKpiMetrics(items, state.jenisSaatIni));
  }

  function getItemDate(item) {
    if (!item) return '';
    var candidates = [
      item.Tanggal, item.Tanggal_SO, item.Tgl_Target_Kirim,
      item.Tanggal_Dispatch, item.Tgl_Aktual_Tiba, item.Last_Update
    ];

    for (var i = 0; i < candidates.length; i++) {
      var text = String(candidates[i] || '').trim();
      if (text) return text.slice(0, 10);
    }

    return '';
  }

  function applyDateFilter(items) {
    var dari = byId('laporan-tgl-dari');
    var sampai = byId('laporan-tgl-sampai');
    var from = dari ? String(dari.value || '') : '';
    var to = sampai ? String(sampai.value || '') : '';

    if (!from && !to) return items || [];

    return (items || []).filter(function (item) {
      var date = getItemDate(item);
      if (!date) return false;
      if (from && date < from) return false;
      if (to && date > to) return false;
      return true;
    });
  }

  function extractItems(payload) {
    if (!payload) return [];
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload.items)) return payload.items;
    if (Array.isArray(payload.data)) return payload.data;
    return [];
  }

  /**
   * Detail_JSON pada Rekap_SO_Master dapat rusak karena suntingan manual.
   * Parser ini tidak pernah melempar error agar satu sesi buruk tidak
   * menggagalkan seluruh laporan.
   *
   * @param {*} value Nilai Detail_JSON mentah.
   * @return {Array<Object>} Item detail valid.
   */
  function parseDetailJson(value) {
    try {
      var parsed = JSON.parse(String(value === undefined || value === null ? '' : value) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      return [];
    }
  }

  /**
   * Tanggal sesi SO. Prioritaskan Tanggal_SO; bila kosong turunkan dari
   * ID_SO berformat SO-M-YYYYMMDD-... / SO-B-YYYYMMDD-....
   *
   * @param {Object} row Baris Rekap_SO_Master.
   * @return {string} yyyy-MM-dd atau string kosong.
   */
  function getSoSessionDate(row) {
    if (!row) return '';

    var explicit = String(row.Tanggal_SO || '').trim().slice(0, 10);
    if (explicit) return explicit;

    var id = String(row.ID_Sesi_SO || '').trim();
    var match = id.match(/^SO-[MB]-(\d{4})(\d{2})(\d{2})-/i);
    if (match) return match[1] + '-' + match[2] + '-' + match[3];

    return String(row.Periode_SO || '').trim().slice(0, 10);
  }

  /**
   * Mengurai seluruh Detail_JSON dari SO_DASHBOARD_SUMMARY menjadi baris
   * laporan BASO. Data APPROVED/REJECTED tetap ikut karena Rekap_SO_Master
   * menyimpan riwayat historis, bukan hanya sesi PENDING_APPROVAL.
   *
   * @param {Array<Object>} rows Baris Rekap_SO_Master dari payload.items.
   * @param {string} entityCode EPIC/GEA (opsional).
   * @return {Array<Object>} Baris BASO siap dirender.
   */
  function buildBasoItems(rows, entityCode) {
    var target = String(entityCode || '').trim().toUpperCase();
    var items = [];

    (Array.isArray(rows) ? rows : []).forEach(function (row) {
      if (!row) return;

      var entitas = String(row.Entitas || '').trim().toUpperCase();
      if (target && entitas && entitas !== target) return;

      var sessionDate = getSoSessionDate(row);
      var sessionId = String(row.ID_Sesi_SO || '').trim();
      var sessionStatus = String(row.Status_Sesi || '').trim().toUpperCase();

      parseDetailJson(row.Detail_JSON).forEach(function (detail) {
        if (!detail) return;

        var idSo = String(detail.idSo || sessionId || '').trim();
        var detailDate = sessionDate || getSoSessionDate({ ID_Sesi_SO: idSo });

        items.push({
          ID_SO: idSo,
          ID_Sesi_SO: sessionId || idSo,
          Tanggal_SO: detailDate,
          Kode_SKU: String(detail.kodeSku || '').trim(),
          Nama_Barang: String(detail.namaBarang || detail.kodeSku || '').trim(),
          Stok_Sistem: detail.stokSistem === undefined ? '' : detail.stokSistem,
          Stok_Fisik: detail.stokFisik === undefined ? '' : detail.stokFisik,
          Selisih: detail.selisih === undefined ? '' : detail.selisih,
          Status_SO: String(detail.status || sessionStatus || '').trim().toUpperCase(),
          Entitas: entitas || target
        });
      });
    });

    items.sort(function (left, right) {
      var byDate = String(right.Tanggal_SO || '').localeCompare(String(left.Tanggal_SO || ''));
      if (byDate) return byDate;
      return String(right.ID_SO || '').localeCompare(String(left.ID_SO || ''));
    });

    return items;
  }

  function csvEscape(value) {
    var text = String(value === undefined || value === null ? '' : value);
    if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  /**
   * Membuat isi CSV dengan UTF-8 BOM agar Microsoft Excel langsung membaca
   * karakter Indonesia dengan benar.
   *
   * @param {Array<Object>} items Baris data.
   * @param {Array<{field: string, header: string}>} columns Definisi kolom.
   * @return {string} Konten CSV berawalan BOM.
   */
  function rawValueForExport(column, item) {
    var raw = columnValue(item, column);
    if (column && column.field === 'Jenis_Transaksi' && item && item.isVirtual) {
      var base = (raw === undefined || raw === null || raw === '') ? 'MUTASI' : String(raw);
      return base + ' [VIRTUAL]';
    }
    if (raw === undefined || raw === null || raw === '') return '';
    if (column && (column.type === 'currency' || column.type === 'number')) {
      var n = toNumber(raw);
      return Number.isFinite(n) ? n : '';
    }
    return raw;
  }

  function buildCsvContent(items, columns) {
    var cols = Array.isArray(columns) ? columns : [];
    var lines = [cols.map(function (column) { return csvEscape(column.header); }).join(',')];

    (Array.isArray(items) ? items : []).forEach(function (item) {
      lines.push(cols.map(function (column) {
        return csvEscape(rawValueForExport(column, item));
      }).join(','));
    });

    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  function buildCsvFileName() {
    var jenis = JENIS_LAPORAN[state.jenisSaatIni] || { nama: 'Laporan' };
    var now = new Date(Date.now() + 8 * 60 * 60 * 1000);
    var stamp = now.getUTCFullYear() + pad2(now.getUTCMonth() + 1) + pad2(now.getUTCDate());
    var slug = String(jenis.nama || 'Laporan').toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

    return 'LAPORAN-' + slug + '-' + (state.entityCode || 'ENTITAS') + '-' + stamp + '.csv';
  }

  function normalizeWhatsAppPhone(value) {
    var digits = String(value === undefined || value === null ? '' : value).replace(/\D+/g, '');
    if (!digits) return '';
    if (digits.indexOf('0') === 0) return '62' + digits.slice(1);
    if (digits.indexOf('62') === 0) return digits;
    if (digits.indexOf('8') === 0) return '62' + digits;
    return digits;
  }

  function formatPeriodeLabel() {
    var select = byId('laporan-periode');
    var option = select && select.options && select.selectedIndex >= 0 ? select.options[select.selectedIndex] : null;
    var period = option ? String(option.textContent || '').trim() : '';
    var dari = byId('laporan-tgl-dari');
    var sampai = byId('laporan-tgl-sampai');
    var from = dari ? String(dari.value || '') : '';
    var to = sampai ? String(sampai.value || '') : '';
    var range = (from || to) ? ((from || '-') + ' s/d ' + (to || '-')) : '';
    if (period && range) return period + ' | Rentang: ' + range;
    return period || range || '-';
  }

  function buildWhatsAppText(items, jenisKey, meta) {
    var list = Array.isArray(items) ? items : [];
    var key = String(jenisKey || state.jenisSaatIni || 'rekap-stok');
    var jenis = JENIS_LAPORAN[key] || { nama: key };
    var info = meta || {};
    var entityCode = String(info.entityCode || state.entityCode || '').toUpperCase();
    var entityName = String(info.entityName || (entityCode === 'EPIC' ? 'CV EPIC' : (entityCode === 'GEA' ? 'PT GEA' : entityCode)) || 'Gudang');
    var periodLabel = String(info.periodLabel || formatPeriodeLabel() || '-');
    var nowLabel = formatTanggalIndonesia(new Date(), 'WITA');
    var metrics = buildKpiMetrics(list, key);
    var lines = [];

    lines.push('*LAPORAN OPERASIONAL GUDANG — ' + entityName.toUpperCase() + '*');
    lines.push('Jenis: *' + (jenis.nama || key) + '*');
    lines.push('Periode: ' + periodLabel);
    lines.push('Dibuat: ' + nowLabel);
    if (info.isArchiveMode || state.isArchiveMode) lines.push('Mode: Arsip Read-Only');
    lines.push('');
    lines.push('*Ringkasan KPI*');
    metrics.forEach(function (metric) {
      lines.push('- ' + metric.label + ': ' + metric.value);
    });

    lines.push('');
    lines.push('*Rincian (' + Math.min(list.length, 15) + ' dari ' + list.length + ' baris)*');

    var detailLines = [];
    if (key === 'rekap-stok' || key === 'persediaan') {
      list.slice().sort(function (a, b) {
        return toNumber(a.Saldo_Akhir) - toNumber(b.Saldo_Akhir);
      }).slice(0, 15).forEach(function (item, idx) {
        var line = (idx + 1) + '. ' + (item.Kode_SKU || '-') + ' | ' + (item.Nama_Barang || '-') +
          ' | Awal: ' + toNumber(item.Saldo_Awal) +
          ' | Masuk: ' + toNumber(item.Masuk != null ? item.Masuk : item.Qty_Masuk) +
          ' | Keluar: ' + toNumber(item.Keluar != null ? item.Keluar : item.Qty_Keluar) +
          ' | Akhir: ' + toNumber(item.Saldo_Akhir);
        if (canViewBaso() && item.Nilai_Saldo_Akhir !== undefined && item.Nilai_Saldo_Akhir !== null && item.Nilai_Saldo_Akhir !== '') {
          line += ' | Nilai Akhir: ' + formatRupiah(item.Nilai_Saldo_Akhir);
        }
        detailLines.push(line);
      });
    } else if (key === 'mutasi' || key === 'kartu-stok') {
      list.slice(0, 15).forEach(function (item, idx) {
        detailLines.push((idx + 1) + '. ' + (item.Tanggal || '-') + ' | ' + (item.Kode_SKU || '-') + ' | ' + (item.Jenis_Transaksi || '-') + ' | Masuk: ' + toNumber(item.Qty_Masuk) + ' | Keluar: ' + toNumber(item.Qty_Keluar) + ' | Saldo: ' + toNumber(item.Saldo_Akhir));
      });
    } else if (key === 'outbound' || key === 'barang-keluar') {
      list.slice(0, 15).forEach(function (item, idx) {
        detailLines.push((idx + 1) + '. ' + (item.No_DO || '-') + ' | ' + (item.Tujuan_Customer || '-') + ' | ' + (item.Kode_SKU || '-') + ' | Qty: ' + toNumber(item.Qty) + ' | Kirim: ' + (item.Status_Kirim || '-') + ' | OTD: ' + (item.Status_OTD || '-'));
      });
    } else if (key === 'inbound' || key === 'penerimaan') {
      list.slice(0, 15).forEach(function (item, idx) {
        detailLines.push((idx + 1) + '. ' + (item.ID_Inbound || '-') + ' | ' + (item.Tanggal || '-') + ' | ' + (item.Supplier || '-') + ' | ' + (item.Kode_SKU || '-') + ' | Qty: ' + toNumber(item.Qty_RCV || item.Qty_Terima) + ' | Status: ' + (item.Status_Inbound || '-'));
      });
    } else if (key === 'baso' || key === 'so') {
      var basoItems = list.filter(function (item) { return toNumber(item.Selisih) !== 0; });
      var source = basoItems.length ? basoItems : list;
      source.slice(0, 15).forEach(function (item, idx) {
        var sel = toNumber(item.Selisih);
        var sign = sel > 0 ? '+' : '';
        var tgl = item.Tanggal_SO || item.Tanggal_Mulai || '-';
        detailLines.push((idx + 1) + '. ' + tgl + ' | ' + (item.Kode_SKU || item.ID_Sesi || '-') + ' | ' + (item.Nama_Barang || item.Status_Sesi || '-') + ' | Sistem: ' + toNumber(item.Stok_Sistem || item.Total_Item) + ' | Fisik: ' + toNumber(item.Stok_Fisik) + ' | Selisih: ' + sign + sel);
      });
      if (!basoItems.length && key === 'baso') detailLines.unshift('Tidak ada item berselisih. Contoh data:');
    } else {
      list.slice(0, 15).forEach(function (item, idx) {
        detailLines.push((idx + 1) + '. ' + JSON.stringify(item));
      });
    }

    if (!detailLines.length) detailLines.push('- Tidak ada data.');
    lines = lines.concat(detailLines);
    if (list.length > 15) lines.push('... dan ' + (list.length - 15) + ' baris lainnya.');
    lines.push('');
    lines.push('_Dikirim dari WMS Terpadu. Gunakan fitur Unduh CSV untuk rincian lengkap._');
    return lines.join('\n');
  }

  function setWhatsAppReady(itemCount) {
    var btn = byId('laporan-wa-btn');
    if (!btn) return;
    var ready = Number(itemCount) > 0;
    btn.disabled = !ready;
    btn.setAttribute('aria-disabled', ready ? 'false' : 'true');
    btn.title = ready ? 'Buka pratinjau pesan WhatsApp' : 'Tampilkan pratinjau data terlebih dahulu';
  }

  function updateWaCharCount() {
    var text = byId('laporan-wa-text');
    var counter = byId('laporan-wa-char-count');
    if (!counter) return;
    var len = text ? String(text.value || '').length : 0;
    counter.textContent = len + ' karakter';
  }

  function setPreviewActionsVisible(visible, itemCount) {
    var actions = byId('laporan-preview-actions');
    var csvButton = byId('laporan-unduh-csv');
    var excelButton = byId('laporan-unduh-excel');

    if (actions) actions.hidden = !visible;
    if (csvButton) csvButton.disabled = !visible || !(itemCount > 0);
    if (excelButton) excelButton.disabled = !visible || !(itemCount > 0);
    setWhatsAppReady(visible ? (itemCount || 0) : 0);
  }

  WMS.laporan.cetak = function () {
    if (typeof global.print === 'function') global.print();
  };

  function buildReportFileName(ext) {
    var jenis = JENIS_LAPORAN[state.jenisSaatIni] || { nama: 'Laporan' };
    var now = new Date(Date.now() + 8 * 60 * 60 * 1000);
    var stamp = now.getUTCFullYear() + pad2(now.getUTCMonth() + 1) + pad2(now.getUTCDate());
    var slug = String(jenis.nama || 'Laporan').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return 'LAPORAN-' + slug + '-' + (state.entityCode || 'ENTITAS') + '-' + stamp + '.' + (ext || 'csv');
  }

  function downloadBlob(content, fileName, mimeType) {
    var blob = new global.Blob([content], { type: mimeType });
    if (global.navigator && typeof global.navigator.msSaveOrOpenBlob === 'function') {
      global.navigator.msSaveOrOpenBlob(blob, fileName);
      return;
    }
    var url = global.URL.createObjectURL(blob);
    var link = global.document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.rel = 'noopener';
    global.document.body.appendChild(link);
    link.click();
    global.document.body.removeChild(link);
    global.setTimeout(function () { try { global.URL.revokeObjectURL(url); } catch (error) {} }, 1000);
  }

  function reportExportItems() {
    return Array.isArray(state.data) ? state.data : [];
  }

  WMS.laporan.unduhCsv = function () {
    var items = reportExportItems();
    var cols = visibleColumns(state.jenisSaatIni);

    if (!items.length) {
      if (global.alert) global.alert('Tidak ada data laporan untuk diunduh.');
      return;
    }

    downloadBlob(buildCsvContent(items, cols), buildReportFileName('csv'), 'text/csv;charset=utf-8;');
    log('Unduh CSV: ' + items.length + ' baris.');
  };

  function buildExcelContent(items, columns) {
    var cols = Array.isArray(columns) ? columns : [];
    var head = cols.map(function (c) { return '<th>' + escapeHtml(c.header) + '</th>'; }).join('');
    var body = (Array.isArray(items) ? items : []).map(function (item) {
      return '<tr>' + cols.map(function (c) {
        var raw = rawValueForExport(c, item);
        if (c && (c.type === 'currency' || c.type === 'number')) {
          var num = raw === '' ? '' : toNumber(raw);
          return '<td style="mso-number-format:\'0\';" x:num="' + escapeHtml(String(num)) + '">' + escapeHtml(String(num)) + '</td>';
        }
        return '<td style="mso-number-format:\'@\';">' + escapeHtml(String(raw == null ? '' : raw)) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    return '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">' +
      '<head><meta charset="UTF-8"><!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet><x:Name>Laporan</x:Name><x:WorksheetOptions><x:DisplayGridlines/></x:WorksheetOptions></x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]--></head>' +
      '<body><table border="1"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></body></html>';
  }

  WMS.laporan.unduhExcel = function () {
    var items = reportExportItems();
    var cols = visibleColumns(state.jenisSaatIni);

    if (!items.length) {
      if (global.alert) global.alert('Tidak ada data laporan untuk diunduh.');
      return;
    }

    downloadBlob(buildExcelContent(items, cols), buildReportFileName('xls'), 'application/vnd.ms-excel;charset=utf-8;');
    log('Unduh Excel: ' + items.length + ' baris.');
  };

  function getSelectedProduct() {
    var el = byId('laporan-produk') || byId('laporan-filter-sku');
    return el ? String(el.value || 'ALL').trim() : 'ALL';
  }

  function getSelectedDateRange() {
    var dariEl = byId('laporan-tgl-dari');
    var sampaiEl = byId('laporan-tgl-sampai');
    return {
      dari: dariEl ? String(dariEl.value || '').trim() : '',
      sampai: sampaiEl ? String(sampaiEl.value || '').trim() : ''
    };
  }

  function visibleColumns(jenis) {
    var config = JENIS_LAPORAN[jenis] || { kolom: [] };
    var cols = (config.kolom || []).slice();
    if (jenis === 'persediaan' && !canAccessHppFinance()) {
      cols = cols.filter(function (c) { return !c.financeOnly; });
    }
    return cols;
  }

  function muatDataLive(periodeLabel) {
    var jenis = JENIS_LAPORAN[state.jenisSaatIni] || {};
    var route = jenis.route;
    var table = byId('laporan-preview-table');
    var range = getSelectedDateRange();
    var produk = getSelectedProduct();

    renderPreviewHeader(periodeLabel || '');
    setPreviewActionsVisible(false, 0);
    state.reportLoaded = false;
    state.summary = null;
    state.canViewValue = false;
    state.reportPage = 1;

    if (table) {
      table.innerHTML = '<table><tbody><tr><td class="laporan-preview__table__empty">Sedang memuat data…</td></tr></tbody></table>';
    }

    if (!route) {
      renderTable([]);
      renderKpi([]);
      return Promise.resolve([]);
    }

    var useReportData = ['so', 'persediaan', 'penerimaan', 'barang-keluar', 'kartu-stok', 'baso', 'mutasi', 'rekap-stok', 'inbound', 'outbound'].indexOf(state.jenisSaatIni) !== -1;
    var params = {
      entity: state.entityCode,
      entitas: state.entityCode,
      warehouse: state.entityCode,
      jenis: jenis.reportType || state.jenisSaatIni,
      dari: range.dari,
      sampai: range.sampai,
      kodeSku: produk && produk !== 'ALL' ? produk : ''
    };

    if (state.jenisSaatIni === 'kartu-stok' || state.jenisSaatIni === 'mutasi') {
      route = 'KARTU_STOK';
      params = { entity: state.entityCode, warehouse: state.entityCode, kodeSku: produk && produk !== 'ALL' ? produk : '', dari: range.dari, sampai: range.sampai, bulan: '' };
      useReportData = false;
    }
    if (state.jenisSaatIni === 'baso') {
      route = 'SO_DASHBOARD_SUMMARY';
      params = { entity: state.entityCode, warehouse: state.entityCode, entitas: state.entityCode };
      useReportData = false;
    }
    if (state.jenisSaatIni === 'so') {
      route = 'REPORT_DATA';
      useReportData = true;
    }
    if (state.jenisSaatIni === 'persediaan' || state.jenisSaatIni === 'rekap-stok') {
      route = 'REPORT_DATA';
      params.jenis = 'persediaan';
      useReportData = true;
    }
    if (state.jenisSaatIni === 'penerimaan' || state.jenisSaatIni === 'inbound') {
      route = 'REPORT_DATA';
      params.jenis = 'penerimaan';
      useReportData = true;
    }
    if (state.jenisSaatIni === 'barang-keluar' || state.jenisSaatIni === 'outbound') {
      route = 'REPORT_DATA';
      params.jenis = 'barang-keluar';
      useReportData = true;
    }

    if (!WMS.api || typeof WMS.api.request !== 'function') {
      renderTable([]);
      renderKpi([]);
      return Promise.resolve([]);
    }

    return requestApi(route, params)
      .then(function (res) {
        var rawItems = (state.jenisSaatIni === 'baso')
          ? buildBasoItems(res && res.items, state.entityCode)
          : extractItems(res);
        var items = rawItems;
        // Server already filters date/SKU for REPORT_DATA/KARTU_STOK; keep client filter as fallback for old live routes.
        if (state.jenisSaatIni === 'baso') {
          items = applyDateFilter(rawItems);
          if (produk && produk !== 'ALL') {
            items = items.filter(function (it) { return String(it.Kode_SKU || '').toUpperCase() === String(produk).toUpperCase(); });
          }
        }
        state.data = items;
        state.reportLoaded = true;
        state.summary = res && res.summary ? res.summary : null;
        state.canViewValue = !!(res && res.canViewValue) || canAccessHppFinance();
        renderTable(items);
        renderKpi(items);
        setPreviewActionsVisible(true, items.length);
        log('Muat ' + route + ' berhasil: ' + items.length + ' baris.');
        return items;
      })
      .catch(function (error) {
        log('Gagal memuat ' + route + ': ' + (error && error.message ? error.message : error));
        state.data = [];
        state.reportLoaded = false;
        renderTable([]);
        renderKpi([]);
        setPreviewActionsVisible(false, 0);
        toast((error && error.message) || 'Gagal memuat laporan.', 'danger');
        return [];
      });
  }

  WMS.laporan.tampilkanLaporan = function () {
    var select = byId('laporan-periode-select') || byId('laporan-periode');
    var selectedValue = select ? String(select.value || 'live') : 'live';
    var selectedOption = select && select.options && select.selectedIndex >= 0 ? select.options[select.selectedIndex] : null;

    var entity = resolveSelectedEntity();
    setEntityOption(entity);
    syncEntitySwitch();
    state.canViewValue = canAccessHppFinance();
    setPreviewLoading(true);

    if (state.selectedReport) state.jenisSaatIni = state.selectedReport;

    var isArchive = isArchiveValue(selectedValue) || (selectedValue && selectedValue.indexOf('archive:') === 0);
    var range = getSelectedDateRange();
    var produk = getSelectedProduct();

    if (isArchive) {
      state.isArchiveMode = true;
      state.archiveId = selectedOption ? String(selectedOption.getAttribute('data-archive-id') || '') : '';
      state.archiveSpreadsheetId = selectedOption ? String(selectedOption.getAttribute('data-spreadsheet-id') || '') : '';

      var label = selectedOption ? selectedOption.textContent : 'Arsip';
      var url = state.archiveSpreadsheetId
        ? 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(state.archiveSpreadsheetId) + '/edit'
        : '';
      var link = url
        ? ' <a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer" style="color:#b45309;text-decoration:underline;">Buka Spreadsheet Arsip</a>'
        : '';

      showBanner('<div style="background:#fff3e0;color:#9a3412;padding:10px 14px;border-radius:8px;margin-bottom:16px;font-weight:700;">'
        + 'Mode Arsip Read-Only - ' + escapeHtml(label) + '. Data live tidak diubah.' + link
        + '</div>');

      renderPreviewHeader(label);
      state.reportPage = 1;

      var table = byId('laporan-preview-table');
      if (table) {
        table.innerHTML = '<table><tbody><tr><td class="laporan-preview__table__empty">Sedang memuat data arsip...</td></tr></tbody></table>';
      }
      renderKpi([]);
      setPreviewActionsVisible(false, 0);

      var periode = selectedOption ? String(selectedOption.getAttribute('data-periode') || '') : '';
      if (!periode) periode = selectedValue.slice('archive:'.length);

      return finishPreviewLoading(requestApi('ARCHIVE_PREVIEW', {
        periode: periode,
        entity: entity,
        jenis: state.jenisSaatIni,
        dari: range.dari,
        sampai: range.sampai,
        kodeSku: produk && produk !== 'ALL' ? produk : (byId('laporan-filter-sku') ? String(byId('laporan-filter-sku').value || '').trim() : '')
      })
        .then(function (res) {
          var payload = res || {};
          if (payload.unsupportedArchiveType) {
            state.data = [];
            state.reportLoaded = true;
            renderTable([], state.jenisSaatIni);
            renderKpi([]);
            setPreviewActionsVisible(false, 0);
            if (table) {
              table.innerHTML = '<table><tbody><tr><td class="laporan-preview__table__empty">'
                + escapeHtml(payload.message || 'Jenis laporan ini tidak tersedia dari arsip.')
                + '</td></tr></tbody></table>';
            }
            return [];
          }
          var items = extractItems(payload);
          state.data = items;
          state.reportLoaded = true;
          state.summary = payload.summary || null;
          state.canViewValue = !!payload.canViewValue || canAccessHppFinance();
          renderTable(items, state.jenisSaatIni);
          renderKpi(items);
          setPreviewActionsVisible(true, items.length);
          log('Muat ARCHIVE_PREVIEW ' + periode + ' berhasil: ' + items.length + ' baris.');
          return items;
        })
        .catch(function (error) {
          log('Gagal memuat arsip: ' + (error && error.message ? error.message : error));
          state.data = [];
          state.reportLoaded = false;
          renderTable([], state.jenisSaatIni);
          renderKpi([]);
          setPreviewActionsVisible(false, 0);
          if (table) {
            table.innerHTML = '<table><tbody><tr><td class="laporan-preview__table__empty">'
              + escapeHtml(error && error.message ? error.message : 'Gagal memuat data arsip.')
              + '</td></tr></tbody></table>';
          }
          toast((error && error.message) || 'Gagal memuat data arsip.', 'danger');
          return [];
        }));
    }

    state.isArchiveMode = false;
    state.archiveId = '';
    state.archiveSpreadsheetId = '';
    showBanner('');

    var activePeriod = state.activePeriod || getActivePeriodFromClient();
    var activeLabel = 'Periode Aktif - ' + (activePeriod.label || '');
    if (range.dari || range.sampai) {
      activeLabel += ' | Filter: ' + (range.dari || '...') + ' s/d ' + (range.sampai || '...');
    }
    if (produk && produk !== 'ALL') {
      activeLabel += ' | SKU: ' + produk;
    }

    return finishPreviewLoading(muatDataLive(activeLabel));
  };

  // Alias kompatibilitas lama
  WMS.laporan.tampilkanPratinjau = WMS.laporan.tampilkanLaporan;

  /* ========================================================================
   * TTD (tanda tangan)
   * ===================================================================== */

  function readTTDStore() {
    try {
      var raw = global.localStorage.getItem(STORAGE_KEYS.TTD);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (error) {
      return {};
    }
  }

  function writeTTDStore(value) {
    try {
      global.localStorage.setItem(STORAGE_KEYS.TTD, JSON.stringify(value || {}));
      return true;
    } catch (error) {
      log('Gagal menyimpan TTD ke localStorage: ' + (error && error.message ? error.message : error));
      return false;
    }
  }

  function getDefaultTTD() {
    var today = formatTanggalIndonesia(new Date());
    return {
      pengaju: { nama: '', jabatan: 'Warehouse Supervisor', kotaTanggal: today, gambar: '' },
      hod: { nama: '', jabatan: 'Head of Department', kotaTanggal: today, gambar: '' }
    };
  }

  function mergeTTD(stored) {
    var defaults = getDefaultTTD();
    var source = stored && typeof stored === 'object' ? stored : {};

    return {
      pengaju: Object.assign({}, defaults.pengaju, source.pengaju || {}),
      hod: Object.assign({}, defaults.hod, source.hod || {})
    };
  }

  function fillTTDInputs(data) {
    var map = [
      ['ttd-pengaju-nama', data.pengaju.nama],
      ['ttd-pengaju-jabatan', data.pengaju.jabatan],
      ['ttd-pengaju-kotatgl', data.pengaju.kotaTanggal],
      ['ttd-hod-nama', data.hod.nama],
      ['ttd-hod-jabatan', data.hod.jabatan],
      ['ttd-hod-kotatgl', data.hod.kotaTanggal]
    ];

    map.forEach(function (entry) {
      var input = byId(entry[0]);
      if (input) input.value = entry[1] || '';
    });
  }

  function applyTTDDefaults() {
    var data = mergeTTD(readTTDStore());
    fillTTDInputs(data);
    return data;
  }

  function renderTTD() {
    var container = byId('laporan-ttd-preview');
    if (!container) return;

    var data = mergeTTD(readTTDStore());
    var entity = state.entity || {};
    var entityName = entity.company || entity.name || state.entityCode || 'Gudang';

    function block(side) {
      var person = data[side];
      var image = person.gambar
        ? '<img src="' + escapeHtml(person.gambar) + '" alt="TTD" style="max-height:64px;max-width:160px;object-fit:contain;margin:8px auto;display:block;">'
        : '<div style="height:64px;"></div>';

      return '<div style="flex:1;text-align:center;padding:0 12px;">'
        + '<div style="font-size:12px;color:#475569;margin-bottom:4px;">' + escapeHtml(entityName) + '</div>'
        + image
        + '<div style="border-top:1px solid #0f172a;margin:0 auto;padding-top:6px;max-width:220px;font-weight:700;">'
        + escapeHtml(person.nama || '................................')
        + '</div>'
        + '<div style="font-size:12px;color:#475569;">' + escapeHtml(person.jabatan || '') + '</div>'
        + '<div style="font-size:12px;color:#475569;margin-top:4px;">' + escapeHtml(person.kotaTanggal || '') + '</div>'
        + '</div>';
    }

    container.innerHTML = '<div style="display:flex;justify-content:space-between;gap:24px;margin-top:32px;padding:16px 8px;border-top:1px solid #e2e8f0;">'
      + block('pengaju')
      + block('hod')
      + '</div>';
  }

  function readImageFile(input, callback) {
    if (!input || !input.files || !input.files.length) {
      callback('');
      return;
    }

    var file = input.files[0];

    if (file.size > 2 * 1024 * 1024) {
      if (global.alert) global.alert('Ukuran gambar TTD maksimal 2MB.');
      callback('');
      return;
    }

    if (typeof global.FileReader !== 'function') {
      callback('');
      return;
    }

    var reader = new global.FileReader();
    reader.onload = function () {
      callback(String(reader.result || ''));
    };
    reader.onerror = function () {
      callback('');
    };
    reader.readAsDataURL(file);
  }

  WMS.laporan.simpanTTD = function () {
    function valueOf(id) {
      var input = byId(id);
      return input ? String(input.value || '').trim() : '';
    }

    var next = {
      pengaju: {
        nama: valueOf('ttd-pengaju-nama'),
        jabatan: valueOf('ttd-pengaju-jabatan') || 'Warehouse Supervisor',
        kotaTanggal: valueOf('ttd-pengaju-kotatgl') || formatTanggalIndonesia(new Date()),
        gambar: (mergeTTD(readTTDStore()).pengaju || {}).gambar || ''
      },
      hod: {
        nama: valueOf('ttd-hod-nama'),
        jabatan: valueOf('ttd-hod-jabatan') || 'Head of Department',
        kotaTanggal: valueOf('ttd-hod-kotatgl') || formatTanggalIndonesia(new Date()),
        gambar: (mergeTTD(readTTDStore()).hod || {}).gambar || ''
      }
    };

    var pending = 2;
    var failed = false;

    function done() {
      pending--;
      if (pending > 0) return;

      if (!failed) {
        var saved = writeTTDStore(next);
        if (!saved) {
          if (global.alert) global.alert('TTD tersimpan untuk sesi ini, tetapi localStorage penuh. Hapus salah satu gambar TTD.');
        }
      }

      renderTTD();
      WMS.laporan.tutupPengaturanTTD();
      log('Pengaturan TTD disimpan.');
    }

    readImageFile(byId('ttd-pengaju-gambar'), function (dataUrl) {
      if (dataUrl) next.pengaju.gambar = dataUrl;
      done();
    });

    readImageFile(byId('ttd-hod-gambar'), function (dataUrl) {
      if (dataUrl) next.hod.gambar = dataUrl;
      done();
    });
  };

  WMS.laporan.hapusTTDPengaju = function () {
    var data = mergeTTD(readTTDStore());
    data.pengaju.gambar = '';
    writeTTDStore(data);

    var input = byId('ttd-pengaju-gambar');
    if (input) input.value = '';
    renderTTD();
  };

  WMS.laporan.hapusTTDHod = function () {
    var data = mergeTTD(readTTDStore());
    data.hod.gambar = '';
    writeTTDStore(data);

    var input = byId('ttd-hod-gambar');
    if (input) input.value = '';
    renderTTD();
  };

  WMS.laporan.bukaPengaturanTTD = function () {
    if (!canManageArchive()) {
      if (global.alert) {
        global.alert('Hanya untuk role STAFF, SUPERVISOR, atau HOD.');
      }
      return;
    }

    applyTTDDefaults();

    var modal = byId('laporan-ttd-modal');
    if (modal) {
      modal.classList.add('is-open');
      modal.setAttribute('aria-hidden', 'false');
    }
  };

  WMS.laporan.tutupPengaturanTTD = function () {
    var modal = byId('laporan-ttd-modal');
    if (modal) {
      modal.classList.remove('is-open');
      modal.setAttribute('aria-hidden', 'true');
    }
  };

  function getStoredWaPhone() {
    try { return String(global.localStorage.getItem(STORAGE_KEYS.WA_PHONE) || ''); } catch (error) { return ''; }
  }

  function storeWaPhone(value) {
    try { global.localStorage.setItem(STORAGE_KEYS.WA_PHONE, String(value || '')); } catch (error) {}
  }

  WMS.laporan.bukaModalWhatsApp = function () {
    var items = Array.isArray(state.data) ? state.data : [];
    if (!items.length) {
      toast('Tampilkan pratinjau data terlebih dahulu sebelum mengirim WhatsApp.', 'warning');
      return;
    }
    var modal = byId('laporan-wa-modal');
    var textEl = byId('laporan-wa-text');
    var phoneEl = byId('laporan-wa-phone');
    var message = buildWhatsAppText(items, state.jenisSaatIni, {
      entityCode: state.entityCode,
      periodLabel: formatPeriodeLabel(),
      isArchiveMode: state.isArchiveMode
    });
    if (textEl) textEl.value = message;
    if (phoneEl && !String(phoneEl.value || '').trim()) phoneEl.value = getStoredWaPhone();
    updateWaCharCount();
    if (modal) {
      modal.classList.add('is-open');
      modal.setAttribute('aria-hidden', 'false');
    }
  };

  WMS.laporan.tutupModalWhatsApp = function () {
    var modal = byId('laporan-wa-modal');
    if (modal) {
      modal.classList.remove('is-open');
      modal.setAttribute('aria-hidden', 'true');
    }
  };

  WMS.laporan.salinPesanWhatsApp = function () {
    var textEl = byId('laporan-wa-text');
    var text = textEl ? String(textEl.value || '') : '';
    if (!text) { toast('Pesan WhatsApp masih kosong.', 'warning'); return; }
    if (global.navigator && global.navigator.clipboard && typeof global.navigator.clipboard.writeText === 'function') {
      global.navigator.clipboard.writeText(text).then(function () {
        toast('Pesan WhatsApp berhasil disalin.', 'success');
      }).catch(function () {
        fallbackCopyText(text);
      });
      return;
    }
    fallbackCopyText(text);
  };

  function fallbackCopyText(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'readonly');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      toast(ok ? 'Pesan WhatsApp berhasil disalin.' : 'Gagal menyalin pesan.', ok ? 'success' : 'danger');
    } catch (error) {
      toast('Gagal menyalin pesan WhatsApp.', 'danger');
    }
  }

  WMS.laporan.kirimWhatsApp = function () {
    var textEl = byId('laporan-wa-text');
    var phoneEl = byId('laporan-wa-phone');
    var text = textEl ? String(textEl.value || '') : '';
    if (!text) { toast('Pesan WhatsApp masih kosong.', 'warning'); return; }
    var normalized = normalizeWhatsAppPhone(phoneEl ? phoneEl.value : '');
    if (phoneEl) phoneEl.value = normalized;
    storeWaPhone(normalized);
    var url = normalized
      ? 'https://wa.me/' + encodeURIComponent(normalized) + '?text=' + encodeURIComponent(text)
      : 'https://wa.me/?text=' + encodeURIComponent(text);
    global.open(url, '_blank', 'noopener');
  };

  /* ========================================================================
   * Jenis laporan & inisialisasi
   * ===================================================================== */

  WMS.laporan.switchType = function (button) {
    var type = button && button.getAttribute ? button.getAttribute('data-type') : '';

    if (!type || !JENIS_LAPORAN[type]) return;

    state.jenisSaatIni = type;
    setWhatsAppReady(0);

    var tabs = queryAll('#laporan-tabs .laporan-tab');
    Array.prototype.forEach.call(tabs, function (tab) {
      tab.classList.toggle('is-active', tab === button);
    });

    try {
      global.localStorage.setItem(STORAGE_KEYS.JENIS, type);
    } catch (error) {
      // abaikan
    }

    WMS.laporan.tampilkanPratinjau();
  };

  function formatRupiah(value) {
    var amount = toNumber(value);
    return 'Rp ' + Math.round(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  function canAccessHppFinance() {
    return !!(WMS.auth && typeof WMS.auth.canAccessHppFinance === 'function' && WMS.auth.canAccessHppFinance());
  }

  function syncHppButtonVisibility() {
    var btn = byId('laporan-hpp-open-btn');
    if (!btn) return;
    var allowed = canAccessHppFinance();
    btn.style.display = allowed ? '' : 'none';
    btn.disabled = !allowed;
  }

  function setHppStatus(message, isError) {
    var el = byId('laporan-hpp-status');
    if (!el) return;
    el.textContent = message || '';
    el.style.color = isError ? '#b91c1c' : '';
  }

  function lookupMasterNamaBarang_(kodeSku) {
    var sku = String(kodeSku || '').trim().toUpperCase();
    if (!sku) return '';
    try {
      if (WMS.master && typeof WMS.master.find === 'function') {
        var found = WMS.master.find(sku);
        if (found) return String(found.Nama_Barang || found.namaBarang || '').trim();
      }
      if (WMS.master && Array.isArray(WMS.master.data)) {
        for (var i = 0; i < WMS.master.data.length; i++) {
          var row = WMS.master.data[i] || {};
          var rowSku = String(row.Kode_SKU || row.kodeSku || '').trim().toUpperCase();
          if (rowSku === sku) return String(row.Nama_Barang || row.namaBarang || '').trim();
        }
      }
    } catch (e) {}
    return '';
  }

  function hppInputValue(item, skuRaw, override, hargaAktif) {
    if (Object.prototype.hasOwnProperty.call(hppDraftMap, skuRaw)) {
      return String(hppDraftMap[skuRaw]);
    }
    if (override > 0) return String(Math.round(override));
    if (hargaAktif > 0) return String(Math.round(hargaAktif));
    return '';
  }

  function hppRowsMarkup(items) {
    return (Array.isArray(items) ? items : []).map(function (item, index) {
      var skuRaw = String(item.Kode_SKU || item.kodeSku || '').trim();
      var sku = escapeHtml(skuRaw);
      var nama = escapeHtml(item.Nama_Barang || item.namaBarang || lookupMasterNamaBarang_(skuRaw) || '-');
      var qtyAktif = toNumber(item.Qty_Layer_Aktif != null ? item.Qty_Layer_Aktif : item.qtyLayerAktif);
      var qtyKarantina = toNumber(item.Qty_Layer_Karantina != null ? item.Qty_Layer_Karantina : item.qtyLayerKarantina);
      var qtyTotal = qtyAktif + qtyKarantina;
      var hargaAktif = toNumber(item.Harga_HPP_Aktif != null ? item.Harga_HPP_Aktif : item.hargaHppAktif);
      var override = toNumber(item.Harga_HPP_Override != null ? item.Harga_HPP_Override : item.hargaHppOverride);
      var nilai = toNumber(item.Nilai_Persediaan != null ? item.Nilai_Persediaan : item.nilaiPersediaan);
      var status = escapeHtml(item.Status || item.status || '-');
      var inputValue = hppInputValue(item, skuRaw, override, hargaAktif);

      return '<tr data-hpp-row="' + index + '" data-sku="' + sku + '">' +
        '<td>' + sku + '</td>' +
        '<td>' + nama + '</td>' +
        '<td class="num">' + escapeHtml(String(qtyTotal)) + '</td>' +
        '<td class="num">' + escapeHtml(formatRupiah(hargaAktif)) + '</td>' +
        '<td class="num"><input class="input" type="number" min="0" step="1" data-hpp-input="' + sku + '" value="' + escapeHtml(inputValue) + '" style="width:140px;max-width:100%;"></td>' +
        '<td class="num">' + escapeHtml(formatRupiah(nilai)) + '</td>' +
        '<td>' + status + '</td>' +
        '<td><button type="button" class="btn btn--ghost btn--sm" data-hpp-save="' + sku + '">Simpan HPP</button></td>' +
      '</tr>';
    }).join('');
  }

  function applyHppPage(items) {
    var list = Array.isArray(items) ? items : [];
    var tbody = byId('laporan-hpp-tbody');
    var container = byId('laporan-hpp-pagination');
    var meta = paginateWithUi(list, state.hppPage, state.hppPageSize);
    state.hppPage = meta.page;
    state.hppPageSize = meta.pageSize;

    if (tbody && typeof tbody.querySelectorAll === 'function') {
      var rows = tbody.querySelectorAll('tr[data-hpp-row]');
      var start = meta.start - 1;
      var end = meta.end;
      Array.prototype.forEach.call(rows, function (row, index) {
        setRowPaged(row, index < start || index >= end);
      });
    }

    renderPaginationWithUi(container, meta, { label: 'SKU' });
  }

  function bindHppPagination() {
    var container = byId('laporan-hpp-pagination');
    if (!container) return;
    bindPaginationWithUi(container, {
      onPageChange: function (page) {
        state.hppPage = page;
        applyHppPage(state.hppItems);
      },
      onPageSizeChange: function (size) {
        state.hppPageSize = size;
        state.hppPage = 1;
        applyHppPage(state.hppItems);
      }
    });
  }

  function renderHppRows(items) {
    var tbody = byId('laporan-hpp-tbody');
    if (!tbody) return;

    var list = Array.isArray(items) ? items : [];
    state.hppItems = list;
    WMS.laporan._lastHppItems = list;

    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="8" class="muted" style="text-align:center;padding:16px;">Belum ada data HPP untuk entitas ini.</td></tr>';
      renderPaginationWithUi(byId('laporan-hpp-pagination'), { total: 0 }, { label: 'SKU' });
      return;
    }

    tbody.innerHTML = hppRowsMarkup(list);
    bindHppPagination();
    applyHppPage(list);
  }

  WMS.laporan.muatMasterHpp = async function () {
    if (!canAccessHppFinance()) {
      setHppStatus('Akses HPP tidak tersedia untuk role ini.', true);
      return;
    }

    var entity = resolveSelectedEntity();
    setHppStatus('Memuat Master HPP ' + entity + '...', false);

    try {
      var result = await requestApi('HPP_LIST', { entitas: entity });
      var items = Array.isArray(result && result.items) ? result.items : (Array.isArray(result) ? result : []);
      state.hppPage = 1;
      hppDraftMap = {};
      renderHppRows(items);
      var subtitle = byId('laporan-hpp-subtitle');
      if (subtitle) subtitle.textContent = 'Kelola HPP FIFO aktif dan saldo awal untuk entitas ' + entity + '.';
      setHppStatus('Data HPP dimuat (' + items.length + ' SKU).', false);
      return items;
    } catch (error) {
      renderHppRows([]);
      setHppStatus((error && error.message) || 'Gagal memuat Master HPP.', true);
      throw error;
    }
  };

  WMS.laporan.bukaHppModal = function () {
    if (!canAccessHppFinance()) {
      showToast('Akses Master HPP hanya untuk Supervisor/HOD/Finance.', 'warn');
      return;
    }
    syncEntityContextFromShell();
    // Non-blocking: muat master agar fallback Nama_Barang tersedia.
    try {
      if (WMS.master && typeof WMS.master.load === 'function') {
        var p = WMS.master.load();
        if (p && typeof p.then === 'function') {
          p.then(function () {
            if (WMS.laporan && Array.isArray(WMS.laporan._lastHppItems) && WMS.laporan._lastHppItems.length) {
              renderHppRows(WMS.laporan._lastHppItems);
            }
          }).catch(function () {});
        }
      }
    } catch (e) {}
    var modal = byId('laporan-hpp-modal');
    if (!modal) return;
    modal.classList.add('is-open');
    modal.setAttribute('aria-hidden', 'false');
    WMS.laporan.muatMasterHpp().catch(function () {});
  };

  WMS.laporan.tutupHppModal = function () {
    var modal = byId('laporan-hpp-modal');
    if (modal) {
      modal.classList.remove('is-open');
      modal.setAttribute('aria-hidden', 'true');
    }
  };

  async function simpanHppSku(kodeSku) {
    var skuKey = String(kodeSku || '').trim();
    var input = byId('laporan-hpp-tbody') ? byId('laporan-hpp-tbody').querySelector('[data-hpp-input="' + CSS.escape(skuKey) + '"]') : null;
    // CSS.escape may not exist in old env; fallback
    if (!input && byId('laporan-hpp-tbody')) {
      var inputs = byId('laporan-hpp-tbody').querySelectorAll('[data-hpp-input]');
      Array.prototype.forEach.call(inputs, function (el) {
        if (String(el.getAttribute('data-hpp-input') || '') === skuKey) input = el;
      });
    }
    var harga = input
      ? toNumber(input.value)
      : toNumber(Object.prototype.hasOwnProperty.call(hppDraftMap, skuKey) ? hppDraftMap[skuKey] : NaN);
    if (!(harga >= 0) || !skuKey) {
      toast('Harga HPP tidak valid.', 'warning');
      return;
    }
    setHppStatus('Menyimpan HPP ' + skuKey + '...', false);
    await requestApi('HPP_UPSERT', {
      entitas: resolveSelectedEntity(),
      kodeSku: skuKey,
      hargaHpp: harga,
      hargaHppOverride: harga,
      pakaiOverride: true,
      updateOpeningLayer: true
    });
    delete hppDraftMap[skuKey];
    toast('HPP ' + skuKey + ' berhasil disimpan.', 'success');
    await WMS.laporan.muatMasterHpp();
  }

  function bindReportFilterReset() {
    if (state.reportFilterBound) return;
    state.reportFilterBound = true;

    function resetReportPage() {
      state.reportPage = 1;
      // Jika data sudah dimuat, cukup geser tampilan halaman tanpa memuat ulang API.
      if (state.reportLoaded && Array.isArray(state.reportItems) && state.reportItems.length) {
        applyReportPage(state.reportItems);
      }
    }

    // Input teks (mis. filter SKU) di-debounce agar tabel tidak dirender ulang
    // pada setiap ketikan; perubahan tanggal/select tetap langsung.
    var debouncedResetReportPage = (WMS.ui && typeof WMS.ui.debounce === 'function')
      ? WMS.ui.debounce(resetReportPage, 250)
      : resetReportPage;

    ['laporan-dari', 'laporan-sampai', 'laporan-filter-sku', 'laporan-produk', 'laporan-periode', 'laporan-periode-select'].forEach(function (id) {
      var el = byId(id);
      if (!el || el.__reportPageBound) return;
      el.__reportPageBound = true;
      el.addEventListener('change', resetReportPage);
      el.addEventListener('input', debouncedResetReportPage);
    });
  }

  function bindHppModal() {
    var closeButtons = queryAll('[data-hpp-close]');
    Array.prototype.forEach.call(closeButtons, function (button) {
      if (button.getAttribute('data-bound') === '1') return;
      button.setAttribute('data-bound', '1');
      button.addEventListener('click', function () { WMS.laporan.tutupHppModal(); });
    });

    var refreshBtn = byId('laporan-hpp-refresh-btn');
    if (refreshBtn && refreshBtn.getAttribute('data-bound') !== '1') {
      refreshBtn.setAttribute('data-bound', '1');
      refreshBtn.addEventListener('click', function () { WMS.laporan.muatMasterHpp().catch(function () {}); });
    }

    var initBtn = byId('laporan-hpp-init-btn');
    if (initBtn && initBtn.getAttribute('data-bound') !== '1') {
      initBtn.setAttribute('data-bound', '1');
      initBtn.addEventListener('click', async function () {
        if (!canAccessHppFinance()) return;
        if (!global.confirm('Tarik saldo awal dari Stok_Gudang untuk entitas ' + resolveSelectedEntity() + '? Layer OPENING yang sudah ada tidak akan digandakan.')) return;
        initBtn.disabled = true;
        setHppStatus('Membuat saldo awal HPP...', false);
        try {
          var result = await requestApi('HPP_INIT_OPENING', { entitas: resolveSelectedEntity() });
          toast('Saldo awal HPP diproses. Dibuat: ' + toNumber(result && result.created) + ', dilewati: ' + toNumber(result && result.skipped) + '.', 'success');
          await WMS.laporan.muatMasterHpp();
        } catch (error) {
          setHppStatus((error && error.message) || 'Gagal membuat saldo awal HPP.', true);
          toast((error && error.message) || 'Gagal membuat saldo awal HPP.', 'error');
        } finally {
          initBtn.disabled = false;
        }
      });
    }

    var reconcileBtn = byId('laporan-reconcile-transfer-btn');
    if (reconcileBtn && reconcileBtn.getAttribute('data-bound') !== '1') {
      reconcileBtn.setAttribute('data-bound', '1');
      reconcileBtn.addEventListener('click', async function () {
        if (!canAccessHppFinance()) return;
        if (!global.confirm('Jalankan rekonsiliasi Transfer & HPP untuk entitas aktif? Proses ini akan merapikan baris TRANSFER_OUT historis dan melengkapi HPP transfer yang tertinggal.')) return;
        reconcileBtn.disabled = true;
        setHppStatus('Merekonsiliasi transfer & HPP...', false);
        try {
          var result = await requestApi('TRANSFER_HPP_RECONCILE', { entitas: resolveSelectedEntity() });
          var msg = 'Rekonsiliasi selesai. Kartu TRANSFER_OUT diperbaiki: ' + toNumber(result && result.kartuTransferAdjusted) +
            ', HPP Mutasi dibuat: ' + toNumber(result && result.hppMutasiCreated) +
            ', HPP Layer dibuat: ' + toNumber(result && result.hppLayerCreated) + '.';
          toast(msg, 'success');
          setHppStatus(msg, false);
          await WMS.laporan.muatMasterHpp();
        } catch (error) {
          setHppStatus((error && error.message) || 'Gagal rekonsiliasi transfer & HPP.', true);
          toast((error && error.message) || 'Gagal rekonsiliasi transfer & HPP.', 'error');
        } finally {
          reconcileBtn.disabled = false;
        }
      });
    }

    var tbody = byId('laporan-hpp-tbody');
    if (tbody && tbody.getAttribute('data-bound') !== '1') {
      tbody.setAttribute('data-bound', '1');
      tbody.addEventListener('input', function (event) {
        var input = event.target && event.target.closest ? event.target.closest('[data-hpp-input]') : null;
        if (!input) return;
        var sku = String(input.getAttribute('data-hpp-input') || '');
        if (sku) hppDraftMap[sku] = String(input.value);
      });
      tbody.addEventListener('click', function (event) {
        var btn = event.target && event.target.closest ? event.target.closest('[data-hpp-save]') : null;
        if (!btn) return;
        var sku = btn.getAttribute('data-hpp-save');
        btn.disabled = true;
        simpanHppSku(sku).catch(function (error) {
          setHppStatus((error && error.message) || 'Gagal menyimpan HPP.', true);
          toast((error && error.message) || 'Gagal menyimpan HPP.', 'error');
        }).finally(function () { btn.disabled = false; });
      });
    }
  }

  function bindModalClose() {
    var buttons = queryAll('[data-ttd-close]');
    Array.prototype.forEach.call(buttons, function (button) {
      if (button.getAttribute('data-bound') === '1') return;
      button.setAttribute('data-bound', '1');
      button.addEventListener('click', function () {
        WMS.laporan.tutupPengaturanTTD();
      });
    });

    var waButtons = queryAll('[data-wa-close]');
    Array.prototype.forEach.call(waButtons, function (button) {
      if (button.getAttribute('data-bound') === '1') return;
      button.setAttribute('data-bound', '1');
      button.addEventListener('click', function () {
        WMS.laporan.tutupModalWhatsApp();
      });
    });

    var hppButtons = queryAll('[data-hpp-close]');
    Array.prototype.forEach.call(hppButtons, function (button) {
      if (button.getAttribute('data-bound') === '1') return;
      button.setAttribute('data-bound', '1');
      button.addEventListener('click', function () {
        WMS.laporan.tutupHppModal();
      });
    });
  }

  function bindWhatsAppUi() {
    var waBtn = byId('laporan-wa-btn');
    if (waBtn && waBtn.getAttribute('data-bound') !== '1') {
      waBtn.setAttribute('data-bound', '1');
      waBtn.addEventListener('click', function () {
        WMS.laporan.bukaModalWhatsApp();
      });
    }

    var copyBtn = byId('laporan-wa-copy');
    if (copyBtn && copyBtn.getAttribute('data-bound') !== '1') {
      copyBtn.setAttribute('data-bound', '1');
      copyBtn.addEventListener('click', function () { WMS.laporan.salinPesanWhatsApp(); });
    }

    var sendBtn = byId('laporan-wa-send');
    if (sendBtn && sendBtn.getAttribute('data-bound') !== '1') {
      sendBtn.setAttribute('data-bound', '1');
      sendBtn.addEventListener('click', function () { WMS.laporan.kirimWhatsApp(); });
    }

    var textEl = byId('laporan-wa-text');
    if (textEl && textEl.getAttribute('data-bound') !== '1') {
      textEl.setAttribute('data-bound', '1');
      textEl.addEventListener('input', updateWaCharCount);
    }

    var phoneEl = byId('laporan-wa-phone');
    if (phoneEl && phoneEl.getAttribute('data-bound') !== '1') {
      phoneEl.setAttribute('data-bound', '1');
      phoneEl.value = getStoredWaPhone();
      phoneEl.addEventListener('change', function () {
        phoneEl.value = normalizeWhatsAppPhone(phoneEl.value);
        storeWaPhone(phoneEl.value);
      });
    }

    setWhatsAppReady(Array.isArray(state.data) ? state.data.length : 0);
    updateWaCharCount();
  }

  WMS.laporan.init = function (options) {
    var config = options || {};

    if (state.initialized && !config.force) {
      return Promise.resolve(state.archives);
    }

    if (config.root && config.root.nodeType === 1) {
      state.root = config.root;
    } else if (!config.root) {
      state.root = null;
    }

    state.initialized = true;

    var savedEntity = '';
    var savedJenis = '';

    try {
      savedEntity = String(global.localStorage.getItem(STORAGE_KEYS.ENTITAS) || '').toUpperCase();
      savedJenis = String(global.localStorage.getItem(STORAGE_KEYS.JENIS) || '');
    } catch (error) {
      savedEntity = '';
      savedJenis = '';
    }

    // SPA shell (pt-gea/cv-epic) = konteks gudang aktif portal adalah sumber
    // otoritatif tertinggi agar tidak nyangkut entitas/localStorage portal lain.
    // Standalone (laporan.html) tetap: ?from -> localStorage/sesi -> fallback.
    var shellEntity = resolveShellEntity();
    var inSpa = !!getRoot() || !!shellEntity;
    var urlEntity = readUrlEntity();
    var entity;
    if (inSpa && shellEntity) {
      entity = shellEntity;
    } else {
      entity = urlEntity ||
        (savedEntity === 'EPIC' || savedEntity === 'GEA' ? savedEntity : resolveSelectedEntity());
    }

    applyEntityContext(entity);
    setEntityOption(entity);

    // Inisialisasi sesi SEBELUM request API agar token otomatis disisipkan.
    ensureApiSession();
    bindSessionEvents();
    updateSessionBadge();
    state.userRole = getUserRole();
    // Pastikan DOM/banner/state terkunci ke entitas shell aktif pada mode SPA.
    syncEntityContextFromShell({ fallback: entity });

    if (savedJenis && JENIS_LAPORAN[savedJenis]) {
      state.jenisSaatIni = savedJenis;
      var activeTab = queryOne('#laporan-tabs .laporan-tab[data-type="' + savedJenis + '"]');
      if (activeTab) {
        Array.prototype.forEach.call(queryAll('#laporan-tabs .laporan-tab'), function (tab) {
          tab.classList.toggle('is-active', tab === activeTab);
        });
      }
    }

    syncBasoTabVisibility();
    syncHppButtonVisibility();
    applyTTDDefaults();
    renderTTD();
    bindModalClose();
    bindWhatsAppUi();
    bindHppModal();
    bindReportFilterReset();
    bindReportMenu();
    syncEntitySwitch();

    // Fase 3: selalu mulai dari menu kartu (data baru dimuat saat klik Tampilkan Laporan)
    showReportMenu();
    if (state.jenisSaatIni && JENIS_LAPORAN[state.jenisSaatIni]) {
      // keep last selected type for when user opens a card later, but do not auto-load
    }

    log('init selesai untuk entitas ' + entity + '.');

    return WMS.laporan.loadArchiveList().then(function () {
      if (state.archives.length === 0) {
        var status = byId('laporan-periode-status');
        if (status) {
          status.textContent = 'Belum ada arsip bulanan. Menampilkan bulan berjalan.';
        }
      }
      return state.archives;
    });
  };

  /* ========================================================================
   * Ekspor helper untuk unit test & integrasi laporan
   * ===================================================================== */

  /**
   * Dipakai modul SPA saat logout/remount: panel mungkin sudah dikosongkan
   * oleh core-router, sehingga state initialized perlu direset.
   */
  WMS.laporan.reset = function () {
    state.initialized = false;
    state.root = null;
    state.loaded = false;
    state.data = [];
    state.reportItems = [];
    state.reportPage = 1;
    state.reportLoaded = false;
    state.reportFilterBound = false;
  };

  WMS.laporan.syncShellEntity = syncEntityContextFromShell;
  WMS.laporan.resolveShellEntity = resolveShellEntity;
  WMS.laporan.buildBasoItems = buildBasoItems;
  WMS.laporan.columnValue = columnValue;
  WMS.laporan.formatDisplayValue = formatDisplayValue;
  WMS.laporan.rawValueForExport = rawValueForExport;
  WMS.laporan.JENIS_LAPORAN = JENIS_LAPORAN;
  WMS.laporan.buildCsvContent = buildCsvContent;
  WMS.laporan.buildExcelContent = buildExcelContent;
  WMS.laporan.parseDetailJson = parseDetailJson;
  WMS.laporan.buildWhatsAppText = buildWhatsAppText;
  WMS.laporan.normalizeWhatsAppPhone = normalizeWhatsAppPhone;
  WMS.laporan._test = {
    jenisLaporan: JENIS_LAPORAN,
    buildBasoItems: buildBasoItems,
    buildCsvContent: buildCsvContent,
    buildExcelContent: buildExcelContent,
    parseDetailJson: parseDetailJson,
    buildWhatsAppText: buildWhatsAppText,
    normalizeWhatsAppPhone: normalizeWhatsAppPhone,
    buildKpiMetrics: buildKpiMetrics,
    renderTable: renderTable,
    getState: function () { return state; },
    getExportItems: reportExportItems,
    setReportData: function (items) { state.data = Array.isArray(items) ? items : []; },
    hppRowsMarkup: hppRowsMarkup,
    renderHppRows: renderHppRows,
    setHppDraft: function (sku, value) { hppDraftMap[String(sku || '').trim()] = String(value == null ? '' : value); },
    getHppDraftMap: function () { return hppDraftMap; },
    clearHppDraft: function () { hppDraftMap = {}; }
  };

  /* ========================================================================
   * Bootstrap
   * ===================================================================== */

  if (typeof document !== 'undefined') {
    bindSessionEvents();
    updateSessionBadge();

    // Halaman standalone (laporan.html) melakukan auto-init. Di SPA,
    // js/mod-laporan.js yang memanggil init({ root: panel }) setelah panel
    // modul dirender agar tidak ada inisialisasi sebelum DOM tersedia.
    var standalone = document.body && document.body.classList &&
      document.body.classList.contains('laporan-shell');

    if (standalone) {
      // Skrip dimuat di akhir body: tetapkan konteks entitas sebelum
      // core-router boot (DOMContentLoaded) memanggil auth.init().
      applyEntityContext(resolveContextEntity());

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
          WMS.laporan.init();
        });
      } else {
        WMS.laporan.init();
      }
    }
  }
})(window);
