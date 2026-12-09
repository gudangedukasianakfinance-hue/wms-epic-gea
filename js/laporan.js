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

  var ROLE_DITERIMA = ['STAFF', 'SUPERVISOR', 'SPV', 'HOD'];

  var state = {
    root: null,
    entityCode: '',
    entity: null,
    jenisSaatIni: 'rekap-stok',
    isArchiveMode: false,
    archiveId: '',
    archiveSpreadsheetId: '',
    activePeriod: null,
    archives: [],
    loaded: false,
    initialized: false,
    sessionEventsBound: false,
    userRole: '',
    data: []
  };

  /**
   * Definisi tiap jenis laporan: nama tampilan, route backend, dan kolom.
   * Route sengaja memakai endpoint yang sudah ada di backend-gas/Code.gs,
   * bukan REPORT_DATA yang tidak pernah didaftarkan.
   */
  var JENIS_LAPORAN = {
    'rekap-stok': {
      nama: 'Rekapitulasi Stok Akhir',
      route: 'INVENTORY_LIST',
      kolom: [
        { field: 'Kode_SKU', header: 'Kode SKU' },
        { field: 'Nama_Barang', header: 'Nama Barang' },
        { field: 'Lokasi_Rak', header: 'Lokasi Rak' },
        { field: 'Stok_Aktif', header: 'Stok Aktif' },
        { field: 'Stok_Karantina', header: 'Stok Karantina' },
        { field: 'Last_Update', header: 'Update Terakhir' }
      ]
    },
    mutasi: {
      nama: 'Mutasi Barang (Kartu Stok)',
      route: 'KARTU_STOK',
      kolom: [
        { field: 'Tanggal', header: 'Tanggal' },
        { field: 'Kode_SKU', header: 'Kode SKU' },
        { field: 'Jenis_Transaksi', header: 'Jenis' },
        { field: 'Referensi_ID', header: 'Referensi' },
        { field: 'Qty_Masuk', header: 'Masuk' },
        { field: 'Qty_Keluar', header: 'Keluar' },
        { field: 'Saldo_Akhir', header: 'Saldo Akhir' },
        { field: 'PIC', header: 'PIC' }
      ]
    },
    outbound: {
      nama: 'Outbound & Kinerja OTD',
      route: 'OUTBOUND_LIST',
      kolom: [
        { field: 'No_DO', header: 'No. DO' },
        { field: 'Tujuan_Customer', header: 'Tujuan' },
        { field: 'Kode_SKU', header: 'Kode SKU' },
        { field: 'Qty', header: 'Qty' },
        { field: 'Tgl_Target_Kirim', header: 'Target Kirim' },
        { field: 'Tgl_Aktual_Tiba', header: 'Aktual Tiba' },
        { field: 'Status_Kirim', header: 'Status Kirim' },
        { field: 'Status_OTD', header: 'Status OTD' }
      ]
    },
    inbound: {
      nama: 'Penerimaan Barang Masuk (Inbound)',
      route: 'INBOUND_LIST',
      kolom: [
        { field: 'ID_Inbound', header: 'ID Inbound' },
        { field: 'Tanggal', header: 'Tanggal' },
        { field: 'No_PO_SJ', header: 'No. PO / SJ' },
        { field: 'Supplier', header: 'Supplier' },
        { field: 'Kode_SKU', header: 'Kode SKU' },
        { field: 'Nama_Barang', header: 'Nama Barang' },
        { field: 'Qty_RCV', fallbackField: 'Qty_Terima', header: 'Qty Terima' },
        { field: 'Status_Inbound', header: 'Status' }
      ]
    },
    baso: {
      nama: 'BASO (Selisih Stock Opname)',
      route: 'SO_DASHBOARD_SUMMARY',
      kolom: [
        { field: 'ID_SO', header: 'ID SO' },
        { field: 'Tanggal_SO', header: 'Tanggal SO' },
        { field: 'Kode_SKU', header: 'Kode SKU' },
        { field: 'Nama_Barang', header: 'Nama Barang' },
        { field: 'Stok_Sistem', header: 'Stok Sistem' },
        { field: 'Stok_Fisik', header: 'Stok Fisik' },
        { field: 'Selisih', header: 'Selisih' },
        { field: 'Status_SO', header: 'Status' }
      ]
    }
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
      SPV: 'SPV',
      HOD: 'HOD',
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

  function applyEntityContext(code) {
    var entity = code === 'EPIC' || code === 'GEA' ? code : 'EPIC';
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

  /**
   * Pembungkus tunggal WMS.api.request:
   * - memastikan sesi auth sudah diinisialisasi,
   * - menyisipkan token sesi aktif dari auth/sessionStorage,
   * - mengirim warehouse sesuai entitas yang dipilih.
   */
  function requestApi(action, params) {
    var entity = state.entityCode === 'EPIC' || state.entityCode === 'GEA'
      ? state.entityCode
      : applyEntityContext(resolveContextEntity());

    applyEntityContext(entity);
    ensureApiSession();

    var payload = Object.assign({}, params || {});
    var token = getSessionToken();

    if (!token) {
      return Promise.reject(new Error('Sesi login tidak ditemukan. Silakan login ulang.'));
    }

    payload.token = token;
    payload.warehouse = entity;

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
   * BASO membaca SO_DASHBOARD_SUMMARY yang hanya boleh diakses SUPERVISOR
   * (termasuk SPV/HOD). STAFF tidak boleh melihat tab ini agar tidak
   * mendapatkan error 403 dari backend.
   */
  function canViewBaso() {
    return ['SUPERVISOR', 'SPV', 'HOD'].indexOf(getUserRole()) !== -1;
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
    var select = byId('laporan-entitas');
    var value = select ? String(select.value || '').toUpperCase() : '';
    var hidden = byId('laporan-entity-code');

    if (value === 'EPIC' || value === 'GEA') return value;
    if (state.entityCode === 'EPIC' || state.entityCode === 'GEA') return state.entityCode;

    var fromUrl = readUrlEntity();
    if (fromUrl) return fromUrl;

    if (hidden && (hidden.value === 'EPIC' || hidden.value === 'GEA')) return hidden.value;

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
    var select = byId('laporan-periode');
    if (!select) return;

    var previous = select.value;
    var active = activePeriod || getActivePeriodFromClient();
    var activeLabel = 'Bulan Berjalan — ' + active.label + ' (Aktif)';
    var list = Array.isArray(archives) ? archives : [];

    select.innerHTML = '';

    var firstOption = document.createElement('option');
    firstOption.value = 'active';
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

    if (previous && previous !== 'active') {
      var exists = Array.prototype.some.call(select.options, function (option) {
        return option.value === previous;
      });
      select.value = exists ? previous : 'active';
    } else {
      select.value = 'active';
    }
  }

  WMS.laporan.loadArchiveList = function () {
    var select = byId('laporan-periode');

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

    if ((value === undefined || value === null || value === '') && column.fallbackField) {
      value = item[column.fallbackField];
    }

    return value;
  }

  function renderTable(items) {
    var table = byId('laporan-preview-table');
    if (!table) return;

    var jenis = JENIS_LAPORAN[state.jenisSaatIni] || { kolom: [] };
    var columns = jenis.kolom || [];

    if (!columns.length) {
      table.innerHTML = '<table><tbody><tr><td class="laporan-preview__table__empty">Jenis laporan belum dikenali.</td></tr></tbody></table>';
      return;
    }

    var head = '<tr>' + columns.map(function (column) {
      return '<th>' + escapeHtml(column.header) + '</th>';
    }).join('') + '</tr>';

    var body = '';

    if (!items || !items.length) {
      body = '<tr><td colspan="' + columns.length + '" class="laporan-preview__table__empty">Tidak ada data untuk periode yang dipilih.</td></tr>';
    } else {
      body = items.map(function (item) {
        return '<tr>' + columns.map(function (column) {
          var value = columnValue(item, column);
          var display = value === undefined || value === null || value === '' ? '—' : value;
          return '<td>' + escapeHtml(display) + '</td>';
        }).join('') + '</tr>';
      }).join('');
    }

    table.innerHTML = '<table><thead>' + head + '</thead><tbody>' + body + '</tbody></table>';

    var rows = table.querySelectorAll('tbody tr');
    Array.prototype.forEach.call(rows, function (row) {
      row.style.pageBreakInside = 'avoid';
    });
  }

  function buildKpiCards(metrics) {
    return metrics.map(function (metric) {
      return '<div class="kpi-card">'
        + '<div class="kpi-value">' + escapeHtml(metric.value) + '</div>'
        + '<div class="kpi-label">' + escapeHtml(metric.label) + '</div>'
        + '</div>';
    }).join('');
  }

  function buildKpiMetrics(items, jenisKey) {
    var list = Array.isArray(items) ? items : [];
    var jenis = jenisKey || state.jenisSaatIni;
    var metrics = [];

    if (jenis === 'rekap-stok') {
      var totalAktif = 0;
      var totalKarantina = 0;
      list.forEach(function (item) {
        totalAktif += toNumber(item.Stok_Aktif);
        totalKarantina += toNumber(item.Stok_Karantina);
      });
      metrics = [
        { label: 'Total SKU', value: list.length },
        { label: 'Total Stok Aktif', value: totalAktif },
        { label: 'Total Stok Karantina', value: totalKarantina }
      ];
    } else if (jenis === 'mutasi') {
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
    } else if (jenis === 'outbound') {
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
    } else if (jenis === 'inbound') {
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
    } else if (jenis === 'baso') {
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
  function buildCsvContent(items, columns) {
    var cols = Array.isArray(columns) ? columns : [];
    var lines = [cols.map(function (column) { return csvEscape(column.header); }).join(',')];

    (Array.isArray(items) ? items : []).forEach(function (item) {
      lines.push(cols.map(function (column) {
        return csvEscape(columnValue(item, column));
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
    if (key === 'rekap-stok') {
      list.slice().sort(function (a, b) {
        return toNumber(a.Stok_Aktif) - toNumber(b.Stok_Aktif);
      }).slice(0, 15).forEach(function (item, idx) {
        detailLines.push((idx + 1) + '. ' + (item.Kode_SKU || '-') + ' | ' + (item.Nama_Barang || '-') + ' | Aktif: ' + toNumber(item.Stok_Aktif) + ' | Karantina: ' + toNumber(item.Stok_Karantina) + (item.Lokasi_Rak ? ' | Rak: ' + item.Lokasi_Rak : ''));
      });
    } else if (key === 'mutasi') {
      list.slice(0, 15).forEach(function (item, idx) {
        detailLines.push((idx + 1) + '. ' + (item.Tanggal || '-') + ' | ' + (item.Kode_SKU || '-') + ' | ' + (item.Jenis_Transaksi || '-') + ' | Masuk: ' + toNumber(item.Qty_Masuk) + ' | Keluar: ' + toNumber(item.Qty_Keluar) + ' | Saldo: ' + toNumber(item.Saldo_Akhir));
      });
    } else if (key === 'outbound') {
      list.slice(0, 15).forEach(function (item, idx) {
        detailLines.push((idx + 1) + '. ' + (item.No_DO || '-') + ' | ' + (item.Tujuan_Customer || '-') + ' | ' + (item.Kode_SKU || '-') + ' | Qty: ' + toNumber(item.Qty) + ' | Kirim: ' + (item.Status_Kirim || '-') + ' | OTD: ' + (item.Status_OTD || '-'));
      });
    } else if (key === 'inbound') {
      list.slice(0, 15).forEach(function (item, idx) {
        detailLines.push((idx + 1) + '. ' + (item.ID_Inbound || '-') + ' | ' + (item.Tanggal || '-') + ' | ' + (item.Supplier || '-') + ' | ' + (item.Kode_SKU || '-') + ' | Qty: ' + toNumber(item.Qty_RCV || item.Qty_Terima) + ' | Status: ' + (item.Status_Inbound || '-'));
      });
    } else if (key === 'baso') {
      var basoItems = list.filter(function (item) { return toNumber(item.Selisih) !== 0; });
      var source = basoItems.length ? basoItems : list;
      source.slice(0, 15).forEach(function (item, idx) {
        var sel = toNumber(item.Selisih);
        var sign = sel > 0 ? '+' : '';
        detailLines.push((idx + 1) + '. ' + (item.Tanggal_SO || '-') + ' | ' + (item.Kode_SKU || '-') + ' | ' + (item.Nama_Barang || '-') + ' | Sistem: ' + toNumber(item.Stok_Sistem) + ' | Fisik: ' + toNumber(item.Stok_Fisik) + ' | Selisih: ' + sign + sel);
      });
      if (!basoItems.length) detailLines.unshift('Tidak ada item berselisih. Contoh data:');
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

    if (actions) actions.hidden = !visible;
    if (csvButton) csvButton.disabled = !visible || !(itemCount > 0);
    setWhatsAppReady(visible ? (itemCount || 0) : 0);
  }

  WMS.laporan.cetak = function () {
    if (typeof global.print === 'function') global.print();
  };

  WMS.laporan.unduhCsv = function () {
    var items = Array.isArray(state.data) ? state.data : [];
    var jenis = JENIS_LAPORAN[state.jenisSaatIni] || { nama: 'Laporan', kolom: [] };

    if (!items.length) {
      if (global.alert) global.alert('Tidak ada data laporan untuk diunduh.');
      return;
    }

    var content = buildCsvContent(items, jenis.kolom);
    var fileName = buildCsvFileName();

    try {
      var blob = new global.Blob([content], { type: 'text/csv;charset=utf-8;' });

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
      global.setTimeout(function () {
        try { global.URL.revokeObjectURL(url); } catch (error) {}
      }, 1000);
      log('Unduh CSV: ' + fileName + ' (' + items.length + ' baris).');
    } catch (error) {
      if (global.alert) global.alert('Gagal membuat file CSV: ' + (error && error.message ? error.message : error));
    }
  };

  function muatDataLive(periodeLabel) {
    var jenis = JENIS_LAPORAN[state.jenisSaatIni] || {};
    var route = jenis.route;
    var table = byId('laporan-preview-table');

    renderPreviewHeader(periodeLabel || '');
    setPreviewActionsVisible(false, 0);

    if (table) {
      table.innerHTML = '<table><tbody><tr><td class="laporan-preview__table__empty">Sedang memuat data…</td></tr></tbody></table>';
    }

    if (!route) {
      renderTable([]);
      renderKpi([]);
      return Promise.resolve([]);
    }

    var params = { entity: state.entityCode, warehouse: state.entityCode };

    if (state.jenisSaatIni === 'mutasi') {
      var skuInput = byId('laporan-filter-sku');
      if (skuInput && String(skuInput.value || '').trim()) {
        params.kodeSku = String(skuInput.value).trim();
      }
    }

    if (!WMS.api || typeof WMS.api.request !== 'function') {
      renderTable([]);
      renderKpi([]);
      return Promise.resolve([]);
    }

    return requestApi(route, params)
      .then(function (res) {
        // SO_DASHBOARD_SUMMARY mengembalikan sesi + Detail_JSON, bukan baris
        // laporan siap pakai. BASO harus diurai per item agar sesi historis
        // APPROVED/REJECTED ikut tampil.
        var rawItems = state.jenisSaatIni === 'baso'
          ? buildBasoItems(res && res.items, state.entityCode)
          : extractItems(res);
        var items = applyDateFilter(rawItems);
        state.data = items;
        renderTable(items);
        renderKpi(items);
        setPreviewActionsVisible(true, items.length);
        log('Muat ' + route + ' berhasil: ' + items.length + ' baris.');
        return items;
      })
      .catch(function (error) {
        log('Gagal memuat ' + route + ': ' + (error && error.message ? error.message : error));
        state.data = [];
        renderTable([]);
        renderKpi([]);
        setPreviewActionsVisible(false, 0);
        return [];
      });
  }

  WMS.laporan.tampilkanPratinjau = function () {
    var select = byId('laporan-periode');
    var selectedValue = select ? String(select.value || 'active') : 'active';
    var selectedOption = select && select.options[select.selectedIndex]
      ? select.options[select.selectedIndex]
      : null;

    var entity = resolveSelectedEntity();
    setEntityOption(entity);
    setPreviewLoading(true);

    if (isArchiveValue(selectedValue)) {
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
        + 'Mode Arsip Read-Only — ' + escapeHtml(label) + '. Data live tidak diubah.' + link
        + '</div>');

      renderPreviewHeader(label);

      var table = byId('laporan-preview-table');
      if (table) {
        table.innerHTML = '<table><tbody><tr><td class="laporan-preview__table__empty">Sedang memuat data arsip…</td></tr></tbody></table>';
      }
      renderKpi([]);
      setPreviewActionsVisible(false, 0);

      var periode = selectedOption ? String(selectedOption.getAttribute('data-periode') || '') : '';
      if (!periode) periode = selectedValue.slice('archive:'.length);

      var dariInput = byId('laporan-tgl-dari');
      var sampaiInput = byId('laporan-tgl-sampai');
      var skuInput = byId('laporan-filter-sku');

      return finishPreviewLoading(requestApi('ARCHIVE_PREVIEW', {
        periode: periode,
        entity: entity,
        jenis: state.jenisSaatIni,
        dari: dariInput ? String(dariInput.value || '') : '',
        sampai: sampaiInput ? String(sampaiInput.value || '') : '',
        kodeSku: skuInput ? String(skuInput.value || '').trim() : ''
      })
        .then(function (res) {
          var payload = res || {};

          if (payload.unsupportedArchiveType) {
            state.data = [];
            renderTable([]);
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
          renderTable(items);
          renderKpi(items);
          setPreviewActionsVisible(true, items.length);
          log('Muat ARCHIVE_PREVIEW ' + periode + ' berhasil: ' + items.length + ' baris.');
          return items;
        })
        .catch(function (error) {
          log('Gagal memuat arsip: ' + (error && error.message ? error.message : error));
          state.data = [];
          renderTable([]);
          renderKpi([]);
          setPreviewActionsVisible(false, 0);
          if (table) {
            table.innerHTML = '<table><tbody><tr><td class="laporan-preview__table__empty">'
              + escapeHtml(error && error.message ? error.message : 'Gagal memuat data arsip.')
              + '</td></tr></tbody></table>';
          }
          return [];
        }));
    }

    state.isArchiveMode = false;
    state.archiveId = '';
    state.archiveSpreadsheetId = '';
    showBanner('');

    var activeLabel = '';
    var activePeriod = state.activePeriod || getActivePeriodFromClient();

    if (selectedOption && selectedValue === 'active') {
      activeLabel = 'Periode Aktif — ' + activePeriod.label;
    }

    return finishPreviewLoading(muatDataLive(activeLabel || activePeriod.label || ''));
  };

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
        global.alert('Hanya untuk role STAFF, SUPERVISOR, SPV, atau HOD.');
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

    // URL (?from=EPIC/GEA) adalah sumber paling otoritatif, lalu pilihan
    // terakhir pengguna, lalu sesi aktif.
    var urlEntity = readUrlEntity();
    var entity = urlEntity ||
      (savedEntity === 'EPIC' || savedEntity === 'GEA' ? savedEntity : resolveSelectedEntity());

    setEntityOption(entity);

    // Inisialisasi sesi SEBELUM request API agar token otomatis disisipkan.
    ensureApiSession();
    bindSessionEvents();
    updateSessionBadge();
    state.userRole = getUserRole();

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
    applyTTDDefaults();
    renderTTD();
    bindModalClose();
    bindWhatsAppUi();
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
  };

  WMS.laporan.buildBasoItems = buildBasoItems;
  WMS.laporan.buildCsvContent = buildCsvContent;
  WMS.laporan.parseDetailJson = parseDetailJson;
  WMS.laporan.buildWhatsAppText = buildWhatsAppText;
  WMS.laporan.normalizeWhatsAppPhone = normalizeWhatsAppPhone;
  WMS.laporan._test = {
    jenisLaporan: JENIS_LAPORAN,
    buildBasoItems: buildBasoItems,
    buildCsvContent: buildCsvContent,
    parseDetailJson: parseDetailJson,
    buildWhatsAppText: buildWhatsAppText,
    normalizeWhatsAppPhone: normalizeWhatsAppPhone,
    buildKpiMetrics: buildKpiMetrics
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
