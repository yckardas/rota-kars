import test from "node:test";
import assert from "node:assert/strict";
import {
  invoiceLines,
  paymentLines,
  AmountError,
  VAT_KEYS,
} from "../server/invoice-amounts.mjs";

const v = (rate, code = null, reason = null) => ({
  rate,
  exemption_code: code,
  exemption_reason: reason,
});
const VAT = {
  tour_domestic: v(20),
  tour_abroad: v(0, "301", "Yurt dışı hizmet"),
  transfer: v(20),
  accommodation: v(10),
  vehicle_rental: v(20),
  other: v(20),
  cancellation_fee: v(20),
};
const run = (r, vat = VAT, abroad = false) => invoiceLines(r, { vat, abroad });
const code = (c) => (e) => e instanceof AmountError && e.code === c;
const summary = (x) =>
  x.lines.map((l) => [l.category, l.gross - l.discount, l.net, l.vat]);

test("VAT_KEYS yedi anahtarı sayar", () => {
  assert.deepEqual(VAT_KEYS, Object.keys(VAT));
});

test("tur + transfer + konaklama + %10 elle indirim", () => {
  const r = {
    subtotal: 400000,
    discount_amount: 40000,
    transfer: { amount: 60000 },
    extras: [{ type: "accommodation", label: "Otel", amount: 100000 }],
    manual_discount_amount: 52000,
    total: 468000,
  };
  const x = run(r);
  assert.deepEqual(summary(x), [
    ["tour_domestic", 324000, 270000, 54000],
    ["transfer", 54000, 45000, 9000],
    ["accommodation", 90000, 81818, 8182],
  ]);
  assert.equal(x.payable, 468000);
  assert.equal(x.net, 270000 + 45000 + 81818);
  assert.equal(x.vat, 54000 + 9000 + 8182);
  assert.deepEqual(x.byRate, [
    { rate: 10, net: 81818, vat: 8182 },
    { rate: 20, net: 315000, vat: 63000 },
  ]);
  assert.deepEqual(
    x.lines.map((l) => l.name),
    ["Tur hizmeti", "Transfer hizmeti", "Otel"],
  );
});

test("transfer_amount alanı da okunur", () => {
  const x = run({ transfer_amount: 60000, total: 360000 + 60000 });
  assert.deepEqual(
    x.lines.map((l) => [l.category, l.gross]),
    [
      ["tour_domestic", 360000],
      ["transfer", 60000],
    ],
  );
});

test("indirim kalanı son kalemi eksiye düşürmez (3 kalem, 1 kuruşluk kalem)", () => {
  const r = {
    transfer_amount: 10000,
    extras: [{ type: "accommodation", label: "Otel", amount: 1 }],
    manual_discount_amount: 20000,
    total: 1,
  };
  const x = run(r);
  assert.deepEqual(
    x.lines.map((l) => l.discount),
    [9999, 10000, 1],
  );
  for (const l of x.lines) {
    assert.ok(l.gross - l.discount >= 0);
    assert.equal(l.net + l.vat, l.gross - l.discount);
  }
  assert.equal(x.payable, 1);
});

test("boş ya da geçersiz KDV oranı vat_missing:<key> fırlatır", () => {
  const r = { transfer_amount: 5000, total: 15000 };
  assert.throws(
    () => run(r, { ...VAT, transfer: v(null) }),
    code("vat_missing:transfer"),
  );
  assert.throws(
    () => run(r, { ...VAT, tour_domestic: undefined }),
    code("vat_missing:tour_domestic"),
  );
  assert.throws(
    () => run(r, { ...VAT, transfer: v(8) }),
    code("vat_missing:transfer"),
  );
});

test("0 oranlı kalemde istisna kodu ya da nedeni yoksa vat_exemption_missing", () => {
  const r = { total: 10000 };
  assert.throws(
    () => run(r, { ...VAT, tour_domestic: v(0) }),
    code("vat_exemption_missing:tour_domestic"),
  );
  assert.throws(
    () => run(r, { ...VAT, tour_domestic: v(0, "301") }),
    code("vat_exemption_missing:tour_domestic"),
  );
});

test("yurt dışı tur tour_abroad, istisnayı kalemde taşır", () => {
  const x = run({ total: 10000 }, VAT, true);
  assert.equal(x.lines[0].category, "tour_abroad");
  assert.equal(x.lines[0].rate, 0);
  assert.deepEqual(x.lines[0].exemption, {
    code: "301",
    reason: "Yurt dışı hizmet",
  });
  assert.equal(x.lines[0].vat, 0);
  assert.equal(x.lines[0].net, 10000);
  assert.equal(run({ total: 10000 }).lines[0].exemption, null);
});

test("özel iş: tür kategoriyi, başlık kalem adını belirler", () => {
  const job = (type) => ({
    kind: "custom",
    custom_job: { type, title: "Kars turu" },
    total: 50000,
  });
  const cat = (type) => run(job(type)).lines[0];
  assert.equal(cat("vehicle_rental").category, "vehicle_rental");
  assert.equal(cat("private_transfer").category, "transfer");
  assert.equal(cat("other").category, "other");
  assert.equal(cat("vehicle_rental").name, "Kars turu");
});

test("transfer rezervasyonu: ana kalem Transfer hizmeti, çift sayılmaz", () => {
  const x = run({ kind: "transfer", transfer_amount: 80000, total: 80000 });
  assert.deepEqual(
    x.lines.map((l) => [l.name, l.category, l.gross]),
    [["Transfer hizmeti", "transfer", 80000]],
  );
});

test("ekstra türleri ve iptal bedeli kalemleri", () => {
  const x = run({
    total: 100000 + 5000 + 7000 + 3000 + 2500,
    cancellation_fee: 2500,
    extras: [
      { type: "private_transfer", label: "Havalimanı", amount: 5000 },
      { type: "accommodation", label: "Otel", amount: 7000 },
      { type: "other", label: "Rehber", amount: 3000 },
    ],
  });
  assert.deepEqual(
    x.lines.map((l) => [l.name, l.category, l.gross]),
    [
      ["Tur hizmeti", "tour_domestic", 100000],
      ["Havalimanı", "transfer", 5000],
      ["Otel", "accommodation", 7000],
      ["Rehber", "other", 3000],
      ["İptal bedeli", "cancellation_fee", 2500],
    ],
  );
});

test("toplamı 0 olan rezervasyon empty_invoice fırlatır", () => {
  assert.throws(() => run({ total: 0 }), code("empty_invoice"));
});

test("ana kalem eksiye düşerse invoice_total_mismatch", () => {
  assert.throws(
    () => run({ transfer_amount: 90000, total: 50000 }),
    code("invoice_total_mismatch"),
  );
});

const R468 = {
  subtotal: 400000,
  discount_amount: 40000,
  transfer: { amount: 60000 },
  extras: [{ type: "accommodation", label: "Otel", amount: 100000 }],
  manual_discount_amount: 52000,
  total: 468000,
};
const pay = (r, amount) => paymentLines(r, amount, { vat: VAT, abroad: false });

test("paymentLines: 140400'lük ödeme kalemlere %30 orantılı dağılır", () => {
  const x = pay(R468, 140400);
  assert.deepEqual(
    x.lines.map((l) => [l.category, l.gross, l.discount]),
    [
      ["tour_domestic", 97200, 0],
      ["transfer", 16200, 0],
      ["accommodation", 27000, 0],
    ],
  );
  assert.equal(x.payable, 140400);
  assert.equal(x.net + x.vat, 140400);
  assert.deepEqual(
    x.lines.map((l) => l.net + l.vat),
    [97200, 16200, 27000],
  );
});

test("paymentLines: kalan kuruş sondan başa pozitif kalemlere eklenir", () => {
  const r = {
    total: 300,
    transfer: { amount: 100 },
    extras: [{ type: "other", label: "X", amount: 100 }],
  };
  const x = pay(r, 100);
  assert.deepEqual(
    x.lines.map((l) => l.gross),
    [33, 33, 34],
  );
  assert.equal(x.payable, 100);
  const y = pay(r, 101);
  assert.deepEqual(
    y.lines.map((l) => l.gross),
    [33, 34, 34],
  );
});

test("paymentLines: ödeme toplamı aşarsa ya da geçersizse hata", () => {
  assert.throws(() => pay(R468, 468001), code("payment_exceeds_total"));
  assert.throws(() => pay(R468, 0), code("invalid_amount"));
  assert.throws(() => pay(R468, -5), code("invalid_amount"));
  assert.throws(() => pay(R468, 10.5), code("invalid_amount"));
  assert.throws(() => pay(R468, "100"), code("invalid_amount"));
});

test("paymentLines: invoiceLines hataları geçer", () => {
  assert.throws(
    () => paymentLines(R468, 1000, { vat: {}, abroad: false }),
    code("vat_missing:tour_domestic"),
  );
});

test("paymentLines: ödeme toplama eşitse invoiceLines ile aynı tutarlar", () => {
  const full = pay(R468, 468000);
  const inv = run(R468);
  assert.deepEqual(
    full.lines.map((l) => [l.category, l.gross, l.net, l.vat]),
    inv.lines.map((l) => [l.category, l.gross - l.discount, l.net, l.vat]),
  );
  assert.equal(full.net, inv.net);
  assert.equal(full.vat, inv.vat);
  assert.deepEqual(full.byRate, inv.byRate);
});
