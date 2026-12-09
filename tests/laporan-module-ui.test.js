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

function loadModule(initImplementation) {
  const source = read(path.join('js', 'mod-laporan.js'));
  let registered = null;
  let initOptions = null;
  const sandbox = {
    console: { log: function () {}, error: function () {}, warn: function () {} },
    WMS: {
      registerModule: function (definition) {
        registered = definition;
        return definition;
      },
      laporan: {
        init: function (options) {
          initOptions = options || {};
          return initImplementation ? initImplementation(options) : Promise.resolve([]);
        }
      }
    }
  };

  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/mod-laporan.js' });

  return {
    registered: registered,
    initOptions: function () { return initOptions; }
  };
}

test('mod-laporan.js mendaftarkan modul SPA laporan dan memount UI ke panel', function () {
  const loaded = loadModule();
  const definition = loaded.registered;

  assert.ok(definition, 'WMS.registerModule harus dipanggil');
  assert.equal(definition.id, 'laporan');
  assert.equal(definition.label, 'Laporan');
  assert.equal(definition.title, 'Pusat Laporan PDF');
  assert.equal(typeof definition.mount, 'function');
  assert.equal(typeof definition.refresh, 'function');

  const panel = {
    innerHTML: '',
    querySelector: function (selector) {
      if (selector === '#laporan-ctrl') {
        return this.innerHTML.indexOf('id="laporan-ctrl"') !== -1 ? {} : null;
      }
      return null;
    }
  };

  definition.mount(panel);

  assert.ok(panel.innerHTML.indexOf('id="laporan-ctrl"') !== -1, 'control panel harus dirender');
  assert.ok(panel.innerHTML.indexOf('id="laporan-preview"') !== -1, 'preview harus dirender');
  assert.ok(panel.innerHTML.indexOf('id="laporan-ttd-modal"') !== -1, 'modal TTD harus dirender');
  assert.equal(loaded.initOptions().root, panel, 'init harus di-scope ke panel modul');
  assert.equal(loaded.initOptions().force, true, 'mount ulang harus force init');
});

test('markup filter modul SPA memakai rentang tanggal 2 kolom dan slot WhatsApp', function () {
  const loaded = loadModule();
  const panel = {
    innerHTML: '',
    querySelector: function () { return this.innerHTML.indexOf('id="laporan-ctrl"') !== -1 ? {} : null; }
  };

  loaded.registered.mount(panel);
  const markup = panel.innerHTML;

  assert.match(markup, /class="laporan-filter__row laporan-filter__row--range"/);
  assert.match(markup, /id="laporan-tgl-dari"/);
  assert.match(markup, /id="laporan-tgl-sampai"/);
  assert.match(markup, /class="laporan-filter__btn laporan-filter__btn--primary"/);
  assert.match(markup, /id="laporan-preview-spinner"[^>]*hidden/);
  assert.match(markup, /id="laporan-wa-btn"/);
  assert.match(markup, /class="laporan-filter__btn laporan-filter__btn--ghost"[^>]*id="laporan-wa-btn"|id="laporan-wa-btn"[^>]*class="laporan-filter__btn laporan-filter__btn--ghost"/);
  assert.match(markup, /data-type="baso"[^>]*data-requires-role="SUPERVISOR"[^>]*hidden/);
});

test('sidebar cv-epic.html dan pt-gea.html memuat menu Laporan satu grup Operasional', function () {
  ['cv-epic.html', 'pt-gea.html'].forEach(function (fileName) {
    const html = read(fileName);
    const navStart = html.indexOf('<nav class="sidebar__nav"');
    const navEnd = html.indexOf('</nav>', navStart);
    const nav = html.slice(navStart, navEnd);

    assert.ok(navStart !== -1 && navEnd !== -1, fileName + ' harus punya sidebar nav');
    assert.ok(nav.indexOf('data-module="inbound"') !== -1, fileName + ' harus punya Inbound');
    assert.ok(nav.indexOf('data-module="outbound"') !== -1, fileName + ' harus punya Outbound');
    assert.ok(nav.indexOf('data-module="inventory"') !== -1, fileName + ' harus punya Inventory');
    assert.ok(nav.indexOf('data-module="procurement"') !== -1, fileName + ' harus punya Pengajuan');
    assert.ok(nav.indexOf('data-module="opname"') !== -1, fileName + ' harus punya Stock Opname');
    assert.ok(nav.indexOf('data-module="laporan"') !== -1, fileName + ' harus punya Laporan');
    assert.ok(nav.indexOf('>Laporan</span>') !== -1, fileName + ' label menu harus Laporan');

    const laporanPos = nav.indexOf('data-module="laporan"');
    const usersPos = nav.indexOf('data-module="users"');
    assert.ok(laporanPos > nav.indexOf('data-module="opname"'), 'Laporan setelah Stock Opname');
    assert.ok(usersPos === -1 || laporanPos < usersPos, 'Laporan berada di grup Operasional sebelum Manajemen Pengguna');

    assert.match(html, /<section class="module" data-module-panel="laporan" hidden><\/section>/);
    assert.match(html, /<link rel="stylesheet" href="css\/laporan\.css\?v=20261205-final">/);
    assert.ok(html.indexOf('js/mod-laporan.js') < html.indexOf('js/laporan.js'), 'mod-laporan.js harus dimuat sebelum laporan.js');
    assert.match(html, /data-goto="laporan"/);
    assert.ok(html.indexOf("laporan.html?from=") === -1, 'tombol topbar tidak boleh pindah halaman penuh');
  });
});

test('laporan.html tetap kompatibel dan memakai CSS/filter baru', function () {
  const html = read('laporan.html');

  assert.ok(html.indexOf('<body data-theme="light" class="laporan-shell">') !== -1);
  assert.match(html, /<link rel="stylesheet" href="css\/laporan\.css\?v=20261205-final">/);
  assert.match(html, /<script src="js\/laporan\.js\?v=20261205-final"><\/script>/);
  assert.match(html, /class="laporan-filter__row laporan-filter__row--range"/);
  assert.match(html, /id="laporan-tgl-dari"/);
  assert.match(html, /id="laporan-tgl-sampai"/);
  assert.match(html, /class="laporan-filter__btn laporan-filter__btn--primary" id="laporan-preview-btn"/);
  assert.match(html, /id="laporan-preview-spinner"[^>]*hidden/);
  assert.match(html, /id="laporan-wa-btn"/);

  const ghostButtons = html.match(/class="laporan-filter__btn laporan-filter__btn--ghost"/g) || [];
  assert.ok(ghostButtons.length >= 4, 'semua tombol ghost harus memakai class dasar');
});

test('css/laporan.css memakai layout 2 kolom dan menyembunyikan spinner default', function () {
  const css = read(path.join('css', 'laporan.css'));

  assert.match(css, /\.laporan-filter__row--range\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
  assert.equal(css.indexOf('120px 1fr auto'), -1, 'grid 3 kolom lama tidak boleh tersisa');
  assert.match(css, /\.spinner\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
  assert.match(css, /\.laporan-tab\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
  assert.match(css, /@media \(max-width: 720px\)/);
});

test('laporan.js menyembunyikan BASO untuk non-supervisor dan mengelola spinner', function () {
  const source = read(path.join('js', 'laporan.js'));

  assert.match(source, /function canViewBaso\(\)/);
  assert.match(source, /\['SUPERVISOR', 'SPV', 'HOD'\]/);
  assert.match(source, /function syncBasoTabVisibility\(\)/);
  assert.match(source, /function setPreviewLoading\(loading\)/);
  assert.match(source, /spinner\.hidden = !loading/);
  assert.match(source, /WMS\.laporan\.init = function \(options\)/);
  assert.match(source, /classList\.contains\('laporan-shell'\)/);
});

test('core-router.js mendaftarkan laporan pada urutan modul', function () {
  const source = read(path.join('js', 'core-router.js'));
  const match = source.match(/var MODULE_ORDER = \[([^\]]+)\];/);

  assert.ok(match, 'MODULE_ORDER harus ada');
  assert.ok(match[1].indexOf("'laporan'") !== -1, 'laporan harus ada di MODULE_ORDER');
});
