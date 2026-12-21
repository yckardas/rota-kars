// Rezervasyondan fatura kalemleri ve KDV hesabı (saf modül; DB ve I/O yok). Tutarlar kuruş
// cinsinden tamsayıdır. Peynisar'daki e-archive-amounts.ts'ten uyarlanmıştır. Kalemlerin
// toplamı r.total ile birebir tutmuyorsa hiçbir şey faturalanmaz.
import { extrasOf } from "./extras.mjs";
import { manualDiscountOf } from "./discounts.mjs";

export const VAT_KEYS = [
  "tour_domestic",
  "tour_abroad",
  "transfer",
  "accommodation",
  "vehicle_rental",
  "other",
  "cancellation_fee",
];

const RATES = [0, 1, 10, 20];

export class AmountError extends Error {
  constructor(code) {
    super(code);
    this.name = "AmountError";
    this.code = code;
  }
}

const EXTRA_CATEGORY = {
  private_transfer: "transfer",
  accommodation: "accommodation",
  other: "other",
};
const JOB_CATEGORY = {
  private_transfer: "transfer",
  vehicle_rental: "vehicle_rental",
};

function mainItem(r, abroad) {
  if (r.kind === "transfer")
    return { name: "Transfer hizmeti", category: "transfer" };
  if (r.kind === "custom") {
    const type = r.custom_job?.type;
    return {
      name: r.custom_job?.title || "Özel iş",
      category: JOB_CATEGORY[type] || "other",
    };
  }
  return {
    name: "Tur hizmeti",
    category: abroad ? "tour_abroad" : "tour_domestic",
  };
}

function vatOf(vat, category) {
  const s = vat?.[category];
  if (!s || typeof s.rate !== "number" || !RATES.includes(s.rate))
    throw new AmountError(`vat_missing:${category}`);
  if (s.rate === 0) {
    if (!s.exemption_code || !s.exemption_reason)
      throw new AmountError(`vat_exemption_missing:${category}`);
    return {
      rate: 0,
      exemption: { code: s.exemption_code, reason: s.exemption_reason },
    };
  }
  return { rate: s.rate, exemption: null };
}

export function invoiceLines(r, { vat, abroad = false } = {}) {
  const total = Number(r.total) || 0;
  if (total === 0) throw new AmountError("empty_invoice");
  if (total < 0) throw new AmountError("invoice_total_mismatch");

  // Kind "transfer" kaydında transfer_amount ana kalemin kendisidir; ayrıca satır olmaz.
  const transfer =
    r.kind === "transfer" || r.kind === "custom"
      ? 0
      : Number(r.transfer_amount ?? r.transfer?.amount) || 0;
  const extras = extrasOf(r);
  const fee = Number(r.cancellation_fee) || 0;
  const extrasSum = extras.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const base = total + manualDiscountOf(r) - transfer - fee - extrasSum;
  if (base < 0) throw new AmountError("invoice_total_mismatch");

  const items = [];
  if (base > 0) items.push({ ...mainItem(r, abroad), gross: base });
  if (transfer > 0)
    items.push({
      name: "Transfer hizmeti",
      category: "transfer",
      gross: transfer,
    });
  for (const e of extras) {
    const gross = Number(e.amount) || 0;
    if (gross > 0)
      items.push({
        name: e.label || "Ek hizmet",
        category: EXTRA_CATEGORY[e.type] || "other",
        gross,
      });
  }
  if (fee > 0)
    items.push({
      name: "İptal bedeli",
      category: "cancellation_fee",
      gross: fee,
    });
  if (!items.length) throw new AmountError("empty_invoice");

  const rated = items.map((i) => ({ ...i, ...vatOf(vat, i.category) }));

  // Elle indirim: brüt tutarla orantılı, taban değer; artan kuruşlar sondan başa, pozitif kalanlara.
  const discount = manualDiscountOf(r);
  const grossTotal = rated.reduce((s, i) => s + i.gross, 0);
  const discounts = rated.map((i) =>
    discount > 0 ? Math.floor((discount * i.gross) / grossTotal) : 0,
  );
  let remainder = discount - discounts.reduce((s, d) => s + d, 0);
  while (remainder > 0) {
    let gave = false;
    for (let n = discounts.length - 1; n >= 0 && remainder > 0; n--) {
      if (rated[n].gross - discounts[n] > 0) {
        discounts[n] += 1;
        remainder -= 1;
        gave = true;
      }
    }
    if (!gave) throw new AmountError("invoice_total_mismatch");
  }

  const lines = rated.map((i, n) => {
    const payable = i.gross - discounts[n];
    if (payable < 0) throw new AmountError("invoice_total_mismatch");
    return {
      name: i.name,
      category: i.category,
      rate: i.rate,
      exemption: i.exemption,
      gross: i.gross,
      discount: discounts[n],
      ...splitVat(payable, i.rate),
    };
  });

  const payable = lines.reduce((s, l) => s + l.gross - l.discount, 0);
  if (payable !== total) throw new AmountError("invoice_total_mismatch");
  return summarize(lines, payable);
}

// KDV dahil tutarı net ve KDV'ye ayırır.
function splitVat(payable, rate) {
  const net = Math.round((payable * 100) / (100 + rate));
  return { net, vat: payable - net };
}

function summarize(lines, payable) {
  const byRate = new Map();
  for (const l of lines) {
    const b = byRate.get(l.rate) ?? { rate: l.rate, net: 0, vat: 0 };
    b.net += l.net;
    b.vat += l.vat;
    byRate.set(l.rate, b);
  }
  return {
    lines,
    net: lines.reduce((s, l) => s + l.net, 0),
    vat: lines.reduce((s, l) => s + l.vat, 0),
    payable,
    byRate: [...byRate.values()].sort((a, b) => a.rate - b.rate),
  };
}

// Ödeme tutarına orantılı kalemler: önce rezervasyonun tam kalemleri çıkarılır, sonra her
// kalemin ödenecek tutarı (gross - discount) ödeme payına göre yeniden hesaplanır. Pay
// taban değerdir; artan kuruşlar sondan başa, payı kalemin tutarını aşmayanlara eklenir.
export function paymentLines(r, amount, { vat, abroad = false } = {}) {
  if (!Number.isInteger(amount) || amount <= 0)
    throw new AmountError("invalid_amount");
  const full = invoiceLines(r, { vat, abroad });
  if (amount > full.payable) throw new AmountError("payment_exceeds_total");

  const payables = full.lines.map((l) => l.gross - l.discount);
  const shares = payables.map((p) => Math.floor((amount * p) / full.payable));
  let remainder = amount - shares.reduce((s, x) => s + x, 0);
  while (remainder > 0) {
    let gave = false;
    for (let n = shares.length - 1; n >= 0 && remainder > 0; n--) {
      if (shares[n] < payables[n]) {
        shares[n] += 1;
        remainder -= 1;
        gave = true;
      }
    }
    if (!gave) throw new AmountError("invoice_total_mismatch");
  }

  const lines = full.lines.map((l, n) => ({
    name: l.name,
    category: l.category,
    rate: l.rate,
    exemption: l.exemption,
    gross: shares[n],
    discount: 0,
    ...splitVat(shares[n], l.rate),
  }));
  return summarize(lines, amount);
}
