'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'js', 'core-router.js'), 'utf8');

function makeEl(attrs) {
  attrs = attrs || {};
  const children = [];
  const listeners = {};
  const classes = new Set(String(attrs.className || '').split(/\s+/).filter(Boolean));
  const el = {
    tagName: String(attrs.tagName || 'div').toUpperCase(),
    id: attrs.id || '',
    hidden: !!attrs.hidden,
    textContent: attrs.textContent || '',
    innerHTML: attrs.innerHTML || '',
    value: attrs.value || '',
    dataset: Object.assign({}, attrs.dataset || {}),
    style: {},
    children,
    classList: {
      add: function (...a) { a.forEach(x => classes.add(x)); },
      remove: function (...a) { a.forEach(x => classes.delete(x)); },
      toggle: function (x, force) { if (force === undefined) { if (classes.has(x)) { classes.delete(x); return false; } classes.add(x); return true; } if (force) classes.add(x); else classes.delete(x); return !!force; },
      contains: function (x) { return classes.has(x); }
    },
    getAttribute: function (name) {
      if (name === 'id') return el.id;
      if (name === 'class') return Array.from(classes).join(' ');
      if (name && name.indexOf('data-') === 0) { const k = name.slice(5).replace(/-([a-z])/g, (_,c)=>c.toUpperCase()); return el.dataset[k] ?? null; }
      return attrs[name] ?? null;
    },
    setAttribute: function (name, value) {
      if (name === 'id') el.id = value;
      if (name === 'class') { classes.clear(); String(value).split(/\s+/).filter(Boolean).forEach(x=>classes.add(x)); }
      if (name && name.indexOf('data-') === 0) { const k = name.slice(5).replace(/-([a-z])/g, (_,c)=>c.toUpperCase()); el.dataset[k] = String(value); }
      attrs[name] = String(value);
    },
    removeAttribute: function (name) { if (name && name.indexOf('data-') === 0) { const k = name.slice(5).replace(/-([a-z])/g, (_,c)=>c.toUpperCase()); delete el.dataset[k]; } delete attrs[name]; },
    appendChild: function (child) { children.push(child); child.parentNode = el; return child; },
    removeChild: function (child) { const i = children.indexOf(child); if (i >= 0) children.splice(i,1); },
    querySelector: function (sel) { return el.querySelectorAll(sel)[0] || null; },
    querySelectorAll: function (sel) {
      const all = [];
      function walk(node) {
        (node.children || []).forEach(function (child) {
          if (matches(child, sel)) all.push(child);
          walk(child);
        });
      }
      walk(el);
      return all;
    },
    addEventListener: function (name, fn) { (listeners[name] = listeners[name] || []).push(fn); },
    dispatchEvent: function (evt) { (listeners[evt.type] || []).forEach(fn => fn(evt)); return true; },
    focus: function () {},
    closest: function () { return null; }
  };
  if (attrs.className) el.setAttribute('class', attrs.className);
  Object.keys(attrs.dataset || {}).forEach(k => el.dataset[k] = attrs.dataset[k]);
  return el;
}

function matches(el, sel) {
  if (!el || !el.getAttribute) return false;
  if (sel === '[data-module-panel]') return el.getAttribute('data-module-panel') != null;
  if (sel.startsWith('[data-module-panel="') && sel.endsWith('"]')) return el.getAttribute('data-module-panel') === sel.slice(21, -2);
  if (sel === '[data-dash-goto]') return el.getAttribute('data-dash-goto') != null;
  if (sel === '[data-hr-nav]') return el.getAttribute('data-hr-nav') != null;
  if (sel === '.sidebar__nav [data-module]' || sel === '[data-module]') return el.getAttribute('data-module') != null;
  if (sel === '[data-requires-role]') return el.getAttribute('data-requires-role') != null;
  if (sel === '[data-allowed-roles]') return el.getAttribute('data-allowed-roles') != null;
  if (sel === '#dash-kpi-status') return el.id === 'dash-kpi-status';
  if (sel === '#dash-date-chip') return el.id === 'dash-date-chip';
  return false;
}

function createSandboxBase(options) {
  options = options || {};
  const role = options.role || 'STAFF';
  const hash = options.hash || '';
  const panels = {};
  ['dashboard','inbound','outbound','inventory','procurement','opname','laporan','users'].forEach(function (id) {
    panels[id] = makeEl({ tagName: 'section', dataset: { modulePanel: id }, hidden: id !== 'dashboard' ? true : false, className: 'module' });
  });
  const main = makeEl({ tagName: 'main', id: 'module-root' });
  Object.keys(panels).forEach(k => main.appendChild(panels[k]));

  const pageTitle = makeEl({ tagName: 'h1', id: 'page-title', textContent: 'Dashboard Gudang' });
  const sidebar = makeEl({ tagName: 'aside', id: 'sidebar' });
  const nav = makeEl({ tagName: 'nav', className: 'sidebar__nav' });
  sidebar.appendChild(nav);
  const navItems = [];
  function addNav(id, allowed, requires) {
    const d = { module: id };
    if (allowed) d.allowedRoles = allowed;
    if (requires) d.requiresRole = requires;
    const btn = makeEl({ tagName: 'button', className: 'nav-item', dataset: d });
    nav.appendChild(btn); navItems.push(btn); return btn;
  }
  addNav('dashboard','STAFF,SUPERVISOR,HOD,FINANCE');
  addNav('inbound','STAFF,SUPERVISOR,HOD');
  addNav('outbound','STAFF,SUPERVISOR,HOD');
  addNav('inventory','STAFF,SUPERVISOR,HOD');
  addNav('procurement','STAFF,SUPERVISOR,HOD');
  addNav('opname', null, 'SUPERVISOR');
  addNav('laporan','STAFF,SUPERVISOR,HOD,FINANCE');
  addNav('users', null, 'SUPERVISOR');

  const sidebarThemeBtn = makeEl({ tagName: 'button', id: 'sidebar-theme-toggle' });
  const sidebarThemeLabel = makeEl({ tagName: 'span', id: 'sidebar-theme-toggle-label' });
  sidebarThemeBtn.appendChild(sidebarThemeLabel);

  const elements = {
    'module-root': main,
    'page-title': pageTitle,
    'sidebar': sidebar,
    'nav-toggle': makeEl({ tagName: 'button', id: 'nav-toggle' }),
    'sidebar-overlay': makeEl({ tagName: 'button', id: 'sidebar-overlay' }),
    'toast-root': makeEl({ tagName: 'div', id: 'toast-root' }),
    'modal-root': makeEl({ tagName: 'div', id: 'modal-root' }),
    'sidebar-theme-toggle': sidebarThemeBtn,
    'sidebar-theme-toggle-label': sidebarThemeLabel
  };

  const docListeners = {};
  const body = makeEl({ tagName: 'body' });
  body.dataset.warehouse = 'EPIC';
  body.classList.add('is-authenticated');
  const document = {
    body,
    readyState: 'complete',
    getElementById: function (id) { return elements[id] || null; },
    querySelector: function (sel) {
      if (sel.startsWith('[data-module-panel="') && sel.endsWith('"]')) return panels[sel.slice('[data-module-panel="'.length, -2)] || null;
      if (sel === '.sidebar__nav [data-module].is-active') return navItems.find(b=>b.classList.contains('is-active')) || null;
      if (sel === '#sidebar-theme-toggle') return elements['sidebar-theme-toggle'];
      if (sel === '#sidebar-theme-toggle-label') return elements['sidebar-theme-toggle-label'];
      return null;
    },
    querySelectorAll: function (sel) {
      if (sel === '[data-module-panel]') return Object.keys(panels).map(k=>panels[k]);
      if (sel === '.sidebar__nav [data-module]') return navItems;
      if (sel === '[data-hr-nav]') return [];
      if (sel === '#modal-root .modal-backdrop.is-open') return [];
      if (sel === '[data-requires-role]' || sel === '[data-allowed-roles]') return [];
      return [];
    },
    addEventListener: function (name, fn) { (docListeners[name] = docListeners[name] || []).push(fn); },
    dispatchEvent: function (evt) { (docListeners[evt.type] || []).forEach(fn => fn(evt)); return true; },
    createElement: function (tag) { return makeEl({ tagName: tag }); }
  };

  const localStore = { 'wms_sidebar_theme': 'light' };
  const sessionStore = {};
  const location = { hash: hash };
  const history = { replaceState: function (_s,_t,url) { if (typeof url === 'string' && url.indexOf('#') >= 0) location.hash = url.slice(url.indexOf('#')); } };

  const sandbox = {
    console,
    setTimeout: function (fn) { try { fn(); } catch (e) {} return 1; },
    clearTimeout: function () {},
    Date,
    Promise,
    Intl,
    URLSearchParams,
    JSON,
    Math,
    Number,
    String,
    Array,
    Object,
    encodeURIComponent,
    decodeURIComponent,
    isFinite,
    isNaN,
    document,
    location,
    history,
    localStorage: { getItem: function (k) { return Object.prototype.hasOwnProperty.call(localStore,k) ? localStore[k] : null; }, setItem: function (k,v){ localStore[k]=String(v); }, removeItem: function(k){ delete localStore[k]; } },
    sessionStorage: { getItem: function (k) { return Object.prototype.hasOwnProperty.call(sessionStore,k) ? sessionStore[k] : null; }, setItem: function (k,v){ sessionStore[k]=String(v); }, removeItem: function(k){ delete sessionStore[k]; } },
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
    Event: function Event(type) { this.type = type; }
  };
  const winListeners = {};
  sandbox.addEventListener = function (name, fn) { (winListeners[name] = winListeners[name] || []).push(fn); };
  sandbox.removeEventListener = function (name, fn) { const arr = winListeners[name] || []; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i,1); };
  sandbox.dispatchEvent = function (evt) { (winListeners[evt.type] || []).forEach(fn => fn(evt)); return true; };
  sandbox.window = sandbox;
  sandbox.window.document = document;
  sandbox.window.location = location;
  sandbox.window.history = history;
  sandbox.window.localStorage = sandbox.localStorage;
  sandbox.window.sessionStorage = sandbox.sessionStorage;
  sandbox.window.addEventListener = sandbox.addEventListener;
  sandbox.window.removeEventListener = sandbox.removeEventListener;
  sandbox.window.dispatchEvent = sandbox.dispatchEvent;

  const session = { token: 't1', user: { username: 'u1', namaLengkap: 'User Satu', role: role } };
  sandbox.WMS = {
    config: { ROLE_RANK: { STAFF: 1, SUPERVISOR: 2, HOD: 2, FINANCE: 1 }, LOW_STOCK_THRESHOLD: 10, MASTER_CACHE_KEY: 'wms.master.v1', MASTER_CACHE_TTL: 43200000 },
    warehouses: {
      EPIC: { code: 'EPIC', name: 'Gudang CV EPIC', company: 'CV EPIC', logo: 'assets/img/logo-epic.png', page: 'cv-epic.html' },
      GEA: { code: 'GEA', name: 'Gudang PT GEA', company: 'PT GEA', logo: 'assets/img/logo-gea.png', page: 'pt-gea.html' }
    },
    warehouseCode: 'EPIC',
    entity: { code: 'EPIC', name: 'Gudang CV EPIC', company: 'CV EPIC', logo: 'assets/img/logo-epic.png' },
    auth: {
      getSession: function () { return session; },
      getRole: function () { return role; },
      showLogin: function () {},
      init: function () { /* no auto dispatch; test will dispatch */ },
      isSoApprover: function () { return role === 'SUPERVISOR' || role === 'HOD'; }
    },
    api: {
      request: function (action) {
        if (action === 'INBOUND_PENDING') return Promise.resolve({ items: [{}, {}, {}] });
        if (action === 'OUTBOUND_LIST') return Promise.resolve({ items: [{ Status_Kirim: 'PICKED' }, { Status_Kirim: 'DELIVERED' }] });
        if (action === 'INVENTORY_LIST') return Promise.resolve({ items: [{ Stok_Aktif: 0 }, { Stok_Aktif: 3, Min_Stok: 10 }, { Stok_Aktif: 50, Min_Stok: 10 }] });
        if (action === 'OPNAME_PENDING') return Promise.resolve({ items: [{}, {}] });
        if (action === 'GET_MASTER_DATA') return Promise.resolve({ items: [] });
        return Promise.resolve({ items: [] });
      },
      isAuthError: function () { return false; }
    },
    ui: {}
  };

  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/core-router.js' });
  return { sandbox, panels, location, pageTitle, main, document, session, role };
}

function createSandbox(options) {
  const env = createSandboxBase(options);
  // default: simulate normal boot with session restore (no hash => dashboard)
  env.document.dispatchEvent(new env.sandbox.CustomEvent('wms:session', { detail: { session: env.session } }));
  return env;
}

test('tanpa hash (refresh/pindah gudang) mengaktifkan dashboard dan render konten utama', async () => {
  const env = createSandbox({ role: 'SUPERVISOR', hash: '' });
  await Promise.resolve(); await Promise.resolve();
  const dash = env.panels.dashboard;
  // onAuthenticated dipicu oleh auth.init() saat boot
  assert.equal(env.sandbox.WMS.router.getActive(), 'dashboard');
  assert.equal(dash.hidden, false);
  assert.match(dash.innerHTML, /Dashboard Gudang/);
  assert.match(dash.innerHTML, /CV\. EPIC/);
  assert.match(dash.innerHTML, /dash-kpi-grid/);
  assert.match(dash.innerHTML, /dash-shortcut-grid/);
  assert.match(dash.innerHTML, /Menunggu Putaway/);
  assert.match(dash.innerHTML, /Monitoring HR/);
  // bukan blank
  assert.ok(dash.innerHTML.length > 200);
});

test('deep-link hash valid tetap membuka modul tujuan', async () => {
  // Register stub modules sebelum auth.init() memicu aktivasi, dengan cara men-disable auto init.
  // Pendekatan: buat sandbox lalu register modul stub, kemudian trigger event sesi manual.
  function createSandboxNoAutoInit(options) {
    options = options || {};
    const env = createSandboxBase(options);
    // register stubs
    ['inbound','outbound','inventory','procurement','opname','laporan','users'].forEach(function(id){
      env.sandbox.WMS.registerModule({ id:id, label:id, title:id, mount:function(el){ el.innerHTML='<div>module:'+id+'</div>'; }, refresh:function(){} });
    });
    // trigger auth
    env.document.dispatchEvent(new env.sandbox.CustomEvent('wms:session', { detail: { session: env.session } }));
    return env;
  }

  const out = createSandboxNoAutoInit({ role: 'SUPERVISOR', hash: '#outbound' });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(out.sandbox.WMS.router.getActive(), 'outbound');
  assert.equal(out.panels.outbound.hidden, false);
  assert.equal(out.panels.dashboard.hidden, true);

  const lap = createSandboxNoAutoInit({ role: 'SUPERVISOR', hash: '#laporan' });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(lap.sandbox.WMS.router.getActive(), 'laporan');
  assert.equal(lap.panels.laporan.hidden, false);
  assert.equal(lap.panels.dashboard.hidden, true);
});

test('visibilitas kartu dashboard mengikuti role (STAFF terbatas, FINANCE hanya Laporan)', async () => {
  const staff = createSandbox({ role: 'STAFF', hash: '' });
  await Promise.resolve(); await Promise.resolve();
  const staffHtml = staff.panels.dashboard.innerHTML;
  assert.match(staffHtml, /Inbound/);
  assert.match(staffHtml, /Laporan/);
  assert.doesNotMatch(staffHtml, /Stock Opname/);
  assert.doesNotMatch(staffHtml, /Monitoring SO/);
  assert.doesNotMatch(staffHtml, /Monitoring HR/);
  assert.doesNotMatch(staffHtml, /Manajemen Pengguna/);
  // KPI opname tidak untuk staff
  assert.doesNotMatch(staffHtml, /Sesi SO Aktif/);

  const finance = createSandbox({ role: 'FINANCE', hash: '' });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(finance.sandbox.WMS.router.getActive(), 'dashboard');
  const finHtml = finance.panels.dashboard.innerHTML;
  assert.match(finHtml, /Laporan/);
  assert.doesNotMatch(finHtml, /Inbound/);
  assert.doesNotMatch(finHtml, /Outbound/);
  assert.doesNotMatch(finHtml, /Inventory &amp; Transfer|Inventory & Transfer/);
  assert.doesNotMatch(finHtml, /Pengajuan Order/);
  assert.doesNotMatch(finHtml, /Stock Opname/);
  assert.doesNotMatch(finHtml, /Monitoring SO/);
  assert.doesNotMatch(finHtml, /Monitoring HR/);
  assert.doesNotMatch(finHtml, /Manajemen Pengguna/);
  // KPI non-laporan disembunyikan untuk FINANCE
  assert.doesNotMatch(finHtml, /dash-kpi-grid/);
});
