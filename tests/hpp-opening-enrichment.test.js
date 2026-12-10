"use strict";

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildHarness, addSheet } = require('./gas-harness');

const STOK_HEADERS = ['Kode_SKU','Nama_Barang','Lokasi_Rak','Stok_Aktif','Stok_Karantina','Last_Update'];
const MASTER_HEADERS = ['Kode_SKU','Nama_Barang','Kategori','Satuan','Status'];
const PENGAJUAN_HEADERS = ['ID_Pengajuan','No_Surat','Jenis_Pengajuan','Tanggal','Perihal','Pihak_Pertama_Nama','Pihak_Pertama_Jabatan','Pihak_Kedua_Nama','Pihak_Kedua_Jabatan','Kode_SKU','Nama_Barang','Qty','Harga_Satuan','Subtotal','Persen_DP','Durasi_Hari','Status_Pengajuan','Diajukan_Oleh','Approved_By'];
const HPP_LAYER_HEADERS = ['ID_Layer','Layer_Key','Entitas','Kode_SKU','Tanggal_Masuk','Referensi_ID','Jenis_Sumber','Status_Stok','Qty_Masuk','Qty_Sisa','Harga_HPP','Nilai_Sisa','Updated_At'];

function ctx(entitas) {
  return { warehouse: entitas, session: { role: 'SUPERVISOR', aksesGudang: entitas, namaLengkap: 'Tester' } };
}

test('initOpening enriches Nama_Barang/Kategori/Satuan from Master_Barang and uses approved procurement price', function () {
  const harness = buildHarness({ files: ['Config.gs', 'HppService.gs', 'AuthService.gs'] });
  addSheet(harness.spreadsheet('MASTER'), 'Master_Barang', [
    MASTER_HEADERS,
    ['SKU-A', 'Barang A', 'Minuman', 'Botol', 'AKTIF']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Stok_Gudang', [
    STOK_HEADERS,
    ['SKU-A', '', 'RAK-1', 10, 2, '2026-05-01']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Pengajuan_Order', [
    PENGAJUAN_HEADERS,
    ['PJ-1','001/EPIC-PR/WRH/V/2026','TANPA_KESEPAKATAN','2026-04-01','Perihal','A','Jab','B','Jab','SKU-A','Barang A',10,1500,15000,0,0,'APPROVED','User','HOD']
  ]);

  const result = harness.run('HppService.initOpening')(ctx('EPIC'));
  assert.equal(result.entitas, 'EPIC');
  assert.equal(result.created, 2); // AKTIF + KARANTINA

  const list = harness.run('HppService.list')(ctx('EPIC'));
  assert.equal(list.items.length, 1);
  const item = list.items[0];
  assert.equal(item.Kode_SKU, 'SKU-A');
  assert.equal(item.Nama_Barang, 'Barang A');
  assert.equal(item.Kategori, 'Minuman');
  assert.equal(item.Satuan, 'Botol');
  assert.equal(item.Harga_HPP_Aktif, 1500);
  assert.equal(item.Qty_Layer_Aktif, 10);
  assert.equal(item.Qty_Layer_Karantina, 2);
  assert.equal(item.Nilai_Persediaan, 18000);
});

test('initOpening updates zero-price opening layer when approved procurement price becomes available', function () {
  const harness = buildHarness({ files: ['Config.gs', 'HppService.gs', 'AuthService.gs'] });
  addSheet(harness.spreadsheet('MASTER'), 'Master_Barang', [
    MASTER_HEADERS,
    ['SKU-A', 'Barang A', 'Minuman', 'Botol', 'AKTIF']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Stok_Gudang', [
    STOK_HEADERS,
    ['SKU-A', 'Barang A', 'RAK-1', 5, 0, '2026-05-01']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Pengajuan_Order', [PENGAJUAN_HEADERS]);

  // first run: no price source => opening created with 0
  harness.run('HppService.initOpening')(ctx('EPIC'));
  let list = harness.run('HppService.list')(ctx('EPIC'));
  assert.equal(list.items[0].Harga_HPP_Aktif, 0);
  assert.equal(list.items[0].Status, 'PERLU_REVIEW');

  // add approved procurement price then rerun
  const po = harness.spreadsheet('EPIC').getSheetByName('Pengajuan_Order');
  po.appendRow(['PJ-2','002/EPIC-PR/WRH/V/2026','TANPA_KESEPAKATAN','2026-05-02','Perihal','A','Jab','B','Jab','SKU-A','Barang A',5,2000,10000,0,0,'APPROVED','User','HOD']);

  const rerun = harness.run('HppService.initOpening')(ctx('EPIC'));
  assert.equal(rerun.created, 0);
  assert.equal(rerun.updatedZeroLayers > 0, true);

  list = harness.run('HppService.list')(ctx('EPIC'));
  assert.equal(list.items[0].Nama_Barang, 'Barang A');
  assert.equal(list.items[0].Harga_HPP_Aktif, 2000);
  assert.equal(list.items[0].Nilai_Persediaan, 10000);
});

test('manual HPP_UPSERT override stays highest priority over auto procurement price', function () {
  const harness = buildHarness({ files: ['Config.gs', 'HppService.gs', 'AuthService.gs'] });
  addSheet(harness.spreadsheet('MASTER'), 'Master_Barang', [
    MASTER_HEADERS,
    ['SKU-A', 'Barang A', 'Minuman', 'Botol', 'AKTIF']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Stok_Gudang', [
    STOK_HEADERS,
    ['SKU-A', 'Barang A', 'RAK-1', 5, 0, '2026-05-01']
  ]);
  addSheet(harness.spreadsheet('EPIC'), 'Pengajuan_Order', [
    PENGAJUAN_HEADERS,
    ['PJ-1','001/EPIC-PR/WRH/V/2026','TANPA_KESEPAKATAN','2026-04-01','Perihal','A','Jab','B','Jab','SKU-A','Barang A',5,1500,7500,0,0,'APPROVED','User','HOD']
  ]);

  harness.run('HppService.initOpening')(ctx('EPIC'));
  let list = harness.run('HppService.list')(ctx('EPIC'));
  assert.equal(list.items[0].Harga_HPP_Aktif, 1500);

  // manual override
  harness.run('HppService.upsert')(Object.assign({}, ctx('EPIC'), { kodeSku: 'SKU-A', hargaHpp: 3000, pakaiOverride: true, updateOpeningLayer: true }));
  list = harness.run('HppService.list')(ctx('EPIC'));
  assert.equal(list.items[0].Harga_HPP_Aktif, 3000);
  assert.equal(list.items[0].Harga_HPP_Override, 3000);
  assert.equal(list.items[0].Pakai_Override, true);
  assert.equal(list.items[0].Nama_Barang, 'Barang A');

  // rerun opening should not override manual override
  harness.run('HppService.initOpening')(ctx('EPIC'));
  list = harness.run('HppService.list')(ctx('EPIC'));
  assert.equal(list.items[0].Harga_HPP_Aktif, 3000);
  assert.equal(list.items[0].Pakai_Override, true);
});
