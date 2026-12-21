// Ekip hatırlatması: seferi olmayan işler (panelden özel iş, online transferin her bacağı)
// başlamadan belirli gün önce yönetim uygulamasına anlık bildirim (Sahip ve Operasyon; rehber
// almaz, bkz. push.mjs). Süre özel işte işin kendisinde (custom_job.reminderDays, panel
// formunda seçilir; varsayılan 3 gün, 0 = bildirim yok); müşterinin sitede açtığı online
// transferde panelden tek genel ayardır (integration_settings "service_reminders").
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
import { pointLabel } from "./transfer-booking.mjs";

const SETTINGS_ID = "service_reminders";
const DAY = 86400000;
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
  // Hatırlatma zamanı geldi mi: başlangıç − gün ≤ şimdi < başlangıç ve o an kayıttan sonra.
  const due = (now, start, days, createdAt) =>
    days > 0 && Number.isFinite(start) && start > now && start - days * DAY <= now && start - days * DAY >= (createdAt || 0);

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
        const job = r.custom_job || {},
          days = job.reminderDays ?? DEFAULT_REMINDER_DAYS,
          start = startAt(r.service_date, r.service_time);
        if (!due(now, start, days, r.created_at)) continue;
        const type = CUSTOM_JOB_TYPES[job.type] || "Özel iş";
        if (
          await send(`service_reminder:${r.reference}:${r.service_date}:${r.service_time}:${days}`, {
            title: `${whenText(days)}: ${type} · ${trDate(r.service_date)} ${r.service_time}`.slice(0, 110),
            body: [
              job.title,
              job.destination ? `${job.pickup} → ${job.destination}` : job.pickup,
              `${r.pax} kişi${job.vehicle ? " · " + job.vehicle : ""}`,
              r.name,
              r.status === "pending_agency" ? "Onay bekliyor" : "",
            ]
              .filter(Boolean)
              .join(" · ")
              .slice(0, 240),
            url: "/yonetim?sekme=reservations&ref=" + r.reference,
          })
        )
          sent++;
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
            const start = startAt(l.date, l.time);
            if (!due(now, start, transferDays, r.created_at)) continue;
            const point = pointLabel(b.point),
              route = l.type === "arrival" ? `${point} → ${b.address}` : `${b.address} → ${point}`;
            if (
              await send(`service_reminder:${r.reference}:${l.type}:${l.date}:${l.time}:${transferDays}`, {
                title: `${whenText(transferDays)}: Online transfer (${l.type === "arrival" ? "geliş" : "dönüş"}) · ${trDate(l.date)} ${l.time}`.slice(0, 110),
                body: [route, l.flight && `uçuş/sefer ${l.flight}`, `${r.pax} kişi`, r.name, r.status === "pending_agency" ? "Ödeme bekliyor" : ""]
                  .filter(Boolean)
                  .join(" · ")
                  .slice(0, 240),
                url: "/yonetim?sekme=reservations&ref=" + r.reference,
              })
            )
              sent++;
          }
        }
      }
      return sent;
    },
  };
}
