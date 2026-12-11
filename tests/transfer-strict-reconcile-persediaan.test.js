'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildHarness, addSheet } = require('./gas-harness');

const STOCK_HEADERS = ['ID_Gudang', 'Kode_SKU', 'Nama_Barang', 'Lokasi_Rak', 'Stok_Aktif', 'Stok_Karantina', 'Last_Update'];
const KARTU_HEADERS = ['ID_Mutasi', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi', 'Saldo_Awal', 'Qty_Masuk', 'Qty_Keluar', 'Saldo_Akhir', 'PIC', 'Keterangan'];
const TRANSFER_HEADERS = ['ID_Transfer', 'Tanggal', 'Tipe', 'Gudang_Asal', 'Gudang_Tujuan', 'Kode_SKU', 'Nama_Barang', 'Qty', 'Status', 'Link_PDF'];
const HPP_LAYER_HEADERS = ['ID_Layer', 'Entitas', 'Kode_SKU', 'Tanggal_Masuk', 'Referensi_ID', 'Jenis_Sumber', 'Status_Stok', 'Qty_Masuk', 'Qty_Sisa', 'Harga_HPP', 'Nilai_Sisa', 'Created_At', 'Updated_At'];
const HPP_MUTASI_HEADERS = ['ID_Mutasi_HPP', 'Entitas', 'Tanggal', 'Kode_SKU', 'Referensi_ID', 'Jenis_Transaksi', 'Qty_Keluar', 'Harga_HPP', 'Total_Nilai', 'Layer_Sumber', 'PIC', 'Created_At'];
const MASTER_HPP_HEADERS = ['Entitas', 'Kode_SKU', 'Nama_Barang', 'Kategori', 'Satuan', 'Qty_Aktif', 'Qty_Karantina', 'Qty_Sisa', 'Harga_HPP_Aktif', 'Harga_HPP_Rata', 'Nilai_Sisa', 'Status', 'Last_Updated', 'Updated_By'];
const MASTER_BARANG_HEADERS = ['Kode_SKU', 'Nama_Barang', 'Kategori', 'Satuan', 'Status'];

function sheetRows(harness, warehouseCode, tab) {
  const sheet = harness.spreadsheet(warehouseCode).getSheetByName(tab);
  if (!sheet || sheet.rows.length === 0) return [];
  const headers = sheet.rows[0];
  return sheet.rows.slice(1).filter(function (row) {
    return row.some(function (value) { return String(value == null ? '' : value).trim() !== ''; });
  }).map(function (row) {
    const record = {};
    headers.forEach(function (header, index) { record[header] = row[index]; });
    return record;
  });
}

function stockRow(harness, warehouseCode, kodeSku) {
  return sheetRows(harness, warehouseCode, 'Stok_Gudang').find(function (row) {
    return String(row.Kode_SKU).trim().toUpperCase() === kodeSku.toUpperCase();
  }) || null;
}

function setupEntity(harness, code) {
  const ss = harness.spreadsheet(code);
  addSheet(ss, 'Stok_Gudang', [STOCK_HEADERS.slice()]);
  addSheet(ss, 'Kartu_Stok', [KARTU_HEADERS.slice()]);
  addSheet(ss, 'Transfer_Gudang', [TRANSFER_HEADERS.slice()]);
  addSheet(ss, 'HPP_Layer', [HPP_LAYER_HEADERS.slice()]);
  addSheet(ss, 'HPP_Mutasi', [HPP_MUTASI_HEADERS.slice()]);
  addSheet(ss, 'Inbound_Log', [['ID_Inbound', 'Tanggal', 'No_PO_SJ', 'Supplier', 'Kode_SKU', 'Nama_Barang', 'Qty_RCV', 'Qty_QC_Pass', 'Qty_Karantina', 'Status_Inbound', 'Link_PDF', 'Lokasi_Rak']]);
  addSheet(ss, 'Outbound_Log', [['ID_Outbound', 'Tanggal_Order', 'Tanggal_Pick', 'No_DO', 'Tujuan_Customer', 'Kode_SKU', 'Nama_Barang', 'Qty', 'Tanggal_Dispatch', 'Tgl_Target_Kirim', 'Tgl_Aktual_Tiba', 'Status_OTD', 'Status_Kirim', 'Link_PDF']]);
  addSheet(ss, 'Stock_Opname', [['ID_SO', 'Tanggal_SO', 'Kode_SKU', 'Nama_Barang', 'Stok_Sistem', 'Stok_Fisik', 'Selisih', 'Status_SO', 'Approved_By', 'Tgl_Adjustment', 'Catatan']]);
  return ss;
}

function transferCtx(source, target, qty) {
  return {
    params: {
      warehouse: source,
      targetWarehouse: target,
      kodeSku: 'SKU-1',
      qty: qty,
      pdfBase64: Buffer.from('%PDF-1.4 surat jalan').toString('base64'),
      pdfFileName: 'surat-jalan.pdf'
    },
    session: { idUser: 'USR-1', namaLengkap: 'Tester', role: 'SUPERVISOR', aksesGudang: 'ALL' }
  };
}

test('transfer ditolak bila stok aktif kurang meski total aktif+karantina cukup (GEA->EPIC dan EPIC->GEA)', function () {
  const harness = buildHarness({ files: ['Config.gs', 'InventoryService.gs', 'OutboundService.gs', 'HppService.gs', 'AuthService.gs'] });
  setupEntity(harness, 'EPIC');
  setupEntity(harness, 'GEA');

  harness.spreadsheet('GEA').getSheetByName('Stok_Gudang').rows.push(['GEA', 'SKU-1', 'Barang', 'R1', 2, 5, '2026-01-01']);
  harness.spreadsheet('EPIC').getSheetByName('Stok_Gudang').rows.push(['EPIC', 'SKU-1', 'Barang', 'R1', 1, 9, '2026-01-01']);

  let err1 = null;
  assert.throws(function () {
    harness.run('transferAntarGudang')(transferCtx('GEA', 'EPIC', 5));
  }, function (e) { err1 = e; return /Stok aktif tidak mencukupi untuk transfer/i.test(String(e && e.message)); });
  assert.match(String(err1 && err1.message), /release stok karantina melalui QC/i);

  let err2 = null;
  assert.throws(function () {
    harness.run('transferAntarGudang')(transferCtx('EPIC', 'GEA', 2));
  }, function (e) { err2 = e; return /Stok aktif tidak mencukupi untuk transfer/i.test(String(e && e.message)); });
  assert.match(String(err2 && err2.message), /release stok karantina melalui QC/i);

  assert.equal(Number(stockRow(harness, 'GEA', 'SKU-1').Stok_Aktif), 2);
  assert.equal(Number(stockRow(harness, 'GEA', 'SKU-1').Stok_Karantina), 5);
  assert.equal(Number(stockRow(harness, 'EPIC', 'SKU-1').Stok_Aktif), 1);
  assert.equal(Number(stockRow(harness, 'EPIC', 'SKU-1').Stok_Karantina), 9);
});

test('reconcileTransferAndHpp merapikan TRANSFER_OUT historis dan melengkapi HPP transfer yang tertinggal (GEA & EPIC)', function () {
  const harness = buildHarness({ files: ['Config.gs', 'InventoryService.gs', 'OutboundService.gs', 'HppService.gs', 'AuthService.gs'] });
  setupEntity(harness, 'EPIC');
  setupEntity(harness, 'GEA');
  const master = harness.spreadsheet('MASTER');
  addSheet(master, 'Master_Barang', [MASTER_BARANG_HEADERS.slice(), ['SKU-1', 'Barang', 'CAT', 'PCS', 'AKTIF']]);
  addSheet(master, 'Master_HPP', [MASTER_HPP_HEADERS.slice()]);

  // Baris TRANSFER_OUT historis (bug lama): qty keluar 7, tapi saldo aktif hanya turun 5 (5->0), porsi karantina 2.
  harness.spreadsheet('GEA').getSheetByName('Stok_Gudang').rows.push(['GEA', 'SKU-1', 'Barang', 'R1', 0, 1, '2026-01-02']);
  harness.spreadsheet('GEA').getSheetByName('Kartu_Stok').rows.push(['M1', '2026-01-02 08:00:00', 'SKU-1', 'TRX-001', 'TRANSFER_OUT', 5, 0, 7, 0, 'TEST', '']);
  harness.spreadsheet('GEA').getSheetByName('Transfer_Gudang').rows.push(['TRX-001', '2026-01-02 08:00:00', 'OUTBOUND', 'GEA', 'EPIC', 'SKU-1', 'Barang', 7, 'SELESAI', '']);
  // Tujuan menerima penuh sebagai aktif (sesuai perilaku lama)
  harness.spreadsheet('EPIC').getSheetByName('Stok_Gudang').rows.push(['EPIC', 'SKU-1', 'Barang', 'R1', 7, 0, '2026-01-02']);
  harness.spreadsheet('EPIC').getSheetByName('Kartu_Stok').rows.push(['M2', '2026-01-02 08:00:00', 'SKU-1', 'TRX-001', 'TRANSFER_IN', 0, 7, 0, 7, 'TEST', '']);
  harness.spreadsheet('EPIC').getSheetByName('Transfer_Gudang').rows.push(['TRX-001', '2026-01-02 08:00:00', 'INBOUND', 'GEA', 'EPIC', 'SKU-1', 'Barang', 7, 'SELESAI', '']);

  // HPP tertinggal: tidak ada HPP_Mutasi TRANSFER_OUT di GEA dan tidak ada HPP_Layer TRANSFER_IN di EPIC.
  // Layer sumber di GEA agar consume FIFO bisa membuat mutasi.
  harness.spreadsheet('GEA').getSheetByName('HPP_Layer').rows.push(['L1', 'GEA', 'SKU-1', '2026-01-01', 'IN-1', 'INBOUND', 'AKTIF', 10, 10, 1000, 10000, '2026-01-01', '2026-01-01']);

  const result = harness.run('reconcileTransferAndHpp')({ session: { role: 'SUPERVISOR', aksesGudang: 'ALL' }, params: { entitas: 'GEA' } });

  assert.ok(Number(result.kartuTransferAdjusted) >= 1);
  const geaKartu = sheetRows(harness, 'GEA', 'Kartu_Stok')[0];
  assert.equal(Number(geaKartu.Qty_Keluar), 5); // porsi aktif saja (5-0)
  assert.match(String(geaKartu.Keterangan || ''), /REKONSILIASI_TRANSFER/);
  assert.match(String(geaKartu.Keterangan || ''), /porsi karantina 2/);

  const geaMutasi = sheetRows(harness, 'GEA', 'HPP_Mutasi');
  const epicLayer = sheetRows(harness, 'EPIC', 'HPP_Layer');
  const hasOut = geaMutasi.some(function (r) { return String(r.Referensi_ID) === 'TRX-001' && String(r.Jenis_Transaksi).toUpperCase() === 'TRANSFER_OUT'; });
  const hasIn = epicLayer.some(function (r) { return String(r.Referensi_ID) === 'TRX-001' && String(r.Jenis_Sumber).toUpperCase() === 'TRANSFER_IN'; });
  assert.equal(hasOut, true);
  assert.equal(hasIn, true);
});

test('reportPersediaan_ menampilkan Stok_Aktif/Stok_Karantina terpisah dan selaras dengan kartu stok aktif', function () {
  const harness = buildHarness({ files: ['Config.gs', 'InventoryService.gs', 'OutboundService.gs', 'HppService.gs', 'AuthService.gs'] });
  setupEntity(harness, 'EPIC');
  setupEntity(harness, 'GEA');
  const master = harness.spreadsheet('MASTER');
  addSheet(master, 'Master_Barang', [MASTER_BARANG_HEADERS.slice(), ['SKU-1', 'Barang', 'CAT', 'PCS', 'AKTIF']]);
  addSheet(master, 'Master_HPP', [MASTER_HPP_HEADERS.slice(), ['EPIC', 'SKU-1', 'Barang', 'CAT', 'PCS', 8, 2, 10, 1000, 1000, 10000, 'AKTIF', '2026-01-01', 'SYS']]);
  addSheet(master, 'Master_Outlet', [['ID_Outlet', 'Nama_Outlet_Resmi', 'Status_Aktif']]);
  addSheet(master, 'Rekap_SO_Master', [['ID_Sesi_SO', 'Entitas', 'Jenis_SO', 'Periode_SO', 'Tanggal_SO', 'Total_SKU_Dihitung', 'Total_SKU_Sesuai', 'Total_SKU_Selisih', 'Total_Qty_Sistem', 'Total_Qty_Fisik', 'Total_Selisih_Plus', 'Total_Selisih_Minus', 'Akurasi_Persen', 'Status_Sesi', 'PIC_Hitung', 'Approved_By', 'Updated_At', 'Detail_JSON']]);

  // Stok gudang: aktif 8, karantina 2, total 10
  harness.spreadsheet('EPIC').getSheetByName('Stok_Gudang').rows.push(['EPIC', 'SKU-1', 'Barang', 'R1', 8, 2, '2026-01-02']);
  // Kartu stok aktif: saldo akhir 8 (selaras dengan Stok_Aktif). Ada karantina row (tidak mengubah saldo aktif).
  harness.spreadsheet('EPIC').getSheetByName('Kartu_Stok').rows.push(['M1', '2026-01-01 08:00:00', 'SKU-1', 'IN-1', 'INBOUND', 0, 8, 0, 8, 'SYS', '']);
  harness.spreadsheet('EPIC').getSheetByName('Kartu_Stok').rows.push(['M2', '2026-01-01 09:00:00', 'SKU-1', 'IN-1', 'KARANTINA', 8, 2, 0, 8, 'SYS', '']);

  // Kartu stok untuk memastikan saldo akhir aktif = 8
  const kartu = harness.run('getStockCard')({ warehouse: 'EPIC', session: { role: 'SUPERVISOR', aksesGudang: 'ALL' }, params: { kodeSku: 'SKU-1' } });
  assert.equal(Number(kartu.items[0].Saldo_Akhir), 8);

  const report = harness.run('getReportData')({ warehouse: 'EPIC', session: { role: 'SUPERVISOR', aksesGudang: 'ALL' }, params: { jenis: 'persediaan', entitas: 'EPIC', dari: '2026-01-01', sampai: '2026-01-31', kodeSku: 'SKU-1' } });
  const row = (report.items || [])[0];
  assert.ok(row);
  assert.equal(Number(row.Stok_Aktif), 8);
  assert.equal(Number(row.Stok_Karantina), 2);
  assert.equal(Number(row.Total_Stok_Gudang), 10);
  assert.equal(Number(row.Saldo_Akhir), 10);
  assert.equal(Number(row.Saldo_Akhir), Number(row.Stok_Aktif) + Number(row.Stok_Karantina));

  // Stok Aktif laporan cocok dengan saldo akhir kartu stok
  assert.equal(Number(row.Stok_Aktif), Number(kartu.items[0].Saldo_Akhir));
});
