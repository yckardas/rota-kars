import { useState } from "react";
import { useLang } from "../lib/i18n";
import {
  emptyCompanyInvoice,
  individualInvoice,
  invoiceFieldError,
  invoiceLimits,
  type CompanyInvoice,
  type InvoiceField,
  type InvoiceFieldError,
} from "../lib/invoice-info";
import type { InvoiceInfo } from "../lib/types";

// "Şirket adına fatura istiyorum" kutusu ve şirket alanları. Yönetim panelinde
// (panel) metinler Türkçe düz yazıdır; müşteri formlarında t() ile çevrilir.
export function InvoiceFields({
  value,
  onChange,
  idPrefix,
  panel = false,
}: {
  value: InvoiceInfo;
  onChange: (v: InvoiceInfo) => void;
  idPrefix: string;
  panel?: boolean;
}) {
  const { t } = useLang();
  const tt = panel ? (s: string) => s : t;
  const [touched, setTouched] = useState<Partial<Record<InvoiceField, true>>>(
    {},
  );
  const company = value.type === "company";

  const labels: Record<InvoiceField, string> = {
    title: tt("Şirket unvanı"),
    taxNo: tt("Vergi no / T.C. kimlik no"),
    taxOffice: tt("Vergi dairesi"),
    address: tt("Adres"),
    district: tt("İlçe"),
    city: tt("İl"),
  };
  const messages: Record<InvoiceFieldError, (f: InvoiceField) => string> = {
    required: () => tt("Bu alan zorunlu."),
    length: (f) =>
      tt("{min}-{max} karakter olmalı.")
        .replace("{min}", String(invoiceLimits[f][0]))
        .replace("{max}", String(invoiceLimits[f][1])),
    taxNo: () =>
      tt(
        "Geçerli bir 10 haneli vergi no ya da 11 haneli T.C. kimlik no girin.",
      ),
  };

  function field(f: InvoiceField, extra: { autoComplete?: string } = {}) {
    const err = company ? invoiceFieldError(f, value[f]) : null;
    const show = Boolean(err && touched[f] && (value as CompanyInvoice)[f]);
    const id = `${idPrefix}-invoice-${f}`;
    return (
      <label className="field" key={f}>
        {labels[f]}
        <input
          id={id}
          value={(value as CompanyInvoice)[f]}
          required
          minLength={f === "taxNo" ? undefined : invoiceLimits[f][0]}
          maxLength={f === "taxNo" ? 24 : invoiceLimits[f][1]}
          // Tarayıcının kendi denetimi gönderimi durdurup alana odaklansın diye.
          ref={(el) =>
            el?.setCustomValidity(
              err && el.value.trim() ? messages[err](f) : "",
            )
          }
          inputMode={f === "taxNo" ? "numeric" : undefined}
          autoComplete={extra.autoComplete ?? "off"}
          aria-invalid={show || undefined}
          aria-describedby={show ? id + "-err" : undefined}
          onBlur={() => setTouched((x) => ({ ...x, [f]: true }))}
          onChange={(e) =>
            onChange({ ...(value as CompanyInvoice), [f]: e.target.value })
          }
        />
        {show && err && (
          <small className="field-error form-error" id={id + "-err"}>
            {messages[err](f)}
          </small>
        )}
      </label>
    );
  }

  return (
    <div className="invoice-fields">
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={company}
          onChange={(e) => {
            setTouched({});
            onChange(
              e.target.checked ? emptyCompanyInvoice : individualInvoice,
            );
          }}
        />
        <span>{tt("Şirket adına fatura istiyorum")}</span>
      </label>
      {company && (
        <>
          <div className="form-grid">
            {field("title", { autoComplete: "organization" })}
            {field("taxNo")}
            {field("taxOffice")}
          </div>
          {field("address", { autoComplete: "street-address" })}
          <div className="form-grid">
            {field("district")}
            {field("city", { autoComplete: "address-level1" })}
          </div>
        </>
      )}
    </div>
  );
}
