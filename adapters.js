/* ==========================================================================
   Adaptadores de persistencia: Modo Local (localStorage) y Modo Google Sheets
   ========================================================================== */
window.NailStudioAdapters = (function () {
  // ▼▼▼ PEGA AQUÍ TU URL /exec DE GOOGLE APPS SCRIPT (ETAPA 4) ▼▼▼
  const DEFAULT_GAS_ENDPOINT = "https://script.google.com/macros/s/AKfycbwCLItyU8IxMlwVus7bVwaYELxteMf5Ti5TUN8Cs9ejMTU26Z4krlFwlXAOmOpVskOJGQ/exec";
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
    const fixed = String(DEFAULT_GAS_ENDPOINT || "").trim();
    if (isValidGasUrl(fixed)) return fixed;
    try {
      const saved = String(localStorage.getItem(GAS_URL_OVERRIDE_KEY) || "").trim();
      if (isValidGasUrl(saved)) return saved;
    } catch {
      // ignorar si localStorage no está disponible
    }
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

  /* ---------- Adaptador Local (sin servidor) ---------- */
  function createLocalAdapter(defaultData) {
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
        return "Modo local (localStorage). Pega tu URL /exec en adapters.js o Ajustes para sincronizar entre celulares.";
      },
      async load() {
        return readLocal();
      },
      async save(nextDb) {
        return writeLocal(nextDb);
      },
      async createBooking(newBooking) {
        const cur = readLocal();
        const conflict = cur.bookings.some((b) => {
          if (b.date !== newBooking.date || b.status === "Cancelada") return false;
          const Sch = window.NailStudioScheduler;
          const bs = Sch.parseTimeToMin(b.startTime);
          const be = Sch.parseTimeToMin(b.endTime);
          const cs = Sch.parseTimeToMin(newBooking.startTime);
          const ce = Sch.parseTimeToMin(newBooking.endTime);
          const bb = Number(b.bufferMin) || 0;
          const cb = Number(newBooking.bufferMin) || 0;
          return cs < be + bb && ce + cb > bs;
        });
        if (conflict) {
          const err = new Error("Ese bloque ya está ocupado. Elige otro horario.");
          err.code = "SLOT_TAKEN";
          err.latestData = cur;
          throw err;
        }
        cur.bookings.push(newBooking);
        const savedDb = writeLocal(cur);
        return { booking: deepClone(newBooking), data: savedDb };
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
        const seeded = deepClone(defaultData);
        return writeLocal(seeded);
      },
      async importJson(text) {
        const parsed = validateDbShape(JSON.parse(text));
        return writeLocal(parsed);
      },
    };
  }

  /* ---------- Adaptador Google Sheets (Etapa 4) ---------- */
  function createGasAdapter(endpoint, defaultData) {
    let sessionPin = ""; // solo vive en RAM (se limpia al recargar o bloquear)
    let knownBookingIds = new Set();
    let knownBlockIds = new Set();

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
        // Content-Type text/plain evita el preflight CORS que Apps Script no soporta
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
        return "Conectado en vivo a Google Sheets (anti-choques activo).";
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

        // Si cambió el PIN en Ajustes, actualizar el PIN en memoria
        const updatedPin = String(res.data?.tenant?.adminPin || "").trim();
        if (/^\d{4}$/.test(updatedPin)) {
          sessionPin = updatedPin;
        }

        // Si en Ajustes se guardó otra URL /exec válida, recordarla
        if (nextDb.tenant?.gasEndpoint && isValidGasUrl(nextDb.tenant.gasEndpoint)) {
          try {
            localStorage.setItem(GAS_URL_OVERRIDE_KEY, nextDb.tenant.gasEndpoint.trim());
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
        sessionPin = String(res.data?.tenant?.adminPin || "1234").trim();
        const freshDb = ensureEndpointField(res.data);
        trackIds(freshDb);
        return freshDb;
      },
      async importJson(text) {
        const parsed = validateDbShape(JSON.parse(text));
        return this.save(parsed, { replaceAll: true });
      },
    };
  }

  function createAdapter(requestedMode, options = {}) {
    const defaultData = options.defaultData;
    const endpoint = resolveGasEndpoint();
    if (requestedMode === "gas" && endpoint) {
      return createGasAdapter(endpoint, defaultData);
    }
    if (requestedMode === "auto" && endpoint) {
      return createGasAdapter(endpoint, defaultData);
    }
    return createLocalAdapter(defaultData);
  }

  return { createAdapter, formatCLP, uid, todayISO };
})();