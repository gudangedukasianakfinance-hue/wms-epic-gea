/**
 * overview.js
 * ---------------------------------------------------------------------------
 * Frontend slide-ready untuk WAREHOUSE OVERVIEW (CV. EPIC & PT. GEA).
 *
 * Memanggil endpoint publik WAREHOUSE_EXECUTIVE_OVERVIEW (tanpa token) lalu
 * merender dua kartu besar berdampingan: Penyelesaian PO dan Performa Kirim
 * / Delay. Dirancang untuk rasio 16:9 agar pas di slide Canva (embed) maupun
 * layar penuh manajemen.
 *
 * Parameter URL:
 *   ?view=po      Hanya tampilkan bagian Penyelesaian PO.
 *   ?view=delay   Hanya tampilkan bagian Performa Kirim / Delay.
 *   ?embed=1      (dibaca oleh CSS) menyembunyikan kontrol navigasi atas.
 */

(function (global) {
  'use strict';

  var document = global.document;
  var location = global.location;
  var setTimeout = global.setTimeout;
  var clearTimeout = global.clearTimeout;

  var API_URL = (global.WMS && global.WMS.config && global.WMS.config.API_URL) ||
    (global.API_URL || '');

  var MONTHS_ID = [
    'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
    'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des'
  ];

  var ACCENT = {
    EPIC: '#ea580c',
    GEA: '#1d4ed8'
  };

  var STATE = {
    view: '',
    bulan: '',
    tahun: '',
    embed: false,
    timer: null,
    intervalId: null
  };

  /* ------------------------------------------------------------------ *
   *  Util DOM
   * ------------------------------------------------------------------ */
  function $(sel) {
    return document.querySelector(sel);
  }

  function parseQuery() {
    var params = {};
    try {
      var search = location && location.search ? location.search : '';
      if (search.charAt(0) === '?') search = search.slice(1);
      var pairs = search.split('&');
      for (var i = 0; i < pairs.length; i++) {
        var kv = pairs[i].split('=');
        if (kv.length === 2) {
          params[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1]);
        }
      }
    } catch (error) {}
    return params;
  }

  function text(el, value) {
    if (!el) return;
    el.textContent = value == null ? '' : String(value);
  }

  function show(el) {
    if (el) el.classList.remove('hidden');
  }
  function hide(el) {
    if (el) el.classList.add('hidden');
  }

  /* ------------------------------------------------------------------ *
   *  Grafik batang SVG murni (tanpa library eksternal)
   * ------------------------------------------------------------------ */
  function drawBarChart(svgId, monthly, accentColor) {
    var svg = document.getElementById(svgId);
    if (!svg) return;

    // Bersihkan isi lama.
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    var box = svg.getBoundingClientRect();
    var width = box.width || 560;
    var height = box.height || 110;
    if (width < 40) {
      // SVG belum ter-layout: coba lagi setelah frame.
      setTimeout(function () { drawBarChart(svgId, monthly, accentColor); }, 60);
      return;
    }

    var padding = { left: 14, right: 8, top: 6, bottom: 20 };
    var chartWidth = width - padding.left - padding.right;
    var chartHeight = height - padding.top - padding.bottom;
    var barCount = 12;
    var barWidth = chartWidth / barCount * 0.62;
    var gap = (chartWidth / barCount) * 0.38;

    var max = 0;
    for (var i = 0; i < barCount; i++) {
      var v = Number(monthly[i]) || 0;
      if (v > max) max = v;
    }
    if (max < 1) max = 1;

    var ns = 'http://www.w3.org/2000/svg';
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    svg.setAttribute('class', '');
    svg.style.display = 'block';

    var group = document.createElementNS(ns, 'g');
    group.setAttribute('transform', 'translate(' + padding.left + ',' + padding.top + ')');

    for (var i = 0; i < barCount; i++) {
      var value = Number(monthly[i]) || 0;
      var barHeight = chartHeight * (value / max);
      var x = i * (barWidth + gap);
      var y = chartHeight - barHeight;

      var bar = document.createElementNS(ns, 'rect');
      bar.setAttribute('x', String(x));
      bar.setAttribute('y', String(y));
      bar.setAttribute('width', String(barWidth));
      bar.setAttribute('height', String(Math.max(barHeight, 1)));
      bar.setAttribute('fill', accentColor);
      bar.setAttribute('rx', '2');
      group.appendChild(bar);

      // Label bulan di bawah batang.
      var label = document.createElementNS(ns, 'text');
      label.setAttribute('x', String(x + barWidth / 2));
      label.setAttribute('y', String(chartHeight + 14));
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('font-size', '9');
      label.setAttribute('font-family', 'Inter, sans-serif');
      label.setAttribute('fill', '#64748b');
      label.setAttribute('font-weight', '600');
      label.textContent = MONTHS_ID[i];
      group.appendChild(label);
    }

    svg.appendChild(group);
  }

  /* ------------------------------------------------------------------ *
   *  Render satu kartu entitas
   * ------------------------------------------------------------------ */
  function renderEntity(prefix, entity) {
    var po = entity.po || {};
    var out = entity.outbound || {};

    // Scorecard PO.
    text($('#' + prefix + '-total-po'), po.totalPo || 0);
    text($('#' + prefix + '-on-progress'), po.onProgress || 0);
    text($('#' + prefix + '-done'), po.done || 0);
    text($('#' + prefix + '-completion-rate'), (po.completionRate || 0) + '%');

    // Grafik batang bulanan PO.
    drawBarChart(prefix + '-chart', po.monthly || [], ACCENT[entity.warehouse] || ACCENT.EPIC);

    // OTD.
    var onTimeRate = Number(out.onTimeRate || 0);
    text($('#' + prefix + '-otd-rate'), onTimeRate.toFixed(1) + '%');
    text($('#' + prefix + '-on-time'), out.onTime || 0);
    text($('#' + prefix + '-delay-do'), out.delay || 0);
    text($('#' + prefix + '-late-count'), out.delay || 0);

    var otdFill = $('#' + prefix + '-otd-fill');
    if (otdFill) otdFill.style.width = Math.min(Math.max(onTimeRate, 0), 100) + '%';

    // Ringkasan badge di header kartu.
    var badge = $('#' + prefix + '-badge');
    if (badge) {
      text(badge, 'PO ' + (po.totalPo || 0) + ' · DO ' + (out.totalDo || 0));
    }

    // Daftar DO tertunda.
    var lateList = $('#' + prefix + '-late-list');
    if (lateList) {
      while (lateList.firstChild) lateList.removeChild(lateList.firstChild);
      var lateDos = Array.isArray(out.lateDos) ? out.lateDos : [];
      if (!lateDos.length) {
        var empty = document.createElement('div');
        empty.className = 'late-list__empty';
        empty.textContent = 'Tidak ada DO yang tertunda.';
        lateList.appendChild(empty);
      } else {
        lateDos.forEach(function (item) {
          var div = document.createElement('div');
          div.className = 'late-item';
          var noSpan = document.createElement('span');
          noSpan.className = 'late-item__no';
          noSpan.textContent = item.noDo || '-';
          var tujSpan = document.createElement('span');
          tujSpan.className = 'late-item__tujuan';
          tujSpan.textContent = item.tujuan || '-';
          var delSpan = document.createElement('span');
          delSpan.className = 'late-item__delay';
          delSpan.textContent = (item.delayDays || 0) + ' hari';
          div.appendChild(noSpan);
          div.appendChild(tujSpan);
          div.appendChild(delSpan);
          lateList.appendChild(div);
        });
      }
    }
  }

  /* ------------------------------------------------------------------ *
   *  Ambil data dari endpoint publik
   * ------------------------------------------------------------------ */
  function fetchOverview() {
    var url = API_URL;
    if (!url) {
      console.error('[overview.js] API_URL belum tersedia (config.js belum dimuat).');
      return;
    }

    var payload = {
      action: 'WAREHOUSE_EXECUTIVE_OVERVIEW'
    };
    if (STATE.bulan) payload.bulan = STATE.bulan;
    if (STATE.tahun) payload.tahun = STATE.tahun;

    // Endpoint publik: tidak ada token. Kita fetch langsung agar halaman
    // mandiri tidak bergantung pada WMS.auth.
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      redirect: 'follow'
    }).then(function (response) {
      return response.text();
    }).then(function (raw) {
      var body;
      try { body = JSON.parse(raw); } catch (error) {
        throw new Error('Respons server bukan JSON.');
      }
      if (!body || body.status !== 'success') {
        throw new Error(body && body.message ? body.message : 'Gagal memuat ringkasan eksekutif.');
      }
      return body.data || {};
    }).then(function (data) {
      applyData(data);
      updateUpdatedAt(data.generatedAt || '');
    }).catch(function (error) {
      console.error('[overview.js] Gagal memuat data:', error);
      // Tetap tampilkan tampilan kosong tanpa crash slide.
    }).finally(function () {
      var btn = $('#btn-refresh');
      if (btn) { btn.disabled = false; text(btn, 'Refresh Live'); }
    });
  }

  function applyData(data) {
    var entities = Array.isArray(data.entities) ? data.entities : [];
    entities.forEach(function (entity) {
      var code = entity.warehouse;
      var prefix = code === 'EPIC' ? 'epic' : (code === 'GEA' ? 'gea' : '');
      if (prefix) renderEntity(prefix, entity);
    });

    // Terapkan mode view dari parameter URL.
    var root = document.body;
    if (STATE.view === 'po') {
      root.classList.add('view-po-only');
      root.classList.remove('view-delay-only');
    } else if (STATE.view === 'delay') {
      root.classList.add('view-delay-only');
      root.classList.remove('view-po-only');
    } else {
      root.classList.remove('view-po-only', 'view-delay-only');
    }
  }

  function updateUpdatedAt(generatedAt) {
    var el = $('#txt-updated-at');
    if (!el) return;
    if (generatedAt) {
      // generatedAt dalam format 'yyyy-MM-dd HH:mm:ss' WITA.
      text(el, generatedAt);
    } else {
      var now = new Date();
      var wita = new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Makassar',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
      }).format(now);
      text(el, wita + ' WITA');
    }
  }

  function renderLoading() {
    ['epic', 'gea'].forEach(function (prefix) {
      text($('#' + prefix + '-total-po'), '—');
      text($('#' + prefix + '-on-progress'), '—');
      text($('#' + prefix + '-done'), '—');
      text($('#' + prefix + '-completion-rate'), '—%');
      text($('#' + prefix + '-otd-rate'), '—%');
      text($('#' + prefix + '-on-time'), '—');
      text($('#' + prefix + '-delay-do'), '—');
      text($('#' + prefix + '-late-count'), '—');
      var otdFill = $('#' + prefix + '-otd-fill');
      if (otdFill) otdFill.style.width = '0%';
      var lateList = $('#' + prefix + '-late-list');
      if (lateList) {
        while (lateList.firstChild) lateList.removeChild(lateList.firstChild);
        var empty = document.createElement('div');
        empty.className = 'late-list__empty';
        empty.textContent = 'Memuat data…';
        lateList.appendChild(empty);
      }
      drawBarChart(prefix + '-chart', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], ACCENT.EPIC);
    });
  }

  function buildPeriodSelects(defaultBulan, defaultTahun) {
    var selBulan = $('#sel-bulan');
    var selTahun = $('#sel-tahun');
    if (!selBulan || !selTahun) return;

    // Tahun: 3 tahun ke belakang sampai 1 tahun ke depan.
    var nowYear = new Date().getFullYear();
    var tahunList = [];
    for (var y = nowYear - 3; y <= nowYear + 1; y++) tahunList.push(String(y));

    selTahun.innerHTML = '';
    tahunList.forEach(function (t) {
      var opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      if (t === defaultTahun) opt.selected = true;
      selTahun.appendChild(opt);
    });

    selBulan.innerHTML = '';
    MONTHS_ID.forEach(function (m, i) {
      var opt = document.createElement('option');
      var mm = String(i + 1).length === 1 ? '0' + (i + 1) : String(i + 1);
      opt.value = defaultTahun + '-' + mm;
      opt.textContent = m + ' ' + defaultTahun;
      if (opt.value === defaultBulan) opt.selected = true;
      selBulan.appendChild(opt);
    });
  }

  function setSelectedPeriod(bulan, tahun) {
    STATE.bulan = bulan || '';
    STATE.tahun = tahun || '';

    var selBulan = $('#sel-bulan');
    var selTahun = $('#sel-tahun');
    if (selTahun && STATE.tahun) {
      for (var i = 0; i < selTahun.options.length; i++) {
        if (selTahun.options[i].value === STATE.tahun) {
          selTahun.selectedIndex = i;
          break;
        }
      }
      // Re-build daftar bulan untuk tahun terpilih agar value konsisten.
      if (selBulan) buildPeriodSelects(STATE.bulan, STATE.tahun);
    }
    if (selBulan && STATE.bulan) {
      for (var j = 0; j < selBulan.options.length; j++) {
        if (selBulan.options[j].value === STATE.bulan) {
          selBulan.selectedIndex = j;
          break;
        }
      }
    }
  }

  /* ------------------------------------------------------------------ *
   *  Inisialisasi
   * ------------------------------------------------------------------ */
  function init() {
    var params = parseQuery();
    STATE.view = (params.view || '').toLowerCase();
    STATE.embed = params.embed === '1';

    if (STATE.embed) {
      document.body.classList.add('is-embed');
    } else {
      document.body.classList.remove('is-embed');
    }

    var btn = $('#btn-refresh');
    if (btn) {
      btn.addEventListener('click', function () {
        text(btn, 'Memuat…');
        btn.disabled = true;
        fetchOverview();
      });
    }

    var selBulan = $('#sel-bulan');
    var selTahun = $('#sel-tahun');
    if (selBulan) {
      selBulan.addEventListener('change', function () {
        setSelectedPeriod(selBulan.value, $('#sel-tahun').value);
        renderLoading();
        fetchOverview();
      });
    }
    if (selTahun) {
      selTahun.addEventListener('change', function () {
        setSelectedPeriod($('#sel-bulan').value, selTahun.value);
        renderLoading();
        fetchOverview();
      });
    }

    // Default periode: backend akan menentukan bila tidak ada, tapi frontend
    // tetap menginisialisasi selector agar konsisten.
    var defaultBulan = params.bulan || '';
    var defaultTahun = params.tahun || '';
    if (!defaultBulan || !defaultTahun) {
      var d = new Date();
      var witaMonth = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Makassar', year: 'numeric', month: '2-digit'
      }).format(d); // "12/2026" -> ubah ke 2026-12
      var parts = witaMonth.split('/');
      defaultTahun = defaultTahun || parts[1];
      defaultBulan = defaultBulan || parts[1] + '-' + parts[0];
    }
    setSelectedPeriod(defaultBulan, defaultTahun);

    renderLoading();
    fetchOverview();

    // Auto-refresh tiap 60 detik agar slide selalu real-time.
    STATE.intervalId = setInterval(function () {
      fetchOverview();
    }, 60000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Ekspor untuk uji situs (sintaks / cache-buster) tanpa efek samping jaringan.
  global.WMSOverview = {
    parseQuery: parseQuery,
    drawBarChart: drawBarChart,
    STATE: STATE
  };

})(window);
