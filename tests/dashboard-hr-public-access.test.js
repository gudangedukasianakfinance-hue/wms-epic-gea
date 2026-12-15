'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { buildHarness, addSheet } = require('./gas-harness');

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
    outletUniverse: [{
      ID_Watchlist: 'W-2',
      ID_Outlet: 'OUTL-1',
      Nama_Outlet: 'Toko Sejahtera',
      Nama_Normalized: 'toko sejahtera',
      Status_Monitoring: 'AKTIF',
      Target_Opening: '2026-12-05',
      Sumber: ['MASTER', 'WATCHLIST']
    }]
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

test('akses publik: dashboard-hr.js memuat HR_CABANG_DASHBOARD tanpa redirect dan menampilkan kontrol mutasi', async function () {
  const env = buildDashboardHrHarness(null);
  await flushMicrotasks();

  const dashboardCalls = env.calls.filter(function (call) { return call.action === 'HR_CABANG_DASHBOARD'; });
  assert.equal(dashboardCalls.length, 1, 'HR_CABANG_DASHBOARD harus dimuat');
  assert.equal(dashboardCalls[0].params.token, undefined, 'request baca publik tidak mengirim token');
  assert.equal(env.isRedirected(), false, 'tanpa sesi tidak boleh redirect');

  assert.equal(env.getEl('hr-manage-open').hidden, false, 'tombol Kelola Cabang Baru tampil untuk pengunjung publik');
  assert.ok(env.tbody.innerHTML.includes('data-go-edit'), 'tombol edit tanggal dirender untuk pengunjung publik');
  assert.equal(env.getEl('hr-back').hidden, true, 'tombol kembali disembunyikan tanpa sesi dan tanpa ?from=');

  const open = env.getEl('hr-manage-open');
  (open.listeners['click'] || []).forEach(function (fn) { fn({}); });
  assert.equal(env.getEl('hr-manage-modal').hidden, false, 'modal dapat dibuka untuk pengunjung publik');
});

test('akses publik tanpa sesi: form tambah cabang mengirim HR_WATCHLIST_SAVE tanpa token dengan skipAuth', async function () {
  const env = buildDashboardHrHarness(null);
  await flushMicrotasks();

  env.getEl('hr-new-name').value = 'Toko Baru Publik';
  env.getEl('hr-new-target').value = '2027-01-15';
  const form = env.getEl('hr-new-form');
  (form.listeners['submit'] || []).forEach(function (fn) { fn({ preventDefault: function () {} }); });
  await flushMicrotasks();

  const saves = env.calls.filter(function (call) { return call.action === 'HR_WATCHLIST_SAVE'; });
  assert.equal(saves.length, 1, 'HR_WATCHLIST_SAVE harus terkirim dari form publik');
  assert.equal(saves[0].params.token, undefined, 'HR_WATCHLIST_SAVE publik tidak mengirim token');
  assert.equal(saves[0].options.skipAuth, true, 'HR_WATCHLIST_SAVE publik memakai skipAuth');
  assert.equal(saves[0].params.namaOutlet, 'Toko Baru Publik');
  assert.equal(saves[0].params.targetOpening, '2027-01-15');
  assert.equal(saves[0].params.updated_by, 'HR Public');
});

test('akses publik tanpa sesi: toggle watchlist mengirim HR_WATCHLIST_TOGGLE tanpa token dengan skipAuth', async function () {
  const env = buildDashboardHrHarness(null);
  await flushMicrotasks();

  const box = {
    checked: false,
    disabled: false,
    getAttribute: function (name) { return name === 'data-outlet-key' ? 'toko sejahtera' : null; }
  };
  const list = env.getEl('hr-outlet-list');
  (list.listeners['change'] || []).forEach(function (fn) {
    fn({ target: { closest: function (sel) { return sel === '[data-outlet-key]' ? box : null; } } });
  });
  await flushMicrotasks();

  const toggles = env.calls.filter(function (call) { return call.action === 'HR_WATCHLIST_TOGGLE'; });
  assert.equal(toggles.length, 1, 'HR_WATCHLIST_TOGGLE harus terkirim dari modal publik');
  assert.equal(toggles[0].params.token, undefined, 'HR_WATCHLIST_TOGGLE publik tidak mengirim token');
  assert.equal(toggles[0].options.skipAuth, true, 'HR_WATCHLIST_TOGGLE publik memakai skipAuth');
  assert.equal(toggles[0].params.idWatchlist, 'W-2');
  assert.equal(toggles[0].params.statusMonitoring, 'NONAKTIF');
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

  const open = env.getEl('hr-manage-open');
  (open.listeners['click'] || []).forEach(function (fn) { fn({}); });
  assert.equal(env.getEl('hr-manage-modal').hidden, true, 'modal tetap disembunyikan untuk STAFF');
});

/* --------------------------------------------------------------------------
 * Backend GAS: HR_WATCHLIST_SAVE & HR_WATCHLIST_TOGGLE publik tanpa token,
 * route operasional lain tetap menolak request anonim dengan 401.
 * ------------------------------------------------------------------------ */

const HR_WATCHLIST_HEADERS = [
  'ID_Watchlist', 'Nama_Outlet_Resmi', 'Nama_Normalized', 'Target_Opening',
  'Status_Monitoring', 'Completed_At', 'Snapshot_Json', 'Dibuat_Oleh', 'Updated_At'
];

const MASTER_OUTLET_HEADERS = ['ID_Outlet', 'Nama_Outlet_Resmi', 'Status', 'Lead_Time_Hari'];

function plain(value) {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function buildHrBackendHarness() {
  const harness = buildHarness({
    files: ['HRService.gs', 'AuthService.gs', 'Code.gs']
  });
  const master = harness.spreadsheet('MASTER');
  addSheet(master, 'Master_Outlet', [
    MASTER_OUTLET_HEADERS,
    ['OUTL-1', 'Toko Sejahtera', 'AKTIF', '0']
  ]);
  addSheet(master, 'HR_Watchlist_Cabang', [
    HR_WATCHLIST_HEADERS,
    ['W-1', 'Toko Sejahtera', 'toko sejahtera', '2026-12-05', 'AKTIF', '', '', 'HR Public', '2026-12-01 08:00:00']
  ]);
  return { harness: harness, master: master };
}

function postJson(harness, payload) {
  const response = harness.run('doPost')({
    postData: { contents: JSON.stringify(payload) }
  });
  return JSON.parse(response.getContent());
}

test('backend: registrasi route HR publik dibatasi hanya HR_CABANG_DASHBOARD, HR_WATCHLIST_SAVE, HR_WATCHLIST_TOGGLE (selain LOGIN bawaan)', function () {
  const built = buildHrBackendHarness();
  const defs = built.harness.run('API_ROUTE_DEFINITIONS');

  ['HR_CABANG_DASHBOARD', 'HR_WATCHLIST_SAVE', 'HR_WATCHLIST_TOGGLE'].forEach(function (action) {
    assert.equal(defs[action].isPublic, true, action + ' harus isPublic: true');
    assert.equal(defs[action].requiredRole, null, action + ' harus requiredRole: null');
    assert.equal(defs[action].requireWarehouse, false, action + ' harus requireWarehouse: false');
  });

  // WAREHOUSE_EXECUTIVE_OVERVIEW adalah endpoint baca publik tunggal yang
  // ditambahkan untuk halaman Warehouse Overview. Tidak ada route tulis/mutasi
  // publik baru selain LOGIN bawaan dan tiga route HR di atas.
  const execDef = defs.WAREHOUSE_EXECUTIVE_OVERVIEW;
  assert.ok(execDef, 'WAREHOUSE_EXECUTIVE_OVERVIEW harus terdaftar');
  assert.equal(execDef.isPublic, true, 'WAREHOUSE_EXECUTIVE_OVERVIEW harus isPublic: true');
  assert.equal(execDef.requiredRole, null, 'WAREHOUSE_EXECUTIVE_OVERVIEW harus requiredRole: null');
  assert.equal(execDef.requireWarehouse, false, 'WAREHOUSE_EXECUTIVE_OVERVIEW harus requireWarehouse: false');

  const publicActions = Object.keys(defs).filter(function (action) { return defs[action].isPublic === true; }).sort();
  assert.deepEqual(
    publicActions,
    ['HR_CABANG_DASHBOARD', 'HR_WATCHLIST_SAVE', 'HR_WATCHLIST_TOGGLE', 'LOGIN', 'WAREHOUSE_EXECUTIVE_OVERVIEW'],
    'tidak ada route publik baru di luar HR, LOGIN, dan WAREHOUSE_EXECUTIVE_OVERVIEW'
  );
});

test('backend: HR_WATCHLIST_SAVE tanpa token berhasil dan audit Dibuat_Oleh memakai fallback HR Publik', function () {
  const built = buildHrBackendHarness();
  const body = postJson(built.harness, {
    action: 'HR_WATCHLIST_SAVE',
    namaOutlet: 'Toko Baru Publik',
    targetOpening: '2027-01-15',
    statusMonitoring: 'AKTIF',
    forceCreate: true
  });

  assert.equal(body.status, 'success');
  assert.equal(body.code, 200);
  assert.equal(body.data.result, 'CREATED');

  const rows = plain(built.master.getSheetByName('HR_Watchlist_Cabang').rows);
  const created = rows.find(function (row) { return row[1] === 'Toko Baru Publik'; });
  assert.ok(created, 'baris watchlist publik harus tertulis');
  assert.equal(created[3], '2027-01-15', 'Target_Opening tersimpan');
  assert.equal(created[7], 'HR Publik', 'Dibuat_Oleh memakai fallback aman tanpa sesi');
});

test('backend: HR_WATCHLIST_TOGGLE tanpa token berhasil memperbarui Status_Monitoring', function () {
  const built = buildHrBackendHarness();
  const body = postJson(built.harness, {
    action: 'HR_WATCHLIST_TOGGLE',
    idWatchlist: 'W-1',
    namaOutlet: 'Toko Sejahtera',
    statusMonitoring: 'NONAKTIF'
  });

  assert.equal(body.status, 'success');
  assert.equal(body.code, 200);
  assert.equal(body.data.statusMonitoring, 'NONAKTIF');

  const rows = plain(built.master.getSheetByName('HR_Watchlist_Cabang').rows);
  assert.equal(rows[1][4], 'NONAKTIF', 'Status_Monitoring pada sheet harus NONAKTIF');
});

test('backend: HR_WATCHLIST_SAVE dengan targetOpening kosong eksplisit mengosongkan tanggal, tanpa parameter tanggal mempertahankan nilai lama', function () {
  const built = buildHrBackendHarness();

  const preserved = postJson(built.harness, {
    action: 'HR_WATCHLIST_SAVE',
    namaOutlet: 'Toko Sejahtera',
    statusMonitoring: 'AKTIF',
    forceCreate: true
  });
  assert.equal(preserved.status, 'success');
  let rows = plain(built.master.getSheetByName('HR_Watchlist_Cabang').rows);
  assert.equal(rows[1][3], '2026-12-05', 'tanpa parameter targetOpening, Target_Opening lama dipertahankan');

  const cleared = postJson(built.harness, {
    action: 'HR_WATCHLIST_SAVE',
    namaOutlet: 'Toko Sejahtera',
    targetOpening: '',
    statusMonitoring: 'AKTIF',
    forceCreate: true
  });
  assert.equal(cleared.status, 'success');
  rows = plain(built.master.getSheetByName('HR_Watchlist_Cabang').rows);
  assert.equal(rows[1][3], '', 'targetOpening kosong eksplisit (Hapus Tanggal) mengosongkan Target_Opening');
});

test('backend: saveHrWatchlist/toggleHrWatchlist aman dipanggil dengan session null', function () {
  const built = buildHrBackendHarness();
  const save = built.harness.run('saveHrWatchlist');
  const toggle = built.harness.run('toggleHrWatchlist');
  function ctx(params) {
    return {
      params: params,
      session: null,
      warehouse: '',
      get: function (name, fallback) {
        return Object.prototype.hasOwnProperty.call(params, name) ? params[name] : (fallback === undefined ? null : fallback);
      }
    };
  }

  const saved = plain(save(ctx({
    namaOutlet: 'Toko Tanpa Sesi',
    targetOpening: '2027-02-01',
    statusMonitoring: 'AKTIF',
    forceCreate: true
  })));
  assert.equal(saved.result, 'CREATED');
  assert.equal(saved.item.Dibuat_Oleh, 'HR Publik');

  const toggled = plain(toggle(ctx({ idWatchlist: saved.item.ID_Watchlist, statusMonitoring: 'NONAKTIF' })));
  assert.equal(toggled.statusMonitoring, 'NONAKTIF');
});

test('backend: validasi HR tetap menolak nama kosong, nama terlalu panjang, dan format tanggal tidak valid', function () {
  const built = buildHrBackendHarness();

  const emptyName = postJson(built.harness, {
    action: 'HR_WATCHLIST_SAVE',
    namaOutlet: '   ',
    targetOpening: '',
    statusMonitoring: 'AKTIF',
    forceCreate: true
  });
  assert.equal(emptyName.status, 'error');
  assert.equal(emptyName.code, 400);

  const longName = postJson(built.harness, {
    action: 'HR_WATCHLIST_SAVE',
    namaOutlet: 'Toko ' + 'X'.repeat(200),
    targetOpening: '',
    statusMonitoring: 'AKTIF',
    forceCreate: true
  });
  assert.equal(longName.status, 'error');
  assert.equal(longName.code, 400);

  const badDate = postJson(built.harness, {
    action: 'HR_WATCHLIST_SAVE',
    namaOutlet: 'Toko Tanggal Salah',
    targetOpening: 'bukan-tanggal',
    statusMonitoring: 'AKTIF',
    forceCreate: true
  });
  assert.equal(badDate.status, 'error');
  assert.equal(badDate.code, 400);
});

test('backend: route operasional non-HR tanpa token tetap ditolak 401', function () {
  const built = buildHrBackendHarness();
  const body = postJson(built.harness, {
    action: 'INVENTORY_LIST',
    warehouse: 'EPIC'
  });

  assert.equal(body.status, 'error');
  assert.equal(body.code, 401);
});
