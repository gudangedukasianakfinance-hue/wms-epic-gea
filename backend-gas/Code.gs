/**
 * Code.gs
 * ---------------------------------------------------------------------------
 * Router utama API WMS (Google Apps Script Web App).
 *
 * Request:
 *   POST  application/json  { action, token?, warehouse?, ...payload }
 *   GET   ?action=...&token=...&warehouse=...
 *
 * Webhook internal AppSheet (tanpa JWT browser):
 *   POST  { action: "INBOUND_PUTAWAY" | "SYNC_INBOUND_PUTAWAY", warehouse,
 *           appsheetWebhookKey, ... }
 *   Kunci harus sama dengan Script Property APPSHEET_WEBHOOK_KEY.
 *   Jika properti kosong, jalur webhook dinonaktifkan.
 *   PIC audit trail menggunakan identitas tetap "AppSheet Mobile".
 *
 * Response JSON standar:
 *   { status: "success" | "error", code: 200|400|401|403|500,
 *     message: "...", data: ... }
 *
 * Catatan: ContentService Google Apps Script tidak dapat mengubah HTTP status
 * code. Karena itu field `code` pada body adalah status yang otoritatif bagi
 * frontend. LOGIN hanya diterima melalui POST agar PIN hash tidak masuk URL.
 *
 * Menambah endpoint modul baru (Tahap 2):
 *   registerRoute('MODUL_BARU_ACTION', {
 *     requiredRole: 'STAFF',       // STAFF | SUPERVISOR | null
 *     requireWarehouse: true,      // default true
 *     successMessage: '...',
 *     handler: function (context) {
 *       return InboundService.getPendingPutaway(context);
 *     }
 *   });
 */

const API_ROUTE_DEFINITIONS = {};

/**
 * Autentikasi webhook internal AppSheet.
 *
 * AppSheet tidak memiliki JWT browser. Untuk action INBOUND_PUTAWAY, request
 * POST boleh membawa `appsheetWebhookKey` yang harus sama dengan Script
 * Property `APPSHEET_WEBHOOK_KEY`. Bila properti kosong, jalur webhook selalu
 * ditolak sehingga kunci kosong tidak pernah dianggap cocok.
 */
const APPSHEET_WEBHOOK_PROPERTY = 'APPSHEET_WEBHOOK_KEY';
const APPSHEET_WEBHOOK_ACTION = 'INBOUND_PUTAWAY';
const APPSHEET_WEBHOOK_ACTIONS = {
  INBOUND_PUTAWAY: true,
  SYNC_INBOUND_PUTAWAY: true
};
const APPSHEET_WEBHOOK_DEFAULT_PIC = 'AppSheet Mobile';


/**
 * Mendaftarkan action API.
 *
 * @param {string} action Nama action (case-insensitive).
 * @param {{handler: Function, isPublic?: boolean, requireWarehouse?: boolean, requiredRole?: string|null, allowedRoles?: Array<string>|string, allowFinance?: boolean, method?: string, successMessage?: string}} definition Definisi route.
 * @return {Object} Definisi route yang tersimpan.
 */
function registerRoute(action, definition) {
  const normalizedAction = String(action == null ? '' : action).trim().toUpperCase();

  if (!normalizedAction) {
    throw new Error('registerRoute: action wajib diisi.');
  }

  if (!definition || typeof definition !== 'object') {
    throw new Error('registerRoute: definition wajib berupa objek untuk action ' + normalizedAction + '.');
  }

  if (typeof definition.handler !== 'function') {
    throw new Error('registerRoute: handler wajib berupa function untuk action ' + normalizedAction + '.');
  }

  API_ROUTE_DEFINITIONS[normalizedAction] = definition;
  return definition;
}

/**
 * Menormalisasi allowedRoles route menjadi array role uppercase.
 *
 * @param {Array<string>|string|undefined} value Nilai route.allowedRoles.
 * @return {Array<string>} Daftar role yang diizinkan.
 */
function normalizeAllowedRoles_(value) {
  const source = Array.isArray(value) ? value : String(value == null ? '' : value).split(',');

  return source.map(function (item) {
    return normalizeText_(item).toUpperCase();
  }).filter(function (item) {
    return item !== '';
  });
}

/**
 * Menegakkan role route. Mendukung tiga gaya:
 *  - allowedRoles: allowlist eksplisit (termasuk FINANCE),
 *  - allowFinance: route baca/valuasi yang boleh diakses FINANCE,
 *  - requiredRole: rank minimum lama (STAFF/SUPERVISOR).
 *
 * FINANCE sengaja tidak otomatis diizinkan pada route requiredRole STAFF,
 * sehingga tidak bisa melakukan mutasi gudang meskipun rank-nya setara STAFF.
 *
 * @param {Object|null} session Sesi tervalidasi.
 * @param {Object} route Definisi route.
 * @return {void}
 * @throws {Error} AppError 403 bila role tidak berhak.
 */
function assertRouteRoleAccess_(session, route) {
  const role = normalizeText_(session && session.role).toUpperCase();
  const allowedRoles = normalizeAllowedRoles_(route && route.allowedRoles);

  if (allowedRoles.length) {
    if (allowedRoles.indexOf(role) === -1) {
      throw createAppError(403, 'Akses ditolak. Role Anda tidak diizinkan untuk fitur ini.');
    }

    return;
  }

  if (role === 'FINANCE') {
    if (route && route.allowFinance === true) return;
    throw createAppError(403, 'Role FINANCE hanya dapat mengakses laporan dan valuasi HPP.');
  }

  const requiredRole = normalizeText_(route && route.requiredRole).toUpperCase();

  if (!requiredRole) return;

  const requiredRank = (typeof AUTH_CONFIG !== 'undefined' && AUTH_CONFIG.ROLE_RANK)
    ? AUTH_CONFIG.ROLE_RANK[requiredRole]
    : null;
  const sessionRank = (typeof AUTH_CONFIG !== 'undefined' && AUTH_CONFIG.ROLE_RANK)
    ? AUTH_CONFIG.ROLE_RANK[role]
    : null;

  if (!requiredRank || !sessionRank || sessionRank < requiredRank) {
    throw createAppError(403, 'Akses ditolak. Fitur ini membutuhkan role ' + requiredRole + '.');
  }
}

/**
 * Entry point HTTP POST.
 * @param {Object} e Event Apps Script.
 * @return {TextOutput} Response JSON.
 */
function doPost(e) {
  resetRequestCaches_();
  return handleApiRequest_(e, 'POST');
}

/**
 * Entry point HTTP GET.
 * @param {Object} e Event Apps Script.
 * @return {TextOutput} Response JSON.
 */
function doGet(e) {
  resetRequestCaches_();
  return handleApiRequest_(e, 'GET');
}

/**
 * Orkestrasi request: parse -> validasi sesi -> dispatch -> response.
 *
 * @param {Object} event Event Apps Script.
 * @param {string} method POST atau GET.
 * @return {TextOutput} Response JSON.
 */
function handleApiRequest_(event, method) {
  try {
    const request = parseRequest_(event, method);
    const response = dispatchRequest_(request, method);
    return createJsonResponse_(response);
  } catch (error) {
    console.error('[API ' + String(method || '').toUpperCase() + '] Request gagal: ' +
      (error && error.stack ? error.stack : String(error)));
    return createJsonResponse_(toErrorResponse_(error));
  }
}

/**
 * Membaca kunci webhook AppSheet dari Script Property.
 * Nilai kosong berarti jalur webhook dinonaktifkan.
 *
 * @return {string} Kunci webhook tervalidasi atau string kosong.
 */
function getAppsheetWebhookKey_() {
  try {
    if (typeof PropertiesService === 'undefined' || !PropertiesService) return '';

    const properties = PropertiesService.getScriptProperties();

    if (!properties) return '';

    return String(properties.getProperty(APPSHEET_WEBHOOK_PROPERTY) == null ? '' : properties.getProperty(APPSHEET_WEBHOOK_PROPERTY)).trim();
  } catch (error) {
    return '';
  }
}

/**
 * Memeriksa apakah request merupakan webhook AppSheet yang sah.
 *
 * Hanya action INBOUND_PUTAWAY via POST dengan `appsheetWebhookKey` yang cocok
 * terhadap Script Property yang dikonfigurasi. Ini mencegah pemakaian jalur
 * webhook untuk action lain maupun request tanpa kunci.
 *
 * @param {{action: string, params: Object}} request Request ternormalisasi.
 * @param {string} method POST atau GET.
 * @return {boolean} True jika webhook sah.
 */
function isAppsheetWebhookRequest_(request, method) {
  if (!request || !APPSHEET_WEBHOOK_ACTIONS[request.action]) return false;
  if (String(method == null ? '' : method).toUpperCase() !== 'POST') return false;

  const params = request.params || {};
  const provided = String(params.appsheetWebhookKey == null ? '' : params.appsheetWebhookKey).trim();

  if (!provided) return false;

  const expected = getAppsheetWebhookKey_();

  if (expected === '') return false;

  // Gunakan pembanding constant-time dari AuthService bila tersedia. Fallback
  // lokal menjaga keamanan saat Code.gs diuji/dimuat tanpa AuthService.
  if (typeof secureEquals_ === 'function') {
    return secureEquals_(provided, expected);
  }

  return secureEqualsFallback_(provided, expected);
}

/**
 * Perbandingan string constant-time tanpa early-return pada panjang, dipakai
 * sebagai fallback bila secureEquals_ global belum tersedia.
 *
 * @param {*} left Nilai pertama.
 * @param {*} right Nilai kedua.
 * @return {boolean} True bila identik.
 */
function secureEqualsFallback_(left, right) {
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
 * Membuat sesi sintetis untuk webhook AppSheet yang sudah tervalidasi.
 *
 * Sesi ini hanya dipakai agar handler tetap memperoleh PIC pada audit trail
 * (Kartu_Stok) tanpa memerlukan token JWT browser.
 *
 * @param {{action: string, warehouse: string, params: Object}} request Request ternormalisasi.
 * @param {string} method POST atau GET.
 * @return {Object|null} Sesi sintetis atau null bila bukan webhook sah.
 */
function resolveAppsheetWebhookSession_(request, method) {
  if (!isAppsheetWebhookRequest_(request, method)) return null;

  // Identitas webhook tidak boleh berasal dari payload klien. AppSheet resmi
  // memakai identitas tetap agar audit trail tidak dapat dipalsukan.
  return {
    namaLengkap: APPSHEET_WEBHOOK_DEFAULT_PIC,
    username: 'appsheet-webhook',
    role: 'STAFF',
    aksesGudang: request.warehouse,
    source: 'APPSHEET_WEBHOOK'
  };
}

/**
 * Normalisasi target gudang dari parameter route. Menerima kode EPIC/GEA
 * maupun nama entitas ("CV EPIC", "PT GEA").
 *
 * @param {*} value Nilai target.
 * @return {string} Kode gudang atau string kosong.
 */
function normalizeRouteWarehouseTarget_(value) {
  const text = normalizeText_(value).toUpperCase();

  if (!text) return '';
  if (text.indexOf('EPIC') !== -1) return 'EPIC';
  if (text.indexOf('GEA') !== -1) return 'GEA';
  return text;
}

/**
 * Pemeriksaan akses gudang dengan fallback agar Code.gs tetap aman bila
 * AuthService belum dimuat (mis. unit test terisolasi).
 *
 * @param {*} aksesGudang Nilai Akses_Gudang sesi.
 * @param {*} targetWarehouse Kode gudang target.
 * @return {boolean} True jika diizinkan.
 */
function routeHasWarehouseAccess_(aksesGudang, targetWarehouse) {
  if (typeof hasWarehouseAccess_ === 'function') {
    return hasWarehouseAccess_(aksesGudang, targetWarehouse);
  }

  const access = normalizeWarehouseCode_(aksesGudang);
  const target = normalizeWarehouseCode_(targetWarehouse);
  return access === 'ALL' || (target !== '' && access === target);
}

/**
 * Menolak request bila sesi tidak memiliki akses ke target gudang.
 *
 * @param {Object} context Context route.
 * @param {*} targetWarehouse Kode gudang target.
 * @return {void}
 * @throws {Error} AppError 401/403.
 */
function assertRouteWarehouseAccess_(context, targetWarehouse) {
  const session = context && context.session;

  if (!session) {
    throw createAppError(401, 'Sesi tidak valid. Silakan login kembali.');
  }

  const target = normalizeRouteWarehouseTarget_(targetWarehouse);

  if (!routeHasWarehouseAccess_(session.aksesGudang, target)) {
    throw createAppError(403, 'Akses ditolak untuk gudang tersebut.');
  }
}

/**
 * Memvalidasi sesi lalu meneruskan ke handler route.
 *
 * @param {{action: string, token: string, warehouse: string, params: Object}} request Request ternormalisasi.
 * @param {string} method POST atau GET.
 * @return {Object} Response sukses standar.
 */
function dispatchRequest_(request, method) {
  if (request.action === 'LOGIN' && method !== 'POST') {
    throw createAppError(400, 'Action LOGIN harus dipanggil melalui HTTP POST.');
  }

  const route = API_ROUTE_DEFINITIONS[request.action];

  if (!route) {
    throw createAppError(400, 'Action tidak dikenal: ' + request.action);
  }

  if (route.method && String(route.method).toUpperCase() !== String(method || '').toUpperCase()) {
    throw createAppError(405, 'Action ini hanya mendukung HTTP ' + String(route.method).toUpperCase() + '.');
  }

  let session = null;

  if (route.isPublic !== true) {
    // Webhook AppSheet tervalidasi (INBOUND_PUTAWAY) tidak memerlukan JWT,
    // tetapi tetap wajib menyertakan warehouse untuk route operasional.
    const webhookSession = resolveAppsheetWebhookSession_(request, method);

    if (webhookSession) {
      const webhookRequireWarehouse = route.requireWarehouse !== false;

      if (webhookRequireWarehouse && !request.warehouse) {
        throw createAppError(400, 'Parameter warehouse wajib diisi.');
      }

      session = webhookSession;
    } else {
      if (!request.token) {
        throw createAppError(401, 'Token sesi wajib disertakan.');
      }

      const requireWarehouse = route.requireWarehouse !== false;

      if (requireWarehouse && !request.warehouse) {
        throw createAppError(400, 'Parameter warehouse wajib diisi.');
      }

      // Route dengan allowlist/allowFinance memakai pemeriksaan role eksplisit
      // setelah sesi tervalidasi (agar FINANCE bisa diizinkan pada route baca
      // tertentu tanpa otomatis membuka seluruh route rank STAFF).
      const deferredRoleCheck = normalizeAllowedRoles_(route.allowedRoles).length > 0
        || route.allowFinance === true;

      session = AuthService.validateSession(
        request.token,
        requireWarehouse ? request.warehouse : null,
        deferredRoleCheck ? null : (route.requiredRole || null)
      );
    }
  }

  if (session) {
    assertRouteRoleAccess_(session, route);
  }

  const context = buildContext_(request, session);
  const data = route.handler(context);

  return buildSuccessResponse_(
    route.successMessage || 'Permintaan berhasil diproses.',
    data
  );
}

/**
 * @param {{action: string, token: string, warehouse: string, params: Object}} request Request.
 * @param {Object|null} session Sesi tervalidasi.
 * @return {Object} Context untuk handler modul.
 */
function buildContext_(request, session) {
  return {
    action: request.action,
    token: request.token,
    warehouse: request.warehouse,
    session: session,
    params: request.params,

    /**
     * Ambil parameter dengan default.
     * @param {string} name Nama parameter.
     * @param {*} [defaultValue] Nilai default.
     * @return {*} Nilai parameter.
     */
    get: function (name, defaultValue) {
      if (!Object.prototype.hasOwnProperty.call(request.params, name)) {
        return defaultValue === undefined ? null : defaultValue;
      }

      const value = request.params[name];

      if (value === undefined) {
        return defaultValue === undefined ? null : defaultValue;
      }

      return value;
    },

    /**
     * Ambil parameter wajib; melempar 400 jika kosong.
     * @param {string} name Nama parameter.
     * @return {*} Nilai parameter.
     */
    require: function (name) {
      const value = request.params[name];

      if (value === undefined || value === null || String(value).trim() === '') {
        throw createAppError(400, 'Parameter ' + name + ' wajib diisi.');
      }

      return value;
    }
  };
}

/**
 * Membaca event menjadi request ternormalisasi.
 *
 * @param {Object} event Event Apps Script.
 * @param {string} method POST atau GET.
 * @return {{action: string, token: string, warehouse: string, params: Object}}
 */
function parseRequest_(event, method) {
  const source = event || {};
  const query = source.parameter || {};
  let body = {};

  if (method === 'POST' && source.postData && source.postData.contents) {
    try {
      body = JSON.parse(source.postData.contents);
    } catch (error) {
      throw createAppError(400, 'Payload JSON tidak valid.');
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw createAppError(400, 'Payload JSON harus berupa objek.');
    }
  }

  const params = Object.assign({}, query, body);
  const nested = params.payload;

  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    Object.keys(nested).forEach(function (key) {
      if (!Object.prototype.hasOwnProperty.call(params, key)) {
        params[key] = nested[key];
      }
    });
  } else if (typeof nested === 'string' && nested.trim() !== '') {
    let parsed;

    try {
      parsed = JSON.parse(nested);
    } catch (error) {
      throw createAppError(400, 'Parameter payload bukan JSON yang valid.');
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw createAppError(400, 'Parameter payload harus berupa objek JSON.');
    }

    Object.keys(parsed).forEach(function (key) {
      if (!Object.prototype.hasOwnProperty.call(params, key)) {
        params[key] = parsed[key];
      }
    });
  }

  const action = String(params.action == null ? '' : params.action).trim().toUpperCase();

  if (!action) {
    throw createAppError(400, 'Parameter action wajib diisi.');
  }

  return {
    action: action,
    token: typeof params.token === 'string' ? params.token.trim() : '',
    warehouse: typeof params.warehouse === 'string' ? params.warehouse.trim().toUpperCase() : '',
    params: params
  };
}

/**
 * @param {string} message Pesan sukses.
 * @param {*} data Data hasil handler.
 * @return {{status: string, code: number, message: string, data: *}}
 */
function buildSuccessResponse_(message, data) {
  return {
    status: 'success',
    code: 200,
    message: message,
    data: data === undefined ? null : data
  };
}

/**
 * Mengubah error apa pun menjadi response error standar tanpa membocorkan
 * stack trace ke client.
 *
 * @param {Error} error Error yang tertangkap.
 * @return {{status: string, code: number, message: string, data: *}}
 */
function toErrorResponse_(error) {
  if (error && error.isAppError === true) {
    if (error.code >= 500) {
      console.error(error.stack || error.message);
    }

    return {
      status: 'error',
      code: Number(error.code) || 500,
      message: error.message || 'Terjadi kesalahan.',
      data: error.data === undefined ? null : error.data
    };
  }

  console.error(error && error.stack ? error.stack : String(error));

  return {
    status: 'error',
    code: 500,
    message: 'Terjadi kesalahan internal pada server.',
    data: null
  };
}

/**
 * @param {Object} payload Body response.
 * @return {TextOutput} Output JSON.
 */
function createJsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

/* --------------------------------------------------------------------------
 * Route inti Tahap 1
 * ------------------------------------------------------------------------ */

registerRoute('LOGIN', {
  isPublic: true,
  requireWarehouse: false,
  requiredRole: null,
  successMessage: 'Login berhasil.',
  handler: function (context) {
    const targetWarehouse = context.get('targetWarehouse') || context.warehouse;
    return AuthService.login(
      context.get('username'),
      context.get('pinHash'),
      targetWarehouse
    );
  }
});

registerRoute('LOGOUT', {
  requireWarehouse: false,
  requiredRole: null,
  allowFinance: true,
  successMessage: 'Logout berhasil.',
  handler: function (context) {
    return AuthService.logout(context.token);
  }
});

registerRoute('GET_MASTER_DATA', {
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: true,
  successMessage: 'Master data berhasil dimuat.',
  handler: function () {
    const items = getMasterData();
    return { items: items, total: items.length };
  }
});

/* --------------------------------------------------------------------------
 * Modul 1 — Inbound
 * ------------------------------------------------------------------------ */

registerRoute('INBOUND_PENDING', {
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: true,
  successMessage: 'Daftar inbound berhasil dimuat.',
  handler: function (context) {
    return InboundService.getInboundList(context);
  }
});

registerRoute('INBOUND_LIST', {
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: true,
  successMessage: 'Daftar inbound berhasil dimuat.',
  handler: function (context) {
    return InboundService.getInboundList(context);
  }
});

registerRoute('INBOUND_PUTAWAY', {
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Putaway inbound berhasil diproses.',
  handler: function (context) {
    return InboundService.putawayInbound(context);
  }
});

registerRoute('SYNC_INBOUND_PUTAWAY', {
  method: 'POST',
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Sinkronisasi putaway AppSheet berhasil.',
  handler: function (context) {
    return InboundService.syncCompletedPutawayFromSheet(
      context.warehouse,
      getSessionPic_(context)
    );
  }
});

/* --------------------------------------------------------------------------
 * Modul 2 — Outbound
 * ------------------------------------------------------------------------ */

registerRoute('OUTBOUND_LIST', {
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: true,
  successMessage: 'Daftar outbound berhasil dimuat.',
  handler: function (context) {
    return OutboundService.getOutboundList(context);
  }
});

registerRoute('OUTBOUND_SUMMARY', {
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: true,
  successMessage: 'Ringkasan outbound berhasil dimuat.',
  handler: function (context) {
    return OutboundService.getOutboundSummary(context);
  }
});

registerRoute('OUTBOUND_PICKING', {
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Order picking berhasil dibuat.',
  handler: function (context) {
    return OutboundService.createPicking(context);
  }
});

registerRoute('OUTBOUND_DISPATCH', {
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Outbound berhasil didispatch.',
  handler: function (context) {
    return OutboundService.dispatchOutbound(context);
  }
});

registerRoute('OUTBOUND_DELIVERED', {
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Konfirmasi delivery berhasil disimpan.',
  handler: function (context) {
    return OutboundService.confirmDelivery(context);
  }
});

registerRoute('OUTBOUND_UPDATE_DATES', {
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Tanggal order outbound berhasil diperbarui.',
  handler: function (context) {
    return OutboundService.updateOutboundDates(context);
  }
});

/**
 * Tarik Sales Order: Full Upsert & Reconcile Staging_Order_Sales -> Outbound_Log.
 * Data hasil handler memuat rincian insertedCount, updatedCount, deletedCount,
 * skippedShippedCount, dan message yang ditampilkan langsung oleh WebApp.
 */
registerRoute('OUTBOUND_UPDATE_STATUS', {
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Status outbound berhasil diperbarui.',
  handler: function (context) {
    return OutboundService.updateOutboundStatus(context);
  }
});

registerRoute('OUTBOUND_BATCH_STATUS', {
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Status batch outbound berhasil diperbarui.',
  handler: function (context) {
    return OutboundService.updateOutboundBatchStatus(context);
  }
});

registerRoute('OUTBOUND_SYNC_STAGING', {
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Sinkronisasi Sales Order selesai.',
  handler: function (context) {
    return OutboundService.syncStagingOutbound(context);
  }
});

registerRoute('OUTLET_LEADTIME_LIST', {
  requiredRole: 'STAFF',
  requireWarehouse: false,
  successMessage: 'Daftar lead time outlet berhasil dimuat.',
  handler: function (context) {
    return OutboundService.getOutletLeadTimeList(context);
  }
});

registerRoute('OUTLET_LEADTIME_SAVE', {
  requiredRole: 'STAFF',
  requireWarehouse: false,
  successMessage: 'Master lead time outlet berhasil disimpan.',
  handler: function (context) {
    return OutboundService.saveOutletLeadTime(context);
  }
});

registerRoute('OUTBOUND_RECALC_OTD', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: true,
  successMessage: 'Perhitungan ulang target kirim dan Status_OTD selesai.',
  handler: function (context) {
    return OutboundService.recalcOutboundOtd(context);
  }
});

/**
 * Referensi tujuan Outbound gabungan Master_Outlet + HR_Watchlist_Cabang aktif
 * + histori Outbound_Log. Dipakai form picking untuk mencegah nama tujuan ganda.
 */
registerRoute('OUTBOUND_DESTINATION_LIST', {
  requiredRole: 'STAFF',
  requireWarehouse: false,
  successMessage: 'Referensi tujuan outbound berhasil dimuat.',
  handler: function (context) {
    return HRService.getOutboundDestinationList(context);
  }
});

/* --------------------------------------------------------------------------
 * Modul HR — Monitoring Pengiriman Cabang Baru (publik, tanpa token)
 * ------------------------------------------------------------------------ */

registerRoute('HR_CABANG_DASHBOARD', {
  isPublic: true,
  requireWarehouse: false,
  requiredRole: null,
  successMessage: 'Dashboard pengiriman cabang baru berhasil dimuat.',
  handler: function (context) {
    return HRService.getHrCabangDashboard(context);
  }
});

registerRoute('HR_WATCHLIST_SAVE', {
  isPublic: true,
  requireWarehouse: false,
  requiredRole: null,
  successMessage: 'Watchlist cabang baru berhasil disimpan.',
  handler: function (context) {
    return HRService.saveHrWatchlist(context);
  }
});

registerRoute('HR_WATCHLIST_TOGGLE', {
  isPublic: true,
  requireWarehouse: false,
  requiredRole: null,
  successMessage: 'Status pantauan cabang berhasil diperbarui.',
  handler: function (context) {
    return HRService.toggleHrWatchlist(context);
  }
});

registerRoute('WAREHOUSE_EXECUTIVE_OVERVIEW', {
  isPublic: true,
  requireWarehouse: false,
  requiredRole: null,
  successMessage: 'Ringkasan eksekutif gudang berhasil dimuat.',
  handler: function (context) {
    return ExecutiveOverviewService.getWarehouseExecutiveOverview(context);
  }
});

/* --------------------------------------------------------------------------
 * Modul 3 — Inventory
 * ------------------------------------------------------------------------ */

registerRoute('INVENTORY_LIST', {
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: true,
  successMessage: 'Data stok berhasil dimuat.',
  handler: function (context) {
    return InventoryService.getInventoryStock(context);
  }
});

registerRoute('KARTU_STOK', {
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: true,
  successMessage: 'Kartu stok berhasil dimuat.',
  handler: function (context) {
    return InventoryService.getStockCard(context);
  }
});

registerRoute('INVENTORY_CARD', {
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: true,
  successMessage: 'Kartu stok berhasil dimuat.',
  handler: function (context) {
    return InventoryService.getStockCard(context);
  }
});

registerRoute('REPORT_DATA', {
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: true,
  successMessage: 'Data laporan berhasil dimuat.',
  handler: function (context) {
    return InventoryService.getReportData(context);
  }
});

registerRoute('TRANSFER_GUDANG', {
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Transfer antar gudang berhasil diproses.',
  handler: function (context) {
    return InventoryService.transferAntarGudang(context);
  }
});

registerRoute('INVENTORY_TRANSFER', {
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Transfer antar gudang berhasil diproses.',
  handler: function (context) {
    return InventoryService.transferAntarGudang(context);
  }
});

registerRoute('INVENTORY_REBUILD', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: false,
  successMessage: 'Kartu Stok dan Stok Gudang berhasil direbuild dari log sumber.',
  handler: function (context) {
    const explicit = normalizeText_(context.get('targetEntitas'));
    const requestedWarehouse = normalizeText_(context.get('warehouse'));
    const access = normalizeWarehouseCode_(context.session && context.session.aksesGudang);
    let target = normalizeRouteWarehouseTarget_(explicit || requestedWarehouse);

    // Tanpa target eksplisit, supervisor satu gudang hanya boleh merebuild
    // gudangnya sendiri. Hanya akses ALL yang boleh merebuild keduanya.
    if (!target) target = access === 'ALL' ? '' : access;

    assertRouteWarehouseAccess_(context, target);

    return InventoryService.rebuildInventoryFromSourceLogs(target || null);
  }
});

registerRoute('OUTBOUND_RECONCILE', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: false,
  successMessage: 'Rekonsiliasi outbound selesai.',
  handler: function (context) {
    const requestedWarehouse = normalizeText_(context.get('warehouse'));
    const rawDryRun = context.get('dryRun');
    const dryRun = rawDryRun === true || normalizeText_(rawDryRun).toUpperCase() === 'TRUE';
    const options = { dryRun: dryRun };
    const requestedTarget = normalizeRouteWarehouseTarget_(requestedWarehouse);
    const targets = requestedTarget ? [requestedTarget] : OPERATIONAL_WAREHOUSE_CODES.slice();
    const allowedTargets = targets.filter(function (code) {
      return routeHasWarehouseAccess_(context.session && context.session.aksesGudang, code);
    });

    if (!allowedTargets.length) {
      throw createAppError(403, 'Akses ditolak untuk gudang tersebut.');
    }

    if (allowedTargets.length === 1) {
      return OutboundService.reconcileWarehouseOutbound(allowedTargets[0], options);
    }

    return allowedTargets.map(function (code) {
      return OutboundService.reconcileWarehouseOutbound(code, options);
    });
  }
});

/* --------------------------------------------------------------------------
 * Modul 4 — Stock Opname
 * ------------------------------------------------------------------------ */

registerRoute('OPNAME_REFRESH_STOK_SISTEM', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: true,
  successMessage: 'Stok_Sistem Stock Opname berhasil disegarkan dari Stok_Gudang.',
  handler: function (context) {
    return OpnameService.refreshOpnameStokSistem(context);
  }
});

registerRoute('OPNAME_CREATE', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: true,
  successMessage: 'Perintah Stock Opname berhasil dibuat.',
  handler: function (context) {
    return OpnameService.createOpnameOrder(context);
  }
});

registerRoute('CANCEL_OPNAME', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: true,
  successMessage: 'Perintah Stock Opname berhasil dibatalkan.',
  handler: function (context) {
    return OpnameService.cancelOpnameOrder(context);
  }
});

registerRoute('OPNAME_PENDING', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: true,
  successMessage: 'Daftar Stock Opname pending berhasil dimuat.',
  handler: function (context) {
    return OpnameService.getPendingOpname(context);
  }
});

registerRoute('OPNAME_DECISION', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: true,
  successMessage: 'Keputusan Stock Opname berhasil disimpan.',
  handler: function (context) {
    return OpnameService.approveOrRejectOpname(context);
  }
});

registerRoute('SYNC_SO_APPSHEET', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: true,
  successMessage: 'Sinkronisasi Stock Opname AppSheet berhasil.',
  handler: function (context) {
    return OpnameService.syncOpnameFromAppSheet(context);
  }
});

registerRoute('SO_DASHBOARD_SUMMARY', {
  requiredRole: 'SUPERVISOR',
  allowFinance: true,
  requireWarehouse: false,
  successMessage: 'Rekap Stock Opname berhasil dimuat.',
  handler: function (context) { return OpnameService.getSoDashboardSummary(context); }
});

registerRoute('SO_DASHBOARD_DECISION', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: false,
  successMessage: 'Keputusan sesi Stock Opname berhasil disimpan.',
  handler: function (context) {
    const target = normalizeRouteWarehouseTarget_(context.get('entitas'));

    if (target) {
      assertRouteWarehouseAccess_(context, target);
    }

    return OpnameService.decideSoDashboardSession(context);
  }
});

registerRoute('SO_REKAP_RESYNC', {
  method: 'POST',
  requiredRole: 'SUPERVISOR',
  requireWarehouse: false,
  successMessage: 'Rekap SO berhasil diselaraskan.',
  handler: function (context) {
    return OpnameService.resyncRekapSoMasterAll_(context);
  }
});

/* --------------------------------------------------------------------------
 * Modul 5 — Manajemen Pengguna (DB_MASTER, khusus SUPERVISOR)
 * ------------------------------------------------------------------------ */

registerRoute('USERS_LIST', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: false,
  successMessage: 'Daftar pengguna berhasil dimuat.',
  handler: function (context) {
    return UserService.getUsersList(context);
  }
});

registerRoute('USERS_CREATE', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: false,
  successMessage: 'Pengguna baru berhasil dibuat.',
  handler: function (context) {
    return UserService.createUser(context);
  }
});

registerRoute('USERS_UPDATE', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: false,
  successMessage: 'Data pengguna berhasil diperbarui.',
  handler: function (context) {
    return UserService.updateUser(context);
  }
});

/* --------------------------------------------------------------------------
 * Modul Arsip Bulanan — snapshot spreadsheet ke Drive (khusus SUPERVISOR)
 * ------------------------------------------------------------------------ */

registerRoute('ARCHIVE_LIST', {
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: false,
  successMessage: 'Daftar arsip bulanan berhasil dimuat.',
  handler: function (context) {
    return archiveList(context);
  }
});

registerRoute('ARCHIVE_PREVIEW', {
  method: 'POST',
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: false,
  successMessage: 'Pratinjau arsip bulanan berhasil dimuat.',
  handler: function (context) {
    return archivePreview(context);
  }
});

registerRoute('RUN_MONTHLY_ARCHIVE', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: false,
  successMessage: 'Proses arsip bulanan selesai dijalankan.',
  handler: function (context) {
    return runMonthlyArchiveJob({
      periodeYYYYMM: context.get('periodeYYYYMM') || context.get('periode') || '',
      dryRun: context.get('dryRun'),
      dibuatOleh: (context.session && context.session.namaLengkap) || 'Sistem WMS'
    });
  }
});

registerRoute('ARCHIVE_TRIGGER_INSTALL', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: false,
  successMessage: 'Trigger arsip bulanan berhasil dipasang.',
  handler: function () {
    return installMonthlyArchiveTrigger();
  }
});

/* --------------------------------------------------------------------------
 * Modul 6 — Pengajuan Pemesanan & Surat Kesepakatan
 * ------------------------------------------------------------------------ */

registerRoute('PROCUREMENT_LIST', {
  requiredRole: 'STAFF',
  allowFinance: true,
  requireWarehouse: true,
  successMessage: 'Daftar pengajuan pemesanan berhasil dimuat.',
  handler: function (context) {
    return ProcurementService.getProcurementList(context);
  }
});

registerRoute('PROCUREMENT_CREATE', {
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Pengajuan pemesanan berhasil dibuat.',
  handler: function (context) {
    return ProcurementService.createProcurement(context);
  }
});

registerRoute('PROCUREMENT_APPROVE', {
  requiredRole: 'SUPERVISOR',
  requireWarehouse: true,
  successMessage: 'Keputusan pengajuan berhasil disimpan.',
  handler: function (context) {
    return ProcurementService.approveProcurement(context);
  }
});

registerRoute('PROCUREMENT_CANCEL', {
  method: 'POST',
  requiredRole: 'SUPERVISOR',
  requireWarehouse: true,
  successMessage: 'Pengajuan berhasil dibatalkan.',
  handler: function (context) {
    return ProcurementService.cancelProcurement(context);
  }
});

registerRoute('PROCUREMENT_GENERATE_PDF_LINK', {
  method: 'POST',
  requiredRole: 'STAFF',
  requireWarehouse: true,
  successMessage: 'Link PDF pengajuan berhasil dibuat.',
  handler: function (context) {
    return ProcurementService.generateProcurementPdfLink(context);
  }
});

/* --------------------------------------------------------------------------
 * Modul HPP — Master_HPP, layer FIFO, valuasi persediaan
 * ------------------------------------------------------------------------ */

registerRoute('HPP_LOOKUP', {
  allowedRoles: ['STAFF', 'SUPERVISOR', 'HOD', 'FINANCE'],
  requireWarehouse: true,
  successMessage: 'HPP SKU berhasil dimuat.',
  handler: function (context) {
    return HppService.lookup(context);
  }
});

registerRoute('HPP_LIST', {
  allowedRoles: ['SUPERVISOR', 'HOD', 'FINANCE'],
  requireWarehouse: true,
  successMessage: 'Daftar HPP berhasil dimuat.',
  handler: function (context) {
    return HppService.list(context);
  }
});

registerRoute('HPP_UPSERT', {
  method: 'POST',
  allowedRoles: ['SUPERVISOR', 'HOD', 'FINANCE'],
  requireWarehouse: true,
  successMessage: 'HPP berhasil disimpan.',
  handler: function (context) {
    return HppService.upsert(context);
  }
});

registerRoute('HPP_INIT_OPENING', {
  method: 'POST',
  allowedRoles: ['SUPERVISOR', 'HOD', 'FINANCE'],
  requireWarehouse: true,
  successMessage: 'Opening balance HPP berhasil dibuat.',
  handler: function (context) {
    return HppService.initOpening(context);
  }
});

registerRoute('HPP_RECONCILE', {
  allowedRoles: ['SUPERVISOR', 'HOD', 'FINANCE'],
  requireWarehouse: true,
  successMessage: 'Rekonsiliasi HPP berhasil dijalankan.',
  handler: function (context) {
    return HppService.reconcile(context);
  }
});

registerRoute('TRANSFER_HPP_RECONCILE', {
  method: 'POST',
  allowedRoles: ['SUPERVISOR', 'HOD', 'FINANCE'],
  requireWarehouse: false,
  successMessage: 'Rekonsiliasi transfer & HPP selesai.',
  handler: function (context) {
    return InventoryService.reconcileTransferAndHpp(context);
  }
});
