'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function read(fileName) {
  return fs.readFileSync(path.join(ROOT, fileName), 'utf8');
}

function loadCoreRouterUi() {
  const source = read(path.join('js', 'core-router.js'));
  const sandbox = {
    console: { log() {}, error() {}, warn() {} },
    WMS: {},
    localStorage: {
      getItem() { return null; },
      setItem() {},
      removeItem() {}
    },
    sessionStorage: {
      getItem() { return null; },
      setItem() {},
      removeItem() {}
    },
    location: { hash: '', href: '' },
    document: {
      readyState: 'loading',
      addEventListener() {},
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement() { return { style: {}, setAttribute() {} }; },
      body: {
        classList: { contains() { return false; }, add() {}, remove() {} },
        getAttribute() { return ''; }
      }
    },
    setTimeout,
    clearTimeout
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/core-router.js' });
  return sandbox.WMS.ui;
}

function makeRowsElement(attribute) {
  const pattern = new RegExp('<tr\\s+' + attribute + '="(\\d+)"', 'g');
  return {
    _html: '',
    hidden: false,
    rows: [],
    set innerHTML(value) {
      this._html = String(value);
      const rows = [];
      let match;
      pattern.lastIndex = 0;
      while ((match = pattern.exec(this._html)) !== null) {
        const row = {
          hidden: false,
          className: '',
          style: {},
          _attrs: {},
          getAttribute(name) {
            return this._attrs[name] === undefined ? null : this._attrs[name];
          }
        };
        row._attrs[attribute] = match[1];
        row.classList = {
          add(cls) { if (row.className.indexOf(cls) === -1) row.className = (row.className + ' ' + cls).trim(); },
          remove(cls) { row.className = row.className.split(/\s+/).filter(function (item) { return item && item !== cls; }).join(' '); }
        };
        rows.push(row);
      }
      this.rows = rows;
    },
    get innerHTML() { return this._html; },
    querySelectorAll(selector) {
      if (String(selector).indexOf('tr') !== -1) return this.rows;
      return [];
    },
    addEventListener() {},
    contains() { return true; },
    setAttribute() {},
    getAttribute() { return null; }
  };
}

function makePager() {
  return {
    hidden: true,
    innerHTML: '',
    addEventListener() {},
    contains() { return true; }
  };
}

function loadLaporan() {
  const source = read(path.join('js', 'laporan.js'));
  const elements = {
    'laporan-preview-table': makeRowsElement('data-report-row'),
    'laporan-preview-pagination': makePager(),
    'laporan-hpp-tbody': makeRowsElement('data-hpp-row'),
    'laporan-hpp-pagination': makePager()
  };
  const bindings = new Map();

  function paginate(items, page, pageSize) {
    const list = Array.isArray(items) ? items : [];
    const size = Number(pageSize) > 0 ? Number(pageSize) : 10;
    const totalPages = Math.max(1, Math.ceil(list.length / size));
    const current = Math.min(Math.max(1, Number(page) || 1), totalPages);
    const startIndex = (current - 1) * size;
    const endIndex = Math.min(startIndex + size, list.length);
    return {
      items: list.slice(startIndex, endIndex),
      total: list.length,
      page: current,
      pageSize: size,
      totalPages: totalPages,
      start: list.length ? startIndex + 1 : 0,
      end: endIndex
    };
  }

  const sandbox = {
    console: { log() {}, error() {}, warn() {} },
    setTimeout,
    clearTimeout,
    sessionStorage: {
      getItem() { return null; },
      setItem() {},
      removeItem() {}
    },
    document: {
      readyState: 'complete',
      addEventListener() {},
      getElementById(id) { return elements[id] || null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement() { return { style: {}, setAttribute() {} }; },
      body: {
        classList: { contains() { return false; }, add() {}, remove() {} },
        getAttribute() { return ''; }
      }
    },
    WMS: {
      config: {},
      ui: {
        toast() {},
        paginate,
        renderPagination(container, meta) {
          if (!container) return;
          if (!meta || !meta.total) {
            container.innerHTML = '';
            container.hidden = true;
            return;
          }
          container.hidden = false;
          container.innerHTML = meta.start + '\u2013' + meta.end + ' dari ' + meta.total;
        },
        bindPagination(container, callbacks) {
          bindings.set(container, callbacks || {});
        }
      }
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/laporan.js' });

  return {
    laporan: sandbox.WMS.laporan,
    elements,
    bindings
  };
}

test('ui.DEFAULT_PAGE_SIZE = 10 dan paginate memotong 25 data menjadi 3 halaman', function () {
  const ui = loadCoreRouterUi();

  assert.equal(ui.DEFAULT_PAGE_SIZE, 10);
  assert.equal(ui.PAGE_SIZE_OPTIONS[0], 10);
  assert.deepEqual(Array.from(ui.PAGE_SIZE_OPTIONS), [10, 25, 50, 100]);

  const items = Array.from({ length: 25 }, function (_, index) { return index + 1; });
  const first = ui.paginate(items, 1, ui.DEFAULT_PAGE_SIZE);

  assert.equal(first.items.length, 10);
  assert.equal(first.totalPages, 3);
  assert.equal(first.start, 1);
  assert.equal(first.end, 10);
  assert.deepEqual(Array.from(first.items), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  const last = ui.paginate(items, 3, ui.DEFAULT_PAGE_SIZE);
  assert.equal(last.items.length, 5);
  assert.equal(last.start, 21);
  assert.equal(last.end, 25);
});

test('pratinjau laporan menampilkan 10 baris per halaman tetapi ekspor memuat seluruh data', function () {
  const loaded = loadLaporan();
  const laporan = loaded.laporan;
  const table = loaded.elements['laporan-preview-table'];
  const pager = loaded.elements['laporan-preview-pagination'];

  const items = Array.from({ length: 25 }, function (_, index) {
    return {
      Kode_SKU: 'SKU-' + (index + 1),
      Nama_Barang: 'Barang ' + (index + 1),
      Stok_Aktif: index + 1
    };
  });

  laporan._test.setReportData(items);
  laporan._test.renderTable(items);

  assert.equal(table.rows.length, 25, 'semua baris tetap dirender untuk kebutuhan cetak');
  assert.equal(table.rows.filter(function (row) { return !row.hidden; }).length, 10, 'hanya 10 baris tampil di layar');
  assert.equal(pager.innerHTML, '1\u201310 dari 25');

  // Ekspor CSV & Excel memakai state.data lengkap, bukan hanya halaman aktif.
  assert.equal(laporan._test.getExportItems().length, 25);
  const columns = laporan.JENIS_LAPORAN.persediaan.kolom;
  const csvLines = laporan.buildCsvContent(laporan._test.getExportItems(), columns)
    .split('\r\n')
    .filter(function (line) { return line !== ''; });
  assert.equal(csvLines.length, 26, 'header + 25 baris data pada CSV');

  const excel = laporan.buildExcelContent(laporan._test.getExportItems(), columns);
  assert.equal((excel.match(/<tr>/g) || []).length, 26, 'header + 25 baris data pada Excel');

  // Pindah ke halaman 2 hanya menggeser visibilitas baris, data ekspor tidak berubah.
  const callbacks = loaded.bindings.get(pager);
  callbacks.onPageChange(2);
  assert.equal(table.rows[0].hidden, true);
  assert.equal(table.rows[10].hidden, false);
  assert.equal(table.rows.filter(function (row) { return !row.hidden; }).length, 10);
  assert.equal(pager.innerHTML, '11\u201320 dari 25');
  assert.equal(laporan._test.getExportItems().length, 25);
});

test('modal Master HPP mempertahankan input draft saat berpindah halaman', function () {
  const loaded = loadLaporan();
  const laporan = loaded.laporan;
  const tbody = loaded.elements['laporan-hpp-tbody'];
  const pager = loaded.elements['laporan-hpp-pagination'];

  const items = Array.from({ length: 25 }, function (_, index) {
    return {
      Kode_SKU: 'SKU-' + (index + 1),
      Nama_Barang: 'Barang ' + (index + 1),
      Qty_Layer_Aktif: 5,
      Qty_Layer_Karantina: 0,
      Harga_HPP_Aktif: 1000,
      Harga_HPP_Override: 0,
      Nilai_Persediaan: 5000,
      Status: 'AKTIF'
    };
  });

  laporan._test.clearHppDraft();
  laporan._test.renderHppRows(items);

  assert.equal(tbody.rows.length, 25);
  assert.equal(tbody.rows.filter(function (row) { return !row.hidden; }).length, 10);
  assert.equal(pager.innerHTML, '1\u201310 dari 25');

  // Pengguna mengetik nilai baru di halaman 1.
  laporan._test.setHppDraft('SKU-1', '777');

  // Pindah ke halaman 2 lalu kembali ke halaman 1: draft tetap tersedia.
  const callbacks = loaded.bindings.get(pager);
  callbacks.onPageChange(2);
  assert.equal(tbody.rows.filter(function (row) { return !row.hidden; }).length, 10);
  assert.equal(tbody.rows[10].hidden, false);

  callbacks.onPageChange(1);
  assert.equal(tbody.rows[0].hidden, false);

  const markup = laporan._test.hppRowsMarkup(items);
  assert.match(markup, /data-hpp-input="SKU-1" value="777"/, 'nilai draft belum tersimpan harus tetap muncul setelah render ulang');
  assert.equal(laporan._test.getHppDraftMap()['SKU-1'], '777');
});
