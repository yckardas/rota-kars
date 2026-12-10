// Panelden elle yapılan indirim (manuel indirim). Rezervasyonda ayrı bir liste
// (manual_discounts) ve toplamı (manual_discount_amount) olarak tutulur; `total` her zaman
// indirim düşülmüş toplamdır. Üyelik kuponundan (discount_amount) bağımsızdır. Tutarlar kuruş.
import { z } from "zod";
import { AppError } from "./store.mjs";
import { depositFor } from "./payments.mjs";

export const DISCOUNT_TOO_BIG =
  "Bu değişiklikten sonra indirim toplamdan büyük kalıyor; önce indirimi geri alın.";
const REASON_MESSAGE = "İndirim açıklaması en az 5 karakter olmalı.";

const lazy = (build) => {
  let value;
  return () => (value ??= build());
};
// Açıklama iç nottur (müşteriye gitmez) ama zorunludur: boş, kısa ya da harfsiz metin reddedilir.
export const discountReasonSchema = lazy(() =>
  z
    .string({ error: REASON_MESSAGE })
    .trim()
    .min(5, REASON_MESSAGE)
    .max(300, "İndirim açıklaması en çok 300 karakter olabilir.")
    .refine((s) => /\p{L}/u.test(s), REASON_MESSAGE),
);
// Tutar (kuruş) ya da yüzde: tam olarak biri. Yüzde o anki tabana göre TL'ye çevrilir.
// requestId: aynı isteğin yeniden gönderilmesi (çift tıklama) ikinci indirim yazmaz.
export const discountInputSchema = lazy(() =>
  z
    .object({
      amount: z
        .number()
        .int()
        .min(1, "İndirim tutarı en az 0,01 TL olmalı.")
        .max(100000000)
        .optional(),
      percent: z
        .number()
        .gt(0, "İndirim yüzdesi 0'dan büyük olmalı.")
        .max(100, "İndirim yüzdesi en çok 100 olabilir.")
        .refine(
          (p) => Math.abs(p * 100 - Math.round(p * 100)) < 1e-9,
          "İndirim yüzdesi en çok iki ondalık olabilir.",
        )
        .optional(),
      reason: discountReasonSchema(),
      requestId: z.string().uuid().optional(),
    })
    .strict()
    .refine((x) => (x.amount === undefined) !== (x.percent === undefined), {
      message: "İndirim için tutar ya da yüzde girin (ikisi birden değil).",
      path: ["amount"],
    }),
);

export const discountsOf = (r) =>
  Array.isArray(r?.manual_discounts) ? r.manual_discounts : [];
export const manualDiscountOf = (r) => Number(r?.manual_discount_amount) || 0;

// Yüzdenin tabanı: etkin kayıtta o anki toplam, yeni rezervasyonda tur bedeli.
export const discountAmount = (base, input) =>
  input.amount ?? Math.round((Number(base) * input.percent) / 100);

// İndirim / geri almada kapora: ödeme türüne göre; türü olmayan eski kayıtta mevcut kural.
export function depositAfter(r, total) {
  if (r.payment_mode === "on_tour") return 0;
  if (r.payment_mode === "full") return total;
  if (r.payment_mode === "deposit") return depositFor(total);
  return r.deposit === r.total ? total : depositFor(total);
}

// Toplamı yeniden kuran işlemler: indirim yüzünden toplam eksiye düşerse işlem yapılmaz.
export function assertNonNegative(total) {
  if (total < 0) throw new AppError(409, DISCOUNT_TOO_BIG);
}
