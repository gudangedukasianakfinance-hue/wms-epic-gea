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

function makeElement() {
  return {
    innerHTML: '',
    textContent: '',
    hidden: false,
    value: '',
    style: {},
    dataset: {},
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() { return false; }
    },
    setAttribute() {},
    getAttribute() { return null; },
    removeAttribute() {},
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
}

function loadOpname(options) {
  const opts = options || {};
  const source = read(path.join('js', 'mod-opname.js'));
  let registered = null;
  const apiCalls = [];
  const renderPaginationCalls = [];
  const elements = new Map();

  function elementFor(selector) {
    if (!elements.has(selector)) elements.set(selector, makeElement());
    return elements.get(selector);
  }

  const panel = {
    innerHTML: '',
    querySelector(selector) {
      if (selector === '#opname-detail-card') return null;
      return elementFor(selector);
    },
    querySelectorAll() { return []; }
  };

  const sandbox = {
    console: { log() {}, error() {}, warn() {} },
    WMS: {
      ui: {
        DEFAULT_PAGE_SIZE: 25,
        ICONS: { refresh: 'R', lock: 'L', alert: 'A' },
        esc(value) { return String(value == null ? '' : value); },
        num(value) { return Number(value) || 0; },
        formatNumber(value) { return String(value || 0); },
        formatQty(value) { return String(value || 0); },
        formatDate() { return '2026-05-01'; },
        formatDateTime() { return '2026-05-01 08:00'; },
        badge(value) { return String(value || ''); },
        tableLoadingRow() { return 'LOADING'; },
        tableEmptyRow(colspan, message) { return 'EMPTY:' + message; },
        tableErrorRow() { return 'ERROR'; },
        paginate(items, page, pageSize) {
          const list = Array.isArray(items) ? items : [];
          const size = Number(pageSize) || 25;
          const totalPages = Math.max(1, Math.ceil(list.length / size));
          const current = Math.min(Math.max(1, Number(page) || 1), totalPages);
          const start = (current - 1) * size;
          return {
            items: list.slice(start, start + size),
            total: list.length,
            page: current,
            pageSize: size,
            totalPages,
            start: list.length ? start + 1 : 0,
            end: Math.min(start + size, list.length)
          };
        },
        bindPagination() {},
        renderPagination(container, meta, renderOptions) {
          renderPaginationCalls.push({ container, meta, options: renderOptions });
        },
        bindRetry() {},
        toast() {}
      },
      auth: {
        isSoApprover() { return opts.approver !== false; }
      },
      api: {
        request(action) {
          apiCalls.push(action);
          if (action === 'OPNAME_PENDING') {
            return Promise.resolve(opts.pendingData || {
              items: [],
              draftItems: [],
              activeItems: [],
              postCountTransactions: []
            });
          }
          return Promise.resolve({});
        },
        isAuthError() { return false; }
      },
      registerModule(definition) {
        registered = definition;
        return definition;
      }
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/mod-opname.js' });

  return {
    registered,
    panel,
    elementFor,
    apiCalls,
    renderPaginationCalls,
    getRegistered() { return registered; }
  };
}

test('mod-opname.js terevaluasi tanpa error dan mendaftarkan modul opname', function () {
  const loaded = loadOpname();
  const definition = loaded.getRegistered();

  assert.ok(definition, 'WMS.registerModule harus dipanggil');
  assert.equal(definition.id, 'opname');
  assert.equal(definition.requiresRole, 'SUPERVISOR');
  assert.equal(typeof definition.mount, 'function');
  assert.equal(typeof definition.refresh, 'function');
});

test('mount approver merender UI dan memanggil renderPagination pasca-hitung saat kosong', async function () {
  const loaded = loadOpname({ approver: true });
  const definition = loaded.getRegistered();
  const panel = loaded.panel;

  await definition.mount(panel);

  assert.match(panel.innerHTML, /id="opname-session-body"/);
  assert.match(panel.innerHTML, /id="opname-post-pagination"/);
  assert.match(panel.innerHTML, /data-action="sync-so"/);
  assert.match(panel.innerHTML, /data-action="create"/);
  assert.ok(loaded.apiCalls.includes('OPNAME_PENDING'), 'load harus memanggil OPNAME_PENDING');

  const postPaginationEl = loaded.elementFor('#opname-post-pagination');
  const postCalls = loaded.renderPaginationCalls.filter(function (call) {
    return call.container === postPaginationEl && call.options && call.options.label === 'transaksi';
  });
  assert.ok(postCalls.length >= 1, 'renderPagination untuk #opname-post-pagination harus dipanggil saat data kosong');
  assert.equal(postCalls[postCalls.length - 1].meta.total, 0);
});

test('mount approver memanggil renderPagination pasca-hitung saat transaksi berisi', async function () {
  const loaded = loadOpname({
    approver: true,
    pendingData: {
      items: [],
      draftItems: [],
      activeItems: [],
      postCountTransactions: [{
        ID_Outbound: 'OUT-1',
        No_DO: 'DO-001',
        Tanggal_Transaksi: '2026-05-01',
        Kode_SKU: 'SKU-1',
        Nama_Outlet: 'Toko A',
        Status_Kirim: 'DELIVERED',
        Qty: 3,
        Keterangan_Potongan: ''
      }]
    }
  });
  const definition = loaded.getRegistered();
  const panel = loaded.panel;

  await definition.mount(panel);

  const postBody = loaded.elementFor('#opname-post-body');
  assert.match(postBody.innerHTML, /SKU-1/);

  const postPaginationEl = loaded.elementFor('#opname-post-pagination');
  const postCalls = loaded.renderPaginationCalls.filter(function (call) {
    return call.container === postPaginationEl && call.options && call.options.label === 'transaksi';
  });
  assert.ok(postCalls.length >= 1, 'renderPagination untuk #opname-post-pagination harus dipanggil saat data berisi');
  assert.equal(postCalls[postCalls.length - 1].meta.total, 1);
});

test('mount non-approver menampilkan tampilan terkunci SUPERVISOR / SPV / HOD tanpa memuat data', async function () {
  const loaded = loadOpname({ approver: false });
  const definition = loaded.getRegistered();
  const panel = loaded.panel;

  await definition.mount(panel);

  assert.match(panel.innerHTML, /SUPERVISOR \/ SPV \/ HOD/);
  assert.match(panel.innerHTML, /Akses Terbatas/);
  assert.deepEqual(loaded.apiCalls, [], 'panel terkunci tidak boleh memanggil API');
});
