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
test("extraLine: tutarsız biçim (herkese açık bilet)", () => {
  const e = {
    type: "accommodation",
    label: "Kars Otel X, 2 gece",
    amount: 300000,
    nonRefundable: true,
  };
  assert.equal(
    extraLine(e, "tr", { price: false }),
    "Konaklama — Kars Otel X, 2 gece (iptalde iade edilmez)",
  );
  assert.equal(
    extraLine(e, "en", { price: false }),
    "Accommodation — Kars Otel X, 2 gece (non-refundable on cancellation)",
  );
  assert.equal(
    extraLine({ ...e, nonRefundable: false }, "tr", { price: false }),
    "Konaklama — Kars Otel X, 2 gece",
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

// ---- Sunucu: ekle / düzenle / sil (HTTP) ----
import { once } from "node:events";
import { openStore } from "../server/store.mjs";
import { createApp } from "../server/app.mjs";
import { depositFor } from "../server/payments.mjs";

const OWNER = {
  email: "sahip@rotakars.test",
  name: "Sahip",
  password: "sahip-parolasi-2026",
};
async function fixture(t) {
  let now = Date.parse("2026-10-17T06:00:00Z");
  const env = {
      ADMIN_PASSWORD: "ilk-kurulum-parolasi",
      SITE_URL: "https://rotakarsturizm.com",
      PAYMENT_PROVIDER: "test",
    },
    store = await openStore(":memory:", { clock: () => now, env }),
    server = createApp(store, { env }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await store.db.close();
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = "";
  const call = async (path, body) => {
    const r = await fetch(base + path, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "Content-Type": "application/json",
        "X-Rota-Client": "web",
        Cookie: cookie,
      },
    });
    return {
      status: r.status,
      json: await r.json().catch(() => null),
      cookie: r.headers.get("set-cookie")?.split(";")[0],
    };
  };
  cookie = (await call("/admin/login", { password: "ilk-kurulum-parolasi" }))
    .cookie;
  cookie = (await call("/admin/users", { ...OWNER, role: "owner" })).cookie;
  const d = await store.departures.save({
    tourId: "ani-cildir",
    date: "2026-10-25",
    startTime: "12:30",
    pickup: "Kars Garı",
    guideName: "Rehber",
    guidePhone: "05550000000",
    price: 100000,
    vehicleModel: "vip-minibus",
    passengerSeats: 9,
    active: true,
  });
  const book = async (
    seats,
    { pay = 0, confirm = false, departure = d } = {},
  ) => {
    const h = await store.hold(departure.id, seats),
      r = await store.reserve({
        holdToken: h.token,
        name: "Ayşe Yılmaz",
        email: "ayse@example.com",
        phone: "05551112233",
        passengers: seats.map((n) => "Yolcu " + n),
        paymentMode: "deposit",
      });
    if (pay)
      await store.workflow.payment(r.reference, {
        amount: pay,
        method: "bank_transfer",
        externalReference: "B-" + r.reference,
      });
    if (confirm) await store.workflow.confirm(r.reference);
    return r;
  };
  const input = (extra = {}) => ({
    type: "accommodation",
    label: "Kars Otel X, 2 gece",
    amount: 300000,
    ...extra,
  });
  const mails = async (kind) =>
    (await store.db.find("notification_outbox", {})).filter(
      (m) => m.kind === kind,
    );
  const tick = (ms) => (now += ms);
  return { store, call, d, book, input, mails, base, tick };
}
const ex = (r) => `/admin/reservations/${r.reference}/extras`;

test("ekstra ekle: toplam, kapora, kalan ve müşteri e-postası", async (t) => {
  const { call, book, input, mails } = await fixture(t),
    r = await book([1, 2], { pay: 60000 });
  assert.equal(r.total, 200000);
  const res = await call(ex(r), { extra: input() });
  assert.equal(res.status, 201);
  const got = res.json.reservation;
  assert.equal(got.total, 500000);
  assert.equal(got.extras_amount, 300000);
  assert.equal(got.deposit, depositFor(500000));
  assert.equal(got.balance_due, 500000 - 60000);
  assert.equal(got.extras.length, 1);
  assert.equal(got.extras[0].created_by.name, "Sahip");
  const [mail] = await mails("reservation_updated");
  assert.match(mail.body, /Konaklama — Kars Otel X, 2 gece/);
  assert.match(
    mail.body,
    /Güncel toplam: 5\.000,00 TL \(önceki 2\.000,00 TL\)\./,
  );
  assert.match(mail.body, /Kalan ödeme: 4\.400,00 TL\./);
});

test("ekstra ekle: notify=false e-posta göndermez", async (t) => {
  const { call, book, input, mails } = await fixture(t),
    r = await book([1, 2]);
  assert.equal(
    (await call(ex(r), { extra: input(), notify: false })).status,
    201,
  );
  assert.equal((await mails("reservation_updated")).length, 0);
});

test("ekstra düzenle ve sil", async (t) => {
  const { call, book, input } = await fixture(t),
    r = await book([1, 2]),
    added = (await call(ex(r), { extra: input() })).json.reservation,
    id = added.extras[0].id;
  const up = await call(`${ex(r)}/${id}`, { extra: input({ amount: 200000 }) });
  assert.equal(up.status, 200);
  assert.equal(up.json.reservation.total, 400000);
  assert.equal(up.json.reservation.extras_amount, 200000);
  const gone = await call(`${ex(r)}/${id}/remove`, {});
  assert.equal(gone.status, 200);
  assert.equal(gone.json.reservation.total, 200000);
  assert.equal(gone.json.reservation.extras_amount, 0);
  assert.deepEqual(gone.json.reservation.extras, []);
  assert.equal((await call(`${ex(r)}/${id}/remove`, {})).status, 404);
});

test("ekstra yalnız tur kaydına: online transfer ve iptal edilmiş kayıt 409", async (t) => {
  const { call, book, input, store } = await fixture(t),
    a = await book([1]),
    b = await book([2]);
  await store.db.update("reservations", { _id: a.id }, { kind: "transfer" });
  assert.equal((await call(ex(a), { extra: input() })).status, 409);
  await store.workflow.cancel(b.reference);
  assert.equal((await call(ex(b), { extra: input() })).status, 409);
});

test("ekstra silinince fazla tahsilat iade edilir; sınır aşılamaz", async (t) => {
  const { call, book, input, store } = await fixture(t);
  const dear = await store.departures.save({
    tourId: "ani-cildir",
    date: "2026-10-27",
    startTime: "12:30",
    pickup: "Kars Garı",
    guideName: "Rehber",
    guidePhone: "05550000000",
    price: 350000,
    vehicleModel: "vip-minibus",
    passengerSeats: 9,
    active: true,
  });
  const r = await book([1, 2], { pay: 210000, departure: dear });
  assert.equal(r.total, 700000);
  const id = (await call(ex(r), { extra: input() })).json.reservation.extras[0]
    .id;
  assert.equal((await store.workflow.get(r.reference)).total, 1000000);
  await store.workflow.payment(r.reference, { amount: 790000, method: "cash" });
  const before = await store.workflow.get(r.reference);
  assert.equal(before.net_paid, 1000000);
  const bad = await call(`${ex(r)}/${id}/remove`, {
    refund: { amount: 300001, method: "cash" },
  });
  assert.equal(bad.status, 409);
  assert.equal(
    (await store.workflow.get(r.reference)).total,
    1000000,
    "reddedilince değişmez",
  );
  const ok = await call(`${ex(r)}/${id}/remove`, {
    refund: { amount: 300000, method: "cash" },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.reservation.total, 700000);
  assert.equal(ok.json.reservation.balance_due, 0);
  assert.equal(ok.json.reservation.net_paid, 700000);
  assert.equal(ok.json.refund.status, "succeeded");
});

test("ekstralı kayıtta yolcu çıkar, koltuk değiştir, taşı, yolcu ekle", async (t) => {
  const { call, book, input, store, d } = await fixture(t),
    r = await book([1, 2, 3, 4]);
  await call(ex(r), { extra: input() });
  const q = await store.workflow.removalQuote(r.reference, [3]);
  assert.equal(q.share, 100000, "pay ekstrayı içermez");
  assert.equal(q.customer.total, 600000);
  const after = await store.workflow.removePassengers(r.reference, [3]);
  assert.equal(after.total, 600000);
  assert.equal(after.extras_amount, 300000);
  assert.equal(after.extras.length, 1);

  const seat = await store.workflow.move(r.reference, {
    departureId: d.id,
    seats: [1, 2, 5],
  });
  assert.equal(seat.total, 600000);

  const other = await store.departures.save({
    tourId: "ani-cildir",
    date: "2026-10-26",
    startTime: "12:30",
    pickup: "Kars Garı",
    guideName: "Rehber",
    guidePhone: "05550000000",
    price: 150000,
    vehicleModel: "vip-minibus",
    passengerSeats: 9,
    active: true,
  });
  const moved = await store.workflow.move(r.reference, {
    departureId: other.id,
    seats: [1, 2, 3],
  });
  assert.equal(moved.total, 3 * 150000 + 300000);
  assert.equal(moved.extras_amount, 300000);

  const added = await store.workflow.addPassengers(r.reference, {
    seats: [4],
    passengers: ["Yeni Yolcu"],
  });
  assert.equal(added.total, 4 * 150000 + 300000);
  assert.equal(added.extras_amount, 300000);
});

test("ekstra düşürülünce iade sınırı yeni toplama göre; denetim kaydı yazılır", async (t) => {
  const { call, book, input, store } = await fixture(t),
    r = await book([1, 2]);
  const id = (await call(ex(r), { extra: input() })).json.reservation.extras[0]
    .id;
  await store.workflow.payment(r.reference, { amount: 500000, method: "cash" });
  const over = await call(`${ex(r)}/${id}`, {
    extra: input({ amount: 200000 }),
    refund: { amount: 100001, method: "cash" },
  });
  assert.equal(over.status, 409);
  const ok = await call(`${ex(r)}/${id}`, {
    extra: input({ amount: 200000 }),
    refund: { amount: 100000, method: "cash" },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.reservation.balance_due, 0);
  assert.equal(ok.json.reservation.net_paid, 400000);
  assert.equal((await call(`${ex(r)}/yok`, { extra: input() })).status, 404);
  assert.equal(
    (await store.db.find("reservation_audit", { event: "extra_updated" }))
      .length,
    1,
  );
});

test("ekstra önizleme ve iade edilebilir tutar", async (t) => {
  const { call, book, input, store } = await fixture(t),
    r = await book([1, 2]);
  const preview = await call(`${ex(r)}/quote`, { extra: input() });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.total, 500000);
  assert.equal(preview.json.refundable, 0);
  assert.equal(preview.json.deposit, depositFor(500000));
  assert.equal(preview.json.canRefundCard, true);
  assert.equal(preview.json.card.paid, 0);

  const id = (await call(ex(r), { extra: input() })).json.reservation.extras[0]
    .id;
  await store.workflow.payment(r.reference, { amount: 500000, method: "cash" });
  const quote = await call(`${ex(r)}/quote`, { id, remove: true });
  assert.equal(quote.json.refundable, 300000);
  assert.equal(quote.json.netPaid, 500000);
  const down = await call(`${ex(r)}/quote`, {
    id,
    extra: input({ amount: 100000 }),
  });
  assert.equal(down.json.refundable, 200000);

  const gone = await call(`${ex(r)}/${id}/remove`, {});
  assert.equal(gone.json.reservation.total, quote.json.total);
  assert.equal(gone.json.reservation.deposit, quote.json.deposit);
  assert.equal(gone.json.refundable, 300000);
});

test("ekstra silinip iade kaydedilince refundable sıfırlanır", async (t) => {
  const { call, book, input, store } = await fixture(t),
    r = await book([1, 2]);
  const id = (await call(ex(r), { extra: input() })).json.reservation.extras[0]
    .id;
  await store.workflow.payment(r.reference, { amount: 500000, method: "cash" });
  const res = await call(`${ex(r)}/${id}/remove`, {
    refund: { amount: 300000, method: "cash" },
  });
  assert.equal(res.json.refundable, 0);
});

test("iade edilmez ekstra: müşteri ve panel iptal hesabında kesilir", async (t) => {
  const { call, book, input, store } = await fixture(t),
    r = await book([1, 2], { pay: 60000 });
  await call(ex(r), { extra: input({ nonRefundable: true }) });
  await call(ex(r), {
    extra: input({ type: "other", label: "Rehber", amount: 100000 }),
  });
  const full = await store.workflow.get(r.reference);
  assert.equal(full.total, 600000);
  await store.workflow.payment(r.reference, {
    amount: full.total - full.net_paid,
    method: "cash",
  });
  const mine = await call("/reservations/lookup", {
    reference: r.reference,
    email: "ayse@example.com",
  });
  assert.equal(mine.status, 200);
  const cq = mine.json.cancellation_quote;
  assert.equal(cq.late, false);
  assert.equal(cq.net_paid, 600000);
  assert.equal(cq.non_refundable, 300000);
  assert.equal(cq.retained, 300000);
  assert.equal(cq.refund, 300000);
  const panel = await call(`/admin/reservations/${r.reference}/cancel-quote`);
  assert.equal(panel.status, 200);
  assert.equal(panel.json.customer.retained, 300000);
  assert.equal(panel.json.agency.refund, 600000);
  assert.equal(panel.json.nonRefundable, 300000);
});

test("iade edilmez ekstra: geç iptalde kapora + ekstra, ve tahsilat ekstradan azsa sınır", async (t) => {
  const { call, book, input, store } = await fixture(t),
    r = await book([1, 2], { pay: 60000 });
  await call(ex(r), { extra: input({ nonRefundable: true }) });
  const full = await store.workflow.get(r.reference);
  await store.workflow.payment(r.reference, {
    amount: full.total - full.net_paid,
    method: "cash",
  });
  // Hareketten 1 gün önce: ücretsiz iptal süresi (3 gün) dolmuş.
  store.clock = () => Date.parse("2026-10-24T09:00:00+03:00");
  const late = (
    await call("/reservations/lookup", {
      reference: r.reference,
      email: "ayse@example.com",
    })
  ).json.cancellation_quote;
  assert.equal(late.late, true);
  assert.equal(late.non_refundable, 300000);
  assert.equal(
    late.retained,
    Math.round(((500000 - 300000) * 30) / 100) + 300000,
  );
  assert.equal(late.refund, 500000 - late.retained);

  const small = await book([3], { pay: 20000 });
  await call(ex(small), { extra: input({ nonRefundable: true }) });
  const cap = (
    await call("/reservations/lookup", {
      reference: small.reference,
      email: "ayse@example.com",
    })
  ).json.cancellation_quote;
  assert.equal(cap.net_paid, 20000);
  assert.equal(cap.retained, 20000);
  assert.equal(cap.refund, 0);
  assert.equal(cap.non_refundable, 20000);
});

test("müşteri yanıtında ekstra satırları var, kimin eklediği yok; yönetimde kalır", async (t) => {
  const { call, book, input } = await fixture(t),
    r = await book([1, 2]);
  const added = await call(ex(r), { extra: input({ nonRefundable: true }) });
  const mine = await call("/reservations/lookup", {
    reference: r.reference,
    email: "ayse@example.com",
  });
  assert.equal(mine.status, 200);
  const e = mine.json.extras[0];
  assert.equal(e.label, "Kars Otel X, 2 gece");
  assert.equal(e.amount, 300000);
  assert.equal(e.nonRefundable, true);
  assert.equal("created_by" in e, false);
  assert.equal("id" in e, false);
  assert.match(mine.json.extra_lines[0], /^Konaklama — Kars Otel X, 2 gece/);
  assert.match(mine.json.extra_lines[0], /\(iptalde iade edilmez\)$/);
  assert.match(mine.json.extra_lines_en[0], /^Accommodation — /);
  assert.equal(added.json.reservation.extras[0].created_by.name, "Sahip");
});

test("ekstralı kaydın ödeme oturumu: özet satırı var, sözleşme donuk metin aynen", async (t) => {
  const { call, book, input, store } = await fixture(t),
    r = await book([1, 2], { pay: 60000, confirm: true });
  await call(ex(r), { extra: input() });
  const frozen = (await store.workflow.get(r.reference)).contract_text;
  assert.ok(frozen);
  const link = await call(
    `/admin/reservations/${r.reference}/payment-link`,
    {},
  );
  assert.equal(link.status, 200, JSON.stringify(link.json));
  const start = await call("/payments/start-ticket", {
    token: link.json.url.split("/").pop(),
  });
  const id = start.json.redirectUrl.split("/").pop();
  const { summary, documents } = (await call("/payments/sessions/" + id)).json;
  assert.match(summary.extras[0], /^Konaklama — /);
  assert.equal(documents.contract, frozen);
});

test("ekstralı tur: onay e-postası ekstra satırı taşır; herkese açık bilet ekstra satırlarını tutarsız verir, ekleyeni vermez", async (t) => {
  const { call, book, input, store, mails } = await fixture(t),
    r = await book([1, 2], { pay: 60000 });
  await call(ex(r), { extra: input({ nonRefundable: true }), notify: false });
  await store.workflow.confirm(r.reference, { belowDeposit: true });
  const [mail] = await mails("reservation_confirmed");
  assert.match(mail.body, /Ek hizmetler:\n- Konaklama — Kars Otel X, 2 gece/);
  assert.match(mail.body, /\(iptalde iade edilmez\)/);
  assert.match(mail.ticket.extras[0], /^Konaklama — /);
  const full = await store.workflow.get(r.reference);
  const pub = (await call("/tickets/" + full.ticket_token)).json;
  // Bilet bağlantısını bilen herkes görür: tutar yazılmaz, iade edilmez ibaresi kalır.
  assert.deepEqual(pub.extra_lines, [
    "Konaklama — Kars Otel X, 2 gece (iptalde iade edilmez)",
  ]);
  assert.deepEqual(pub.extra_lines_en, [
    "Accommodation — Kars Otel X, 2 gece (non-refundable on cancellation)",
  ]);
  assert.doesNotMatch(JSON.stringify(pub), /3\.000|3,000|TL|created_by|Sahip/);
  assert.equal("total" in pub, false);
  // Müşteri belgesinde (Rezervasyonum) tutarlı satır kalır.
  const mine = await call("/reservations/lookup", {
    reference: r.reference,
    email: "ayse@example.com",
  });
  assert.match(
    mine.json.extra_lines[0],
    /· 3\.000,00 TL \(iptalde iade edilmez\)$/,
  );
});

// ---- Donuk sözleşme: ekstralı kayıt onaylanınca metin kendi içinde tutarlı ----
import {
  cancellationRules,
  contractText,
  legalDataFromReservation,
  preInfoText,
} from "../server/legal.mjs";

const money = (s) => Number(s.replace(/\./g, "").replace(",", "."));
const NEW_DEPOSIT =
  "Bu süreden sonra yapılan iptallerde kapora (iade edilmez ek hizmetler hariç toplam bedelin %30'u) iade edilmez; kaporayı ve iade edilmez ek hizmet bedelini aşan ödemeniz iade edilir.";
const NEW_FREE =
  "Bu tur yurt içi turdur. Onaylanmış rezervasyonu tur hareketinden 3 gün (72 saat) öncesine kadar iptal ederseniz iade edilmez ek hizmetler dışında kapora dahil ödediğiniz tutarın tamamı iade edilir.";
const NEW_SENTENCE =
  "İade edilmez olarak belirtilen ek hizmetlerin bedeli, iptalin zamanından bağımsız olarak iade edilmez.";
const OLD_DEPOSIT =
  "Bu süreden sonra yapılan iptallerde kapora (toplam bedelin %30'u) iade edilmez; kaporayı aşan ödemeniz iade edilir.";

test("ekstralı bekleyen kayıt onaylanınca sözleşme ek hizmetleri ve iade edilmez kapora kuralını yazar", async (t) => {
  const { call, book, input, store } = await fixture(t),
    r = await book([1, 2], { pay: 60000 });
  await call(ex(r), { extra: input({ nonRefundable: true }), notify: false });
  await store.workflow.confirm(r.reference, { belowDeposit: true });
  const full = await store.workflow.get(r.reference),
    text = full.contract_text;
  assert.ok(text);
  assert.match(
    text,
    /\n- Ek hizmetler:\n {2}- Konaklama — Kars Otel X, 2 gece · 3\.000,00 TL \(iptalde iade edilmez\)\n/,
  );
  assert.ok(text.includes("- " + NEW_DEPOSIT), "yeni kapora ibaresi");
  assert.ok(text.includes("- " + NEW_FREE), "yeni ücretsiz iptal cümlesi");
  assert.ok(text.includes("- " + NEW_SENTENCE), "iade edilmez cümlesi");
  assert.ok(!text.includes(OLD_DEPOSIT), "eski kapora ibaresi kalmaz");
  // Yazılan toplam, tur bedeli ile ek hizmetlerin toplamına eşittir.
  const m = text.match(
    /Toplam bedel ([\d.]+,\d\d) TL \(KDV dahil\); kişi başı ([\d.]+,\d\d) TL × (\d+) kişi\./,
  );
  assert.ok(m, "fiyat cümlesi");
  assert.equal(money(m[1]), full.total / 100);
  assert.equal(money(m[2]) * Number(m[3]) + 3000, money(m[1]));
  // Onay e-postasındaki sözleşme eki de aynı metindir.
  const mail = (await store.db.find("notification_outbox", {})).find(
    (x) => x.kind === "reservation_confirmed",
  );
  assert.equal(
    mail.documents.find((d) => d.title === "Tur Hizmet Sözleşmesi").text,
    text,
  );
});

test("ekstralı kaydın ön bilgilendirme formu ve ödeme ekranı metinleri ek hizmetleri listeler", async (t) => {
  const { call, book, input, store } = await fixture(t),
    r = await book([1, 2]);
  await call(ex(r), { extra: input({ nonRefundable: true }), notify: false });
  await call(ex(r), {
    extra: input({ type: "other", label: "Rehber", amount: 100000 }),
    notify: false,
  });
  const full = await store.workflow.get(r.reference),
    tour = tours.find((x) => x.id === "ani-cildir"),
    pre = preInfoText(
      legalDataFromReservation(full, tour, { depositPercent: 30 }),
    );
  const lines = pre.split("\n"),
    at = lines.indexOf("- Ek hizmetler:");
  assert.ok(at > 0, "Ek hizmetler satırı");
  assert.equal(
    lines[at + 1],
    "  - Konaklama — Kars Otel X, 2 gece · 3.000,00 TL (iptalde iade edilmez)",
  );
  assert.equal(lines[at + 2], "  - Diğer — Rehber · 1.000,00 TL");
  assert.match(lines[at + 3], /^- Toplam \(KDV dahil\): 6\.000,00 TL$/);
  const unit = pre.match(/Kişi başı fiyat: ([\d.]+,\d\d) TL × (\d+) kişi/);
  assert.equal(money(unit[1]) * Number(unit[2]) + 3000 + 1000, 6000);
  assert.ok(pre.includes("- " + NEW_DEPOSIT));
  assert.ok(pre.includes("- " + NEW_FREE));
  assert.ok(pre.includes("- " + NEW_SENTENCE));
  // Ödeme ekranında taslak sözleşme, ön bilgilendirme ve iptal koşulları.
  const link = await call(
    `/admin/reservations/${r.reference}/payment-link`,
    {},
  );
  const start = await call("/payments/start-ticket", {
    token: link.json.url.split("/").pop(),
  });
  const id = start.json.redirectUrl.split("/").pop();
  const { documents } = (await call("/payments/sessions/" + id)).json;
  assert.match(documents.contract, /- Ek hizmetler:\n {2}- Konaklama — /);
  assert.match(documents.preInfo, /- Ek hizmetler:\n {2}- Konaklama — /);
  assert.ok(documents.cancellation.includes(NEW_DEPOSIT));
  assert.ok(documents.cancellation.includes(NEW_FREE));
  assert.ok(documents.cancellation.includes(NEW_SENTENCE));
});

test("ekstra var ama iade edilmez değilse yalnız fiyat satırları değişir", () => {
  const tour = tours.find((x) => x.id === "ani-cildir"),
    rules = cancellationRules(tour, {
      depositPercent: 30,
      extras: [{ type: "other", label: "Rehber", amount: 100000 }],
    });
  assert.deepEqual(rules, cancellationRules(tour, { depositPercent: 30 }));
  assert.ok(rules.includes(OLD_DEPOSIT));
  assert.ok(!rules.includes(NEW_FREE));
  assert.ok(!rules.some((l) => l.includes("hizmet bedelini aşan")));
});

test("ekstrasız kayıtta sözleşme ve ön bilgilendirme metni değişmez", async (t) => {
  const { book, store } = await fixture(t),
    r = await book([1, 2], { pay: 60000 });
  await store.workflow.confirm(r.reference);
  const full = await store.workflow.get(r.reference),
    tour = tours.find((x) => x.id === "ani-cildir"),
    data = legalDataFromReservation(full, tour, { depositPercent: 30 });
  assert.doesNotMatch(full.contract_text, /Ek hizmetler/);
  assert.ok(full.contract_text.includes("- " + OLD_DEPOSIT));
  assert.doesNotMatch(full.contract_text, /iade edilmez ek hizmetler/);
  const pre = preInfoText(data);
  assert.doesNotMatch(pre, /Ek hizmetler/);
  assert.ok(pre.includes("- " + OLD_DEPOSIT));
  // Boş ekstra listesi, alanın hiç olmamasıyla aynı metni üretir.
  const { extras, ...bare } = data;
  assert.deepEqual(extras, []);
  assert.equal(contractText(bare), contractText(data));
  assert.equal(preInfoText(bare), preInfoText(data));
});

// ---- Ek hizmet rezervasyondan sonra eklenince canlı ön bilgilendirme ----
// Site kaydı: ön bilgilendirme metni rezervasyon anında kayda yazılır.
const siteBooking = async (store, book, seats, opts) => {
  const r = await book(seats, opts);
  await store.workflow.created(r.reference, {
    legal: { depositPercent: 30, onlinePayment: false },
  });
  return r;
};
const sessionOf = async (call, r) => {
  const link = await call(
    `/admin/reservations/${r.reference}/payment-link`,
    {},
  );
  const start = await call("/payments/start-ticket", {
    token: link.json.url.split("/").pop(),
  });
  return (
    await call("/payments/sessions/" + start.json.redirectUrl.split("/").pop())
  ).json;
};

test("sonradan eklenen ek hizmet ödeme ekranındaki ön bilgilendirmede görünür, kayıtlı metin değişmez", async (t) => {
  const { call, book, input, store } = await fixture(t),
    r = await siteBooking(store, book, [1, 2]),
    before = (await store.workflow.get(r.reference)).pre_info_text;
  assert.ok(before);
  assert.doesNotMatch(before, /Ek hizmetler/);
  await call(ex(r), { extra: input(), notify: false });
  const { documents } = await sessionOf(call, r),
    full = await store.workflow.get(r.reference);
  assert.match(
    documents.preInfo,
    /- Ek hizmetler:\n {2}- Konaklama — Kars Otel X, 2 gece · 3\.000,00 TL\n/,
  );
  assert.match(
    documents.preInfo,
    new RegExp(
      `- Toplam \\(KDV dahil\\): ${(full.total / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2 }).replace(/\./g, "\\.")} TL`,
    ),
  );
  assert.equal(full.pre_info_text, before, "kayıtlı metin değişmez");
});

test("ekstralı site kaydı onaylanınca e-postadaki ön bilgilendirme ek hizmeti içerir", async (t) => {
  const { call, book, input, store, mails } = await fixture(t),
    r = await siteBooking(store, book, [1, 2], { pay: 60000 }),
    before = (await store.workflow.get(r.reference)).pre_info_text;
  await call(ex(r), { extra: input(), notify: false });
  await store.workflow.confirm(r.reference, { belowDeposit: true });
  const [mail] = await mails("reservation_confirmed"),
    doc = mail.documents.find((d) => d.title !== "Tur Hizmet Sözleşmesi");
  assert.ok(doc, "ön bilgilendirme eki");
  assert.match(doc.text, /- Ek hizmetler:\n {2}- Konaklama — /);
  assert.equal((await store.workflow.get(r.reference)).pre_info_text, before);
});

test("ekstrasız site kaydında ödeme ekranı ve onay e-postası kayıtlı ön bilgilendirmeyi kullanır", async (t) => {
  const { call, book, store, mails } = await fixture(t),
    r = await siteBooking(store, book, [1, 2]),
    stored = (await store.workflow.get(r.reference)).pre_info_text;
  assert.equal((await sessionOf(call, r)).documents.preInfo, stored);
  await store.workflow.payment(r.reference, {
    amount: 60000,
    method: "bank_transfer",
    externalReference: "B-" + r.reference,
  });
  await store.workflow.confirm(r.reference);
  const [mail] = await mails("reservation_confirmed");
  assert.equal(
    mail.documents.find((d) => d.title !== "Tur Hizmet Sözleşmesi").text,
    stored,
  );
});

// ---- Bilet sayfasından indirilen PDF: tutarsız ek hizmet satırları ----
import { inflateSync } from "node:zlib";
import { publicTicketPdf } from "../server/advanced-api.mjs";

// PDF içeriğindeki metin yazma komutlarının sayısı (her yazı satırı bir komut).
const textOps = (pdf) => {
  let n = 0;
  const raw = Buffer.from(pdf).toString("latin1");
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let body;
    try {
      body = inflateSync(Buffer.from(m[1], "latin1")).toString("latin1");
    } catch {
      continue;
    }
    n += (body.match(/\]\s*TJ|\)\s*Tj|>\s*Tj/g) || []).length;
  }
  return n;
};

test("bilet PDF'i (bilet sayfasından) ek hizmetleri tutarsız satırlarla taşır", async (t) => {
  const { call, book, input, store, base } = await fixture(t),
    r = await book([1, 2], { pay: 60000, confirm: true }),
    { ticket_token: token } = await store.workflow.get(r.reference);
  const pdf = async () => {
    const res = await fetch(`${base}/tickets/${token}/pdf`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /application\/pdf/);
    return textOps(new Uint8Array(await res.arrayBuffer()));
  };
  const before = (await call("/tickets/" + token)).json,
    opsBefore = await pdf();
  assert.equal(publicTicketPdf(before).extras, undefined);
  assert.deepEqual(Object.keys(publicTicketPdf(before)).sort(), [
    "date",
    "kind",
    "pickup",
    "reference",
    "seats",
    "status",
    "time",
    "tour",
    "transfer",
  ]);
  await call(ex(r), { extra: input({ nonRefundable: true }), notify: false });
  const info = (await call("/tickets/" + token)).json,
    data = publicTicketPdf(info);
  assert.deepEqual(data.extras, [
    "Konaklama — Kars Otel X, 2 gece (iptalde iade edilmez)",
  ]);
  assert.equal(data.customLines, undefined);
  assert.doesNotMatch(JSON.stringify(data), /TL|Ayşe|ayse@|0555/);
  // İndirilen PDF'e "Ek hizmetler" başlığı ve satırı eklenir.
  assert.ok((await pdf()) >= opsBefore + 2);
});

// ---- KVKK: ek hizmetlerin serbest metni ----
test("KVKK: silmede ek hizmet adları anonimleşir, tür ve tutar kalır; dökümde ek hizmetler var", async (t) => {
  const { call, book, input, store } = await fixture(t),
    r = await book([1, 2]);
  await call(ex(r), {
    extra: input({
      label: "Ayşe Hanım için Kars Otel X, oda 12",
      nonRefundable: true,
    }),
    notify: false,
  });
  // md. 11 dökümü: ek hizmetlerin türü, adı ve tutarı (TL).
  const dump = await store.privacy.exportByEmail("ayse@example.com"),
    mine = dump.reservations.find((x) => x.reference === r.reference);
  assert.deepEqual(mine.extras, [
    {
      type: "accommodation",
      label: "Ayşe Hanım için Kars Otel X, oda 12",
      amount: 3000,
      nonRefundable: true,
    },
  ]);
  assert.equal("customJob" in mine, false, "tur kaydında özel iş alanı yok");
  // Ekstrasız kaydın döküm satırı bugünkü biçimde kalır (ek alan yok).
  const plain = await book([3]);
  const plainRow = (
    await store.privacy.exportByEmail("ayse@example.com")
  ).reservations.find((x) => x.reference === plain.reference);
  assert.equal("extras" in plainRow, false);
  await store.workflow.cancel(r.reference);
  await store.workflow.cancel(plain.reference);
  const result = await store.privacy.eraseByEmail("ayse@example.com");
  assert.equal(result.anonymized, 2);
  const anon = await store.db.one("reservations", { reference: r.reference });
  assert.equal(anon.extras.length, 1);
  assert.equal(anon.extras[0].label, "Anonim");
  assert.equal(anon.extras[0].type, "accommodation");
  assert.equal(anon.extras[0].amount, 300000);
  assert.equal(anon.extras[0].nonRefundable, true);
  assert.doesNotMatch(JSON.stringify(anon), /Ayşe Hanım|oda 12/);
  const bare = await store.db.one("reservations", {
    reference: plain.reference,
  });
  assert.equal("extras" in bare, false, "ekstrasız kayda alan eklenmez");
});

// ---- Ekstralar ve tura ekli transfer operasyon listelerinde ----
test("ekstra kendi gününde operasyon listelerinde; tarihsizse tur gününde, iptalde düşer", async (t) => {
  const { call, book, input, store } = await fixture(t),
    r = await book([1, 2], { pay: 60000, confirm: true });
  await call(ex(r), {
    extra: input({
      type: "private_transfer",
      label: "Havalimanı → otel",
      date: "2026-10-24",
    }),
    notify: false,
  });
  await call(ex(r), {
    extra: input({ type: "other", label: "Fotoğraf çekimi" }),
    notify: false,
  });

  const day = (await call("/admin/reports?date=2026-10-24")).json;
  assert.equal(day.services.length, 1);
  const [row] = day.services;
  assert.equal(row.kind, "extra");
  assert.equal(row.type, "Özel transfer");
  assert.equal(row.title, "Havalimanı → otel");
  assert.equal(row.date, "2026-10-24");
  assert.equal(row.time, "");
  assert.equal(row.pax, 2);
  assert.equal(row.name, "Ayşe Yılmaz");
  assert.equal(row.phone, "05551112233");
  assert.equal(row.reference, r.reference);
  assert.match(row.route, /Tura ek · .+ · 25\.10\.2026/);
  // Rezervasyonun kalan borcu ekstranın borcu gibi görünmesin.
  assert.ok(!("balanceDue" in row));

  const plan = (await call("/admin/services?from=2026-10-17&to=2026-10-31"))
    .json;
  assert.deepEqual(
    plan.map((x) => [x.date, x.title]),
    [
      ["2026-10-24", "Havalimanı → otel"],
      ["2026-10-25", "Fotoğraf çekimi"],
    ],
  );
  assert.equal(new Set(plan.map((x) => x.id)).size, 2);
  assert.deepEqual(
    (await call("/admin/services?from=2026-10-26&to=2026-10-31")).json,
    [],
  );

  await store.workflow.cancel(r.reference);
  assert.deepEqual(
    (await call("/admin/services?from=2026-10-17&to=2026-10-31")).json,
    [],
  );
});

test("turla birlikte sitede alınan transfer 'Online transfer' olarak tur gününde görünür", async (t) => {
  const { call, d, store } = await fixture(t),
    h = await store.hold(d.id, [3, 4]),
    r = await store.reserve({
      holdToken: h.token,
      name: "Fatma Demir",
      email: "fatma@example.com",
      phone: "05552223344",
      passengers: ["Fatma Demir", "Ali Demir"],
      paymentMode: "deposit",
      transfer: {
        point: "airport",
        destination: "kars",
        direction: "arrival",
        info: "TK2734 14:30",
      },
    });
  const rows = (await call("/admin/services?from=2026-10-17&to=2026-10-31"))
    .json;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "tour_transfer");
  assert.equal(rows[0].type, "Online transfer");
  assert.equal(rows[0].date, "2026-10-25");
  assert.equal(rows[0].name, "Fatma Demir");
  assert.equal(rows[0].phone, "05552223344");
  assert.equal(rows[0].reference, r.reference);
  assert.match(rows[0].title, /geliş/);
  assert.match(
    rows[0].route,
    /Kars Harakani Havalimanı → Kars merkez konaklama yeri · TK2734 14:30/,
  );
});

test("seferin yolcu listesi ekstraları tarihiyle, tutarsız yazar", async (t) => {
  const { call, book, input, d } = await fixture(t),
    r = await book([1, 2]);
  await call(ex(r), {
    extra: input({
      type: "private_transfer",
      label: "Havalimanı → otel",
      date: "2026-10-24",
    }),
    notify: false,
  });
  const list = (await call(`/admin/departures/${d.id}/passengers`)).json;
  assert.deepEqual(list.bookings[0].extras, [
    "Özel transfer — Havalimanı → otel · 24.10.2026",
  ]);
});

test("ekip bildirimi: ekstra ve turla alınan transfer gününden önce 09:00'da bir kez", async (t) => {
  // Saat 17 Ekim 09:00 (İstanbul); tur 25 Ekim, genel ayar 2 gün önce.
  const { store, call, d, book, input, tick } = await fixture(t),
    HOUR = 3600000,
    sent = [];
  store.push.notifyAdmins = async (m) => {
    sent.push(m);
    return { sent: 1 };
  };
  await call("/admin/service-reminders", { transferDays: 2 });
  const r = await book([1, 2], { pay: 60000, confirm: true }),
    cancelled = await book([5], { pay: 60000, confirm: true });
  await call(ex(r), {
    extra: input({
      type: "private_transfer",
      label: "Havalimanı → otel",
      date: "2026-10-24",
    }),
    notify: false,
  });
  // Tarihsiz ekstra: tur günü.
  await call(ex(r), {
    extra: input({ type: "other", label: "Fotoğraf çekimi" }),
    notify: false,
  });
  await call(ex(cancelled), {
    extra: input({ label: "İptal edilen", date: "2026-10-24" }),
    notify: false,
  });
  await store.workflow.cancel(cancelled.reference);
  const h = await store.hold(d.id, [3]),
    online = await store.reserve({
      holdToken: h.token,
      name: "Fatma Demir",
      email: "fatma@example.com",
      phone: "05552223344",
      passengers: ["Fatma Demir"],
      paymentMode: "deposit",
      transfer: {
        point: "airport",
        destination: "kars",
        direction: "arrival",
        info: "TK2734 14:30",
      },
    });
  await store.db.update(
    "reservations",
    { reference: online.reference },
    { status: "confirmed", expires_at: null },
  );
  sent.length = 0;

  tick(5 * 24 * HOUR - HOUR); // 22 Ekim 08:00
  assert.equal(await store.serviceReminders.run(), 0);
  tick(HOUR);
  assert.equal(await store.serviceReminders.run(), 1);
  assert.equal(
    sent[0].title,
    "2 gün sonra: Özel transfer (tura ek) · 24.10.2026",
  );
  assert.match(sent[0].body, /^Havalimanı → otel · 2 kişi · Ayşe Yılmaz$/);
  assert.match(sent[0].url, new RegExp(r.reference));
  assert.equal(await store.serviceReminders.run(), 0, "ikinci kez gitmez");

  tick(24 * HOUR); // 23 Ekim: tur günündekiler
  assert.equal(await store.serviceReminders.run(), 2);
  const rest = sent.slice(1).sort((a, b) => a.title.localeCompare(b.title));
  assert.equal(rest[0].title, "2 gün sonra: Diğer (tura ek) · 25.10.2026");
  assert.equal(
    rest[1].title,
    "2 gün sonra: Online transfer (turla birlikte) · 25.10.2026",
  );
  assert.match(
    rest[1].body,
    /Kars Harakani Havalimanı → Kars merkez konaklama yeri · TK2734 14:30 · 1 kişi · Fatma Demir/,
  );

  // İş günü sabahı 07:00: önce 24 Ekim'deki transfer, ertesi gün tur günündekiler.
  tick(21 * HOUR); // 24 Ekim 06:00
  assert.equal(await store.serviceReminders.run(), 0);
  tick(HOUR);
  assert.equal(await store.serviceReminders.run(), 1);
  assert.equal(
    sent.at(-1).title,
    "Bugün: Özel transfer (tura ek) · 24.10.2026",
  );
  tick(24 * HOUR);
  assert.equal(await store.serviceReminders.run(), 2);
  assert.ok(sent.slice(-2).every((m) => m.title.startsWith("Bugün: ")));
  assert.equal(await store.serviceReminders.run(), 0);
  assert.ok(!sent.some((m) => /İptal edilen/.test(m.body)));
});

test("ekip bildirimi kapalıysa ekstralar için de gitmez", async (t) => {
  const { store, call, book, input, tick } = await fixture(t);
  store.push.notifyAdmins = async () => ({ sent: 1 });
  await call("/admin/service-reminders", { transferDays: 0 });
  const r = await book([1], { pay: 60000, confirm: true });
  await call(ex(r), { extra: input({ date: "2026-10-24" }), notify: false });
  tick(6 * 86400000);
  assert.equal(await store.serviceReminders.run(), 0);
});
