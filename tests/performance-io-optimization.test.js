'use strict';

/**
 * Unit test optimasi I/O Tahap 1.
 *
 * Fokus:
 * 1. Cache konten per-request pada readSheetRecords_ + invalidasi otomatis.
 * 2. Eliminasi query N+1 pada dashboard HR (Outbound_Log sekali per gudang).
 * 3. Penulisan batch pada refreshMasterHpp_ (bukan 18 setValue per SKU).
 * 4. Penulisan batch layer pada initOpeningHpp_.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildHarness, addSheet } = require('./gas-harness');

const MASTER_HPP_HEADERS = [
  'Entitas', 'Kode_SKU', 'Nama_Barang', 'Kategori', 'Satuan',
  'Harga_HPP_FIFO', 'Harga_HPP_Rata2', 'Harga_HPP_Override',
  'Pakai_Override', 'Harga_HPP_Aktif', 'Qty_Layer_Aktif',
  'Qty_Layer_Karantina', 'Nilai_Persediaan', 'Metode', 'Sumber',
  'Status', 'Berlaku_Mulai', 'Updated_At', 'Updated_By', 'Catatan'
];

const HPP_LAYER_HEADERS = [
  'ID_Layer', 'Layer_Key', 'Entitas', 'Kode_SKU', 'Tanggal_Masuk',
  'Referensi_ID', 'Jenis_Sumber', 'Status_Stok', 'Qty_Masuk', 'Qty_Sisa',
  'Harga_HPP', 'Nilai_Sisa', 'Updated_At'
];

const STOCK_HEADERS = [
  'ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak',
  'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
];

/**
 * Instrumentasi jumlah pembacaan display value pada satu sheet.
 *
 * @param {Object} sheet FakeSheet.
 * @return {Function} Getter jumlah pembacaan.
 */
function countDisplayReads(sheet) {
  let count = 0;
  const originalGetRange = sheet.getRange.bind(sheet);

  sheet.getRange = function () {
    const range = originalGetRange.apply(sheet, arguments);
    const originalDisplay = range.getDisplayValues.bind(range);

    range.getDisplayValues = function () {
      count++;
      return originalDisplay();
    };

    return range;
  };

  return function () { return count; };
}

/* --------------------------------------------------------------------------
 * 1. Cache per-request readSheetRecords_
 * ----------------------------------------------------------------------- */

test('readSheetRecords_ membaca tab yang sama sekali dalam satu request dan membaca ulang setelah tulis', function () {
  const harness = buildHarness({ files: ['Config.gs'] });
  const master = harness.spreadsheet('MASTER');
  const sheet = addSheet(master, 'Master_Barang', [
    ['Kode_SKU', 'Nama_Barang', 'Kategori'],
    ['SKU-1', 'Barang 1', 'GOODS'],
    ['SKU-2', 'Barang 2', 'GOODS']
  ]);
  const displayReads = countDisplayReads(sheet);

  const result = harness.run(`
    (function () {
      var ss = getMasterSpreadsheet_();
      var first = readSheetRecords_(ss, 'Master_Barang');
      var second = readSheetRecords_(ss, 'Master_Barang');
      var third = readSheetRecords_(ss, 'Master_Barang');
      var sameObject = (first === second && second === third);
      var firstReadRows = first.rows.length;
      updateRecordFields_(first, 2, { Nama_Barang: 'Barang 1 Baru' });
      var afterWrite = readSheetRecords_(ss, 'Master_Barang');
      return {
        sameObject: sameObject,
        firstReadRows: firstReadRows,
        freshName: afterWrite.rows[0].record.Nama_Barang,
        freshRows: afterWrite.rows.length
      };
    })()
  `);

  assert.equal(result.sameObject, true, 'tiga pembacaan dalam satu request harus memakai objek cache yang sama');
  assert.equal(result.firstReadRows, 2);
  assert.equal(result.freshRows, 2);
  assert.equal(result.freshName, 'Barang 1 Baru', 'setelah updateRecordFields_ pembacaan harus segar');
  assert.equal(displayReads(), 2, '1 baca awal + 1 baca ulang setelah invalidasi (bukan 3-4 kali)');
});

/* --------------------------------------------------------------------------
 * 2. Dashboard HR tanpa N+1
 * ----------------------------------------------------------------------- */

test('getHrCabangDashboard membaca Outbound_Log sekali per gudang untuk 30 outlet', function () {
  const harness = buildHarness({ files: ['HRService.gs'] });
  const master = harness.spreadsheet('MASTER');

  addSheet(master, 'Master_Barang', [['Kode_SKU', 'Nama_Barang'], ['100053', 'Barang HR']]);
  addSheet(master, 'Master_Outlet', [['ID_Outlet', 'Nama_Outlet_Resmi', 'Status_Aktif']]);

  const watchlist = addSheet(master, 'HR_Watchlist_Cabang', [
    ['ID_Watchlist', 'Nama_Outlet_Resmi', 'Nama_Normalized', 'Status_Monitoring', 'Target_Opening']
  ]);

  for (let i = 0; i < 30; i++) {
    watchlist.rows.push(['W-' + i, 'TOKO ' + i, 'toko ' + i, 'AKTIF', '']);
  }

  const readCounts = {};

  ['EPIC', 'GEA'].forEach(function (code) {
    const spreadsheet = harness.spreadsheet(code);
    const outbound = addSheet(spreadsheet, 'Outbound_Log', [
      ['ID_Outbound', 'Tanggal_Order', 'Tanggal_Dispatch', 'Tujuan_Customer', 'Kode_SKU', 'Status_Kirim']
    ]);

    for (let i = 0; i < 120; i++) {
      outbound.rows.push([
        'OUT-' + code + '-' + i, '2026-11-01', '2026-11-02',
        'TOKO ' + (i % 30), '100053', 'DISPATCHED'
      ]);
    }

    readCounts[code] = countDisplayReads(outbound);
  });

  const dashboard = harness.run('getHrCabangDashboard')({ params: {} });

  assert.equal(dashboard.branches.length, 30);
  assert.equal(dashboard.kpi.cabangSelesai, 30);
  assert.equal(readCounts.EPIC(), 1, 'Outbound_Log EPIC harus dibaca tepat 1 kali');
  assert.equal(readCounts.GEA(), 1, 'Outbound_Log GEA harus dibaca tepat 1 kali');
  assert.ok(
    readCounts.EPIC() + readCounts.GEA() < 30,
    'jumlah baca harus jauh di bawah jumlah outlet (bukan N+1)'
  );
});

/* --------------------------------------------------------------------------
 * 3. Batch write Master_HPP
 * ----------------------------------------------------------------------- */

test('refreshMasterHpp_ memperbarui 20 SKU dengan setValues batch, bukan 360 setValue', function () {
  const harness = buildHarness({ files: ['HppService.gs'] });
  const master = harness.spreadsheet('MASTER');

  addSheet(master, 'Master_Barang', [
    ['Kode_SKU', 'Nama_Barang', 'Kategori', 'Satuan']
  ]);

  const masterHpp = addSheet(master, 'Master_HPP', [MASTER_HPP_HEADERS.slice()]);
  const layerSheet = addSheet(harness.spreadsheet('EPIC'), 'HPP_Layer', [HPP_LAYER_HEADERS.slice()]);

  for (let i = 0; i < 20; i++) {
    const sku = 'SKU-' + i;
    master.getSheetByName('Master_Barang').rows.push([sku, 'Barang ' + i, 'GOODS', 'PCS']);
    masterHpp.rows.push([
      'EPIC', sku, 'Barang ' + i, 'GOODS', 'PCS',
      0, 0, 0, 'FALSE', 0, 0, 0, 0, 'FIFO', 'SYSTEM', 'AKTIF', '', '', '', ''
    ]);
    layerSheet.rows.push([
      'LYR-' + i, 'KEY-' + i, 'EPIC', sku, '2026-11-01', 'REF-' + i,
      'INBOUND', 'AKTIF', 10, 10, 1000, 10000, '2026-11-01'
    ]);
  }

  masterHpp.setValueCalls = [];
  masterHpp.setValuesCalls = [];

  const result = harness.run('refreshMasterHpp_')('EPIC', null, 'Tester');

  assert.equal(result.updated, 20);
  assert.equal(result.inserted, 0);
  assert.equal(masterHpp.setValueCalls.length, 0, 'tidak boleh ada setValue per kolom');
  assert.equal(masterHpp.setValuesCalls.length, 1, 'seluruh 20 baris ditulis dalam satu setValues');
  assert.ok(
    masterHpp.setValuesCalls.length < 20 * 18,
    'jumlah panggilan tulis harus jauh lebih kecil dari 20 x 18'
  );
});

/* --------------------------------------------------------------------------
 * 4. Batch append layer pada initOpeningHpp_
 * ----------------------------------------------------------------------- */

test('initOpeningHpp_ menulis seluruh layer baru dalam satu setValues', function () {
  const harness = buildHarness({ files: ['HppService.gs', 'AuthService.gs'] });
  const master = harness.spreadsheet('MASTER');

  addSheet(master, 'Master_Barang', [
    ['Kode_SKU', 'Nama_Barang', 'Kategori', 'Satuan']
  ]);

  const stock = addSheet(harness.spreadsheet('EPIC'), 'Stok_Gudang', [STOCK_HEADERS.slice()]);
  const layerSheet = addSheet(harness.spreadsheet('EPIC'), 'HPP_Layer', [HPP_LAYER_HEADERS.slice()]);

  for (let i = 0; i < 12; i++) {
    const sku = 'SKU-' + i;
    master.getSheetByName('Master_Barang').rows.push([sku, 'Barang ' + i, 'GOODS', 'PCS']);
    stock.rows.push(['EPIC', sku, 'Barang ' + i, 'RAK-1', 5, 0, '2026-11-01']);
  }

  layerSheet.setValueCalls = [];
  layerSheet.setValuesCalls = [];

  const result = harness.run('HppService.initOpening')({
    warehouse: 'EPIC',
    session: { role: 'SUPERVISOR', aksesGudang: 'EPIC', namaLengkap: 'Tester' }
  });

  assert.equal(result.created, 12);
  assert.equal(layerSheet.setValueCalls.length, 0, 'layer baru tidak boleh ditulis satu per satu');
  assert.equal(
    layerSheet.setValuesCalls.filter(function (call) { return !call.append; }).length,
    1,
    'seluruh layer baru harus ditulis dalam satu setValues'
  );
  assert.equal(layerSheet.getLastRow(), 13, '12 layer + header');
});
