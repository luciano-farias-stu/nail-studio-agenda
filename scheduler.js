/* ==========================================================================
   Motor anti-choques, utilidades de fecha Chile y generador de WhatsApp
   ========================================================================== */
window.NailStudioScheduler = (function () {
  function parseTimeToMin(timeStr) {
    if (!timeStr || typeof timeStr !== "string") return 0;
    const [h, m] = timeStr.split(":").map(Number);
    return (h || 0) * 60 + (m || 0);
  }

  function minToTime(totalMin) {
    const safe = Math.max(0, Math.round(totalMin));
    const h = String(Math.floor(safe / 60)).padStart(2, "0");
    const m = String(safe % 60).padStart(2, "0");
    return `${h}:${m}`;
  }

  function resolveBufferMinutes(cfg) {
    const raw = cfg?.bufferMinutes;
    if (raw === undefined || raw === null || raw === "") return 15;
    return Math.max(0, Number(raw) || 0);
  }

  // Parse local seguro (evita desfase de día por UTC en Chile -03:00)
  function parseISODateLocal(dateISO) {
    const [y, m, d] = dateISO.split("-").map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  }

  function formatDateToISO(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const day = String(dateObj.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function formatDateLongES(dateISO) {
    const d = parseISODateLocal(dateISO);
    const formatted = new Intl.DateTimeFormat("es-CL", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(d);
    return formatted.charAt(0).toUpperCase() + formatted.slice(1);
  }

  function getDayChipsMeta(dateObj) {
    const weekday = new Intl.DateTimeFormat("es-CL", { weekday: "short" })
      .format(dateObj)
      .replace(/\./g, "");
    const month = new Intl.DateTimeFormat("es-CL", { month: "short" })
      .format(dateObj)
      .replace(/\./g, "");
    return {
      weekdayShort: weekday.charAt(0).toUpperCase() + weekday.slice(1),
      monthShort: month.charAt(0).toUpperCase() + month.slice(1),
      dayNum: String(dateObj.getDate()),
    };
  }

  function normalizePhoneDigits(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    if (!digits) return "";
    if (digits.startsWith("56") && digits.length >= 11) return digits;
    if (digits.length === 9 && digits.startsWith("9")) return `56${digits}`;
    if (digits.length === 8) return `569${digits}`;
    return digits;
  }

  function formatChilePhoneDisplay(raw) {
    const d = normalizePhoneDigits(raw);
    if (d.length === 11 && d.startsWith("569")) {
      return `+56 9 ${d.slice(3, 7)} ${d.slice(7)}`;
    }
    return d ? `+${d}` : raw;
  }

  function isValidChilePhone(raw) {
    const d = normalizePhoneDigits(raw);
    return d.length >= 10 && d.length <= 15;
  }

  function getOccupiedIntervals(db, dateISO) {
    const defaultBuffer = resolveBufferMinutes(db.scheduleConfig);

    const bookingIntervals = (db.bookings || [])
      .filter((b) => b.date === dateISO && b.status !== "Cancelada")
      .map((b) => {
        const start = parseTimeToMin(b.startTime);
        const end = parseTimeToMin(b.endTime);
        const buf = typeof b.bufferMin === "number" ? b.bufferMin : defaultBuffer;
        return { kind: "booking", start, end, endWithBuffer: end + buf };
      });

    const blockIntervals = (db.manualBlocks || [])
      .filter((blk) => blk.date === dateISO)
      .map((blk) => {
        const start = parseTimeToMin(blk.startTime);
        const end = parseTimeToMin(blk.endTime);
        return { kind: "block", start, end, endWithBuffer: end };
      });

    return [...bookingIntervals, ...blockIntervals];
  }

  function getAvailableSlots(db, dateISO, durationMin, nowDate = new Date()) {
    if (!durationMin || durationMin <= 0) return [];
    const cfg = db.scheduleConfig || {};
    const step = Number(cfg.slotStepMinutes) || 30;
    const buffer = resolveBufferMinutes(cfg);
    const minLeadHours = Number(cfg.minLeadTimeHours) || 0;

    const dateObj = parseISODateLocal(dateISO);
    const dayKey = String(dateObj.getDay());
    const dayCfg = cfg.weeklyHours?.[dayKey];
    if (!dayCfg || !dayCfg.open || !Array.isArray(dayCfg.ranges)) return [];

    const todayStr = formatDateToISO(nowDate);
    const isToday = dateISO === todayStr;
    const minAllowedStartToday =
      nowDate.getHours() * 60 + nowDate.getMinutes() + minLeadHours * 60;

    const occupied = getOccupiedIntervals(db, dateISO);
    const slots = [];

    dayCfg.ranges.forEach((range) => {
      const rStart = parseTimeToMin(range.start);
      const rEnd = parseTimeToMin(range.end);

      for (let t = rStart; t + durationMin <= rEnd; t += step) {
        if (isToday && t < minAllowedStartToday) continue;

        const candidateEnd = t + durationMin;
        const collides = occupied.some((occ) => {
          if (occ.kind === "booking") {
            // Exige buffer entre citas tanto antes como después
            return t < occ.endWithBuffer && candidateEnd + buffer > occ.start;
          }
          // Bloqueo manual: evita que el servicio pise el tramo bloqueado
          return t < occ.end && candidateEnd > occ.start;
        });

        if (!collides) {
          slots.push({
            startTime: minToTime(t),
            endTime: minToTime(candidateEnd),
            startMin: t,
            endMin: candidateEnd,
          });
        }
      }
    });

    return slots;
  }

  function getAvailableDates(db, durationMin, nowDate = new Date()) {
    const maxDays = Number(db.scheduleConfig?.maxAdvanceDays) || 30;
    const result = [];
    const baseDate = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate()
    );

    for (let i = 0; i < maxDays; i++) {
      const d = new Date(baseDate);
      d.setDate(baseDate.getDate() + i);
      const iso = formatDateToISO(d);
      const dayKey = String(d.getDay());
      const dayCfg = db.scheduleConfig?.weeklyHours?.[dayKey];
      const isOpen = Boolean(dayCfg && dayCfg.open && (dayCfg.ranges || []).length);
      const slots = isOpen ? getAvailableSlots(db, iso, durationMin, nowDate) : [];
      const meta = getDayChipsMeta(d);

      result.push({
        iso,
        isToday: i === 0,
        isOpen,
        slotCount: slots.length,
        weekdayShort: i === 0 ? "Hoy" : meta.weekdayShort,
        dayNum: meta.dayNum,
        monthShort: meta.monthShort,
      });
    }

    return result;
  }

  function buildWhatsAppMessage({ tenant, booking, referenceLabel, hasLocalPhoto }) {
    const extrasText =
      booking.addonNames && booking.addonNames.length
        ? booking.addonNames.join(", ")
        : "Sin extras";

    const totalFormatted =
      "$" + Number(booking.totalPriceCLP || 0).toLocaleString("es-CL", { maximumFractionDigits: 0 });

    const lines = [
      `¡Hola! Quiero confirmar una reserva en *${tenant.brandName}*:`,
      "",
      `• *Código:* ${booking.id}`,
      `• *Servicio:* ${booking.baseServiceName}`,
      `• *Extras:* ${extrasText}`,
      `• *Fecha:* ${formatDateLongES(booking.date)}`,
      `• *Horario:* ${booking.startTime} – ${booking.endTime} (${booking.durationMin} min aprox.)`,
      `• *Total estimado:* ${totalFormatted}`,
      "",
      `• *Nombre:* ${booking.clientName}`,
      `• *WhatsApp:* ${formatChilePhoneDisplay(booking.clientPhone)}`,
    ];

    if (booking.clientEmail) {
      lines.push(`• *Correo:* ${booking.clientEmail}`);
    }

    if (referenceLabel) {
      lines.push(`• *Referencia:* ${referenceLabel}`);
    } else if (booking.referenceUrl) {
      lines.push(`• *Link referencia:* ${booking.referenceUrl}`);
    }

    if (hasLocalPhoto) {
      lines.push("• *Foto de referencia:* Te la adjunto enseguida aquí en el chat.");
    }

    if (booking.notes) {
      lines.push(`• *Notas:* ${booking.notes}`);
    }

    lines.push("", "¿Me confirmas disponibilidad? Muchas gracias.");
    return lines.join("\n");
  }

  function buildWhatsAppUrl(studioPhone, message) {
    const digits = normalizePhoneDigits(studioPhone);
    return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
  }

  return {
    parseTimeToMin,
    minToTime,
    parseISODateLocal,
    formatDateToISO,
    formatDateLongES,
    normalizePhoneDigits,
    formatChilePhoneDisplay,
    isValidChilePhone,
    getAvailableSlots,
    getAvailableDates,
    buildWhatsAppMessage,
    buildWhatsAppUrl,
  };
})();