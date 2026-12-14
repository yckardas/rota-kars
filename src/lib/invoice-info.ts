// Fatura bilgisi formu: sunucudaki server/invoice-info.mjs kurallarının istemci yansıması.
// Sunucu yetkili kalır; buradaki denetim yalnız anında geri bildirim içindir.
import { tcknValid } from "./tckn.ts";
import { vknValid } from "./vkn.ts";
import type { InvoiceInfo } from "./types";

export type CompanyInvoice = Extract<InvoiceInfo, { type: "company" }>;
export type InvoiceField = Exclude<keyof CompanyInvoice, "type">;

export const individualInvoice: InvoiceInfo = { type: "individual" };
export const emptyCompanyInvoice: CompanyInvoice = {
  type: "company",
  title: "",
  taxNo: "",
  taxOffice: "",
  address: "",
  district: "",
  city: "",
};

const LIMITS: Record<InvoiceField, [number, number]> = {
  title: [2, 200],
  taxNo: [10, 11],
  taxOffice: [2, 80],
  address: [5, 300],
  district: [2, 80],
  city: [2, 80],
};
export const invoiceLimits = LIMITS;

export const cleanTaxNo = (value: string) => value.replace(/[\s-]/g, "");

// Boş alan "zorunlu" sayılır; dolu ama kuralı bozan alan ayrı bir hata verir.
export type InvoiceFieldError = "required" | "length" | "taxNo";

export function invoiceFieldError(
  field: InvoiceField,
  raw: string,
): InvoiceFieldError | null {
  if (field === "taxNo") {
    const v = cleanTaxNo(raw);
    if (!v) return "required";
    if (/^\d{10}$/.test(v)) return vknValid(v) ? null : "taxNo";
    if (/^\d{11}$/.test(v)) return tcknValid(v) ? null : "taxNo";
    return "taxNo";
  }
  const v = raw.trim();
  if (!v) return "required";
  const [min, max] = LIMITS[field];
  return v.length < min || v.length > max ? "length" : null;
}

export function invoiceErrors(
  info: InvoiceInfo,
): Partial<Record<InvoiceField, InvoiceFieldError>> {
  if (info.type !== "company") return {};
  const out: Partial<Record<InvoiceField, InvoiceFieldError>> = {};
  for (const f of Object.keys(LIMITS) as InvoiceField[]) {
    const e = invoiceFieldError(f, info[f]);
    if (e) out[f] = e;
  }
  return out;
}

export const invoiceValid = (info: InvoiceInfo) =>
  Object.keys(invoiceErrors(info)).length === 0;

// İstek gövdesine eklenecek parça: bireysel ise hiçbir şey gönderilmez (sunucu varsayılanı bireysel).
export function invoiceBody(info: InvoiceInfo): {
  invoiceInfo?: CompanyInvoice;
} {
  if (info.type !== "company") return {};
  return {
    invoiceInfo: {
      type: "company",
      title: info.title.trim(),
      taxNo: cleanTaxNo(info.taxNo),
      taxOffice: info.taxOffice.trim(),
      address: info.address.trim(),
      district: info.district.trim(),
      city: info.city.trim(),
    },
  };
}

// Panelden gelen kaydı forma çevirir (yoksa bireysel).
export function invoiceFromRecord(
  info: Partial<CompanyInvoice> | { type?: string } | null | undefined,
): InvoiceInfo {
  if (!info || info.type !== "company") return individualInvoice;
  const c = info as Partial<CompanyInvoice>;
  return {
    ...emptyCompanyInvoice,
    title: c.title || "",
    taxNo: c.taxNo || "",
    taxOffice: c.taxOffice || "",
    address: c.address || "",
    district: c.district || "",
    city: c.city || "",
  };
}
