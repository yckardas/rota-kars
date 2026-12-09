// Acentenin ödeme bağlantısı ile bilet (QR) belirteci ayrıdır: bileti gören biri ödeme
// ekranındaki kişisel verilere (ön bilgilendirme metni) ulaşamaz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../server/app.mjs";
import { openStore } from "../server/store.mjs";

async function fixture(t) {
  let now = Date.parse("2026-10-17T06:00:00Z");
  const env = {
    PAYMENT_PROVIDER: "test",
    PUBLIC_BASE_URL: "https://rotakarsturizm.com",
    AGENCY_EMAIL: "ekip@rotakars.test",
  };
  const store = await openStore(":memory:", {
    clock: () => now,
    env,
    seed: false,
  });
  const app = createApp(store, {
    env: { ...env, ADMIN_PASSWORD: "ilk-kurulum-parolasi" },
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
  const root = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = "";
  const call = async (path, body, { admin = false } = {}) => {
    const r = await fetch(root + path, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "Content-Type": "application/json",
        "X-Rota-Client": "web",
        ...(admin && cookie ? { Cookie: cookie } : {}),
      },
    });
    if (path === "/admin/login")
      cookie = r.headers.get("set-cookie").split(";")[0];
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  call.raw = (path) => fetch(root + path);
  await call("/admin/login", { password: "ilk-kurulum-parolasi" });
  const d = await store.departures.save({
    tourId: "ani-cildir",
    date: "2026-10-24",
    startTime: "09:00",
    pickup: "Kars Garı",
    guideName: "",
    guidePhone: "",
    price: 200000,
    vehicleModel: "vip-midibus",
    passengerSeats: 18,
    active: true,
  });
  const h = await store.hold(d.id, [2]);
  const r = await store.reserve({
    holdToken: h.token,
    name: "Ayşe Yılmaz",
    email: "ayse@example.com",
    phone: "05551112233",
    passengers: ["Ayşe Yılmaz"],
    paymentMode: "deposit",
  });
  const creds = { reference: r.reference, email: "ayse@example.com" };
  const startPayment = async () => {
    const s = await call("/payments/start", creds);
    return { ...s, id: s.json?.redirectUrl?.split("/").pop() };
  };
  const pay = async () => {
    const s = await startPayment();
    assert.equal(s.status, 200, JSON.stringify(s.json));
    const done = await call(`/payments/test/${s.id}/result`, {
      result: "paid",
    });
    assert.equal(done.json.status, "paid");
    return s.id;
  };
  return {
    store,
    call,
    r,
    creds,
    startPayment,
    pay,
    advance: (ms) => (now += ms),
  };
}

test("bilet belirteci ödeme ekranını açmaz; kişisel veri yalnız ödeme bağlantısıyla görünür", async (t) => {
  const { store, call, r, pay } = await fixture(t);
  await pay();
  const paid = await store.workflow.get(r.reference);
  assert.ok(paid.balance_due > 0);
  // Bilet sayfası (QR) kişisel veri göstermez.
  const ticket = await call("/tickets/" + paid.ticket_token);
  assert.equal(ticket.status, 200);
  assert.doesNotMatch(
    JSON.stringify(ticket.json),
    /ayse@example\.com|05551112233/,
  );
  // Bilet belirteciyle ödeme bağlantısı: oturum açılmaz, yalnız Rezervasyonum'a yönlenir.
  const viaTicket = await call("/payments/start-ticket", {
    token: paid.ticket_token,
  });
  assert.equal(viaTicket.status, 200);
  assert.deepEqual(viaTicket.json, { lookup: r.reference });
  assert.equal(
    (
      await store.db.find("payment_sessions", { reference: r.reference })
    ).filter((s) => s.status === "pending").length,
    0,
    "bilet belirteci ödeme oturumu açmaz",
  );
  // Panelin ürettiği bağlantı ayrı belirteç taşır ve kalan ödemeyi açar.
  const link = await call(
    `/admin/reservations/${r.reference}/payment-link`,
    {},
    { admin: true },
  );
  assert.equal(link.status, 200, JSON.stringify(link.json));
  const payToken = link.json.url.split("/").pop();
  assert.notEqual(payToken, paid.ticket_token);
  const start = await call("/payments/start-ticket", { token: payToken });
  assert.equal(start.status, 200, JSON.stringify(start.json));
  const session = await call(
    "/payments/sessions/" + start.json.redirectUrl.split("/").pop(),
  );
  assert.match(session.json.documents.preInfo, /ayse@example\.com/);
  // Ödeme belirteci bilet açmaz.
  assert.equal((await call("/tickets/" + payToken)).status, 404);
  // Müşteriye dönen rezervasyonda ödeme belirteci yok.
  const lookup = await call("/reservations/lookup", {
    reference: r.reference,
    email: "ayse@example.com",
  });
  assert.equal(lookup.status, 200);
  assert.equal(lookup.json.pay_token, undefined);
  // Geçersiz biçim ve bilinmeyen belirteç.
  assert.equal(
    (await call("/payments/start-ticket", { token: "x".repeat(32) })).status,
    404,
  );
  assert.equal(
    (await call("/payments/start-ticket", { token: "a".repeat(48) })).status,
    404,
  );
});

test("ödeme bağlantısı kalan tutar ödenince ödeme açmaz", async (t) => {
  const { store, call, r, pay } = await fixture(t);
  await pay();
  const link = await call(
    `/admin/reservations/${r.reference}/payment-link`,
    {},
    { admin: true },
  );
  const payToken = link.json.url.split("/").pop();
  // Kalanı öde: bağlantı artık ödeme açmaz.
  const start = await call("/payments/start-ticket", { token: payToken });
  const id = start.json.redirectUrl.split("/").pop();
  assert.equal(
    (await call(`/payments/test/${id}/result`, { result: "paid" })).json.status,
    "paid",
  );
  assert.equal((await store.workflow.get(r.reference)).balance_due, 0);
  assert.equal(
    (await call("/payments/start-ticket", { token: payToken })).status,
    409,
  );
});

test("ödeme bağlantısı iptal edilen rezervasyonda ödeme açmaz", async (t) => {
  const { store, call, r, pay } = await fixture(t);
  await pay();
  const link = await call(
    `/admin/reservations/${r.reference}/payment-link`,
    {},
    { admin: true },
  );
  const payToken = link.json.url.split("/").pop();
  assert.ok((await store.workflow.get(r.reference)).balance_due > 0);
  await store.workflow.cancel(r.reference);
  assert.equal((await store.workflow.get(r.reference)).status, "cancelled");
  const after = await call("/payments/start-ticket", { token: payToken });
  assert.equal(after.status, 409);
  assert.equal(after.json.redirectUrl, undefined);
});

test("turdan 1 gün önceki hatırlatma kalan bakiyeyi ve güvenli ödeme bağlantısını içerir", async (t) => {
  const { store, call, r, pay, advance } = await fixture(t);
  await pay();
  const paid = await store.workflow.get(r.reference);
  assert.equal(paid.status, "confirmed");
  assert.ok(paid.balance_due > 0);
  // Tur 24 Ekim 09:00; hatırlatma penceresi (24 saat) 23 Ekim 09:00'da açılır.
  advance(6 * 86400000 + 3600000);
  await store.workflow.reminders();
  const reminder = (await store.notifications.list()).items.find((n) => n.kind === "departure_reminder");
  assert.ok(reminder, "hatırlatma gitmeli");
  assert.match(reminder.action_url, /^https:\/\/rotakarsturizm\.com\/odeme\/bakiye\/[a-f0-9]{48}$/);
  const amount = (paid.balance_due / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2 });
  assert.match(reminder.body, new RegExp("Kalan ödemeniz " + amount.replace(".", "\\.") + " TL"));
  // Bilet bağlantısı gövdede kalır.
  assert.match(reminder.body, new RegExp("/bilet/" + paid.ticket_token));
  // E-postadaki bağlantı ödemeyi açar ve kalanı tahsil eder.
  const start = await call("/payments/start-ticket", { token: reminder.action_url.split("/").pop() });
  assert.equal(start.status, 200, JSON.stringify(start.json));
  assert.equal(start.json.amount, paid.balance_due);
  const id = start.json.redirectUrl.split("/").pop();
  assert.equal((await call(`/payments/test/${id}/result`, { result: "paid" })).json.status, "paid");
  assert.equal((await store.workflow.get(r.reference)).balance_due, 0);
});

test("bakiyesi olmayan kayıtta hatırlatma bilete gider, ödeme bağlantısı içermez", async (t) => {
  const { store, call, r, pay, advance } = await fixture(t);
  await pay();
  const link = await call(`/admin/reservations/${r.reference}/payment-link`, {}, { admin: true });
  const start = await call("/payments/start-ticket", { token: link.json.url.split("/").pop() });
  await call(`/payments/test/${start.json.redirectUrl.split("/").pop()}/result`, { result: "paid" });
  assert.equal((await store.workflow.get(r.reference)).balance_due, 0);
  advance(6 * 86400000 + 3600000);
  await store.workflow.reminders();
  const reminder = (await store.notifications.list()).items.find((n) => n.kind === "departure_reminder");
  assert.match(reminder.action_url, /\/bilet\//);
  assert.doesNotMatch(reminder.body, /Kalan ödemeniz/);
});

test("ödeme bağlantısı tur tarihi geçtikten sonra da kalan ödemeyi açar", async (t) => {
  const { store, call, r, pay, advance, startPayment } = await fixture(t);
  await pay();
  const before = await store.workflow.get(r.reference);
  // Tur 24 Ekim'deydi; 25 Ekim'de hâlâ bakiye var.
  advance(8 * 86400000);
  await call("/admin/login", { password: "ilk-kurulum-parolasi" });
  const link = await call(`/admin/reservations/${r.reference}/payment-link`, {}, { admin: true });
  assert.equal(link.status, 200, JSON.stringify(link.json));
  assert.equal(link.json.amount, before.balance_due);
  const start = await call("/payments/start-ticket", { token: link.json.url.split("/").pop() });
  assert.equal(start.status, 200, JSON.stringify(start.json));
  // Rezervasyonum'dan (referans + e-posta) da ödenebilir.
  assert.equal((await startPayment()).status, 200);
  const id = start.json.redirectUrl.split("/").pop();
  assert.equal((await call(`/payments/test/${id}/result`, { result: "paid" })).json.status, "paid");
  assert.equal((await store.workflow.get(r.reference)).balance_due, 0);
});

test("hatırlatma e-postası bilet kartı, bileti açan QR ve PDF bilet ekiyle gider", async (t) => {
  const { renderMail, QR_CID } = await import("../server/mail-template.mjs");
  const { store, r, pay, advance } = await fixture(t);
  await pay();
  const paid = await store.workflow.get(r.reference);
  advance(6 * 86400000 + 3600000);
  await store.workflow.reminders();
  const reminder = await store.db.one("notification_outbox", { kind: "departure_reminder" });
  assert.ok(reminder.ticket, "bilet kartı olarak gitmeli");
  assert.equal(reminder.ticket.ticketUrl, "https://rotakarsturizm.com/bilet/" + paid.ticket_token);
  assert.match(reminder.action_url, /\/odeme\/bakiye\//);
  const mail = await renderMail(reminder);
  assert.match(mail.html, new RegExp("cid:" + QR_CID.replace(/\./g, "\\.")));
  assert.match(mail.html, /Kalan ödemeniz/);
  assert.match(mail.html, /Ödemeyi yapın/);
  const pdf = mail.attachments.find((a) => a.filename === `Bilet-${r.reference}.pdf`);
  assert.ok(pdf, "PDF bilet eki");
  assert.equal(pdf.content.subarray(0, 4).toString(), "%PDF");
  assert.ok(mail.attachments.some((a) => a.cid === QR_CID));
});

test("bilet sayfasından QR görseli ve PDF bilet indirilir", async (t) => {
  const { store, call, r, pay } = await fixture(t);
  await pay();
  const { ticket_token } = await store.workflow.get(r.reference);
  const qr = await call.raw("/tickets/" + ticket_token + "/qr.png");
  assert.equal(qr.status, 200);
  assert.equal(qr.headers.get("content-type"), "image/png");
  assert.match(qr.headers.get("content-disposition"), /Bilet-QR-/);
  const pdf = await call.raw("/tickets/" + ticket_token + "/pdf");
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), "%PDF");
  assert.equal((await call.raw("/tickets/" + "a".repeat(48) + "/pdf")).status, 404);
});

test("kartla ödenip onaylanan tur acenteye bildirilir: sitedeki kapora ve panelden açılan turun ödeme bağlantısı", async (t) => {
  const { store, call, r, pay } = await fixture(t);
  const agency = async (kind) =>
    (await store.db.find("notification_outbox", {})).filter((m) => m.kind === "agency_" + kind);
  const tl = (kurus) => (kurus / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2 }) + " TL";
  const payLink = async (reference) => {
    const link = await call(`/admin/reservations/${reference}/payment-link`, {}, { admin: true });
    assert.equal(link.status, 200, JSON.stringify(link.json));
    const start = await call("/payments/start-ticket", { token: link.json.url.split("/").pop() });
    assert.equal(start.status, 200, JSON.stringify(start.json));
    const done = await call(`/payments/test/${start.json.redirectUrl.split("/").pop()}/result`, { result: "paid" });
    assert.equal(done.json.status, "paid");
  };
  // Sitedeki tur: "Yeni ön rezervasyon" bildiriminden sonra kartla ödenen kapora da bildirilir.
  assert.equal((await agency("reservation_created")).length, 1);
  assert.equal((await agency("tour_paid")).length, 0);
  await pay();
  const paid = await store.workflow.get(r.reference);
  assert.equal(paid.status, "confirmed");
  assert.ok(paid.balance_due > 0);
  const tourPaid = await agency("tour_paid");
  assert.equal(tourPaid.length, 1, "acenteye kartla ödeme bildirimi");
  const [mail] = tourPaid;
  assert.equal(mail.recipient, "ekip@rotakars.test");
  assert.match(
    mail.subject,
    new RegExp(`^\\[Acente\\] Tur rezervasyonu kartla ödendi: ${r.reference} · .+ · 2026-10-24$`),
  );
  assert.match(mail.body, /Koltuk: 2/);
  assert.match(mail.body, /Müşteri: Ayşe Yılmaz · 05551112233 · ayse@example\.com/);
  assert.ok(
    mail.body.includes(`Net tahsilat: ${tl(paid.net_paid)} · Kalan: ${tl(paid.balance_due)}`),
    mail.body,
  );
  assert.ok(mail.action_url.endsWith(`/yonetim?sekme=reservations&ref=${r.reference}`));
  // Kalan bakiye kartla ödenince "Kalan ödeme kartla alındı" gider; onay bildirimi tekrarlanmaz.
  await payLink(r.reference);
  assert.equal((await store.workflow.get(r.reference)).balance_due, 0);
  assert.equal((await agency("balance_paid")).length, 1);
  assert.equal((await agency("tour_paid")).length, 1);
  // Panelden (telefonla) açılan tur: acente kendine "yeni rezervasyon" bildirimi almaz; müşteri
  // ödeme bağlantısıyla kaporayı kartla ödeyince bildirim gelir.
  const { departure_id } = await store.db.one("reservations", { reference: r.reference });
  const phone = await store.adminReserve(
    {
      departureId: departure_id,
      seats: [5],
      name: "Telefon Müşteri",
      phone: "0555 111 22 44",
      email: "telefon@example.com",
      passengers: ["Telefon Müşteri"],
      paymentMode: "deposit",
      notes: "",
      confirm: false,
    },
    { id: "ops-1", role: "operations", name: "Operasyon" },
  );
  assert.equal(phone.status, "pending_agency");
  assert.equal(
    (await agency("reservation_created")).filter((m) => m.subject.includes(phone.reference)).length,
    0,
  );
  await payLink(phone.reference);
  assert.equal((await store.workflow.get(phone.reference)).status, "confirmed");
  assert.equal(
    (await agency("tour_paid")).filter((m) => m.subject.includes(phone.reference)).length,
    1,
    "panelden açılan turun kartla ödemesi acenteye bildirilir",
  );
  // Panelden onay (kartsız) bu bildirimi üretmez.
  const cash = await store.adminReserve(
    {
      departureId: departure_id,
      seats: [6],
      name: "Nakit Müşteri",
      phone: "0555 111 22 55",
      email: "",
      passengers: ["Nakit Müşteri"],
      paymentMode: "on_tour",
      notes: "",
      confirm: true,
    },
    { id: "ops-1", role: "operations", name: "Operasyon" },
  );
  assert.equal(cash.status, "confirmed");
  assert.equal((await agency("tour_paid")).filter((m) => m.subject.includes(cash.reference)).length, 0);
});
