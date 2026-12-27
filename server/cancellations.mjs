// Rezervasyon iptalinin nedeni ve iptal raporu. Panelden iptalde neden ve açıklama zorunludur;
// ikisi de acentenin iç bilgisidir (müşteri yanıtına ve e-postasına girmez).
import { z } from "zod";

export const CANCEL_REASONS = {
  customer_gave_up: "Müşteri vazgeçti",
  price: "Fiyat / bütçe",
  date_change: "Tarih uymadı",
  weather_road: "Hava / yol",
  vehicle_driver: "Araç / şoför sorunu",
  low_demand: "Yeterli katılımcı yok",
  unreachable: "Müşteriye ulaşılamadı / ödeme gelmedi",
  duplicate: "Mükerrer / hatalı kayıt",
  other: "Diğer",
};
// Müşterinin siteden kendi iptal ettiği ödenmemiş ön rezervasyon (açıklama istenmez) ve bu
// kuraldan önceki iptaller; panelde seçilemez.
const SYSTEM_REASONS = {
  customer_site: "Müşteri siteden iptal etti",
  unknown: "Nedeni yazılmamış",
};
export const cancelReasonLabel = (reason) =>
  CANCEL_REASONS[reason] || SYSTEM_REASONS[reason] || SYSTEM_REASONS.unknown;

export const cancelInputSchema = () =>
  z.object({
    reason: z
      .unknown()
      .refine((x) => typeof x === "string" && Object.hasOwn(CANCEL_REASONS, x), "İptal nedenini seçin."),
    note: z
      .unknown()
      .refine((x) => typeof x === "string" && x.trim().length >= 3, "İptal açıklamasını yazın.")
      .transform((x) => String(x).trim())
      .refine((x) => x.length <= 500, "İptal açıklaması en çok 500 karakter olabilir."),
  });

// İptal edilen kayıtlar, en yeni iptal üstte (tutarlar kuruş). audits: iptal zamanı kayıtta
// olmayan eski iptaller için denetim satırları.
export function cancellationRows({ reservations, audits, nameOf, externalCostOf, externalPaidOf }) {
  const auditAt = new Map();
  for (const a of audits) {
    // Müşteri talebinin ardından acente iptal ettiyse iptalin kendi zamanı geçerli.
    const old = auditAt.get(a.reservation_id),
      rank = a.event === "cancelled" ? 1 : 0;
    if (!old || rank > old.rank || (rank === old.rank && a.created_at > old.at))
      auditAt.set(a.reservation_id, { rank, at: a.created_at });
  }
  return reservations
    .map((r) => {
      const c = r.cancellation || {},
        reason = c.reason || "unknown";
      return {
        reference: r.reference,
        kind: r.kind || "tour",
        service: nameOf(r),
        title: r.kind === "custom" ? r.custom_job?.title || "" : "",
        name: r.name,
        date: r.date,
        time: r.start_time || "",
        at: c.at || auditAt.get(r.id)?.at || null,
        by: c.by?.name || "",
        reason,
        reasonLabel: cancelReasonLabel(reason),
        note: c.note || "",
        total: Number(r.total),
        // Kaçan ciro, Finans'taki ciro tanımıyla: toplam − dış transfere verilecek tutar.
        // Mükerrer / hatalı kayıt gerçek bir satış değildir.
        lost: reason === "duplicate" ? 0 : Number(r.total) - externalCostOf(r),
        kept: Number(r.net_paid || 0),
        refunded: Number(r.refunded_total || 0),
        company: r.custom_job?.externalCompany || "",
        externalPaid: externalPaidOf(r),
      };
    })
    .sort((a, b) => (b.at || 0) - (a.at || 0) || a.reference.localeCompare(b.reference));
}
