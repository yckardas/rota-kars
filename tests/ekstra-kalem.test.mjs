import { test } from "node:test";
import assert from "node:assert/strict";
import { tours } from "../server/catalog.mjs";
import { cancellationQuote } from "../server/legal.mjs";
import { extraLine, extraInputSchema, tourBase } from "../server/extras.mjs";

test("tourBase: ekstrasız eski kayıt bugünkü gibi", () => {
  assert.equal(
    tourBase({
      total: 500000,
      transfer_amount: 100000,
      discount_amount: 50000,
      cancellation_fee: 0,
    }),
    450000,
  );
});
test("tourBase: ekstra toplamdan düşülür", () => {
  const r = {
    total: 800000,
    transfer_amount: 0,
    discount_amount: 0,
    extras: [{ amount: 300000 }],
  };
  assert.equal(tourBase(r), 500000);
});
test("extraLine: iade edilmez ibaresi", () => {
  const e = {
    type: "accommodation",
    label: "Kars Otel X, 2 gece",
    amount: 300000,
    nonRefundable: true,
  };
  assert.equal(
    extraLine(e),
    "Konaklama — Kars Otel X, 2 gece · 3.000,00 TL (iptalde iade edilmez)",
  );
  assert.equal(
    extraLine(e, "en"),
    "Accommodation — Kars Otel X, 2 gece · 3,000.00 TL (non-refundable on cancellation)",
  );
  assert.doesNotMatch(
    extraLine({ ...e, nonRefundable: false }),
    /iade edilmez/,
  );
});
test("extraInputSchema: doğrular ve varsayılan uygular", () => {
  const s = extraInputSchema();
  assert.equal(
    s.parse({ type: "other", label: " Rehber ", amount: 5000 }).nonRefundable,
    false,
  );
  assert.equal(
    s.safeParse({ type: "other", label: "x", amount: 5000 }).success,
    false,
  );
  assert.equal(
    s.safeParse({ type: "other", label: "Rehber", amount: 1.5 }).success,
    false,
  );
  assert.equal(
    s.safeParse({ type: "hotel", label: "Rehber", amount: 100 }).success,
    false,
  );
  assert.equal(
    s.safeParse({ type: "other", label: "Rehber", amount: 100, x: 1 }).success,
    false,
  );
});

test("extraInputSchema: geçersiz tarih hata atmaz, doğrulamada düşer", () => {
  const s = extraInputSchema(),
    valid = { type: "other", label: "Rehber", amount: 5000 };
  assert.equal(s.safeParse({ ...valid, date: "2026-13-45" }).success, false);
  assert.equal(s.safeParse({ ...valid, date: "2026-02-30" }).success, false);
  assert.equal(s.safeParse({ ...valid, date: "2026-12-10" }).success, true);
});

const tour = tours.find((x) => x.id === "ani-cildir"), // 3 gün ücretsiz iptal
  same = {
    tour,
    date: "2026-12-10",
    startTime: "08:00",
    total: 1000000,
    netPaid: 1000000,
    nonRefundable: 300000,
  },
  early = Date.parse("2026-12-06T08:00:00+03:00"),
  late = Date.parse("2026-12-09T08:00:00+03:00");

test("iade edilmez ekstra erken iptalde de kesilir", () => {
  const q = cancellationQuote({ ...same, now: early });
  assert.equal(q.late, false);
  assert.deepEqual(q.customer, { retained: 300000, refund: 700000 });
  assert.equal(q.nonRefundable, 300000);
  assert.deepEqual(q.agency, { retained: 0, refund: 1000000 });
});
test("geç iptal: kapora iade edilebilir kısmın %30'u + iade edilmez", () => {
  const q = cancellationQuote({ ...same, now: late });
  assert.deepEqual(q.customer, { retained: 510000, refund: 490000 });
});
test("kesinti net tahsilatı aşmaz", () => {
  const q = cancellationQuote({ ...same, netPaid: 200000, now: early });
  assert.deepEqual(q.customer, { retained: 200000, refund: 0 });
  assert.equal(q.nonRefundable, 200000);
});
test("nonRefundable verilmezse sonuç değişmez", () => {
  const { nonRefundable, ...rest } = same,
    q = cancellationQuote({
      ...rest,
      netPaid: 300000,
      total: 300000,
      now: late,
    });
  assert.deepEqual(q.customer, { retained: 90000, refund: 210000 });
  assert.equal(q.deposit, 90000);
  assert.equal(q.nonRefundable, 0);
  assert.deepEqual(
    q,
    cancellationQuote({
      ...rest,
      netPaid: 300000,
      total: 300000,
      now: late,
      nonRefundable: 0,
    }),
  );
});
