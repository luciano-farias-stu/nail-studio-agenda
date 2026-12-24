/* ==========================================================================
   Orquestador principal: Vista Clienta (Lookbook -> Servicios -> Agenda WA),
   caché rápida, correo MailApp + wa.me, PIN en servidor y puente Admin
   ========================================================================== */
(function () {
  const { createAdapter, formatCLP, uid } = window.NailStudioAdapters;
  const Sch = window.NailStudioScheduler;
  const Admin = window.NailStudioAdmin;

  const adapter = createAdapter("auto", {
    defaultData: window.NailStudioData.DEFAULT_STUDIO_DATA,
  });

  const PUBLIC_CACHE_KEY = "nail_studio_public_cache_v1";
  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  const DENSITY_ORDER = ["max", "medium", "clean"];
  const DENSITY_LABELS = {
    max: "Stickers: MAX",
    medium: "Stickers: MED",
    clean: "Stickers: LIMPIO",
  };

  let db = null;
  let remoteReady = false;
  let bookingBusy = false;
  let pinBusy = false;
  let activeFilter = "Todo";
  let activeTab = "lookbook";
  let activeModalItemId = null;

  const state = {
    baseServiceId: null,
    addonIds: [],
    referenceGalleryId: null,
    referenceUrl: "",
    clientEmail: "",
    localPhotoName: "",
    localPhotoObjectUrl: "",
    selectedDate: "",
    selectedSlot: null,
  };

  let adminUnlocked = false;
  let pinBuffer = "";
  let brandTapCount = 0;
  let brandTapTimer = null;
  let lastWhatsAppMessage = "";
  let toastTimer = null;
  let emailBannerTimer = null;

  /* ---------- Caché pública local (solo lectura rápida; nunca guarda datos privados) ---------- */
  function readCachedPublic() {
    try {
      const raw = localStorage.getItem(PUBLIC_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.tenant && Array.isArray(parsed.services) ? parsed : null;
    } catch {
      return null;
    }
  }

  function writeCachedPublic(data) {
    if (!data || !data.tenant) return;
    try {
      const safe = JSON.parse(JSON.stringify(data));
      if (safe.tenant) {
        delete safe.tenant.adminPin;
        delete safe.tenant.ownerEmail;
      }
      safe.bookings = (safe.bookings || []).map((b) => ({
        id: b.id,
        date: b.date,
        startTime: b.startTime,
        endTime: b.endTime,
        durationMin: b.durationMin,
        bufferMin: b.bufferMin,
        status: b.status,
      }));
      safe.manualBlocks = (safe.manualBlocks || []).map((blk) => ({
        id: blk.id,
        date: blk.date,
        startTime: blk.startTime,
        endTime: blk.endTime,
        reason: "Ocupado",
      }));
      localStorage.setItem(PUBLIC_CACHE_KEY, JSON.stringify(safe));
    } catch {
      // ignorar si el navegador bloquea localStorage
    }
  }

  /* ---------- Utilidades ---------- */
  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2800);
  }

  function showAdminEmailFeedback(meta) {
    const existing = document.getElementById("admin-email-feedback");
    clearTimeout(emailBannerTimer);

    const notified = Number(meta?.notifiedCount) || 0;
    const warnings = Array.isArray(meta?.emailWarnings) ? meta.emailWarnings : [];

    if (!meta || (notified === 0 && warnings.length === 0)) {
      if (existing) existing.remove();
      return;
    }

    const adminView = document.getElementById("view-admin");
    if (!adminView) return;

    const hasWarn = warnings.length > 0;
    const bg = hasWarn ? "#fdf1dc" : "#e1f0e6";
    const border = hasWarn ? "#e9cf9c" : "#b8dac3";
    const color = hasWarn ? "#7c4f14" : "#255736";

    const parts = [];
    if (notified > 0) {
      parts.push(
        `Correo automático enviado a ${notified} ${notified === 1 ? "clienta" : "clientas"} con su hora y total CLP.`
      );
    }
    if (hasWarn) {
      parts.push(`Aviso correo: ${warnings.join(" · ")}. Usa el botón de WhatsApp si aplica.`);
    }

    const bar = existing || document.createElement("div");
    bar.id = "admin-email-feedback";
    bar.style.cssText = `max-width:1120px;margin:10px auto 0;padding:10px 14px;border-radius:14px;background:${bg};border:1.5px solid ${border};color:${color};font-size:0.82rem;font-weight:700;display:flex;align-items:center;justify-content:space-between;gap:10px;`;
    bar.innerHTML = `<span>${escapeHtml(parts.join(" "))}</span><button type="button" class="chip-btn" aria-label="Cerrar aviso">✕</button>`;
    bar.querySelector("button").addEventListener("click", () => bar.remove());

    if (!existing) {
      const anchor = adminView.querySelector(".admin-banner");
      if (anchor && anchor.parentNode) {
        anchor.insertAdjacentElement("afterend", bar);
      } else {
        adminView.prepend(bar);
      }
    }

    emailBannerTimer = setTimeout(() => {
      const cur = document.getElementById("admin-email-feedback");
      if (cur) cur.remove();
    }, 9000);
  }

  function updateStorageStatus() {
    const el = document.getElementById("storage-status");
    if (el) el.textContent = adapter.getStatusLabel();
  }

  function showConnectionBanner(msg) {
    let banner = document.getElementById("sync-alert-banner");
    if (!msg) {
      if (banner) banner.remove();
      return;
    }
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "sync-alert-banner";
      banner.style.cssText =
        "max-width:1120px;margin:10px auto 0;padding:10px 14px;border-radius:14px;background:#fdecef;border:1.5px solid #e9b3bf;color:#7f1428;font-size:0.82rem;font-weight:700;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;";
      const main = document.querySelector(".page-shell");
      if (main) main.prepend(banner);
    }
    banner.innerHTML = `<span>${escapeHtml(msg)}</span><button id="btn-retry-sync" type="button" class="chip-btn">Reintentar</button>`;
    banner.querySelector("#btn-retry-sync").addEventListener("click", async () => {
      banner.innerHTML = "<span>Reconectando agenda...</span>";
      await reloadPublicData(true);
    });
  }

  function getServiceById(id) {
    return (db.services || []).find((s) => s.id === id) || null;
  }

  function getGalleryById(id) {
    return (db.gallery || []).find((g) => g.id === id) || null;
  }

  function sanitizeSelection() {
    if (state.baseServiceId) {
      const b = getServiceById(state.baseServiceId);
      if (!b || !b.active || b.isAddon) {
        state.baseServiceId = null;
        state.selectedSlot = null;
      }
    }
    state.addonIds = state.addonIds.filter((id) => {
      const a = getServiceById(id);
      return Boolean(a && a.active && a.isAddon);
    });
    if (state.referenceGalleryId && !getGalleryById(state.referenceGalleryId)) {
      state.referenceGalleryId = null;
    }
  }

  function getSelectionSummary() {
    const base = state.baseServiceId ? getServiceById(state.baseServiceId) : null;
    const addons = state.addonIds.map(getServiceById).filter(Boolean);
    const totalPriceCLP =
      (base ? base.priceCLP : 0) + addons.reduce((acc, a) => acc + a.priceCLP, 0);
    const durationMin =
      (base ? base.durationMin : 0) + addons.reduce((acc, a) => acc + a.durationMin, 0);
    return { base, addons, totalPriceCLP, durationMin };
  }

  function getEstimatedTotalForGalleryItem(item) {
    const base = getServiceById(item.serviceId);
    const addons = (item.addonIds || []).map(getServiceById).filter(Boolean);
    const total = (base ? base.priceCLP : 0) + addons.reduce((a, x) => a + x.priceCLP, 0);
    const duration = (base ? base.durationMin : 0) + addons.reduce((a, x) => a + x.durationMin, 0);
    return { base, addons, total, duration };
  }

  /* ---------- SVG Fallback para Lookbook ---------- */
  function buildNailArtSVG(preset) {
    const configs = {
      "micro-french-cherry": { bg1: "#FBF3EE", bg2: "#F2DCD9", base: "#F6E3DD" },
      "milky-pearls": { bg1: "#FAF1EB", bg2: "#EAD3CB", base: "#FBF4F0" },
      "cat-eye-rose": { bg1: "#F5E2DF", bg2: "#DFBAB8", base: "#DEB3B2" },
      "mini-cherries": { bg1: "#FCEEF0", bg2: "#F2D5D9", base: "#F9ECE7" },
      "aura-blush": { bg1: "#FCF4F0", bg2: "#F3D7D4", base: "#F7EAE4" },
      "baby-boomer": { bg1: "#F8EFEA", bg2: "#E7CEC3", base: "#ECCFC6" },
      "glazed-pearl": { bg1: "#FAF5F1", bg2: "#E9D9CF", base: "#F3E4DB" },
      "nude-cherry-heart": { bg1: "#FAF1EC", bg2: "#EED5D3", base: "#EDD5C9" },
    };

    const c = configs[preset] || configs["milky-pearls"];
    const gradId = `g_${preset}_${Math.random().toString(36).slice(2, 6)}`;
    const nails = [
      { x: 46, y: 112, w: 30, h: 78, rot: -16 },
      { x: 86, y: 84, w: 32, h: 88, rot: -7 },
      { x: 128, y: 74, w: 33, h: 94, rot: 0 },
      { x: 170, y: 88, w: 31, h: 85, rot: 8 },
    ];

    const nailsMarkup = nails
      .map(
        (n) => `
          <g transform="rotate(${n.rot} ${n.x + n.w / 2} ${n.y + n.h / 2})">
            <rect x="${n.x + 3}" y="${n.y + 40}" width="${n.w - 6}" height="${n.h}" rx="12" fill="#EBD0C2"/>
            <rect x="${n.x}" y="${n.y}" width="${n.w}" height="62" rx="${n.w / 2}" fill="${c.base}" stroke="rgba(130,90,82,0.16)" stroke-width="1.2"/>
          </g>`
      )
      .join("");

    return `
      <svg class="nail-svg-fallback" viewBox="0 0 240 264" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="${c.bg1}"/>
            <stop offset="100%" stop-color="${c.bg2}"/>
          </linearGradient>
        </defs>
        <rect width="240" height="264" fill="url(#${gradId})"/>
        ${nailsMarkup}
      </svg>`;
  }

  /* ---------- Tema & Marca ---------- */
  function applyTheme() {
    const t = db.tenant;
    const theme = t.theme || {};
    const root = document.documentElement;
    if (theme.bgCream) root.style.setProperty("--bg-cream", theme.bgCream);
    if (theme.surfaceWhite) root.style.setProperty("--surface", theme.surfaceWhite);
    if (theme.roseDust) root.style.setProperty("--rose-dust", theme.roseDust);
    if (theme.nudeWarm) root.style.setProperty("--nude-warm", theme.nudeWarm);
    if (theme.accentCocoa) root.style.setProperty("--cocoa", theme.accentCocoa);
    if (theme.accentCherry) root.style.setProperty("--cherry", theme.accentCherry);
    if (theme.accentCherrySoft) root.style.setProperty("--cherry-soft", theme.accentCherrySoft);

    const density = DENSITY_ORDER.includes(theme.stickerDensity) ? theme.stickerDensity : "max";
    document.body.setAttribute("data-sticker-density", density);
    document.getElementById("admin-density-label").textContent = DENSITY_LABELS[density];

    document.getElementById("nav-brand-name").textContent = t.brandName;
    document.getElementById("hero-brand-name").textContent = t.brandName;
    document.getElementById("hero-tagline").textContent = t.tagline;
    document.getElementById("hero-address-pill").textContent = t.address;
    document.getElementById("footer-brand-line").textContent = `${t.brandName} · ${t.address}`;
    document.title = `${t.brandName} — Catálogo & Reservas`;
  }

  /* ---------- Lookbook ---------- */
  function renderGallery() {
    const filters = ["Todo", ...new Set((db.gallery || []).map((g) => g.filterCat))];
    if (!filters.includes(activeFilter)) activeFilter = "Todo";

    const filterEl = document.getElementById("gallery-filters");
    const gridEl = document.getElementById("gallery-grid");

    filterEl.innerHTML = filters
      .map(
        (cat) => `
        <button class="filter-pill ${activeFilter === cat ? "is-active" : ""}" type="button" data-filter="${escapeHtml(cat)}">
          ${escapeHtml(cat)}
        </button>`
      )
      .join("");

    filterEl.querySelectorAll(".filter-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeFilter = btn.dataset.filter;
        renderGallery();
      });
    });

    const items = (db.gallery || [])
      .filter((item) => activeFilter === "Todo" || item.filterCat === activeFilter)
      .sort((a, b) => a.order - b.order);

    document.getElementById("hero-count-badge").textContent = db.gallery.length;
    document.getElementById("tab-gallery-count").textContent = db.gallery.length;

    gridEl.innerHTML = items
      .map((item) => {
        const { total } = getEstimatedTotalForGalleryItem(item);
        const badgeClass =
          item.badgeTone === "cherry"
            ? "badge-cherry"
            : item.badgeTone === "nude"
            ? "badge-nude"
            : "badge-blush";
        const isPicked = state.referenceGalleryId === item.id;

        return `
          <button type="button" class="polaroid-card ${item.tilt || "tilt-soft-l"} ${isPicked ? "is-picked" : ""}" data-gallery-id="${escapeHtml(item.id)}">
            <span class="polaroid-tape ${item.tape || "washi-cherry"}" aria-hidden="true"></span>
            ${isPicked ? `<span class="polaroid-badge badge-cherry">ELEGIDO ✓</span>` : item.badge ? `<span class="polaroid-badge ${badgeClass}">${escapeHtml(item.badge)}</span>` : ""}
            <div class="polaroid-media">
              <img
                src="${escapeHtml(item.url)}"
                alt="${escapeHtml(item.title)}"
                class="nail-photo"
                loading="lazy"
                onload="this.classList.add('is-loaded')"
                onerror="this.remove()"
              />
              ${buildNailArtSVG(item.artPreset)}
              ${item.miniSticker ? `<svg class="polaroid-mini-stk stk-deco" aria-hidden="true"><use href="#${item.miniSticker}"/></svg>` : ""}
            </div>
            <h3 class="polaroid-title">${escapeHtml(item.title)}</h3>
            <div class="polaroid-footer">
              <span class="polaroid-price">${formatCLP(total)}</span>
              <span class="polaroid-cat">${escapeHtml(item.filterCat)}</span>
            </div>
          </button>`;
      })
      .join("");

    gridEl.querySelectorAll(".polaroid-card").forEach((card) => {
      card.addEventListener("click", () => openDesignModal(card.dataset.galleryId));
    });
  }

  /* ---------- Servicios ---------- */
  function renderServices() {
    const container = document.getElementById("services-container");
    const refBanner = document.getElementById("selected-ref-inline");
    const refItem = state.referenceGalleryId ? getGalleryById(state.referenceGalleryId) : null;

    if (refItem) {
      refBanner.hidden = false;
      refBanner.innerHTML = `
        <div class="ref-banner-left">
          <img class="ref-banner-thumb" src="${escapeHtml(refItem.url)}" alt="${escapeHtml(refItem.title)}" onerror="this.style.visibility='hidden'" />
          <div>
            <div class="ref-banner-title">Referencia cargada: ${escapeHtml(refItem.title)}</div>
            <div class="ref-banner-sub">Puedes cambiar el servicio base o sumar extras sin perder esta foto.</div>
          </div>
        </div>
        <button id="btn-clear-ref-inline" class="chip-btn" type="button">Quitar</button>`;
      document.getElementById("btn-clear-ref-inline").addEventListener("click", clearGalleryRef);
    } else {
      refBanner.hidden = true;
    }

    const sortedCats = [...(db.categories || [])].sort((a, b) => a.order - b.order);

    container.innerHTML = sortedCats
      .map((cat) => {
        const list = (db.services || [])
          .filter((s) => s.active && s.categoryId === cat.id)
          .sort((a, b) => a.order - b.order);
        if (!list.length) return "";

        return `
          <div>
            <h3 class="service-group-title">
              <span>${escapeHtml(cat.name)}</span>
              <span class="group-badge">${escapeHtml(cat.badge)}</span>
            </h3>
            <div class="service-grid">
              ${list
                .map((srv) => {
                  const selected = srv.isAddon
                    ? state.addonIds.includes(srv.id)
                    : state.baseServiceId === srv.id;

                  return `
                  <button
                    type="button"
                    class="service-card ${srv.isAddon ? "is-addon" : ""} ${selected ? "is-selected" : ""}"
                    data-service-id="${escapeHtml(srv.id)}"
                    data-is-addon="${srv.isAddon ? "1" : "0"}"
                  >
                    <div class="service-card-top">
                      <div class="service-name-wrap">
                        <span class="select-indicator" aria-hidden="true">${selected ? "✓" : ""}</span>
                        <h4 class="service-name">${escapeHtml(srv.name)}</h4>
                      </div>
                      <span class="service-price">${srv.isAddon ? "+" : ""}${formatCLP(srv.priceCLP)}</span>
                    </div>
                    <p class="service-desc">${escapeHtml(srv.description)}</p>
                    <div class="service-meta-row">
                      <span class="duration-chip">⏱ ${srv.isAddon ? "+" : ""}${srv.durationMin} min</span>
                      <div class="service-tags">
                        ${(srv.tags || []).map((t) => `<span class="tiny-tag">${escapeHtml(t)}</span>`).join("")}
                      </div>
                    </div>
                  </button>`;
                })
                .join("")}
            </div>
          </div>`;
      })
      .join("");

    container.querySelectorAll(".service-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sid = btn.dataset.serviceId;
        const isAddon = btn.dataset.isAddon === "1";

        if (isAddon) {
          if (state.addonIds.includes(sid)) {
            state.addonIds = state.addonIds.filter((x) => x !== sid);
          } else {
            state.addonIds.push(sid);
          }
        } else {
          state.baseServiceId = sid;
        }
        state.selectedSlot = null;
        syncUI();
      });
    });

    const { base, addons, totalPriceCLP, durationMin } = getSelectionSummary();
    const summaryText = document.getElementById("services-summary-text");
    const nextBtn = document.getElementById("btn-services-next");

    if (base) {
      summaryText.textContent = `${base.name}${addons.length ? ` + ${addons.length} extra(s)` : ""} · ${formatCLP(totalPriceCLP)} · ${durationMin} min`;
      nextBtn.disabled = false;
    } else {
      summaryText.textContent = "Elige un servicio base (Polygel o Permanente) para ver horarios.";
      nextBtn.disabled = true;
    }
  }

  /* ---------- Agendar ---------- */
  function renderBooking() {
    const { base, addons, totalPriceCLP, durationMin } = getSelectionSummary();
    const banner = document.getElementById("booking-service-banner");
    const dateStrip = document.getElementById("date-strip");
    const slotsGrid = document.getElementById("slots-grid");
    const slotsSub = document.getElementById("slots-subtitle");
    const dateMeta = document.getElementById("booking-date-meta");

    if (!base) {
      const bases = (db.services || []).filter((s) => s.active && !s.isAddon);
      banner.innerHTML = `
        <strong>Primero elige un servicio base:</strong>
        <div class="quick-base-pills">
          ${bases
            .map(
              (s) =>
                `<button type="button" class="quick-base-pill" data-quick-base="${escapeHtml(s.id)}">${escapeHtml(s.name)} · ${formatCLP(s.priceCLP)}</button>`
            )
            .join("")}
        </div>`;
      banner.querySelectorAll("[data-quick-base]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.baseServiceId = btn.dataset.quickBase;
          state.selectedSlot = null;
          syncUI();
        });
      });

      dateStrip.innerHTML = "";
      slotsSub.textContent = "Elige un servicio base arriba para calcular tus horas disponibles.";
      slotsGrid.innerHTML = `<div class="empty-slots-msg">Aquí aparecerán solo los bloques libres compatibles con tu duración.</div>`;
    } else {
      banner.innerHTML = `
        <div class="selected-service-bar">
          <div>
            <strong>${escapeHtml(base.name)}${addons.length ? ` + ${addons.map((a) => escapeHtml(a.name)).join(", ")}` : ""}</strong>
            <small>Duración total: ${durationMin} min (+${db.scheduleConfig.bufferMinutes} min de preparación entre citas) · ${formatCLP(totalPriceCLP)}</small>
          </div>
          <button id="btn-change-services" class="chip-btn" type="button">Cambiar</button>
        </div>`;
      document.getElementById("btn-change-services").addEventListener("click", () => activateTab("services"));

      const dates = Sch.getAvailableDates(db, durationMin);
      const validSelected = dates.find((d) => d.iso === state.selectedDate && d.isOpen && d.slotCount > 0);
      if (!validSelected) {
        const firstAvailable = dates.find((d) => d.isOpen && d.slotCount > 0);
        state.selectedDate = firstAvailable ? firstAvailable.iso : "";
        state.selectedSlot = null;
      }

      dateMeta.textContent = `Calculado para ${durationMin} min (+${db.scheduleConfig.bufferMinutes} min buffer).`;

      dateStrip.innerHTML = dates
        .map((d) => {
          const disabled = !d.isOpen || d.slotCount === 0;
          const isSel = d.iso === state.selectedDate;
          return `
            <button
              type="button"
              class="date-chip ${isSel ? "is-selected" : ""}"
              data-date="${d.iso}"
              ${disabled ? "disabled" : ""}
              role="option"
              aria-selected="${isSel ? "true" : "false"}"
            >
              <span class="date-wd">${d.weekdayShort}</span>
              <span class="date-num">${d.dayNum}</span>
              <span class="date-mo">${d.monthShort}</span>
              <span class="date-slots-badge">${!d.isOpen ? "Cerr." : d.slotCount === 0 ? "Lleno" : `${d.slotCount} hrs`}</span>
            </button>`;
        })
        .join("");

      dateStrip.querySelectorAll(".date-chip:not(:disabled)").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.selectedDate = btn.dataset.date;
          state.selectedSlot = null;
          renderBooking();
          updateChrome();
        });
      });

      if (!state.selectedDate) {
        slotsSub.textContent = "No hay bloques disponibles en los próximos días.";
        slotsGrid.innerHTML = `<div class="empty-slots-msg">Intenta con otro servicio o consulta directo por WhatsApp.</div>`;
      } else {
        const slots = Sch.getAvailableSlots(db, state.selectedDate, durationMin);
        slotsSub.textContent = `${Sch.formatDateLongES(state.selectedDate)} · ${slots.length} bloque(s) libres.`;

        if (state.selectedSlot && !slots.some((s) => s.startTime === state.selectedSlot.startTime)) {
          state.selectedSlot = null;
        }

        if (!slots.length) {
          slotsGrid.innerHTML = `<div class="empty-slots-msg">No quedan bloques suficientes para ${durationMin} min en esta fecha.</div>`;
        } else {
          slotsGrid.innerHTML = slots
            .map((sl) => {
              const isSel = state.selectedSlot && state.selectedSlot.startTime === sl.startTime;
              return `
                <button
                  type="button"
                  class="slot-chip ${isSel ? "is-selected" : ""}"
                  data-start="${sl.startTime}"
                  data-end="${sl.endTime}"
                >
                  <strong>${sl.startTime}</strong>
                  <small>hasta ${sl.endTime}</small>
                </button>`;
            })
            .join("");

          slotsGrid.querySelectorAll(".slot-chip").forEach((btn) => {
            btn.addEventListener("click", () => {
              state.selectedSlot = { startTime: btn.dataset.start, endTime: btn.dataset.end };
              renderBooking();
              updateChrome();
            });
          });
        }
      }
    }

    renderReferencePreview();
    renderTicket();
  }

  function renderReferencePreview() {
    const box = document.getElementById("ref-preview-box");
    const refGallery = state.referenceGalleryId ? getGalleryById(state.referenceGalleryId) : null;

    if (state.localPhotoObjectUrl) {
      box.hidden = false;
      box.innerHTML = `
        <div class="ref-preview-left">
          <img class="ref-preview-img" src="${state.localPhotoObjectUrl}" alt="Referencia subida" />
          <div>
            <div class="ref-preview-title">${escapeHtml(state.localPhotoName || "Foto de referencia")}</div>
            <div class="ref-preview-sub">Vista previa local · Recuerda adjuntarla en WhatsApp</div>
          </div>
        </div>
        <button id="btn-clear-local-photo" class="chip-btn" type="button">Quitar</button>`;
      document.getElementById("btn-clear-local-photo").addEventListener("click", () => {
        clearLocalPhoto();
        renderReferencePreview();
        renderTicket();
      });
    } else if (refGallery) {
      box.hidden = false;
      box.innerHTML = `
        <div class="ref-preview-left">
          <img class="ref-preview-img" src="${escapeHtml(refGallery.url)}" alt="${escapeHtml(refGallery.title)}" onerror="this.style.visibility='hidden'" />
          <div>
            <div class="ref-preview-title">${escapeHtml(refGallery.title)}</div>
            <div class="ref-preview-sub">Referencia del Lookbook (${escapeHtml(refGallery.id)})</div>
          </div>
        </div>
        <button id="btn-clear-gallery-ref" class="chip-btn" type="button">Quitar</button>`;
      document.getElementById("btn-clear-gallery-ref").addEventListener("click", clearGalleryRef);
    } else {
      box.hidden = true;
      box.innerHTML = "";
    }
  }

  function renderTicket() {
    const { base, addons, totalPriceCLP, durationMin } = getSelectionSummary();
    const refGallery = state.referenceGalleryId ? getGalleryById(state.referenceGalleryId) : null;
    const body = document.getElementById("ticket-body");

    const refSummary = state.localPhotoObjectUrl
      ? "Foto propia (enviar en chat)"
      : refGallery
      ? refGallery.title
      : state.referenceUrl
      ? "Link externo"
      : "—";

    const emailRow = state.clientEmail
      ? `<div class="ticket-row"><span>Confirmación a</span><strong>${escapeHtml(state.clientEmail)}</strong></div>`
      : "";

    body.innerHTML = `
      <div class="ticket-row"><span>Servicio base</span><strong>${base ? escapeHtml(base.name) : "Por elegir"}</strong></div>
      <div class="ticket-row"><span>Extras</span><strong>${addons.length ? escapeHtml(addons.map((a) => a.name).join(", ")) : "Ninguno"}</strong></div>
      <div class="ticket-row"><span>Fecha</span><strong>${state.selectedDate && base ? Sch.formatDateLongES(state.selectedDate) : "Por elegir"}</strong></div>
      <div class="ticket-row"><span>Horario</span><strong>${state.selectedSlot ? `${state.selectedSlot.startTime} – ${state.selectedSlot.endTime}` : "Por elegir"}</strong></div>
      <div class="ticket-row"><span>Duración aprox.</span><strong>${durationMin ? `${durationMin} min` : "—"}</strong></div>
      <div class="ticket-row"><span>Referencia</span><strong>${escapeHtml(refSummary)}</strong></div>
      ${emailRow}
      <div class="ticket-total"><span>Total estimado</span><strong>${formatCLP(totalPriceCLP)}</strong></div>`;
  }

  /* ---------- Solicitud + Correo a dueña (MailApp) + WhatsApp (wa.me) ---------- */
  async function handleConfirmBooking() {
    if (bookingBusy) return;

    const errEl = document.getElementById("booking-error");
    const showError = (msg) => {
      errEl.textContent = msg;
      errEl.hidden = false;
      errEl.scrollIntoView({ behavior: "smooth", block: "center" });
    };
    errEl.hidden = true;

    if (!remoteReady && adapter.mode === "gas") {
      return showError("Aún no se sincroniza con la agenda real. Pulsa «Reintentar» arriba.");
    }

    const emailInput = document.getElementById("input-email");
    if (!emailInput) {
      return showError("Falta el campo #input-email en index.html para recibir tu confirmación.");
    }

    const { base, addons, totalPriceCLP, durationMin } = getSelectionSummary();
    const clientName = document.getElementById("input-name").value.trim();
    const rawPhone = document.getElementById("input-phone").value.trim();
    const clientEmail = emailInput.value.trim().toLowerCase();
    const notes = document.getElementById("input-notes").value.trim();
    const refUrl = document.getElementById("input-ref-url").value.trim();

    state.referenceUrl = refUrl;
    state.clientEmail = clientEmail;

    if (!base) return showError("Elige primero un servicio base (Polygel o Permanente).");
    if (!state.selectedDate || !state.selectedSlot) {
      return showError("Selecciona una fecha y un bloque horario disponible.");
    }
    if (clientName.length < 2) return showError("Ingresa tu nombre para registrar la solicitud.");
    if (!Sch.isValidChilePhone(rawPhone)) {
      return showError("Ingresa un número de WhatsApp válido (ej. +56 9 1234 5678).");
    }
    if (!EMAIL_REGEX.test(clientEmail)) {
      emailInput.focus();
      return showError("Ingresa un correo electrónico válido para recibir tu confirmación.");
    }

    const freshSlots = Sch.getAvailableSlots(db, state.selectedDate, durationMin);
    if (!freshSlots.some((s) => s.startTime === state.selectedSlot.startTime)) {
      state.selectedSlot = null;
      renderBooking();
      return showError("Ese bloque ya no está disponible. Elige otro horario libre.");
    }

    const refGallery = state.referenceGalleryId ? getGalleryById(state.referenceGalleryId) : null;
    const referenceLabel = refGallery ? `${refGallery.title} (${refGallery.id})` : "";
    const hadLocalPhoto = Boolean(state.localPhotoObjectUrl);

    const newBooking = {
      id: uid("res"),
      createdAt: new Date().toISOString(),
      date: state.selectedDate,
      startTime: state.selectedSlot.startTime,
      endTime: state.selectedSlot.endTime,
      durationMin,
      bufferMin: db.scheduleConfig.bufferMinutes ?? 15,
      clientName,
      clientPhone: Sch.normalizePhoneDigits(rawPhone),
      clientEmail,
      baseServiceId: base.id,
      baseServiceName: base.name,
      addonIds: addons.map((a) => a.id),
      addonNames: addons.map((a) => a.name),
      referenceGalleryId: refGallery ? refGallery.id : "",
      referenceUrl: refGallery ? "" : refUrl,
      notes,
      totalPriceCLP,
      status: "Pendiente",
      whatsappSent: true,
    };

    const confirmBtn = document.getElementById("btn-confirm-wa");
    const stickyBtn = document.getElementById("sticky-cta");
    const originalBtnHTML = confirmBtn.innerHTML;
    bookingBusy = true;
    confirmBtn.disabled = true;
    stickyBtn.disabled = true;
    confirmBtn.textContent = "Enviando solicitud...";

    let result;
    try {
      result = await adapter.createBooking(newBooking);
      db = result.data;
      writeCachedPublic(db);
    } catch (err) {
      if (err.latestData) {
        db = err.latestData;
        writeCachedPublic(db);
        state.selectedSlot = null;
        syncUI();
      } else if (err.code === "SLOT_TAKEN") {
        state.selectedSlot = null;
        await reloadPublicData(false);
      }
      return showError(err.message || "No se pudo guardar la solicitud.");
    } finally {
      bookingBusy = false;
      confirmBtn.disabled = false;
      stickyBtn.disabled = false;
      confirmBtn.innerHTML = originalBtnHTML;
    }

    const savedBooking = result.booking;
    const waMessage = Sch.buildWhatsAppMessage({
      tenant: db.tenant,
      booking: savedBooking,
      referenceLabel,
      hasLocalPhoto: hadLocalPhoto,
    });
    const waUrl = Sch.buildWhatsAppUrl(db.tenant.whatsappNumber, waMessage);
    lastWhatsAppMessage = waMessage;

    const ownerMailLine =
      adapter.mode === "gas"
        ? result.ownerNotified
          ? "Ya le avisamos por correo al estudio. "
          : "Toca el botón verde de abajo para asegurarte de avisar por WhatsApp. "
        : "";

    document.getElementById("success-summary").innerHTML = `
      <strong>${escapeHtml(savedBooking.baseServiceName)}</strong>${savedBooking.addonNames.length ? " + " + escapeHtml(savedBooking.addonNames.join(", ")) : ""}<br/>
      ${escapeHtml(Sch.formatDateLongES(savedBooking.date))} · <strong>${savedBooking.startTime} – ${savedBooking.endTime}</strong><br/>
      Total a pagar estimado: <strong>${formatCLP(savedBooking.totalPriceCLP)}</strong> · Código: <code>${escapeHtml(savedBooking.id)}</code>
      <div class="flow-info-box">
        <strong>¿Qué sigue?</strong><br/>
1. Tu bloque quedó retenido como <strong>Pendiente</strong>. ${escapeHtml(ownerMailLine)}<br/>
2. Envía el mensaje por <strong>WhatsApp</strong> abajo para notificar directo a la manicurista.<br/>
3. Apenas confirme o rechace tu hora, te llegará un <strong>correo a ${escapeHtml(savedBooking.clientEmail)}</strong> con la confirmación, el horario y el total a pagar.
      </div>`;
    document.getElementById("success-wa-link").href = waUrl;
    document.getElementById("success-modal").hidden = false;

    try {
      window.open(waUrl, "_blank", "noopener");
    } catch {
      // iPhone/Safari puede bloquear el popup automático; el botón verde siempre queda disponible
    }

    state.selectedSlot = null;
    clearLocalPhoto();
    document.getElementById("input-notes").value = "";
    syncUI();
  }

  /* ---------- Navegación ---------- */
  function updateChrome() {
    const { base, addons, totalPriceCLP, durationMin } = getSelectionSummary();
    const stepMap = { lookbook: 0, services: 1, booking: 2 };
    const currentIdx = stepMap[activeTab] ?? 0;

    document.querySelectorAll(".journey-step").forEach((el) => {
      const idx = stepMap[el.dataset.stepNav];
      el.classList.toggle("is-active", el.dataset.stepNav === activeTab);
      el.classList.toggle("is-done", idx < currentIdx || (el.dataset.stepNav === "services" && Boolean(base)));
    });

    document.getElementById("tab-services-badge").hidden = !base;
    document.getElementById("tab-booking-badge").hidden = !state.selectedSlot;

    const kicker = document.getElementById("sticky-kicker");
    const summary = document.getElementById("sticky-summary");
    const cta = document.getElementById("sticky-cta");

    if (activeTab === "booking" && base && state.selectedSlot) {
      kicker.innerHTML = `<span class="cherry-dot"></span> Paso 3 de 3 · Listo`;
      summary.textContent = `${state.selectedDate} · ${state.selectedSlot.startTime} · ${formatCLP(totalPriceCLP)}`;
      cta.textContent = "Solicitar hora";
      cta.onclick = handleConfirmBooking;
    } else if (base) {
      kicker.innerHTML = `<span class="cherry-dot"></span> ${formatCLP(totalPriceCLP)} · ${durationMin} min`;
      summary.textContent = `${base.name}${addons.length ? ` + ${addons.length} extra(s)` : ""}`;
      cta.textContent = activeTab === "booking" ? "Elige un bloque" : "Elegir fecha y hora →";
      cta.onclick = () => {
        if (activeTab !== "booking") activateTab("booking");
        else document.getElementById("date-strip").scrollIntoView({ behavior: "smooth", block: "center" });
      };
    } else {
      kicker.innerHTML = `<span class="cherry-dot"></span> Paso 1 de 3`;
      summary.textContent = "Toca un diseño o elige tu servicio base";
      cta.textContent = activeTab === "services" ? "Elige arriba" : "Elegir servicio →";
      cta.onclick = () => activateTab("services");
    }
  }

  function activateTab(tabName) {
    activeTab = tabName;
    document.querySelectorAll(".folder-tab").forEach((t) => {
      t.classList.toggle("is-active", t.dataset.tab === tabName);
    });
    document.querySelectorAll(".tab-panel").forEach((p) => {
      p.classList.toggle("is-active", p.id === `panel-${tabName}`);
    });
    updateChrome();
    if (tabName === "booking") renderBooking();
    const tabsEl = document.querySelector(".folder-tabs");
    if (tabsEl) tabsEl.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function syncUI() {
    sanitizeSelection();
    renderGallery();
    renderServices();
    renderBooking();
    updateChrome();
    updateStorageStatus();
  }

  /* ---------- Modal Diseño ---------- */
  function openDesignModal(id) {
    const item = getGalleryById(id);
    if (!item) return;
    activeModalItemId = id;
    const { base, addons, total, duration } = getEstimatedTotalForGalleryItem(item);

    document.getElementById("modal-preview").innerHTML = `
      <img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.title)}" class="nail-photo" onload="this.classList.add('is-loaded')" onerror="this.remove()" />
      ${buildNailArtSVG(item.artPreset)}`;
    document.getElementById("modal-tags").innerHTML = (item.tags || [])
      .map((t) => `<span class="tiny-tag">${escapeHtml(t)}</span>`)
      .join("");
    document.getElementById("modal-title").textContent = item.title;
    document.getElementById("modal-service-meta").textContent =
      `${base ? base.name : "Servicio"} · ${duration} min aprox. · ${formatCLP(total)}`;
    document.getElementById("modal-addons-list").textContent = addons.length
      ? `Incluye: ${addons.map((a) => a.name).join(" + ")}. Podrás cambiar el servicio base o sumar más extras en el siguiente paso.`
      : "Puedes sumar retiro, pedrería o diseño extra antes de elegir tu hora.";

    document.getElementById("design-modal").hidden = false;
  }

  function applyDesignToBooking(goToTab) {
    const item = getGalleryById(activeModalItemId);
    if (!item) return;
    state.baseServiceId = item.serviceId || state.baseServiceId;
    state.addonIds = [...(item.addonIds || [])];
    state.referenceGalleryId = item.id;
    state.selectedSlot = null;
    clearLocalPhoto();
    document.getElementById("design-modal").hidden = true;
    syncUI();
    showToast(`Diseño "${item.title}" cargado ✓`);
    activateTab(goToTab);
  }

  function clearGalleryRef() {
    state.referenceGalleryId = null;
    syncUI();
  }

  function clearLocalPhoto() {
    if (state.localPhotoObjectUrl) URL.revokeObjectURL(state.localPhotoObjectUrl);
    state.localPhotoObjectUrl = "";
    state.localPhotoName = "";
    const fileInput = document.getElementById("input-ref-file");
    if (fileInput) fileInput.value = "";
  }

  /* ---------- PIN validado en servidor y Panel ---------- */
  async function openPinModal() {
    if (adminUnlocked) {
      try {
        if (adapter.mode === "gas") {
          showToast("Actualizando agenda...");
          db = await adapter.refreshAdmin();
          applyTheme();
          syncUI();
        }
      } catch (err) {
        if (err.code === "INVALID_PIN") {
          adminUnlocked = false;
          adapter.clearAdminSession();
        } else {
          showToast(err.message || "No se pudo actualizar la agenda.");
        }
      }
      if (adminUnlocked) {
        setMode("admin");
        return;
      }
    }
    pinBuffer = "";
    updatePinDots();
    const errEl = document.getElementById("pin-error");
    errEl.hidden = true;
    errEl.textContent = "PIN incorrecto. Intenta nuevamente.";
    document.getElementById("pin-modal").hidden = false;
  }

  function closePinModal() {
    document.getElementById("pin-modal").hidden = true;
    pinBuffer = "";
    pinBusy = false;
  }

  function updatePinDots() {
    document.querySelectorAll("#pin-dots span").forEach((dot, i) => {
      dot.classList.toggle("is-filled", i < pinBuffer.length);
    });
  }

  async function handlePinDigit(digit) {
    if (pinBusy || pinBuffer.length >= 4) return;
    pinBuffer += digit;
    updatePinDots();
    const errEl = document.getElementById("pin-error");
    errEl.hidden = true;

    if (pinBuffer.length === 4) {
      pinBusy = true;
      try {
        if (adapter.mode === "gas") showToast("Validando PIN...");
        const fullDb = await adapter.verifyPin(pinBuffer);
        db = fullDb;
        remoteReady = true;
        adminUnlocked = true;
        showConnectionBanner("");
        closePinModal();
        applyTheme();
        syncUI();
        setMode("admin");
        showToast("Panel desbloqueado ✓");
      } catch (err) {
        const card = document.getElementById("pin-dialog-card");
        card.classList.remove("shake");
        void card.offsetWidth;
        card.classList.add("shake");
        errEl.textContent = err.message || "PIN incorrecto. Intenta nuevamente.";
        errEl.hidden = false;
        setTimeout(() => {
          pinBuffer = "";
          updatePinDots();
        }, 280);
      } finally {
        pinBusy = false;
      }
    }
  }

  function setMode(mode) {
    const isAdmin = mode === "admin";
    document.getElementById("view-client").classList.toggle("is-active", !isAdmin);
    document.getElementById("view-admin").classList.toggle("is-active", isAdmin);
    document.getElementById("sticky-bar").style.display = isAdmin ? "none" : "block";
    if (!isAdmin) showAdminEmailFeedback(null);
    if (isAdmin && Admin) Admin.render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function reloadPublicData(notify) {
    try {
      if (adapter.mode === "gas" && notify) showToast("Sincronizando agenda...");
      db = await adapter.load();
      writeCachedPublic(db);
      remoteReady = true;
      showConnectionBanner("");
      applyTheme();
      syncUI();
      if (notify) showToast("Agenda sincronizada ✓");
    } catch (err) {
      remoteReady = false;
      showConnectionBanner(err.message || "No se pudo conectar con Google Sheets.");
    }
  }

  /* ---------- Eventos ---------- */
  function bindEvents() {
    document.querySelectorAll(".folder-tab").forEach((btn) => {
      btn.addEventListener("click", () => activateTab(btn.dataset.tab));
    });
    document.querySelectorAll("[data-go-tab]").forEach((btn) => {
      btn.addEventListener("click", () => activateTab(btn.dataset.goTab));
    });
    document.querySelectorAll("[data-step-nav]").forEach((btn) => {
      btn.addEventListener("click", () => activateTab(btn.dataset.stepNav));
    });

    document.getElementById("btn-top-book").addEventListener("click", () => {
      activateTab(state.baseServiceId ? "booking" : "services");
    });
    document.getElementById("btn-services-next").addEventListener("click", () => {
      if (state.baseServiceId) activateTab("booking");
    });

    document.getElementById("nav-brand-trigger").addEventListener("click", () => {
      brandTapCount++;
      clearTimeout(brandTapTimer);
      if (brandTapCount >= 3) {
        brandTapCount = 0;
        openPinModal();
        return;
      }
      brandTapTimer = setTimeout(() => {
        brandTapCount = 0;
      }, 600);
    });

    document.getElementById("btn-open-admin-footer").addEventListener("click", openPinModal);
    document.getElementById("btn-back-client").addEventListener("click", () => setMode("client"));

    const refreshBtn = document.getElementById("btn-admin-refresh");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", async () => {
        try {
          showToast("Actualizando desde Sheets...");
          db = await adapter.refreshAdmin();
          applyTheme();
          syncUI();
          if (Admin) Admin.render();
          showToast("Agenda actualizada ✓");
        } catch (err) {
          showToast(err.message || "Error al actualizar.");
        }
      });
    }

    document.getElementById("btn-admin-logout").addEventListener("click", async () => {
      adminUnlocked = false;
      adapter.clearAdminSession();
      showAdminEmailFeedback(null);
      setMode("client");
      await reloadPublicData(false);
      showToast("Panel bloqueado ✓");
    });

    document.getElementById("btn-admin-density").addEventListener("click", async () => {
      db.tenant.theme = db.tenant.theme || {};
      const prevDensity = db.tenant.theme.stickerDensity || "max";
      const next = DENSITY_ORDER[(DENSITY_ORDER.indexOf(prevDensity) + 1) % DENSITY_ORDER.length];
      db.tenant.theme.stickerDensity = next;
      try {
        db = await adapter.save(db);
        writeCachedPublic(db);
        applyTheme();
        const sel = document.getElementById("set-density");
        if (sel) sel.value = next;
        showToast(`Modo visual: ${next.toUpperCase()}`);
      } catch (err) {
        db.tenant.theme.stickerDensity = prevDensity;
        applyTheme();
        showToast(err.message || "No se pudo guardar el estilo.");
      }
    });

    document.getElementById("btn-reset-demo").addEventListener("click", async () => {
      if (!confirm("¿Restaurar todos los datos demo? Se perderán cambios no exportados.")) return;
      try {
        db = await adapter.reset();
        writeCachedPublic(db);
        state.baseServiceId = null;
        state.addonIds = [];
        state.referenceGalleryId = null;
        state.selectedSlot = null;
        applyTheme();
        syncUI();
        if (Admin) Admin.render();
        showToast("Datos demo restaurados ✓");
      } catch (err) {
        showToast(err.message || "Error al restaurar datos.");
      }
    });

    const bookingForm = document.getElementById("booking-form");
    if (bookingForm) {
      bookingForm.addEventListener("submit", (e) => {
        e.preventDefault();
        handleConfirmBooking();
      });
    }

    const emailInput = document.getElementById("input-email");
    if (emailInput) {
      emailInput.addEventListener("input", (e) => {
        state.clientEmail = e.target.value.trim().toLowerCase();
        renderTicket();
      });
    }

    document.getElementById("input-ref-url").addEventListener("input", (e) => {
      state.referenceUrl = e.target.value.trim();
      renderTicket();
    });

    document.getElementById("input-ref-file").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      clearLocalPhoto();
      state.localPhotoName = file.name;
      state.localPhotoObjectUrl = URL.createObjectURL(file);
      state.referenceGalleryId = null;
      renderReferencePreview();
      renderGallery();
      renderTicket();
    });

    document.getElementById("btn-confirm-wa").addEventListener("click", handleConfirmBooking);

    document.getElementById("modal-pick-btn").addEventListener("click", () => applyDesignToBooking("booking"));
    document.getElementById("modal-extras-btn").addEventListener("click", () => applyDesignToBooking("services"));
    document.getElementById("modal-close").addEventListener("click", () => {
      document.getElementById("design-modal").hidden = true;
    });
    document.getElementById("design-modal").addEventListener("click", (e) => {
      if (e.target.id === "design-modal") document.getElementById("design-modal").hidden = true;
    });

    document.getElementById("pin-close").addEventListener("click", closePinModal);
    document.getElementById("pin-modal").addEventListener("click", (e) => {
      if (e.target.id === "pin-modal") closePinModal();
    });
    document.getElementById("pin-pad").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      if (btn.dataset.digit) handlePinDigit(btn.dataset.digit);
      else if (btn.dataset.action === "clear") {
        pinBuffer = "";
        updatePinDots();
      } else if (btn.dataset.action === "back") {
        pinBuffer = pinBuffer.slice(0, -1);
        updatePinDots();
      }
    });

    document.getElementById("success-close").addEventListener("click", () => {
      document.getElementById("success-modal").hidden = true;
    });
    document.getElementById("success-done-btn").addEventListener("click", () => {
      document.getElementById("success-modal").hidden = true;
    });
    document.getElementById("success-copy-btn").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(lastWhatsAppMessage);
        showToast("Mensaje copiado ✓");
      } catch {
        showToast("Abre el botón verde de WhatsApp");
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        document.getElementById("design-modal").hidden = true;
        document.getElementById("success-modal").hidden = true;
        closePinModal();
        if (Admin) Admin.handleEscape();
        return;
      }
      if (!document.getElementById("pin-modal").hidden) {
        if (/^[0-9]$/.test(e.key)) handlePinDigit(e.key);
        else if (e.key === "Backspace") {
          pinBuffer = pinBuffer.slice(0, -1);
          updatePinDots();
        }
      }
    });

    window.addEventListener("hashchange", () => {
      if (window.location.hash === "#admin") openPinModal();
    });
  }

  async function init() {
    // Render instantáneo con caché local mientras responde Google Sheets en segundo plano
    db =
      readCachedPublic() ||
      JSON.parse(JSON.stringify(window.NailStudioData.DEFAULT_STUDIO_DATA));
    applyTheme();
    syncUI();

    if (Admin) {
      Admin.init({
        getDb: () => db,
        saveDb: async (nextDb) => {
          db = await adapter.save(nextDb);
          writeCachedPublic(db);
          updateStorageStatus();
          const meta = adapter.getLastSaveMeta ? adapter.getLastSaveMeta() : null;
          showAdminEmailFeedback(meta);
        },
        importJson: async (text) => {
          db = await adapter.importJson(text);
          writeCachedPublic(db);
          applyTheme();
          syncUI();
          updateStorageStatus();
        },
        onDataChange: () => {
          applyTheme();
          syncUI();
        },
        showToast,
      });
    }

    bindEvents();
    await reloadPublicData(false);
    if (window.location.hash === "#admin") openPinModal();
  }

  document.addEventListener("DOMContentLoaded", init);
})();