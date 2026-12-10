// Manuel indirim: panelden açıklamalı, geri alınabilir indirim (etkin rezervasyon ve yeni
// rezervasyon). Toplam, kapora, kalan ve online ödeme tutarı indirime göre hesaplanır; her
// indirim denetim kaydına yazılır ve acenteye bildirilir; açıklama müşteriye gitmez.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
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
      AGENCY_EMAIL: "ekip@rotakars.test",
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
  const call = async (path, body, { as = cookie } = {}) => {
    const r = await fetch(base + path, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "Content-Type": "application/json",
        "X-Rota-Client": "web",
        Cookie: as,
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
  const departure = (date = "2026-10-25") =>
    store.departures.save({
      tourId: "ani-cildir",
      date,
      startTime: "12:30",
      pickup: "Kars Garı",
      guideName: "Rehber",
      guidePhone: "05550000000",
      price: 100000,
      vehicleModel: "vip-minibus",
      passengerSeats: 9,
      active: true,
    });
  const d = await departure();
  const book = async (seats, { pay = 0, confirm = false, on = d } = {}) => {
    const h = await store.hold(on.id, seats),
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
  const mails = async (kind) =>
    (await store.db.find("notification_outbox", {})).filter(
      (m) => m.kind === kind,
    );
  const audits = (event) => store.db.find("reservation_audit", { event });
  const addUser = async (email, role) => {
    await call("/admin/users", {
      email,
      name: role,
      role,
      password: role + "-parolasi-12345",
    });
    return (
      await call(
        "/admin/login",
        { email, password: role + "-parolasi-12345" },
        { as: "" },
      )
    ).cookie;
  };
  return {
    store,
    call,
    d,
    departure,
    book,
    mails,
    audits,
    addUser,
    advance: (ms) => (now += ms),
    // Saat ileri alınınca yönetici oturumu düşer: sahip yeniden giriş yapar.
    relogin: async () => {
      cookie = (
        await call(
          "/admin/login",
          { email: OWNER.email, password: OWNER.password },
          { as: "" },
        )
      ).cookie;
    },
  };
}
const dc = (r) => `/admin/reservations/${r.reference}/discounts`;
const REASON = "Sadık müşteri";

// ---- Task 1: ekle / geri al ----

test("indirim: toplam, kapora, kalan, online ödeme ve denetim kaydı", async (t) => {
  const { call, book, audits } = await fixture(t),
    r = await book([1, 2]);
  assert.equal(r.total, 200000);
  const res = await call(dc(r), { amount: 50000, reason: REASON });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  const got = res.json.reservation;
  assert.equal(got.total, 150000);
  assert.equal(got.deposit, depositFor(150000));
  assert.equal(got.balance_due, 150000);
  assert.equal(got.manual_discount_amount, 50000);
  assert.equal(got.manual_discounts.length, 1);
  assert.equal(got.manual_discounts[0].amount, 50000);
  assert.equal(got.manual_discounts[0].percent, null);
  assert.equal(got.manual_discounts[0].reason, REASON);
  assert.equal(got.manual_discounts[0].created_by.name, "Sahip");
  const pay = await call("/payments/start", {
    reference: r.reference,
    email: "ayse@example.com",
  });
  assert.equal(pay.status, 200, JSON.stringify(pay.json));
  assert.equal(pay.json.amount, depositFor(150000));
  const [a] = await audits("manual_discount_added");
  assert.equal(a.details.amount, 50000);
  assert.equal(a.details.reason, REASON);
  assert.equal(a.details.totalBefore, 200000);
  assert.equal(a.details.totalAfter, 150000);
  assert.equal(a.details.by.name, "Sahip");
});

test("indirim doğrulaması: açıklama, tutar/yüzde, kalan bakiye, durum", async (t) => {
  const { call, book, store } = await fixture(t),
    r = await book([1, 2]);
  for (const body of [
    { amount: 10000 },
    { amount: 10000, reason: "    " },
    { amount: 10000, reason: "abcd" },
    { amount: 10000, reason: "12345" },
    { amount: 10000, percent: 5, reason: REASON },
    { reason: REASON },
    { amount: 0, reason: REASON },
  ])
    assert.equal((await call(dc(r), body)).status, 400, JSON.stringify(body));
  const over = await call(dc(r), { amount: 200001, reason: REASON });
  assert.equal(over.status, 409);
  assert.match(over.json.message, /kalan bakiye/);
  const c = await book([3]);
  await store.workflow.cancel(c.reference);
  assert.equal(
    (await call(dc(c), { amount: 10000, reason: REASON })).status,
    409,
  );
  assert.equal(
    (await store.workflow.get(r.reference)).total,
    200000,
    "reddedilen istekler toplamı değiştirmez",
  );
});

test("yüzde indirim TL'ye çevrilir ve yüzde saklanır", async (t) => {
  const { call, book } = await fixture(t),
    r = await book([1, 2]);
  const res = await call(dc(r), { percent: 10, reason: REASON });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal(res.json.reservation.manual_discounts[0].amount, 20000);
  assert.equal(res.json.reservation.manual_discounts[0].percent, 10);
  assert.equal(res.json.reservation.total, 180000);
});

test("birden fazla indirim; biri geri alınır", async (t) => {
  const { call, book, audits } = await fixture(t),
    r = await book([1, 2]);
  const first = (await call(dc(r), { amount: 30000, reason: "Grup indirimi" }))
    .json.reservation;
  const second = (await call(dc(r), { amount: 20000, reason: REASON })).json
    .reservation;
  assert.equal(second.total, 150000);
  assert.equal(second.manual_discount_amount, 50000);
  const id = first.manual_discounts[0].id;
  const gone = await call(`${dc(r)}/${id}/remove`, {});
  assert.equal(gone.status, 200, JSON.stringify(gone.json));
  assert.equal(gone.json.reservation.total, 180000);
  assert.equal(gone.json.reservation.deposit, depositFor(180000));
  assert.equal(gone.json.reservation.manual_discounts.length, 1);
  assert.equal(gone.json.reservation.manual_discount_amount, 20000);
  const [a] = await audits("manual_discount_removed");
  assert.equal(a.details.amount, 30000);
  assert.equal(a.details.reason, "Grup indirimi");
  assert.equal(a.details.by.name, "Sahip");
  assert.equal((await call(`${dc(r)}/${id}/remove`, {})).status, 404);
});

test("tamamı ödenmiş kayıtta indirim reddedilir; kısmi ödemede sınır kalan bakiye", async (t) => {
  const { call, book } = await fixture(t),
    paid = await book([1, 2], { pay: 200000, confirm: true });
  assert.equal(
    (await call(dc(paid), { amount: 1, reason: REASON })).status,
    409,
  );
  const part = await book([3, 4], { pay: 60000 });
  assert.equal(
    (await call(dc(part), { amount: 140001, reason: REASON })).status,
    409,
  );
  const ok = await call(dc(part), { amount: 140000, reason: REASON });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  assert.equal(ok.json.reservation.total, 60000);
  assert.equal(ok.json.reservation.balance_due, 0);
});

test("aynı requestId ikinci kez indirim yazmaz", async (t) => {
  const { call, book } = await fixture(t),
    r = await book([1, 2]),
    requestId = randomUUID(),
    body = { amount: 10000, reason: REASON, requestId };
  const a = await call(dc(r), body),
    b = await call(dc(r), body);
  assert.ok(a.status < 300 && b.status < 300, `${a.status} ${b.status}`);
  assert.equal(b.json.reservation.manual_discounts.length, 1);
  assert.equal(b.json.reservation.total, 190000);
});

test("indirimden önce açılmış ödeme oturumu eski tutarla tamamlanamaz", async (t) => {
  const { call, book, store } = await fixture(t),
    r = await book([1, 2]);
  const s = await call("/payments/start", {
    reference: r.reference,
    email: "ayse@example.com",
  });
  assert.equal(s.json.amount, depositFor(200000));
  const id = s.json.redirectUrl.split("/").pop();
  assert.equal(
    (await call(dc(r), { amount: 50000, reason: REASON })).status,
    201,
  );
  await call(`/payments/test/${id}/result`, { result: "paid" });
  assert.equal((await store.workflow.get(r.reference)).net_paid, 0);
});

test("iptal talebi bekleyen kayda indirim yapılır, kartla ödeme kapalı kalır", async (t) => {
  const { call, book, store, d } = await fixture(t),
    r = await book([1, 2]);
  await store.db.update(
    "reservations",
    { _id: r.id },
    { cancellation_requested_at: Date.parse("2026-10-17T06:00:00Z") },
  );
  assert.ok(d);
  const res = await call(dc(r), { amount: 50000, reason: REASON });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal(
    (
      await call("/payments/start", {
        reference: r.reference,
        email: "ayse@example.com",
      })
    ).status,
    409,
  );
});

test("sözleşme kurulmuş onaylı kayıtta indirim geri alınabilir", async (t) => {
  const { call, book, store } = await fixture(t),
    r = await book([1, 2], { pay: 60000 });
  const added = (await call(dc(r), { amount: 20000, reason: REASON })).json
    .reservation;
  await store.workflow.confirm(r.reference);
  assert.ok((await store.workflow.get(r.reference)).contract_at);
  const gone = await call(
    `${dc(r)}/${added.manual_discounts[0].id}/remove`,
    {},
  );
  assert.equal(gone.status, 200, JSON.stringify(gone.json));
  assert.equal(gone.json.reservation.total, 200000);
});

test("rol: operasyon indirim yapar, rehber yapamaz", async (t) => {
  const { call, book, addUser } = await fixture(t),
    r = await book([1, 2]),
    ops = await addUser("ops@rotakars.test", "operations"),
    guide = await addUser("rehber@rotakars.test", "guide");
  assert.ok(ops && guide);
  assert.equal(
    (await call(dc(r), { amount: 10000, reason: REASON }, { as: guide }))
      .status,
    403,
  );
  const res = await call(dc(r), { amount: 10000, reason: REASON }, { as: ops });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal(
    res.json.reservation.manual_discounts[0].created_by.name,
    "operations",
  );
});

// ---- Task 2: bildirimler ve müşteri yanıtı ----

test("müşteri e-postası indirim tutarını yazar, açıklamayı yazmaz; notify=false göndermez", async (t) => {
  const { call, book, mails } = await fixture(t),
    r = await book([1, 2]);
  assert.equal(
    (await call(dc(r), { amount: 50000, reason: "Şikâyet telafisi" })).status,
    201,
  );
  const [mail] = await mails("reservation_updated");
  assert.match(mail.body, /İndirim uygulandı: −500,00 TL\./);
  assert.match(
    mail.body,
    /Güncel toplam: 1\.500,00 TL \(önceki 2\.000,00 TL\)\./,
  );
  assert.ok(!mail.body.includes("Şikâyet telafisi"));
  const other = await book([3]);
  assert.equal(
    (await call(dc(other), { amount: 10000, reason: REASON, notify: false }))
      .status,
    201,
  );
  assert.equal((await mails("reservation_updated")).length, 1);
});

test("acente her indirim ve geri almada bildirim alır", async (t) => {
  const { call, book, mails } = await fixture(t),
    r = await book([1, 2]);
  const added = (
    await call(dc(r), { amount: 50000, reason: "Şikâyet telafisi" })
  ).json.reservation;
  const [alert] = await mails("agency_manual_discount");
  assert.ok(alert, "acente e-postası");
  for (const part of ["Şikâyet telafisi", "Sahip", "−500,00 TL"])
    assert.ok(alert.body.includes(part), part);
  assert.equal(
    (await call(`${dc(r)}/${added.manual_discounts[0].id}/remove`, {})).status,
    200,
  );
  assert.equal((await mails("agency_manual_discount_removed")).length, 1);
});

test("müşteri yanıtında indirim tutarı var, açıklama ve yapan yok", async (t) => {
  const { call, book } = await fixture(t),
    r = await book([1, 2]);
  await call(dc(r), { amount: 50000, reason: "Şikâyet telafisi" });
  const got = await call("/reservations/lookup", {
    reference: r.reference,
    email: "ayse@example.com",
  });
  assert.equal(got.status, 200, JSON.stringify(got.json));
  assert.equal(got.json.manual_discount_amount, 50000);
  assert.equal(got.json.manual_discounts, undefined);
  assert.ok(!JSON.stringify(got.json).includes("Şikâyet telafisi"));
});

test("acente bildirimlerinde indirim satırı", async (t) => {
  const { call, book, mails } = await fixture(t),
    r = await book([1, 2]);
  await call(dc(r), { amount: 50000, reason: REASON });
  const s = await call("/payments/start", {
    reference: r.reference,
    email: "ayse@example.com",
  });
  const id = s.json.redirectUrl.split("/").pop();
  await call(`/payments/test/${id}/result`, { result: "paid" });
  const [paid] = await mails("agency_tour_paid");
  assert.ok(paid, "kartla ödeme bildirimi");
  assert.match(paid.body, /İndirim: −500,00 TL/);
});

// ---- Task 3: toplamı yeniden kuran işlemler indirimi korur ----
import { tourBase } from "../server/extras.mjs";
const rp = (r, action) => `/admin/reservations/${r.reference}/${action}`;

test("indirim yolcu eklemede korunur", async (t) => {
  const { call, book } = await fixture(t),
    r = await book([1, 2]);
  await call(dc(r), { amount: 50000, reason: REASON });
  const res = await call(rp(r, "add-passengers"), {
    seats: [3],
    passengers: ["Yolcu 3"],
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.reservation.total, 250000);
  assert.equal(res.json.reservation.manual_discount_amount, 50000);
});

test("indirim yolcu çıkarmada korunur; önizleme ile işlem aynı", async (t) => {
  const { call, book } = await fixture(t),
    r = await book([1, 2, 3]);
  await call(dc(r), { amount: 50000, reason: REASON });
  const q = await call(rp(r, "removal-quote") + "?seats=3");
  assert.equal(q.status, 200, JSON.stringify(q.json));
  assert.equal(q.json.customer.total, 150000);
  const res = await call(rp(r, "remove-passengers"), { seats: [3] });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.reservation.total, 150000);
  assert.equal(res.json.reservation.manual_discount_amount, 50000);
});

test("indirim kalan bedelden büyükse yolcu çıkarma reddedilir", async (t) => {
  const { call, book, store } = await fixture(t),
    r = await book([1, 2]);
  await call(dc(r), { amount: 150000, reason: REASON });
  const res = await call(rp(r, "remove-passengers"), { seats: [2] });
  assert.equal(res.status, 409, JSON.stringify(res.json));
  assert.match(res.json.message, /önce indirimi geri alın/);
  assert.deepEqual((await store.workflow.get(r.reference)).seats, [1, 2]);
});

test("indirim başka sefere taşımada korunur", async (t) => {
  const { call, book, departure } = await fixture(t),
    other = await departure("2026-10-26"),
    r = await book([1, 2]);
  await call(dc(r), { amount: 50000, reason: REASON });
  const res = await call(rp(r, "move"), {
    departureId: other.id,
    seats: [1, 2],
  });
  assert.ok(res.status < 300, JSON.stringify(res.json));
  const moved = res.json.reservation || res.json;
  assert.equal(moved.total, 150000);
  assert.equal(moved.manual_discount_amount, 50000);
});

test("ekstra ekle/sil indirimi korur; toplamı eksiye düşürecek silme reddedilir", async (t) => {
  const { call, book, store } = await fixture(t),
    r = await book([1]);
  const added = await call(rp(r, "extras"), {
    extra: { type: "accommodation", label: "Otel, 2 gece", amount: 300000 },
  });
  assert.equal(added.json.reservation.total, 400000);
  assert.equal(
    (await call(dc(r), { amount: 350000, reason: REASON })).json.reservation
      .total,
    50000,
  );
  const id = added.json.reservation.extras[0].id;
  const gone = await call(rp(r, `extras/${id}/remove`), {});
  assert.equal(gone.status, 409, JSON.stringify(gone.json));
  assert.equal((await store.workflow.get(r.reference)).total, 50000);
});

test("özel iş düzenlemesi indirimi korur", async (t) => {
  const { call } = await fixture(t),
    body = {
      type: "private_transfer",
      title: "Havalimanı → Ani Ören Yeri",
      startDate: "2026-10-20",
      startTime: "10:00",
      pickup: "Kars Harakani Havalimanı",
      pax: 3,
      amount: 500000,
      paymentMode: "full",
      name: "Ayşe Yılmaz",
      phone: "05551112233",
      email: "ayse@example.com",
    };
  const created = await call("/admin/custom-jobs", body);
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const ref = { reference: created.json.reference };
  assert.equal(
    (await call(dc(ref), { amount: 100000, reason: REASON })).json.reservation
      .total,
    400000,
  );
  const same = await call("/admin/custom-jobs/" + ref.reference, body);
  assert.equal(same.status, 200, JSON.stringify(same.json));
  assert.equal(same.json.reservation.total, 400000);
  assert.equal(same.json.reservation.subtotal, 500000);
  const low = await call("/admin/custom-jobs/" + ref.reference, {
    ...body,
    amount: 50000,
  });
  assert.equal(low.status, 409, JSON.stringify(low.json));
});

test("tourBase yedek formülü manuel indirimi geri ekler", () => {
  assert.equal(
    tourBase({ total: 150000, manual_discount_amount: 50000 }),
    200000,
  );
});

// ---- Task 4: panelden yeni rezervasyonda indirim ----
const phoneBooking = (d, extra = {}) => ({
  departureId: d.id,
  seats: [1, 2],
  name: "Telefon Müşteri",
  phone: "05551112233",
  email: "tel@example.com",
  passengers: ["Ali Bir", "Veli İki"],
  paymentMode: "deposit",
  ...extra,
});

test("panelden yeni rezervasyon indirimle açılır", async (t) => {
  const { call, d, audits, mails } = await fixture(t);
  const res = await call(
    "/admin/reservations",
    phoneBooking(d, {
      discount: { amount: 50000, reason: "Telefonda pazarlık" },
    }),
  );
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal(res.json.total, 150000);
  assert.equal(res.json.deposit, depositFor(150000));
  assert.equal(res.json.manual_discount_amount, 50000);
  assert.equal(res.json.manual_discounts[0].reason, "Telefonda pazarlık");
  assert.equal(res.json.manual_discounts[0].created_by.name, "Sahip");
  const [a] = await audits("manual_discount_added");
  assert.equal(a.details.totalBefore, 200000);
  assert.equal(a.details.totalAfter, 150000);
  assert.equal((await mails("agency_manual_discount")).length, 1);
});

test("yeni rezervasyon indirim doğrulaması", async (t) => {
  const { call, d, store } = await fixture(t);
  assert.equal(
    (
      await call(
        "/admin/reservations",
        phoneBooking(d, { discount: { amount: 50000 } }),
      )
    ).status,
    400,
  );
  const overpaid = await call(
    "/admin/reservations",
    phoneBooking(d, {
      discount: { amount: 50000, reason: REASON },
      payment: { amount: 160000, method: "cash" },
    }),
  );
  assert.equal(overpaid.status, 400, JSON.stringify(overpaid.json));
  const big = await call(
    "/admin/reservations",
    phoneBooking(d, { discount: { amount: 200001, reason: REASON } }),
  );
  assert.equal(big.status, 409, JSON.stringify(big.json));
  assert.match(big.json.message, /tur bedelinden büyük olamaz/);
  assert.equal(
    await store.db.count("reservations", {}),
    0,
    "başarısız denemeler kayıt bırakmaz",
  );
  assert.equal(
    await store.db.count("seat_locks", {}),
    0,
    "başarısız denemeler koltuk tutmaz",
  );
  const pct = await call(
    "/admin/reservations",
    phoneBooking(d, { discount: { percent: 10, reason: REASON } }),
  );
  assert.equal(pct.status, 201, JSON.stringify(pct.json));
  assert.equal(pct.json.total, 180000);
});

// ---- Task 5: müşteri belgeleri ----
import { renderMail } from "../server/mail-template.mjs";

test("indirimli kaydın ödeme oturumu ve ön bilgilendirmesi indirimi yazar", async (t) => {
  const { call, book } = await fixture(t),
    r = await book([1, 2]);
  await call(dc(r), { amount: 50000, reason: REASON });
  const s = await call("/payments/start", {
    reference: r.reference,
    email: "ayse@example.com",
  });
  const id = s.json.redirectUrl.split("/").pop();
  const session = await call(`/payments/sessions/${id}`);
  assert.equal(session.status, 200, JSON.stringify(session.json));
  assert.equal(session.json.summary.manualDiscount, 50000);
  assert.match(session.json.documents.preInfo, /İndirim: -500,00 TL/);
  assert.ok(!session.json.documents.preInfo.includes(REASON));
});

test("onayda kurulan sözleşme ve onay e-postası indirimi yazar", async (t) => {
  const { call, book, store, mails } = await fixture(t),
    r = await book([1, 2], { pay: 60000 });
  await call(dc(r), { amount: 20000, reason: REASON });
  await store.workflow.confirm(r.reference);
  const row = await store.db.one("reservations", { _id: r.id });
  assert.match(row.contract_text, /indirim 200,00 TL/);
  const [mail] = await mails("reservation_confirmed");
  assert.equal(mail.ticket.discount, 20000);
  const out = await renderMail({ ...mail, recipient: mail.recipient });
  assert.match(out.html, /İndirim/);
  assert.match(out.text, /İndirim: −200,00 TL/);
});

test("indirimsiz kayıtta belgeler değişmez", async (t) => {
  const { book, store, mails } = await fixture(t),
    r = await book([1, 2], { pay: 60000 });
  await store.workflow.confirm(r.reference);
  const row = await store.db.one("reservations", { _id: r.id });
  assert.ok(
    !/indirim/i.test(row.contract_text.replace(/kupon indirimi/gi, "")),
  );
  const [mail] = await mails("reservation_confirmed");
  assert.ok(!mail.ticket.discount);
});

test("özel iş ödeme özeti indirimi yazar", async (t) => {
  const { call } = await fixture(t);
  const created = await call("/admin/custom-jobs", {
    type: "private_transfer",
    title: "Havalimanı → Ani Ören Yeri",
    startDate: "2026-10-20",
    startTime: "10:00",
    pickup: "Kars Harakani Havalimanı",
    pax: 3,
    amount: 500000,
    paymentMode: "full",
    name: "Ayşe Yılmaz",
    phone: "05551112233",
    email: "ayse@example.com",
  });
  const ref = created.json.reference;
  await call(dc({ reference: ref }), { amount: 100000, reason: REASON });
  const s = await call("/payments/start", {
    reference: ref,
    email: "ayse@example.com",
  });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  const session = await call(
    `/payments/sessions/${s.json.redirectUrl.split("/").pop()}`,
  );
  assert.ok(
    session.json.documents.summary.some((l) =>
      /İndirim: -1\.000,00 TL/.test(l),
    ),
    JSON.stringify(session.json.documents.summary),
  );
});

// ---- Task 6: KVKK ----
test("KVKK: anonimleştirmede indirim açıklaması rezervasyondan ve denetim kaydından silinir", async (t) => {
  const { call, book, store } = await fixture(t),
    r = await book([1, 2]),
    secret = "Engelli yolcu, Ayşe'nin annesi";
  const added = (await call(dc(r), { amount: 50000, reason: secret })).json
    .reservation;
  await call(`${dc(r)}/${added.manual_discounts[0].id}/remove`, {});
  await call(dc(r), { amount: 30000, reason: secret });
  await store.workflow.cancel(r.reference);
  await store.privacy.eraseByEmail("ayse@example.com");
  const row = await store.db.one("reservations", { _id: r.id });
  assert.ok(row.anonymized_at, "kayıt anonimleşti");
  assert.equal(row.manual_discounts[0].reason, "Anonim");
  assert.equal(row.manual_discounts[0].amount, 30000);
  const logs = await store.db.find("reservation_audit", {
    reservation_id: r.id,
  });
  const discountLogs = logs.filter((a) =>
    a.event.startsWith("manual_discount"),
  );
  assert.equal(discountLogs.length, 3);
  for (const a of discountLogs) {
    assert.equal(a.details.reason, "Anonim");
    assert.ok(a.details.amount > 0);
  }
  assert.ok(!JSON.stringify(logs).includes(secret));
});

// ---- Son inceleme: kart satışı bankadayken indirim yapılmaz ----
test("kart ödemesi bankada işlenirken indirim reddedilir; kilit dolunca açılır", async (t) => {
  const { call, book, store, advance } = await fixture(t),
    r = await book([1, 2]);
  await store.db.insertIfAbsent("payment_locks", r.reference, {
    attempt_id: "deneme-1",
    expires_at: Date.parse("2026-10-17T06:30:00Z"),
  });
  const busy = await call(dc(r), { amount: 50000, reason: REASON });
  assert.equal(busy.status, 409, JSON.stringify(busy.json));
  assert.match(busy.json.message, /bankada işleniyor/);
  assert.equal((await store.workflow.get(r.reference)).total, 200000);
  advance(31 * 60000);
  assert.equal(
    (await call(dc(r), { amount: 50000, reason: REASON })).status,
    201,
  );
});

// ---- Eksikler: ertelenen bulgular ve test boşlukları ----
import { depositAfter } from "../server/discounts.mjs";

test("yeni rezervasyonda acente indirim bildirimi tahsilattan sonraki kalanı yazar", async (t) => {
  const { call, d, mails } = await fixture(t);
  const res = await call(
    "/admin/reservations",
    phoneBooking(d, {
      discount: { amount: 50000, reason: "Telefonda pazarlık" },
      payment: { amount: 45000, method: "cash" },
    }),
  );
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal(res.json.balance_due, 105000);
  const [alert] = await mails("agency_manual_discount");
  assert.match(alert.body, /Kalan: 1\.050,00 TL/);
});

test("aynı requestId farklı tutarla yeniden gelirse reddedilir", async (t) => {
  const { call, book, store } = await fixture(t),
    r = await book([1, 2]),
    requestId = randomUUID();
  assert.equal(
    (await call(dc(r), { amount: 10000, reason: REASON, requestId })).status,
    201,
  );
  const again = await call(dc(r), { amount: 20000, reason: REASON, requestId });
  assert.equal(again.status, 409, JSON.stringify(again.json));
  assert.match(again.json.message, /farklı bir tutarla/);
  assert.equal((await store.workflow.get(r.reference)).total, 190000);
});

test("site rezervasyonu (acente yok) manuel indirim alamaz", async (t) => {
  const { store, d } = await fixture(t),
    h = await store.hold(d.id, [1, 2]);
  const r = await store.reserve({
    holdToken: h.token,
    name: "Ayşe Yılmaz",
    email: "ayse@example.com",
    phone: "05551112233",
    passengers: ["Yolcu 1", "Yolcu 2"],
    paymentMode: "deposit",
    manualDiscount: { amount: 50000, percent: null, reason: "Kendime indirim" },
  });
  assert.equal(r.total, 200000);
  assert.ok(!r.manual_discount_amount);
  assert.equal(
    await store.db.count("reservation_audit", {
      event: "manual_discount_added",
    }),
    0,
  );
});

test("%100 indirimden sonra ekstra eklenince kapora modu korunur", async (t) => {
  const { call, book } = await fixture(t),
    r = await book([1]);
  assert.equal(
    (await call(dc(r), { amount: 100000, reason: REASON })).json.reservation
      .total,
    0,
  );
  const added = await call(rp(r, "extras"), {
    extra: { type: "accommodation", label: "Otel, 2 gece", amount: 300000 },
  });
  assert.equal(added.status, 201, JSON.stringify(added.json));
  assert.equal(added.json.reservation.total, 300000);
  assert.equal(added.json.reservation.deposit, depositFor(300000));
});

test("kapora kuralı: ödeme türü önce, türü olmayan eski kayıtta eski kural", () => {
  assert.equal(
    depositAfter({ payment_mode: "on_tour", deposit: 0, total: 1000 }, 500),
    0,
  );
  assert.equal(
    depositAfter({ payment_mode: "full", deposit: 1000, total: 1000 }, 500),
    500,
  );
  assert.equal(
    depositAfter({ payment_mode: "deposit", deposit: 0, total: 0 }, 1000),
    depositFor(1000),
  );
  assert.equal(depositAfter({ deposit: 1000, total: 1000 }, 500), 500);
  assert.equal(
    depositAfter({ deposit: 300, total: 1000 }, 500),
    depositFor(500),
  );
});

test("geç yolcu çıkarmada kesinti indirimsiz paydan, indirim kalanlarda kalır", async (t) => {
  const { call, book, advance, relogin } = await fixture(t),
    r = await book([1, 2], { pay: 60000, confirm: true });
  assert.equal(
    (await call(dc(r), { amount: 20000, reason: REASON })).json.reservation
      .total,
    180000,
  );
  advance(6 * 86400000); // kesintisiz iptal süresi (3 gün) geçti
  await relogin();
  const q = await call(rp(r, "removal-quote") + "?seats=2");
  assert.equal(q.status, 200, JSON.stringify(q.json));
  assert.equal(q.json.late, true);
  assert.equal(q.json.share, 100000);
  assert.equal(q.json.customer.fee, 30000);
  assert.equal(q.json.customer.total, 110000);
  const res = await call(rp(r, "remove-passengers"), { seats: [2] });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.reservation.total, 110000);
  assert.equal(res.json.reservation.cancellation_fee, 30000);
  assert.equal(res.json.reservation.manual_discount_amount, 20000);
});

test("kupon ve manuel indirim birlikte: yolcu çıkarmada kupon yüzdesi yeniden, manuel indirim aynen", async (t) => {
  const { call, book, store } = await fixture(t),
    r = await book([1, 2]);
  // Yüzde 10 kuponlu kayıt (kupon tur bedeline uygulanır).
  await store.db.update(
    "reservations",
    { _id: r.id },
    {
      discount_amount: 20000,
      discount_percent: 10,
      total: 180000,
      deposit: depositFor(180000),
    },
  );
  const got = (await call(dc(r), { amount: 30000, reason: REASON })).json
    .reservation;
  assert.equal(got.total, 150000);
  assert.equal(got.discount_amount, 20000);
  assert.equal(got.manual_discount_amount, 30000);
  const res = await call(rp(r, "remove-passengers"), { seats: [2] });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  // Kalan tur bedeli 100000 − %10 kupon 10000 − manuel 30000.
  assert.equal(res.json.reservation.total, 60000);
  assert.equal(res.json.reservation.discount_amount, 10000);
  assert.equal(res.json.reservation.manual_discount_amount, 30000);
  const lookup = await call("/reservations/lookup", {
    reference: r.reference,
    email: "ayse@example.com",
  });
  assert.equal(lookup.json.discount_amount, 10000);
  assert.equal(lookup.json.manual_discount_amount, 30000);
});
