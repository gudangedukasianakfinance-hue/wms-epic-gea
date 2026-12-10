"use strict";

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildHarness, addSheet } = require('./gas-harness');

function loadLaporan(shellEntity, role) {
  const store = { 'wms.laporan.entitas.v1': shellEntity || 'EPIC' };
  const elements = {};
  function el(id){ if(!elements[id]) elements[id] = { id, value:'', textContent:'', innerHTML:'', src:'', style:{}, hidden:false, disabled:false, dataset:{}, classList:{ add(){}, remove(){}, toggle(){}, contains(){ return false; } }, setAttribute:function(k,v){ this[k]=v; if(k==='hidden') this.hidden=!!v; }, getAttribute:function(k){ return this[k] == null ? null : this[k]; }, appendChild:function(){}, removeChild:function(){}, querySelector:function(){ return null; }, querySelectorAll:function(){ return []; }, addEventListener:function(){}, focus:function(){}, click:function(){} }; return elements[id]; }
  el('laporan-entitas').value = shellEntity || 'EPIC';
  el('laporan-entity-code').value = shellEntity || 'EPIC';
  el('laporan-entity-logo').src = 'assets/img/logo-epic.png';
  const sandbox = { window:{}, console, setTimeout, clearTimeout, URLSearchParams, escape, encodeURIComponent, decodeURIComponent };
  sandbox.window.window = sandbox.window;
  sandbox.window.document = {
    body: { getAttribute: function(name){ return name==='data-warehouse' ? (shellEntity||'EPIC') : null; }, classList:{ add(){}, remove(){}, contains(){ return false; } }, setAttribute:function(){}, appendChild:function(){}, querySelector:function(){ return null; } },
    getElementById: function(id){ return el(id); },
    querySelector: function(sel){ const m = String(sel||'').match(/^#([A-Za-z0-9_-]+)$/); return m ? el(m[1]) : null; },
    querySelectorAll: function(){ return []; },
    addEventListener: function(){},
    createElement: function(){ return { style:{}, classList:{ add(){}, remove(){} }, setAttribute:function(){}, appendChild:function(){}, querySelector:function(){ return null; }, querySelectorAll:function(){ return []; }, addEventListener:function(){}, remove:function(){} }; },
    createDocumentFragment: function(){ return { appendChild:function(){} }; }
  };
  sandbox.window.localStorage = { getItem:function(k){ return Object.prototype.hasOwnProperty.call(store,k)?store[k]:null; }, setItem:function(k,v){ store[k]=String(v); }, removeItem:function(k){ delete store[k]; } };
  sandbox.window.location = { search:'', href:'' };
  sandbox.window.history = { replaceState:function(){} };
  sandbox.window.WMS = {
    warehouseCode: shellEntity || 'EPIC',
    warehouses: { EPIC:{code:'EPIC',company:'CV EPIC',name:'Gudang CV EPIC'}, GEA:{code:'GEA',company:'PT GEA',name:'Gudang PT GEA'} },
    auth: {
      getSession: function(){ return { token:'tok', warehouse:shellEntity||'EPIC', user:{ role: role, aksesGudang:shellEntity||'EPIC', namaLengkap:'Tester' } }; },
      getSessionData: function(){ return { token:'tok', warehouse:shellEntity||'EPIC', user:{ role: role, aksesGudang:shellEntity||'EPIC', namaLengkap:'Tester' } }; },
      hasRole: function(r){ return String(role).toUpperCase()===String(r).toUpperCase(); },
      canAccessHppFinance: function(rr){ var v=String(rr||role||'').toUpperCase(); if(v==='SPV') v='SUPERVISOR'; return ['SUPERVISOR','HOD','FINANCE'].indexOf(v)!==-1; },
      init: function(){}
    },
    api: { request: async function(){ return { items: [] }; } },
    master: { load: async function(){ return []; } },
    ui: { showToast:function(){}, esc:function(s){ return String(s==null?'':s); } }
  };
  sandbox.document = sandbox.window.document;
  sandbox.localStorage = sandbox.window.localStorage;
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(__dirname, '..', 'js', 'laporan.js'), 'utf8');
  vm.runInContext(code, sandbox, { filename: 'laporan.js' });
  return { WMS: sandbox.window.WMS, elements };
}

test('HPP button is visible on initial menu for SUPERVISOR and FINANCE, hidden for STAFF', async function () {
  const sup = loadLaporan('EPIC', 'SUPERVISOR');
  await sup.WMS.laporan.init({ root: { nodeType:1, querySelector: function(sel){ return sup.elements[sel.replace('#','')] || null; } }, force: true });
  // showReportMenu is called at end of init; button is in banner now
  assert.notEqual(sup.elements['laporan-hpp-open-btn'].style.display, 'none');

  const fin = loadLaporan('EPIC', 'FINANCE');
  await fin.WMS.laporan.init({ root: { nodeType:1, querySelector: function(sel){ return fin.elements[sel.replace('#','')] || null; } }, force: true });
  assert.notEqual(fin.elements['laporan-hpp-open-btn'].style.display, 'none');

  const staff = loadLaporan('EPIC', 'STAFF');
  await staff.WMS.laporan.init({ root: { nodeType:1, querySelector: function(sel){ return staff.elements[sel.replace('#','')] || null; } }, force: true });
  assert.equal(staff.elements['laporan-hpp-open-btn'].style.display, 'none');
});

test('legacy SPV role is normalized to SUPERVISOR in frontend auth and removed from config', function () {
  const sandbox = { window:{}, console };
  sandbox.window.window = sandbox.window;
  sandbox.window.document = { body:{ classList:{ add(){}, remove(){} }, setAttribute:function(){} }, getElementById:function(){ return null; }, querySelector:function(){ return null; }, querySelectorAll:function(){ return []; }, addEventListener:function(){} };
  sandbox.window.localStorage = { getItem:function(){ return null; }, setItem:function(){}, removeItem:function(){} };
  sandbox.window.location = { href:'' };
  sandbox.window.WMS = { config: { SESSION_KEY:'wms.session.v1', ROLE_RANK: { STAFF:1, SUPERVISOR:2, HOD:2, FINANCE:1 } } };
  sandbox.document = sandbox.window.document;
  sandbox.localStorage = sandbox.window.localStorage;
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(__dirname, '..', 'js', 'auth.js'), 'utf8');
  vm.runInContext(code, sandbox, { filename: 'auth.js' });
  const auth = sandbox.window.WMS.auth;
  assert.equal(auth.normalizeRole('SPV'), 'SUPERVISOR');
  assert.equal(auth.canAccessHppFinance('SPV'), true);
  assert.equal(auth.isMonitoringViewer('SPV'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(sandbox.window.WMS.config.ROLE_RANK, 'SPV'), false);
});

test('legacy SPV role is normalized to SUPERVISOR in backend UserService/AuthService', function () {
  const harness = buildHarness({ files: ['Config.gs', 'UserService.gs', 'AuthService.gs'] });
  addSheet(harness.spreadsheet('MASTER'), 'Daftar_Pengguna', [
    ['ID_User','Username','Nama_Lengkap','PIN_Hash','Role','Akses_Gudang','Status_Aktif','Last_Login'],
    ['USR-001','spv.lama','SPV Lama','hash','SPV','EPIC','AKTIF','']
  ]);
  const list = harness.run('getUsersList')({});
  assert.equal(list.items[0].Role, 'SUPERVISOR');
  assert.equal(harness.run('normalizeRole_')('SPV'), 'SUPERVISOR');
  assert.equal(harness.run('canAccessHppFinance')('SPV'), true);
});

test('SPV removed from CONFIG.ROLES and mod-users dropdown options', function () {
  const config = fs.readFileSync(path.join(__dirname, '..', 'backend-gas', 'Config.gs'), 'utf8');
  const users = fs.readFileSync(path.join(__dirname, '..', 'js', 'mod-users.js'), 'utf8');
  assert.equal(config.includes("'SPV'"), false);
  assert.equal(users.includes('value="SPV"'), false);
});
