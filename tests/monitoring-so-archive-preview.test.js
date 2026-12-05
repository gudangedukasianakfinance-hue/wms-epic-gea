'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildHarness, addSheet } = require('./gas-harness');

const REKAP_HEADERS = [
  'ID_Sesi_SO', 'Entitas', 'Jenis_SO', 'Periode_SO', 'Tanggal_SO',
  'Total_SKU_Dihitung', 'Total_SKU_Sesuai', 'Total_SKU_Selisih',
  'Total_Qty_Sistem', 'Total_Qty_Fisik', 'Total_Selisih_Plus',
  'Total_Selisih_Minus', 'Akurasi_Persen', 'Status_Sesi', 'PIC_Hitung',
  'Approved_By', 'Updated_At', 'Detail_JSON'
];

const STOCK_HEADERS = [
  'Entitas', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak',
  'Stok_Aktif', 'Stok_Karantina', 'Last_Update'
];

const OPNAME_HEADERS = [
  'ID_SO', 'Tanggal_SO', 'Kode_SKU', 'Nama_Barang', 'Stok_Sistem',
  'Stok_Fisik', 'Selisih', 'Status_SO', 'Approved_By', 'Tgl_Adjustment'
];

const REGISTRY_HEADERS = [
  'ID_Arsip', 'Entitas', 'Periode_YYYYMM', 'Nama_Bulan',
  'Spreadsheet_ID', 'Nama_File', 'Tanggal_Arsip', 'Dibuat_Oleh'
];

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadHarness() {
  return buildHarness({ files: ['Config.gs', 'InventoryService.gs', 'OpnameService.gs', 'ArchiveService.gs'] });
}

function setupRekapHarness() {
  const harness = loadHarness();
  const master = harness.spreadsheet('MASTER');

  // Tab rekap versi lama: sengaja hanya memiliki sebagian header kanonik.
  addSheet(master, 'Rekap_SO_Master', [['ID_Sesi_SO', 'Entitas', 'Jenis_SO', 'Tanggal_SO']]);

  const epic = harness.spreadsheet('EPIC');
  addSheet(epic, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['EPIC', 'SKU-A', 'Barang A', 'RAK-A', '10', '0', '2026-11-01 08:00:00']
  ]);
  addSheet(epic, 'Stock_Opname', [
    OPNAME_HEADERS,
    ['SO-M-20261101-001-001', '2026-11-01', 'SKU-A', 'Barang A', '10', '9', '-1', 'APPROVED', 'Supervisor', '2026-11-01 10:00:00']
  ]);

  const gea = harness.spreadsheet('GEA');
  addSheet(gea, 'Stok_Gudang', [
    STOCK_HEADERS,
    ['GEA', 'SKU-B', 'Barang B', 'RAK-B', '20', '0', '2026-11-02 08:00:00']
  ]);
  addSheet(gea, 'Stock_Opname', [
    OPNAME_HEADERS,
    ['SO-B-20261102-001-001', '2026-11-02', 'SKU-B', 'Barang B', '20', '18', '-2', 'PENDING_APPROVAL', '', '']
  ]);

  return { harness, master };
}

function addSpreadsheet(harness, id) {
  const Spreadsheet = harness.spreadsheet('MASTER').constructor;
  const spreadsheet = new Spreadsheet(id);
  harness.registry.spreadsheets[id] = spreadsheet;
  return spreadsheet;
}

function stubDriveFiles(harness, files) {
  harness.run('DriveApp').getFileById = function (id) {
    if (!files[id]) throw new Error('File tidak ditemukan: ' + id);
    return {
      getId: function () { return id; },
      getName: function () { return files[id]; }
    };
  };
}

function setupArchiveHarness() {
  const harness = loadHarness();
  const master = harness.spreadsheet('MASTER');
  const archiveId = 'archive-epic-202611';

  addSheet(master, 'Archive_Registry', [
    REGISTRY_HEADERS,
    ['ARSIP_202611_EPIC', 'EPIC', '202611', 'November', archiveId,
      'ARSIP_WMS_EPIC_202611_November', '2026-12-01 03:00:00', 'Sistem WMS']
  ]);

  const archive = addSpreadsheet(harness, archiveId);
  addSheet(archive, 'Stok_Gudang', [
    ['Kode_SKU', 'Nama_Barang', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'],
    ['SKU-A', 'Barang A', '10', '0', '2026-11-30 10:00:00'],
    ['SKU-B', 'Barang B', '5', '1', '2026-11-30 10:00:00']
  ]);

  const kartuRows = [['Tanggal', 'Kode_SKU', 'Jenis_Transaksi', 'Referensi_ID', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC']];
  for (let i = 1; i <= 305; i++) {
    kartuRows.push([
      '2026-11-' + String((i % 28) + 1).padStart(2, '0'),
      'SKU-A', 'INBOUND', 'REF-' + i, '1', '0', String(i), 'PIC'
    ]);
  }
  kartuRows.push(['2026-12-01', 'SKU-A', 'OUTBOUND', 'REF-DEC', '0', '1', '304', 'PIC']);
  addSheet(archive, 'Kartu_Stok', kartuRows);

  addSheet(archive, 'Outbound_Log', [
    ['Tanggal', 'Tanggal_Pick', 'Tanggal_Dispatch', 'No_DO', 'Kode_SKU', 'Qty'],
    ['2026-11-05', '', '', 'DO-NOV', 'SKU-A', '2'],
    ['', '2026-11-06', '', 'DO-PICK', 'SKU-A', '1'],
    ['2026-12-02', '', '', 'DO-DEC', 'SKU-A', '3']
  ]);

  addSheet(archive, 'Inbound_Log', [
    ['Tanggal', 'ID_Inbound', 'Kode_SKU', 'Qty_RCV'],
    ['2026-11-07', 'IN-NOV', 'SKU-A', '4'],
    ['2026-12-03', 'IN-DEC', 'SKU-A', '5']
  ]);

  const files = {};
  files[archiveId] = 'ARSIP_WMS_EPIC_202611_November';
  stubDriveFiles(harness, files);

  return { harness, master, archiveId, files };
}

test('resyncRekapSoMasterAll_ menyinkronkan EPIC & GEA di ScriptLock dan self-heal header', function () {
  const { harness, master } = setupRekapHarness();

  const result = plain(harness.run('resyncRekapSoMasterAll_')({ params: {} }));

  assert.equal(harness.registry.getScriptLockCalls, 1);
  assert.equal(harness.registry.tryLockCalls, 1);
  assert.equal(harness.registry.releaseLockCalls, 1);
  assert.equal(harness.registry.locked, false);
  assert.deepEqual(result.errors, []);
  assert.equal(result.EPIC.warehouse, 'EPIC');
  assert.equal(result.EPIC.sessions, 1);
  assert.equal(result.GEA.warehouse, 'GEA');
  assert.equal(result.GEA.sessions, 1);

  const rekap = master.getSheetByName('Rekap_SO_Master');
  const headerRow = rekap.rows[0].map(String);

  REKAP_HEADERS.forEach(function (header) {
    assert.ok(headerRow.indexOf(header) !== -1, 'header ' + header + ' harus tersedia setelah self-heal');
  });
  assert.deepEqual(headerRow.slice(0, 4), ['ID_Sesi_SO', 'Entitas', 'Jenis_SO', 'Tanggal_SO'],
    'urutan kolom lama tidak boleh berubah');
  assert.equal(rekap.getLastRow(), 3, 'header + satu sesi EPIC + satu sesi GEA');
});

test('archivePreview membaca Spreadsheet_ID resmi registry, menyaring periode, dan tanpa batas 300 baris', function () {
  const { harness, archiveId } = setupArchiveHarness();
  const preview = harness.run('archivePreview');

  const mutasi = preview({ params: { periode: '202611', entity: 'EPIC', jenis: 'mutasi' } });
  assert.equal(mutasi.tab, 'Kartu_Stok');
  assert.equal(mutasi.total, 305);
  assert.ok(mutasi.items.every(function (row) { return String(row.Tanggal).indexOf('2026-11') === 0; }));
  assert.deepEqual(plain(mutasi.sourceArchive), {
    spreadsheetId: archiveId,
    fileName: 'ARSIP_WMS_EPIC_202611_November'
  });

  const rekap = preview({ params: { periode: '202611', entity: 'EPIC', jenis: 'rekap-stok' } });
  assert.equal(rekap.tab, 'Stok_Gudang');
  assert.equal(rekap.total, 2);

  const outbound = preview({ params: { periode: '202611', entity: 'EPIC', jenis: 'outbound' } });
  assert.equal(outbound.total, 2);
  assert.deepEqual(plain(outbound.items.map(function (row) { return row.No_DO; })), ['DO-NOV', 'DO-PICK']);

  const inbound = preview({ params: { periode: '202611', entity: 'EPIC', jenis: 'inbound' } });
  assert.equal(inbound.total, 1);
  assert.equal(inbound.items[0].ID_Inbound, 'IN-NOV');

  // ID spreadsheet dari klien tidak dipakai; registry tetap sumber otoritatif.
  const spoofed = preview({
    params: { periode: '202611', entity: 'EPIC', jenis: 'rekap-stok', spreadsheetId: 'unregistered-id' }
  });
  assert.equal(spoofed.sourceArchive.spreadsheetId, archiveId);

  const baso = preview({ params: { periode: '202611', entity: 'EPIC', jenis: 'baso' } });
  assert.equal(baso.unsupportedArchiveType, true);
  assert.deepEqual(plain(baso.items), []);
});

test('archivePreview menolak periode yang tidak terdaftar dan archiveList menandai file hilang', function () {
  const { harness, archiveId, files } = setupArchiveHarness();
  const preview = harness.run('archivePreview');

  let error = null;
  try {
    preview({ params: { periode: '202612', entity: 'EPIC', jenis: 'mutasi' } });
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'periode tanpa registry harus ditolak');
  assert.match(String(error.message), /Archive_Registry/);

  const list = harness.run('archiveList')({ params: { entity: 'EPIC' } });
  assert.equal(list.archives.length, 1);
  assert.equal(list.archives[0].fileExists, true);

  delete files[archiveId];
  const missing = harness.run('archiveList')({ params: { entity: 'EPIC' } });
  assert.equal(missing.archives[0].fileExists, false);
});
