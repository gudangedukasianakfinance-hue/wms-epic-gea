const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadLaporan(options) {
  const source = fs.readFileSync(path.join(ROOT, 'js', 'laporan.js'), 'utf8');
  const opts = options || {};
  const role = String(opts.role || 'SUPERVISOR').toUpperCase();
  const aksesGudang = String(opts.aksesGudang || 'EPIC').toUpperCase();
  const requests = [];
  const elements = {};

  function makeEl(id) {
    return {
      id: id,
      value: '',
      textContent: '',
      innerHTML: '',
      hidden: false,
      disabled: false,
      style: {},
      dataset: {},
      children: [],
      classList: {
        _s: new Set(),
        add: function (c) { this._s.add(c); },
        remove: function (c) { this._s.delete(c); },
        toggle: function (c, force) { if (force === undefined) { if (this._s.has(c)) this._s.delete(c); else this._s.add(c); } else if (force) this._s.add(c); else this._s.delete(c); },
        contains: function (c) { return this._s.has(c); }
      },
      setAttribute: function (k, v) { this[k] = v; },
      getAttribute: function (k) { return this[k]; },
      appendChild: function (c) { this.children.push(c); return c; },
      removeChild: function () {},
      querySelectorAll: function () { return []; },
      querySelector: function () { return null; },
      addEventListener: function (ev, fn) { this._listeners = this._listeners || {}; this._listeners[ev] = this._listeners[ev] || []; this._listeners[ev].push(fn); },
      click: function () { (this._listeners && this._listeners.click || []).forEach(function (fn) { fn({ preventDefault: function () {} }); }); },
      options: [],
      selectedIndex: 0
    };
  }

  function byId(id) {
    if (!elements[id]) elements[id] = makeEl(id);
    return elements[id];
  }

  // Seed required elements
  ['laporan-menu','laporan-filter','laporan-preview','laporan-preview-header','laporan-preview-table','laporan-preview-kpi','laporan-preview-actions','laporan-unduh-csv','laporan-unduh-excel','laporan-wa-btn','laporan-periode-select','laporan-produk','laporan-tgl-dari','laporan-tgl-sampai','laporan-selected-title','laporan-selected-desc','laporan-entity-title','laporan-entity-switch','laporan-back-menu','laporan-mode-banner','laporan-periode-status','laporan-preview-btn','laporan-preview-spinner','laporan-debug-log','laporan-debug-wrap'].forEach(byId);
  byId('laporan-periode-select').options = [{ value: 'live', textContent: 'Bulan Berjalan' }];
  byId('laporan-periode-select').selectedIndex = 0;
  byId('laporan-periode-select').value = 'live';
  byId('laporan-produk').options = [{ value: 'ALL', textContent: 'Semua Produk' }];
  byId('laporan-produk').value = 'ALL';

  const menuButtons = [
    { key: 'so', hpp: true },
    { key: 'kartu-stok', hpp: false },
    { key: 'persediaan', hpp: false },
    { key: 'penerimaan', hpp: false },
    { key: 'barang-keluar', hpp: false }
  ].map(function (cfg) {
    const el = makeEl('menu-' + cfg.key);
    el.setAttribute('data-report-menu', cfg.key);
    if (cfg.hpp) el.setAttribute('data-requires-role', 'HPP');
    return el;
  });

  const entityButtons = ['EPIC', 'GEA'].map(function (code) {
    const el = makeEl('entity-' + code);
    el.setAttribute('data-entity-switch', code);
    return el;
  });

  const sandbox = {
    console: console,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    Intl: Intl,
    Date: Date,
    JSON: JSON,
    encodeURIComponent: encodeURIComponent,
    Blob: function Blob(parts, opts) { this.parts = parts; this.type = opts && opts.type; },
    navigator: {},
    URL: { createObjectURL: function () { return 'blob:x'; }, revokeObjectURL: function () {} },
    localStorage: {
      _d: {},
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null; },
      setItem: function (k, v) { this._d[k] = String(v); },
      removeItem: function (k) { delete this._d[k]; }
    },
    sessionStorage: { _d: {}, getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} },
    document: {
      body: { classList: { contains: function () { return false; } }, appendChild: function () {}, removeChild: function () {} },
      getElementById: function (id) { return byId(id); },
      querySelector: function (sel) {
        if (sel === '#laporan-menu') return byId('laporan-menu');
        return null;
      },
      querySelectorAll: function (sel) {
        if (sel.indexOf('[data-report-menu]') !== -1) return menuButtons;
        if (sel.indexOf('[data-entity-switch]') !== -1) return entityButtons;
        if (sel.indexOf('#laporan-tabs .laporan-tab') !== -1) return [];
        return [];
      },
      createElement: function () { return makeEl('created'); },
      addEventListener: function () {}
    },
    location: { search: '?from=EPIC', href: '' },
    alert: function () {},
    print: function () {}
  };
  sandbox.window = sandbox;
  sandbox.WMS = {
    warehouses: { EPIC: { code: 'EPIC', name: 'Gudang CV EPIC', company: 'CV EPIC' }, GEA: { code: 'GEA', name: 'Gudang PT GEA', company: 'PT GEA' } },
    getActiveWarehouse: function () { return 'EPIC'; },
    config: { getActiveWarehouse: function () { return 'EPIC'; } },
    auth: {
      getSession: function () { return { token: 'tok', warehouse: 'EPIC', user: { role: role, aksesGudang: aksesGudang, username: 'tester' } }; },
      getSessionData: function () { return { token: 'tok', warehouse: 'EPIC', user: { role: role, aksesGudang: aksesGudang, username: 'tester' } }; },
      canAccessHppFinance: function () { return ['SUPERVISOR', 'SPV', 'HOD', 'FINANCE'].indexOf(role) !== -1; }
    },
    api: {
      request: function (action, params) {
        requests.push({ action: action, params: params || {} });
        if (action === 'REPORT_DATA') {
          return Promise.resolve({
            items: [{ Kode_SKU: 'SKU-1', Nama_Barang: 'Barang A', Lokasi_Rak: 'A1', Saldo_Awal: 8, Nilai_Saldo_Awal: 12000, Masuk: 5, Nilai_Masuk: 7500, Keluar: 1, Nilai_Keluar: 1500, Saldo_Akhir: 12, Nilai_Saldo_Akhir: 18000, Harga_HPP: 1500 }],
            canViewValue: ['SUPERVISOR', 'SPV', 'HOD', 'FINANCE'].indexOf(role) !== -1,
            summary: { totalSaldoAwal: 8, totalMasuk: 5, totalKeluar: 1, totalSaldoAkhir: 12, totalNilaiSaldoAwal: 12000, totalNilaiMasuk: 7500, totalNilaiKeluar: 1500, totalNilaiSaldoAkhir: 18000, totalNilaiPersediaan: 18000 }
          });
        }
        if (action === 'ARCHIVE_LIST') return Promise.resolve({ activePeriod: { label: 'Mei 2026' }, archives: [] });
        if (action === 'GET_MASTER_DATA') return Promise.resolve({ items: [{ Kode_SKU: 'SKU-1', Nama_Barang: 'Barang A' }] });
        return Promise.resolve({ items: [] });
      },
      getToken: function () { return 'tok'; }
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/laporan.js' });
  return { WMS: sandbox.WMS, requests: requests, byId: byId, menuButtons: menuButtons, entityButtons: entityButtons };
}

test('Phase 3 menu: klik kartu membuka filter tanpa memuat data, lalu Tampilkan Laporan memuat data', async function () {
  const h = loadLaporan({ role: 'SUPERVISOR' });
  await h.WMS.laporan.init({ force: true });
  // after init menu visible, no data request
  const before = h.requests.filter(function (r) { return r.action === 'REPORT_DATA'; }).length;
  // click persediaan menu
  h.menuButtons.find(function (b) { return b.getAttribute('data-report-menu') === 'persediaan'; }).click();
  const afterMenu = h.requests.filter(function (r) { return r.action === 'REPORT_DATA'; }).length;
  assert.equal(afterMenu, before, 'memilih menu tidak boleh memuat data');
  assert.equal(h.byId('laporan-menu').hidden, true);
  assert.equal(h.byId('laporan-filter').hidden, false);

  h.byId('laporan-tgl-dari').value = '2026-05-01';
  h.byId('laporan-tgl-sampai').value = '2026-05-31';
  await h.WMS.laporan.tampilkanLaporan();
  const reportReqs = h.requests.filter(function (r) { return r.action === 'REPORT_DATA'; });
  assert.ok(reportReqs.length >= 1, 'klik tampilkan laporan harus memuat data');
  const last = reportReqs[reportReqs.length - 1];
  assert.equal(last.params.jenis, 'persediaan');
  assert.equal(last.params.dari, '2026-05-01');
  assert.equal(last.params.sampai, '2026-05-31');
  assert.equal(last.params.entitas, 'EPIC');
});

test('Phase 3 role gate: STAFF tidak melihat kartu SO dan tidak melihat KPI valuasi persediaan', async function () {
  const h = loadLaporan({ role: 'STAFF' });
  await h.WMS.laporan.init({ force: true });
  const soBtn = h.menuButtons.find(function (b) { return b.getAttribute('data-report-menu') === 'so'; });
  assert.equal(soBtn.hidden, true);
  // open persediaan
  h.menuButtons.find(function (b) { return b.getAttribute('data-report-menu') === 'persediaan'; }).click();
  await h.WMS.laporan.tampilkanLaporan();
  const kpiHtml = h.byId('laporan-preview-kpi').innerHTML;
  assert.ok(kpiHtml.indexOf('Nilai Saldo Akhir') === -1 && kpiHtml.indexOf('Nilai Masuk') === -1 && kpiHtml.indexOf('Nilai Keluar') === -1, 'STAFF tidak boleh melihat KPI nilai persediaan');
});

test('Phase 3 role gate: SUPERVISOR melihat KPI valuasi persediaan periode', async function () {
  const h = loadLaporan({ role: 'SUPERVISOR' });
  await h.WMS.laporan.init({ force: true });
  h.menuButtons.find(function (b) { return b.getAttribute('data-report-menu') === 'persediaan'; }).click();
  await h.WMS.laporan.tampilkanLaporan();
  const kpiHtml = h.byId('laporan-preview-kpi').innerHTML;
  assert.ok(kpiHtml.indexOf('Nilai Saldo Akhir (Rp)') !== -1, 'Supervisor harus melihat KPI Nilai Saldo Akhir');
  assert.ok(kpiHtml.indexOf('Nilai Masuk (Rp)') !== -1, 'Supervisor harus melihat KPI Nilai Masuk');
  assert.ok(kpiHtml.indexOf('Nilai Keluar (Rp)') !== -1, 'Supervisor harus melihat KPI Nilai Keluar');
});

test('Phase 3 single-entity: banner menampilkan entitas aktif dan request terkunci pada entitas konteks', async function () {
  const h = loadLaporan({ role: 'SUPERVISOR', aksesGudang: 'ALL' });
  await h.WMS.laporan.init({ force: true });
  // no dual switcher
  assert.equal(h.byId('laporan-entity-switch').hidden, true);
  assert.match(h.byId('laporan-entity-title').textContent, /ENTITAS:\s*CV EPIC/);
  h.menuButtons.find(function (b) { return b.getAttribute('data-report-menu') === 'persediaan'; }).click();
  await h.WMS.laporan.tampilkanLaporan();
  const reportReqs = h.requests.filter(function (r) { return r.action === 'REPORT_DATA'; });
  const last = reportReqs[reportReqs.length - 1];
  assert.equal(last.params.entitas, 'EPIC');
});

test('Phase 3 CSV/Excel export uses raw numeric values for finance/qty columns', function () {
  const h = loadLaporan({ role: 'SUPERVISOR' });
  const cols = h.WMS.laporan._test.jenisLaporan.persediaan.kolom;
  const csv = h.WMS.laporan.buildCsvContent([
    { Kode_SKU: 'SKU-1', Nama_Barang: 'A', Lokasi_Rak: 'R1', Saldo_Awal: 8, Nilai_Saldo_Awal: 12000, Masuk: 5, Nilai_Masuk: 7500, Keluar: 1, Nilai_Keluar: 1500, Saldo_Akhir: 12, Nilai_Saldo_Akhir: 18000, Harga_HPP: 1500 }
  ], cols);
  // should contain raw numbers, not Rp formatting
  assert.ok(csv.indexOf('1500') !== -1);
  assert.ok(csv.indexOf('18000') !== -1);
  assert.ok(csv.indexOf('Rp') === -1);

  const xls = h.WMS.laporan.buildExcelContent ? h.WMS.laporan.buildExcelContent([
    { Kode_SKU: 'SKU-1', Nama_Barang: 'A', Lokasi_Rak: 'R1', Saldo_Awal: 8, Nilai_Saldo_Awal: 12000, Masuk: 5, Nilai_Masuk: 7500, Keluar: 1, Nilai_Keluar: 1500, Saldo_Akhir: 12, Nilai_Saldo_Akhir: 18000, Harga_HPP: 1500 }
  ], cols) : '';
  assert.ok(xls.indexOf('x:num="1500"') !== -1 || xls.indexOf('>1500<') !== -1);
  assert.ok(xls.indexOf('Rp') === -1);
});
