// Otomatik fatura: kayıt, ayarlar ve tam ödeme tetiği (NES çağrısı yok). Fatura kaydı tam
// ödeme anında kuyruğa girer; açılıştan önce tam ödenmişler pre_launch olur; faturalanmış
// rezervasyonun tutarı değişince ya da fatura kesilmeden kapanan rezervasyonda tahsilat
// kalınca ekibe uyarı gider. Fatura işindeki hata tahsilatı bozmaz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../server/store.mjs";
import { createApp } from "../server/app.mjs";
import { invoiceUuid } from "../server/invoice-ubl.mjs";
import { VAT_KEYS } from "../server/invoice-amounts.mjs";

const AGENT = { id: "ops-1", role: "operations", name: "Operasyon" };
const OWNER = { id: "owner-1", role: "owner", name: "Sahip" };
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const VAT = Object.fromEntries(
  VAT_KEYS.map((k) => [
    k,
    { rate: 20, exemption_code: "", exemption_reason: "" },
  ]),
);

async function setup(t, envExtra = {}) {
  let now = Date.parse("2026-10-17T06:00:00Z");
  const s = await openStore(":memory:", {
    clock: () => now,
    env: { AGENCY_EMAIL: "ekip@rotakars.test", ...envExtra },
  });
  t.after(() => s.db.close());
  const d = await s.departures.save({
    tourId: "ani-cildir",
    date: "2026-10-20",
    startTime: "09:00",
    pickup: "Kars Garı",
    guideName: "Rehber",
    guidePhone: "05550000000",
    price: 150000,
    vehicleModel: "vip-midibus",
    passengerSeats: 18,
    active: true,
  });
  // Tek koltuk 1.500,00 TL; kapora %30 = 450,00 TL.
  const book = (seats, { pay = 0, mode = "deposit", confirm = false } = {}) =>
    s.adminReserve(
      {
        departureId: d.id,
        seats,
        name: "Ayşe Yılmaz",
        phone: "05551112233",
        email: "ayse@example.com",
        passengers: seats.map((n) => "Yolcu " + n),
        paymentMode: mode,
        notes: "",
        confirm,
        ...(pay ? { payment: { amount: pay, method: "cash" } } : {}),
      },
      AGENT,
    );
  const pay = (r, amount, kind = "payment") =>
    s.workflow.payment(r.reference, {
      amount,
      method: "cash",
      kind,
      by: AGENT,
    });
  const save = (mode, vat = VAT) =>
    s.invoicing.saveSettings({ mode, vat }, OWNER);
  const invoices = () =>
    s.db.col("invoices").find({}).sort({ created_at: 1 }).toArray();
  const alerts = async (kind) =>
    (await s.db.find("notification_outbox", {})).filter(
      (m) => m.kind === "agency_" + kind,
    );
  const invoiceAlerts = async () =>
    (await s.db.find("notification_outbox", {})).filter((m) =>
      String(m.kind).startsWith("agency_invoice"),
    );
  return {
    s,
    d,
    now: () => now,
    advance: (ms = MINUTE) => (now += ms),
    book,
    pay,
    save,
    invoices,
    alerts,
    invoiceAlerts,
  };
}

test("mod kapalıyken tam ödeme kayıt açmaz", async (t) => {
  const { s, book, pay, save, invoices, advance } = await setup(t);
  const settings = await s.invoicing.settings();
  assert.equal(settings.mode, "off");
  assert.deepEqual(settings.startsAt, { test: null, production: null });
  assert.equal(settings.vat.transfer.rate, null);
  const a = await book([1], { pay: 150000, mode: "full" });
  assert.equal(a.net_paid, 150000);
  assert.equal((await invoices()).length, 0);
  // Açılıp yeniden kapatılınca (startsAt yazılı) da tam ödeme kuyruğa girmez.
  await save("draft");
  advance();
  await save("off");
  advance();
  const b = await book([2], { pay: 45000 });
  await pay(b, 105000);
  const list = await invoices();
  assert.deepEqual(
    list.map((x) => [x.reservation_id, x.status]),
    [[a.id, "pre_launch"]],
  );
});

test("açılış startsAt yazar ve o an tam ödenmişleri pre_launch işaretler; açıkken yapılan kayıt startsAt'ı değiştirmez", async (t) => {
  const { s, book, pay, save, invoices, advance, now } = await setup(t);
  const a = await book([1], { pay: 150000, mode: "full", confirm: true }),
    b = await book([2], { pay: 45000 }),
    c = await book([3], { pay: 150000, mode: "full" }),
    unpaid = await book([4]);
  await s.workflow.cancel(c.reference);
  advance(HOUR);
  const startedAt = now();
  const saved = await save("draft");
  assert.equal(saved.mode, "draft");
  assert.deepEqual(saved.startsAt, { test: startedAt, production: null });
  const list = await invoices();
  assert.equal(
    list.length,
    1,
    "yalnız tam ödenmiş, iptal edilmemiş kayıt işaretlenir",
  );
  const [rec] = list;
  assert.equal(rec._id, `test:${a.id}`);
  assert.equal(rec.reservation_id, a.id);
  assert.equal(rec.reference, a.reference);
  assert.equal(rec.env, "test");
  assert.equal(rec.status, "pre_launch");
  assert.equal(rec.uuid, invoiceUuid(a.id, "test"));
  assert.equal(rec.billed_total, 150000);
  assert.equal(rec.billed_key, "150000:false");
  assert.equal(rec.created_at, startedAt);
  assert.equal(rec.correction, null);
  assert.deepEqual(await s.invoicing.recordFor(a.id), rec);
  assert.equal(await s.invoicing.recordFor(b.id), null);
  assert.equal(await s.invoicing.recordFor(unpaid.id), null);
  assert.equal(
    s.invoicing.invoiceKey({ total: 150000, status: "confirmed" }),
    "150000:false",
  );
  assert.equal(
    s.invoicing.invoiceKey({ total: 150000, status: "cancelled" }),
    "150000:true",
  );
  // Mod açıkken yalnız KDV oranı değişir: startsAt ve kayıtlar aynı kalır.
  advance(HOUR);
  const vatOnly = await save("draft", {
    ...VAT,
    other: { rate: 10, exemption_code: "", exemption_reason: "" },
  });
  assert.equal(vatOnly.vat.other.rate, 10);
  assert.deepEqual(vatOnly.startsAt, { test: startedAt, production: null });
  assert.equal((await invoices()).length, 1);
});

test("kapalıdan yeniden açılış startsAt'ı ileri alır, aradaki tam ödenmişleri pre_launch işaretler", async (t) => {
  const { s, book, pay, save, invoices, advance, now } = await setup(t);
  const a = await book([1], { pay: 150000, mode: "full", confirm: true });
  advance(HOUR);
  const startedAt = now();
  await save("draft");
  const b = await book([2], { pay: 45000, confirm: true });
  // Ara: mod kapalı; bu sürede faturalar elle kesilir.
  advance(HOUR);
  await save("off");
  advance(HOUR);
  await pay(b, 105000);
  assert.equal(
    await s.invoicing.recordFor(b.id),
    null,
    "kapalıyken kuyruk yok",
  );
  advance(HOUR);
  const resumedAt = now();
  const resumed = await save("draft");
  assert.deepEqual(resumed.startsAt, { test: resumedAt, production: null });
  assert.ok(resumedAt > startedAt);
  const rec = await s.invoicing.recordFor(b.id);
  assert.equal(rec.status, "pre_launch");
  assert.equal(rec.billed_total, 150000);
  assert.equal(rec.billed_key, "150000:false");
  assert.equal(rec.created_at, resumedAt);
  // Önceki açılışın kaydı yinelenmez.
  assert.deepEqual(
    (await invoices()).map((x) => [x.reservation_id, x.status]),
    [
      [a.id, "pre_launch"],
      [b.id, "pre_launch"],
    ],
  );
  // Sonradan fark ödense de ikinci (otomatik) fatura kuyruğa girmez.
  advance();
  await s.workflow.addExtra(
    b.reference,
    { type: "other", label: "Öğle yemeği", amount: 25000 },
    { by: AGENT, notify: false },
  );
  await pay(b, 25000);
  assert.equal((await s.invoicing.recordFor(b.id)).status, "pre_launch");
  assert.equal((await invoices()).length, 2);
});

test("okunamayan ayar alanı varsayılanla tamamlanır; mod ve startsAt korunur", async (t) => {
  const { s, book, pay, save, advance, now } = await setup(t);
  const startedAt = now();
  await save("draft");
  // Sonradan eklenen bir KDV anahtarı kayıtta yok (ya da belge elle düzenlenmiş).
  await s.db
    .col("integration_settings")
    .updateOne(
      { _id: "invoicing" },
      { $unset: { "body.vat.cancellation_fee": "" } },
    );
  const errors = t.mock.method(console, "error", () => {});
  const read = await s.invoicing.settings();
  assert.equal(read.mode, "draft");
  assert.deepEqual(read.startsAt, { test: startedAt, production: null });
  assert.deepEqual(read.vat.cancellation_fee, {
    rate: null,
    exemption_code: "",
    exemption_reason: "",
  });
  assert.equal(read.vat.transfer.rate, 20);
  const logged = errors.mock.calls
    .map((c) => {
      try {
        return JSON.parse(c.arguments[0]);
      } catch {
        return null;
      }
    })
    .filter((x) => x?.job === "invoicing");
  assert.equal(logged.length, 1);
  assert.equal(logged[0].level, "error");
  // Fatura işi durmaz: tam ödenen rezervasyon kuyruğa girer.
  advance();
  const r = await book([1], { pay: 45000 });
  await pay(r, 105000);
  assert.equal((await s.invoicing.recordFor(r.id)).status, "queued");
});

test("kapora sonra kalan ödeme: son ödemede tek queued kayıt", async (t) => {
  const { s, book, pay, save, invoices, advance, now } = await setup(t);
  await save("draft");
  advance();
  const r = await book([1], { pay: 45000 });
  assert.equal((await invoices()).length, 0, "kapora fatura açmaz");
  advance(HOUR);
  const paidAt = now();
  await pay(r, 105000);
  advance();
  await s.invoicing.consider(r.reference);
  const list = await invoices();
  assert.equal(list.length, 1);
  const [rec] = list;
  assert.equal(rec._id, `test:${r.id}`);
  assert.equal(rec.status, "queued");
  assert.equal(rec.mode, "draft");
  assert.equal(rec.paid_at, paidAt);
  assert.equal(rec.created_at, paidAt);
  assert.equal(rec.first_at, paidAt);
  assert.equal(rec.next_attempt_at, paidAt);
  assert.equal(rec.attempts, 0);
  assert.equal(rec.uuid, invoiceUuid(r.id, "test"));
  assert.equal(rec.billed_total, null);
  assert.equal(rec.billed_key, null);
  assert.equal(rec.number, null);
});

test("adminReserve tam tahsilatla açılan rezervasyon commit sonrası tek kayıt alır", async (t) => {
  const { s, book, save, invoices, advance, now } = await setup(t);
  await save("draft");
  advance();
  const calls = [];
  s.workflow.useInvoicing(async (reference) => {
    calls.push({ reference, inTransaction: s.db.inTransaction() });
    await s.invoicing.consider(reference);
  });
  const r = await book([1], { pay: 150000, mode: "full", confirm: true });
  assert.equal(r.status, "confirmed");
  assert.deepEqual(calls, [{ reference: r.reference, inTransaction: false }]);
  const list = await invoices();
  assert.equal(list.length, 1);
  assert.equal(list[0].reservation_id, r.id);
  assert.equal(list[0].status, "queued");
  assert.equal(list[0].paid_at, now());
  // Geri alınan işlemdeki tahsilat kancayı çalıştırmaz.
  const other = await book([2], { pay: 45000 });
  calls.length = 0;
  await assert.rejects(
    s.db.transaction(async () => {
      await s.workflow.payment(other.reference, {
        amount: 105000,
        method: "cash",
        by: AGENT,
      });
      throw new Error("işlem yarıda kaldı");
    }),
    /işlem yarıda kaldı/,
  );
  assert.deepEqual(calls, []);
  assert.equal(await s.invoicing.recordFor(other.id), null);
});

test("elle indirim toplamı ödenmiş tutara indirince queued olur", async (t) => {
  const { s, book, save, invoices, advance, now } = await setup(t);
  // Kapora açılıştan önce alınır; açılışta tam ödenmiş değildir.
  const r = await book([1], { pay: 45000 });
  advance(HOUR);
  await save("draft");
  assert.equal((await invoices()).length, 0);
  advance(HOUR);
  const at = now();
  const updated = await s.workflow.addDiscount(
    r.reference,
    { amount: 105000, reason: "Sadık müşteri indirimi" },
    { by: AGENT, notify: false },
  );
  assert.equal(updated.total, 45000);
  assert.equal(updated.net_paid, 45000);
  const list = await invoices();
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "queued");
  // Toplam düşerek tam ödendi: an, kapora değil indirimin yapıldığı andır.
  assert.equal(list[0].paid_at, at);
});

test("toplamı 0'a inen rezervasyon kayıt da uyarı da üretmez", async (t) => {
  const { s, book, save, invoices, invoiceAlerts, advance } = await setup(t);
  await save("draft");
  advance();
  const r = await book([1]);
  const zero = await s.workflow.addDiscount(
    r.reference,
    { percent: 100, reason: "Tanıtım gezisi, ücretsiz" },
    { by: AGENT, notify: false },
  );
  assert.equal(zero.total, 0);
  assert.equal(zero.payment_state, "paid");
  await s.invoicing.consider(r.reference);
  await s.workflow.cancel(r.reference);
  assert.equal((await invoices()).length, 0);
  assert.deepEqual(await invoiceAlerts(), []);
});

test("pre_launch rezervasyona ekstra eklenince düzeltme uyarısı gider, fatura kesilmez", async (t) => {
  // Düzeltme ve faturasız tahsilat uyarıları yalnız canlıda gider (test ortamı uyarı üretmez).
  const { s, book, pay, save, invoices, alerts, advance } = await setup(t, {
    NES_ENV: "production",
  });
  const r = await book([1], { pay: 150000, mode: "full", confirm: true });
  advance(HOUR);
  await save("draft");
  advance(HOUR);
  const extra = await s.workflow.addExtra(
    r.reference,
    { type: "other", label: "Öğle yemeği", amount: 25000 },
    { by: AGENT, notify: false },
  );
  assert.equal(extra.total, 175000);
  const [alert] = await alerts("invoice_correction");
  assert.ok(alert, "düzeltme uyarısı kuyrukta");
  assert.match(alert.subject, new RegExp(r.reference));
  assert.match(
    alert.body,
    /Faturada 1\.500,00 TL var, rezervasyon şimdi 1\.750,00 TL\. Düzeltmeyi NES Portal'da yapın\./,
  );
  assert.equal(
    alert.dedupe_key,
    `agency:ekip@rotakars.test:invoice-correction:production:${r.reference}:175000:false`,
  );
  assert.doesNotMatch(alert.subject, /Test ortamı/);
  assert.match(alert.action_url, new RegExp(`ref=${r.reference}$`));
  // Fark ödenince ek fatura kesilmez; kayıt pre_launch kalır, uyarı tekrarlanmaz.
  await pay(r, 25000);
  const list = await invoices();
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "pre_launch");
  assert.equal(list[0].billed_key, "150000:false");
  assert.equal((await alerts("invoice_correction")).length, 1);
  // Mod kapalıyken de düzeltme uyarısı gider (yalnız kuyruğa alma durur).
  await save("off");
  await s.workflow.cancel(r.reference);
  const all = await alerts("invoice_correction");
  assert.equal(all.length, 2);
  assert.ok(
    all.some((m) =>
      /Rezervasyon iptal edildi\. Faturayı NES Portal'da iptal edin ya da iade faturası kesin\./.test(
        m.body,
      ),
    ),
  );
});

test("kaporası alıkonarak iptal edilen rezervasyon faturasız tahsilat uyarısı üretir", async (t) => {
  const { s, book, pay, save, invoices, alerts, advance } = await setup(t, {
    NES_ENV: "production",
  });
  // Açılıştan önce kapora alınmış kayıt: tahsilat startsAt'tan önce, uyarı yok.
  const old = await book([2], { pay: 45000 });
  advance(HOUR);
  await save("draft");
  advance(HOUR);
  const r = await book([1], { pay: 45000 });
  await s.workflow.cancel(r.reference);
  await s.workflow.cancel(old.reference);
  let list = await alerts("invoice_unbilled");
  assert.equal(list.length, 1);
  assert.match(list[0].subject, new RegExp(r.reference));
  assert.match(list[0].body, /Faturasız tahsilat: 450,00 TL/);
  assert.equal(
    list[0].dedupe_key,
    `agency:ekip@rotakars.test:invoice-unbilled:production:${r.reference}:45000`,
  );
  assert.equal((await invoices()).length, 0, "fatura kaydı açılmaz");
  await s.invoicing.consider(r.reference);
  assert.equal(
    (await alerts("invoice_unbilled")).length,
    1,
    "aynı tutar için tek uyarı",
  );
  // Kısmi iade: kalan tahsilat için yeni uyarı; tam iade: uyarı yok.
  advance();
  await pay(r, 20000, "refund");
  list = await alerts("invoice_unbilled");
  assert.equal(list.length, 2);
  assert.ok(list.some((m) => /Faturasız tahsilat: 250,00 TL/.test(m.body)));
  await pay(r, 25000, "refund");
  assert.equal((await alerts("invoice_unbilled")).length, 2);
});

test("direct modu test ortamında 409, boş KDV oranıyla açma 409", async (t) => {
  const { s } = await setup(t);
  await assert.rejects(
    s.invoicing.saveSettings({ mode: "direct", vat: VAT }, OWNER),
    (e) => e.status === 409,
  );
  await assert.rejects(
    s.invoicing.saveSettings(
      {
        mode: "draft",
        vat: {
          ...VAT,
          transfer: { rate: null, exemption_code: "", exemption_reason: "" },
        },
      },
      OWNER,
    ),
    (e) => e.status === 409,
  );
  await assert.rejects(
    s.invoicing.saveSettings(
      {
        mode: "draft",
        vat: {
          ...VAT,
          tour_abroad: { rate: 0, exemption_code: "", exemption_reason: "" },
        },
      },
      OWNER,
    ),
    (e) => e.status === 409,
  );
  // Geçersiz oran şema hatasıdır.
  await assert.rejects(
    s.invoicing.saveSettings(
      { mode: "draft", vat: { ...VAT, other: { rate: 18 } } },
      OWNER,
    ),
    (e) => e.name === "ZodError",
  );
  let current = await s.invoicing.settings();
  assert.equal(current.mode, "off");
  assert.deepEqual(current.startsAt, { test: null, production: null });
  // Kapalı modda oranlar adım adım girilebilir.
  await s.invoicing.saveSettings(
    {
      mode: "off",
      vat: {
        tour_domestic: { rate: 10, exemption_code: "", exemption_reason: "" },
      },
    },
    OWNER,
  );
  current = await s.invoicing.settings();
  assert.equal(current.vat.tour_domestic.rate, 10);
  assert.equal(current.vat.transfer.rate, null);
  assert.equal(current.startsAt.test, null);
  // 0 oranlı kalem istisna kodu ve açıklamasıyla açılır.
  const opened = await s.invoicing.saveSettings(
    {
      mode: "draft",
      vat: {
        ...VAT,
        tour_abroad: {
          rate: 0,
          exemption_code: "301",
          exemption_reason: "Hizmet ihracatı",
        },
      },
    },
    OWNER,
  );
  assert.equal(opened.mode, "draft");
  assert.equal(opened.vat.tour_abroad.exemption_code, "301");
  assert.notEqual(opened.startsAt.test, null);
  // Canlı ortamda direkt mod seçilebilir; startsAt yalnız o ortama yazılır.
  const prod = await setup(t, { NES_ENV: "production" });
  const live = await prod.s.invoicing.saveSettings(
    { mode: "direct", vat: VAT },
    OWNER,
  );
  assert.equal(live.mode, "direct");
  assert.equal(live.startsAt.production, prod.now());
  assert.equal(live.startsAt.test, null);
  // Açıkken direkt ↔ taslak geçişi startsAt'ı değiştirmez.
  const liveStart = prod.now();
  prod.advance(HOUR);
  const toDraft = await prod.s.invoicing.saveSettings(
    { mode: "draft", vat: VAT },
    OWNER,
  );
  assert.equal(toDraft.mode, "draft");
  assert.equal(toDraft.startsAt.production, liveStart);
  prod.advance(HOUR);
  const toDirect = await prod.s.invoicing.saveSettings(
    { mode: "direct", vat: VAT },
    OWNER,
  );
  assert.equal(toDirect.startsAt.production, liveStart);
  // Geçersiz NES_ENV açılışta durdurur.
  await assert.rejects(
    openStore(":memory:", { env: { NES_ENV: "prod" } }),
    /NES_ENV must be test or production\./,
  );
});

test("özel iş tutarı ödenen tutara indirilince queued olur", async (t) => {
  const { s, save, invoices, advance, now } = await setup(t);
  await save("draft");
  advance();
  const start = new Date(now() + 72 * HOUR + 3 * HOUR).toISOString();
  const fields = {
    type: "private_transfer",
    title: "Havalimanı → Ani Ören Yeri",
    startDate: start.slice(0, 10),
    startTime: start.slice(11, 16),
    pickup: "Kars Harakani Havalimanı",
    destination: "Ani Ören Yeri",
    pax: 3,
    vehicle: "VIP Vito, şoförlü",
    amount: 350000,
    paymentMode: "deposit",
    name: "Ayşe Yılmaz",
    phone: "05551112233",
    email: "ayse@example.com",
  };
  const job = await s.customJobs.create(
    { ...fields, payment: { amount: 100000, method: "cash" } },
    AGENT,
  );
  assert.equal((await invoices()).length, 0);
  advance();
  await s.customJobs.update(
    job.reference,
    { ...fields, amount: 100000 },
    AGENT,
    {
      notify: false,
    },
  );
  const list = await invoices();
  assert.equal(list.length, 1);
  assert.equal(list[0].reservation_id, job.id);
  assert.equal(list[0].status, "queued");
});

test("consider hatası ödeme kaydını bozmaz", async (t) => {
  const { s, book, pay, save } = await setup(t);
  await save("draft");
  const errors = t.mock.method(console, "error", () => {});
  s.invoicing.consider = async () => {
    throw new Error("fatura işi çöktü");
  };
  const r = await book([1], { pay: 45000 });
  assert.equal(r.net_paid, 45000);
  const paid = await pay(r, 105000);
  assert.equal(paid.net_paid, 150000);
  assert.equal(await s.db.count("payment_ledger", { reservation_id: r.id }), 2);
  const logged = errors.mock.calls
    .map((c) => {
      try {
        return JSON.parse(c.arguments[0]);
      } catch {
        return null;
      }
    })
    .filter((x) => x?.job === "invoicing");
  assert.equal(logged.length, 2, "her iki tahsilatta da hata loglanır");
  assert.equal(logged[0].level, "error");
  assert.equal(logged[0].message, "fatura işi çöktü");
  assert.equal(await s.invoicing.recordFor(r.id), null);
});

test("panelden iadeyle iptal faturasız tahsilat uyarısı üretmez; kapora alıkonarak iptal üretir", async (t) => {
  let now = Date.parse("2026-10-17T06:00:00Z");
  const env = {
      ADMIN_PASSWORD: "ilk-kurulum-parolasi",
      SITE_URL: "https://rotakarsturizm.com",
      PAYMENT_PROVIDER: "test",
      AGENCY_EMAIL: "ekip@rotakars.test",
      // Faturasız tahsilat uyarısı yalnız canlıda gider.
      NES_ENV: "production",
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
      method: "POST",
      body: JSON.stringify(body),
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
  cookie = (
    await call("/admin/users", {
      email: "sahip@rotakars.test",
      name: "Sahip",
      password: "sahip-parolasi-2026",
      role: "owner",
    })
  ).cookie;
  const d = await store.departures.save({
    tourId: "ani-cildir",
    date: "2026-10-20",
    startTime: "09:00",
    pickup: "Kars Garı",
    guideName: "Rehber",
    guidePhone: "05550000000",
    price: 150000,
    vehicleModel: "vip-midibus",
    passengerSeats: 18,
    active: true,
  });
  await store.invoicing.saveSettings({ mode: "draft", vat: VAT }, OWNER);
  now += MINUTE;
  const book = (seat) =>
    store.adminReserve(
      {
        departureId: d.id,
        seats: [seat],
        name: "Ayşe Yılmaz",
        phone: "05551112233",
        email: "ayse@example.com",
        passengers: ["Yolcu " + seat],
        paymentMode: "deposit",
        notes: "",
        confirm: false,
        payment: { amount: 45000, method: "cash" },
      },
      AGENT,
    );
  const unbilled = async () =>
    (await store.db.find("notification_outbox", {})).filter(
      (m) => m.kind === "agency_invoice_unbilled",
    );
  const refunded = await book(1),
    kept = await book(2);
  // Kontrol anında kayıttaki net tahsilat.
  const calls = [];
  store.workflow.useInvoicing(async (reference) => {
    const r = await store.workflow.get(reference, { fresh: false });
    calls.push([reference, r.net_paid]);
    await store.invoicing.consider(reference);
  });
  // Kapora nakit olarak tümüyle iade edilir: kontrol, kapora kayıttayken hiç çalışmaz.
  const cancelled = await call(
    `/admin/reservations/${refunded.reference}/cancel`,
    { refund: { amount: 45000, method: "cash" } },
  );
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.json));
  assert.equal(cancelled.json.reservation.status, "cancelled");
  assert.equal(cancelled.json.reservation.net_paid, 0);
  assert.equal(cancelled.json.refund.status, "succeeded");
  assert.ok(calls.length >= 1);
  assert.deepEqual(
    calls.filter(([ref, net]) => ref !== refunded.reference || net !== 0),
    [],
  );
  assert.deepEqual(await unbilled(), []);
  // İadesiz iptal: kapora alıkonur, uyarı gider.
  calls.length = 0;
  const retained = await call(
    `/admin/reservations/${kept.reference}/cancel`,
    {},
  );
  assert.equal(retained.status, 200, JSON.stringify(retained.json));
  assert.deepEqual(calls, [[kept.reference, 45000]]);
  const list = await unbilled();
  assert.equal(list.length, 1);
  assert.match(list[0].subject, new RegExp(kept.reference));
  assert.match(list[0].body, /Faturasız tahsilat: 450,00 TL/);
});

// İkinci sefer: aynı tur, başka gün ve fiyat (taşıma toplamı değiştirir).
const secondDeparture = (s) =>
  s.departures.save({
    tourId: "ani-cildir",
    date: "2026-10-21",
    startTime: "09:00",
    pickup: "Kars Garı",
    guideName: "Rehber",
    guidePhone: "05550000000",
    price: 160000,
    vehicleModel: "vip-midibus",
    passengerSeats: 18,
    active: true,
  });

test("açılıştan önce tam ödenip toplamı artan rezervasyon açılışta eski tutarla pre_launch olur; fark sonra ödenince fatura kesilmez, düzeltme uyarısı gider", async (t) => {
  const { s, book, pay, save, invoices, alerts, advance } = await setup(t, {
    NES_ENV: "production",
  });
  // Açılıştan önce tam ödendi (muhasebeci faturayı elle kesti), sonra ekstra eklendi.
  const r = await book([1], { pay: 150000, mode: "full", confirm: true });
  advance(HOUR);
  await s.workflow.addExtra(
    r.reference,
    { type: "other", label: "Yemek", amount: 25000 },
    { by: AGENT, notify: false },
  );
  advance(HOUR);
  await save("draft");
  const rec = await s.invoicing.recordFor(r.id);
  assert.equal(rec.status, "pre_launch");
  assert.equal(rec.billed_total, 150000);
  assert.equal(rec.billed_key, "150000:false");
  // Fark açılıştan sonra ödenir: ikinci (otomatik) fatura yok, düzeltme uyarısı var.
  advance(HOUR);
  await pay(r, 25000);
  assert.deepEqual(
    (await invoices()).map((x) => [x.reservation_id, x.status, x.billed_total]),
    [[r.id, "pre_launch", 150000]],
  );
  const [alert] = await alerts("invoice_correction");
  assert.ok(alert, "düzeltme uyarısı kuyrukta");
  assert.match(
    alert.body,
    /Faturada 1\.500,00 TL var, rezervasyon şimdi 1\.750,00 TL\./,
  );
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 0 });
});

test("açılışta işaretlenmemiş, açılıştan önce tam ödenmiş rezervasyon tam ödenince kuyruğa girmez; o anki tutarla pre_launch olur", async (t) => {
  const { s, book, pay, save, invoices, alerts, advance } = await setup(t, {
    NES_ENV: "production",
  });
  // Açılıştan önce tam ödenip ekstra eklenen rezervasyon; açılış kaydı (ör. bu düzeltmeden önceki
  // bir açılış) onu işaretlememiş: kontrol tam ödeme anında toplam geçmişine bakar.
  const r = await book([1], { pay: 150000, mode: "full", confirm: true });
  // Açılıştan önce tam ödenip tümüyle iade edilen: açılışta net tahsilatı yok, işaretlenmez.
  const refunded = await book([2], {
    pay: 150000,
    mode: "full",
    confirm: true,
  });
  advance(HOUR);
  await s.workflow.addExtra(
    r.reference,
    { type: "other", label: "Yemek", amount: 25000 },
    { by: AGENT, notify: false },
  );
  await pay(refunded, 150000, "refund");
  advance(HOUR);
  await save("draft");
  await s.db.remove("invoices", { reservation_id: r.id });
  assert.equal(await s.invoicing.recordFor(refunded.id), null);
  advance(HOUR);
  await pay(r, 25000);
  const rec = await s.invoicing.recordFor(r.id);
  assert.equal(rec.status, "pre_launch");
  assert.equal(rec.billed_total, 150000);
  assert.equal(rec.billed_key, "150000:false");
  assert.equal((await alerts("invoice_correction")).length, 1);
  // Yeniden ödenen: aynı tutarla pre_launch, düzeltme uyarısı yok, kuyruk yok.
  await pay(refunded, 150000);
  const again = await s.invoicing.recordFor(refunded.id);
  assert.equal(again.status, "pre_launch");
  assert.equal(again.billed_total, 150000);
  assert.equal((await alerts("invoice_correction")).length, 1);
  assert.ok((await invoices()).every((x) => x.status === "pre_launch"));
});

test("kapora açılıştan önce, toplam değişiklikleri ve kalan ödeme sonra: kuyruğa girer", async (t) => {
  const { s, d, book, pay, save, invoices, advance } = await setup(t);
  const d2 = await secondDeparture(s);
  const r = await book([1], { pay: 45000 });
  advance(HOUR);
  // Başka sefere taşıma (toplam 1.600,00 TL) ve ekstra açılıştan önce.
  await s.workflow.move(r.reference, { departureId: d2.id, seats: [1] });
  await s.workflow.addExtra(
    r.reference,
    { type: "other", label: "Yemek", amount: 25000 },
    { by: AGENT, notify: false },
  );
  advance(HOUR);
  await save("draft");
  assert.equal((await invoices()).length, 0);
  advance(HOUR);
  // Açılıştan sonra ilk sefere geri taşınır (toplam 1.750,00 TL) ve kalan ödenir.
  const back = await s.workflow.move(r.reference, {
    departureId: d.id,
    seats: [2],
  });
  assert.equal(back.total, 175000);
  await pay(r, 175000 - 45000);
  const list = await invoices();
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "queued");
});

test("açılıştan önce ödemesi olup toplam geçmişi çıkarılamayan rezervasyon tam ödenince kuyruğa girmez, elle kontrole kalır", async (t) => {
  const { s, book, pay, save, invoices, alerts, advance } = await setup(t);
  const d2 = await secondDeparture(s);
  const r = await book([1], { pay: 45000 });
  advance(HOUR);
  await s.workflow.move(r.reference, { departureId: d2.id, seats: [1] });
  // Eski kayıt: sefer taşıma denetim kaydı tutarları yazmıyordu.
  await s.db
    .col("reservation_audit")
    .updateMany(
      { reservation_id: r.id, event: "moved" },
      { $unset: { "details.totalBefore": "", "details.totalAfter": "" } },
    );
  advance(HOUR);
  await save("draft");
  assert.equal((await invoices()).length, 0, "açılışta işaretlenmez");
  advance(HOUR);
  await pay(r, 160000 - 45000);
  const list = await invoices();
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "manual");
  assert.equal(
    list[0].last_error,
    "Açılıştan önce ödeme alınmıştı; NES Portal'da elle kesilmiş fatura olup olmadığını kontrol edin.",
  );
  const [problem] = await alerts("invoice_problem");
  assert.ok(problem, "ekibe bildirim");
  assert.match(problem.subject, new RegExp(r.reference));
  assert.ok(
    problem.body.includes(
      "Açılıştan önce ödeme alınmıştı; NES Portal'da elle kesilmiş fatura olup olmadığını kontrol edin.",
    ),
  );
  // Elle kontroldeki kayıt kendiliğinden işlenmez.
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 0 });
  // Ödemeleri açılıştan sonra olan aynı durumdaki rezervasyon etkilenmez.
  const later = await book([3]);
  await s.workflow.move(later.reference, { departureId: d2.id, seats: [3] });
  await s.db
    .col("reservation_audit")
    .updateMany(
      { reservation_id: later.id, event: "moved" },
      { $unset: { "details.totalBefore": "", "details.totalAfter": "" } },
    );
  advance(HOUR);
  await pay(later, 160000);
  assert.equal((await s.invoicing.recordFor(later.id)).status, "queued");
});

test("yeniden açılış kuyruktan çıkardığı ve duraklamada tam ödenen kayıtları tek bildirimle listeler; kişisel veri yazmaz", async (t) => {
  const { s, book, pay, save, alerts, advance, now } = await setup(t);
  const old = await book([1], { pay: 150000, mode: "full", confirm: true });
  advance(HOUR);
  const firstAt = now();
  await save("draft");
  let notices = await alerts("invoice_launch");
  assert.equal(notices.length, 1, "açılış bildirimi");
  assert.equal(
    notices[0].dedupe_key,
    `agency:ekip@rotakars.test:invoice-launch:test:${firstAt}`,
  );
  assert.ok(notices[0].body.includes(old.reference));
  assert.equal(
    (await s.invoicing.recordFor(old.id)).paused,
    false,
    "ilk açılışın kaydı duraklama kaydı değildir",
  );
  advance(HOUR);
  const waiting = await book([2], { pay: 150000, mode: "full", confirm: true });
  assert.equal((await s.invoicing.recordFor(waiting.id)).status, "queued");
  const partial = await book([3], { pay: 45000 });
  advance(HOUR);
  await save("off");
  advance(HOUR);
  await pay(partial, 105000);
  advance(HOUR);
  const resumedAt = now();
  await save("draft");
  notices = await alerts("invoice_launch");
  assert.equal(notices.length, 2);
  const notice = notices.find((n) => n.dedupe_key.endsWith(`:${resumedAt}`));
  assert.match(notice.subject, /yeniden açıldı: 2 rezervasyon/);
  assert.ok(notice.body.includes(waiting.reference));
  assert.ok(notice.body.includes(partial.reference));
  assert.ok(!notice.body.includes(old.reference));
  assert.match(notice.body, /Şimdi kes/);
  assert.doesNotMatch(
    JSON.stringify(notice),
    /Ayşe|Yılmaz|ayse@example\.com|05551112233/,
  );
  for (const r of [waiting, partial]) {
    const rec = await s.invoicing.recordFor(r.id);
    assert.equal(rec.status, "pre_launch");
    assert.equal(rec.paused, true);
  }
  // İşaretleme yapmayan açılış bildirim üretmez.
  advance(HOUR);
  await save("off");
  advance(HOUR);
  await save("draft");
  assert.equal((await alerts("invoice_launch")).length, 2);
});

test("test ortamında düzeltme ve faturasız tahsilat uyarısı gitmez; kart yine gösterir", async (t) => {
  const { s, book, save, invoiceAlerts, advance } = await setup(t);
  const billed = await book([1], { pay: 150000, mode: "full", confirm: true });
  advance(HOUR);
  await save("draft");
  advance(HOUR);
  await s.workflow.addExtra(
    billed.reference,
    { type: "other", label: "Yemek", amount: 25000 },
    { by: AGENT, notify: false },
  );
  const kept = await book([2], { pay: 45000 });
  await s.workflow.cancel(kept.reference);
  assert.deepEqual(
    (await invoiceAlerts()).map((m) => m.kind),
    ["agency_invoice_launch"],
  );
  assert.equal(
    (await s.invoicing.cardFor(billed.reference)).needs_correction,
    true,
  );
  assert.equal((await s.invoicing.cardFor(kept.reference)).unbilled, true);
});

test("açılıştan önceki toplam geçmişi: aynı andaki kayıtlar birlikte; tutarı yazılmamış ya da kopuk değişiklik belirsiz", async () => {
  const { paidBeforeLaunch } = await import("../server/invoicing.mjs");
  const pay = (at, amount, kind = "payment") => ({
    kind,
    amount,
    created_at: at,
  });
  const change = (at, before, after, event = "extra_added") => ({
    event,
    created_at: at,
    details: { totalBefore: before, totalAfter: after },
  });
  // Ödeme yok ya da yalnız açılıştan sonra: etkilenmez.
  assert.deepEqual(
    paidBeforeLaunch({ total: 1000, ledger: [pay(20, 1000)], audits: [] }, 10),
    { state: "none" },
  );
  // Kapora: hiç karşılanmadı.
  assert.deepEqual(
    paidBeforeLaunch(
      { total: 1000, ledger: [pay(1, 300), pay(20, 700)], audits: [] },
      10,
    ),
    { state: "none" },
  );
  // Tam ödendi, sonra toplam arttı: o anki toplam.
  assert.deepEqual(
    paidBeforeLaunch(
      {
        total: 1250,
        ledger: [pay(1, 1000)],
        audits: [change(2, 1000, 1250)],
      },
      10,
    ),
    { state: "held", total: 1000 },
  );
  // Aynı anda ödeme ve toplam artışı: anın sonundaki durum (karşılanmadı).
  assert.deepEqual(
    paidBeforeLaunch(
      {
        total: 1250,
        ledger: [pay(1, 1000)],
        audits: [change(1, 1000, 1250)],
      },
      10,
    ),
    { state: "none" },
  );
  // Aynı anda iki değişiklik, kayıt sırası ters: zincirden sıralanır.
  assert.deepEqual(
    paidBeforeLaunch(
      {
        total: 1500,
        ledger: [pay(1, 1000), pay(5, 500)],
        audits: [change(3, 1250, 1500), change(3, 1000, 1250)],
      },
      10,
    ),
    { state: "held", total: 1500 },
  );
  // Tutarı yazılmamış sefer taşıması ödemeden önce: sonraki toplam bilinir.
  const moved = (at, from = "d1", to = "d2") => ({
    event: "moved",
    created_at: at,
    details: { from, to, seats: [1] },
  });
  assert.deepEqual(
    paidBeforeLaunch(
      { total: 1600, ledger: [pay(3, 300)], audits: [moved(2)] },
      10,
    ),
    { state: "none" },
  );
  // Ödemeden sonra: ödeme anındaki toplam bilinmez.
  assert.deepEqual(
    paidBeforeLaunch(
      { total: 1600, ledger: [pay(1, 300)], audits: [moved(2)] },
      10,
    ),
    { state: "unknown" },
  );
  // Aynı seferde koltuk değişikliği toplamı değiştirmez.
  assert.deepEqual(
    paidBeforeLaunch(
      { total: 1600, ledger: [pay(1, 300)], audits: [moved(2, "d1", "d1")] },
      10,
    ),
    { state: "none" },
  );
  // Açılıştan sonraki taşıma, araya tutarlı bir değişiklik girmişse önceki geçmişi bozmaz.
  assert.deepEqual(
    paidBeforeLaunch(
      {
        total: 1600,
        ledger: [pay(1, 300)],
        audits: [change(12, 1000, 1100), moved(15)],
      },
      10,
    ),
    { state: "none" },
  );
  assert.deepEqual(
    paidBeforeLaunch(
      { total: 1600, ledger: [pay(1, 300)], audits: [moved(15)] },
      10,
    ),
    { state: "unknown" },
  );
  // Zincir kopuk (iki değişiklik arasında kaydı olmayan bir değişiklik): o aradaki toplam belirsiz.
  assert.deepEqual(
    paidBeforeLaunch(
      {
        total: 1600,
        ledger: [pay(3, 1100)],
        audits: [change(2, 1000, 1100), change(4, 1200, 1600)],
      },
      10,
    ),
    { state: "unknown" },
  );
  // Belirsizlikten önce tam ödendiyse o tutar alınır (çift fatura kesilmez).
  assert.deepEqual(
    paidBeforeLaunch(
      {
        total: 1600,
        ledger: [pay(1, 1000)],
        audits: [change(2, 1000, 1100), moved(3)],
      },
      10,
    ),
    { state: "held", total: 1000 },
  );
});
