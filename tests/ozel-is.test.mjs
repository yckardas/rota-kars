// Panelden açılan özel iş (özel transfer, kiralık araç, diğer): serbest alanlı ve serbest
// fiyatlı, turdan bağımsız kayıt. Seferi ve koltuğu yoktur (online transfer gibi).
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../server/app.mjs";
import { openStore } from "../server/store.mjs";
import { serviceFor } from "../server/legal.mjs";
import {
  renderMail,
  ticketPdfFile,
  ticketQrPng,
} from "../server/mail-template.mjs";
import { publicTicketPdf } from "../server/advanced-api.mjs";
import { inflateSync } from "node:zlib";
import {
  CUSTOM_CANCELLATION,
  CUSTOM_JOB_TYPES,
  CUSTOM_LEGAL_VERSION,
  createCustomJobs,
  customInfo,
  customJobChanges,
  customJobDetailLines,
  customJobSchema,
  customJobTitle,
  isService,
} from "../server/custom-job.mjs";

const HOUR = 3600000;
// 2026-11-27 12:00 İstanbul (UTC+3).
const START = Date.UTC(2026, 10, 27, 9);
const ymd = (ms) => new Date(ms + 3 * HOUR).toISOString().slice(0, 10);
const hm = (ms) => new Date(ms + 3 * HOUR).toISOString().slice(11, 16);
const OWNER = {
  email: "sahip@rotakars.test",
  password: "sahip-parolasi-2026",
};

async function fixture(t, { owner = true, envExtra = {} } = {}) {
  let now = START;
  const env = {
    ADMIN_PASSWORD: "ilk-kurulum-parolasi",
    SITE_URL: "https://rotakarsturizm.com",
    PAYMENT_PROVIDER: "test",
    AGENCY_EMAIL: "ekip@example.com",
    ...envExtra,
  };
  const store = await openStore(":memory:", { clock: () => now, env });
  const app = createApp(store, {
    env,
    reviewsService: {
      get: async () => ({ status: "not_configured", reviews: [] }),
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await store.db.close();
  });
  const root = `http://127.0.0.1:${server.address().port}`;
  let cookie = "";
  const call = async (path, body) => {
    const r = await fetch(root + "/api" + path, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "Content-Type": "application/json",
        "X-Rota-Client": "web",
        ...(cookie ? { Cookie: cookie } : {}),
      },
    });
    const setCookie = r.headers.get("set-cookie");
    if (setCookie && ["/admin/login", "/admin/users"].includes(path))
      cookie = setCookie.split(";")[0];
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  // Ortak parola yalnız ilk sahibi kurar; panel rezervasyonu kişisel hesap ister.
  assert.equal(
    (await call("/admin/login", { password: "ilk-kurulum-parolasi" })).status,
    200,
  );
  if (owner)
    assert.equal(
      (await call("/admin/users", { ...OWNER, name: "Sahip", role: "owner" }))
        .status,
      201,
    );
  // Yönetici oturumu saat ileri alınınca düşer; testler gerektiğinde yeniden girer.
  const login = async () =>
    assert.equal((await call("/admin/login", OWNER)).status, 200);
  const outbox = () => store.db.find("notification_outbox", {});
  return {
    store,
    call,
    login,
    outbox,
    root,
    now: () => now,
    tick: (n) => (now += n),
  };
}

const at = (now, hours) => ({
  date: ymd(now + hours * HOUR),
  time: hm(now + hours * HOUR),
});
const job = (now, over = {}) => ({
  type: "private_transfer",
  title: "Havalimanı → Ani Ören Yeri, bekleme dahil",
  startDate: at(now, 72).date,
  startTime: at(now, 72).time,
  pickup: "Kars Harakani Havalimanı",
  destination: "Ani Ören Yeri",
  pax: 3,
  vehicle: "VIP Vito, şoförlü",
  amount: 350000,
  paymentMode: "full",
  name: "Ayşe Yılmaz",
  phone: "05551112233",
  email: "ayse@example.com",
  notes: "Tabelayla karşılanacak",
  customerNote: "Şoförümüz sizi çıkış kapısında karşılar.",
  ...over,
});
const create = async (call, body) => {
  const r = await call("/admin/custom-jobs", body);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
};

test("yardımcılar: başlık, ayrıntı satırları, sefersiz kayıt bilgisi", () => {
  assert.deepEqual(CUSTOM_JOB_TYPES, {
    private_transfer: "Özel transfer",
    vehicle_rental: "Kiralık araç",
    other: "Diğer",
  });
  const r = {
    kind: "custom",
    pax: 3,
    service_date: "2026-11-30",
    service_time: "12:00",
    customer_note: "Çıkış kapısında",
    custom_job: {
      type: "vehicle_rental",
      title: "Şoförlü araç, 3 gün",
      pickup: "Kars Otel",
      destination: "Sarıkamış",
      vehicle: "VIP Vito",
      endDate: "2026-12-02",
      endTime: "18:00",
    },
  };
  assert.equal(customJobTitle(r), "Kiralık araç · Şoförlü araç, 3 gün");
  assert.equal(customJobTitle(r, "en"), "Vehicle rental · Şoförlü araç, 3 gün");
  assert.deepEqual(customJobDetailLines(r), [
    "30.11.2026 12:00 – 02.12.2026 18:00",
    "Kars Otel → Sarıkamış",
    "3 kişi · VIP Vito",
    "Not: Çıkış kapısında",
  ]);
  assert.deepEqual(customJobDetailLines(r, "en"), [
    "30.11.2026 12:00 – 02.12.2026 18:00",
    "Kars Otel → Sarıkamış",
    "3 passengers · VIP Vito",
    "Note: Çıkış kapısında",
  ]);
  // Varış, araç, bitiş ve not isteğe bağlıdır.
  assert.deepEqual(
    customJobDetailLines({
      ...r,
      pax: 1,
      customer_note: "",
      custom_job: { type: "other", title: "Rehber", pickup: "Kars Garı" },
    }),
    ["30.11.2026 12:00", "Kars Garı", "1 kişi"],
  );
  assert.deepEqual(customInfo(r), {
    vehicle: null,
    date: "2026-11-30",
    tourId: "custom",
    tourName: "Kiralık araç · Şoförlü araç, 3 gün",
    start_time: "12:00",
    pickup: "Kars Otel",
    guide_name: null,
    guide_phone: null,
  });
  assert.equal(isService({ kind: "custom" }), true);
  assert.equal(isService({ kind: "transfer" }), true);
  assert.equal(isService({ departure_id: "x" }), false);
  assert.equal(isService(null), false);
  // Özel işin tur sözleşmesi yoktur ("custom" adresli bir tur olsa da ona düşülmez).
  assert.equal(serviceFor({ kind: "custom", tourId: "custom" }), undefined);
  // Bitiş başlangıçtan önce olamaz; alanlar sınırlı.
  const base = job(START);
  assert.equal(customJobSchema().safeParse(base).success, true);
  const early = customJobSchema().safeParse({
    ...base,
    endDate: base.startDate,
    endTime: "08:00",
  });
  assert.equal(early.success, false);
  assert.equal(
    early.error.issues[0].message,
    "Bitiş, başlangıçtan sonra olmalı.",
  );
  assert.equal(
    customJobSchema().safeParse({ ...base, endDate: "", endTime: "" }).success,
    true,
    "boş bitiş alanı bitiş yok sayılır",
  );
  for (const bad of [
    { title: "ab" },
    { pax: 0 },
    { pax: 61 },
    { amount: 0 },
    { amount: 1.5 },
    { type: "hotel" },
    { paymentMode: "card" },
    { startDate: "2026-02-30" },
    { startTime: "25:00" },
    { email: "x" },
  ])
    assert.equal(
      customJobSchema().safeParse({ ...base, ...bad }).success,
      false,
      JSON.stringify(bad),
    );
});

test("açma: tam ödemeli özel transfer kayda, e-postaya ve panel listesine düşer", async (t) => {
  const { call, store, outbox, now } = await fixture(t);
  const body = job(now());
  const created = await create(call, body);
  assert.equal(created.kind, "custom");
  assert.equal(created.status, "pending_agency");
  assert.equal(created.total, 350000);
  assert.equal(created.subtotal, 350000);
  assert.equal(created.deposit, 350000);
  assert.equal(created.transfer_amount, 0);
  assert.equal(created.discount_amount, 0);
  assert.equal(created.payment_mode, "full");
  assert.equal(created.departure_id, null);
  assert.deepEqual(created.seats, []);
  assert.deepEqual(created.passengers, ["Ayşe Yılmaz"]);
  assert.equal(created.pax, 3);
  assert.equal(created.source, "agency");
  assert.ok(created.created_by);
  assert.ok(created.ticket_token);
  assert.equal(
    created.tourName,
    "Özel transfer · Havalimanı → Ani Ören Yeri, bekleme dahil",
  );
  assert.equal(created.date, body.startDate);
  assert.equal(created.start_time, body.startTime);
  assert.equal(created.pickup, "Kars Harakani Havalimanı");
  assert.equal(created.customer_note, body.customerNote);
  assert.deepEqual(created.custom_job, {
    type: "private_transfer",
    title: body.title,
    pickup: body.pickup,
    destination: body.destination,
    vehicle: body.vehicle,
    endDate: null,
    endTime: null,
    reminderDays: 3,
    externalCost: 0,
    externalCompany: "",
    externalPaid: null,
  });
  // Özel iş koltuk tutmaz: 24 saat kuralına girmez, başlangıç anında düşer.
  assert.equal(created.expires_at, now() + 72 * HOUR);
  // Müşteriye özel işe uygun e-posta (transfer/tur metni değil); ekip bildirimi yok.
  const raw = await store.db.one("reservations", {
    reference: created.reference,
  });
  assert.match(raw.customer_note, /^enc:v1:/, "müşteri notu şifreli saklanır");
  const mails = await outbox();
  const mail = mails.find(
    (m) => m.id && m.kind === "reservation_created" && m.recipient,
  );
  assert.equal(mail.recipient, "ayse@example.com");
  assert.match(mail.body, /Özel transfer · Havalimanı → Ani Ören Yeri/);
  assert.match(mail.body, /Kars Harakani Havalimanı → Ani Ören Yeri/);
  assert.match(mail.body, /3 kişi · VIP Vito, şoförlü/);
  assert.match(mail.body, /Not: Şoförümüz sizi çıkış kapısında karşılar\./);
  assert.doesNotMatch(mail.body, /Koltuk|Buluşma|transfer pre-booking|English/);
  assert.equal(mail.ticket.kind, "custom");
  assert.deepEqual(mail.ticket.seats, []);
  assert.equal(mail.ticket.transfer, null);
  assert.ok(mail.ticket.customLines.some((l) => /3 kişi/.test(l)));
  assert.equal(
    mails.filter((m) => m.kind.startsWith("agency_")).length,
    0,
    "acente kendi açtığı iş için bildirim almaz",
  );
  // İngilizce müşteriye Türkçenin altında İngilizce bölüm.
  const en = await create(
    call,
    job(now(), { email: "john@example.com", lang: "en" }),
  );
  const enMail = (await outbox()).find(
    (m) =>
      m.kind === "reservation_created" && m.recipient === "john@example.com",
  );
  assert.match(enMail.body, /— English —/);
  assert.match(enMail.body, /Private transfer · Havalimanı/);
  assert.match(enMail.body, /3 passengers · VIP Vito/);
  assert.ok(enMail.ticket.english.length);
  // Acentenin müşteriye notu İngilizce bölümde de acentenin notu olarak yazılır.
  assert.ok(
    enMail.ticket.english.includes(
      "Note from the agency: Şoförümüz sizi çıkış kapısında karşılar.",
    ),
  );
  assert.match(
    enMail.body,
    /Note from the agency: Şoförümüz sizi çıkış kapısında karşılar\./,
  );
  assert.doesNotMatch(enMail.body, /\nNote: /);
  // Panel: "Özel iş" filtresi ve tarih aralığı özel işi bulur; transfer filtresi bulmaz.
  const list = (await call("/admin/reservations?flag=custom")).json;
  assert.deepEqual(
    list.map((x) => x.reference).sort(),
    [created.reference, en.reference].sort(),
  );
  assert.deepEqual((await call("/admin/reservations?flag=transfer")).json, []);
  const byDate = (
    await call(
      `/admin/reservations?from=${body.startDate}&to=${body.startDate}`,
    )
  ).json;
  assert.ok(byDate.some((x) => x.reference === created.reference));
  const otherDay = (
    await call(`/admin/reservations?date=${ymd(now() + 24 * HOUR)}`)
  ).json;
  assert.equal(otherDay.length, 0);
  // Bilet sayfası: özel iş türü, kişi; müşteri notu ve kişisel veri yok.
  const ticket = (await call("/tickets/" + created.ticket_token)).json;
  assert.equal(ticket.kind, "custom");
  assert.equal(ticket.pax, 3);
  assert.equal(ticket.valid, false);
  assert.ok(ticket.customLines.some((l) => /Ani Ören Yeri/.test(l)));
  assert.ok(ticket.customLinesEn.some((l) => /3 passengers/.test(l)));
  assert.match(ticket.tourName, /^Özel transfer · /);
  assert.equal(ticket.pickup, "Kars Harakani Havalimanı");
  assert.doesNotMatch(
    JSON.stringify(ticket),
    /çıkış kapısında|ayse@example\.com|05551112233/,
  );
});

test("araçta ödeme: kapora yok; confirm ile hemen onaylanır, tek e-posta onaydır", async (t) => {
  const { call, outbox, now } = await fixture(t);
  const created = await create(
    call,
    job(now(), { paymentMode: "on_tour", confirm: true }),
  );
  assert.equal(created.deposit, 0);
  assert.equal(created.payment_mode, "on_tour");
  assert.equal(created.status, "confirmed");
  assert.equal(created.balance_due, 350000);
  // Seferi olmayan özel işte tur sözleşmesi kurulmaz.
  assert.equal(created.contract_text, undefined);
  const mails = await outbox();
  assert.equal(mails.filter((m) => m.kind === "reservation_created").length, 0);
  const confirmed = mails.find((m) => m.kind === "reservation_confirmed");
  assert.equal(confirmed.recipient, "ayse@example.com");
  assert.equal(confirmed.ticket.kind, "custom");
  assert.equal(confirmed.documents, null);
  // Tahsilatla açıp onaylama ve kapora kuralı (panel rezervasyonu gibi).
  const paid = await create(
    call,
    job(now(), {
      email: "",
      payment: { amount: 350000, method: "cash" },
      confirm: true,
    }),
  );
  assert.equal(paid.status, "confirmed");
  assert.equal(paid.net_paid, 350000);
  assert.equal(paid.ledger[0].external_reference, "PANEL-" + paid.reference);
  const short = await call(
    "/admin/custom-jobs",
    job(now(), { paymentMode: "deposit", confirm: true }),
  );
  assert.equal(short.status, 409);
  const over = await call(
    "/admin/custom-jobs",
    job(now(), { payment: { amount: 350001, method: "cash" } }),
  );
  assert.equal(over.status, 400);
  const deposit = await create(
    call,
    job(now(), {
      paymentMode: "deposit",
      payment: { amount: 50000, method: "pos" },
      confirm: true,
      belowDeposit: true,
    }),
  );
  assert.equal(deposit.deposit, 105000);
  assert.equal(deposit.status, "confirmed");
  assert.equal(
    (await call("/admin/reservations?flag=custom")).json.length,
    3,
    "reddedilen denemeler yarım kayıt bırakmaz",
  );
});

test("e-postasız özel iş: kayıt açılır, müşteriye e-posta gitmez, ödeme bağlantısı alınır", async (t) => {
  const { call, outbox, now } = await fixture(t);
  const created = await create(call, job(now(), { email: "" }));
  assert.equal(created.email, "");
  const withoutEmail = job(now());
  delete withoutEmail.email;
  const noField = await create(call, withoutEmail);
  assert.equal(noField.email, "");
  const mails = await outbox();
  assert.deepEqual(
    mails.filter((m) => m.recipient !== "ekip@example.com"),
    [],
    "kuyrukta müşteri e-postası yok",
  );
  const link = await call(
    `/admin/reservations/${created.reference}/payment-link`,
    {},
  );
  assert.equal(link.status, 200, JSON.stringify(link.json));
  assert.match(link.json.url, /\/odeme\/bakiye\/[a-f0-9]{48}$/);
  assert.equal(link.json.amount, 350000);
  const send = await call(
    `/admin/reservations/${created.reference}/payment-link`,
    { send: "email" },
  );
  assert.equal(send.status, 409);
});

test("kendiliğinden düşme: 24 saatte değil, başlangıç anında", async (t) => {
  const { call, store, login, now, tick } = await fixture(t);
  const created = await create(call, job(now()));
  tick(25 * HOUR);
  await store.cleanup({ force: true });
  assert.equal(
    (await store.workflow.get(created.reference)).status,
    "pending_agency",
  );
  tick(46 * HOUR);
  assert.equal(
    (await store.workflow.get(created.reference)).status,
    "pending_agency",
    "başlangıçtan bir saat önce hâlâ açık",
  );
  // Başlangıç anı (72. saat) gelince düşer.
  tick(HOUR);
  await store.cleanup({ force: true });
  assert.equal((await store.workflow.get(created.reference)).status, "expired");
  // Süresi dolan özel iş düzenlenemez.
  await login();
  const edit = await call(
    `/admin/custom-jobs/${created.reference}`,
    job(now(), { amount: 400000 }),
  );
  assert.equal(edit.status, 409);
});

test("geçmiş başlangıç ve başlangıçtan önceki bitiş reddedilir; ortak parola açamaz", async (t) => {
  const { call, now } = await fixture(t);
  const past = await call(
    "/admin/custom-jobs",
    job(now(), {
      startDate: at(now(), -1).date,
      startTime: at(now(), -1).time,
    }),
  );
  assert.equal(past.status, 400);
  assert.equal(past.json.message, "Geçmiş bir tarih veya saat seçilemez.");
  const end = await call(
    "/admin/custom-jobs",
    job(now(), { endDate: at(now(), 48).date, endTime: at(now(), 48).time }),
  );
  assert.equal(end.status, 400);
  assert.equal(end.json.message, "Bitiş, başlangıçtan sonra olmalı.");
  const rental = await create(
    call,
    job(now(), {
      type: "vehicle_rental",
      title: "Şoförlü araç, 3 gün",
      endDate: at(now(), 120).date,
      endTime: "18:00",
    }),
  );
  assert.equal(rental.custom_job.endDate, at(now(), 120).date);
  assert.equal(rental.custom_job.endTime, "18:00");
  assert.equal(rental.tourName, "Kiralık araç · Şoförlü araç, 3 gün");
  const boot = await fixture(t, { owner: false });
  const denied = await boot.call("/admin/custom-jobs", job(boot.now()));
  assert.equal(denied.status, 403);
});

test("düzenleme: tutar, kapora, başlangıç; tutar düşerse fazla tahsilat iade edilebilir", async (t) => {
  const { call, store, now } = await fixture(t);
  const created = await create(
    call,
    job(now(), { payment: { amount: 350000, method: "cash" }, confirm: true }),
  );
  const edit = (over) =>
    call(`/admin/custom-jobs/${created.reference}`, job(now(), over));
  const up = await edit({ amount: 400000, vehicle: "Sprinter" });
  assert.equal(up.status, 200, JSON.stringify(up.json));
  assert.equal(up.json.reservation.total, 400000);
  assert.equal(up.json.reservation.subtotal, 400000);
  assert.equal(up.json.reservation.deposit, 400000);
  assert.equal(up.json.reservation.balance_due, 50000);
  assert.equal(up.json.reservation.status, "confirmed");
  assert.equal(up.json.reservation.custom_job.vehicle, "Sprinter");
  assert.equal(up.json.refundable, 0);
  assert.equal(up.json.refund, null);
  // Tutar düşürülebilir (ekstra kalemdeki kural): tahsilatı aşan kısım iade edilebilir.
  const down = await edit({ amount: 300000 });
  assert.equal(down.status, 200, JSON.stringify(down.json));
  assert.equal(down.json.reservation.total, 300000);
  assert.equal(down.json.reservation.deposit, 300000);
  assert.equal(down.json.reservation.balance_due, 0);
  assert.equal(down.json.refundable, 50000);
  // İade, yazmadan önce hesaplanan sınırla: aşan iade hiçbir şey yazılmadan reddedilir.
  const tooMuch = await edit({
    amount: 300000,
    vehicle: "Minibüs",
    refund: { amount: 50001, method: "cash" },
  });
  assert.equal(tooMuch.status, 409);
  assert.equal(
    tooMuch.json.message,
    "İade tutarı iade edilebilir tutarı aşamaz.",
  );
  assert.equal(
    (await store.workflow.get(created.reference)).custom_job.vehicle,
    "VIP Vito, şoförlü",
    "reddedilen düzenleme yazılmaz",
  );
  const refunded = await edit({
    amount: 300000,
    refund: { amount: 50000, method: "cash", note: "ofiste" },
  });
  assert.equal(refunded.status, 200, JSON.stringify(refunded.json));
  assert.equal(refunded.json.refundable, 0);
  assert.equal(refunded.json.refund.status, "succeeded");
  assert.equal(refunded.json.reservation.net_paid, 300000);
  const r = await store.workflow.get(created.reference);
  assert.deepEqual(
    r.ledger
      .filter((p) => p.kind === "refund")
      .map((p) => [p.amount, p.method]),
    [[50000, "cash"]],
  );
  const audit = (await call(`/admin/reservations/${created.reference}/audit`))
    .json;
  const entries = audit.filter((a) => a.event === "custom_job_updated");
  assert.deepEqual(
    // Aynı saatteki kayıtların sırası kimliğe göredir; küme olarak karşılaştırılır.
    entries.map((a) => [a.details.totalBefore, a.details.totalAfter]).sort(),
    [
      [300000, 300000],
      [350000, 400000],
      [400000, 300000],
    ],
  );
  // Onaysız ve ödenmemiş işte yeni başlangıç düşme anı olur; kapora kuralı uygulanır.
  // Gövdede dil yoksa kayıttaki dil korunur.
  const pending = await create(call, job(now(), { email: "", lang: "en" }));
  const moved = await call(
    `/admin/custom-jobs/${pending.reference}`,
    job(now(), {
      email: "",
      paymentMode: "deposit",
      startDate: at(now(), 96).date,
      startTime: at(now(), 96).time,
    }),
  );
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  assert.equal(moved.json.reservation.expires_at, now() + 96 * HOUR);
  assert.equal(moved.json.reservation.deposit, 105000);
  assert.equal(moved.json.reservation.date, at(now(), 96).date);
  assert.equal(moved.json.reservation.lang, "en");
  const past = await call(
    `/admin/custom-jobs/${pending.reference}`,
    job(now(), {
      startDate: at(now(), -2).date,
      startTime: at(now(), -2).time,
    }),
  );
  assert.equal(past.status, 400);
  // Tur rezervasyonu özel iş ucuyla düzenlenemez.
  const d = (await store.listDepartures("ani-cildir"))[0];
  const h = await store.hold(d.id, [5]);
  const tour = await store.reserve({
    holdToken: h.token,
    name: "Tur Yolcu",
    email: "tur@example.com",
    phone: "05550000000",
    passengers: ["Tur Yolcu"],
    paymentMode: "deposit",
  });
  assert.equal(
    (await call(`/admin/custom-jobs/${tour.reference}`, job(now()))).status,
    409,
  );
});

test("yolcu ekleme/çıkarma, sefer taşıma, yolcu listesi ve ekstra kalem özel işte yok", async (t) => {
  const { call, now } = await fixture(t);
  const { reference } = await create(call, job(now()));
  const base = `/admin/reservations/${reference}`;
  const add = await call(base + "/add-passengers", {
    seats: [1],
    passengers: ["Can Yılmaz"],
  });
  assert.equal(add.status, 409);
  assert.match(add.json.message, /Özel işe yolcu eklenemez/);
  assert.equal(
    (await call(base + "/addition-quote", { seats: [1] })).status,
    409,
  );
  const removal = await call(base + "/removal-quote?seats=1");
  assert.equal(removal.status, 409);
  assert.match(removal.json.message, /Özel işte yolcu çıkarılamaz/);
  const move = await call(base + "/move", { departureId: "ani-x", seats: [1] });
  assert.equal(move.status, 409);
  assert.match(move.json.message, /Özel iş sefere taşınamaz/);
  const names = await call(base + "/passengers", { names: ["Can Yılmaz"] });
  assert.equal(names.status, 409);
  assert.match(names.json.message, /Özel işte yolcu listesi tutulmaz/);
  const extra = await call(base + "/extras", {
    extra: { type: "other", label: "Rehber", amount: 50000 },
  });
  assert.equal(extra.status, 409);
});

test("iptal: acente karar verir; müşteri talebi otomatik iade ve iptal yapmaz", async (t) => {
  const { call, store, outbox, now } = await fixture(t);
  const created = await create(
    call,
    job(now(), { payment: { amount: 350000, method: "cash" }, confirm: true }),
  );
  const creds = { reference: created.reference, email: "ayse@example.com" };
  const lookup = await call("/reservations/lookup", creds);
  assert.equal(lookup.status, 200);
  // Acentenin iç notu müşteriye dönmez; müşteriye görünen not döner.
  assert.equal(lookup.json.notes, undefined);
  assert.equal(lookup.json.customer_note, job(now()).customerNote);
  assert.equal(created.notes, "Tabelayla karşılanacak", "panel iç notu görür");
  assert.deepEqual(lookup.json.cancellation_quote, {
    net_paid: 350000,
    refund: 350000,
    retained: 0,
    late: false,
    free_until: null,
    refund_days: 14,
    agency_decides: true,
  });
  const quote = (
    await call(`/admin/reservations/${created.reference}/cancel-quote`)
  ).json;
  assert.equal(quote.customer.refund, quote.agency.refund);
  assert.equal(quote.customer.refund, 350000);
  assert.equal(quote.customer.retained, 0);
  // Ödenmiş özel işte müşteri yalnız talep gönderir.
  const requested = await call("/reservations/cancel", creds);
  assert.equal(requested.status, 200, JSON.stringify(requested.json));
  assert.equal(requested.json.status, "confirmed");
  assert.ok(requested.json.cancellation_requested_at);
  assert.equal(requested.json.cancellation_quote.agency_decides, true);
  const r = await store.workflow.get(created.reference);
  assert.equal(r.status, "confirmed");
  assert.equal(r.net_paid, 350000);
  assert.equal(r.refunded_total, 0);
  const alert = (await outbox()).find(
    (m) => m.kind === "agency_cancellation_requested",
  );
  assert.match(alert.subject, /Müşteri iptal talep etti/);
  assert.match(alert.body, /Kars Harakani Havalimanı → Ani Ören Yeri/);
  assert.match(alert.body, /3 kişi · VIP Vito/);
  assert.doesNotMatch(alert.body, /Koltuk|Adres:/);
  // Ödenmemiş bekleyen özel işi de müşteri iptal edemez; yalnız talep gönderir.
  const unpaid = await create(call, job(now(), { email: "can@example.com" }));
  const unpaidRequest = await call("/reservations/cancel", {
    reference: unpaid.reference,
    email: "can@example.com",
  });
  assert.equal(unpaidRequest.status, 200, JSON.stringify(unpaidRequest.json));
  assert.equal(unpaidRequest.json.status, "pending_agency");
  assert.ok(unpaidRequest.json.cancellation_requested_at);
  const unpaidAlert = (await outbox()).find(
    (m) =>
      m.kind === "agency_cancellation_requested" &&
      m.body.includes(unpaid.reference),
  );
  assert.match(unpaidAlert.subject, /Müşteri iptal talep etti/);
  // Acente iptal eder ve iade tutarını kendisi belirler.
  const cancelled = await call(
    `/admin/reservations/${created.reference}/cancel`,
    { reason: "customer_gave_up", note: "Test iptali", refund: { amount: 200000, method: "cash" } },
  );
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.json));
  assert.equal(cancelled.json.reservation.status, "cancelled");
  assert.equal(cancelled.json.reservation.net_paid, 150000);
  const mail = (await outbox()).find((m) => m.kind === "reservation_cancelled");
  assert.match(mail.body, /Özel transfer · Havalimanı/);
  assert.match(mail.body, /iadeniz acente tarafından yapıldı/);
  assert.doesNotMatch(mail.body, /Koltuk|English/);
});

test("talepten açılan özel iş talebe not düşer ve talebi kapatır", async (t) => {
  const { call, store, now } = await fixture(t);
  await store.request("vehicle", {
    kind: "vehicle",
    name: "Ali Veli",
    email: "ali@example.com",
    phone: "05554443322",
    checkIn: at(now(), 72).date,
    guests: 3,
    notes: "Şoförlü araç",
  });
  const [request] = await store.db.find("requests", {});
  const unknown = await call(
    "/admin/custom-jobs",
    job(now(), { requestId: "00000000-0000-4000-8000-000000000000" }),
  );
  assert.equal(unknown.status, 404);
  assert.equal(await store.db.count("reservations", {}), 0);
  const created = await create(
    call,
    job(now(), { requestId: request.id, type: "vehicle_rental" }),
  );
  const after = await store.db.one("requests", { _id: request.id });
  assert.equal(after.status, "won");
  assert.ok(
    after.notes.some((n) => n.text === `Özel iş açıldı: ${created.reference}`),
  );
  assert.ok(after.notes.some((n) => n.by === "Sahip"));
});

test("KVKK: silmede özel işin serbest metinleri anonimleşir, müşteri notu bir yılda silinir", async (t) => {
  const { call, store, now, tick } = await fixture(t);
  const erased = await create(
    call,
    job(now(), {
      email: "gizli@example.com",
      title: "Ayşe Hanım'ı Faikbey Cad. 12'den al",
      pickup: "Faikbey Cad. No 12, Kars",
      destination: "Yazlık ev, Sarıkamış",
    }),
  );
  // md. 11 dökümü özel işin alanlarını içerir (silmeden önce).
  const dump = await store.privacy.exportByEmail("gizli@example.com");
  assert.deepEqual(dump.reservations[0].customJob, {
    type: "private_transfer",
    title: "Ayşe Hanım'ı Faikbey Cad. 12'den al",
    pickup: "Faikbey Cad. No 12, Kars",
    destination: "Yazlık ev, Sarıkamış",
    vehicle: "VIP Vito, şoförlü",
    startDate: erased.date,
    startTime: erased.start_time,
    endDate: null,
    endTime: null,
  });
  assert.equal("extras" in dump.reservations[0], false);
  await call(`/admin/reservations/${erased.reference}/cancel`, { reason: "customer_gave_up", note: "Test iptali" });
  const result = await store.privacy.eraseByEmail("gizli@example.com");
  assert.equal(result.anonymized, 1);
  const anon = await store.db.one("reservations", {
    reference: erased.reference,
  });
  assert.equal(anon.name, "Anonim");
  assert.equal(anon.notes, "");
  assert.equal(anon.customer_note, "");
  assert.equal(anon.custom_job.title, "Anonim");
  assert.equal(anon.custom_job.pickup, "Anonim");
  assert.equal(anon.custom_job.destination, "Anonim");
  assert.equal(anon.custom_job.type, "private_transfer", "tür ve araç kalır");
  assert.equal(anon.custom_job.vehicle, "VIP Vito, şoförlü");
  assert.doesNotMatch(JSON.stringify(anon), /Faikbey|Yazlık|Tabelayla/);
  // Tahsilatlı (saklanan) özel işte müşteri notu hizmet tarihinden bir yıl sonra silinir.
  const kept = await create(
    call,
    job(now(), {
      email: "kalan@example.com",
      payment: { amount: 350000, method: "cash" },
      confirm: true,
    }),
  );
  await store.privacy.runRetention();
  assert.notEqual(
    (await store.db.one("reservations", { reference: kept.reference }))
      .customer_note,
    "",
    "bir yıl dolmadan silinmez",
  );
  tick(72 * HOUR + 366 * 24 * HOUR);
  const purge = await store.privacy.runRetention();
  assert.ok(purge.passengerIdsPurged >= 1);
  const purged = await store.db.one("reservations", {
    reference: kept.reference,
  });
  assert.equal(purged.customer_note, "");
  assert.ok(purged.ids_purged_at);
  assert.equal(purged.name, "Ayşe Yılmaz", "tahsilatlı kayıt saklanır");
});

// Replica set'te işlem kendiliğinden geri alınır; telafi silmesi tek düğümde
// (MONGODB_TEST_STANDALONE=1, Railway) sınanır.
test("açma yarıda kalırsa kayıt, tahsilat ve denetim kaydı telafi edilerek silinir", async (t) => {
  const { store, now } = await fixture(t);
  await store.request("vehicle", {
    kind: "vehicle",
    name: "Ali Veli",
    email: "ali@example.com",
    phone: "05554443322",
    checkIn: at(now(), 72).date,
    guests: 3,
  });
  const [request] = await store.db.find("requests", {});
  const jobs = createCustomJobs(store.db, {
    clock: now,
    tx: (fn) => store.db.transaction(fn),
    cleanup: store.cleanup,
    workflow: store.workflow,
    updateRequest: async () => {
      throw new Error("talep yazılamadı");
    },
  });
  await assert.rejects(
    jobs.create(
      job(now(), {
        requestId: request.id,
        payment: { amount: 350000, method: "cash" },
        confirm: true,
      }),
      { id: "ops-1", name: "Operasyon" },
    ),
    /talep yazılamadı/,
  );
  assert.equal(await store.db.count("reservations", {}), 0);
  assert.equal(await store.db.count("payment_ledger", {}), 0);
  assert.equal(await store.db.count("reservation_audit", {}), 0);
});

test("finans: özel işler 'Özel iş' satırında", async (t) => {
  const { call, now } = await fixture(t);
  await create(
    call,
    job(now(), { payment: { amount: 100000, method: "cash" } }),
  );
  const day = at(now(), 72).date;
  const f = await call(`/admin/finance?from=${day}&to=${day}`);
  assert.equal(f.status, 200, JSON.stringify(f.json));
  const row = f.json.byTour.find((x) => x.tourId === "custom");
  assert.equal(row.tourName, "Özel iş");
  assert.equal(row.revenue, 350000);
  assert.equal(row.collected, 100000);
  assert.equal(row.guests, 3);
  assert.equal(f.json.expected.rows[0].tourName, "Özel iş");
  const month = (await call(`/admin/reports/month?month=${day.slice(0, 7)}`))
    .json;
  assert.equal(
    month.byTour.find((x) => x.tourId === "custom").tourName,
    "Özel iş",
  );
  assert.match(month.reservations[0].tourName, /^Özel transfer · /);
});

// Ödeme ekranı: özel işte tur sözleşmesi / tur iptal koşulları değil, hizmet özeti ve acentenin
// belirlediği iptal cümlesi onaylanır.
const sessionFor = async (call, reference) => {
  const link = await call(`/admin/reservations/${reference}/payment-link`, {});
  assert.equal(link.status, 200, JSON.stringify(link.json));
  const start = await call("/payments/start-ticket", {
    token: link.json.url.split("/").pop(),
  });
  assert.equal(start.status, 200, JSON.stringify(start.json));
  const id = start.json.redirectUrl.split("/").pop();
  return { id, session: (await call("/payments/sessions/" + id)).json };
};

test("ödeme ekranı: özel işte hizmet özeti ve iptal cümlesi onaylanır, tur metni yoktur", async (t) => {
  const { call, store, now } = await fixture(t);
  const body = job(now(), { endDate: at(now(), 74).date, endTime: "18:30" });
  const created = await create(call, body);
  const { id, session } = await sessionFor(call, created.reference);
  assert.equal(session.summary.kind, "custom");
  assert.equal(session.summary.pickup, body.pickup);
  assert.equal(session.documents.kind, "custom");
  assert.equal(session.documents.version, CUSTOM_LEGAL_VERSION);
  assert.deepEqual(session.documents.cancellation, CUSTOM_CANCELLATION);
  assert.equal(session.documents.preInfo, undefined);
  assert.equal(session.documents.contract, undefined);
  assert.deepEqual(session.documents.summary, [
    "Özel transfer · " + body.title,
    ...customJobDetailLines(created, "tr", { note: false }),
    "Toplam: 3.500,00 TL",
    "Bu ödeme: 3.500,00 TL",
  ]);
  assert.match(
    session.documents.summary.join("\n"),
    /Kars Harakani Havalimanı → Ani Ören Yeri/,
  );
  assert.doesNotMatch(
    JSON.stringify(session.documents),
    /TUR HİZMET|bilgilendirme/,
  );
  // Onay: tur sözleşmesi alanı yazılmaz, sürüm özel işin sürümüdür.
  assert.equal(
    (await call(`/payments/consent/${id}`, { terms: true })).status,
    200,
  );
  const row = await store.db.one("payment_sessions", { _id: id });
  assert.equal(row.consents.version, "custom-2026-12-08");
  assert.equal(row.consents.service_contract, undefined);
  assert.ok(row.consents.cancellation_terms);
  // Test sağlayıcısıyla ödeme kaydı onaylar.
  const paid = await call(`/payments/test/${id}/result`, { result: "paid" });
  assert.equal(paid.json.status, "paid");
  assert.equal(
    (await store.workflow.get(created.reference)).status,
    "confirmed",
  );
  // Kaporalı özel işte "Toplam" iş bedeli, "Bu ödeme" yalnız kaporadır.
  const half = await create(call, job(now(), { paymentMode: "deposit" }));
  const d = await sessionFor(call, half.reference);
  assert.deepEqual(d.session.documents.summary.slice(-2), [
    "Toplam: 3.500,00 TL",
    "Bu ödeme: 1.050,00 TL",
  ]);
});

test("ödeme ekranı: özel işte onaysız kart adımı özel mesajla reddedilir", async (t) => {
  const { call, store, now } = await fixture(t, {
    envExtra: { PAYMENT_PROVIDER: "vakifbank", VAKIFBANK_ENV: "simulator" },
  });
  const created = await create(call, job(now()));
  const { id } = await sessionFor(call, created.reference);
  const card = await call(`/payments/card/${id}`, {
    holder: "A B",
    pan: "4111111111111111",
    expiry: "12/30",
    cvv: "123",
  });
  assert.equal(card.status, 409);
  assert.equal(
    card.json.message,
    "Ödemeden önce hizmet özeti ve iptal koşulu onay kutusunu işaretleyin.",
  );
  assert.equal((await store.db.find("payment_attempts")).length, 0);
});

test("onay e-postası: özel işte ayrıntı satırları, İngilizce müşteride İngilizce bölüm", async (t) => {
  const { call, outbox, now } = await fixture(t);
  const created = await create(
    call,
    job(now(), {
      email: "john@example.com",
      lang: "en",
      paymentMode: "on_tour",
      confirm: true,
    }),
  );
  const mail = (await outbox()).find(
    (m) =>
      m.kind === "reservation_confirmed" && m.recipient === "john@example.com",
  );
  assert.ok(mail, "onay e-postası");
  for (const line of customJobDetailLines(created, "tr", { note: false }))
    assert.ok(mail.body.includes(line), line);
  assert.equal(mail.ticket.kind, "custom");
  assert.deepEqual(
    mail.ticket.customLines,
    customJobDetailLines(created, "tr", { note: false }),
  );
  assert.match(mail.body, /— English —/);
  assert.ok(mail.ticket.english.length);
  const rendered = await renderMail(mail);
  assert.doesNotMatch(rendered.html, /Koltuk/);
  assert.match(rendered.html, /Alınış/);
});

test("Rezervasyonum: özel iş ayrıntısı müşteriye döner, iç not dönmez; iptalde acente belirler", async (t) => {
  const { call, now } = await fixture(t);
  const created = await create(call, job(now(), { email: "ayse@example.com" }));
  const mine = await call("/reservations/lookup", {
    reference: created.reference,
    email: "ayse@example.com",
  });
  assert.equal(mine.status, 200);
  assert.equal(mine.json.kind, "custom");
  assert.equal(mine.json.custom_job.type, "private_transfer");
  assert.equal(mine.json.notes, undefined);
  assert.equal(mine.json.cancellation_quote.agency_decides, true);
});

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

test("bilet sayfasından indirilen PDF özel işin ayrıntı satırlarını taşır (not yok)", async (t) => {
  const { call, now, root } = await fixture(t);
  const created = await create(
    call,
    job(now(), { paymentMode: "on_tour", confirm: true }),
  );
  const info = (await call("/tickets/" + created.ticket_token)).json,
    data = publicTicketPdf(info);
  assert.equal(data.kind, "custom");
  assert.deepEqual(data.customLines, info.customLines);
  assert.ok(data.customLines.some((l) => /Ani Ören Yeri/.test(l)));
  assert.doesNotMatch(
    JSON.stringify(data),
    /çıkış kapısında|Ayşe|ayse@example\.com|05551112233|TL/,
  );
  const res = await fetch(`${root}/api/tickets/${created.ticket_token}/pdf`);
  assert.equal(res.status, 200);
  // Onaylı bilette QR ve altındaki yazı da basılır; karşılaştırma aynı QR ile yapılır.
  const qr = await ticketQrPng("https://rotakarsturizm.com/bilet/x"),
    routeOps = textOps(new Uint8Array(await res.arrayBuffer())),
    withLines = textOps(await ticketPdfFile(data, qr)),
    without = textOps(await ticketPdfFile({ ...data, customLines: [] }, qr));
  assert.equal(routeOps, withLines, "indirilen PDF ayrıntı satırlarını içerir");
  assert.ok(withLines > without);
});

// ---- Özel iş bildirimleri: hatırlatma, acenteye kartla ödeme, düzenlemede müşteriye e-posta ----
const trDay = (text) => text.split("-").reverse().join(".");

test("düzenleme değişiklik satırları: hizmet, tarih-saat, güzergâh, kişi/araç, not; iç alanlar yok", () => {
  const before = {
    kind: "custom",
    pax: 3,
    service_date: "2026-11-30",
    service_time: "12:00",
    customer_note: "Kapıda karşılanırsınız.",
    notes: "iç not",
    phone: "05551112233",
    lang: "tr",
    custom_job: {
      type: "private_transfer",
      title: "Havalimanı karşılama",
      pickup: "Kars Harakani Havalimanı",
      destination: "Ani Ören Yeri",
      vehicle: "VIP Vito",
      endDate: null,
      endTime: null,
    },
  };
  // Acentenin iç notu, telefon ve dil müşteriye bildirilmez.
  assert.deepEqual(
    customJobChanges(before, {
      ...before,
      notes: "başka not",
      phone: "05550000000",
      lang: "en",
    }),
    [],
  );
  const after = {
    ...before,
    pax: 4,
    service_date: "2026-12-01",
    service_time: "09:30",
    customer_note: "",
    custom_job: {
      ...before.custom_job,
      type: "vehicle_rental",
      destination: "Çıldır Gölü",
      endTime: "18:00",
    },
  };
  assert.deepEqual(customJobChanges(before, after), [
    "Hizmet: Kiralık araç · Havalimanı karşılama (önceki: Özel transfer · Havalimanı karşılama)",
    "Tarih ve saat: 01.12.2026 09:30 – 18:00 (önceki: 30.11.2026 12:00)",
    "Güzergâh: Kars Harakani Havalimanı → Çıldır Gölü (önceki: Kars Harakani Havalimanı → Ani Ören Yeri)",
    "Kişi ve araç: 4 kişi · VIP Vito (önceki: 3 kişi · VIP Vito)",
    "Not kaldırıldı.",
  ]);
  // Varışı olmayan işte satır "Alınış yeri"dir; not eklenirse "Not güncellendi."
  const noDest = {
    ...before,
    customer_note: "",
    custom_job: { ...before.custom_job, destination: "" },
  };
  assert.deepEqual(
    customJobChanges(noDest, {
      ...noDest,
      customer_note: "Yeni not",
      custom_job: { ...noDest.custom_job, pickup: "Kars Otel" },
    }),
    ["Alınış yeri: Kars Otel (önceki: Kars Harakani Havalimanı)", "Not güncellendi."],
  );
});

test("hatırlatma: onaylı özel işe hizmetten önce bir kez; başlangıç değişirse yeniden, onaysız işe gitmez", async (t) => {
  const { call, store, login, outbox, now, tick } = await fixture(t, {
    envExtra: { PUBLIC_BASE_URL: "https://rotakarsturizm.com" },
  });
  const startAt = (hours) => ({
    startDate: at(now(), hours).date,
    startTime: at(now(), hours).time,
  });
  const reminders = async () =>
    (await outbox()).filter((m) => m.kind === "departure_reminder");
  // Ödenmiş ve onaylı (İngilizce müşteri), araçta ödemeli ve onaylı, bir de onaysız iş.
  const paid = await create(
    call,
    job(now(), {
      ...startAt(30),
      email: "john@example.com",
      lang: "en",
      payment: { amount: 350000, method: "cash" },
      confirm: true,
    }),
  );
  const unpaid = await create(
    call,
    job(now(), { ...startAt(40), paymentMode: "on_tour", confirm: true }),
  );
  const pending = await create(
    call,
    job(now(), { ...startAt(30), email: "bekleyen@example.com" }),
  );
  assert.equal(paid.status, "confirmed");
  assert.equal(unpaid.status, "confirmed");
  assert.equal(pending.status, "pending_agency");
  await store.workflow.reminders();
  assert.equal((await reminders()).length, 0, "pencere dışında hatırlatma yok");
  // 8 saat sonra: ödenmiş ve onaysız iş 22 saat, araçta ödemeli iş 32 saat sonra.
  tick(8 * HOUR);
  await store.workflow.reminders();
  await store.workflow.reminders();
  const list = await reminders();
  assert.deepEqual(
    list.map((m) => m.recipient),
    ["john@example.com"],
    "onaysız işe ve pencere dışındakine gitmez; ikinci çalıştırma tekrar göndermez",
  );
  const [first] = list;
  assert.equal(
    first.subject,
    "Rota Kars · Hizmetiniz yaklaşıyor. Tarih, saat ve alınış bilgilerinizi kontrol edin.",
  );
  for (const line of customJobDetailLines(paid, "tr", { note: false }))
    assert.ok(first.body.includes(line), line);
  assert.doesNotMatch(first.body, /Kalan ödemeniz|Koltuk|Buluşma/);
  assert.equal(
    first.action_url,
    "https://rotakarsturizm.com/bilet/" + paid.ticket_token,
  );
  assert.equal(first.ticket.kind, "custom");
  assert.deepEqual(
    first.ticket.customLines,
    customJobDetailLines(paid, "tr", { note: false }),
  );
  assert.equal(
    first.ticket.english[0],
    "Your booking is coming up. Please check the date, time and pickup details.",
  );
  const rendered = await renderMail(first);
  assert.match(rendered.html, /Alınış/);
  assert.doesNotMatch(rendered.html, /Koltuk/);
  assert.ok(
    rendered.attachments.some(
      (a) => a.filename === `Bilet-${paid.reference}.pdf`,
    ),
    "onaylı işte PDF bilet eklenir",
  );
  // Başlangıç değişirse (düzenleme) yeni tarih ve saat için yeniden hatırlatılır.
  await login();
  const moved = await call(
    `/admin/custom-jobs/${paid.reference}`,
    job(now(), {
      ...startAt(20),
      email: "john@example.com",
    }),
  );
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  await store.workflow.reminders();
  assert.equal(
    (await reminders()).filter((m) => m.recipient === "john@example.com")
      .length,
    2,
  );
  // Kalan bakiyesi olan işte tutar ve güvenli ödeme bağlantısı (düğme); bilet bağlantısı gövdede.
  tick(10 * HOUR);
  await store.workflow.reminders();
  const due = (await reminders()).find(
    (m) => m.recipient === "ayse@example.com",
  );
  assert.ok(due, "araçta ödemeli onaylı işe de hatırlatma gider");
  assert.match(
    due.body,
    /Kalan ödemeniz 3\.500,00 TL\. Hizmetten önce aşağıdaki güvenli ödeme bağlantısından kartla \(3D Secure\) ödeyebilirsiniz\./,
  );
  assert.match(
    due.action_url,
    /^https:\/\/rotakarsturizm\.com\/odeme\/bakiye\/[a-f0-9]{48}$/,
  );
  assert.ok(
    due.body.includes(
      "Biletiniz: https://rotakarsturizm.com/bilet/" + unpaid.ticket_token,
    ),
  );
  assert.equal(due.ticket.english, undefined, "Türkçe müşteriye İngilizce bölüm yok");
  assert.equal(
    (await reminders()).filter((m) => m.recipient === "bekleyen@example.com")
      .length,
    0,
  );
});

test("kartla ödeme: özel iş ödeme bağlantısıyla ödenince acenteye bildirim; kalanın ödenmesi ayrıca bildirilir", async (t) => {
  const { call, store, outbox, now } = await fixture(t);
  const agencyMails = async (kind) =>
    (await outbox()).filter((m) => m.kind === "agency_" + kind);
  const payByCard = async (reference) => {
    const { id } = await sessionFor(call, reference);
    assert.equal(
      (await call(`/payments/consent/${id}`, { terms: true })).status,
      200,
    );
    assert.equal(
      (await call(`/payments/test/${id}/result`, { result: "paid" })).json
        .status,
      "paid",
    );
  };
  // Panelden nakit tahsilatla onaylanan işte "kartla ödendi" bildirimi gitmez.
  await create(
    call,
    job(now(), { payment: { amount: 350000, method: "cash" }, confirm: true }),
  );
  assert.equal((await agencyMails("custom_paid")).length, 0);
  // Kaporalı iş: müşteri ödeme bağlantısıyla kaporayı kartla öder, iş onaylanır.
  const created = await create(call, job(now(), { paymentMode: "deposit" }));
  await payByCard(created.reference);
  const r = await store.workflow.get(created.reference);
  assert.equal(r.status, "confirmed");
  const custom = await agencyMails("custom_paid");
  assert.equal(custom.length, 1, "acenteye kartla ödeme bildirimi");
  const [mail] = custom;
  assert.equal(mail.recipient, "ekip@example.com");
  assert.equal(
    mail.subject,
    `[Acente] Özel iş kartla ödendi: ${r.reference} · ${r.tourName} · ${r.date}`,
  );
  for (const line of customJobDetailLines(r, "tr", { note: false }))
    assert.ok(mail.body.includes(line), line);
  assert.match(mail.body, /Müşteri: Ayşe Yılmaz · 05551112233 · ayse@example\.com/);
  assert.match(mail.body, /Net tahsilat: 1\.050,00 TL · Kalan: 2\.450,00 TL/);
  assert.ok(
    mail.action_url.endsWith(`/yonetim?sekme=reservations&ref=${r.reference}`),
  );
  // Müşteriye kartla ödeme onayı gider.
  assert.ok(
    (await outbox()).some(
      (m) =>
        m.kind === "reservation_confirmed" &&
        m.recipient === "ayse@example.com" &&
        /Ödemeniz alındı/.test(m.subject),
    ),
  );
  // Kalan bakiye kartla ödenince acenteye "Kalan ödeme kartla alındı" gider; onay
  // bildirimi tekrarlanmaz.
  await payByCard(created.reference);
  assert.equal((await store.workflow.get(created.reference)).balance_due, 0);
  const balance = await agencyMails("balance_paid");
  assert.equal(balance.length, 1, "kalan ödeme bildirimi");
  assert.equal(
    balance[0].subject,
    `[Acente] Kalan ödeme kartla alındı: ${r.reference}`,
  );
  assert.equal((await agencyMails("custom_paid")).length, 1);
});

test("düzenleme e-postası: tarih, saat, güzergâh, fiyat değişince müşteriye; iç alanda ve notify:false iken gitmez", async (t) => {
  const { call, outbox, now } = await fixture(t, {
    envExtra: { PUBLIC_BASE_URL: "https://rotakarsturizm.com" },
  });
  const updates = async (email = "ayse@example.com") =>
    (await outbox()).filter(
      (m) => m.kind === "reservation_updated" && m.recipient === email,
    );
  const created = await create(
    call,
    job(now(), { payment: { amount: 350000, method: "cash" }, confirm: true }),
  );
  const edit = (over) =>
    call(`/admin/custom-jobs/${created.reference}`, job(now(), over));
  // Yalnız acentenin iç notu ve telefon değişirse müşteriye e-posta gitmez.
  const internal = await edit({
    notes: "Uçak 40 dk rötarlı",
    phone: "05559998877",
  });
  assert.equal(internal.status, 200, JSON.stringify(internal.json));
  // notify:false → müşteriye görünen değişiklikte de gitmez.
  const quiet = await edit({ vehicle: "Sprinter", notify: false });
  assert.equal(quiet.status, 200, JSON.stringify(quiet.json));
  assert.equal(quiet.json.reservation.custom_job.vehicle, "Sprinter");
  assert.equal((await updates()).length, 0);
  // Tarih, saat, güzergâh ve fiyat değişir: tek e-posta, değişiklik satırlarıyla.
  const moved = await edit({
    vehicle: "Sprinter",
    startDate: at(now(), 96).date,
    startTime: "09:30",
    destination: "Çıldır Gölü",
    amount: 400000,
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  const sent = await updates();
  assert.equal(sent.length, 1, "müşteriye güncelleme e-postası");
  const [mail] = sent,
    lines = mail.body.split("\n");
  assert.equal(mail.subject, "Rota Kars · Rezervasyonunuz güncellendi.");
  for (const line of [
    `Tarih ve saat: ${trDay(at(now(), 96).date)} 09:30 (önceki: ${trDay(created.date)} ${created.start_time})`,
    "Güzergâh: Kars Harakani Havalimanı → Çıldır Gölü (önceki: Kars Harakani Havalimanı → Ani Ören Yeri)",
    "Güncel toplam: 4.000,00 TL (önceki 3.500,00 TL).",
    "Kalan ödeme: 500,00 TL.",
  ])
    assert.ok(lines.includes(line), line);
  // Gövdenin başında güncel ayrıntı satırları (müşteriye görünen not dahil); iç not yok.
  for (const line of customJobDetailLines(moved.json.reservation))
    assert.ok(lines.includes(line), line);
  assert.doesNotMatch(mail.body, /Kişi ve araç|Tabelayla|Uçak 40 dk|English/);
  // Kalan ödeme için güvenli ödeme bağlantısı e-postanın düğmesidir.
  assert.match(
    mail.action_url,
    /^https:\/\/rotakarsturizm\.com\/odeme\/bakiye\/[a-f0-9]{48}$/,
  );
  assert.ok(lines.includes("Güvenli ödeme bağlantısı: " + mail.action_url));
  const rendered = await renderMail(mail);
  assert.match(rendered.html, /Rezervasyonunuz güncellendi\./);
  assert.match(rendered.html, /Ödemeyi yapın/);
  // Tutar düşürülüp iade yapılırsa iade cümlesi yazılır; kalan ödeme ve bağlantı yok.
  const refunded = await edit({
    vehicle: "Sprinter",
    startDate: at(now(), 96).date,
    startTime: "09:30",
    destination: "Çıldır Gölü",
    amount: 300000,
    refund: { amount: 50000, method: "cash" },
  });
  assert.equal(refunded.status, 200, JSON.stringify(refunded.json));
  const last = (await updates()).find((m) => m.id !== mail.id);
  assert.ok(
    last.body.split("\n").includes("Güncel toplam: 3.000,00 TL (önceki 4.000,00 TL)."),
  );
  assert.match(last.body, /500,00 TL iadeniz acente tarafından yapıldı\./);
  assert.doesNotMatch(last.body, /Kalan ödeme|Güvenli ödeme bağlantısı|Tarih ve saat/);
  assert.match(last.action_url, /\/bilet\//);
  // İngilizce müşteride not değişikliği ve İngilizce bölüm.
  const en = await create(
    call,
    job(now(), {
      email: "john@example.com",
      lang: "en",
      paymentMode: "on_tour",
      confirm: true,
    }),
  );
  const noted = await call(
    `/admin/custom-jobs/${en.reference}`,
    job(now(), {
      email: "john@example.com",
      paymentMode: "on_tour",
      customerNote: "Şoförünüz Ali Bey sizi otel lobisinde bekler.",
    }),
  );
  assert.equal(noted.status, 200, JSON.stringify(noted.json));
  const [enMail] = await updates("john@example.com");
  assert.ok(enMail.body.split("\n").includes("Not güncellendi."));
  assert.match(enMail.body, /— English —\nYour booking has been updated\./);
  assert.match(
    enMail.body,
    /Note from the agency: Şoförünüz Ali Bey sizi otel lobisinde bekler\./,
  );
  assert.doesNotMatch(enMail.body, /Güncel toplam/);
  // E-postasız işte düzenleme e-posta üretmez.
  const silent = await create(call, job(now(), { email: "" }));
  const silentEdit = await call(
    `/admin/custom-jobs/${silent.reference}`,
    job(now(), { email: "", amount: 500000 }),
  );
  assert.equal(silentEdit.status, 200, JSON.stringify(silentEdit.json));
  assert.equal(
    (await outbox()).filter((m) => m.kind === "reservation_updated").length,
    3,
  );
});

test("operasyon: özel işler günlük operasyonda ve sefer planı ucunda; çok günlü iş her güne düşer", async (t) => {
  const { call, store, now } = await fixture(t);
  const transfer = await create(
    call,
    job(now(), { payment: { amount: 350000, method: "cash" }, confirm: true }),
  );
  const day = at(now(), 72).date;
  // Kiralık araç: başlangıçtan iki gün sonra biter; onaysız ve ödenmemiş.
  const end = at(now(), 72 + 48).date;
  const rental = await create(
    call,
    job(now(), {
      type: "vehicle_rental",
      title: "Şoförlü minibüs, üç gün",
      destination: "",
      endDate: end,
      endTime: "18:00",
      pax: 8,
      vehicle: "",
      name: "Mehmet Kaya",
    }),
  );
  // İptal edilen iş listelenmez.
  const cancelled = await create(call, job(now(), { name: "İptal Edilen" }));
  await store.db.update(
    "reservations",
    { reference: cancelled.reference },
    { status: "cancelled" },
  );

  const report = await call(`/admin/reports?date=${day}`);
  assert.equal(report.status, 200, JSON.stringify(report.json));
  assert.deepEqual(
    report.json.services.map((x) => x.reference).sort(),
    [transfer.reference, rental.reference].sort(),
  );
  const row = report.json.services.find((x) => x.reference === transfer.reference);
  assert.equal(row.type, "Özel transfer");
  assert.equal(row.title, "Havalimanı → Ani Ören Yeri, bekleme dahil");
  assert.equal(row.route, "Kars Harakani Havalimanı → Ani Ören Yeri");
  assert.equal(row.vehicle, "VIP Vito, şoförlü");
  assert.equal(row.pax, 3);
  assert.equal(row.status, "confirmed");
  assert.equal(row.balanceDue, 0);
  assert.equal(row.date, day);
  assert.equal(row.time, at(now(), 72).time);
  // Misafir sayısı koltuksuz kayıtta kişi sayısıdır (iptal hariç).
  assert.equal(report.json.guests, 3 + 8);

  // Çok günlü iş bitiş gününde de görünür; özel transfer yalnız kendi gününde.
  const last = (await call(`/admin/reports?date=${end}`)).json.services;
  assert.deepEqual(last.map((x) => x.reference), [rental.reference]);
  assert.equal(last[0].type, "Kiralık araç");
  assert.equal(last[0].endDate, end);
  assert.equal(last[0].endTime, "18:00");
  assert.equal(last[0].status, "pending_agency");
  assert.equal(last[0].balanceDue, 350000);
  const before = at(now(), 24).date;
  assert.deepEqual((await call(`/admin/reports?date=${before}`)).json.services, []);

  // Sefer planı ucu: aralığa giren işler, saate göre sıralı.
  const plan = await call(`/admin/services?from=${before}&to=${end}`);
  assert.equal(plan.status, 200, JSON.stringify(plan.json));
  assert.deepEqual(
    plan.json.map((x) => x.reference).sort(),
    [transfer.reference, rental.reference].sort(),
  );
  assert.equal((await call(`/admin/services?from=${end}&to=${before}`)).status, 400);
  assert.equal((await call(`/admin/services?from=2026-01-01&to=2029-01-01`)).status, 400);

  // Rehber işi görür, kalan tutarı görmez.
  assert.equal(
    (
      await call("/admin/users", {
        email: "rehber@rotakars.test",
        password: "rehber-parolasi-2026",
        name: "Rehber",
        role: "guide",
      })
    ).status,
    201,
  );
  assert.equal(
    (await call("/admin/login", { email: "rehber@rotakars.test", password: "rehber-parolasi-2026" })).status,
    200,
  );
  const guide = (await call(`/admin/reports?date=${day}`)).json;
  assert.equal(guide.services.length, 2);
  assert.ok(guide.services.every((x) => !("balanceDue" in x)));
  assert.equal((await call(`/admin/services?from=${before}&to=${end}`)).status, 403);
});

test("Özet: bugünkü özel işler 'Bugün kalkan seferler'de, başka günün işi yok", async (t) => {
  const { call, now } = await fixture(t);
  // Bugün (başlangıçtan 3 saat sonra) bir özel transfer, üç gün sonra bir başkası.
  const today = await create(
    call,
    job(now(), { startDate: at(now(), 3).date, startTime: at(now(), 3).time }),
  );
  await create(call, job(now(), { name: "Başka Gün" }));
  const overview = await call("/admin/overview");
  assert.equal(overview.status, 200, JSON.stringify(overview.json));
  assert.deepEqual(
    overview.json.todayServices.map((x) => x.reference),
    [today.reference],
  );
  assert.equal(overview.json.todayServices[0].type, "Özel transfer");
  assert.equal(overview.json.todayServices[0].time, at(now(), 3).time);
});

test("ekip bildirimi: özel işten seçilen gün kadar önce bir kez; geç açılan işe ve 0'a gitmez, tarih değişince yeniden", async (t) => {
  const { call, store, now, tick, login } = await fixture(t);
  const sent = [];
  store.push.notifyAdmins = async (m) => {
    sent.push(m);
    return { sent: 1 };
  };
  // 73 saat sonra başlayan iş: varsayılan 3 gün → bildirim bir saat sonra.
  const soon = await create(call, job(now(), { startDate: at(now(), 73).date, startTime: at(now(), 73).time }));
  assert.equal(soon.custom_job.reminderDays, 3);
  // İki gün sonraki işe 3 günlük hatırlatma: hatırlatma anı kayıttan önce, gitmez.
  await create(call, job(now(), { name: "Geç Açılan", startDate: at(now(), 48).date, startTime: at(now(), 48).time }));
  // Bildirimsiz iş.
  await create(call, job(now(), { name: "Bildirimsiz", reminderDays: 0, startDate: at(now(), 73).date, startTime: at(now(), 73).time }));
  // 1 gün önce bildirilecek iş: 72 saat sonra başlar, bildirim 48 saat sonra.
  const oneDay = await create(call, job(now(), { name: "Bir Gün", reminderDays: 1 }));
  assert.equal(oneDay.custom_job.reminderDays, 1);
  // Geçersiz seçenek reddedilir.
  assert.equal((await call("/admin/custom-jobs", job(now(), { reminderDays: 6 }))).status, 400);

  assert.equal(await store.serviceReminders.run(), 0);
  tick(HOUR);
  assert.equal(await store.serviceReminders.run(), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, "service_reminder");
  assert.match(sent[0].title, /^3 gün sonra: Özel transfer · \d\d\.\d\d\.\d{4} \d\d:\d\d$/);
  assert.match(sent[0].body, /Kars Harakani Havalimanı → Ani Ören Yeri · 3 kişi · VIP Vito, şoförlü · Ayşe Yılmaz · Onay bekliyor/);
  assert.equal(sent[0].url, "/yonetim?sekme=reservations&ref=" + soon.reference);
  // Aynı hatırlatma ikinci kez gitmez.
  assert.equal(await store.serviceReminders.run(), 0);

  // 1 günlük iş: başlangıçtan 24 saat önce (açılıştan 48 saat sonra).
  // O gün 12:00'deki "Geç Açılan" işe yalnız iş günü sabahı bildirimi gider.
  tick(46 * HOUR);
  assert.equal(await store.serviceReminders.run(), 1);
  assert.match(sent.at(-1).title, /^Bugün: Özel transfer/);
  assert.match(sent.at(-1).body, /Geç Açılan/);
  tick(HOUR);
  assert.equal(await store.serviceReminders.run(), 1);
  assert.match(sent.at(-1).title, /^Yarın: Özel transfer/);
  assert.match(sent.at(-1).body, /Bir Gün/);

  // Saat değişirse yeni zaman için yeniden hatırlatılır (düzenleme gün alanını korur).
  await login();
  const edited = await call(`/admin/custom-jobs/${oneDay.reference}`, {
    ...job(START, { name: "Bir Gün" }),
    startDate: at(now(), 23).date,
    startTime: at(now(), 23).time,
    reminderDays: undefined,
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.json.reservation.custom_job.reminderDays, 1);
  assert.equal(await store.serviceReminders.run(), 1);
  assert.equal(sent.length, 4);
  assert.equal(sent.filter((m) => /Geç Açılan/.test(m.body)).length, 1);
  assert.ok(!sent.some((m) => /Bildirimsiz/.test(m.body)));

  // Sefer planı satırı bildirim gününü taşır.
  const rows = (await call(`/admin/services?from=${at(now(), 0).date}&to=${at(now(), 30).date}`)).json;
  assert.equal(rows.find((x) => x.reference === oneDay.reference).reminderDays, 1);
});

test("dış transfer: verilen tutar müşterinin toplamını değiştirmez, cirodan düşer, Finans'ta ayrıca yazar", async (t) => {
  const { call, now } = await fixture(t);
  // 3.500 TL'lik iş 2.000 TL'ye dış transfere verildi; 1.000 TL tahsil edildi.
  const created = await create(
    call,
    job(now(), { externalCost: 200000, payment: { amount: 100000, method: "cash" } }),
  );
  assert.equal(created.total, 350000);
  assert.equal(created.balance_due, 250000, "müşterinin borcu toplam üzerinden");
  assert.equal(created.custom_job.externalCost, 200000);
  // Dış transfersiz ikinci iş: ciroya tamamı girer.
  await create(call, job(now(), { name: "Kendi Aracımız" }));
  // Fiyatı aşan dış transfer tutarı reddedilir.
  const over = await call("/admin/custom-jobs", job(now(), { externalCost: 350001 }));
  assert.equal(over.status, 400);

  const day = at(now(), 72).date;
  const f = (await call(`/admin/finance?from=${day}&to=${day}`)).json;
  assert.equal(f.summary.revenue, 350000 - 200000 + 350000);
  assert.equal(f.summary.externalTransfer, 200000);
  assert.equal(f.summary.externalTransferCount, 1);
  const row = f.byTour.find((x) => x.tourId === "custom");
  assert.equal(row.revenue, 500000);
  assert.equal(row.external, 200000);
  assert.equal(f.series.reduce((n, x) => n + x.revenue, 0), 500000);
  const month = (await call(`/admin/reports/month?month=${day.slice(0, 7)}`)).json;
  assert.equal(month.totals.revenue, 500000);
  assert.equal(month.totals.externalTransfer, 200000);

  // Düzenlemede gönderilmezse korunur; 0 ile kaldırılır.
  const body = job(START);
  delete body.externalCost;
  const kept = await call(`/admin/custom-jobs/${created.reference}`, body);
  assert.equal(kept.status, 200, JSON.stringify(kept.json));
  assert.equal(kept.json.reservation.custom_job.externalCost, 200000);
  const cleared = await call(`/admin/custom-jobs/${created.reference}`, { ...body, externalCost: 0 });
  assert.equal(cleared.json.reservation.custom_job.externalCost, 0);
  assert.equal((await call(`/admin/finance?from=${day}&to=${day}`)).json.summary.revenue, 700000);
});

test("dış transfer listesi: firma, ödeme işareti ve kalan; tutar artınca fark ödenecek olur", async (t) => {
  const { call, now } = await fixture(t);
  const a = await create(
    call,
    job(now(), { email: "ayse@example.com", externalCost: 200000, externalCompany: "  Kars   VIP " }),
  );
  const plain = await create(call, job(now(), { name: "Kendi Aracımız", externalCompany: "Yazılmaz" }));
  assert.equal(plain.custom_job.externalCompany, "", "dış transfer yoksa firma saklanmaz");
  const list = async () => (await call("/admin/external-jobs")).json;
  const pay = (reference, paid) => call(`/admin/custom-jobs/${reference}/external-payment`, { paid });

  let rows = await list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reference, a.reference);
  assert.equal(rows[0].company, "Kars VIP");
  assert.deepEqual(
    [rows[0].total, rows[0].cost, rows[0].paid, rows[0].due, rows[0].paidAt],
    [350000, 200000, 0, 200000, null],
  );

  assert.equal((await pay(a.reference, true)).status, 200);
  rows = await list();
  assert.deepEqual([rows[0].paid, rows[0].due], [200000, 0]);
  assert.equal(rows[0].paidAt, now());

  // Düzenlemede firma ve ödeme işareti korunur; artan tutarın yalnız farkı ödenecek olur.
  const body = job(START, { email: "ayse@example.com" });
  const raised = await call(`/admin/custom-jobs/${a.reference}`, { ...body, externalCost: 250000 });
  assert.equal(raised.status, 200, JSON.stringify(raised.json));
  rows = await list();
  assert.deepEqual([rows[0].company, rows[0].paid, rows[0].due], ["Kars VIP", 200000, 50000]);

  await pay(a.reference, false);
  assert.equal((await list())[0].due, 250000);

  // Müşteriye dönen yanıtta dış transfer ve ekip bildirimi yok.
  await pay(a.reference, true);
  const mine = await call("/reservations/lookup", { reference: a.reference, email: "ayse@example.com" });
  assert.equal(mine.status, 200);
  assert.equal(mine.json.custom_job.title, a.custom_job.title);
  for (const key of ["externalCost", "externalCompany", "externalPaid", "reminderDays"])
    assert.ok(!(key in mine.json.custom_job), key + " müşteriye gitmemeli");
  assert.doesNotMatch(JSON.stringify(mine.json), /Kars VIP/);

  // Dış transfersiz işe ödeme işareti konmaz; dış transfer kaldırılınca iş listeden çıkar.
  assert.equal((await pay(plain.reference, true)).status, 409);
  await call(`/admin/custom-jobs/${a.reference}`, { ...body, externalCost: 0 });
  assert.deepEqual(await list(), []);
});

test("ekip bildirimi: iş günü sabahı 07:00'de bir kez; 08:00'den erken işte önceki akşam 20:00'de", async (t) => {
  // Başlangıç 27 Kasım 12:00 (İstanbul).
  const { call, store, now, tick } = await fixture(t);
  const sent = [];
  store.push.notifyAdmins = async (m) => {
    sent.push(m);
    return { sent: 1 };
  };
  const on = (startDate, startTime, over) => create(call, job(now(), { startDate, startTime, ...over }));
  await on("2026-11-28", "14:00", { name: "Öğlen İşi" });
  await on("2026-11-29", "05:30", { name: "Erken İş" });
  await on("2026-11-28", "15:00", { name: "Bildirimsiz", reminderDays: 0 });
  await on("2026-11-27", "20:00", { name: "Bugün Açılan" });
  assert.equal(await store.serviceReminders.run(), 0, "bugün açılan işe sabah bildirimi gitmez");

  tick(18 * HOUR); // 28 Kasım 06:00
  assert.equal(await store.serviceReminders.run(), 0);
  tick(HOUR); // 07:00
  assert.equal(await store.serviceReminders.run(), 1);
  assert.equal(sent[0].title, "Bugün: Özel transfer · 28.11.2026 14:00");
  assert.match(sent[0].body, /Öğlen İşi/);
  assert.equal(await store.serviceReminders.run(), 0, "ikinci kez gitmez");

  tick(12 * HOUR); // 19:00
  assert.equal(await store.serviceReminders.run(), 0);
  tick(HOUR); // 20:00
  assert.equal(await store.serviceReminders.run(), 1);
  assert.equal(sent[1].title, "Yarın: Özel transfer · 29.11.2026 05:30");
  tick(11 * HOUR); // 29 Kasım 07:00: iş başladı
  assert.equal(await store.serviceReminders.run(), 0);
  assert.equal(sent.length, 2);
});
