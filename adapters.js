/* ==========================================================================
   Adaptadores de persistencia: Modo Local y Modo Google Sheets + MailApp
   ========================================================================== */
window.NailStudioAdapters = (function () {
  // ▼▼▼ PEGA AQUÍ TU URL /exec DE GOOGLE APPS SCRIPT ▼▼▼
  const DEFAULT_GAS_ENDPOINT = "https://script.google.com/macros/s/AKfycbz6sE86hD0A38P1GKH1nHW_dX6-92X6qQyG92jRJX7-vSsHwyiDwxSmCn4WC6wB_5q2-w/exec";
  // ▲▲▲ Ejemplo: "https://script.google.com/macros/s/AKfycb.../exec" ▲▲▲

  const LOCAL_STORAGE_KEY = "nail_studio_db_v1";
  const GAS_URL_OVERRIDE_KEY = "nail_studio_gas_url_v1";

  function formatCLP(value) {
    const num = Math.round(Number(value) || 0);
    return "$" + num.toLocaleString("es-CL");
  }

  function uid(prefix = "id") {
    const rand = Math.random().toString(36).slice(2, 7);
    const ts = Date.now().toString(36).slice(-4);
    return `${prefix}_${ts}${rand}`;
  }

  function todayISO() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function isValidGasUrl(url) {
    return /^https:\/\/script\.google\.com\/macros\/s\/.+\/exec(\?.*)?$/i.test(
      String(url || "").trim()
    );
  }

  function resolveGasEndpoint() {
    try {
      const saved = String(localStorage.getItem(GAS_URL_OVERRIDE_KEY) || "").trim();
      if (isValidGasUrl(saved)) return saved;
    } catch {
      // ignorar
    }
    const fixed = String(DEFAULT_GAS_ENDPOINT || "").trim();
    if (isValidGasUrl(fixed)) return fixed;
    return "";
  }

  function validateDbShape(parsed) {
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !parsed.tenant ||
      !parsed.scheduleConfig ||
      !Array.isArray(parsed.services) ||
      !Array.isArray(parsed.gallery) ||
      !Array.isArray(parsed.bookings)
    ) {
      throw new Error("El archivo JSON no tiene la estructura válida del estudio.");
    }
    if (!Array.isArray(parsed.manualBlocks)) parsed.manualBlocks = [];
    if (!Array.isArray(parsed.categories)) parsed.categories = [];
    return parsed;
  }

  /* ---------- Adaptador Local ---------- */
  function createLocalAdapter(defaultData) {
    let lastSaveMeta = { notifiedCount: 0, emailWarnings: [] };

    function readLocal() {
      try {
        const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
        if (!raw) {
          const seeded = deepClone(defaultData);
          localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(seeded));
          return seeded;
        }
        return validateDbShape(JSON.parse(raw));
      } catch {
        const seeded = deepClone(defaultData);
        localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(seeded));
        return seeded;
      }
    }

    function writeLocal(nextDb) {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(nextDb));
      if (nextDb.tenant?.gasEndpoint && isValidGasUrl(nextDb.tenant.gasEndpoint)) {
        localStorage.setItem(GAS_URL_OVERRIDE_KEY, nextDb.tenant.gasEndpoint.trim());
      } else if (nextDb.tenant && !nextDb.tenant.gasEndpoint) {
        localStorage.removeItem(GAS_URL_OVERRIDE_KEY);
      }
      return deepClone(nextDb);
    }

    return {
      mode: "local",
      getStatusLabel() {
        return "Modo local (localStorage). Pega tu URL /exec en adapters.js para sincronizar y enviar correos.";
      },
      getLastSaveMeta() {
        return lastSaveMeta;
      },
      async load() {
        return readLocal();
      },
      async save(nextDb) {
        lastSaveMeta = { notifiedCount: 0, emailWarnings: [] };
        return writeLocal(nextDb);
      },
      async createBooking(newBooking) {
        const cur = readLocal();
        const Sch = window.NailStudioScheduler;
        const defaultBuffer =
          cur.scheduleConfig?.bufferMinutes !== undefined &&
          cur.scheduleConfig?.bufferMinutes !== null &&
          cur.scheduleConfig?.bufferMinutes !== ""
            ? Math.max(0, Number(cur.scheduleConfig.bufferMinutes) || 0)
            : 15;

        const cs = Sch.parseTimeToMin(newBooking.startTime);
        const ce = Sch.parseTimeToMin(newBooking.endTime);
        const cBuf =
          typeof newBooking.bufferMin === "number" ? newBooking.bufferMin : defaultBuffer;

        const bookingConflict = (cur.bookings || []).some((b) => {
          if (b.date !== newBooking.date || b.status === "Cancelada") return false;
          const bs = Sch.parseTimeToMin(b.startTime);
          const be = Sch.parseTimeToMin(b.endTime);
          const bBuf = typeof b.bufferMin === "number" ? b.bufferMin : defaultBuffer;
          return cs < be + bBuf && ce + cBuf > bs;
        });

        const blockConflict = (cur.manualBlocks || []).some((blk) => {
          if (blk.date !== newBooking.date) return false;
          const ks = Sch.parseTimeToMin(blk.startTime);
          const ke = Sch.parseTimeToMin(blk.endTime);
          return cs < ke && ce > ks;
        });

        if (bookingConflict || blockConflict) {
          const err = new Error("Ese bloque ya está ocupado. Elige otro horario.");
          err.code = "SLOT_TAKEN";
          err.latestData = cur;
          throw err;
        }
        cur.bookings.push(newBooking);
        return {
          booking: deepClone(newBooking),
          data: writeLocal(cur),
          ownerNotified: false,
          ownerEmailError: "",
        };
      },
      async verifyPin(pin) {
        const cur = readLocal();
        const expected = String(cur.tenant?.adminPin || "1234");
        if (String(pin || "").trim() !== expected) {
          const err = new Error("PIN incorrecto. Intenta nuevamente.");
          err.code = "INVALID_PIN";
          throw err;
        }
        return cur;
      },
      async refreshAdmin() {
        return readLocal();
      },
      clearAdminSession() {},
      async reset() {
        return writeLocal(deepClone(defaultData));
      },
      async importJson(text) {
        return writeLocal(validateDbShape(JSON.parse(text)));
      },
    };
  }

  /* ---------- Adaptador Google Sheets + MailApp ---------- */
  function createGasAdapter(endpoint, defaultData) {
    let sessionPin = "";
    let knownBookingIds = new Set();
    let knownBlockIds = new Set();
    let lastSaveMeta = { notifiedCount: 0, emailWarnings: [] };

    function trackIds(db) {
      knownBookingIds = new Set((db.bookings || []).map((b) => String(b.id)));
      knownBlockIds = new Set((db.manualBlocks || []).map((blk) => String(blk.id)));
    }

    async function gasGet(action = "getPublicState") {
      const sep = endpoint.includes("?") ? "&" : "?";
      const url = `${endpoint}${sep}action=${encodeURIComponent(action)}&t=${Date.now()}`;
      let res;
      try {
        res = await fetch(url, { method: "GET", redirect: "follow" });
      } catch {
        throw new Error("Sin conexión con Google Sheets. Revisa tu internet.");
      }
      let json;
      try {
        json = await res.json();
      } catch {
        throw new Error(
          "Respuesta inválida de Apps Script. Confirma que el acceso sea 'Cualquier persona' y la URL termine en /exec."
        );
      }
      if (!json || !json.ok) {
        const err = new Error((json && json.error) || "Error al leer la agenda.");
        err.code = json && json.code;
        err.latestData = json && json.data;
        throw err;
      }
      return json;
    }

    async function gasPost(payload) {
      let res;
      try {
        res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify(payload),
          redirect: "follow",
        });
      } catch {
        throw new Error("No se pudo conectar con Google Sheets. Revisa tu conexión.");
      }
      let json;
      try {
        json = await res.json();
      } catch {
        throw new Error(
          "Apps Script devolvió un error HTML. Verifica que la implementación esté en 'Cualquier persona'."
        );
      }
      if (!json || !json.ok) {
        const err = new Error((json && json.error) || "No se pudo completar la operación.");
        err.code = json && json.code;
        err.latestData = json && json.data;
        throw err;
      }
      return json;
    }

    function ensureEndpointField(data) {
      if (data && data.tenant && !data.tenant.gasEndpoint) {
        data.tenant.gasEndpoint = endpoint;
      }
      return data;
    }

    return {
      mode: "gas",
      getStatusLabel() {
        return "Conectado en vivo a Google Sheets (anti-choques + correos MailApp activos).";
      },
      getLastSaveMeta() {
        return lastSaveMeta;
      },
      async load() {
        const res = await gasGet("getPublicState");
        if (res.needsSeed) {
          const seedPayload = deepClone(defaultData);
          if (!seedPayload.tenant.gasEndpoint) seedPayload.tenant.gasEndpoint = endpoint;
          const seededRes = await gasPost({ action: "bootstrapSeed", data: seedPayload });
          return ensureEndpointField(seededRes.data);
        }
        return ensureEndpointField(res.data);
      },
      async createBooking(newBooking) {
        const res = await gasPost({ action: "createBooking", booking: newBooking });
        return {
          booking: res.booking,
          data: ensureEndpointField(res.data),
          ownerNotified: Boolean(res.ownerNotified),
          ownerEmailError: res.ownerEmailError || "",
        };
      },
      async verifyPin(pin) {
        const cleanPin = String(pin || "").trim();
        const res = await gasPost({ action: "verifyPin", pin: cleanPin });
        sessionPin = cleanPin;
        const fullDb = ensureEndpointField(res.data);
        trackIds(fullDb);
        return fullDb;
      },
      async refreshAdmin() {
        if (!sessionPin) {
          const err = new Error("Sesión bloqueada.");
          err.code = "INVALID_PIN";
          throw err;
        }
        const res = await gasPost({ action: "getAdminState", pin: sessionPin });
        const fullDb = ensureEndpointField(res.data);
        trackIds(fullDb);
        return fullDb;
      },
      clearAdminSession() {
        sessionPin = "";
        knownBookingIds = new Set();
        knownBlockIds = new Set();
      },
      async save(nextDb, opts = {}) {
        if (!sessionPin) {
          const err = new Error("Sesión expirada. Vuelve a ingresar tu PIN.");
          err.code = "INVALID_PIN";
          throw err;
        }

        const nextBookingIds = new Set((nextDb.bookings || []).map((b) => String(b.id)));
        const deletedBookingIds = [...knownBookingIds].filter((id) => !nextBookingIds.has(id));

        const nextBlockIds = new Set((nextDb.manualBlocks || []).map((blk) => String(blk.id)));
        const deletedBlockIds = [...knownBlockIds].filter((id) => !nextBlockIds.has(id));

        const res = await gasPost({
          action: "saveAdminSnapshot",
          pin: sessionPin,
          data: nextDb,
          deletedBookingIds,
          deletedBlockIds,
          replaceAll: Boolean(opts.replaceAll),
        });

        lastSaveMeta = {
          notifiedCount: Number(res.notifiedCount) || 0,
          emailWarnings: Array.isArray(res.emailWarnings) ? res.emailWarnings : [],
        };

        const updatedPin = String(res.data?.tenant?.adminPin || "").trim();
        if (/^\d{4}$/.test(updatedPin)) sessionPin = updatedPin;

        if (nextDb.tenant?.gasEndpoint && isValidGasUrl(nextDb.tenant.gasEndpoint)) {
          try {
            localStorage.setItem(GAS_URL_OVERRIDE_KEY, nextDb.tenant.gasEndpoint.trim());
          } catch {
            // ignorar
          }
        } else if (nextDb.tenant && !String(nextDb.tenant.gasEndpoint || "").trim()) {
          try {
            localStorage.removeItem(GAS_URL_OVERRIDE_KEY);
          } catch {
            // ignorar
          }
        }

        const freshDb = ensureEndpointField(res.data);
        trackIds(freshDb);
        return freshDb;
      },
      async reset() {
        if (!sessionPin) {
          const err = new Error("Sesión expirada. Vuelve a ingresar tu PIN.");
          err.code = "INVALID_PIN";
          throw err;
        }
        const seedPayload = deepClone(defaultData);
        seedPayload.tenant.gasEndpoint = endpoint;
        const res = await gasPost({
          action: "resetDemo",
          pin: sessionPin,
          data: seedPayload,
        });
        lastSaveMeta = { notifiedCount: 0, emailWarnings: [] };
        sessionPin = String(res.data?.tenant?.adminPin || "1234").trim();
        const freshDb = ensureEndpointField(res.data);
        trackIds(freshDb);
        return freshDb;
      },
      async importJson(text) {
        return this.save(validateDbShape(JSON.parse(text)), { replaceAll: true });
      },
    };
  }

  function createAdapter(requestedMode, options = {}) {
    const defaultData = options.defaultData;
    const endpoint = resolveGasEndpoint();
    if ((requestedMode === "gas" || requestedMode === "auto") && endpoint) {
      return createGasAdapter(endpoint, defaultData);
    }
    return createLocalAdapter(defaultData);
  }

  return { createAdapter, isValidGasUrl, formatCLP, uid, todayISO };
})();
