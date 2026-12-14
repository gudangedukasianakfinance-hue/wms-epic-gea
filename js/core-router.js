/**
 * core-router.js
 * ---------------------------------------------------------------------------
 * Mesin utama frontend single-core:
 *   - Navigasi 5 modul tanpa reload (tab router + hash)
 *   - State global & registry modul
 *   - Cache Master_Barang di localStorage (TTL 12 jam, instant UI + refresh)
 *   - Kumpulan helper UI: badge, tabel, filter, modal, toast, format
 */

(function (global) {
  'use strict';

  var WMS = global.WMS = global.WMS || {};
  var CONFIG = WMS.config || global.WMS_CONFIG || {};
  var ui = WMS.ui = WMS.ui || {};

  var state = WMS.state = {
    warehouse: WMS.warehouseCode || '',
    entity: WMS.entity || null,
    session: null,
    activeModule: null,
    modules: {},
    master: { items: [], savedAt: 0, source: 'none' }
  };

  /* ------------------------------------------------------------------------
   * Util dasar
   * ---------------------------------------------------------------------- */

  var HTML_ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
      return HTML_ESCAPE[char];
    });
  }

  function num(value) {
    if (typeof value === 'number') return isFinite(value) ? value : 0;
    var text = String(value == null ? '' : value).trim();
    if (!text) return 0;
    text = text.replace(/\s/g, '').replace(/[^0-9.,-]/g, '');
    if (!text) return 0;

    var hasComma = text.indexOf(',') !== -1;
    var hasDot = text.indexOf('.') !== -1;

    if (hasComma && hasDot) {
      if (text.lastIndexOf(',') > text.lastIndexOf('.')) {
        text = text.replace(/\./g, '').replace(/,/g, '.');
      } else {
        text = text.replace(/,/g, '');
      }
    } else if (hasComma) {
      var parts = text.split(',');
      if (parts.length === 2 && parts[1].length === 3 && parts[0].length > 0) {
        text = parts.join('');
      } else {
        text = text.replace(/,/g, '.');
      }
    } else if (hasDot) {
      if (/^-?\d{1,3}(\.\d{3})+$/.test(text)) {
        text = text.replace(/\./g, '');
      }
    }

    var parsed = Number(text);
    return isFinite(parsed) ? parsed : 0;
  }

  var numberFormatter = null;
  try {
    numberFormatter = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
  } catch (error) {
    numberFormatter = null;
  }

  function formatNumber(value) {
    var n = num(value);
    if (numberFormatter) return numberFormatter.format(n);
    return String(n);
  }

  function formatQty(value) {
    if (value === null || value === undefined || String(value).trim() === '') return '—';
    return formatNumber(value);
  }

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

  function parseDateParts(value) {
    var text = String(value == null ? '' : value).trim();
    if (!text) return null;

    // YYYY-MM-DD / YYYY-MM-DD HH:mm:ss
    var match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (match) {
      return {
        year: Number(match[1]),
        month: Number(match[2]),
        day: Number(match[3]),
        hour: match[4] === undefined ? null : Number(match[4]),
        minute: match[5] === undefined ? null : Number(match[5])
      };
    }

    // DD/MM/YYYY atau DD-MM-YYYY
    match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (match) {
      return {
        year: Number(match[3]),
        month: Number(match[2]),
        day: Number(match[1]),
        hour: match[4] === undefined ? null : Number(match[4]),
        minute: match[5] === undefined ? null : Number(match[5])
      };
    }

    // Nama bulan: "8 Desember 2026 14:30:00" / "1 Des 2026"
    match = text.match(/^(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (match) {
      var monthByName = monthNumberFromName(match[2]);
      if (monthByName) {
        return {
          year: Number(match[3]),
          month: monthByName,
          day: Number(match[1]),
          hour: match[4] === undefined ? null : Number(match[4]),
          minute: match[5] === undefined ? null : Number(match[5])
        };
      }
    }

    // "December 8, 2026"
    match = text.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (match) {
      var monthEn = monthNumberFromName(match[1]);
      if (monthEn) {
        return {
          year: Number(match[3]),
          month: monthEn,
          day: Number(match[2]),
          hour: match[4] === undefined ? null : Number(match[4]),
          minute: match[5] === undefined ? null : Number(match[5])
        };
      }
    }

    return null;
  }

  function formatDate(value) {
    var text = String(value == null ? '' : value).trim();
    if (!text) return '—';
    var parts = parseDateParts(text);
    if (!parts) return text;
    return parts.day + ' ' + (MONTHS[parts.month - 1] || '') + ' ' + parts.year;
  }

  function formatDateTime(value) {
    var text = String(value == null ? '' : value).trim();
    if (!text) return '—';
    var parts = parseDateParts(text);
    if (!parts) return text;
    var date = formatDate(text);
    if (parts.hour === null) return date;
    return date + ' · ' + String(parts.hour).padStart(2, '0') + ':' + String(parts.minute).padStart(2, '0');
  }

  function todayIsoWita() {
    var now = new Date();
    var tz = (typeof WITA_TIME_ZONE !== 'undefined' && WITA_TIME_ZONE) ? WITA_TIME_ZONE : 'Asia/Makassar';
    try {
      var parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(now);
      var map = {};
      parts.forEach(function (p) { map[p.type] = p.value; });
      if (map.year && map.month && map.day) return map.year + '-' + map.month + '-' + map.day;
    } catch (e) {}
    var shifted = new Date(now.getTime() + (now.getTimezoneOffset() + 480) * 60000);
    return shifted.getUTCFullYear() + '-' + String(shifted.getUTCMonth() + 1).padStart(2, '0') + '-' + String(shifted.getUTCDate()).padStart(2, '0');
  }

  function todayIso() {
    return todayIsoWita();
  }

  function monthStartIsoWita() {
    var today = todayIsoWita();
    return today ? today.slice(0, 7) + '-01' : '';
  }

  function nowTimestampWita() {
    var now = new Date();
    var tz = (typeof WITA_TIME_ZONE !== 'undefined' && WITA_TIME_ZONE) ? WITA_TIME_ZONE : 'Asia/Makassar';
    try {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      }).formatToParts(now);
      var map = {};
      parts.forEach(function (p) { map[p.type] = p.value; });
      if (map.hour === '24') map.hour = '00';
      if (map.year && map.month && map.day) {
        return map.year + '-' + map.month + '-' + map.day + ' ' + String(map.hour || '00').padStart(2, '0') + ':' + String(map.minute || '00').padStart(2, '0') + ':' + String(map.second || '00').padStart(2, '0');
      }
    } catch (e) {}
    var shifted = new Date(now.getTime() + (now.getTimezoneOffset() + 480) * 60000);
    return shifted.getUTCFullYear() + '-' + String(shifted.getUTCMonth() + 1).padStart(2, '0') + '-' + String(shifted.getUTCDate()).padStart(2, '0') + ' ' + String(shifted.getUTCHours()).padStart(2, '0') + ':' + String(shifted.getUTCMinutes()).padStart(2, '0') + ':' + String(shifted.getUTCSeconds()).padStart(2, '0');
  }

  function formatDateWita(value) {
    var text = String(value == null ? '' : value).trim();
    if (!text) return '�?"';
    var parts = parseDateParts(text);
    if (!parts) return text;
    return String(parts.day).padStart(2, '0') + ' ' + (MONTHS[parts.month - 1] || '') + ' ' + parts.year;
  }

  function formatDateTimeWita(value) {
    return formatDateTime(value);
  }

  function addDaysIso(days) {
    var base = todayIsoWita();
    var m = base.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    var date = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : new Date();
    date.setUTCDate(date.getUTCDate() + Number(days || 0));
    return date.getUTCFullYear() + '-' + String(date.getUTCMonth() + 1).padStart(2, '0') + '-' + String(date.getUTCDate()).padStart(2, '0');
  }

  ui.esc = esc;
  ui.num = num;
  ui.formatNumber = formatNumber;
  ui.formatQty = formatQty;
  ui.formatDate = formatDate;
  ui.formatDateTime = formatDateTime;
  ui.formatDateWita = formatDateWita;
  ui.formatDateTimeWita = formatDateTimeWita;
  ui.todayIso = todayIso;
  ui.todayIsoWita = todayIsoWita;
  ui.monthStartIsoWita = monthStartIsoWita;
  ui.nowTimestampWita = nowTimestampWita;
  ui.addDaysIso = addDaysIso;

  /* ------------------------------------------------------------------------
   * Filter bulan standar (WITA / Asia/Makassar)
   * ---------------------------------------------------------------------- */

  var WITA_TIME_ZONE = 'Asia/Makassar';
  var FULL_MONTHS = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
  ];

  // Peta nama bulan Indonesia/Inggris (lengkap & singkatan) ke nomor 1–12.
  var MONTH_NAME_NUMBERS = {
    januari: 1, jan: 1, january: 1,
    februari: 2, feb: 2, pebruari: 2, peb: 2, february: 2,
    maret: 3, mar: 3, march: 3,
    april: 4, apr: 4,
    mei: 5, may: 5,
    juni: 6, jun: 6, june: 6,
    juli: 7, jul: 7, july: 7,
    agustus: 8, agu: 8, agt: 8, aug: 8, august: 8,
    september: 9, sep: 9, sept: 9,
    oktober: 10, okt: 10, oct: 10, october: 10,
    november: 11, nov: 11,
    desember: 12, des: 12, dec: 12, december: 12
  };

  function monthNumberFromName(name) {
    var key = String(name == null ? '' : name).toLowerCase().replace(/\./g, '').trim();
    return MONTH_NAME_NUMBERS[key] || 0;
  }

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function monthFromParts(year, month) {
    var y = Number(year);
    var m = Number(month);
    if (!isFinite(y) || !isFinite(m) || y < 1900 || y > 9999 || m < 1 || m > 12) return '';
    return String(y) + '-' + pad2(m);
  }

  /**
   * Bulan berjalan pada zona waktu WITA (Asia/Makassar) dalam format YYYY-MM.
   *
   * @return {string} Bulan berjalan WITA.
   */
  function currentMonthWita() {
    var now = new Date();
    try {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: WITA_TIME_ZONE,
        year: 'numeric',
        month: '2-digit'
      }).formatToParts(now);
      var year = '';
      var month = '';
      parts.forEach(function (part) {
        if (part.type === 'year') year = part.value;
        else if (part.type === 'month') month = part.value;
      });
      if (year && month) return year + '-' + month;
    } catch (error) {
      // Intl timeZone belum didukung: jatuh ke perhitungan offset tetap.
    }
    // WITA = UTC+8 dan tidak memakai daylight saving.
    var wita = new Date(now.getTime() + (now.getTimezoneOffset() + 480) * 60000);
    return wita.getFullYear() + '-' + pad2(wita.getMonth() + 1);
  }

  /**
   * Normalisasi nilai tanggal menjadi bulan YYYY-MM.
   * Mendukung objek Date, 'YYYY-MM-DD', 'DD/MM/YYYY', 'DD-MM-YYYY', serta nama
   * bulan Indonesia/Inggris (mis. "1 Des 2026", "8 Desember 2026",
   * "Desember 2026").
   *
   * @param {*} value Nilai tanggal.
   * @return {string} Bulan YYYY-MM, atau '' bila tidak valid.
   */
  function monthOf(value) {
    if (Object.prototype.toString.call(value) === '[object Date]') {
      if (isNaN(value.getTime())) return '';
      return monthFromParts(value.getFullYear(), value.getMonth() + 1);
    }
    if (typeof value === 'number' && isFinite(value)) {
      var fromNumber = new Date(value);
      if (isNaN(fromNumber.getTime())) return '';
      return monthFromParts(fromNumber.getFullYear(), fromNumber.getMonth() + 1);
    }

    var text = String(value == null ? '' : value).trim();
    if (!text) return '';

    // YYYY-MM, YYYY-MM-DD, atau YYYY/MM/DD (termasuk komponen waktu).
    var match = text.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?(?:[ T].*)?$/);
    if (match) return monthFromParts(match[1], match[2]);

    // DD/MM/YYYY atau DD-MM-YYYY (termasuk komponen waktu).
    match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ T].*)?$/);
    if (match) return monthFromParts(match[3], match[2]);

    // Nama bulan Indonesia/Inggris: "1 Des 2026", "8 Agustus 2026",
    // "Desember 2026", atau "December 8, 2026" (termasuk komponen waktu).
    match = text.match(/^(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})(?:[ T].*)?$/);
    if (match) {
      var monthOne = monthNumberFromName(match[2]);
      if (monthOne) return monthFromParts(match[3], monthOne);
    }

    match = text.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})(?:[ T].*)?$/);
    if (match) {
      var monthTwo = monthNumberFromName(match[1]);
      if (monthTwo) return monthFromParts(match[3], monthTwo);
    }

    match = text.match(/^([A-Za-z]+)\.?\s+(\d{4})(?:[ T].*)?$/);
    if (match) {
      var monthThree = monthNumberFromName(match[1]);
      if (monthThree) return monthFromParts(match[2], monthThree);
    }

    var parsed = new Date(text);
    if (!isNaN(parsed.getTime())) return monthFromParts(parsed.getFullYear(), parsed.getMonth() + 1);
    return '';
  }

  function monthLabel(value) {
    var match = String(value == null ? '' : value).match(/^(\d{4})-(\d{1,2})$/);
    if (!match) return String(value == null ? '' : value);
    var name = FULL_MONTHS[Number(match[2]) - 1];
    return name ? name + ' ' + match[1] : String(value);
  }

  /**
   * Susun opsi dropdown filter bulan: bulan berjalan di atas, diikuti
   * "Semua Bulan", lalu bulan-bulan lain yang muncul pada data.
   *
   * @param {Array<Object>} items Daftar data.
   * @param {Function} getDate Pengambil tanggal dari satu item.
   * @param {number} [monthCount=12] Batas jumlah opsi bulan.
   * @return {Array<{value: string, label: string}>} Opsi dropdown.
   */
  function buildMonthOptions(items, getDate, monthCount) {
    var limit = monthCount === undefined ? 12 : Number(monthCount);
    if (!isFinite(limit) || limit < 1) limit = 12;
    var getter = typeof getDate === 'function' ? getDate : function (item) { return item && item.Tanggal; };
    var current = currentMonthWita();
    var seen = {};

    (Array.isArray(items) ? items : []).forEach(function (item) {
      var month = monthOf(getter(item));
      if (month && month !== current) seen[month] = true;
    });

    var previous = Object.keys(seen).sort().reverse().slice(0, limit - 1);
    var options = [{
      value: current,
      label: 'Bulan Berjalan — ' + monthLabel(current) + ' (' + current + ')'
    }];
    options.push({ value: '', label: 'Semua Bulan' });
    previous.forEach(function (month) {
      options.push({ value: month, label: monthLabel(month) + ' (' + month + ')' });
    });
    return options;
  }

  /**
   * Saring item berdasarkan bulan. Item yang isAlwaysVisible bernilai true
   * selalu ditampilkan agar pekerjaan terbuka tidak hilang saat ganti bulan.
   *
   * @param {Array<Object>} items Daftar data.
   * @param {string} month Bulan YYYY-MM; '' berarti semua bulan.
   * @param {Function} getDate Pengambil tanggal dari satu item.
   * @param {Function} [isAlwaysVisible] Predikat item yang selalu tampil.
   * @return {Array<Object>} Item hasil filter.
   */
  function filterByMonth(items, month, getDate, isAlwaysVisible) {
    var list = Array.isArray(items) ? items : [];
    var target = String(month == null ? '' : month).trim();
    if (!target) return list.slice();

    var getter = typeof getDate === 'function' ? getDate : function (item) { return item && item.Tanggal; };
    var always = typeof isAlwaysVisible === 'function' ? isAlwaysVisible : null;

    return list.filter(function (item) {
      if (always && always(item) === true) return true;
      return monthOf(getter(item)) === target;
    });
  }

  function monthOptionsHtml(items, getDate, selected, monthCount) {
    var active = String(selected == null ? '' : selected);
    return buildMonthOptions(items, getDate, monthCount).map(function (option) {
      return '<option value="' + esc(option.value) + '"' +
        (option.value === active ? ' selected' : '') + '>' + esc(option.label) + '</option>';
    }).join('');
  }

  ui.currentMonthWita = currentMonthWita;
  ui.monthOf = monthOf;
  ui.monthLabel = monthLabel;
  ui.buildMonthOptions = buildMonthOptions;
  ui.filterByMonth = filterByMonth;
  ui.monthOptionsHtml = monthOptionsHtml;

  /* ------------------------------------------------------------------------
   * Badge status semantik
   * ---------------------------------------------------------------------- */

  var BADGE_TONES = {
    PENDING_PUTAWAY: 'warning',
    PENDING_APPROVAL: 'warning',
    MENIPIS: 'warning',
    SELESAI: 'success',
    ON_TIME: 'success',
    APPROVED: 'success',
    PUTAWAY_COMPLETED: 'success',
    DELIVERED: 'success',
    TERSEDIA: 'success',
    AKTIF: 'success',
    DELAY: 'danger',
    KARANTINA: 'danger',
    REJECTED: 'danger',
    NONAKTIF: 'danger',
    PICKED: 'info',
    DISPATCHED: 'accent',
    INBOUND: 'info',
    OUTBOUND: 'accent',
    TRANSFER_IN: 'success',
    TRANSFER_OUT: 'accent',
    ADJUSTMENT_SO: 'neutral',
    DRAFT: 'neutral'
  };

  function badge(status) {
    var raw = String(status == null ? '' : status).trim().toUpperCase();
    if (!raw) return '<span class="badge badge--neutral">—</span>';
    var tone = BADGE_TONES[raw] || 'neutral';
    return '<span class="badge badge--' + tone + '"><span class="badge__dot"></span>' + esc(raw) + '</span>';
  }

  ui.badge = badge;

  /* ------------------------------------------------------------------------
   * Master data cache (localStorage, TTL 12 jam)
   * ---------------------------------------------------------------------- */

  var masterInflight = null;
  var masterLastAttempt = 0;
  var dirtyModules = {};

  /* ------------------------------------------------------------------------
   * Cache tab ringan (in-memory, TTL 20 detik per entitas + modul)
   *
   * Tujuan: perpindahan cepat antar-tab tidak memicu pemuatan ulang penuh bila
   * tidak ada perubahan data. Setiap WMS.touch() (dipanggil setelah simpan/
   * ubah Inbound/Outbound/Transfer/Opname/Procurement/HPP) mengosongkan cache.
   * ---------------------------------------------------------------------- */

  var tabCache = {};
  var TAB_CACHE_TTL_MS = 20000;

  function tabCacheKey(id) {
    var entity = String(WMS.warehouseCode || state.warehouse || 'ALL').toUpperCase();
    return entity + '|' + String(id || '');
  }

  WMS.cache = {
    TTL_MS: TAB_CACHE_TTL_MS,
    key: tabCacheKey,
    get: function (key) {
      var entry = tabCache[String(key || '')];
      if (!entry) return null;
      if ((Date.now() - entry.savedAt) > TAB_CACHE_TTL_MS) {
        delete tabCache[String(key || '')];
        return null;
      }
      return entry.value;
    },
    set: function (key, value) {
      tabCache[String(key || '')] = { savedAt: Date.now(), value: value };
      return value;
    },
    isFresh: function (key) { return WMS.cache.get(key) !== null; },
    invalidate: function (key) { delete tabCache[String(key || '')]; },
    clear: function () { tabCache = {}; }
  };

  WMS.touch = function (key) {
    dirtyModules[String(key || '')] = true;
    WMS.cache.clear();
  };
  WMS.consumeDirty = function (key) { key = String(key || ''); var dirty = !!dirtyModules[key]; delete dirtyModules[key]; return dirty; };

  function readMasterCache() {
    try {
      var raw = global.localStorage.getItem(CONFIG.MASTER_CACHE_KEY || 'wms.master.v1');
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.items)) return null;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  function writeMasterCache(items) {
    try {
      global.localStorage.setItem(
        CONFIG.MASTER_CACHE_KEY || 'wms.master.v1',
        JSON.stringify({ savedAt: Date.now(), items: items })
      );
    } catch (error) {
      // Kuota/localStorage diblokir: cache hanya hidup di memori.
    }
  }

  function normalizeMasterItems(data) {
    var items = data && Array.isArray(data.items) ? data.items : [];
    return items.filter(function (item) {
      return item && String(item.Kode_SKU == null ? '' : item.Kode_SKU).trim() !== '';
    });
  }

  function loadMasterCacheIntoState() {
    var cached = readMasterCache();
    if (!cached) return false;
    state.master.items = normalizeMasterItems(cached);
    state.master.savedAt = Number(cached.savedAt) || 0;
    state.master.source = 'cache';
    return true;
  }

  function masterIsFresh() {
    return state.master.savedAt > 0 &&
      (Date.now() - state.master.savedAt) < (CONFIG.MASTER_CACHE_TTL || 12 * 60 * 60 * 1000);
  }

  function loadMasterData(options) {
    var opts = options || {};

    if (!opts.skipCache) loadMasterCacheIntoState();

    if (!WMS.auth || typeof WMS.auth.getSession !== 'function' || !WMS.auth.getSession()) {
      return Promise.resolve(state.master.items);
    }

    if (masterInflight) return masterInflight;

    var recentlyAttempted = masterLastAttempt > 0 && (Date.now() - masterLastAttempt) < (5 * 60 * 1000);
    if (!opts.force && masterIsFresh() && recentlyAttempted) {
      return Promise.resolve(state.master.items);
    }

    masterLastAttempt = Date.now();

    masterInflight = WMS.api.request('GET_MASTER_DATA')
      .then(function (data) {
        var items = normalizeMasterItems(data);
        state.master.items = items;
        state.master.savedAt = Date.now();
        state.master.source = 'network';
        writeMasterCache(items);
        document.dispatchEvent(new CustomEvent('wms:master', { detail: { items: items } }));
        return items;
      })
      .catch(function (error) {
        if (WMS.api.isAuthError(error)) return state.master.items;
        // Cache tetap dipakai; modul menampilkan pesan bila benar-benar kosong.
        return state.master.items;
      })
      .then(function (items) {
        masterInflight = null;
        return items;
      });

    return masterInflight;
  }

  function masterItems() {
    return state.master.items.slice();
  }

  function findMasterItem(kodeSku) {
    var key = String(kodeSku == null ? '' : kodeSku).trim().toUpperCase();
    if (!key) return null;
    return state.master.items.find(function (item) {
      return String(item.Kode_SKU == null ? '' : item.Kode_SKU).trim().toUpperCase() === key;
    }) || null;
  }

  function invalidateMaster() {
    masterLastAttempt = 0;
    masterInflight = null;
    state.master.items = [];
    state.master.savedAt = 0;
    state.master.source = 'none';
    try { global.localStorage.removeItem(CONFIG.MASTER_CACHE_KEY || 'wms.master.v1'); } catch (error) { /* localStorage optional */ }
  }
  WMS.master = {
    load: loadMasterData,
    items: masterItems,
    find: findMasterItem,
    isFresh: masterIsFresh,
    refresh: function () { invalidateMaster(); return loadMasterData({ force: true, skipCache: true }); },
    invalidate: invalidateMaster
  };

  /* ------------------------------------------------------------------------
   * Ikon inline & potongan markup umum
   * ---------------------------------------------------------------------- */

  var ICONS = {
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    search: '<svg class="search-field__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    arrow: '<svg viewBox="0 0 40 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12h33"/><path d="m28 5 7 7-7 7"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7z"/><path d="M14 2v5h5"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/></svg>',
    box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21 8-9-5-9 5v8l9 5 9-5z"/><path d="m3 8 9 5 9-5"/><path d="M12 13v8"/></svg>',
    empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h18v13H3z"/><path d="M3 7l2-4h14l2 4"/><path d="M9 12h6"/></svg>'
  };

  ui.ICONS = ICONS;

  ui.searchField = function (id, placeholder, value) {
    return '<label class="search-field">' +
      '<span class="sr-only">Cari data</span>' +
      ICONS.search +
      '<input type="search" id="' + esc(id) + '" class="input" placeholder="' + esc(placeholder) + '"' +
      (value ? ' value="' + esc(value) + '"' : '') + ' autocomplete="off">' +
      '</label>';
  };

  ui.emptyState = function (title, message) {
    return '<div class="state-panel">' +
      '<span class="state-panel__icon">' + ICONS.empty + '</span>' +
      '<h4>' + esc(title) + '</h4>' +
      '<p>' + esc(message || '') + '</p>' +
      '</div>';
  };

  ui.errorState = function (message, retryLabel) {
    return '<div class="state-panel state-panel--error">' +
      '<span class="state-panel__icon">' + ICONS.alert + '</span>' +
      '<h4>Gagal memuat data</h4>' +
      '<p>' + esc(message || 'Terjadi kesalahan saat menghubungi server.') + '</p>' +
      '<button type="button" class="btn btn--ghost btn--sm" data-retry>' + esc(retryLabel || 'Coba lagi') + '</button>' +
      '</div>';
  };

  ui.tableLoadingRow = function (colspan, rows) {
    var total = Math.max(2, Math.min(Number(rows) || 4, 6));
    var bars = '';
    for (var i = 0; i < total; i++) {
      bars += '<div class="skeleton-row"><span class="skeleton skeleton--sm"></span><span class="skeleton"></span><span class="skeleton skeleton--md"></span></div>';
    }
    return '<tr class="table-state"><td colspan="' + Number(colspan || 1) + '"><div class="skeleton-stack">' + bars + '</div></td></tr>';
  };

  /**
   * Batas jumlah baris yang dirender per siklus. Tabel besar dirender bertahap
   * agar browser tidak membuat ratusan/ribuan elemen <tr> sekaligus.
   */
  ui.TABLE_PAGE_SIZE = 100;
  ui.DEFAULT_PAGE_SIZE = 10;
  ui.PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

  /**
   * Menunda eksekusi fungsi sampai input berhenti selama `wait` milidetik.
   *
   * @param {Function} fn Fungsi yang dijalankan.
   * @param {number} [wait] Jeda dalam milidetik (default 300).
   * @return {Function} Fungsi terbungkus debounce.
   */
  ui.debounce = function (fn, wait) {
    var timer = null;
    var delay = wait === undefined ? 300 : (Number(wait) || 0);

    return function () {
      var context = this;
      var args = arguments;

      if (timer) global.clearTimeout(timer);

      if (!delay) return fn.apply(context, args);

      timer = global.setTimeout(function () {
        timer = null;
        fn.apply(context, args);
      }, delay);
    };
  };

  /**
   * Baris "tampilkan lebih banyak" untuk tabel yang dirender bertahap.
   *
   * @param {number} colspan Jumlah kolom tabel.
   * @param {number} shown Jumlah baris yang sudah dirender.
   * @param {number} total Jumlah seluruh baris hasil filter.
   * @param {string} label Label satuan (mis. "order", "transaksi").
   * @return {string} HTML baris tabel atau string kosong bila semua sudah tampil.
   */
  /**
   * Memotong array data untuk paginasi halaman bernomor.
   * @param {Array} items Data sumber (setelah filter).
   * @param {number} page Halaman saat ini (1-based).
   * @param {number} pageSize Jumlah baris per halaman.
   * @return {{items:Array,total:number,page:number,pageSize:number,totalPages:number,start:number,end:number}}
   */
  ui.paginate = function (items, page, pageSize) {
    var list = Array.isArray(items) ? items : [];
    var total = list.length;
    var size = Number(pageSize) || ui.DEFAULT_PAGE_SIZE;
    if (ui.PAGE_SIZE_OPTIONS.indexOf(size) === -1 && size !== ui.DEFAULT_PAGE_SIZE) {
      // izinkan nilai custom positif, tapi fallback bila tidak valid
      if (!(size > 0)) size = ui.DEFAULT_PAGE_SIZE;
    }
    if (!(size > 0)) size = ui.DEFAULT_PAGE_SIZE;
    var totalPages = Math.max(1, Math.ceil(total / size));
    var currentPage = Math.min(Math.max(1, Number(page) || 1), totalPages);
    var startIndex = (currentPage - 1) * size;
    var endIndex = Math.min(startIndex + size, total);
    return {
      items: list.slice(startIndex, endIndex),
      total: total,
      page: currentPage,
      pageSize: size,
      totalPages: totalPages,
      start: total === 0 ? 0 : startIndex + 1,
      end: endIndex
    };
  };

  /**
   * Render kontrol paginasi bernomor ke dalam container.
   * @param {HTMLElement|null} container Elemen container paginasi.
   * @param {Object} meta Hasil ui.paginate() atau meta serupa.
   * @param {Object} [options] Opsi { label }.
   */
  ui.renderPagination = function (container, meta, options) {
    if (!container) return;
    var m = meta || {};
    var total = Math.max(0, Number(m.total) || 0);
    if (!total) {
      container.innerHTML = '';
      container.hidden = true;
      return;
    }
    container.hidden = false;
    var page = Math.max(1, Number(m.page) || 1);
    var totalPages = Math.max(1, Number(m.totalPages) || 1);
    var pageSize = Math.max(1, Number(m.pageSize) || ui.DEFAULT_PAGE_SIZE);
    var start = Math.max(0, Number(m.start) || 0);
    var end = Math.max(0, Number(m.end) || 0);
    var label = (options && options.label) ? String(options.label) : 'data';
    var maxButtons = 5;
    var startPage = Math.max(1, page - Math.floor(maxButtons / 2));
    var endPage = Math.min(totalPages, startPage + maxButtons - 1);
    startPage = Math.max(1, endPage - maxButtons + 1);

    var pageButtons = '';
    for (var p = startPage; p <= endPage; p++) {
      pageButtons += '<button type="button" class="btn btn--ghost btn--sm ' + (p === page ? 'is-active' : '') + '" data-page="' + p + '"' + (p === page ? ' aria-current="page"' : '') + '>' + p + '</button>';
    }

    var sizeOptions = ui.PAGE_SIZE_OPTIONS.map(function (size) {
      return '<option value="' + size + '"' + (Number(pageSize) === size ? ' selected' : '') + '>' + size + ' / hal.</option>';
    }).join('');

    container.innerHTML =
      '<div class="pagination">' +
        '<div class="pagination__meta" aria-live="polite" title="Paginasi ' + esc(label) + '">' +
          start + '&ndash;' + end + ' dari ' + total +
        '</div>' +
        '<div class="pagination__controls">' +
          '<button type="button" class="btn btn--ghost btn--sm" data-page="1" aria-label="Halaman pertama"' + (page <= 1 ? ' disabled' : '') + '>&laquo;</button>' +
          '<button type="button" class="btn btn--ghost btn--sm" data-page="' + (page - 1) + '" aria-label="Halaman sebelumnya"' + (page <= 1 ? ' disabled' : '') + '>&lsaquo;</button>' +
          pageButtons +
          '<button type="button" class="btn btn--ghost btn--sm" data-page="' + (page + 1) + '" aria-label="Halaman berikutnya"' + (page >= totalPages ? ' disabled' : '') + '>&rsaquo;</button>' +
          '<button type="button" class="btn btn--ghost btn--sm" data-page="' + totalPages + '" aria-label="Halaman terakhir"' + (page >= totalPages ? ' disabled' : '') + '>&raquo;</button>' +
          '<select class="select select--sm pagination__size" data-page-size aria-label="Jumlah baris per halaman">' + sizeOptions + '</select>' +
        '</div>' +
      '</div>';
  };

  /**
   * Bind event delegation paginasi (aman dipanggil sekali per container).
   * @param {HTMLElement|null} container
   * @param {{onPageChange?:Function,onPageSizeChange?:Function}} callbacks
   */
  ui.bindPagination = function (container, callbacks) {
    if (!container || container.__wmsPaginationBound) return;
    container.__wmsPaginationBound = true;
    var cb = callbacks || {};
    container.addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('[data-page]') : null;
      if (!btn || btn.disabled || !container.contains(btn)) return;
      var page = parseInt(btn.getAttribute('data-page'), 10);
      if (!(page > 0)) return;
      if (typeof cb.onPageChange === 'function') cb.onPageChange(page);
    });
    container.addEventListener('change', function (event) {
      var sel = event.target.closest ? event.target.closest('[data-page-size]') : null;
      if (!sel || !container.contains(sel)) return;
      var size = parseInt(sel.value, 10);
      if (!(size > 0)) return;
      if (typeof cb.onPageSizeChange === 'function') cb.onPageSizeChange(size);
    });
  };

  ui.showMoreRow = function (colspan, shown, total, label) {
    var visible = Math.max(0, Number(shown) || 0);
    var all = Math.max(0, Number(total) || 0);
    var remaining = all - visible;

    if (remaining <= 0) return '';

    var next = Math.min(ui.TABLE_PAGE_SIZE, remaining);
    var text = next >= remaining
      ? 'Tampilkan semua ' + remaining + ' ' + label
      : 'Tampilkan ' + next + ' berikutnya (tersisa ' + remaining + ' ' + label + ')';

    return '<tr class="table-state" data-more-row><td colspan="' + Number(colspan || 1) + '">' +
      '<div class="btn-row" style="justify-content:center;padding:14px">' +
        '<button type="button" class="btn btn--secondary btn--sm" data-show-more>' + esc(text) + '</button>' +
      '</div></td></tr>';
  };

  ui.tableEmptyRow = function (colspan, title, message) {
    return '<tr class="table-state" data-empty-row><td colspan="' + Number(colspan || 1) + '">' +
      ui.emptyState(title || 'Belum ada data', message || 'Data akan tampil setelah tersedia.') +
      '</td></tr>';
  };

  ui.tableErrorRow = function (colspan, message) {
    return '<tr class="table-state"><td colspan="' + Number(colspan || 1) + '">' + ui.errorState(message) + '</td></tr>';
  };

  ui.bindRetry = function (container, handler) {
    if (!container) return;
    var button = container.querySelector('[data-retry]');
    if (button) button.addEventListener('click', handler);
  };

  ui.cellStack = function (primary, secondary) {
    return '<span class="cell-stack"><span class="strong">' + esc(primary || '—') + '</span>' +
      (secondary ? '<span class="muted">' + esc(secondary) + '</span>' : '') + '</span>';
  };

  ui.pdfLink = function (url) {
    if (!url) return '<span class="muted">—</span>';
    return '<a class="link" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">Lihat PDF</a>';
  };

  /* ------------------------------------------------------------------------
   * SKU options (master data)
   * ---------------------------------------------------------------------- */

  function skuList() {
    return state.master.items.filter(function (item) {
      var status = String(item.Status_Aktif == null ? '' : item.Status_Aktif).trim().toUpperCase();
      return !status || status === 'AKTIF';
    });
  }

  ui.skuDatalist = function (id) {
    var options = skuList().map(function (item) {
      var label = [item.Nama_Barang, item.Kategori, item.Satuan].filter(Boolean).join(' · ');
      return '<option value="' + esc(item.Kode_SKU) + '">' + esc(label) + '</option>';
    }).join('');
    return '<datalist id="' + esc(id) + '" data-sku-datalist>' + options + '</datalist>';
  };

  ui.skuSelectOptions = function (selected, includeAll, allLabel) {
    var current = String(selected == null ? '' : selected).trim().toUpperCase();
    var options = '';
    if (includeAll) {
      options += '<option value="">' + esc(allLabel || 'Semua SKU') + '</option>';
    } else {
      options += '<option value="">Pilih SKU…</option>';
    }
    skuList().forEach(function (item) {
      var code = String(item.Kode_SKU || '');
      var label = code + ' — ' + String(item.Nama_Barang || '');
      options += '<option value="' + esc(code) + '"' + (code.toUpperCase() === current ? ' selected' : '') + '>' + esc(label) + '</option>';
    });
    return options;
  };

  ui.skuLabel = function (kodeSku) {
    var item = findMasterItem(kodeSku);
    return item ? String(item.Nama_Barang || '') : '';
  };

  document.addEventListener('wms:master', function () {
    document.querySelectorAll('datalist[data-sku-datalist]').forEach(function (list) {
      var options = skuList().map(function (item) {
        var label = [item.Nama_Barang, item.Kategori, item.Satuan].filter(Boolean).join(' · ');
        return '<option value="' + esc(item.Kode_SKU) + '">' + esc(label) + '</option>';
      }).join('');
      list.innerHTML = options;
    });

    document.querySelectorAll('select[data-sku-select]').forEach(function (select) {
      var current = select.value;
      var includeAll = select.getAttribute('data-sku-all') === 'true';
      select.innerHTML = ui.skuSelectOptions(current, includeAll);
    });
  });

  /* ------------------------------------------------------------------------
   * Filter tabel generik (pencarian + filter status)
   * ---------------------------------------------------------------------- */

  ui.filterTable = function (options) {
    var table = document.querySelector(options.table);
    if (!table) return { apply: function () {} };

    var search = options.search ? document.querySelector(options.search) : null;
    var countEl = options.count ? document.querySelector(options.count) : null;
    var label = options.countLabel || 'baris';
    var debounceMs = options.debounceMs === undefined ? 300 : options.debounceMs;
    var filters = (options.filters || []).map(function (filter) {
      return {
        el: document.querySelector(filter.selector),
        attr: filter.attr,
        mode: filter.mode || 'equals',
        valueGetter: filter.valueGetter
      };
    }).filter(function (filter) { return !!filter.el; });

    /**
     * Mengumpulkan kata kunci dan nilai filter sekali per penerapan agar tidak
     * membaca DOM berulang untuk setiap baris.
     *
     * @return {{query: string, filters: Array<Object>, values: Object}}
     */
    function collectCriteria() {
      var values = {};

      var list = filters.map(function (filter) {
        var value = filter.valueGetter ? filter.valueGetter() : filter.el.value;
        values[filter.attr] = value;
        return { attr: filter.attr, value: value, mode: filter.mode };
      });

      return {
        query: search ? String(search.value || '').trim().toLowerCase() : '',
        filters: list,
        values: values
      };
    }

    function apply() {
      var criteria = collectCriteria();

      // Mode data-driven: modul menyaring array penuh lalu merender sebagian
      // baris (render cap). DOM difilter ulang oleh modul, bukan di sini.
      if (typeof options.onFilter === 'function') {
        options.onFilter(criteria);
        return;
      }

      var rows = table.querySelectorAll('tbody tr[data-row]');
      var visible = 0;

      rows.forEach(function (row) {
        var show = !criteria.query || String(row.getAttribute('data-search') || '').indexOf(criteria.query) !== -1;

        criteria.filters.forEach(function (filter) {
          if (!show) return;
          var value = filter.value;
          if (!value) return;
          var rowValue = String(row.getAttribute(filter.attr) || '');
          if (filter.mode === 'includes') {
            show = rowValue.indexOf(value) !== -1;
          } else {
            show = rowValue === value;
          }
        });

        row.hidden = !show;
        if (show) visible++;
      });

      var emptyRow = table.querySelector('tbody tr[data-empty-row]');
      if (emptyRow) emptyRow.hidden = visible !== 0;
      if (countEl) countEl.textContent = visible + ' ' + label;
    }

    var applySearch = ui.debounce(apply, debounceMs);

    if (search) search.addEventListener('input', applySearch);
    filters.forEach(function (filter) {
      filter.el.addEventListener('change', apply);
    });

    return { apply: apply, applyDebounced: applySearch };
  };

  /* ------------------------------------------------------------------------
   * Modal, konfirmasi & toast
   * ---------------------------------------------------------------------- */

  var modalSeq = 0;

  function syncModalState() {
    var open = document.querySelectorAll('.modal-backdrop.is-open');
    document.body.classList.toggle('modal-open', open.length > 0);
  }

  ui.syncModalState = syncModalState;

  function openModal(options) {
    var opts = options || {};
    var root = document.getElementById('modal-root');
    if (!root) return null;

    var seq = ++modalSeq;
    var titleId = 'dynamic-modal-title-' + seq;
    var backdrop = document.createElement('div');
    var sizeClass = opts.size ? ' modal--' + opts.size : '';

    backdrop.className = 'modal-backdrop is-open';
    backdrop.setAttribute('data-modal-seq', String(seq));
    backdrop.innerHTML =
      '<div class="modal' + sizeClass + '" role="dialog" aria-modal="true" aria-labelledby="' + titleId + '">' +
        '<div class="modal__header">' +
          '<div>' +
            (opts.eyebrow ? '<p class="eyebrow">' + esc(opts.eyebrow) + '</p>' : '') +
            '<h3 id="' + titleId + '">' + esc(opts.title || '') + '</h3>' +
            (opts.subtitle ? '<p>' + esc(opts.subtitle) + '</p>' : '') +
          '</div>' +
          '<button type="button" class="icon-btn modal__close" data-modal-close aria-label="Tutup">' + ICONS.close + '</button>' +
        '</div>' +
        '<div class="modal__body">' + (opts.body || '') + '</div>' +
        (opts.footer ? '<div class="modal__footer">' + opts.footer + '</div>' : '') +
      '</div>';

    var previousFocus = document.activeElement;
    var isClosed = false;

    function resolveBackdropClose() {
      var explicit = (opts.closeOnBackdrop !== undefined) ? opts.closeOnBackdrop : opts.backdropClose;
      if (explicit === false) return false;
      if (explicit === true) return true;
      // Heuristik aman: modal yang berisi form/input tidak ditutup saat klik luar/Escape.
      var markup = String(opts.body || '') + '\n' + String(opts.footer || '');
      if (/\bdata-prevent-backdrop-close\b/i.test(markup)) return false;
      if (/<\s*(form|input|textarea|select)\b/i.test(markup)) return false;
      // Fallback cek DOM (untuk body yang sudah berupa elemen/markup dinamis).
      if (backdrop.querySelector('form, input, textarea, select, [data-prevent-backdrop-close]')) return false;
      return true;
    }

    var allowBackdropClose = resolveBackdropClose();
    backdrop.dataset.backdropClose = allowBackdropClose ? 'true' : 'false';

    function close(result) {
      if (isClosed) return;
      isClosed = true;
      if (typeof opts.onClose === 'function') opts.onClose(result);
      backdrop.classList.remove('is-open');
      global.setTimeout(function () {
        if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
        syncModalState();
      }, 180);
      syncModalState();
      if (previousFocus && typeof previousFocus.focus === 'function') {
        try { previousFocus.focus(); } catch (error) { /* abaikan */ }
      }
    }

    backdrop.addEventListener('click', function (event) {
      if (event.target !== backdrop) return;
      if (allowBackdropClose) {
        close('backdrop');
        return;
      }
      // UX halus: jangan tutup form / jangan hapus isian; kembalikan fokus ke modal.
      var dialog = backdrop.querySelector('.modal');
      if (dialog) {
        dialog.classList.remove('is-shake');
        // paksa reflow agar animasi (jika ada CSS) bisa dipicu ulang
        void dialog.offsetWidth;
        dialog.classList.add('is-shake');
      }
      var focusTarget = backdrop.querySelector(
        '.modal__body input:not([type="hidden"]):not([disabled]), .modal__body select:not([disabled]), .modal__body textarea:not([disabled]), [data-autofocus], .modal__footer .btn--primary, .modal__close'
      );
      if (focusTarget && typeof focusTarget.focus === 'function') {
        try { focusTarget.focus(); } catch (error) { /* abaikan */ }
      }
    });

    backdrop.querySelectorAll('[data-modal-close]').forEach(function (button) {
      button.addEventListener('click', function () { close('cancel'); });
    });

    root.appendChild(backdrop);
    syncModalState();

    if (typeof opts.onMount === 'function') opts.onMount(backdrop, close);

    global.setTimeout(function () {
      if (isClosed) return;
      var target = backdrop.querySelector(
        '.modal__body input:not([type="hidden"]):not([disabled]), .modal__body select:not([disabled]), .modal__body textarea:not([disabled]), [data-autofocus], .modal__footer .btn--primary, .modal__close'
      );
      if (target) {
        try { target.focus(); } catch (error) { /* abaikan */ }
      }
    }, 50);

    return { element: backdrop, close: close };
  }

  ui.openModal = openModal;

  function setBusy(button, busy, label) {
    if (!button) return;
    if (busy) {
      if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
      button.disabled = true;
      button.innerHTML = '<span class="spinner" aria-hidden="true"></span><span>' + esc(label || 'Memproses…') + '</span>';
    } else {
      button.disabled = false;
      if (button.dataset.originalHtml) {
        button.innerHTML = button.dataset.originalHtml;
        delete button.dataset.originalHtml;
      }
    }
  }

  ui.setBusy = setBusy;

  function showInlineError(container, message) {
    if (!container) return;
    if (!message) {
      container.textContent = '';
      container.hidden = true;
      return;
    }
    container.textContent = message;
    container.hidden = false;
  }

  ui.showInlineError = showInlineError;

  function confirmAction(options) {
    var opts = options || {};

    return new Promise(function (resolve) {
      var settled = false;
      var running = false;
      var ref = openModal({
        eyebrow: opts.eyebrow,
        title: opts.title || 'Konfirmasi',
        subtitle: opts.subtitle,
        size: opts.size || 'sm',
        body: (opts.body || '<p>' + esc(opts.message || '') + '</p>') +
          '<div class="form-alert" data-confirm-error hidden role="alert"></div>',
        footer:
          '<button type="button" class="btn btn--ghost" data-modal-close>' + esc(opts.cancelLabel || 'Batal') + '</button>' +
          '<button type="button" class="btn ' + (opts.confirmClass || 'btn--primary') + '" data-confirm>' +
            esc(opts.confirmLabel || 'Lanjutkan') +
          '</button>',
        onClose: function () {
          if (!settled) {
            settled = true;
            resolve(false);
          }
        },
        onMount: function (modal, close) {
          var button = modal.querySelector('[data-confirm]');
          var errorBox = modal.querySelector('[data-confirm-error]');

          if (!button) return;

          button.addEventListener('click', function () {
            if (running) return;

            function finish() {
              if (settled) return;
              settled = true;
              resolve(true);
              close('confirm');
            }

            if (typeof opts.onConfirm !== 'function') {
              finish();
              return;
            }

            running = true;
            showInlineError(errorBox, '');
            setBusy(button, true, opts.busyLabel || 'Memproses…');

            Promise.resolve()
              .then(function () { return opts.onConfirm(); })
              .then(function (result) {
                running = false;
                setBusy(button, false);
                if (result === false) return;
                finish();
              })
              .catch(function (error) {
                running = false;
                setBusy(button, false);
                if (WMS.api.isAuthError(error)) return;
                showInlineError(errorBox, (error && error.message) || 'Terjadi kesalahan. Coba lagi.');
              });
          });
        }
      });

      if (!ref && !settled) {
        settled = true;
        resolve(false);
      }
    });
  }

  ui.confirm = confirmAction;

  function toast(message, tone, title) {
    var root = document.getElementById('toast-root');
    if (!root) return;

    var variant = tone || 'success';
    var icon = variant === 'success' ? ICONS.check : (variant === 'danger' ? ICONS.alert : ICONS.info);
    var element = document.createElement('div');
    element.className = 'toast toast--' + variant;
    element.setAttribute('role', 'status');

    element.innerHTML =
      '<span class="toast__icon">' + icon + '</span>' +
      '<span class="toast__content">' +
        (title ? '<strong>' + esc(title) + '</strong>' : '') +
        '<p>' + esc(message) + '</p>' +
      '</span>' +
      '<button type="button" class="toast__close" aria-label="Tutup notifikasi">' + ICONS.close + '</button>';

    var removed = false;

    function remove() {
      if (removed) return;
      removed = true;
      element.classList.add('is-leaving');
      global.setTimeout(function () {
        if (element.parentNode) element.parentNode.removeChild(element);
      }, 180);
    }

    var closeButton = element.querySelector('.toast__close');
    if (closeButton) closeButton.addEventListener('click', remove);
    root.appendChild(element);
    global.setTimeout(remove, 5500);
  }

  ui.toast = toast;

  /* ------------------------------------------------------------------------
   * Registry modul & router tab
   *
   * Modul yang terdaftar saat ini — masing-masing file mod-*.js memanggil
   * WMS.registerModule() ketika dimuat:
   *   inbound, outbound, inventory, procurement, opname, users.
   *
   * Router tidak memakai mapping hardcoded: tombol sidebar [data-module],
   * panel [data-module-panel], dan deep-link #procurement otomatis terhubung
   * begitu mod-procurement.js selesai dimuat.
   * ---------------------------------------------------------------------- */

  /* Urutan resmi modul pada shell; dipakai untuk fallback deep-link. */
  var MODULE_ORDER = ['inbound', 'outbound', 'inventory', 'procurement', 'opname', 'laporan', 'users'];

  function registerModule(definition) {
    if (!definition || !definition.id) return null;

    var def = {
      id: String(definition.id),
      label: definition.label || definition.id,
      eyebrow: definition.eyebrow || '',
      title: definition.title || definition.label || definition.id,
      description: definition.description || '',
      requiresRole: definition.requiresRole || null,
      mount: definition.mount,
      refresh: definition.refresh,
      mounted: false,
      element: null
    };

    state.modules[def.id] = def;
    return def;
  }

  WMS.registerModule = registerModule;

  function roleRank(role) {
    return (CONFIG.ROLE_RANK || {})[String(role || '').toUpperCase()] || 0;
  }

  function isFinanceRole(role) {
    var value = String(
      role || (WMS.auth && typeof WMS.auth.getRole === 'function' ? WMS.auth.getRole() : '') || ''
    ).toUpperCase();
    return value === 'FINANCE';
  }

  function canAccess(def) {
    if (!def) return false;
    // FINANCE: boleh Dashboard Gudang (kartu disaring per hak akses) + Pusat Laporan.
    // Seluruh modul mutasi gudang lain tetap ditolak.
    if (isFinanceRole()) return def.id === 'laporan' || def.id === 'dashboard';
    if (!def.requiresRole) return true;
    return roleRank(WMS.auth && WMS.auth.getRole()) >= roleRank(def.requiresRole);
  }

  /**
   * Menu "Monitoring HR" untuk role supervisor: SUPERVISOR, HOD.
   * STAFF tidak boleh melihat tautan ini.
   *
   * @param {string} [role] Role opsional; default dari sesi aktif.
   * @return {boolean} True jika role berhak membuka dashboard HR.
   */
  function canMonitorHr(role) {
    var value = String(
      role || (WMS.auth && typeof WMS.auth.getRole === 'function' ? WMS.auth.getRole() : '') || ''
    ).toUpperCase();

    var normalized = value === 'SPV' ? 'SUPERVISOR' : value;
    return normalized === 'SUPERVISOR' || normalized === 'HOD';
  }

  /**
   * Menyinkronkan visibilitas seluruh tautan [data-hr-nav] dengan role sesi.
   * Dipanggil saat boot, sesi dibuat, dan logout.
   */
  function syncHrNav() {
    var authenticated = !!(WMS.auth && typeof WMS.auth.getSession === 'function' && WMS.auth.getSession());
    var allowed = authenticated && canMonitorHr();

    document.querySelectorAll('[data-hr-nav]').forEach(function (element) {
      element.hidden = !allowed;
      element.setAttribute('aria-hidden', allowed ? 'false' : 'true');
      element.style.display = allowed ? '' : 'none';
    });
  }

  /**
   * Modul pertama yang terdaftar dan boleh diakses sesuai urutan shell.
   * Dipakai ketika hash tidak valid / modul tidak tersedia.
   *
   * @return {string} ID modul atau string kosong.
   */
  function defaultModuleId() {
    for (var i = 0; i < MODULE_ORDER.length; i++) {
      var id = MODULE_ORDER[i];
      if (state.modules[id] && canAccess(state.modules[id])) return id;
    }
    return Object.keys(state.modules)[0] || '';
  }

  function modulePanel(id) {
    return document.querySelector('[data-module-panel="' + id + '"]');
  }

  function setActiveNav(id) {
    document.querySelectorAll('.sidebar__nav [data-module]').forEach(function (button) {
      var active = button.getAttribute('data-module') === id;
      button.classList.toggle('is-active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
  }

  function setPageTitle(def) {
    var titleEl = document.getElementById('page-title');
    var eyebrowEl = document.getElementById('page-eyebrow');
    if (titleEl) titleEl.textContent = def ? (def.title || def.label) : 'Dashboard Gudang';
    if (eyebrowEl) eyebrowEl.textContent = def ? (def.eyebrow || 'Modul Operasional') : 'WMS Terpadu';
    var entityName = state.entity ? state.entity.name : 'WMS Terpadu';
    document.title = (def ? (def.title || def.label) + ' · ' : '') + entityName + ' · WMS Terpadu';
  }

  function showFatal(panel, error, retry) {
    if (!panel) return;
    panel.innerHTML = '<div class="card"><div class="card__body">' +
      ui.errorState((error && error.message) || 'Modul tidak dapat dimuat.') +
      '</div></div>';
    ui.bindRetry(panel, retry);
  }

  function mountModule(def) {
    var panel = def.element || modulePanel(def.id);
    if (!panel) return Promise.resolve();

    def.element = panel;
    return Promise.resolve()
      .then(function () { return def.mount(panel); })
      .catch(function (error) {
        if (WMS.api.isAuthError(error)) return;
        def.mounted = false;
        showFatal(panel, error, function () {
          def.mounted = true;
          mountModule(def);
        });
      });
  }

  function activate(id, options) {
    var def = state.modules[id];

    if (!def) {
      // Panel shell tersedia tetapi skrip modul gagal dimuat / belum terdaftar.
      var shellPanel = modulePanel(id);

      if (shellPanel) {
        document.querySelectorAll('[data-module-panel]').forEach(function (section) {
          section.hidden = section.getAttribute('data-module-panel') !== id;
        });
        setActiveNav(id);
        showFatal(
          shellPanel,
          new Error('Modul "' + id + '" belum terdaftar pada router. Muat ulang halaman untuk memuat ulang modul.'),
          function () { global.location.reload(); }
        );
      }

      return;
    }

    if (!WMS.auth || !WMS.auth.getSession()) {
      WMS.auth.showLogin('');
      return;
    }

    if (isFinanceRole() && id !== 'laporan' && id !== 'dashboard') {
      ui.toast('Role FINANCE hanya dapat membuka Pusat Laporan dan valuasi HPP.', 'warning', 'Akses ditolak');
      activate('laporan', { silent: true });
      return;
    }

    if (id === 'users' && String(WMS.auth && WMS.auth.getRole() || '').toUpperCase() !== 'SUPERVISOR') {
      ui.toast('Fitur ini hanya tersedia untuk Supervisor.', 'warning', 'Akses ditolak');
      activate('inbound', { silent: true });
      return;
    }

    if (!canAccess(def)) {
      ui.toast('Fitur ini hanya tersedia untuk Supervisor.', 'warning', 'Akses ditolak');
      if (state.activeModule !== 'inbound') activate('inbound', { silent: true });
      return;
    }

    var panel = modulePanel(id);
    if (!panel) return;

    document.querySelectorAll('[data-module-panel]').forEach(function (section) {
      section.hidden = section.getAttribute('data-module-panel') !== id;
    });

    state.activeModule = id;
    WMS.activeModule = id;
    if (document.body) document.body.setAttribute('data-active-module', id);
    setActiveNav(id);
    setPageTitle(def);

    if (global.history && global.history.replaceState) {
      try { global.history.replaceState(null, '', '#' + id); } catch (error) { /* abaikan */ }
    }

    closeMobileNav();

    if (!def.mounted) {
      def.mounted = true;
      def.element = panel;
      return mountModule(def).then(function (result) {
        if (def.mounted) WMS.cache.set(tabCacheKey(id), true);
        return result;
      });
    }

    if (typeof def.refresh === 'function') {
      var cacheKey = tabCacheKey(id);
      var dirty = WMS.consumeDirty(id);

      // Perpindahan cepat antar-tab tanpa perubahan data: pertahankan tampilan
      // dan data yang sudah dimuat, jangan panggil API lagi.
      if (!dirty && WMS.cache.isFresh(cacheKey)) {
        return Promise.resolve();
      }

      // Modul sudah pernah dimount: jangan kosongkan tabel dengan skeleton.
      // Data lama tetap tampil, pembaruan berjalan di latar belakang.
      return Promise.resolve()
        .then(function () { return def.refresh({ silent: true }); })
        .then(function (result) {
          WMS.cache.set(cacheKey, true);
          return result;
        })
        .catch(function (error) {
          if (WMS.api.isAuthError(error)) return;
          ui.toast((error && error.message) || 'Gagal memuat ulang data.', 'danger');
        });
    }

    return Promise.resolve();
  }

  function refreshActive() {
    if (state.activeModule === 'inventory' || state.activeModule === 'inbound') WMS.consumeDirty(state.activeModule);
    var def = state.modules[state.activeModule];
    if (def && typeof def.refresh === 'function') {
      return Promise.resolve(def.refresh({ silent: true }))
        .then(function (result) {
          WMS.cache.set(tabCacheKey(state.activeModule), true);
          return result;
        })
        .catch(function (error) {
          if (WMS.api.isAuthError(error)) return;
          ui.toast((error && error.message) || 'Gagal memuat ulang data.', 'danger');
        });
    }
    return Promise.resolve();
  }

  function resetModules() {
    Object.keys(state.modules).forEach(function (id) {
      var def = state.modules[id];
      def.mounted = false;
      def.element = null;
      var panel = modulePanel(id);
      if (panel) panel.innerHTML = '';
    });
    state.activeModule = null;
    WMS.activeModule = null;
    setActiveNav('');
  }

  function onAuthenticated(event) {
    var detail = event && event.detail ? event.detail : {};
    state.session = detail.session || (WMS.auth && WMS.auth.getSession());
    WMS.session = state.session;
    syncHrNav();

    loadMasterData();

    var hash = String(global.location.hash || '').replace('#', '').trim().toLowerCase();
    var target;
    // Tanpa hash / #dashboard (load awal, refresh, pindah gudang) -> Dashboard Gudang.
    if (!hash || hash === 'dashboard') {
      target = (state.modules.dashboard && canAccess(state.modules.dashboard)) ? 'dashboard' : defaultModuleId();
    } else {
      target = state.modules[hash] && canAccess(state.modules[hash]) ? hash : defaultModuleId();
    }
    // Guard eksplisit: deep-link #users hanya untuk SUPERVISOR.
    if (hash === 'users' && String(WMS.auth && WMS.auth.getRole() || '').toUpperCase() !== 'SUPERVISOR') target = 'inbound';

    if (!state.modules[target]) target = defaultModuleId();
    if (!target) return;

    activate(target, { silent: true });
  }

  function onLogout() {
    state.session = null;
    WMS.session = null;
    resetModules();
    if (document.body) document.body.removeAttribute('data-active-module');
    setPageTitle(null);
    setActiveNav('');
    syncHrNav();
  }

  /* ------------------------------------------------------------------------
   * Dashboard Gudang (landing / pintasan) — modul SPA ringan
   * ---------------------------------------------------------------------- */

  function dashboardEntity() {
    var code = String(WMS.warehouseCode || state.warehouse || '').toUpperCase();
    var ent = (WMS.warehouses && WMS.warehouses[code]) || WMS.entity || state.entity || {};
    var isEpic = code === 'EPIC';
    return {
      code: code || 'EPIC',
      name: ent.name || (isEpic ? 'Gudang CV EPIC' : 'Gudang PT GEA'),
      company: ent.company || (isEpic ? 'CV EPIC' : 'PT GEA'),
      logo: ent.logo || (isEpic ? 'assets/img/logo-epic.png' : 'assets/img/logo-gea.png'),
      title: isEpic ? 'CV. EPIC — Pusat Kendali Gudang' : 'PT. Gudang Edukasi Anak — Pusat Kendali Gudang',
      hrHref: 'dashboard-hr.html?from=' + encodeURIComponent(code || 'EPIC')
    };
  }

  function witaDateChip() {
    try {
      var now = new Date();
      var fmt = new Intl.DateTimeFormat('id-ID', {
        timeZone: WITA_TIME_ZONE,
        weekday: 'long', day: '2-digit', month: 'long', year: 'numeric'
      });
      return fmt.format(now) + ' WITA';
    } catch (e) {
      return todayIsoWita() + ' WITA';
    }
  }

  function roleCanAccessAllowedRoles(allowedRolesCsv) {
    var role = String((WMS.auth && WMS.auth.getRole && WMS.auth.getRole()) || (state.session && state.session.user && state.session.user.role) || '').toUpperCase();
    role = role === 'SPV' ? 'SUPERVISOR' : role;
    var allowed = String(allowedRolesCsv || '')
      .split(',')
      .map(function (s) { return String(s || '').trim().toUpperCase(); })
      .filter(Boolean);
    return allowed.indexOf(role) !== -1;
  }

  function roleCanAccessDashboardCard(item) {
    var role = String((WMS.auth && WMS.auth.getRole && WMS.auth.getRole()) || (state.session && state.session.user && state.session.user.role) || '').toUpperCase();
    role = role === 'SPV' ? 'SUPERVISOR' : role;
    if (!role) return false;
    if (item.allowedRoles) return roleCanAccessAllowedRoles(item.allowedRoles);
    if (item.requiresRole) return roleRank(role) >= roleRank(item.requiresRole);
    // default: follow module access rules if module-based
    if (item.module && state.modules[item.module]) return canAccess(state.modules[item.module]);
    // dashboard/laporan-like fallback
    if (isFinanceRole(role)) return item.module === 'laporan' || item.module === 'dashboard';
    return true;
  }

  function dashboardShortcutItems() {
    var ent = dashboardEntity();
    return [
      { id: 'inbound', module: 'inbound', label: 'Inbound', category: 'Operasional', desc: 'Penerimaan barang, QC, dan putaway ke stok gudang.', allowedRoles: 'STAFF,SUPERVISOR,HOD', icon: 'inbound' },
      { id: 'outbound', module: 'outbound', label: 'Outbound', category: 'Operasional', desc: 'Picking, dispatch, dan pemantauan pengiriman keluar.', allowedRoles: 'STAFF,SUPERVISOR,HOD', icon: 'outbound' },
      { id: 'inventory', module: 'inventory', label: 'Inventory & Transfer', category: 'Persediaan', desc: 'Pantau stok aktif/karantina, kartu stok, dan transfer.', allowedRoles: 'STAFF,SUPERVISOR,HOD', icon: 'inventory' },
      { id: 'procurement', module: 'procurement', label: 'Pengajuan Order', category: 'Operasional', desc: 'Buat dan pantau pengajuan order/kebutuhan barang.', allowedRoles: 'STAFF,SUPERVISOR,HOD', icon: 'procurement' },
      { id: 'opname', module: 'opname', label: 'Stock Opname', category: 'Persediaan', desc: 'Sesi stock opname, hitung fisik, dan persetujuan hasil.', requiresRole: 'SUPERVISOR', icon: 'opname' },
      { id: 'laporan', module: 'laporan', label: 'Laporan', category: 'Laporan', desc: 'Pusat laporan PDF/operasional dan rekap per entitas.', allowedRoles: 'STAFF,SUPERVISOR,HOD,FINANCE', icon: 'laporan' },
      { id: 'monitoring-so', href: 'dashboard-so.html', label: 'Monitoring SO', category: 'Monitoring', desc: 'Pantau progres dan riwayat sesi stock opname.', allowedRoles: 'SUPERVISOR,HOD', icon: 'monitoring-so' },
      { id: 'monitoring-hr', href: ent.hrHref, label: 'Monitoring HR', category: 'Monitoring', desc: 'Monitoring HR/gudang sesuai konteks entitas aktif.', allowedRoles: 'SUPERVISOR,HOD', icon: 'monitoring-hr', hrNav: true },
      { id: 'users', module: 'users', label: 'Manajemen Pengguna', category: 'Admin', desc: 'Kelola akun pengguna dan hak akses operasional.', requiresRole: 'SUPERVISOR', icon: 'users' }
    ];
  }

  function dashboardIcon(name) {
    var base = 'class="dash-icon__svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
    var icons = {
      inbound: '<svg ' + base + '><path d="M12 3v10"/><path d="m8 9 4 4 4-4"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>',
      outbound: '<svg ' + base + '><path d="M3 7h11v9H3z"/><path d="M14 10h4l3 3v3h-7z"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/></svg>',
      inventory: '<svg ' + base + '><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 16 9 5 9-5"/></svg>',
      procurement: '<svg ' + base + '><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6"/><path d="M9 17h4"/></svg>',
      opname: '<svg ' + base + '><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1"/><path d="m9 13 2 2 4-4"/></svg>',
      laporan: '<svg ' + base + '><path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 12h6"/><path d="M9 16h6"/></svg>',
      'monitoring-so': '<svg ' + base + '><path d="M4 19V5a2 2 0 0 1 2-2h9l4 4v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/><path d="m8 12 2 2 4-4"/></svg>',
      'monitoring-hr': '<svg ' + base + '><circle cx="9" cy="8" r="3"/><path d="M3 20v-1a6 6 0 0 1 12 0v1"/><path d="M16 11a3 3 0 1 0 0-6"/><path d="M18 14a5 5 0 0 1 3 5v1"/></svg>',
      users: '<svg ' + base + '><circle cx="9" cy="8" r="3"/><path d="M3 20v-1a6 6 0 0 1 12 0v1"/><path d="M16 11a3 3 0 1 0 0-6"/><path d="M18 14a5 5 0 0 1 3 5v1"/></svg>',
      dashboard: '<svg ' + base + '><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/></svg>'
    };
    return icons[name] || icons.dashboard;
  }

  function renderDashboard(panel) {
    if (!panel) return;
    var ent = dashboardEntity();
    var role = String((WMS.auth && WMS.auth.getRole && WMS.auth.getRole()) || '').toUpperCase();
    var finance = isFinanceRole(role);
    var shortcuts = dashboardShortcutItems().filter(roleCanAccessDashboardCard);
    var kpis = [
      { id: 'putaway', label: 'Menunggu Putaway', module: 'inbound', category: 'Inbound', allowedRoles: 'STAFF,SUPERVISOR,HOD', icon: 'inbound', hint: 'Item inbound masih menunggu putaway' },
      { id: 'picked', label: 'Perlu Dispatch (Picked)', module: 'outbound', category: 'Outbound', allowedRoles: 'STAFF,SUPERVISOR,HOD', icon: 'outbound', hint: 'Order sudah dipick, siap dispatch' },
      { id: 'lowstock', label: 'Stok Menipis', module: 'inventory', category: 'Inventory', allowedRoles: 'STAFF,SUPERVISOR,HOD', icon: 'inventory', hint: 'SKU dengan stok rendah / habis' },
      { id: 'soactive', label: 'Sesi SO Aktif', module: 'opname', category: 'Stock Opname', requiresRole: 'SUPERVISOR', icon: 'opname', hint: 'Sesi stock opname yang masih aktif' }
    ].filter(roleCanAccessDashboardCard);

    panel.innerHTML = '' +
      '<div class="dashboard-home">' +
        '<section class="dash-hero card">' +
          '<div class="dash-hero__brand">' +
            '<div class="dash-hero__logo-wrap"><img class="dash-hero__logo" src="' + esc(ent.logo) + '" alt="Logo ' + esc(ent.company) + '" onerror="this.style.display=\'none\'"></div>' +
            '<div class="dash-hero__copy">' +
              '<p class="eyebrow">Dashboard Gudang</p>' +
              '<h2 class="dash-hero__title">' + esc(ent.title) + '</h2>' +
              '<p class="dash-hero__desc">Pusat kendali operasional gudang. Pilih modul di bawah untuk mulai bekerja, atau gunakan menu samping.</p>' +
            '</div>' +
          '</div>' +
          '<div class="dash-hero__meta">' +
            '<span class="dash-chip"><span class="dash-chip__dot" aria-hidden="true"></span>' + esc(ent.name) + '</span>' +
            '<span class="dash-chip dash-chip--muted" id="dash-date-chip">' + esc(witaDateChip()) + '</span>' +
          '</div>' +
        '</section>' +

        (kpis.length ? (
        '<section class="dash-section">' +
          '<div class="dash-section__head">' +
            '<div><p class="eyebrow">Ringkasan Live</p><h3 class="dash-section__title">Status Operasional</h3></div>' +
            '<span class="dash-section__note" id="dash-kpi-status">Memuat ringkasan...</span>' +
          '</div>' +
          '<div class="dash-kpi-grid" id="dash-kpi-grid">' +
            kpis.map(function (kpi) {
              return '' +
                '<button type="button" class="dash-kpi card" data-dash-goto="' + esc(kpi.module) + '" data-kpi-id="' + esc(kpi.id) + '">' +
                  '<div class="dash-kpi__top">' +
                    '<span class="dash-icon dash-icon--soft">' + dashboardIcon(kpi.icon) + '</span>' +
                    '<span class="dash-kpi__badge">' + esc(kpi.category) + '</span>' +
                  '</div>' +
                  '<div class="dash-kpi__value" id="dash-kpi-' + esc(kpi.id) + '">-</div>' +
                  '<div class="dash-kpi__label">' + esc(kpi.label) + '</div>' +
                  '<div class="dash-kpi__hint">' + esc(kpi.hint) + '</div>' +
                '</button>';
            }).join('') +
          '</div>' +
        '</section>') : '') +

        '<section class="dash-section">' +
          '<div class="dash-section__head">' +
            '<div><p class="eyebrow">Menu Cepat</p><h3 class="dash-section__title">Jalan Pintas Modul</h3></div>' +
            '<span class="dash-section__note">' + esc(shortcuts.length) + ' menu tersedia</span>' +
          '</div>' +
          '<div class="dash-shortcut-grid" id="dash-shortcut-grid">' +
            (shortcuts.length ? shortcuts.map(function (item) {
              var isLink = !!item.href;
              var tag = isLink ? 'a' : 'button';
              var attrs = isLink
                ? ' href="' + esc(item.href) + '"'
                : ' type="button" data-dash-goto="' + esc(item.module) + '"';
              return '' +
                '<' + tag + ' class="dash-shortcut card"' + attrs + '>' +
                  '<div class="dash-shortcut__top">' +
                    '<span class="dash-icon dash-icon--soft">' + dashboardIcon(item.icon) + '</span>' +
                    '<span class="dash-kpi__badge">' + esc(item.category) + '</span>' +
                  '</div>' +
                  '<div class="dash-shortcut__body">' +
                    '<div class="dash-shortcut__title">' + esc(item.label) + '</div>' +
                    '<div class="dash-shortcut__desc">' + esc(item.desc) + '</div>' +
                  '</div>' +
                  '<div class="dash-shortcut__cta"><span>Buka</span><svg class="dash-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg></div>' +
                '</' + tag + '>';
            }).join('') : '<div class="card"><div class="card__body">Tidak ada menu yang tersedia untuk peran ini.</div></div>') +
          '</div>' +
        '</section>' +
      '</div>';

    // Bind shortcut/KPI clicks (SPA modules)
    panel.querySelectorAll('[data-dash-goto]').forEach(function (el) {
      el.addEventListener('click', function () {
        var target = el.getAttribute('data-dash-goto');
        if (!target) return;
        if (!WMS.auth || !WMS.auth.getSession()) { if (WMS.auth && WMS.auth.showLogin) WMS.auth.showLogin(''); return; }
        activate(target);
      });
    });
  }

  function setDashKpi(id, value) {
    var el = document.getElementById('dash-kpi-' + id);
    if (!el) return;
    el.textContent = (value === null || value === undefined) ? '-' : String(value);
    el.classList.remove('is-loading');
  }

  function loadDashboardKpis(panel) {
    if (!panel) return Promise.resolve();
    var status = panel.querySelector('#dash-kpi-status');
    if (status) status.textContent = 'Memuat ringkasan...';

    var role = String((WMS.auth && WMS.auth.getRole && WMS.auth.getRole()) || '').toUpperCase();
    var finance = isFinanceRole(role);
    var tasks = [];

    function safeCount(promise, picker) {
      return Promise.resolve(promise)
        .then(function (res) { return picker(res); })
        .catch(function () { return null; });
    }

    if (!finance && roleCanAccessDashboardCard({ allowedRoles: 'STAFF,SUPERVISOR,HOD', module: 'inbound' })) {
      tasks.push(safeCount(WMS.api.request('INBOUND_PENDING'), function (res) {
        var items = (res && (res.items || res.data)) || (Array.isArray(res) ? res : []);
        return Array.isArray(items) ? items.length : 0;
      }).then(function (n) { setDashKpi('putaway', n); }));
    }
    if (!finance && roleCanAccessDashboardCard({ allowedRoles: 'STAFF,SUPERVISOR,HOD', module: 'outbound' })) {
      tasks.push(safeCount(WMS.api.request('OUTBOUND_LIST'), function (res) {
        var items = (res && (res.items || res.data || res.orders)) || (Array.isArray(res) ? res : []);
        items = Array.isArray(items) ? items : [];
        var picked = 0;
        for (var i = 0; i < items.length; i++) {
          var st = String((items[i] && (items[i].Status_Kirim || items[i].status || items[i].status_kirim)) || '').toUpperCase();
          if (st === 'PICKED') picked++;
        }
        return picked;
      }).then(function (n) { setDashKpi('picked', n); }));
    }
    if (!finance && roleCanAccessDashboardCard({ allowedRoles: 'STAFF,SUPERVISOR,HOD', module: 'inventory' })) {
      tasks.push(safeCount(WMS.api.request('INVENTORY_LIST'), function (res) {
        var items = (res && (res.items || res.data)) || (Array.isArray(res) ? res : []);
        items = Array.isArray(items) ? items : [];
        var low = 0;
        for (var i = 0; i < items.length; i++) {
          var it = items[i] || {};
          var stok = num(it.Stok_Aktif != null ? it.Stok_Aktif : it.stok_aktif);
          var minv = num(it.Min_Stok != null ? it.Min_Stok : (it.min_stok != null ? it.min_stok : (CONFIG.LOW_STOCK_THRESHOLD || 10)));
          if (stok <= 0 || stok <= minv) low++;
        }
        return low;
      }).then(function (n) { setDashKpi('lowstock', n); }));
    }
    if (!finance && roleCanAccessDashboardCard({ requiresRole: 'SUPERVISOR', module: 'opname' })) {
      tasks.push(safeCount(WMS.api.request('OPNAME_PENDING'), function (res) {
        var items = (res && (res.items || res.data || res.sessions)) || (Array.isArray(res) ? res : []);
        if (Array.isArray(items)) return items.length;
        if (res && Array.isArray(res.activeItems)) return res.activeItems.length;
        if (res && typeof res.activeCount === 'number') return res.activeCount;
        return 0;
      }).then(function (n) { setDashKpi('soactive', n); }));
    }

    if (!tasks.length) {
      if (status) status.textContent = 'Ringkasan tidak tersedia untuk peran ini.';
      return Promise.resolve();
    }

    return Promise.all(tasks).then(function () {
      if (status) status.textContent = 'Diperbarui ' + formatDateTimeWita(new Date()) + ' WITA';
    }).catch(function () {
      if (status) status.textContent = 'Sebagian ringkasan gagal dimuat.';
    });
  }

  function mountDashboard(panel) {
    renderDashboard(panel);
    // non-blocking KPI load
    loadDashboardKpis(panel);
    return Promise.resolve();
  }

  function refreshDashboard() {
    var panel = modulePanel('dashboard');
    if (!panel) return Promise.resolve();
    // Refresh KPI + tanggal (ringan). Jangan rebuild struktur agresif bila tidak perlu.
    var chip = panel.querySelector('#dash-date-chip');
    if (chip) chip.textContent = witaDateChip();
    // Pastikan visibilitas kartu sesuai sesi saat ini (mis. setelah login/role berubah)
    renderDashboard(panel);
    return loadDashboardKpis(panel);
  }

  // Register dashboard module (landing). Aman: dipanggil saat script load.
  registerModule({
    id: 'dashboard',
    label: 'Dashboard Gudang',
    title: 'Dashboard Gudang',
    mount: mountDashboard,
    refresh: refreshDashboard
  });

  /* ------------------------------------------------------------------------
   * Sidebar theme toggle (Terang Bersih / Gelap Elegan)
   * ---------------------------------------------------------------------- */

  var SIDEBAR_THEME_KEY = 'wms_sidebar_theme';

  function readSidebarTheme() {
    try {
      var v = String(global.localStorage.getItem(SIDEBAR_THEME_KEY) || '').toLowerCase();
      return v === 'dark' ? 'dark' : 'light';
    } catch (e) {
      return 'light';
    }
  }

  function applySidebarTheme(theme) {
    var dark = theme === 'dark';
    if (document.body) document.body.classList.toggle('sidebar-dark', dark);
    var btn = document.getElementById('sidebar-theme-toggle');
    var label = document.getElementById('sidebar-theme-toggle-label');
    if (btn) {
      btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
      btn.setAttribute('aria-label', dark ? 'Aktifkan sidebar terang' : 'Aktifkan sidebar gelap');
      btn.title = dark ? 'Sidebar: Gelap elegan' : 'Sidebar: Terang bersih';
    }
    if (label) label.textContent = dark ? 'Sidebar Terang' : 'Sidebar Gelap';
    var icon = btn ? btn.querySelector('.sidebar-theme-toggle__icon') : null;
    if (icon) {
      icon.innerHTML = dark
        ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.5M12 19.5V22M4.22 4.22l1.77 1.77M17.01 17.01l1.77 1.77M2 12h2.5M19.5 12H22M4.22 19.78l1.77-1.77M17.01 6.99l1.77-1.77"/>'
        : '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>';
    }
    return dark ? 'dark' : 'light';
  }

  function setSidebarTheme(theme) {
    var next = theme === 'dark' ? 'dark' : 'light';
    try { global.localStorage.setItem(SIDEBAR_THEME_KEY, next); } catch (e) {}
    return applySidebarTheme(next);
  }

  function initSidebarTheme() {
    applySidebarTheme(readSidebarTheme());
    var btn = document.getElementById('sidebar-theme-toggle');
    if (btn && !btn.__wmsBound) {
      btn.__wmsBound = true;
      btn.addEventListener('click', function () {
        setSidebarTheme(readSidebarTheme() === 'dark' ? 'light' : 'dark');
      });
    }
  }

  /* ------------------------------------------------------------------------
   * Mobile sidebar
   * ---------------------------------------------------------------------- */

  function openMobileNav() {
    document.body.classList.add('nav-open');
  }

  function closeMobileNav() {
    document.body.classList.remove('nav-open');
  }

  function bindShell() {
    document.querySelectorAll('.sidebar__nav [data-module]').forEach(function (button) {
      button.addEventListener('click', function () {
        var id = button.getAttribute('data-module') || button.getAttribute('data-tab');
        if (!WMS.auth.getSession()) {
          WMS.auth.showLogin('');
          return;
        }
        activate(id);
      });
    });

    document.addEventListener('click', function (event) {
      var goto = event.target.closest ? event.target.closest('[data-goto]') : null;
      if (!goto) return;
      event.preventDefault();
      activate(goto.getAttribute('data-goto'));
    });

    var navToggle = document.getElementById('nav-toggle');
    if (navToggle) {
      navToggle.addEventListener('click', function () {
        if (document.body.classList.contains('nav-open')) closeMobileNav();
        else openMobileNav();
      });
    }

    var overlay = document.getElementById('sidebar-overlay');
    if (overlay) overlay.addEventListener('click', closeMobileNav);

    global.addEventListener('hashchange', function () {
      var id = String(global.location.hash || '').replace('#', '').trim().toLowerCase();
      if (!id || id === state.activeModule) return;
      if (id === 'users' && String(WMS.auth && WMS.auth.getRole() || '').toUpperCase() !== 'SUPERVISOR') {
        global.history.replaceState(null, '', '#inbound');
        if (WMS.auth.getSession()) activate('inbound', { silent: true });
        return;
      }
      if (state.modules[id] && canAccess(state.modules[id]) && WMS.auth.getSession()) {
        activate(id, { silent: true });
      } else if (id && WMS.auth && WMS.auth.getSession()) {
        global.history.replaceState(null, '', '#' + (state.activeModule || 'inbound'));
      }
    });

    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;

      var openModals = Array.prototype.slice.call(document.querySelectorAll('#modal-root .modal-backdrop.is-open'));
      if (openModals.length) {
        var last = openModals[openModals.length - 1];
        // Modal form/input (backdropClose false) tidak ditutup pakai Escape agar isian tidak hilang.
        if (last && last.dataset && last.dataset.backdropClose === 'false') return;
        var closeBtn = last.querySelector('[data-modal-close]');
        if (closeBtn) {
          closeBtn.click();
          return;
        }
      }

      if (document.body.classList.contains('nav-open')) closeMobileNav();
    });

    document.addEventListener('wms:session', onAuthenticated);
    document.addEventListener('wms:logout', onLogout);

    document.addEventListener('wms:master', function () {
      var def = state.modules[state.activeModule];
      if (def && def.mounted && typeof def.onMaster === 'function') {
        try { def.onMaster(); } catch (error) { /* abaikan */ }
      }
    });
  }

  function boot() {
    if (boot.done) return;
    // Halaman non-operasional (mis. dashboard-so) boleh memuat core-router
    // hanya untuk helper UI tanpa menjalankan shell router.
    if (document.body && String(document.body.getAttribute('data-router') || '').toLowerCase() === 'off') {
      boot.done = true;
      return;
    }
    boot.done = true;

    state.warehouse = WMS.warehouseCode;
    state.entity = WMS.entity;

    bindShell();
    initSidebarTheme();
    loadMasterCacheIntoState();
    setPageTitle(null);
    syncHrNav();

    if (!WMS.warehouseCode || !WMS.entity) {
      document.body.classList.remove('auth-gate');
      var main = document.getElementById('module-root');
      if (main) {
        main.innerHTML = '<div class="card"><div class="card__body">' +
          ui.errorState('Halaman ini tidak memiliki atribut data-warehouse yang valid (EPIC / GEA).') +
          '</div></div>';
      }
      return;
    }

    if (WMS.auth && typeof WMS.auth.init === 'function') WMS.auth.init();
  }

  WMS.router = {
    boot: boot,
    activate: activate,
    refreshActive: refreshActive,
    getActive: function () { return state.activeModule; },
    getModules: function () { return state.modules; },
    canMonitorHr: canMonitorHr,
    syncHrNav: syncHrNav
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
