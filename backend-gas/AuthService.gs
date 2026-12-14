/**
 * AuthService.gs
 * ---------------------------------------------------------------------------
 * Autentikasi, manajemen sesi, dan penegakan RBAC WMS.
 *
 * Alur:
 *   1. Frontend menghitung SHA-256 dari PIN lalu mengirim { username, pinHash,
 *      targetWarehouse } melalui action LOGIN.
 *   2. login() memverifikasi Daftar_Pengguna di DB_MASTER, status akun, dan
 *      hak akses gudang, lalu membuat token sesi acak.
 *   3. Token disimpan di CacheService (TTL 8 jam). Karena CacheService GAS
 *      dibatasi maksimum 6 jam per entri, salinan sesi juga disimpan di
 *      ScriptProperties dengan expiresAt absolut agar masa berlaku 8 jam tetap
 *      utuh. Cache berfungsi sebagai lapisan baca cepat.
 *   4. Setiap request non-LOGIN divalidasi oleh validateSession().
 */

const AUTH_CONFIG = {
  SESSION_TTL_SECONDS: 28800, // 8 jam
  CACHE_KEY_PREFIX: 'WMS_SESSION_',
  CACHE_MAX_TTL_SECONDS: 21600, // batas maksimum CacheService GAS (6 jam)
  PIN_HASH_PATTERN: /^[a-f0-9]{64}$/,
  ROLE_RANK: {
    STAFF: 1,
    SUPERVISOR: 2,
    HOD: 2,
    // FINANCE memiliki akses baca valuasi HPP/laporan, tetapi bukan rank
    // supervisor operasional. Router juga menolak FINANCE pada route mutasi
    // yang tidak secara eksplisit memasang allowFinance/allowedRoles.
    FINANCE: 1
  }
};

/**
 * Normalisasi role kanonik.
 * Kompatibilitas data lama: SPV dibaca sebagai SUPERVISOR.
 * @param {*} value Role mentah.
 * @return {string} Role kanonik.
 */
function normalizeRole_(value) {
  const role = normalizeText_(value).toUpperCase();
  if (role === 'SPV') return 'SUPERVISOR';
  return role;
}

/**
 * Role yang boleh melihat HPP dan valuasi persediaan.
 *
 * @param {Object|string|null} session Sesi pengguna atau role langsung.
 * @return {boolean} True untuk SUPERVISOR, HOD, dan FINANCE.
 */
function canAccessHppFinance(session) {
  const role = normalizeRole_(
    typeof session === 'string'
      ? session
      : (session && (session.role || (session.user && session.user.role)))
  );

  return role === 'SUPERVISOR' || role === 'HOD' || role === 'FINANCE';
}

/**
 * Login pengguna.
 *
 * @param {string} username Username (case-insensitive).
 * @param {string} pinHash Hash SHA-256 dari PIN (64 karakter heksadesimal).
 * @param {string} targetWarehouse Kode gudang target: EPIC atau GEA.
 * @return {{token: string, expiresIn: number, expiresAt: string, user: Object}}
 * @throws {Error} AppError 400/401/403/500.
 */
function login(username, pinHash, targetWarehouse) {
  const usernameNormalized = normalizeText_(username).toLowerCase();
  const pinNormalized = normalizeText_(pinHash).toLowerCase();
  const target = normalizeWarehouseCode_(targetWarehouse);

  if (!usernameNormalized) {
    throw createAppError(400, 'Username wajib diisi.');
  }

  if (!pinNormalized) {
    throw createAppError(400, 'PIN hash wajib diisi.');
  }

  if (!AUTH_CONFIG.PIN_HASH_PATTERN.test(pinNormalized)) {
    throw createAppError(400, 'Format PIN hash tidak valid. Gunakan hash SHA-256 (64 karakter heksadesimal).');
  }

  if (OPERATIONAL_WAREHOUSE_CODES.indexOf(target) === -1) {
    throw createAppError(400, 'Target gudang tidak valid. Gunakan EPIC atau GEA.');
  }

  // Validasi tambahan: pastikan konfigurasi gudang memang tersedia.
  getWarehouseConfig(target);

  const userSheet = readSheetRecords_(getMasterSpreadsheet_(), CONFIG.TABS.DAFTAR_PENGGUNA);

  if (!userSheet.sheet) {
    throw createAppError(500, 'Tab ' + CONFIG.TABS.DAFTAR_PENGGUNA + ' tidak ditemukan pada DB_MASTER.');
  }

  if (userSheet.headers.length === 0) {
    throw createAppError(500, 'Tab ' + CONFIG.TABS.DAFTAR_PENGGUNA + ' belum memiliki header kolom.');
  }

  const userRow = userSheet.rows.find(function (row) {
    return normalizeText_(row.record.Username).toLowerCase() === usernameNormalized;
  });

  if (!userRow) {
    throw createAppError(401, 'Username atau PIN salah.');
  }

  const storedPinHash = normalizeText_(userRow.record.PIN_Hash).toLowerCase();

  if (!storedPinHash || !secureEquals_(storedPinHash, pinNormalized)) {
    throw createAppError(401, 'Username atau PIN salah.');
  }

  const status = normalizeText_(userRow.record.Status_Aktif).toUpperCase();

  if (status !== 'AKTIF') {
    throw createAppError(403, 'Akun Anda tidak aktif. Hubungi administrator.');
  }

  const role = normalizeRole_(userRow.record.Role);

  if (!AUTH_CONFIG.ROLE_RANK[role]) {
    throw createAppError(403, 'Role pengguna tidak dikenali. Hubungi administrator.');
  }

  const aksesGudang = normalizeWarehouseCode_(userRow.record.Akses_Gudang);

  if (!aksesGudang) {
    throw createAppError(403, 'Akun Anda belum memiliki hak akses gudang.');
  }

  if (!hasWarehouseAccess_(aksesGudang, target)) {
    throw createAppError(403, 'Anda tidak memiliki hak akses untuk Gudang ini');
  }

  const idUser = normalizeText_(userRow.record.ID_User);

  if (!idUser) {
    throw createAppError(500, 'Kolom ID_User kosong pada akun ' + userRow.record.Username + '.');
  }

  const now = new Date();
  const expiresAtMs = now.getTime() + (AUTH_CONFIG.SESSION_TTL_SECONDS * 1000);
  const token = generateSessionToken_();

  const session = {
    idUser: idUser,
    username: normalizeText_(userRow.record.Username),
    namaLengkap: normalizeText_(userRow.record.Nama_Lengkap) || normalizeText_(userRow.record.Username),
    role: role,
    aksesGudang: aksesGudang,
    issuedAt: formatDateTime_(now),
    expiresAt: formatDateTime_(new Date(expiresAtMs)),
    expiresAtMs: expiresAtMs
  };

  // Update audit trail lebih dulu; jika kolom/Sheet bermasalah, token tidak
  // sempat tersimpan sehingga tidak ada sesi yatim.
  updateLastLogin_(userSheet, userRow.rowNumber, now);
  saveSession_(token, session);
  purgeExpiredSessions_();

  return {
    token: token,
    expiresIn: AUTH_CONFIG.SESSION_TTL_SECONDS,
    expiresAt: session.expiresAt,
    user: {
      idUser: session.idUser,
      username: session.username,
      namaLengkap: session.namaLengkap,
      role: session.role,
      aksesGudang: session.aksesGudang
    }
  };
}

/**
 * Middleware validasi sesi.
 *
 * @param {string} token Token sesi dari request.
 * @param {string|null} [requiredWarehouse] Gudang yang diakses (EPIC/GEA).
 * @param {string|null} [requiredRole] Role minimum: STAFF atau SUPERVISOR.
 * @return {{idUser: string, username: string, namaLengkap: string, role: string, aksesGudang: string, issuedAt: string, expiresAt: string, expiresAtMs: number}}
 * @throws {Error} AppError 401 jika token tidak valid/expired, 403 jika gudang
 *                 atau role tidak memenuhi syarat, 400 untuk gudang tidak valid.
 */
function validateSession(token, requiredWarehouse, requiredRole) {
  const normalizedToken = normalizeText_(token);

  if (!normalizedToken) {
    throw createAppError(401, 'Sesi tidak ditemukan. Silakan login kembali.');
  }

  const cacheKey = buildCacheKey_(normalizedToken);
  const session = readSession_(cacheKey);

  if (!session) {
    throw createAppError(401, 'Sesi tidak valid atau telah berakhir. Silakan login kembali.');
  }

  if (!session.expiresAtMs || Number(session.expiresAtMs) <= Date.now()) {
    clearSession_(cacheKey);
    throw createAppError(401, 'Sesi telah berakhir. Silakan login kembali.');
  }

  const warehouse = normalizeWarehouseCode_(requiredWarehouse);

  if (warehouse) {
    const warehouseConfig = getWarehouseConfig(warehouse);

    if (OPERATIONAL_WAREHOUSE_CODES.indexOf(warehouseConfig.code) === -1) {
      throw createAppError(400, 'Gudang yang diminta bukan gudang operasional.');
    }

    if (!hasWarehouseAccess_(session.aksesGudang, warehouse)) {
      throw createAppError(403, 'Anda tidak memiliki hak akses untuk Gudang ini');
    }
  }

  const role = normalizeText_(requiredRole).toUpperCase();

  if (role) {
    const requiredRank = AUTH_CONFIG.ROLE_RANK[role];

    if (!requiredRank) {
      throw createAppError(500, 'Konfigurasi role tidak valid: ' + role);
    }

    const normalizedSessionRole = normalizeRole_(session.role);
    const sessionRank = AUTH_CONFIG.ROLE_RANK[normalizedSessionRole];

    if (!sessionRank) {
      throw createAppError(403, 'Role pengguna tidak dikenali.');
    }

    if (sessionRank < requiredRank) {
      throw createAppError(403, 'Akses ditolak. Fitur ini membutuhkan role ' + role + '.');
    }
  }

  return session;
}

/**
 * Menghapus sesi aktif (logout).
 *
 * @param {string} token Token sesi.
 * @return {{loggedOut: boolean}}
 */
function logout(token) {
  const normalizedToken = normalizeText_(token);

  if (normalizedToken) {
    clearSession_(buildCacheKey_(normalizedToken));
  }

  return { loggedOut: true };
}

/**
 * Menyimpan sesi ke cache dan penyimpanan durable.
 * @param {string} token Token sesi.
 * @param {Object} session Metadata sesi.
 */
function saveSession_(token, session) {
  const cacheKey = buildCacheKey_(token);
  const serialized = JSON.stringify(session);

  CacheService.getScriptCache().put(
    cacheKey,
    serialized,
    Math.min(AUTH_CONFIG.SESSION_TTL_SECONDS, AUTH_CONFIG.CACHE_MAX_TTL_SECONDS)
  );

  PropertiesService.getScriptProperties().setProperty(cacheKey, serialized);
}

/**
 * Membaca sesi dari cache, dengan fallback ke ScriptProperties.
 * @param {string} cacheKey Key sesi.
 * @return {Object|null} Metadata sesi atau null.
 */
function readSession_(cacheKey) {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(cacheKey);

  if (cached) {
    const parsed = parseSessionJson_(cached);

    if (parsed) {
      return parsed;
    }

    cache.remove(cacheKey);
  }

  const stored = PropertiesService.getScriptProperties().getProperty(cacheKey);

  if (!stored) {
    return null;
  }

  const parsed = parseSessionJson_(stored);

  if (!parsed) {
    PropertiesService.getScriptProperties().deleteProperty(cacheKey);
    return null;
  }

  // Isi ulang cache agar request berikutnya kembali cepat.
  cache.put(cacheKey, stored, AUTH_CONFIG.CACHE_MAX_TTL_SECONDS);
  return parsed;
}

/**
 * Menghapus sesi dari cache dan ScriptProperties.
 * @param {string} cacheKey Key sesi.
 */
function clearSession_(cacheKey) {
  CacheService.getScriptCache().remove(cacheKey);
  PropertiesService.getScriptProperties().deleteProperty(cacheKey);
}

/**
 * Membersihkan sesi kedaluwarsa di ScriptProperties.
 * Dipanggil saat login agar kuota properti tidak menumpuk.
 */
function purgeExpiredSessions_() {
  const properties = PropertiesService.getScriptProperties();
  const allProperties = properties.getProperties();
  const now = Date.now();

  Object.keys(allProperties).forEach(function (key) {
    if (key.indexOf(AUTH_CONFIG.CACHE_KEY_PREFIX) !== 0) return;

    const session = parseSessionJson_(allProperties[key]);

    if (!session || !session.expiresAtMs || Number(session.expiresAtMs) <= now) {
      properties.deleteProperty(key);
    }
  });
}

/**
 * @param {string} token Token sesi.
 * @return {string} Key cache.
 */
function buildCacheKey_(token) {
  return AUTH_CONFIG.CACHE_KEY_PREFIX + token;
}

/**
 * @param {string} raw JSON sesi.
 * @return {Object|null} Objek sesi atau null jika tidak valid.
 */
function parseSessionJson_(raw) {
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }

    return parsed;
  } catch (error) {
    return null;
  }
}

/**
 * Memeriksa hak akses gudang.
 * @param {string} aksesGudang Nilai Akses_Gudang pengguna.
 * @param {string} targetWarehouse Gudang yang diakses.
 * @return {boolean} True jika diizinkan.
 */
function hasWarehouseAccess_(aksesGudang, targetWarehouse) {
  const access = normalizeWarehouseCode_(aksesGudang);
  const target = normalizeWarehouseCode_(targetWarehouse);

  return access === 'ALL' || (target !== '' && access === target);
}

/**
 * Membuat token sesi acak 64 karakter heksadesimal.
 * @return {string} Token sesi.
 */
function generateSessionToken_() {
  const seed = Utilities.getUuid() + ':' + Date.now() + ':' + Math.random();
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    seed,
    Utilities.Charset.UTF_8
  );

  return digest.map(function (byte) {
    return ((byte & 0xFF) + 0x100).toString(16).slice(1);
  }).join('');
}

/**
 * Perbandingan string constant-time sederhana untuk PIN hash.
 * @param {string} left Nilai pertama.
 * @param {string} right Nilai kedua.
 * @return {boolean} True jika identik.
 */
function secureEquals_(left, right) {
  const a = String(left == null ? '' : left);
  const b = String(right == null ? '' : right);
  const length = Math.max(a.length, b.length);
  let difference = a.length ^ b.length;

  for (let i = 0; i < length; i++) {
    difference |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }

  return difference === 0;
}

/**
 * Memperbarui kolom Last_Login pada baris pengguna.
 * @param {Object} userSheet Hasil readSheetRecords_ untuk Daftar_Pengguna.
 * @param {number} rowNumber Nomor baris pengguna.
 * @param {Date} when Waktu login.
 */
function updateLastLogin_(userSheet, rowNumber, when) {
  const columnIndex = userSheet.headerIndex.Last_Login;

  if (columnIndex === undefined || columnIndex === null) {
    throw createAppError(500, 'Kolom Last_Login tidak ditemukan pada tab ' + CONFIG.TABS.DAFTAR_PENGGUNA + '.');
  }

  const cell = userSheet.sheet.getRange(rowNumber, columnIndex + 1);
  cell.setNumberFormat('yyyy-mm-dd hh:mm:ss');
  cell.setValue(formatDateTime_(when));
  invalidateSheetRecordsCache_(userSheet);
}

const AuthService = {
  login: login,
  validateSession: validateSession,
  logout: logout,
  canAccessHppFinance: canAccessHppFinance
};
