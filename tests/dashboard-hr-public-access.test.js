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

function buildDashboardHrHarness(session) {
  const calls = [];
  let redirected = null;
  const elements = {};
  const tbody = { innerHTML: '', hidden: false, textContent: '' };

  function makeNode(id) {
    const node = {
      id: id,
      hidden: false,
      innerHTML: '',
      textContent: '',
      value: '',
      children: [],
      listeners: {},
      addEventListener: function (ev, fn) {
        (node.listeners[ev] = node.listeners[ev] || []).push(fn);
      },
      setAttribute: function () {},
      removeAttribute: function () {},
      getAttribute: function () { return null; },
      querySelector: function (sel) {
        if (sel === 'tbody') return node._tbody || null;
        return null;
      },
      querySelectorAll: function () { return []; },
      appendChild: function (child) { node.children.push(child); return child; },
      remove: function () {},
      classList: {
        add: function () {},
        remove: function () {},
        toggle: function () {},
        contains: function () { return false; }
      },
      dataset: {}
    };
    return node;
  }

  function el(id) {
    if (!elements[id]) {
      const node = makeNode(id);
      if (id === 'hr-branch-grid') node._tbody = tbody;
      if (id === 'hr-manage-modal') node.hidden = true;
      elements[id] = node;
    }
    return elements[id];
  }

  const document = {
    readyState: 'complete',
    getElementById: el,
    querySelectorAll: function () { return []; },
    querySelector: function () { return null; },
    createElement: function () { return makeNode('dyn'); },
    addEventListener: function () {},
    body: {
      classList: { add: function () {}, remove: function () {}, toggle: function () {} }
    }
  };

  const sessionStorage = {
    getItem: function () { return session ? JSON.stringify(session) : null; }
  };

  const location = {
    search: '',
    replace: function (target) { redirected = target; }
  };

  const dashboardData = {
    generatedAt: '2026-12-14 08:00:00',
    kpi: { branches: 1, cabangDipantau: 1, cabangSelesai: 0, menunggu: 1 },
    branches: [{
      ID_Watchlist: 'W-1',
      Nama_Outlet_Resmi: 'Outlet A',
      Target_Opening: '2026-12-01',
      statusCode: 'MENUNGGU_KIRIM',
      statusLabel: '0% - Menunggu Kirim',
      statusDetail: 'Menunggu',
      isCompleted: false,
      progress: 0,
      tanggal_kirim: ''
    }],
    outletUniverse: []
  };

  const WMS = {
    api: {
      request: function (action, params, options) {
        calls.push({ action: action, params: params, options: options });
        if (action === 'HR_CABANG_DASHBOARD') {
          return Promise.resolve(dashboardData);
        }
        return Promise.resolve({});
      }
    }
  };

  const sandbox = {
    console: console,
    document: document,
    location: location,
    sessionStorage: sessionStorage,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    URLSearchParams: URLSearchParams,
    Intl: Intl,
    Promise: Promise,
    JSON: JSON
  };
  sandbox.window = sandbox;
  sandbox.WMS = WMS;

  vm.createContext(sandbox);
  const source = read(path.join('js', 'dashboard-hr.js'));
  vm.runInContext(source, sandbox, { filename: 'js/dashboard-hr.js' });

  return {
    calls: calls,
    getEl: el,
    tbody: tbody,
    isRedirected: function () { return redirected !== null; }
  };
}

function makeSession(role) {
  return {
    token: 'tok-' + role,
    user: {
      idUser: 'U-1',
      username: 'user1',
      namaLengkap: 'User Satu',
      role: role,
      aksesGudang: 'ALL'
    },
    warehouse: 'ALL',
    issuedAtMs: Date.now(),
    expiresAtMs: Date.now() + 3600000
  };
}

function flushMicrotasks() {
  return new Promise(function (resolve) { setTimeout(resolve, 0); });
}

test('akses publik: dashboard-hr.js memuat HR_CABANG_DASHBOARD tanpa redirect dan menyembunyikan tombol mutasi', async function () {
  const env = buildDashboardHrHarness(null);
  await flushMicrotasks();

  const dashboardCalls = env.calls.filter(function (call) { return call.action === 'HR_CABANG_DASHBOARD'; });
  assert.equal(dashboardCalls.length, 1, 'HR_CABANG_DASHBOARD harus dimuat');
  assert.equal(dashboardCalls[0].params.token, undefined, 'request baca publik tidak mengirim token');
  assert.equal(env.isRedirected(), false, 'tanpa sesi tidak boleh redirect');

  assert.equal(env.getEl('hr-manage-open').hidden, true, 'tombol Kelola Cabang Baru disembunyikan');
  assert.ok(!env.tbody.innerHTML.includes('data-go-edit'), 'tombol edit tanggal tidak dirender untuk pengunjung publik');
  assert.ok(env.tbody.innerHTML.indexOf('-') !== -1, 'kolom aksi berisi "-"');
  assert.equal(env.getEl('hr-back').hidden, true, 'tombol kembali disembunyikan tanpa sesi dan tanpa ?from=');

  const open = env.getEl('hr-manage-open');
  (open.listeners['click'] || []).forEach(function (fn) { fn({}); });
  assert.equal(env.getEl('hr-manage-modal').hidden, true, 'modal tetap disembunyikan untuk pengunjung publik');
});

test('dengan sesi SUPERVISOR, tombol mutasi tetap tampil dan modal bisa dibuka', async function () {
  const env = buildDashboardHrHarness(makeSession('SUPERVISOR'));
  await flushMicrotasks();

  assert.equal(env.getEl('hr-manage-open').hidden, false, 'tombol Kelola Cabang Baru tampil untuk SUPERVISOR');

  assert.ok(env.tbody.innerHTML.includes('data-go-edit'), 'tombol edit tanggal tampil untuk SUPERVISOR');

  const open = env.getEl('hr-manage-open');
  (open.listeners['click'] || []).forEach(function (fn) { fn({}); });
  assert.equal(env.getEl('hr-manage-modal').hidden, false, 'modal dapat dibuka untuk SUPERVISOR');
});

test('dengan sesi HOD, tombol mutasi tetap tampil', async function () {
  const env = buildDashboardHrHarness(makeSession('HOD'));
  await flushMicrotasks();

  assert.equal(env.getEl('hr-manage-open').hidden, false, 'tombol Kelola Cabang Baru tampil untuk HOD');
  assert.ok(env.tbody.innerHTML.includes('data-go-edit'), 'tombol edit tanggal tampil untuk HOD');
});

test('dengan sesi STAFF, tombol mutasi disembunyikan', async function () {
  const env = buildDashboardHrHarness(makeSession('STAFF'));
  await flushMicrotasks();

  assert.equal(env.getEl('hr-manage-open').hidden, true, 'tombol Kelola Cabang Baru disembunyikan untuk STAFF');
  assert.ok(!env.tbody.innerHTML.includes('data-go-edit'), 'tombol edit tanggal tidak dirender untuk STAFF');
});
