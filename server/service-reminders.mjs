// Ekip hatırlatması: seferi olmayan işler (panelden özel iş, online transferin her bacağı)
// başlamadan belirli gün önce yönetim uygulamasına anlık bildirim (Sahip ve Operasyon; rehber
// almaz, bkz. push.mjs). Süre özel işte işin kendisinde (custom_job.reminderDays, panel
// formunda seçilir; varsayılan 3 gün, 0 = bildirim yok); müşterinin sitede açtığı online
// transferde panelden tek genel ayardır (integration_settings "service_reminders"). Aynı genel
// ayar tur rezervasyonuna eklenen ekstralar ve turla birlikte alınan transfer için de geçerlidir;
// bunların saati kayıtta olmadığından bildirim gününden önce saat 09:00'da gider (tarihsiz
// ekstra ve turla alınan transfer: tur günü).
//
// Buna ek olarak iş günü sabahı 07:00'de ikinci bir hatırlatma gider; 08:00'den erken başlayan
// işte sabah geç kalacağı için önceki akşam 20:00'de. Süre 0 (bildirim yok) ise o da gitmez.
//
// Bildirim zamanı gelince (başlangıç − gün) iş başlayana kadar bir kez gider; tarih, saat ya da
// süre değişirse yeni değer için yeniden gider (push_log anahtarı bunları içerir). Hatırlatma
// anı kayıt açılmadan önce geçmişse (ör. iki gün sonraki işe 3 günlük hatırlatma) gönderilmez:
// ekip işi zaten açarken öğrenmiştir.
import { z } from "zod";
import {
  CUSTOM_JOB_TYPES,
  DEFAULT_REMINDER_DAYS,
  REMINDER_DAY_OPTIONS,
  reminderDaysSchema,
} from "./custom-job.mjs";
import { EXTRA_TYPES, extrasOf } from "./extras.mjs";
import { transferRoute } from "./transfer.mjs";
import { pointLabel } from "./transfer-booking.mjs";

const SETTINGS_ID = "service_reminders";
const DAY = 86400000;
// Saati olmayan (tura ek) işlerin bildirim saati.
const ADDON_TIME = "09:00";
// İş günü hatırlatması: sabah saati, bu saatten erken başlayan işte önceki akşam.
const MORNING_TIME = "07:00";
const EARLY_BEFORE = "08:00";
const EVENING_TIME = "20:00";
// Saati olmayan işin sabah hatırlatması en geç bu saate kadar gider (sunucu gecikirse).
const ADDON_UNTIL = "18:00";
const LIVE = ["pending_agency", "confirmed"];
// En uzun seçenek kadar ileriye bakılır.
const HORIZON = Math.max(...REMINDER_DAY_OPTIONS);

const startAt = (date, time) => Date.parse(`${date}T${time}:00+03:00`);
const trDate = (s) => {
  const [y, m, d] = String(s || "").split("-");
  return `${d}.${m}.${y}`;
};
const whenText = (days) => (days === 1 ? "Yarın" : `${days} gün sonra`);

export const settingsSchema = () => z.object({ transferDays: reminderDaysSchema() });

export function createServiceReminders(db, { clock, push, localDate }) {
  const settings = async () => {
    const body = (await db.one("integration_settings", { _id: SETTINGS_ID }))?.body;
    const parsed = body && settingsSchema().safeParse(body);
    return parsed?.success ? parsed.data : { transferDays: DEFAULT_REMINDER_DAYS };
  };
  // Tek bildirim: olay başına bir kez (push_log); gönderim hatası işi durdurmaz.
  const send = async (key, message) => {
    if (!(await db.insertIfAbsent("push_log", key, { kind: "service_reminder", created_at: clock() }))) return false;
    try {
      await push.notifyAdmins({ ...message, kind: "service_reminder" });
    } catch (error) {
      console.error(JSON.stringify({ level: "error", job: "service_reminders", message: String(error?.message || error) }));
    }
    return true;
  };
  // Hatırlatma zamanı geldi mi: an ≤ şimdi < bitiş ve o an kayıttan sonra.
  const due = (now, at, until, createdAt) =>
    Number.isFinite(at) && at <= now && now < until && at >= (createdAt || 0);
  // Bir işin iki hatırlatması: gününden önce (seçilen süre) ve iş günü sabahı. time yoksa
  // (tura ek işler) saat yazılmaz. Gönderilen bildirim sayısını döner.
  const remind = async (now, { key, date, time = "", days, createdAt, type, body, reference }) => {
    if (!date || !(days > 0)) return 0;
    const start = startAt(date, time || ADDON_TIME),
      early = Boolean(time) && time < EARLY_BEFORE,
      dayAt = early ? startAt(date, EVENING_TIME) - DAY : startAt(date, MORNING_TIME),
      message = (when) => ({
        title: `${when}: ${type} · ${trDate(date)}${time ? " " + time : ""}`.slice(0, 110),
        body: body.filter(Boolean).join(" · ").slice(0, 240),
        url: "/yonetim?sekme=reservations&ref=" + reference,
      });
    let sent = 0;
    if (due(now, start - days * DAY, start, createdAt) && (await send(`${key}:${days}`, message(whenText(days))))) sent++;
    if (
      due(now, dayAt, time ? start : startAt(date, ADDON_UNTIL), createdAt) &&
      (await send(`${key}:day`, message(early ? "Yarın" : "Bugün")))
    )
      sent++;
    return sent;
  };

  return {
    settings,
    async saveSettings(input) {
      const value = settingsSchema().parse(input);
      await db.upsert("integration_settings", SETTINGS_ID, { id: SETTINGS_ID, body: value, updated_at: clock() });
      return settings();
    },
    // Zamanlayıcı (server/index.mjs) dakikalar içinde bir çağırır; gönderilen bildirim sayısını döner.
    async run() {
      if (!push) return 0;
      const now = clock(),
        from = localDate(now),
        to = localDate(now + (HORIZON + 1) * DAY),
        { transferDays } = await settings();
      let sent = 0;
      const customs = await db.find("reservations", {
        kind: "custom",
        status: { $in: LIVE },
        service_date: { $gte: from, $lte: to },
      });
      for (const r of customs) {
        const job = r.custom_job || {};
        sent += await remind(now, {
          key: `service_reminder:${r.reference}:${r.service_date}:${r.service_time}`,
          date: r.service_date,
          time: r.service_time,
          days: job.reminderDays ?? DEFAULT_REMINDER_DAYS,
          createdAt: r.created_at,
          type: CUSTOM_JOB_TYPES[job.type] || "Özel iş",
          body: [
            job.title,
            job.destination ? `${job.pickup} → ${job.destination}` : job.pickup,
            `${r.pax} kişi${job.vehicle ? " · " + job.vehicle : ""}`,
            r.name,
            r.status === "pending_agency" && "Onay bekliyor",
          ],
          reference: r.reference,
        });
      }
      if (transferDays > 0) {
        const transfers = await db.find("reservations", {
          kind: "transfer",
          status: { $in: LIVE },
          "transfer_booking.legs": { $elemMatch: { date: { $gte: from, $lte: to } } },
        });
        for (const r of transfers) {
          const b = r.transfer_booking || {};
          for (const l of b.legs || []) {
            const point = pointLabel(b.point);
            sent += await remind(now, {
              key: `service_reminder:${r.reference}:${l.type}:${l.date}:${l.time}`,
              date: l.date,
              time: l.time,
              days: transferDays,
              createdAt: r.created_at,
              type: `Online transfer (${l.type === "arrival" ? "geliş" : "dönüş"})`,
              body: [
                l.type === "arrival" ? `${point} → ${b.address}` : `${b.address} → ${point}`,
                l.flight && `uçuş/sefer ${l.flight}`,
                `${r.pax} kişi`,
                r.name,
                r.status === "pending_agency" && "Ödeme bekliyor",
              ],
              reference: r.reference,
            });
          }
        }
        // Tura ekler: ekstralar kendi gününde (yoksa tur gününde), turla alınan transfer tur gününde.
        const tourDates = new Map(
            (
              await db.find("departures", { date: { $gte: from, $lte: to } }, { projection: { id: 1, date: 1 } })
            ).map((d) => [d.id, d.date]),
          ),
          tourBookings = await db.find("reservations", {
            kind: null,
            status: { $in: LIVE },
            $or: [
              { extras: { $elemMatch: { date: { $gte: from, $lte: to } } } },
              {
                departure_id: { $in: [...tourDates.keys()] },
                $or: [{ "extras.0": { $exists: true } }, { transfer: { $ne: null } }],
              },
            ],
          });
        for (const r of tourBookings) {
          const tourDate = tourDates.get(r.departure_id),
            items = extrasOf(r).map((e, i) => ({
              key: `extra:${e.id || i}`,
              type: `${EXTRA_TYPES[e.type] || e.type} (tura ek)`,
              text: e.label,
              date: e.date || tourDate,
              createdAt: e.created_at,
            }));
          if (r.transfer)
            items.push({
              key: "transfer",
              type: "Online transfer (turla birlikte)",
              text: [transferRoute(r.transfer).route, r.transfer.info].filter(Boolean).join(" · "),
              date: tourDate,
              createdAt: r.created_at,
            });
          for (const x of items)
            sent += await remind(now, {
              key: `service_reminder:${r.reference}:${x.key}:${x.date}`,
              date: x.date,
              days: transferDays,
              createdAt: x.createdAt,
              type: x.type,
              body: [x.text, `${r.seats.length} kişi`, r.name, r.status === "pending_agency" && "Onay bekliyor"],
              reference: r.reference,
            });
        }
      }
      return sent;
    },
  };
}
