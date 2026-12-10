/**
 * UserService.gs
 * ---------------------------------------------------------------------------
 * Modul 5 — Manajemen Pengguna (khusus SUPERVISOR).
 *
 * Seluruh operasi membaca/menulis tab Daftar_Pengguna pada DB_MASTER.
 * Kolom PIN_Hash tidak pernah dikembalikan ke client. Response pengguna selalu
 * melewati toPublicUser_() yang hanya mengambil field aman secara eksplisit,
 * sehingga penambahan kolom sensitif baru pada sheet tidak otomatis bocor.
 */

const USER_CONFIG = {
  ID_PREFIX: 'USR-',
  ID_PATTERN: /^USR-(\d+)$/i,
  USERNAME_PATTERN: /^[a-z0-9][a-z0-9._-]*$/,
  USERNAME_MAX_LENGTH: 50,
  NAMA_MAX_LENGTH: 100,
  PIN_HASH_PATTERN: /^[a-fA-F0-9]{64}$/,
  ROLES: ['STAFF', 'SUPERVISOR', 'HOD', 'FINANCE'],
  WAREHOUSE_ACCESS: ['EPIC', 'GEA', 'ALL'],
  STATUSES: ['AKTIF', 'NONAKTIF']
};

const USER_SHEET_COLUMNS = [
  'ID_User',
  'Username',
  'Nama_Lengkap',
  'PIN_Hash',
  'Role',
  'Akses_Gudang',
  'Status_Aktif',
  'Last_Login'
];

const USER_PUBLIC_COLUMNS = [
  'ID_User',
  'Username',
  'Nama_Lengkap',
  'Role',
  'Akses_Gudang',
  'Status_Aktif',
  'Last_Login'
];

/**
 * Daftar seluruh pengguna tanpa kolom PIN_Hash.
 *
 * @param {Object} ctx Context router (tidak digunakan, disediakan untuk API seragam).
 * @return {{items: Array<Object>, total: number}}
 */
function getUsersList(ctx) {
  const records = getUserSheetRecords_();
  assertUserColumns_(records, USER_PUBLIC_COLUMNS);

  const items = records.rows.map(function (row) {
    return toPublicUser_(row.record);
  });

  return {
    items: items,
    total: items.length
  };
}

/**
 * Membuat pengguna baru pada tab Daftar_Pengguna.
 *
 * Validasi:
 *  - username unik (case-insensitive), huruf kecil, tanpa spasi
 *  - namaLengkap wajib diisi
 *  - pinHash harus SHA-256 (64 karakter heksadesimal)
 *  - role STAFF atau SUPERVISOR
 *  - aksesGudang EPIC, GEA, atau ALL
 *  - Status_Aktif selalu AKTIF untuk pengguna baru
 *
 * @param {Object} ctx Context router.
 * @return {{user: Object}} Pengguna baru tanpa PIN_Hash.
 */
function createUser(ctx) {
  const username = validateUsername_(getRequiredParam_(ctx, 'username'));
  const namaLengkap = validateNamaLengkap_(getRequiredParam_(ctx, 'namaLengkap'));
  const pinHash = validatePinHash_(getRequiredParam_(ctx, 'pinHash'));
  const role = validateRole_(getRequiredParam_(ctx, 'role'));
  const aksesGudang = validateAksesGudang_(getRequiredParam_(ctx, 'aksesGudang'));

  const lock = LockService.getScriptLock();

  try {
    if (!lock.tryLock(15000)) {
      throw createAppError(409, 'Penyimpanan pengguna lain sedang diproses. Coba lagi beberapa saat.');
    }

    const records = getUserSheetRecords_();
    assertUserColumns_(records, USER_SHEET_COLUMNS);

    const duplicate = records.rows.find(function (row) {
      return normalizeText_(row.record.Username).toLowerCase() === username;
    });

    if (duplicate) {
      throw createAppError(400, 'Username "' + username + '" sudah digunakan. Gunakan username lain.');
    }

    const idUser = generateUserId_(records);
    const record = {
      ID_User: idUser,
      Username: username,
      Nama_Lengkap: namaLengkap,
      PIN_Hash: pinHash,
      Role: role,
      Akses_Gudang: aksesGudang,
      Status_Aktif: 'AKTIF',
      Last_Login: ''
    };

    appendRecordToRecords_(records, record);

    return {
      user: toPublicUser_(record)
    };
  } finally {
    try { if (lock.hasLock()) lock.releaseLock(); } catch (error) {}
  }
}

/**
 * Memperbarui data pengguna. Hanya field yang dikirim (tidak kosong) yang
 * diubah. PIN_Hash hanya diperbarui jika pinHash baru dikirim, sehingga
 * endpoint yang sama dapat dipakai untuk Reset PIN.
 *
 * Aturan self-lockout: pengguna tidak boleh menonaktifkan akunnya sendiri atau
 * menurunkan role akunnya sendiri.
 *
 * @param {Object} ctx Context router.
 * @return {{user: Object}} Pengguna setelah pembaruan tanpa PIN_Hash.
 */
function updateUser(ctx) {
  const idUser = validateUserId_(getRequiredParam_(ctx, 'idUser'));

  const lock = LockService.getScriptLock();

  try {
    if (!lock.tryLock(15000)) {
      throw createAppError(409, 'Pembaruan pengguna lain sedang diproses. Coba lagi beberapa saat.');
    }

    const records = getUserSheetRecords_();
    assertUserColumns_(records, USER_PUBLIC_COLUMNS);

    const userRow = findRowByValue_(records, 'ID_User', idUser, true);

    if (!userRow) {
      throw createAppError(400, 'Pengguna dengan ID ' + idUser + ' tidak ditemukan.');
    }

    const fields = {};

    const namaLengkapRaw = getOptionalParam_(ctx, 'namaLengkap');

    if (normalizeText_(namaLengkapRaw) !== '') {
      fields.Nama_Lengkap = validateNamaLengkap_(namaLengkapRaw);
    }

    const roleRaw = getOptionalParam_(ctx, 'role');

    if (normalizeText_(roleRaw) !== '') {
      fields.Role = validateRole_(roleRaw);
    }

    const aksesGudangRaw = getOptionalParam_(ctx, 'aksesGudang');

    if (normalizeText_(aksesGudangRaw) !== '') {
      fields.Akses_Gudang = validateAksesGudang_(aksesGudangRaw);
    }

    const statusRaw = getOptionalParam_(ctx, 'statusAktif');

    if (normalizeText_(statusRaw) !== '') {
      fields.Status_Aktif = validateStatusAktif_(statusRaw);
    }

    const pinHashRaw = getOptionalParam_(ctx, 'pinHash');

    if (normalizeText_(pinHashRaw) !== '') {
      fields.PIN_Hash = validatePinHash_(pinHashRaw);
    }

    if (Object.keys(fields).length === 0) {
      throw createAppError(400, 'Tidak ada data perubahan yang dikirim.');
    }

    assertNotSelfLockout_(ctx, userRow.record, fields);

    updateRecordFields_(records, userRow.rowNumber, fields);

    const updatedRecord = Object.assign({}, userRow.record, fields);

    return {
      user: toPublicUser_(updatedRecord)
    };
  } finally {
    try { if (lock.hasLock()) lock.releaseLock(); } catch (error) {}
  }
}

/**
 * Membaca tab Daftar_Pengguna dan memastikan tab/header tersedia.
 *
 * @return {Object} Hasil readSheetRecords_ untuk Daftar_Pengguna.
 */
function getUserSheetRecords_() {
  const records = readSheetRecords_(getMasterSpreadsheet_(), CONFIG.TABS.DAFTAR_PENGGUNA);

  if (!records.sheet) {
    throw createAppError(500, 'Tab ' + CONFIG.TABS.DAFTAR_PENGGUNA + ' tidak ditemukan pada DB_MASTER.');
  }

  if (records.headers.length === 0) {
    throw createAppError(500, 'Tab ' + CONFIG.TABS.DAFTAR_PENGGUNA + ' belum memiliki header kolom.');
  }

  return records;
}

/**
 * Memastikan seluruh kolom yang dibutuhkan tersedia pada tab Daftar_Pengguna.
 *
 * @param {Object} records Hasil readSheetRecords_.
 * @param {Array<string>} headers Nama kolom wajib.
 */
function assertUserColumns_(records, headers) {
  headers.forEach(function (header) {
    const columnIndex = records.headerIndex[header];

    if (columnIndex === undefined || columnIndex === null) {
      throw createAppError(
        500,
        'Kolom ' + header + ' tidak ditemukan pada tab ' + CONFIG.TABS.DAFTAR_PENGGUNA + '.'
      );
    }
  });
}

/**
 * Mengubah record pengguna menjadi objek response yang aman.
 * PIN_Hash sengaja tidak pernah disalin.
 *
 * @param {Object} record Record pengguna dari sheet.
 * @return {{ID_User: string, Username: string, Nama_Lengkap: string, Role: string, Akses_Gudang: string, Status_Aktif: string, Last_Login: string}}
 */
function toPublicUser_(record) {
  const source = record || {};

  return {
    ID_User: normalizeText_(source.ID_User),
    Username: normalizeText_(source.Username),
    Nama_Lengkap: normalizeText_(source.Nama_Lengkap),
    Role: normalizeUserRole_(source.Role),
    Akses_Gudang: normalizeText_(source.Akses_Gudang),
    Status_Aktif: normalizeText_(source.Status_Aktif),
    Last_Login: normalizeText_(source.Last_Login)
  };
}

/**
 * Membuat ID_User berikutnya berdasarkan angka terbesar yang sudah ada.
 * Contoh: USR-001, USR-002 -> USR-003.
 *
 * @param {Object} records Hasil readSheetRecords_ Daftar_Pengguna.
 * @return {string} ID_User baru.
 */
function generateUserId_(records) {
  let max = 0;

  records.rows.forEach(function (row) {
    const match = normalizeText_(row.record.ID_User).match(USER_CONFIG.ID_PATTERN);

    if (!match) return;

    const numeric = parseInt(match[1], 10);

    if (!isNaN(numeric) && numeric > max) {
      max = numeric;
    }
  });

  return USER_CONFIG.ID_PREFIX + String(max + 1).padStart(3, '0');
}

/**
 * @param {*} value Username mentah.
 * @return {string} Username tervalidasi.
 * @throws {Error} AppError 400 jika format tidak valid.
 */
function validateUsername_(value) {
  const username = normalizeText_(value);

  if (!username) {
    throw createAppError(400, 'Username wajib diisi.');
  }

  if (username.length > USER_CONFIG.USERNAME_MAX_LENGTH) {
    throw createAppError(
      400,
      'Username maksimal ' + USER_CONFIG.USERNAME_MAX_LENGTH + ' karakter.'
    );
  }

  if (!USER_CONFIG.USERNAME_PATTERN.test(username)) {
    throw createAppError(
      400,
      'Username harus huruf kecil tanpa spasi dan hanya boleh berisi huruf, angka, titik, garis bawah, atau tanda hubung.'
    );
  }

  return username;
}

/**
 * @param {*} value Nama lengkap mentah.
 * @return {string} Nama lengkap tervalidasi.
 * @throws {Error} AppError 400 jika kosong/terlalu panjang.
 */
function validateNamaLengkap_(value) {
  const namaLengkap = normalizeText_(value);

  if (!namaLengkap) {
    throw createAppError(400, 'Nama lengkap wajib diisi.');
  }

  if (namaLengkap.length > USER_CONFIG.NAMA_MAX_LENGTH) {
    throw createAppError(
      400,
      'Nama lengkap maksimal ' + USER_CONFIG.NAMA_MAX_LENGTH + ' karakter.'
    );
  }

  return namaLengkap;
}

/**
 * Memvalidasi PIN hash SHA-256 dan menormalkannya ke huruf kecil.
 *
 * @param {*} value PIN hash mentah.
 * @return {string} PIN hash 64 karakter heksadesimal huruf kecil.
 * @throws {Error} AppError 400 jika format tidak valid.
 */
function validatePinHash_(value) {
  const pinHash = normalizeText_(value);

  if (!pinHash) {
    throw createAppError(400, 'PIN hash wajib diisi.');
  }

  if (!USER_CONFIG.PIN_HASH_PATTERN.test(pinHash)) {
    throw createAppError(
      400,
      'Format PIN hash tidak valid. Gunakan hash SHA-256 (64 karakter heksadesimal).'
    );
  }

  return pinHash.toLowerCase();
}

/**
 * Normalisasi role kanonik.
 * Kompatibilitas data lama: SPV dibaca sebagai SUPERVISOR.
 * @param {*} value Role mentah.
 * @return {string} Role kanonik.
 */
function normalizeUserRole_(value) {
  const role = normalizeText_(value).toUpperCase();
  if (role === 'SPV') return 'SUPERVISOR';
  return role;
}

/**
 * @param {*} value Role mentah.
 * @return {string} Role tervalidasi.
 * @throws {Error} AppError 400 jika role tidak dikenal.
 */
function validateRole_(value) {
  const role = normalizeUserRole_(value);

  if (USER_CONFIG.ROLES.indexOf(role) === -1) {
    throw createAppError(400, 'Role harus STAFF, SUPERVISOR, HOD, atau FINANCE.');
  }

  return role;
}

/**
 * @param {*} value Akses gudang mentah.
 * @return {string} Akses gudang tervalidasi (EPIC/GEA/ALL).
 * @throws {Error} AppError 400 jika akses gudang tidak dikenal.
 */
function validateAksesGudang_(value) {
  const aksesGudang = normalizeText_(value).toUpperCase();

  if (USER_CONFIG.WAREHOUSE_ACCESS.indexOf(aksesGudang) === -1) {
    throw createAppError(400, 'Akses gudang harus EPIC, GEA, atau ALL.');
  }

  return aksesGudang;
}

/**
 * @param {*} value Status aktif mentah.
 * @return {string} Status tervalidasi (AKTIF/NONAKTIF).
 * @throws {Error} AppError 400 jika status tidak dikenal.
 */
function validateStatusAktif_(value) {
  const status = normalizeText_(value).toUpperCase();

  if (USER_CONFIG.STATUSES.indexOf(status) === -1) {
    throw createAppError(400, 'Status aktif harus AKTIF atau NONAKTIF.');
  }

  return status;
}

/**
 * @param {*} value ID_User mentah.
 * @return {string} ID_User tervalidasi.
 * @throws {Error} AppError 400 jika format tidak valid.
 */
function validateUserId_(value) {
  const idUser = normalizeText_(value);

  if (!idUser) {
    throw createAppError(400, 'Parameter idUser wajib diisi.');
  }

  if (!USER_CONFIG.ID_PATTERN.test(idUser)) {
    throw createAppError(400, 'Format idUser tidak valid. Contoh yang benar: USR-001.');
  }

  return idUser;
}

/**
 * Mencegah pengguna mengunci akunnya sendiri.
 *
 * @param {Object} ctx Context router.
 * @param {Object} currentRecord Record pengguna sebelum perubahan.
 * @param {Object} fields Field yang akan diubah (nama header sheet).
 * @throws {Error} AppError 400 jika terjadi self-lockout.
 */
function assertNotSelfLockout_(ctx, currentRecord, fields) {
  const sessionId = ctx && ctx.session ? normalizeText_(ctx.session.idUser).toUpperCase() : '';
  const targetId = normalizeText_(currentRecord.ID_User).toUpperCase();

  if (!sessionId || sessionId !== targetId) {
    return;
  }

  if (fields.Status_Aktif === 'NONAKTIF') {
    throw createAppError(400, 'Anda tidak dapat menonaktifkan akun Anda sendiri.');
  }

  if (fields.Role) {
    const currentRole = normalizeText_(currentRecord.Role).toUpperCase();
    const currentRank = AUTH_CONFIG.ROLE_RANK[currentRole] || 0;
    const nextRank = AUTH_CONFIG.ROLE_RANK[fields.Role] || 0;

    if (currentRank && nextRank < currentRank) {
      throw createAppError(400, 'Anda tidak dapat menurunkan role akun Anda sendiri.');
    }
  }
}

const UserService = {
  getUsersList: getUsersList,
  createUser: createUser,
  updateUser: updateUser
};
