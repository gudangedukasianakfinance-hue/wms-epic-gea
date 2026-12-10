"use strict";

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadLaporan(shellEntity) {
  const requests = [];
  const store = { 'wms.laporan.entitas.v1': 'EPIC' };
  const elements = {};
  function el(id){ if(!elements[id]) elements[id] = { id, value:'', textContent:'', innerHTML:'', src:'', style:{}, hidden:false, disabled:false, dataset:{}, classList:{ add(){}, remove(){}, toggle(){}, contains(){ return false; } }, setAttribute:function(k,v){ this[k]=v; }, getAttribute:function(k){ return this[k] == null ? null : this[k]; }, appendChild:function(){}, removeChild:function(){}, querySelector:function(){ return null; }, querySelectorAll:function(){ return []; }, addEventListener:function(){}, focus:function(){}, click:function(){} }; return elements[id]; }
  el('laporan-entitas').value = 'EPIC';
  el('laporan-entity-code').value = 'EPIC';
  el('laporan-entity-logo').src = 'assets/img/logo-epic.png';

  const sandbox = { window:{}, console, setTimeout, clearTimeout, URLSearchParams, escape, encodeURIComponent, decodeURIComponent };
  sandbox.window.window = sandbox.window;
  sandbox.window.document = {
    body: { getAttribute: function(name){ return name==='data-warehouse' ? shellEntity : null; }, classList:{ add(){}, remove(){}, contains(){ return false; } }, setAttribute:function(){}, appendChild:function(){}, querySelector:function(){ return null; } },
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
    warehouseCode: shellEntity,
    warehouses: { EPIC:{code:'EPIC',company:'CV EPIC',name:'Gudang CV EPIC'}, GEA:{code:'GEA',company:'PT GEA',name:'Gudang PT GEA'} },
    auth: {
      getSession: function(){ return { token:'tok', warehouse:shellEntity, user:{ role:'SUPERVISOR', aksesGudang:shellEntity, namaLengkap:'Tester' } }; },
      getSessionData: function(){ return { token:'tok', warehouse:shellEntity, user:{ role:'SUPERVISOR', aksesGudang:shellEntity, namaLengkap:'Tester' } }; },
      hasRole: function(){ return true; },
      canAccessHppFinance: function(){ return true; },
      init: function(){}
    },
    api: { request: async function(action,payload,options){ requests.push({action, payload:JSON.parse(JSON.stringify(payload||{})), options:JSON.parse(JSON.stringify(options||{}))}); if(action==='ARCHIVE_LIST') return {items:[]}; if(action==='REPORT_DATA') return {items:[],summary:{}}; if(action==='HPP_LIST') return {items:[]}; return {items:[]}; } },
    master: { load: async function(){ return []; } },
    ui: { showToast:function(){}, esc:function(s){ return String(s==null?'':s); } }
  };
  sandbox.document = sandbox.window.document;
  sandbox.localStorage = sandbox.window.localStorage;
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(__dirname, '..', 'js', 'laporan.js'), 'utf8');
  vm.runInContext(code, sandbox, { filename: 'laporan.js' });
  return { WMS: sandbox.window.WMS, elements, requests, store, sandbox };
}

test('PT GEA SPA shell overrides saved EPIC entity for sync and API requests', async function () {
  const h = loadLaporan('GEA');
  // simulate mounted SPA context
  h.WMS.laporan.state = h.WMS.laporan.state; // noop, ensure object exists
  // set root-like state via init internals not available; call syncShellEntity directly
  const entity = h.WMS.laporan.syncShellEntity();
  assert.equal(entity, 'GEA');
  assert.equal(h.elements['laporan-entitas'].value, 'GEA');
  assert.equal(h.elements['laporan-entity-code'].value, 'GEA');
  assert.match(String(h.elements['laporan-entity-title'].textContent), /PT GEA/);
  assert.match(String(h.elements['laporan-entity-logo'].src || h.elements['laporan-entity-logo'].getAttribute('src') || ''), /logo-gea.png/);

  await h.WMS.laporan.loadArchiveList();
  const archiveReq = h.requests.find(r => r.action === 'ARCHIVE_LIST');
  assert.ok(archiveReq);
  assert.equal(archiveReq.payload.entity, 'GEA');
  assert.equal(archiveReq.options.warehouse, 'GEA');
});

test('PT GEA shell keeps report and HPP requests on GEA', async function () {
  const h = loadLaporan('GEA');
  h.WMS.laporan.syncShellEntity();
  h.requests.length = 0;

  // Trigger report load (persediaan is default)
  if (typeof h.WMS.laporan.tampilkanLaporan === 'function') {
    await h.WMS.laporan.tampilkanLaporan();
  }
  const reportReq = h.requests.find(r => r.action === 'REPORT_DATA' || r.action === 'KARTU_STOK' || r.action === 'SO_DASHBOARD_SUMMARY');
  assert.ok(reportReq, 'report request called');
  assert.equal(reportReq.options.warehouse, 'GEA');
  assert.equal(reportReq.payload.entitas || reportReq.payload.entity, 'GEA');

  await h.WMS.laporan.bukaHppModal();
  await new Promise(r => setTimeout(r, 0));
  const hppReq = h.requests.find(r => r.action === 'HPP_LIST');
  assert.ok(hppReq, 'HPP_LIST called');
  assert.equal(hppReq.payload.entitas, 'GEA');
  assert.equal(hppReq.options.warehouse, 'GEA');
});
