// Rezervasyonun fatura bilgisi: bireysel (varsayılan) ya da şirket. Şirket bilgisi
// vergi numarası içerdiği için veritabanında piiCipher ile şifreli tutulur.
import { z } from "zod";
import { tcknValid } from "./passenger-id.mjs";

const lazy = (build) => {
  let value;
  return () => (value ??= build());
};

// GİB vergi kimlik numarası (10 hane) algoritması.
export function vknValid(value) {
  if (!/^\d{10}$/.test(value)) return false;
  const d = [...value].map(Number);
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const t = (d[i] + (9 - i)) % 10;
    let x = (t * 2 ** (9 - i)) % 9;
    if (t !== 0 && x === 0) x = 9;
    sum += x;
  }
  return (10 - (sum % 10)) % 10 === d[9];
}

const text = (min, max) => z.string().trim().min(min).max(max);

export const invoiceInfoSchema = lazy(() =>
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("individual") }).strict(),
    z
      .object({
        type: z.literal("company"),
        title: text(2, 200),
        taxNo: z.string().transform((s) => s.replace(/[\s-]/g, "")),
        taxOffice: text(2, 80),
        address: text(5, 300),
        district: text(2, 80),
        city: text(2, 80),
      })
      .strict()
      .superRefine((c, ctx) => {
        if (!(vknValid(c.taxNo) || tcknValid(c.taxNo)))
          ctx.addIssue({
            code: "custom",
            path: ["taxNo"],
            message:
              "Geçerli bir vergi kimlik numarası (10 hane) ya da T.C. kimlik numarası (11 hane) girin.",
          });
      }),
  ]),
);

export const sealInvoiceInfo = (info, pii) =>
  !info || info.type === "individual" ? null : pii.seal(JSON.stringify(info));

export const openInvoiceInfo = (stored, pii) =>
  stored ? JSON.parse(pii.open(stored)) : { type: "individual" };
