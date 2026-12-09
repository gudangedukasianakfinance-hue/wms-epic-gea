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

function makeDoc(overrides) {
  const base = {
    noSurat: '007/GEA-PR/WRH/V/2026',
    jenisPengajuan: 'TANPA_KESEPAKATAN',
    tanggal: '2026-05-10',
    perihal: 'Pembelian ATK Gudang',
    pihakPertamaNama: 'PT. GUDANG EDUKASI ANAK',
    pihakPertamaJabatan: 'Product & Distribution Supervisor',
    pihakKeduaNama: 'PT Supplier Jaya',
    pihakKeduaJabatan: '-',
    statusPengajuan: 'APPROVED',
    diajukanOleh: 'Budi',
    approvedBy: 'Ani',
    persenDp: 50,
    durasiHari: 21,
    items: [
      { kodeSku: 'SKU-1', namaBarang: 'Kertas A4', qty: 10, hargaSatuan: 1500000, subtotal: 15000000 },
      { kodeSku: 'SKU-2', namaBarang: 'Tinta Printer', qty: 2, hargaSatuan: 750000, subtotal: 1500000 }
    ]
  };
  return Object.assign(base, overrides || {});
}

function loadProcurement() {
  const source = read(path.join('js', 'mod-procurement.js'));
  let registered = null;
  let modalOpts = null;
  const opened = [];
  const copied = [];
  const storage = {};

  const sandbox = {
    console: { log() {}, error() {}, warn() {} },
    setTimeout,
    clearTimeout,
    URL,
    location: { href: 'http://localhost/pt-gea.html' },
    localStorage: {
      getItem(key) { return Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : null; },
      setItem(key, value) { storage[key] = String(value); },
      removeItem(key) { delete storage[key]; }
    },
    navigator: {
      clipboard: {
        writeText(text) { copied.push(String(text)); return Promise.resolve(); }
      }
    },
    open(url, target, features) { opened.push({ url: String(url), target, features }); }
  };
  sandbox.window = sandbox;
  sandbox.WMS = {
    warehouseCode: 'GEA',
    registerModule(definition) { registered = definition; return definition; },
    auth: {
      getSession() { return { user: { namaLengkap: 'Tester' } }; },
      getRole() { return 'SUPERVISOR'; },
      isSupervisor() { return true; }
    },
    api: {
      request(action) {
        if (action === 'PROCUREMENT_LIST') {
          return Promise.resolve({ items: [makeDoc()], total: 1 });
        }
        return Promise.resolve({});
      },
      isAuthError() { return false; }
    },
    ui: {
      ICONS: { refresh: 'R', alert: 'A' },
      currentMonthWita() { return '2026-05-01'; },
      esc(value) { return String(value == null ? '' : value); },
      num(value) { return Number(value) || 0; },
      formatNumber(value) { return String(Math.round(Number(value) || 0)); },
      formatQty(value) { return String(value || 0); },
      formatDate(value) { return String(value || ''); },
      skuLabel() { return ''; },
      toast() {},
      openModal(opts) { modalOpts = opts; },
      searchField(id, placeholder) { return '<input id="' + id + '" placeholder="' + placeholder + '">'; },
      monthOptionsHtml() { return ''; },
      filterByMonth(items) { return items; },
      filterTable() { return {}; },
      tableLoadingRow() { return 'LOADING'; },
      tableEmptyRow(colspan, message) { return 'EMPTY colspan=' + colspan + ':' + message; },
      tableErrorRow() { return 'ERROR'; },
      emptyState(title) { return title; },
      cellStack(primary, secondary) { return String(primary || '') + (secondary ? '<small>' + secondary + '</small>' : ''); },
      badge(value) { return String(value || ''); },
      paginate(items, page, pageSize) {
        const list = Array.isArray(items) ? items : [];
        const size = Number(pageSize) || 25;
        return { items: list, total: list.length, page: 1, pageSize: size, totalPages: 1, start: list.length ? 1 : 0, end: list.length };
      },
      renderPagination() {},
      bindPagination() {},
      bindRetry() {}
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'js/mod-procurement.js' });

  return {
    getRegistered() { return registered; },
    getModalOpts() { return modalOpts; },
    opened,
    copied,
    storage,
    proc: () => sandbox.WMS.procurement
  };
}

function makeFakeElement(value) {
  return {
    value: value || '',
    textContent: '',
    hidden: false,
    handlers: {},
    addEventListener(type, fn) { this.handlers[type] = fn; }
  };
}

test('mod-procurement mengekspos builder WhatsApp dan PDF untuk pengujian', function () {
  const loaded = loadProcurement();
  assert.ok(loaded.getRegistered(), 'registerModule harus dipanggil');
  assert.equal(loaded.getRegistered().id, 'procurement');
  const proc = loaded.proc();
  assert.ok(proc, 'WMS.procurement harus diekspos');
  assert.equal(typeof proc._test.buildWhatsAppTextProcurement, 'function');
  assert.equal(typeof proc._test.buildPrintHtml, 'function');
  assert.equal(proc._test.normalizeWhatsAppPhone('081234567890'), '6281234567890');
});

test('buildPrintHtml hidePrice Format A hanya merender No, Kode SKU, Nama Barang, Qty', function () {
  const loaded = loadProcurement();
  const build = loaded.proc()._test.buildPrintHtml;
  const doc = makeDoc();

  const withPrice = build(doc);
  assert.match(withPrice, /Harga Satuan/);
  assert.match(withPrice, /Rp 1500000/);

  const html = build(doc, { hidePrice: true });
  assert.match(html, /\(Tanpa Harga\)/);
  assert.match(html, /No<\/th>/);
  assert.match(html, /Kode SKU/);
  assert.match(html, /Nama Barang/);
  assert.match(html, /Qty<\/th>/);
  assert.match(html, /Kertas A4/);
  assert.match(html, /Total Qty/);
  assert.ok(!/Harga Satuan/.test(html), 'kolom Harga Satuan tidak boleh tampil');
  assert.ok(!/Subtotal/.test(html), 'kolom Subtotal tidak boleh tampil');
  assert.ok(!/1500000/.test(html), 'nominal harga satuan tidak boleh bocor');
  assert.ok(!/15000000/.test(html), 'nominal subtotal tidak boleh bocor');
});

test('buildPrintHtml hidePrice Format B menyembunyikan harga, DP, dan sisa pembayaran', function () {
  const loaded = loadProcurement();
  const build = loaded.proc()._test.buildPrintHtml;
  const doc = makeDoc({ jenisPengajuan: 'DENGAN_KESEPAKATAN', pihakKeduaJabatan: 'PT Supplier Jaya' });

  const withPrice = build(doc);
  assert.match(withPrice, /Harga Satuan/);
  assert.match(withPrice, /Sisa Pembayaran/);

  const html = build(doc, { hidePrice: true });
  assert.match(html, /\(Tanpa Harga\)/);
  assert.match(html, /Nama Barang/);
  assert.match(html, /Kertas A4/);
  assert.match(html, /Total Qty/);
  assert.ok(!/Harga Satuan/.test(html));
  assert.ok(!/Subtotal/.test(html));
  assert.ok(!/Sisa Pembayaran/.test(html));
  assert.ok(!/DP \(/.test(html), 'baris DP tidak boleh tampil');
  assert.ok(!/1500000/.test(html), 'nominal harga/DP tidak boleh bocor pada tabel');
  assert.ok(!/16500000/.test(html), 'total harga tidak boleh bocor');
  assert.ok(!/Nilai kesepakatan seluruh pesanan adalah/.test(html), 'Pasal 2 nominal harus dinetralkan');
  assert.match(html, /tidak dicantumkan dalam salinan tanpa harga ini/);
});

test('buildWhatsAppTextProcurement memuat nomor surat, perihal, supplier, nama barang, dan qty tanpa harga', function () {
  const loaded = loadProcurement();
  const build = loaded.proc()._test.buildWhatsAppTextProcurement;
  const text = build(makeDoc());

  assert.match(text, /\*PENGAJUAN ORDER \/ PO — PT GEA\*/);
  assert.match(text, /Nomor Surat: 007\/GEA-PR\/WRH\/V\/2026/);
  assert.match(text, /Perihal: Pembelian ATK Gudang/);
  assert.match(text, /Supplier: PT Supplier Jaya/);
  assert.match(text, /Kertas A4 \(SKU-1\) — Qty: 10 unit/);
  assert.match(text, /Tinta Printer \(SKU-2\) — Qty: 2 unit/);
  assert.match(text, /Total Qty: 12 unit/);
  assert.ok(!/Rp/.test(text), 'teks WA tidak boleh memuat nominal rupiah');
  assert.ok(!/1500000/.test(text));
  assert.ok(!/Harga Satuan/.test(text));
  assert.ok(!/Subtotal/.test(text));
});

test('modal WhatsApp pengajuan membuka pratinjau dan mengirim ke wa.me dengan nomor ternormalisasi', async function () {
  const loaded = loadProcurement();
  const proc = loaded.proc();
  const doc = makeDoc();

  proc._test.openWhatsAppModal(doc);
  const opts = loaded.getModalOpts();
  assert.ok(opts, 'ui.openModal harus dipanggil');
  assert.match(opts.body, /id="procurement-wa-phone"/);
  assert.match(opts.body, /id="procurement-wa-text" rows="13"/);
  assert.match(opts.body, /Kertas A4/);
  assert.match(opts.footer, /PDF Tanpa Harga|Unduh \/ Cetak PDF \(Tanpa Harga\)/);
  assert.match(opts.footer, /Salin Teks/);
  assert.match(opts.footer, /Buka &amp; Kirim via WhatsApp/);

  const message = proc._test.buildWhatsAppTextProcurement(doc);
  const textEl = makeFakeElement(message);
  const phoneEl = makeFakeElement('081234567890');
  const counterEl = makeFakeElement();
  const pdfBtn = makeFakeElement();
  const copyBtn = makeFakeElement();
  const sendBtn = makeFakeElement();
  const modal = {
    querySelector(selector) {
      if (selector === '#procurement-wa-text') return textEl;
      if (selector === '#procurement-wa-phone') return phoneEl;
      if (selector === '#procurement-wa-char-count') return counterEl;
      if (selector === '[data-pdf-noprice-wa]') return pdfBtn;
      if (selector === '[data-copy-wa]') return copyBtn;
      if (selector === '[data-send-wa]') return sendBtn;
      return null;
    }
  };

  opts.onMount(modal, function () {});
  assert.equal(typeof sendBtn.handlers.click, 'function');
  sendBtn.handlers.click();
  assert.equal(loaded.opened.length, 1);
  assert.match(loaded.opened[0].url, /^https:\/\/wa\.me\/6281234567890\?text=/);
  assert.equal(loaded.opened[0].target, '_blank');
  const decoded = decodeURIComponent(loaded.opened[0].url.split('?text=')[1]);
  assert.match(decoded, /007\/GEA-PR\/WRH\/V\/2026/);
  assert.ok(!/1500000/.test(decoded));
  assert.equal(loaded.storage['wms.procurement.wa.phone.v1'], '6281234567890');

  assert.equal(typeof copyBtn.handlers.click, 'function');
  copyBtn.handlers.click();
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(loaded.copied.some(function (value) { return value.indexOf('Kertas A4') !== -1; }));
});

test('tabel Daftar Pengajuan hanya merender 5 kolom sementara Detail/WA tetap memuat No. Dokumen, Jenis, dan Total Qty', async function () {
  const loaded = loadProcurement();
  const definition = loaded.getRegistered();
  const elements = new Map();

  function elementFor(selector) {
    if (!elements.has(selector)) {
      elements.set(selector, {
        innerHTML: '',
        textContent: '',
        value: '',
        options: [],
        hidden: false,
        addEventListener() {}
      });
    }
    return elements.get(selector);
  }

  const panel = {
    innerHTML: '',
    querySelector(selector) { return elementFor(selector); },
    querySelectorAll() { return []; }
  };

  // Pencarian tetap bisa menemukan dokumen berdasarkan nomor surat,
  // meskipun kolom NO. DOKUMEN tidak lagi tampil di tabel.
  elementFor('#procurement-search').value = '007/GEA-PR';

  await definition.mount(panel);

  const headMatch = panel.innerHTML.match(/<thead><tr>([\s\S]*?)<\/tr><\/thead>/);
  assert.ok(headMatch, 'header tabel daftar pengajuan harus ada');
  const headerCells = headMatch[1].match(/<th[\s>]/g) || [];
  assert.equal(headerCells.length, 5, 'tabel daftar hanya boleh memiliki 5 kolom');
  assert.match(headMatch[1], /Tanggal/);
  assert.match(headMatch[1], /Perihal/);
  assert.match(headMatch[1], /Supplier \/ Vendor/);
  assert.match(headMatch[1], /Status/);
  assert.match(headMatch[1], /Aksi/);
  assert.ok(!/No\. Dokumen/.test(headMatch[1]), 'kolom NO. DOKUMEN harus tersembunyi dari header tabel');
  assert.ok(!/Total Qty/.test(headMatch[1]), 'kolom TOTAL QTY harus tersembunyi dari header tabel');
  assert.ok(!/>Jenis</.test(headMatch[1]), 'kolom JENIS harus tersembunyi dari header tabel');

  const bodyHtml = elementFor('#procurement-body').innerHTML;
  const rowMatch = bodyHtml.match(/<tr data-row[^>]*>([\s\S]*?)<\/tr>/);
  assert.ok(rowMatch, 'baris dokumen harus ter-render (termasuk saat dicari berdasarkan nomor surat)');
  const cells = rowMatch[1].match(/<td[\s>]/g) || [];
  assert.equal(cells.length, 5, 'baris dokumen hanya boleh memiliki 5 sel');
  assert.match(rowMatch[1], /Pembelian ATK Gudang/);
  assert.match(rowMatch[1], /PT Supplier Jaya/);
  assert.match(rowMatch[1], /APPROVED/);
  assert.match(rowMatch[1], /data-detail=/);
  assert.match(rowMatch[1], /Cetak \/ Simpan PDF/);
  assert.match(rowMatch[1], /PDF Tanpa Harga/);
  assert.match(rowMatch[1], /Kirim via WhatsApp/);
  assert.ok(rowMatch[0].indexOf('data-search="') !== -1, 'atribut data-search harus tetap ada untuk pencarian');

  // Informasi lengkap tetap tersedia pada jalur Detail/cetak dan WhatsApp.
  const proc = loaded.proc();
  const waText = proc._test.buildWhatsAppTextProcurement(makeDoc());
  assert.match(waText, /Nomor Surat: 007\/GEA-PR\/WRH\/V\/2026/);
  assert.match(waText, /Jenis: Pengajuan Internal/);
  assert.match(waText, /Total Qty: 12 unit/);
  const printHtml = proc._test.buildPrintHtml(makeDoc());
  assert.match(printHtml, /Nomor Dokumen:/);
});
