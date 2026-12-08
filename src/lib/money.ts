// Panelde yazılan TL tutarı → kuruş. Geçersizse null (tutar sıfır olabilir; ≤ 0 kontrolü çağırandadır).
// Kurallar: boşluk ve "TL"/"₺" atılır; hem "." hem "," varsa sonuncusu ondalık ayracıdır;
// yalnız "." varsa ve 1-3 haneli gruplarla üçlü binlik düzenindeyse binliktir ("4.500" → 4500),
// değilse ondalıktır ("4500.5"); yalnız "," ondalıktır. 2'den fazla ondalık hane geçersizdir.
export function parseTl(text: string): number | null {
  const t = String(text).replace(/₺|tl/gi, "").replace(/\s+/g, "");
  if (!t || !/^[\d.,]+$/.test(t)) return null;
  const dot = t.lastIndexOf("."),
    comma = t.lastIndexOf(",");
  let n: string;
  if (dot >= 0 && comma >= 0) {
    const dec = dot > comma ? "." : ",",
      thou = dec === "." ? "," : ".";
    if (t.split(dec).length > 2) return null;
    n = t.split(thou).join("").replace(dec, ".");
  } else if (dot >= 0) {
    n = /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, "") : t;
  } else {
    n = t.replace(",", ".");
  }
  if (!/^\d+(\.\d{1,2})?$/.test(n)) return null;
  return Math.round(Number(n) * 100);
}
export const tlText = (kurus: number) =>
  "₺" +
  (kurus / 100).toLocaleString("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
// Geçersiz ya da ≤ 0 ise 0.
export const toKurus = (text: string) => {
  const n = parseTl(text);
  return n && n > 0 ? n : 0;
};
