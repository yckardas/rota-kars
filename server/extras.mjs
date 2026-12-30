// Tur rezervasyonuna sonradan eklenen serbest fiyatlı ekstra kalemler (özel transfer,
// konaklama, diğer). Tutarlar tam kuruş (tamsayı) olarak tutulur.
import { z } from "zod";

export const EXTRA_TYPES = {
  private_transfer: "Özel transfer",
  accommodation: "Konaklama",
  other: "Diğer",
};
export const EXTRA_TYPES_EN = {
  private_transfer: "Private transfer",
  accommodation: "Accommodation",
  other: "Other",
};

const lazy = (build) => {
  let value;
  return () => (value ??= build());
};
const ymd = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Geçerli bir tarih seçin.")
  .refine((s) => {
    const d = new Date(s + "T12:00:00Z");
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "Geçerli bir tarih seçin.");

export const extraInputSchema = lazy(() =>
  z
    .object({
      type: z.enum(Object.keys(EXTRA_TYPES)),
      label: z.string().trim().min(2).max(200),
      amount: z.number().int().min(1).max(100000000),
      nonRefundable: z.boolean().default(false),
      date: ymd.optional(),
    })
    .strict(),
);

export const extrasOf = (r) => (Array.isArray(r?.extras) ? r.extras : []);
export const extrasAmount = (r) =>
  extrasOf(r).reduce((s, e) => s + (Number(e.amount) || 0), 0);
export const nonRefundableAmount = (r) =>
  extrasOf(r).reduce(
    (s, e) => s + (e.nonRefundable ? Number(e.amount) || 0 : 0),
    0,
  );

// Turun kendi bedeli: indirim öncesi tur toplamı (transfer, ekstra ve iptal kesintisi hariç;
// kupon ve manuel indirim geri eklenir).
export const tourBase = (r) =>
  r.subtotal ??
  r.total -
    (r.transfer_amount || 0) -
    extrasAmount(r) +
    (r.discount_amount || 0) +
    (r.manual_discount_amount || 0) -
    (r.cancellation_fee || 0);

// price: false → tutarsız satır (herkese açık bilet sayfası ve PDF'i: belirteci bilen herkes
// görür, tutar yazılmaz). İade edilmez ibaresi her iki biçimde de kalır.
export function extraLine(e, lang = "tr", { price = true } = {}) {
  const en = lang === "en",
    name = (en ? EXTRA_TYPES_EN : EXTRA_TYPES)[e.type] || e.type,
    money = ((Number(e.amount) || 0) / 100).toLocaleString(
      en ? "en-GB" : "tr-TR",
      { minimumFractionDigits: 2 },
    ),
    note = e.nonRefundable
      ? en
        ? " (non-refundable on cancellation)"
        : " (iptalde iade edilmez)"
      : "";
  return price
    ? `${name} — ${e.label} · ${money} TL${note}`
    : `${name} — ${e.label}${note}`;
}

// Operasyon satırı (yolcu listesi, Excel): tür, açıklama ve varsa günü; tutar yazılmaz.
export const extraOpsLine = (e) =>
  `${EXTRA_TYPES[e.type] || e.type} — ${e.label}${e.date ? ` · ${e.date.split("-").reverse().join(".")}` : ""}`;

// Müşteriye dönen kalem: kimin eklediği ve iç kimlik çıkarılır.
export const customerExtra = (e) => ({
  type: e.type,
  label: e.label,
  amount: e.amount,
  nonRefundable: Boolean(e.nonRefundable),
  ...(e.date ? { date: e.date } : {}),
});
