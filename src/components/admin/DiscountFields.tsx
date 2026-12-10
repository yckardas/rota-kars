import { parseTl, tlText } from "../../lib/money";

// Manuel indirim girişi (rezervasyon kartındaki pencere ve yeni rezervasyon formu): TL ya da
// yüzde, zorunlu açıklama. Kayıt sunucuda hep TL (kuruş) tutulur; yüzde o anki tabana göre
// çevrilir (sunucu aynı yuvarlamayı yapar: Math.round(taban × yüzde / 100)).
export type DiscountDraft = {
  mode: "amount" | "percent";
  value: string;
  reason: string;
};
export const emptyDiscount: DiscountDraft = {
  mode: "amount",
  value: "",
  reason: "",
};

// "%12,5", "12.5", "10" → sayı; geçersiz, ≤ 0, > 100 ya da ikiden fazla ondalık → null.
export function parsePercent(text: string): number | null {
  const t = String(text)
    .replace(/%/g, "")
    .replace(/\s+/g, "")
    .replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n > 0 && n <= 100 ? n : null;
}
// Taslaktan sunucuya gidecek değer ve hesaplanan TL tutarı; boş ya da geçersizse null.
export function discountFromDraft(d: DiscountDraft, base: number) {
  if (!d.value.trim()) return null;
  if (d.mode === "percent") {
    const percent = parsePercent(d.value);
    return percent === null
      ? null
      : { amount: Math.round((base * percent) / 100), percent };
  }
  const amount = parseTl(d.value);
  return amount && amount > 0 ? { amount, percent: null } : null;
}
// Sunucudaki kuralla aynı: kırpılmış, en az 5 karakter ve en az bir harf.
export const reasonOk = (reason: string) =>
  reason.trim().length >= 5 && /\p{L}/u.test(reason);
// Sunucuya giden gövde: tutar ya da yüzde (ikisi birden değil) ve açıklama.
export const discountBody = (d: DiscountDraft, base: number) => {
  const c = discountFromDraft(d, base);
  if (!c) return null;
  return c.percent !== null
    ? { percent: c.percent, reason: d.reason.trim() }
    : { amount: c.amount, reason: d.reason.trim() };
};

export function DiscountFields({
  value: d,
  onChange,
  base,
  max,
  name,
}: {
  value: DiscountDraft;
  onChange: (next: DiscountDraft) => void;
  // Yüzdenin tabanı (kuruş) ve izin verilen en yüksek indirim.
  base: number;
  max: number;
  name: string;
}) {
  const computed = discountFromDraft(d, base),
    tooBig = Boolean(computed && computed.amount > max),
    zero = Boolean(computed && computed.amount < 1);
  return (
    <div className="discount-fields">
      <div className="choice-row" role="radiogroup" aria-label="İndirim türü">
        {(
          [
            ["amount", "Tutar (TL)"],
            ["percent", "Yüzde (%)"],
          ] as const
        ).map(([mode, label]) => (
          <label key={mode} className="checkbox-label">
            <input
              type="radio"
              name={name + "-mode"}
              checked={d.mode === mode}
              onChange={() => onChange({ ...d, mode, value: "" })}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <label className="field">
        {d.mode === "percent" ? "İndirim yüzdesi" : "İndirim tutarı (TL)"}
        <input
          value={d.value}
          onChange={(e) => onChange({ ...d, value: e.target.value })}
          inputMode="decimal"
          placeholder={
            d.mode === "percent" ? "Ör. 10 veya 12,5" : "Ör. 500 veya 1.250,50"
          }
          aria-invalid={
            Boolean(d.value.trim()) && (!computed || tooBig || zero)
          }
        />
        {d.value.trim() && (
          <small className={computed && !tooBig && !zero ? "muted" : "error"}>
            {!computed
              ? d.mode === "percent"
                ? "Geçersiz yüzde (0'dan büyük, en çok 100, en çok iki ondalık)"
                : "Geçersiz tutar"
              : zero
                ? "İndirim en az 0,01 TL olmalı"
                : tooBig
                  ? `En çok ${tlText(max)} indirim yapılabilir`
                  : (d.mode === "percent" ? "= " : "") +
                    "−" +
                    tlText(computed.amount)}
          </small>
        )}
      </label>
      <label className="field">
        Açıklama (zorunlu)
        <textarea
          value={d.reason}
          onChange={(e) => onChange({ ...d, reason: e.target.value })}
          rows={2}
          minLength={5}
          maxLength={300}
          required={Boolean(d.value.trim())}
          placeholder="Ör. Telefonda pazarlık, şikâyet telafisi, sadık müşteri"
        />
        <small className={d.reason && !reasonOk(d.reason) ? "error" : "muted"}>
          {d.reason && !reasonOk(d.reason)
            ? "Açıklama en az 5 karakter olmalı."
            : "Bu açıklama müşteriye gösterilmez; yalnız panelde ve geçmişte görünür."}
        </small>
      </label>
    </div>
  );
}
