'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function loadLaporan() {
  const source = fs.readFileSync(path.join(ROOT, 'js', 'laporan.js'), 'utf8');
  const sandbox = {
    console: { log: function () {}, error: function () {}, warn: function () {} },
    localStorage: {
      getItem: function () { return null; },
      setItem: function () {},
      removeItem: function () {}
    },
    sessionStorage: {
      getItem: function () { return null; },
      setItem: function () {},
      removeItem: function () {}
    },
    location: { search: '' },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    URLSearchParams: URLSearchParams
  };

  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/laporan.js' });

  return sandbox.WMS.laporan;
}

function detailJson(items) {
  return JSON.stringify(items);
}

test('BASO mengambil dan mem-parsing Detail_JSON historis dari SO_DASHBOARD_SUMMARY', function () {
  const laporan = loadLaporan();
  const jenis = laporan._test.jenisLaporan.baso;

  assert.equal(jenis.route, 'SO_DASHBOARD_SUMMARY');

  const rows = [
    {
      ID_Sesi_SO: 'SO-M-20260115-001',
      Entitas: 'EPIC',
      Tanggal_SO: '2026-01-15',
      Status_Sesi: 'APPROVED',
      Detail_JSON: detailJson([
        {
          idSo: 'SO-M-20260115-001-01',
          kodeSku: 'SKU-A',
          namaBarang: 'Barang A',
          stokSistem: 12,
          stokFisik: 10,
          selisih: -2,
          status: 'APPROVED'
        },
        {
          idSo: 'SO-M-20260115-001-02',
          kodeSku: 'SKU-B',
          namaBarang: 'Barang B',
          stokSistem: 5,
          stokFisik: 5,
          selisih: 0,
          status: 'APPROVED'
        }
      ])
    },
    {
      ID_Sesi_SO: 'SO-B-20251201-001',
      Entitas: 'EPIC',
      Status_Sesi: 'REJECTED',
      Detail_JSON: detailJson([
        {
          idSo: 'SO-B-20251201-001-01',
          kodeSku: 'SKU-C',
          namaBarang: 'Barang C',
          stokSistem: 3,
          stokFisik: 7,
          selisih: 4,
          status: 'REJECTED'
        }
      ])
    },
    {
      ID_Sesi_SO: 'SO-M-20260115-002',
      Entitas: 'GEA',
      Tanggal_SO: '2026-01-15',
      Status_Sesi: 'APPROVED',
      Detail_JSON: detailJson([
        {
          idSo: 'SO-M-20260115-002-01',
          kodeSku: 'SKU-GEA',
          namaBarang: 'Barang GEA',
          stokSistem: 9,
          stokFisik: 8,
          selisih: -1,
          status: 'APPROVED'
        }
      ])
    },
    {
      ID_Sesi_SO: 'SO-M-20260120-003',
      Entitas: 'EPIC',
      Tanggal_SO: '2026-01-20',
      Status_Sesi: 'APPROVED',
      Detail_JSON: '{bukan-json-valid'
    }
  ];

  const items = laporan.buildBasoItems(rows, 'EPIC');

  assert.equal(items.length, 3, 'hanya detail EPIC valid yang diurai');
  assert.equal(items.some(function (item) { return item.Kode_SKU === 'SKU-GEA'; }), false);

  const approved = items.find(function (item) { return item.ID_SO === 'SO-M-20260115-001-01'; });
  assert.ok(approved);
  assert.equal(approved.Tanggal_SO, '2026-01-15');
  assert.equal(approved.Nama_Barang, 'Barang A');
  assert.equal(approved.Stok_Sistem, 12);
  assert.equal(approved.Stok_Fisik, 10);
  assert.equal(approved.Selisih, -2);
  assert.equal(approved.Status_SO, 'APPROVED');

  const rejected = items.find(function (item) { return item.Kode_SKU === 'SKU-C'; });
  assert.ok(rejected);
  assert.equal(rejected.Status_SO, 'REJECTED', 'riwayat REJECTED tetap tampil');
  assert.equal(rejected.Selisih, 4);
  assert.equal(rejected.Tanggal_SO, '2025-12-01', 'tanggal diturunkan dari ID sesi bila kolom kosong');

  assert.equal(items[0].Tanggal_SO, '2026-01-15', 'data terbaru diurutkan lebih dulu');
});

test('CSV laporan berisi BOM UTF-8, header, baris valid, dan escaping Excel', function () {
  const laporan = loadLaporan();
  const columns = laporan._test.jenisLaporan.baso.kolom;
  const items = [
    {
      ID_SO: 'SO-M-20260115-001-01',
      Tanggal_SO: '2026-01-15',
      Kode_SKU: 'SKU-A',
      Nama_Barang: 'Barang, "Spesial"',
      Stok_Sistem: 12,
      Stok_Fisik: 10,
      Selisih: -2,
      Status_SO: 'APPROVED'
    },
    {
      ID_SO: 'SO-M-20260115-001-02',
      Tanggal_SO: '2026-01-15',
      Kode_SKU: 'SKU-B',
      Nama_Barang: 'Barang B',
      Stok_Sistem: 5,
      Stok_Fisik: 5,
      Selisih: 0,
      Status_SO: 'APPROVED'
    }
  ];

  const csv = laporan.buildCsvContent(items, columns);

  assert.equal(csv.charCodeAt(0), 0xFEFF, 'CSV diawali UTF-8 BOM');
  assert.ok(csv.indexOf('\uFEFF') === 0, 'BOM berada di posisi pertama');

  const lines = csv.slice(1).replace(/\r\n$/, '').split('\r\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], 'ID SO,Tanggal SO,Kode SKU,Nama Barang,Stok Sistem,Stok Fisik,Selisih,Status');
  assert.equal(lines[1], 'SO-M-20260115-001-01,2026-01-15,SKU-A,"Barang, ""Spesial""",12,10,-2,APPROVED');
  assert.equal(lines[2], 'SO-M-20260115-001-02,2026-01-15,SKU-B,Barang B,5,5,0,APPROVED');
});

test('cache-buster core-router.js sama di halaman operasional dan laporan', function () {
  const pages = ['cv-epic.html', 'pt-gea.html', 'laporan.html', 'dashboard-so.html'];

  function htmlOf(fileName) {
    return fs.readFileSync(path.join(ROOT, fileName), 'utf8');
  }

  function versionOf(fileName) {
    const match = htmlOf(fileName).match(/js\/core-router\.js\?v=([^"'&<>\s]+)/);
    assert.ok(match, 'core-router.js dengan cache-buster harus ada di ' + fileName);
    return match[1];
  }

  const epic = versionOf('cv-epic.html');
  const gea = versionOf('pt-gea.html');
  const laporan = versionOf('laporan.html');
  const dashboardSo = versionOf('dashboard-so.html');

  assert.equal(epic, '20261205-final');
  assert.equal(gea, epic);
  assert.equal(laporan, epic);
  assert.equal(dashboardSo, epic);

  pages.forEach(function (fileName) {
    const versions = htmlOf(fileName).match(/\?v=([^"'&<>\s]+)/g) || [];
    assert.ok(versions.length > 0, 'halaman ' + fileName + ' harus memakai cache-buster');
    versions.forEach(function (token) {
      assert.equal(token, '?v=20261205-final', 'cache-buster lama ditemukan di ' + fileName + ': ' + token);
    });
  });
});
