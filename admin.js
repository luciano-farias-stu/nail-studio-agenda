/* ==========================================================================
   Panel Manicurista completo (Etapa 5: MailApp + wa.me + Anti-choques)
   Agenda Día/Semana, Estados, Correo enviado, Rechazo rápido, Plantillas WA,
   Bloqueos, Cita Manual, Ingresos, Editor Catálogo/Galería y Ajustes
   ========================================================================== */
window.NailStudioAdmin = (function () {
  const { formatCLP, uid, todayISO } = window.NailStudioAdapters;
  const Sch = window.NailStudioScheduler;

  const STATUS_LIST = ["Pendiente", "Confirmada", "Completada", "Cancelada"];
  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const DAY_ORDER = [
    { key: "1", label: "Lunes" },
    { key: "2", label: "Martes" },
    { key: "3", label: "Miércoles" },
    { key: "4", label: "Jueves" },
    { key: "5", label: "Viernes" },
    { key: "6", label: "Sábado" },
    { key: "0", label: "Domingo" },
  ];
  const TILTS = ["tilt-left", "tilt-right", "tilt-soft-l", "tilt-soft-r"];
  const TAPES = ["washi-cherry", "washi-stripe", "washi-blush"];
  const STICKERS = ["stk-cherry", "stk-bow", "stk-sparkle", "stk-heart", "stk-polish"];

  let ctx = null;
  let initialized = false;
  let isSaving = false;

  const ui = {
    subTab: "agenda",
    agendaMode: "day", // "day" | "week"
    agendaDate: "",
    statusFilter: "Todas",
    incomeMonth: "",
    catalogSub: "services", // "services" | "gallery"
    waBookingId: null,
    mbTotalTouched: false,
  };

  /* ---------- Helpers ---------- */
  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(url) {
    const clean = String(url || "").trim();
    if (!clean) return "";
    if (/^(javascript|vbscript|data:text\/html)/i.test(clean)) return "";
    return clean;
  }

  function getDb() {
    const db = ctx.getDb();
    if (!Array.isArray(db.manualBlocks)) db.manualBlocks = [];
    if (!Array.isArray(db.bookings)) db.bookings = [];
    if (!Array.isArray(db.categories)) db.categories = [];
    if (!Array.isArray(db.services)) db.services = [];
    if (!Array.isArray(db.gallery)) db.gallery = [];
    return db;
  }

  function shiftISODate(dateISO, deltaDays) {
    const d = Sch.parseISODateLocal(dateISO);
    d.setDate(d.getDate() + deltaDays);
    return Sch.formatDateToISO(d);
  }

  function getWeekDatesISO(anchorISO) {
    const d = Sch.parseISODateLocal(anchorISO);
    const day = d.getDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() + diffToMonday);
    const out = [];
    for (let i = 0; i < 7; i++) {
      const curr = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      out.push(Sch.formatDateToISO(curr));
    }
    return out;
  }

  async function persist(message) {
    if (isSaving) return false;
    isSaving = true;
    try {
      const db = getDb();
      await ctx.saveDb(db);
      ctx.onDataChange();
      if (message) ctx.showToast(message);
      return true;
    } catch (err) {
      ctx.showToast(err?.message || "No se pudo guardar en el servidor.");
      return false;
    } finally {
      isSaving = false;
    }
  }

  function getCategoryById(id) {
    return getDb().categories.find((c) => c.id === id) || null;
  }

  function getServiceById(id) {
    return getDb().services.find((s) => s.id === id) || null;
  }

  function getGalleryById(id) {
    return getDb().gallery.find((g) => g.id === id) || null;
  }

  function hasOverlapWithActiveBooking(dateISO, startMin, endMin) {
    const db = getDb();
    return db.bookings.some((b) => {
      if (b.date !== dateISO || b.status === "Cancelada") return false;
      const bs = Sch.parseTimeToMin(b.startTime);
      const be = Sch.parseTimeToMin(b.endTime);
      return startMin < be && endMin > bs;
    });
  }

  function formatNotifiedBadge(b) {
    const st = String(b.lastNotifiedStatus || "").trim();
    if (!st) return "";
    let title = "Correo automático enviado";
    if (b.clientNotifiedAt) {
      const dt = new Date(b.clientNotifiedAt);
      if (!isNaN(dt.getTime())) {
        title = `Enviado el ${dt.toLocaleString("es-CL", {
          dateStyle: "short",
          timeStyle: "short",
        })}`;
      }
    }
    const text =
      st === "Confirmada"
        ? "Correo enviado · Confirmada ✓"
        : st === "Cancelada"
        ? "Correo enviado · Rechazo ✓"
        : "Correo enviado ✓";
    return `<span class="email-sent-badge" title="${esc(title)}">${esc(text)}</span>`;
  }

  function findFieldWrapper(inputEl) {
    if (!inputEl) return null;
    const node = inputEl.parentElement;
    if (!node || node.tagName === "FORM") return null;
    if (node.querySelectorAll("input, select, textarea").length === 1) {
      return node;
    }
    return null;
  }

  function createSiblingField(anchorWrap, id, labelText, inputAttrs) {
    const tag = anchorWrap ? anchorWrap.tagName.toLowerCase() : "div";
    const wrap = document.createElement(tag);
    if (anchorWrap && anchorWrap.className) wrap.className = anchorWrap.className;
    if (tag === "label") {
      wrap.setAttribute("for", id);
      wrap.innerHTML = `<span class="field-label">${esc(labelText)}</span><input id="${esc(id)}" ${inputAttrs} />`;
    } else {
      wrap.innerHTML = `<label class="field-label" for="${esc(id)}">${esc(labelText)}</label><input id="${esc(id)}" ${inputAttrs} />`;
    }
    return wrap;
  }

  function ensureNotificationSettingsFields() {
    const form = document.getElementById("settings-brand-form");
    if (!form) return;

    const waInput = document.getElementById("set-wa-number");
    const waWrap = findFieldWrapper(waInput);

    if (!document.getElementById("set-owner-email")) {
      const emailField = createSiblingField(
        waWrap,
        "set-owner-email",
        "Correo de la dueña (recibe avisos y botones Confirmar / Rechazar)",
        'type="email" inputmode="email" placeholder="tu.pareja@gmail.com"'
      );
      if (waWrap) {
        waWrap.insertAdjacentElement("afterend", emailField);
      } else {
        const submitBtn = form.querySelector('button[type="submit"]');
        form.insertBefore(emailField, submitBtn || null);
      }
    }

    if (!document.getElementById("set-public-site-url")) {
      const emailWrap = findFieldWrapper(document.getElementById("set-owner-email")) || waWrap;
      const urlField = createSiblingField(
        emailWrap,
        "set-public-site-url",
        "URL pública de tu web (botón «Elegir otro horario» en rechazos)",
        'type="url" inputmode="url" placeholder="https://tu-usuario.github.io/tu-repo/"'
      );
      if (emailWrap) {
        emailWrap.insertAdjacentElement("afterend", urlField);
      } else {
        const submitBtn = form.querySelector('button[type="submit"]');
        form.insertBefore(urlField, submitBtn || null);
      }
    }
  }

  function ensureManualBookingEmailField() {
    if (document.getElementById("mb-email")) return;
    const phoneInput = document.getElementById("mb-phone");
    const phoneWrap = findFieldWrapper(phoneInput);
    if (!phoneWrap) return;

    const emailField = createSiblingField(
      phoneWrap,
      "mb-email",
      "Correo clienta (opcional, para avisos MailApp)",
      'type="email" inputmode="email" placeholder="clienta@gmail.com"'
    );
    phoneWrap.insertAdjacentElement("afterend", emailField);
  }

  function confirmStatusChangeIfCancel(booking, nextStatus) {
    if (nextStatus !== "Cancelada" || booking.status === "Cancelada") return true;
    const isReject = booking.status === "Pendiente";
    const mailNote = booking.clientEmail
      ? `\n\nSe enviará un correo automático de rechazo/cancelación a ${booking.clientEmail}.`
      : "\n\n(Esta cita no tiene correo registrado; recuerda avisarle por WhatsApp).";
    return confirm(
      `¿${isReject ? "Rechazar" : "Cancelar"} la cita de ${booking.clientName} (${booking.date} ${booking.startTime})? Se liberará ese bloque para otras clientas.${mailNote}`
    );
  }

  /* ---------- KPI Ribbon superior ---------- */
  function renderTopKpis() {
    const db = getDb();
    const today = todayISO();
    const monthPrefix = today.slice(0, 7);

    const todayDone = db.bookings
      .filter((b) => b.date === today && b.status === "Completada")
      .reduce((a, b) => a + (Number(b.totalPriceCLP) || 0), 0);
    const monthDone = db.bookings
      .filter((b) => b.date.startsWith(monthPrefix) && b.status === "Completada")
      .reduce((a, b) => a + (Number(b.totalPriceCLP) || 0), 0);
    const pendingCount = db.bookings.filter((b) => b.status === "Pendiente").length;
    const confirmedCount = db.bookings.filter((b) => b.status === "Confirmada").length;

    document.getElementById("admin-kpi-grid").innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Recaudado hoy</div>
        <div class="kpi-value accent">${formatCLP(todayDone)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Mes actual</div>
        <div class="kpi-value">${formatCLP(monthDone)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Pendientes</div>
        <div class="kpi-value accent">${pendingCount}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Confirmadas</div>
        <div class="kpi-value">${confirmedCount}</div>
      </div>`;
  }

  /* ---------- AGENDA (Día / Semana) ---------- */
  function buildBookingCardHTML(b, showDate) {
    const statusKey = String(b.status || "Pendiente").toLowerCase();
    const extrasTxt = b.addonNames?.length ? ` + ${b.addonNames.join(", ")}` : "";
    const hasRef = Boolean(b.referenceGalleryId || b.referenceUrl || b.notes);
    const notifiedBadge = formatNotifiedBadge(b);

    let quickAdvance = "";
    if (b.status === "Pendiente") {
      quickAdvance = `
        <button type="button" class="mini-btn mini-btn-ok" data-adm-action="set-status" data-id="${esc(b.id)}" data-status="Confirmada">✓ Confirmar</button>
        <button type="button" class="mini-btn mini-btn-reject" data-adm-action="reject-booking" data-id="${esc(b.id)}">✕ Rechazar</button>`;
    } else if (b.status === "Confirmada") {
      quickAdvance = `
        <button type="button" class="mini-btn mini-btn-done" data-adm-action="set-status" data-id="${esc(b.id)}" data-status="Completada">✓ Completar</button>
        <button type="button" class="mini-btn mini-btn-reject" data-adm-action="reject-booking" data-id="${esc(b.id)}">✕ Cancelar</button>`;
    }

    const emailLine = b.clientEmail
      ? `<div class="agenda-email" style="font-size:0.74rem;color:var(--cocoa-soft);margin-top:2px;overflow-wrap:anywhere;">${esc(b.clientEmail)}</div>`
      : b.status === "Pendiente"
      ? `<div class="agenda-email" style="font-size:0.72rem;color:var(--cocoa-soft);margin-top:2px;opacity:0.75;">(sin correo registrado)</div>`
      : "";

    return `
      <article class="agenda-card status-${esc(statusKey)}">
        <div class="agenda-card-top">
          <div class="agenda-time-col">
            <span class="agenda-time">${esc(b.startTime)} – ${esc(b.endTime)}</span>
            <span class="agenda-duration">${showDate ? esc(b.date) + " · " : ""}${Number(b.durationMin) || 0} min</span>
          </div>

          <div class="agenda-info" style="min-width:0;">
            <div class="agenda-client" style="flex-wrap:wrap;">
              <span>${esc(b.clientName)}</span>
              <span class="agenda-phone">${esc(Sch.formatChilePhoneDisplay(b.clientPhone))}</span>
            </div>
            ${emailLine}
            <div class="agenda-service" style="margin-top:3px;">
              <strong>${esc(b.baseServiceName)}</strong>${esc(extrasTxt)}
            </div>
            ${notifiedBadge ? `<div style="margin-top:5px;">${notifiedBadge}</div>` : ""}
          </div>

          <div class="agenda-price-col">
            <span class="agenda-price">${formatCLP(b.totalPriceCLP)}</span>
            <select
              class="status-select status-${esc(statusKey)}"
              data-adm-status-select="${esc(b.id)}"
              aria-label="Estado de ${esc(b.clientName)}"
            >
              ${STATUS_LIST.map(
                (st) => `<option value="${st}" ${b.status === st ? "selected" : ""}>${st}</option>`
              ).join("")}
            </select>
          </div>
        </div>

        <div class="agenda-actions" style="flex-wrap:wrap;">
          ${quickAdvance}
          <button type="button" class="mini-btn mini-btn-wa" data-adm-action="open-wa" data-id="${esc(b.id)}">
            WhatsApp
          </button>
          ${
            hasRef
              ? `<button type="button" class="mini-btn" data-adm-action="view-ref" data-id="${esc(b.id)}">Ver ref / nota</button>`
              : ""
          }
          <button type="button" class="mini-btn mini-btn-del" data-adm-action="del-booking" data-id="${esc(b.id)}">
            Eliminar
          </button>
        </div>
      </article>`;
  }

  function buildBlockCardHTML(blk) {
    return `
      <div class="block-card">
        <div>
          <span class="block-badge">Bloqueo</span>
          <strong style="margin-left:8px">${esc(blk.startTime)} – ${esc(blk.endTime)}</strong>
          <span style="margin-left:8px;font-size:0.8rem;color:var(--cocoa-soft)">${esc(blk.reason || "Horario bloqueado")}</span>
        </div>
        <button type="button" class="mini-btn mini-btn-del" data-adm-action="del-block" data-id="${esc(blk.id)}">
          Quitar
        </button>
      </div>`;
  }

  function renderAgenda() {
    const db = getDb();
    if (!ui.agendaDate) ui.agendaDate = todayISO();

    document.getElementById("agenda-mode-day").classList.toggle("is-active", ui.agendaMode === "day");
    document.getElementById("agenda-mode-week").classList.toggle("is-active", ui.agendaMode === "week");
    document.getElementById("agenda-date-input").value = ui.agendaDate;

    const filterStrip = document.getElementById("agenda-status-filters");
    filterStrip.innerHTML = ["Todas", ...STATUS_LIST]
      .map(
        (st) =>
          `<button type="button" class="filter-pill ${ui.statusFilter === st ? "is-active" : ""}" data-agenda-filter="${st}">${st}</button>`
      )
      .join("");

    const listEl = document.getElementById("agenda-list");
    const summaryEl = document.getElementById("agenda-summary-label");

    if (ui.agendaMode === "day") {
      const bookings = db.bookings.filter(
        (b) => b.date === ui.agendaDate && (ui.statusFilter === "Todas" || b.status === ui.statusFilter)
      );
      const blocks =
        ui.statusFilter === "Todas"
          ? db.manualBlocks.filter((blk) => blk.date === ui.agendaDate)
          : [];

      const activeTotal = bookings
        .filter((b) => b.status !== "Cancelada")
        .reduce((a, b) => a + (Number(b.totalPriceCLP) || 0), 0);

      summaryEl.innerHTML = `
        <span>${esc(Sch.formatDateLongES(ui.agendaDate))}</span>
        <span>${bookings.length} cita(s) · ${blocks.length} bloqueo(s) · ${formatCLP(activeTotal)} en agenda</span>`;

      const items = [
        ...bookings.map((b) => ({ kind: "booking", startTime: b.startTime, data: b })),
        ...blocks.map((blk) => ({ kind: "block", startTime: blk.startTime, data: blk })),
      ].sort((a, b) => a.startTime.localeCompare(b.startTime));

      listEl.innerHTML = items.length
        ? items
            .map((it) =>
              it.kind === "booking"
                ? buildBookingCardHTML(it.data, false)
                : buildBlockCardHTML(it.data)
            )
            .join("")
        : `<div class="empty-state-box">No hay citas ni bloqueos para este día con el filtro actual.</div>`;
    } else {
      const weekDates = getWeekDatesISO(ui.agendaDate);
      const weekBookings = db.bookings.filter(
        (b) =>
          weekDates.includes(b.date) &&
          (ui.statusFilter === "Todas" || b.status === ui.statusFilter)
      );
      const weekTotal = weekBookings
        .filter((b) => b.status !== "Cancelada")
        .reduce((a, b) => a + (Number(b.totalPriceCLP) || 0), 0);

      summaryEl.innerHTML = `
        <span>Semana del ${esc(weekDates[0])} al ${esc(weekDates[6])}</span>
        <span>${weekBookings.length} cita(s) · ${formatCLP(weekTotal)} activos</span>`;

      const today = todayISO();
      listEl.innerHTML = weekDates
        .map((dateISO) => {
          const dayBookings = weekBookings.filter((b) => b.date === dateISO);
          const dayBlocks =
            ui.statusFilter === "Todas"
              ? db.manualBlocks.filter((blk) => blk.date === dateISO)
              : [];

          const items = [
            ...dayBookings.map((b) => ({ kind: "booking", startTime: b.startTime, data: b })),
            ...dayBlocks.map((blk) => ({ kind: "block", startTime: blk.startTime, data: blk })),
          ].sort((a, b) => a.startTime.localeCompare(b.startTime));

          return `
            <div class="week-day-group ${dateISO === today ? "is-today" : ""}">
              <div class="week-day-head">
                <strong>${esc(Sch.formatDateLongES(dateISO))}${dateISO === today ? " (Hoy)" : ""}</strong>
                <span class="week-day-meta">${dayBookings.length} cita(s) · ${dayBlocks.length} blq.</span>
              </div>
              ${
                items.length
                  ? items
                      .map((it) =>
                        it.kind === "booking"
                          ? buildBookingCardHTML(it.data, false)
                          : buildBlockCardHTML(it.data)
                      )
                      .join("")
                  : `<div style="font-size:0.78rem;color:var(--cocoa-soft);padding:2px 4px">Libre — sin registros.</div>`
              }
            </div>`;
        })
        .join("");
    }
  }

  /* ---------- INGRESOS ---------- */
  function renderIncome() {
    const db = getDb();
    if (!ui.incomeMonth) ui.incomeMonth = todayISO().slice(0, 7);
    document.getElementById("income-month-input").value = ui.incomeMonth;

    const monthBookings = db.bookings.filter((b) => b.date.startsWith(ui.incomeMonth));
    const completed = monthBookings.filter((b) => b.status === "Completada");
    const projected = monthBookings.filter(
      (b) => b.status === "Pendiente" || b.status === "Confirmada"
    );

    const completedTotal = completed.reduce((a, b) => a + (Number(b.totalPriceCLP) || 0), 0);
    const projectedTotal = projected.reduce((a, b) => a + (Number(b.totalPriceCLP) || 0), 0);
    const avgTicket = completed.length ? Math.round(completedTotal / completed.length) : 0;

    const today = todayISO();
    const todayTotal = db.bookings
      .filter((b) => b.date === today && b.status === "Completada")
      .reduce((a, b) => a + (Number(b.totalPriceCLP) || 0), 0);

    document.getElementById("income-kpi-grid").innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Recaudado hoy</div>
        <div class="kpi-value accent">${formatCLP(todayTotal)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Recaudado mes</div>
        <div class="kpi-value accent">${formatCLP(completedTotal)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Proyectado mes</div>
        <div class="kpi-value">${formatCLP(projectedTotal)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Completadas · Ticket prom.</div>
        <div class="kpi-value">${completed.length} <span style="font-size:0.85rem;font-family:var(--font-sans);color:var(--cocoa-soft)">(${formatCLP(avgTicket)})</span></div>
      </div>`;

    const catTotals = {};
    db.categories.forEach((c) => {
      catTotals[c.id] = { name: c.name, total: 0 };
    });
    catTotals._other = { name: "Otros", total: 0 };

    completed.forEach((b) => {
      const bookingTotal = Number(b.totalPriceCLP) || 0;
      const baseSrv = getServiceById(b.baseServiceId);
      const baseCatId = baseSrv && catTotals[baseSrv.categoryId] ? baseSrv.categoryId : "_other";

      const addonParts = (b.addonIds || []).map((aid) => {
        const asrv = getServiceById(aid);
        return {
          catId: asrv && catTotals[asrv.categoryId] ? asrv.categoryId : "cat_extras",
          price: asrv ? Number(asrv.priceCLP) || 0 : 0,
        };
      });

      const basePriceRef = baseSrv ? Number(baseSrv.priceCLP) || 0 : 0;
      const refSum = basePriceRef + addonParts.reduce((a, p) => a + p.price, 0);

      if (refSum > 0) {
        let assigned = 0;
        addonParts.forEach((p) => {
          const share = Math.round((p.price / refSum) * bookingTotal);
          if (!catTotals[p.catId]) catTotals[p.catId] = { name: "Extras", total: 0 };
          catTotals[p.catId].total += share;
          assigned += share;
        });
        catTotals[baseCatId].total += Math.max(0, bookingTotal - assigned);
      } else {
        catTotals[baseCatId].total += bookingTotal;
      }
    });

    const catEntries = Object.entries(catTotals)
      .filter(([, v]) => v.total > 0 || (v.name !== "Otros" && completed.length === 0))
      .sort((a, b) => b[1].total - a[1].total);

    const fillClassByCat = (id) => {
      if (id === "cat_polygel") return "";
      if (id === "cat_perm") return "fill-nude";
      return "fill-cocoa";
    };

    document.getElementById("income-cat-breakdown").innerHTML = catEntries.length
      ? catEntries
          .map(([id, v]) => {
            const pct = completedTotal > 0 ? Math.round((v.total / completedTotal) * 100) : 0;
            return `
              <div>
                <div class="bar-row-head">
                  <span>${esc(v.name)}</span>
                  <span>${formatCLP(v.total)} (${pct}%)</span>
                </div>
                <div class="bar-track"><div class="bar-fill ${fillClassByCat(id)}" style="width:${pct}%"></div></div>
              </div>`;
          })
          .join("")
      : `<div class="empty-state-box">Marca citas como <strong>Completada</strong> para ver el desglose.</div>`;

    const maxCount = Math.max(
      1,
      ...STATUS_LIST.map((s) => monthBookings.filter((b) => b.status === s).length)
    );
    const statusFillMap = {
      Completada: "fill-green",
      Confirmada: "",
      Pendiente: "fill-amber",
      Cancelada: "fill-muted",
    };

    document.getElementById("income-status-breakdown").innerHTML = STATUS_LIST.map((st) => {
      const list = monthBookings.filter((b) => b.status === st);
      const sum = list.reduce((a, b) => a + (Number(b.totalPriceCLP) || 0), 0);
      const pct = Math.round((list.length / maxCount) * 100);
      return `
        <div>
          <div class="bar-row-head">
            <span>${st} (${list.length})</span>
            <span>${formatCLP(sum)}</span>
          </div>
          <div class="bar-track"><div class="bar-fill ${statusFillMap[st]}" style="width:${pct}%"></div></div>
        </div>`;
    }).join("");

    const sortedDone = [...completed].sort((a, b) =>
      `${b.date} ${b.startTime}`.localeCompare(`${a.date} ${a.startTime}`)
    );
    document.getElementById("income-history-list").innerHTML = sortedDone.length
      ? sortedDone
          .map(
            (b) => `
            <div class="booking-row">
              <div>
                <strong>${esc(b.date)} · ${esc(b.startTime)} · ${esc(b.clientName)}</strong>
                <div class="booking-sub">${esc(b.baseServiceName)}${b.addonNames?.length ? " + " + esc(b.addonNames.join(", ")) : ""}</div>
              </div>
              <strong style="color:var(--cherry)">${formatCLP(b.totalPriceCLP)}</strong>
            </div>`
          )
          .join("")
      : `<div class="empty-state-box">Sin ingresos completados registrados en ${esc(ui.incomeMonth)}.</div>`;
  }

  /* ---------- CATÁLOGO (Servicios & Galería) ---------- */
  function renderCatalog() {
    const db = getDb();
    document.getElementById("catalog-sub-services").classList.toggle("is-active", ui.catalogSub === "services");
    document.getElementById("catalog-sub-gallery").classList.toggle("is-active", ui.catalogSub === "gallery");
    document.getElementById("catalog-services-view").hidden = ui.catalogSub !== "services";
    document.getElementById("catalog-gallery-view").hidden = ui.catalogSub !== "gallery";

    const sortedCats = [...db.categories].sort((a, b) => a.order - b.order);
    document.getElementById("admin-services-list").innerHTML = sortedCats
      .map((cat) => {
        const list = db.services
          .filter((s) => s.categoryId === cat.id)
          .sort((a, b) => a.order - b.order);
        return `
          <div class="cat-group-box">
            <h4 class="service-group-title" style="font-size:1.05rem">
              <span>${esc(cat.name)}</span>
              <span class="group-badge">${list.length}</span>
            </h4>
            <div class="catalog-list">
              ${
                list.length
                  ? list
                      .map(
                        (s) => `
                        <div class="cat-item-row ${s.active ? "" : "is-inactive"}">
                          <div class="cat-item-left">
                            <div>
                              <div class="cat-item-title">${esc(s.name)} ${s.active ? "" : `<span class="tiny-tag">Oculto</span>`}</div>
                              <div class="cat-item-meta">${formatCLP(s.priceCLP)} · ${s.durationMin} min · Orden ${s.order}</div>
                            </div>
                          </div>
                          <div class="cat-item-actions">
                            <button type="button" class="mini-btn" data-adm-action="toggle-srv" data-id="${esc(s.id)}">
                              ${s.active ? "Ocultar" : "Activar"}
                            </button>
                            <button type="button" class="mini-btn mini-btn-ok" data-adm-action="edit-srv" data-id="${esc(s.id)}">
                              Editar
                            </button>
                            <button type="button" class="mini-btn mini-btn-del" data-adm-action="del-srv" data-id="${esc(s.id)}">
                              Eliminar
                            </button>
                          </div>
                        </div>`
                      )
                      .join("")
                  : `<div class="empty-state-box">Sin servicios en esta categoría.</div>`
              }
            </div>
          </div>`;
      })
      .join("");

    const sortedGal = [...db.gallery].sort((a, b) => a.order - b.order);
    document.getElementById("admin-gallery-list").innerHTML = sortedGal.length
      ? sortedGal
          .map((g) => {
            const base = getServiceById(g.serviceId);
            const extrasCount = (g.addonIds || []).length;
            return `
              <div class="cat-item-row">
                <div class="cat-item-left">
                  <img class="cat-thumb" src="${esc(safeUrl(g.url))}" alt="${esc(g.title)}" onerror="this.style.visibility='hidden'" />
                  <div>
                    <div class="cat-item-title">${esc(g.title)} ${g.badge ? `<span class="tiny-tag">${esc(g.badge)}</span>` : ""}</div>
                    <div class="cat-item-meta">${esc(g.filterCat)} · ${base ? esc(base.name) : "Sin base"}${extrasCount ? ` + ${extrasCount} extra(s)` : ""} · Orden ${g.order}</div>
                    <div class="cat-item-meta" style="font-family:monospace;font-size:0.7rem;overflow-wrap:anywhere;">${esc(g.url)}</div>
                  </div>
                </div>
                <div class="cat-item-actions">
                  <button type="button" class="mini-btn mini-btn-ok" data-adm-action="edit-gal" data-id="${esc(g.id)}">
                    Editar
                  </button>
                  <button type="button" class="mini-btn mini-btn-del" data-adm-action="del-gal" data-id="${esc(g.id)}">
                    Eliminar
                  </button>
                </div>
              </div>`;
          })
          .join("")
      : `<div class="empty-state-box">No hay fotos cargadas en el Lookbook.</div>`;
  }

  /* ---------- AJUSTES ---------- */
  function renderSettings() {
    ensureNotificationSettingsFields();

    const db = getDb();
    const cfg = db.scheduleConfig;
    const t = db.tenant;

    document.getElementById("set-step").value = cfg.slotStepMinutes ?? 30;
    document.getElementById("set-buffer").value = cfg.bufferMinutes ?? 15;
    document.getElementById("set-lead").value = cfg.minLeadTimeHours ?? 3;
    document.getElementById("set-advance").value = cfg.maxAdvanceDays ?? 30;

    document.getElementById("weekly-hours-rows").innerHTML = DAY_ORDER.map(({ key, label }) => {
      const dayCfg = cfg.weeklyHours?.[key] || { open: false, ranges: [] };
      const r1 = dayCfg.ranges?.[0] || { start: "09:30", end: "13:30" };
      const r2 = dayCfg.ranges?.[1] || { start: "", end: "" };

      return `
        <div class="day-hour-row ${dayCfg.open ? "" : "is-closed"}" data-day-row="${key}">
          <label class="day-toggle">
            <input type="checkbox" data-day-open="${key}" ${dayCfg.open ? "checked" : ""} />
            <span>${label}</span>
          </label>
          <div class="day-ranges">
            <span class="range-pair">
              <small>T1</small>
              <input type="time" data-r1-start="${key}" value="${esc(r1.start)}" />
              <span>–</span>
              <input type="time" data-r1-end="${key}" value="${esc(r1.end)}" />
            </span>
            <span class="range-pair">
              <small>T2 opc.</small>
              <input type="time" data-r2-start="${key}" value="${esc(r2.start)}" />
              <span>–</span>
              <input type="time" data-r2-end="${key}" value="${esc(r2.end)}" />
            </span>
          </div>
        </div>`;
    }).join("");

    document.getElementById("set-brand-name").value = t.brandName || "";
    document.getElementById("set-tagline").value = t.tagline || "";
    document.getElementById("set-address").value = t.address || "";
    document.getElementById("set-instagram").value = t.instagram || "";
    document.getElementById("set-wa-number").value = t.whatsappNumber || "";

    const ownerEmailEl = document.getElementById("set-owner-email");
    if (ownerEmailEl) ownerEmailEl.value = t.ownerEmail || "";
    const publicUrlEl = document.getElementById("set-public-site-url");
    if (publicUrlEl) publicUrlEl.value = t.publicSiteUrl || "";

    document.getElementById("set-density").value = t.theme?.stickerDensity || "max";
    document.getElementById("set-cherry-color").value = t.theme?.accentCherry || "#B81D3A";
    document.getElementById("set-gas-endpoint").value = t.gasEndpoint || "";
  }

  /* ---------- Render principal del Panel ---------- */
  function render() {
    renderTopKpis();

    document.querySelectorAll(".admin-subtab").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.adminTab === ui.subTab);
    });
    document.querySelectorAll(".admin-panel").forEach((panel) => {
      panel.classList.toggle("is-active", panel.id === `admin-panel-${ui.subTab}`);
    });

    if (ui.subTab === "agenda") renderAgenda();
    else if (ui.subTab === "income") renderIncome();
    else if (ui.subTab === "catalog") renderCatalog();
    else if (ui.subTab === "settings") renderSettings();
  }

  /* ---------- Modales Admin ---------- */
  function closeAllModals() {
    [
      "adm-block-modal",
      "adm-booking-modal",
      "adm-ref-modal",
      "adm-wa-modal",
      "adm-service-modal",
      "adm-gallery-modal",
    ].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.hidden = true;
    });
  }

  function openBlockModal() {
    document.getElementById("blk-date").value = ui.agendaDate || todayISO();
    document.getElementById("blk-start").value = "13:30";
    document.getElementById("blk-end").value = "15:00";
    document.getElementById("blk-reason").value = "";
    document.getElementById("blk-error").hidden = true;
    document.getElementById("adm-block-modal").hidden = false;
  }

  function openManualBookingModal() {
    ensureManualBookingEmailField();

    const db = getDb();
    const bases = db.services.filter((s) => s.active && !s.isAddon).sort((a, b) => a.order - b.order);
    const addons = db.services.filter((s) => s.active && s.isAddon).sort((a, b) => a.order - b.order);

    if (!bases.length) {
      ctx.showToast("Crea primero al menos un servicio base activo.");
      return;
    }

    document.getElementById("mb-name").value = "";
    document.getElementById("mb-phone").value = "";
    const mbEmail = document.getElementById("mb-email");
    if (mbEmail) mbEmail.value = "";
    document.getElementById("mb-date").value = ui.agendaDate || todayISO();
    document.getElementById("mb-start").value = "10:00";
    document.getElementById("mb-status").value = "Confirmada";
    document.getElementById("mb-notes").value = "";
    document.getElementById("mb-error").hidden = true;

    document.getElementById("mb-service").innerHTML = bases
      .map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${formatCLP(s.priceCLP)} · ${s.durationMin}m)</option>`)
      .join("");

    document.getElementById("mb-addons").innerHTML = addons
      .map(
        (a) => `
        <label class="check-pill">
          <span class="check-pill-left">
            <input type="checkbox" value="${esc(a.id)}" />
            <span>${esc(a.name)}</span>
          </span>
          <span>+${formatCLP(a.priceCLP)}</span>
        </label>`
      )
      .join("");

    ui.mbTotalTouched = false;
    recalcManualBooking();
    document.getElementById("adm-booking-modal").hidden = false;
  }

  function recalcManualBooking() {
    const baseId = document.getElementById("mb-service").value;
    const base = getServiceById(baseId);
    const checkedAddons = Array.from(document.querySelectorAll("#mb-addons input:checked"))
      .map((inp) => getServiceById(inp.value))
      .filter(Boolean);

    const dur = (base ? base.durationMin : 0) + checkedAddons.reduce((a, x) => a + x.durationMin, 0);
    const total = (base ? base.priceCLP : 0) + checkedAddons.reduce((a, x) => a + x.priceCLP, 0);
    const startVal = document.getElementById("mb-start").value || "10:00";
    const endVal = Sch.minToTime(Sch.parseTimeToMin(startVal) + dur);

    document.getElementById("mb-duration-info").textContent = `Duración: ${dur} min · Término estimado: ${endVal}`;
    if (!ui.mbTotalTouched) {
      document.getElementById("mb-total").value = total;
    }
  }

  function openRefModal(bookingId) {
    const b = getDb().bookings.find((x) => x.id === bookingId);
    if (!b) return;
    const refGal = b.referenceGalleryId ? getGalleryById(b.referenceGalleryId) : null;
    const safeExt = safeUrl(b.referenceUrl);
    const notifiedBadge = formatNotifiedBadge(b);

    let html = `<p style="margin:0 0 8px;font-size:0.86rem"><strong>${esc(b.clientName)}</strong> · ${esc(b.date)} (${esc(b.startTime)}–${esc(b.endTime)})</p>`;
    if (b.clientEmail || notifiedBadge) {
      html += `<div style="margin:0 0 10px;font-size:0.8rem;color:var(--cocoa-soft);display:flex;flex-wrap:wrap;align-items:center;gap:6px;overflow-wrap:anywhere;">${b.clientEmail ? `<span>${esc(b.clientEmail)}</span>` : ""}${notifiedBadge}</div>`;
    }
    if (refGal) {
      html += `
        <div class="ref-preview-box" style="margin-bottom:10px">
          <div class="ref-preview-left">
            <img class="ref-preview-img" src="${esc(safeUrl(refGal.url))}" alt="${esc(refGal.title)}" style="width:72px;height:72px" onerror="this.style.visibility='hidden'" />
            <div>
              <div class="ref-preview-title">${esc(refGal.title)}</div>
              <div class="ref-preview-sub">Foto del Lookbook (${esc(refGal.id)})</div>
            </div>
          </div>
        </div>`;
    }
    if (safeExt) {
      html += `<p style="font-size:0.8rem;word-break:break-all"><strong>Link externo:</strong> <a href="${esc(safeExt)}" target="_blank" rel="noopener" style="color:var(--cherry);text-decoration:underline">${esc(safeExt)}</a></p>`;
    }
    html += `<div class="booking-row" style="display:block"><strong style="font-size:0.78rem;color:var(--cocoa-soft)">Notas</strong><p style="margin:4px 0 0;font-size:0.86rem">${b.notes ? esc(b.notes) : "Sin notas adicionales."}</p></div>`;

    document.getElementById("adm-ref-body").innerHTML = html;
    document.getElementById("adm-ref-modal").hidden = false;
  }

  function openWaModal(bookingId) {
    const db = getDb();
    const b = db.bookings.find((x) => x.id === bookingId);
    if (!b) return;
    ui.waBookingId = bookingId;

    const brand = db.tenant.brandName || "el estudio";
    const fechaLarga = Sch.formatDateLongES(b.date);
    const totalFmt = formatCLP(b.totalPriceCLP);
    const extrasTxt = b.addonNames?.length ? ` + ${b.addonNames.join(", ")}` : "";
    const addressLine = db.tenant.address ? `\n• Ubicación: ${db.tenant.address}` : "";
    const rebookLine = db.tenant.publicSiteUrl
      ? `\n\nPuedes elegir otro horario disponible aquí: ${db.tenant.publicSiteUrl}`
      : "";

    const templates = [
      {
        label: "Confirmar hora",
        text: `¡Hola ${b.clientName}! Tu cita en *${brand}* quedó *confirmada*:\n• Fecha: ${fechaLarga}\n• Horario: ${b.startTime} – ${b.endTime}\n• Servicio: ${b.baseServiceName}${extrasTxt}\n• Total a pagar: ${totalFmt}${addressLine}\n\n¡Nos vemos!`,
      },
      {
        label: "Rechazar / Ofrecer otra hora",
        text: `¡Hola ${b.clientName}! Sobre tu solicitud en *${brand}* del ${fechaLarga} a las ${b.startTime} (${b.baseServiceName}${extrasTxt}), lamentablemente ese bloque no pudo confirmarse. ¿Te acomoda que busquemos otro horario?${rebookLine}`,
      },
      {
        label: "Recordatorio 24h",
        text: `¡Hola ${b.clientName}! Te recuerdo tu hora en *${brand}* para ${fechaLarga} a las *${b.startTime}* (${b.baseServiceName}${extrasTxt}).\n\nAvísame si viene todo bien o si necesitas cambiarla.`,
      },
      {
        label: "Reagendar / Consulta",
        text: `¡Hola ${b.clientName}! Te escribo desde *${brand}* sobre tu reserva del ${fechaLarga} a las ${b.startTime}. ¿Tienes un minuto para coordinar un detalle?`,
      },
    ];

    document.getElementById("adm-wa-title").textContent = `WhatsApp a ${b.clientName}`;
    document.getElementById("adm-wa-templates").innerHTML = templates
      .map(
        (tpl, i) => `
        <div class="wa-template-card">
          <div class="wa-template-head">
            <strong style="font-size:0.84rem">${esc(tpl.label)}</strong>
            <div style="display:flex;gap:6px">
              <button type="button" class="mini-btn" data-wa-copy-tpl="${i}">Copiar</button>
              <a class="mini-btn mini-btn-wa" href="${esc(Sch.buildWhatsAppUrl(b.clientPhone, tpl.text))}" target="_blank" rel="noopener">Abrir WA</a>
            </div>
          </div>
          <p class="wa-template-text">${esc(tpl.text)}</p>
        </div>`
      )
      .join("");

    document.querySelectorAll("[data-wa-copy-tpl]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const text = templates[Number(btn.dataset.waCopyTpl)].text;
        try {
          await navigator.clipboard.writeText(text);
          ctx.showToast("Plantilla copiada ✓");
        } catch {
          ctx.showToast("Usa el botón Abrir WA");
        }
      });
    });

    const defaultCustom = `¡Hola ${b.clientName}! `;
    document.getElementById("adm-wa-custom-text").value = defaultCustom;
    document.getElementById("adm-wa-custom-link").href = Sch.buildWhatsAppUrl(b.clientPhone, defaultCustom);
    document.getElementById("adm-wa-modal").hidden = false;
  }

  function openServiceModal(serviceId) {
    const db = getDb();
    const srv = serviceId ? getServiceById(serviceId) : null;
    document.getElementById("adm-service-title").textContent = srv ? "Editar servicio" : "Nuevo servicio";
    document.getElementById("srv-error").hidden = true;

    document.getElementById("srv-category").innerHTML = [...db.categories]
      .sort((a, b) => a.order - b.order)
      .map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${c.kind === "addon" ? "Extra" : "Base"})</option>`)
      .join("");

    document.getElementById("srv-id").value = srv ? srv.id : "";
    document.getElementById("srv-category").value = srv ? srv.categoryId : db.categories[0]?.id || "cat_polygel";
    document.getElementById("srv-name").value = srv ? srv.name : "";
    document.getElementById("srv-desc").value = srv ? srv.description : "";
    document.getElementById("srv-price").value = srv ? srv.priceCLP : 20000;
    document.getElementById("srv-duration").value = srv ? srv.durationMin : 90;
    document.getElementById("srv-tags").value = srv ? (srv.tags || []).join(", ") : "";
    document.getElementById("srv-order").value = srv ? srv.order : db.services.length + 1;
    document.getElementById("srv-active").checked = srv ? Boolean(srv.active) : true;
    document.getElementById("adm-service-modal").hidden = false;
  }

  function openGalleryModal(galleryId) {
    const db = getDb();
    const item = galleryId ? getGalleryById(galleryId) : null;
    document.getElementById("adm-gallery-title").textContent = item ? "Editar diseño" : "Agregar foto al Lookbook";
    document.getElementById("gal-error").hidden = true;

    const filterCats = [...new Set(db.gallery.map((g) => g.filterCat))];
    document.getElementById("gal-filter-list").innerHTML = filterCats
      .map((c) => `<option value="${esc(c)}"></option>`)
      .join("");

    const bases = db.services.filter((s) => !s.isAddon).sort((a, b) => a.order - b.order);
    const addons = db.services.filter((s) => s.isAddon).sort((a, b) => a.order - b.order);

    document.getElementById("gal-service").innerHTML = bases
      .map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${formatCLP(s.priceCLP)})</option>`)
      .join("");

    document.getElementById("gal-addons").innerHTML = addons
      .map((a) => {
        const checked = item ? (item.addonIds || []).includes(a.id) : false;
        return `
          <label class="check-pill">
            <span class="check-pill-left">
              <input type="checkbox" value="${esc(a.id)}" ${checked ? "checked" : ""} />
              <span>${esc(a.name)}</span>
            </span>
            <span>+${formatCLP(a.priceCLP)}</span>
          </label>`;
      })
      .join("");

    const urlVal = item ? item.url : "assets/nails/";
    document.getElementById("gal-id").value = item ? item.id : "";
    document.getElementById("gal-title").value = item ? item.title : "";
    document.getElementById("gal-url").value = urlVal;
    document.getElementById("gal-preview-img").src = safeUrl(urlVal);
    document.getElementById("gal-filter").value = item ? item.filterCat : "Diseño Personalizado";
    document.getElementById("gal-service").value = item ? item.serviceId : bases[0]?.id || "";
    document.getElementById("gal-badge").value = item ? item.badge || "" : "";
    document.getElementById("gal-badge-tone").value = item ? item.badgeTone || "cherry" : "cherry";
    document.getElementById("gal-tags").value = item ? (item.tags || []).join(", ") : "";
    document.getElementById("gal-order").value = item ? item.order : db.gallery.length + 1;
    document.getElementById("adm-gallery-modal").hidden = false;
  }

  /* ---------- Eventos del Panel ---------- */
  function bindEvents() {
    document.getElementById("admin-tabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-admin-tab]");
      if (!btn) return;
      ui.subTab = btn.dataset.adminTab;
      render();
    });

    document.getElementById("agenda-mode-day").addEventListener("click", () => {
      ui.agendaMode = "day";
      renderAgenda();
    });
    document.getElementById("agenda-mode-week").addEventListener("click", () => {
      ui.agendaMode = "week";
      renderAgenda();
    });
    document.getElementById("agenda-date-input").addEventListener("change", (e) => {
      if (e.target.value) {
        ui.agendaDate = e.target.value;
        renderAgenda();
      }
    });
    document.getElementById("agenda-prev").addEventListener("click", () => {
      ui.agendaDate = shiftISODate(ui.agendaDate || todayISO(), ui.agendaMode === "week" ? -7 : -1);
      renderAgenda();
    });
    document.getElementById("agenda-next").addEventListener("click", () => {
      ui.agendaDate = shiftISODate(ui.agendaDate || todayISO(), ui.agendaMode === "week" ? 7 : 1);
      renderAgenda();
    });
    document.getElementById("agenda-today").addEventListener("click", () => {
      ui.agendaDate = todayISO();
      renderAgenda();
    });
    document.getElementById("agenda-status-filters").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-agenda-filter]");
      if (!btn) return;
      ui.statusFilter = btn.dataset.agendaFilter;
      renderAgenda();
    });

    document.getElementById("btn-open-block-modal").addEventListener("click", openBlockModal);
    document.getElementById("btn-open-manual-booking").addEventListener("click", openManualBookingModal);

    // Cambio de estado desde selector
    document.getElementById("agenda-list").addEventListener("change", async (e) => {
      const sel = e.target.closest("[data-adm-status-select]");
      if (!sel) return;
      const b = getDb().bookings.find((x) => x.id === sel.dataset.admStatusSelect);
      if (!b) return;

      const prevStatus = b.status;
      const nextStatus = sel.value;
      if (!confirmStatusChangeIfCancel(b, nextStatus)) {
        sel.value = prevStatus;
        return;
      }

      b.status = nextStatus;
      ctx.showToast("Guardando estado...");
      const ok = await persist(`Estado actualizado: ${b.status}`);
      if (!ok) b.status = prevStatus;
      render();
    });

    // Acciones en Agenda y Catálogo
    document.getElementById("view-admin").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-adm-action]");
      if (!btn) return;
      const action = btn.dataset.admAction;
      const id = btn.dataset.id;
      const db = getDb();

      if (action === "set-status") {
        const b = db.bookings.find((x) => x.id === id);
        if (!b) return;
        const prevStatus = b.status;
        const nextStatus = btn.dataset.status;
        if (!confirmStatusChangeIfCancel(b, nextStatus)) return;
        b.status = nextStatus;
        btn.disabled = true;
        ctx.showToast("Guardando...");
        const ok = await persist(`Cita marcada como ${b.status} ✓`);
        if (!ok) {
          b.status = prevStatus;
          btn.disabled = false;
        }
        render();
      } else if (action === "reject-booking") {
        const b = db.bookings.find((x) => x.id === id);
        if (!b) return;
        if (!confirmStatusChangeIfCancel(b, "Cancelada")) return;
        const prevStatus = b.status;
        const wasPending = prevStatus === "Pendiente";
        b.status = "Cancelada";
        btn.disabled = true;
        ctx.showToast(wasPending ? "Rechazando cita..." : "Cancelando cita...");
        const ok = await persist(
          wasPending ? "Cita rechazada y bloque liberado ✓" : "Cita cancelada y bloque liberado ✓"
        );
        if (!ok) {
          b.status = prevStatus;
          btn.disabled = false;
        }
        render();
      } else if (action === "open-wa") {
        openWaModal(id);
      } else if (action === "view-ref") {
        openRefModal(id);
      } else if (action === "del-booking") {
        const b = db.bookings.find((x) => x.id === id);
        if (!b || !confirm(`¿Eliminar definitivamente la cita de ${b.clientName}?`)) return;
        const prevBookings = [...db.bookings];
        db.bookings = db.bookings.filter((x) => x.id !== id);
        const ok = await persist("Cita eliminada");
        if (!ok) db.bookings = prevBookings;
        render();
      } else if (action === "del-block") {
        if (!confirm("¿Quitar este bloqueo de horario?")) return;
        const prevBlocks = [...db.manualBlocks];
        db.manualBlocks = db.manualBlocks.filter((x) => x.id !== id);
        const ok = await persist("Bloqueo eliminado ✓");
        if (!ok) db.manualBlocks = prevBlocks;
        render();
      } else if (action === "toggle-srv") {
        const s = getServiceById(id);
        if (!s) return;
        const prevActive = s.active;
        s.active = !s.active;
        const ok = await persist(s.active ? "Servicio activado ✓" : "Servicio ocultado");
        if (!ok) s.active = prevActive;
        renderCatalog();
      } else if (action === "edit-srv") {
        openServiceModal(id);
      } else if (action === "del-srv") {
        const s = getServiceById(id);
        if (!s || !confirm(`¿Eliminar "${s.name}" del catálogo? (No altera ingresos pasados)`)) return;
        const prevServices = [...db.services];
        db.services = db.services.filter((x) => x.id !== id);
        const ok = await persist("Servicio eliminado");
        if (!ok) db.services = prevServices;
        renderCatalog();
      } else if (action === "edit-gal") {
        openGalleryModal(id);
      } else if (action === "del-gal") {
        const g = getGalleryById(id);
        if (!g || !confirm(`¿Quitar "${g.title}" del Lookbook?`)) return;
        const prevGal = [...db.gallery];
        db.gallery = db.gallery.filter((x) => x.id !== id);
        const ok = await persist("Foto quitada del Lookbook");
        if (!ok) db.gallery = prevGal;
        renderCatalog();
      }
    });

    // Ingresos
    document.getElementById("income-month-input").addEventListener("change", (e) => {
      if (e.target.value) {
        ui.incomeMonth = e.target.value;
        renderIncome();
      }
    });

    // Catálogo sub-toggle y botones alta
    document.getElementById("catalog-sub-services").addEventListener("click", () => {
      ui.catalogSub = "services";
      renderCatalog();
    });
    document.getElementById("catalog-sub-gallery").addEventListener("click", () => {
      ui.catalogSub = "gallery";
      renderCatalog();
    });
    document.getElementById("btn-add-service").addEventListener("click", () => openServiceModal(null));
    document.getElementById("btn-add-gallery").addEventListener("click", () => openGalleryModal(null));

    // Guardar Bloqueo Manual
    document.getElementById("adm-block-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const date = document.getElementById("blk-date").value;
      const startTime = document.getElementById("blk-start").value;
      const endTime = document.getElementById("blk-end").value;
      const reason = document.getElementById("blk-reason").value.trim() || "Horario bloqueado";
      const errEl = document.getElementById("blk-error");
      errEl.hidden = true;

      const sMin = Sch.parseTimeToMin(startTime);
      const eMin = Sch.parseTimeToMin(endTime);
      if (!date || !startTime || !endTime || eMin <= sMin) {
        errEl.textContent = "La hora de término debe ser mayor a la hora de inicio.";
        errEl.hidden = false;
        return;
      }

      if (hasOverlapWithActiveBooking(date, sMin, eMin)) {
        if (!confirm("Este tramo se cruza con una reserva activa existente. ¿Bloquear igual?")) return;
      }

      const db = getDb();
      const newBlock = { id: uid("blk"), date, startTime, endTime, reason };
      db.manualBlocks.push(newBlock);
      const ok = await persist("Horario bloqueado ✓");
      if (!ok) {
        db.manualBlocks = db.manualBlocks.filter((x) => x.id !== newBlock.id);
        return;
      }
      ui.agendaDate = date;
      closeAllModals();
      render();
    });

    // Cita Manual
    document.getElementById("mb-service").addEventListener("change", recalcManualBooking);
    document.getElementById("mb-addons").addEventListener("change", recalcManualBooking);
    document.getElementById("mb-start").addEventListener("change", recalcManualBooking);
    document.getElementById("mb-total").addEventListener("input", () => {
      ui.mbTotalTouched = true;
    });

    document.getElementById("adm-booking-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("mb-error");
      errEl.hidden = true;

      const clientName = document.getElementById("mb-name").value.trim();
      const rawPhone = document.getElementById("mb-phone").value.trim();
      const clientEmail = String(document.getElementById("mb-email")?.value || "")
        .trim()
        .toLowerCase();
      const base = getServiceById(document.getElementById("mb-service").value);
      const addons = Array.from(document.querySelectorAll("#mb-addons input:checked"))
        .map((inp) => getServiceById(inp.value))
        .filter(Boolean);
      const date = document.getElementById("mb-date").value;
      const startTime = document.getElementById("mb-start").value;
      const totalPriceCLP = Math.max(0, Number(document.getElementById("mb-total").value) || 0);
      const status = document.getElementById("mb-status").value;
      const notes = document.getElementById("mb-notes").value.trim();

      if (clientName.length < 2) {
        errEl.textContent = "Ingresa el nombre de la clienta.";
        errEl.hidden = false;
        return;
      }
      if (clientEmail && !EMAIL_REGEX.test(clientEmail)) {
        errEl.textContent = "El correo de la clienta no tiene un formato válido.";
        errEl.hidden = false;
        return;
      }
      if (!base || !date || !startTime) {
        errEl.textContent = "Completa servicio, fecha y hora de inicio.";
        errEl.hidden = false;
        return;
      }

      const durationMin = base.durationMin + addons.reduce((a, x) => a + x.durationMin, 0);
      const sMin = Sch.parseTimeToMin(startTime);
      const eMin = sMin + durationMin;
      const endTime = Sch.minToTime(eMin);

      if (status !== "Cancelada" && hasOverlapWithActiveBooking(date, sMin, eMin)) {
        if (!confirm("Esta cita se superpone con otra reserva activa. ¿Guardarla igual?")) return;
      }

      const db = getDb();
      const newBooking = {
        id: uid("man"),
        createdAt: new Date().toISOString(),
        date,
        startTime,
        endTime,
        durationMin,
        bufferMin: db.scheduleConfig.bufferMinutes ?? 15,
        clientName,
        clientPhone: Sch.normalizePhoneDigits(rawPhone),
        clientEmail,
        baseServiceId: base.id,
        baseServiceName: base.name,
        addonIds: addons.map((a) => a.id),
        addonNames: addons.map((a) => a.name),
        referenceGalleryId: "",
        referenceUrl: "",
        notes,
        totalPriceCLP,
        status,
        whatsappSent: false,
      };
      db.bookings.push(newBooking);

      const ok = await persist("Cita manual guardada ✓");
      if (!ok) {
        db.bookings = db.bookings.filter((x) => x.id !== newBooking.id);
        return;
      }
      ui.agendaDate = date;
      closeAllModals();
      render();
    });

    // Modal WhatsApp custom
    document.getElementById("adm-wa-custom-text").addEventListener("input", (e) => {
      const b = getDb().bookings.find((x) => x.id === ui.waBookingId);
      if (!b) return;
      document.getElementById("adm-wa-custom-link").href = Sch.buildWhatsAppUrl(
        b.clientPhone,
        e.target.value
      );
    });
    document.getElementById("adm-wa-custom-copy").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(document.getElementById("adm-wa-custom-text").value);
        ctx.showToast("Mensaje copiado ✓");
      } catch {
        ctx.showToast("Copia manualmente el texto.");
      }
    });

    // Guardar Servicio
    document.getElementById("adm-service-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const db = getDb();
      const errEl = document.getElementById("srv-error");
      errEl.hidden = true;

      const id = document.getElementById("srv-id").value;
      const categoryId = document.getElementById("srv-category").value;
      const cat = getCategoryById(categoryId);
      const name = document.getElementById("srv-name").value.trim();
      const description = document.getElementById("srv-desc").value.trim();
      const priceCLP = Math.max(0, Number(document.getElementById("srv-price").value) || 0);
      const durationMin = Math.max(5, Number(document.getElementById("srv-duration").value) || 60);
      const tags = document
        .getElementById("srv-tags")
        .value.split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const order = Number(document.getElementById("srv-order").value) || 1;
      const active = document.getElementById("srv-active").checked;

      if (name.length < 2) {
        errEl.textContent = "Ingresa un nombre válido.";
        errEl.hidden = false;
        return;
      }

      const payload = {
        categoryId,
        name,
        description,
        priceCLP,
        durationMin,
        isAddon: cat ? cat.kind === "addon" : false,
        tags,
        order,
        active,
      };

      const prevServices = JSON.parse(JSON.stringify(db.services));
      if (id) {
        const existing = getServiceById(id);
        if (existing) Object.assign(existing, payload);
      } else {
        db.services.push({ id: uid(payload.isAddon ? "ext" : "srv"), ...payload });
      }

      const ok = await persist(id ? "Servicio actualizado ✓" : "Servicio creado ✓");
      if (!ok) {
        db.services = prevServices;
        return;
      }
      closeAllModals();
      renderCatalog();
    });

    // Preview URL galería
    document.getElementById("gal-url").addEventListener("input", (e) => {
      document.getElementById("gal-preview-img").src = safeUrl(e.target.value);
    });

    // Guardar Galería
    document.getElementById("adm-gallery-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const db = getDb();
      const errEl = document.getElementById("gal-error");
      errEl.hidden = true;

      const id = document.getElementById("gal-id").value;
      const title = document.getElementById("gal-title").value.trim();
      const url = safeUrl(document.getElementById("gal-url").value);
      const filterCat = document.getElementById("gal-filter").value.trim() || "Diseño Personalizado";
      const serviceId = document.getElementById("gal-service").value;
      const addonIds = Array.from(document.querySelectorAll("#gal-addons input:checked")).map(
        (inp) => inp.value
      );
      const badge = document.getElementById("gal-badge").value.trim();
      const badgeTone = document.getElementById("gal-badge-tone").value;
      const tags = document
        .getElementById("gal-tags")
        .value.split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const order = Number(document.getElementById("gal-order").value) || 1;

      if (!title || !url) {
        errEl.textContent = "Completa título y ruta/URL válida de la imagen.";
        errEl.hidden = false;
        return;
      }

      const prevGallery = JSON.parse(JSON.stringify(db.gallery));
      if (id) {
        const existing = getGalleryById(id);
        if (existing) {
          Object.assign(existing, { title, url, filterCat, serviceId, addonIds, badge, badgeTone, tags, order });
        }
      } else {
        const idx = db.gallery.length;
        db.gallery.push({
          id: uid("img"),
          title,
          url,
          filterCat,
          serviceId,
          addonIds,
          badge,
          badgeTone,
          tags,
          tilt: TILTS[idx % TILTS.length],
          tape: TAPES[idx % TAPES.length],
          miniSticker: STICKERS[idx % STICKERS.length],
          artPreset: "milky-pearls",
          order,
        });
      }

      const ok = await persist(id ? "Diseño actualizado ✓" : "Foto agregada al Lookbook ✓");
      if (!ok) {
        db.gallery = prevGallery;
        return;
      }
      closeAllModals();
      renderCatalog();
    });

    // Ajustes: Horarios
    document.getElementById("weekly-hours-rows").addEventListener("change", (e) => {
      const toggle = e.target.closest("[data-day-open]");
      if (!toggle) return;
      const row = toggle.closest(".day-hour-row");
      if (row) row.classList.toggle("is-closed", !toggle.checked);
    });

    document.getElementById("settings-schedule-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const db = getDb();
      const newWeekly = {};

      for (const { key, label } of DAY_ORDER) {
        const open = document.querySelector(`[data-day-open="${key}"]`).checked;
        const r1s = document.querySelector(`[data-r1-start="${key}"]`).value;
        const r1e = document.querySelector(`[data-r1-end="${key}"]`).value;
        const r2s = document.querySelector(`[data-r2-start="${key}"]`).value;
        const r2e = document.querySelector(`[data-r2-end="${key}"]`).value;

        const ranges = [];
        if (open) {
          if (!r1s || !r1e || Sch.parseTimeToMin(r1e) <= Sch.parseTimeToMin(r1s)) {
            ctx.showToast(`Revisa el Tramo 1 de ${label}`);
            return;
          }
          ranges.push({ start: r1s, end: r1e });
          if (r2s || r2e) {
            if (!r2s || !r2e || Sch.parseTimeToMin(r2e) <= Sch.parseTimeToMin(r2s)) {
              ctx.showToast(`Revisa el Tramo 2 de ${label}`);
              return;
            }
            ranges.push({ start: r2s, end: r2e });
          }
        }
        newWeekly[key] = { open, ranges };
      }

      const prevSchedule = JSON.parse(JSON.stringify(db.scheduleConfig));
      db.scheduleConfig.slotStepMinutes = Math.max(10, Number(document.getElementById("set-step").value) || 30);
      db.scheduleConfig.bufferMinutes = Math.max(0, Number(document.getElementById("set-buffer").value) || 0);
      db.scheduleConfig.minLeadTimeHours = Math.max(0, Number(document.getElementById("set-lead").value) || 0);
      db.scheduleConfig.maxAdvanceDays = Math.max(1, Number(document.getElementById("set-advance").value) || 30);
      db.scheduleConfig.weeklyHours = newWeekly;

      const ok = await persist("Horarios guardados ✓");
      if (!ok) db.scheduleConfig = prevSchedule;
    });

    // Ajustes: Marca, Estilo y Notificaciones MailApp
    document.getElementById("settings-brand-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const db = getDb();
      const t = db.tenant;
      const brandName = document.getElementById("set-brand-name").value.trim();
      if (!brandName) {
        ctx.showToast("El nombre del estudio no puede estar vacío.");
        return;
      }

      const ownerEmailEl = document.getElementById("set-owner-email");
      const publicUrlEl = document.getElementById("set-public-site-url");
      const ownerEmailVal = ownerEmailEl ? ownerEmailEl.value.trim().toLowerCase() : null;
      const publicUrlVal = publicUrlEl ? publicUrlEl.value.trim() : null;

      if (ownerEmailVal && !EMAIL_REGEX.test(ownerEmailVal)) {
        ctx.showToast("Revisa el formato del correo de la dueña.");
        return;
      }
      if (publicUrlVal && !/^https?:\/\//i.test(publicUrlVal)) {
        ctx.showToast("La URL pública debe comenzar con https://");
        return;
      }

      const prevTenant = JSON.parse(JSON.stringify(t));
      t.brandName = brandName;
      t.tagline = document.getElementById("set-tagline").value.trim();
      t.address = document.getElementById("set-address").value.trim();
      t.instagram = document.getElementById("set-instagram").value.trim();
      t.whatsappNumber = Sch.normalizePhoneDigits(document.getElementById("set-wa-number").value);
      if (ownerEmailVal !== null) t.ownerEmail = ownerEmailVal;
      if (publicUrlVal !== null) t.publicSiteUrl = publicUrlVal;
      t.theme = t.theme || {};
      t.theme.stickerDensity = document.getElementById("set-density").value;
      t.theme.accentCherry = document.getElementById("set-cherry-color").value;

      const ok = await persist("Marca y notificaciones actualizadas ✓");
      if (!ok) db.tenant = prevTenant;
    });

    // Ajustes: Cambio de PIN
    document.getElementById("settings-pin-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const db = getDb();
      const errEl = document.getElementById("pin-settings-error");
      errEl.hidden = true;

      const cur = document.getElementById("set-pin-current").value.trim();
      const next = document.getElementById("set-pin-new").value.trim();
      const conf = document.getElementById("set-pin-confirm").value.trim();

      if (cur !== String(db.tenant.adminPin || "1234")) {
        errEl.textContent = "El PIN actual no coincide.";
        errEl.hidden = false;
        return;
      }
      if (!/^\d{4}$/.test(next)) {
        errEl.textContent = "El nuevo PIN debe tener exactamente 4 dígitos numéricos.";
        errEl.hidden = false;
        return;
      }
      if (next !== conf) {
        errEl.textContent = "La confirmación no coincide con el nuevo PIN.";
        errEl.hidden = false;
        return;
      }

      const prevPin = db.tenant.adminPin;
      db.tenant.adminPin = next;
      const ok = await persist("PIN actualizado ✓");
      if (!ok) {
        db.tenant.adminPin = prevPin;
        return;
      }
      document.getElementById("set-pin-current").value = "";
      document.getElementById("set-pin-new").value = "";
      document.getElementById("set-pin-confirm").value = "";
    });

    // Ajustes: Guardar URL GAS
    document.getElementById("btn-save-gas").addEventListener("click", async () => {
      const db = getDb();
      const nextUrl = document.getElementById("set-gas-endpoint").value.trim();
      if (
        nextUrl &&
        window.NailStudioAdapters.isValidGasUrl &&
        !window.NailStudioAdapters.isValidGasUrl(nextUrl)
      ) {
        ctx.showToast("La URL debe ser una Web App válida de Apps Script (/exec).");
        return;
      }

      const prevUrl = db.tenant.gasEndpoint;
      const changed = nextUrl !== String(prevUrl || "").trim();
      db.tenant.gasEndpoint = nextUrl;
      const ok = await persist(
        changed
          ? "URL Apps Script guardada ✓ (recarga la página para aplicar el cambio)"
          : "URL Apps Script guardada ✓"
      );
      if (!ok) db.tenant.gasEndpoint = prevUrl;
    });

    // Respaldo: Exportar / Importar JSON
    document.getElementById("btn-export-json").addEventListener("click", () => {
      const dataStr = JSON.stringify(getDb(), null, 2);
      const blob = new Blob([dataStr], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `nail-studio-backup-${todayISO()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      ctx.showToast("Respaldo JSON descargado ✓");
    });

    document.getElementById("input-import-json").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        if (!confirm("Esto reemplazará los datos actuales del navegador por el archivo JSON. ¿Continuar?")) {
          e.target.value = "";
          return;
        }
        await ctx.importJson(text);
        document.getElementById("storage-status").textContent = "Respaldo importado ✓";
        ctx.showToast("JSON importado correctamente ✓");
        render();
      } catch (err) {
        ctx.showToast(err.message || "JSON inválido");
      } finally {
        e.target.value = "";
      }
    });

    // Cierre de modales admin
    [
      ["adm-block-close", "adm-block-modal"],
      ["adm-booking-close", "adm-booking-modal"],
      ["adm-ref-close", "adm-ref-modal"],
      ["adm-wa-close", "adm-wa-modal"],
      ["adm-service-close", "adm-service-modal"],
      ["adm-gallery-close", "adm-gallery-modal"],
    ].forEach(([closeId, modalId]) => {
      document.getElementById(closeId).addEventListener("click", () => {
        document.getElementById(modalId).hidden = true;
      });
      document.getElementById(modalId).addEventListener("click", (e) => {
        if (e.target.id === modalId) document.getElementById(modalId).hidden = true;
      });
    });
  }

  function init(context) {
    ctx = context;
    ui.agendaDate = todayISO();
    ui.incomeMonth = todayISO().slice(0, 7);
    if (!initialized) {
      bindEvents();
      initialized = true;
    }
  }

  function handleEscape() {
    closeAllModals();
  }

  return { init, render, handleEscape };
})();