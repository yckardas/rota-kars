// Otomatik fatura: ödeme başına kayıt, ayarlar, iade uyarısı ve tek seferlik geçiş (NES çağrısı
// yok). Yalnız online (kart) tahsilatlar kayıt açar; her kart ödemesi ayrı kayıttır. Faturalanmış
// ödemenin online iadesi ekibe uyarı verir, "Düzeltildi" ile kalkar. Fatura işindeki hata
// tahsilatı bozmaz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openStore } from "../server/store.mjs";
import { invoiceUuid } from "../server/invoice-ubl.mjs";
import { VAT_KEYS } from "../server/invoice-amounts.mjs";

const AGENT = { id: "ops-1", role: "operations", name: "Operasyon" };
const OWNER = { id: "owner-1", role: "owner", name: "Sahip" };
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const CARD = "online:vakifbank";
const VAT = Object.fromEntries(
  VAT_KEYS.map((k) => [
    k,
    { rate: 20, exemption_code: "", exemption_reason: "" },
  ]),
);
const SUPERSEDED_NOTE =
  "Kural değişikliği (2026-12-21) öncesi; NES'e gönderilmedi";
const NES_CHECK_NOTE =
  "Kural değişikliği (2026-12-21) öncesi; NES'e yükleme başlamıştı — NES Portal'da kontrol edin";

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
  // Tek koltuk 1.500,00 TL; kapora %30 = 450,00 TL. Panelden açılır (created_by dolu).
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
  // Panelden elle girilen tahsilat (nakit, havale, POS).
  const pay = (r, amount, kind = "payment", method = "cash") =>
    s.workflow.payment(r.reference, { amount, method, kind, by: AGENT });
  // Kart ödemesi ya da kart iadesi (ödeme bağlantısı / sanal POS); son kayıt döner.
  const card = async (r, amount, kind = "payment") => {
    const updated = await s.workflow.payment(r.reference, {
      amount,
      method: CARD,
      externalReference: "VB-" + randomUUID(),
      kind,
    });
    return { r: updated, entry: updated.ledger.at(-1) };
  };
  const save = (mode, vat = VAT) =>
    s.invoicing.saveSettings({ mode, vat }, OWNER);
  const invoices = () =>
    s.db.col("invoices").find({}).sort({ created_at: 1, _id: 1 }).toArray();
  const alerts = async (kind) =>
    (await s.db.find("notification_outbox", {})).filter(
      (m) => m.kind === "agency_" + kind,
    );
  const invoiceAlerts = async () =>
    (await s.db.find("notification_outbox", {})).filter((m) =>
      String(m.kind).startsWith("agency_invoice"),
    );
  // İşleyicinin kestiği faturanın yerine (NES yok): kayıt kesilmiş olur.
  const issue = (entry, status = "issued") =>
    s.db.update(
      "invoices",
      { payment_id: entry.id },
      { status, number: "RKT2026000000001", issued_at: now },
    );
  return {
    s,
    d,
    now: () => now,
    advance: (ms = MINUTE) => (now += ms),
    book,
    pay,
    card,
    save,
    issue,
    invoices,
    alerts,
    invoiceAlerts,
  };
}

test("mod kapalıyken ve startsAt öncesindeki kart ödemesi kayıt açmaz", async (t) => {
  const { s, book, card, save, invoices, advance, now } = await setup(t);
  const settings = await s.invoicing.settings();
  assert.equal(settings.mode, "off");
  assert.deepEqual(settings.startsAt, { test: null, production: null });
  assert.equal(settings.vat.transfer.rate, null);
  // Hiç açılmamışken.
  const a = await book([1]);
  await card(a, 45000);
  assert.equal((await invoices()).length, 0);
  // Açılıştan önceki ödeme, açılıştan sonra kontrol edilse de faturalanmaz.
  advance();
  await save("draft");
  await s.invoicing.consider(a.reference);
  assert.equal((await invoices()).length, 0);
  // Açılıp yeniden kapatılınca da kart ödemesi kuyruğa girmez.
  advance();
  await save("off");
  advance();
  const b = await book([2]);
  await card(b, 150000);
  await s.invoicing.consider(b.reference);
  assert.equal((await invoices()).length, 0);
  // Yeniden açılış startsAt'ı ileri alır: kapalıyken alınan ödeme faturalanmaz.
  advance();
  const reopened = await save("draft");
  assert.equal(reopened.startsAt.test, now());
  await s.invoicing.consider(b.reference);
  assert.equal((await invoices()).length, 0);
});

test("açılış yalnız startsAt yazar; açıkken yapılan kayıt startsAt'ı değiştirmez", async (t) => {
  const { s, book, save, invoices, advance, now } = await setup(t);
  // Açılıştan önce tam ödenmiş rezervasyon işaretlenmez (pre_launch yok).
  await book([1], { pay: 150000, mode: "full", confirm: true });
  advance(HOUR);
  const startedAt = now();
  const saved = await save("draft");
  assert.equal(saved.mode, "draft");
  assert.deepEqual(saved.startsAt, { test: startedAt, production: null });
  assert.equal((await invoices()).length, 0);
  assert.deepEqual(
    (await s.db.find("notification_outbox", {})).filter(
      (m) => m.kind === "agency_invoice_launch",
    ),
    [],
  );
  // Mod açıkken yalnız KDV oranı değişir: startsAt aynı kalır.
  advance(HOUR);
  const vatOnly = await save("draft", {
    ...VAT,
    other: { rate: 10, exemption_code: "", exemption_reason: "" },
  });
  assert.equal(vatOnly.vat.other.rate, 10);
  assert.deepEqual(vatOnly.startsAt, { test: startedAt, production: null });
  // Kapalıdan yeniden açılış startsAt'ı ileri alır.
  advance(HOUR);
  await save("off");
  advance(HOUR);
  const resumedAt = now();
  const resumed = await save("draft");
  assert.deepEqual(resumed.startsAt, { test: resumedAt, production: null });
  // Geçiş anı ayarlarda kalır.
  assert.equal(typeof resumed.migratedAt, "number");
});

test("kart ödemesi kayıt açar; nakit, havale ve POS açmaz", async (t) => {
  const { s, book, pay, card, save, invoices, advance, now } = await setup(t);
  await save("draft");
  advance();
  const r = await book([1, 2]);
  assert.ok(r.created_by, "panelden açılmış rezervasyon");
  await pay(r, 10000, "payment", "cash");
  await pay(r, 10000, "payment", "bank_transfer");
  await pay(r, 10000, "payment", "pos");
  assert.equal(
    (await invoices()).length,
    0,
    "elle girilen tahsilat kayıt açmaz",
  );
  advance(HOUR);
  const paidAt = now();
  // Ödeme bağlantısıyla gelen kart ödemesi.
  const { entry } = await card(r, 45000);
  const list = await invoices();
  assert.equal(list.length, 1);
  const [rec] = list;
  assert.equal(rec._id, `test:pay:${entry.id}`);
  assert.equal(rec.payment_id, entry.id);
  assert.equal(rec.payment_amount, 45000);
  assert.equal(rec.payment_at, paidAt);
  assert.equal(rec.reservation_id, r.id);
  assert.equal(rec.reference, r.reference);
  assert.equal(rec.env, "test");
  assert.equal(rec.uuid, invoiceUuid(entry.id, "test"));
  assert.notEqual(rec.uuid, invoiceUuid(r.id, "test"));
  assert.equal(rec.status, "queued");
  assert.equal(rec.mode, "draft");
  assert.equal(rec.created_at, paidAt);
  assert.equal(rec.first_at, paidAt);
  assert.equal(rec.next_attempt_at, paidAt);
  assert.equal(rec.attempts, 0);
  assert.equal(rec.number, null);
  assert.deepEqual(await s.invoicing.recordsFor(r.id), [rec]);
  assert.equal(s.invoicing.recordFor, undefined, "recordFor kaldırıldı");
  // Kart iadesi kayıt açmaz.
  await card(r, 5000, "refund");
  assert.equal((await invoices()).length, 1);
});

test("kapora ve kalan kartla: iki kayıt; kapora kartla, kalan nakit: tek kayıt", async (t) => {
  const { s, book, pay, card, save, invoices, advance } = await setup(t);
  await save("draft");
  advance();
  const both = await book([1]);
  const first = await card(both, 45000);
  advance(HOUR);
  const second = await card(both, 105000);
  assert.equal(second.r.net_paid, 150000);
  const records = await s.invoicing.recordsFor(both.id);
  assert.deepEqual(
    records.map((x) => [x.payment_id, x.payment_amount, x.status]),
    [
      [first.entry.id, 45000, "queued"],
      [second.entry.id, 105000, "queued"],
    ],
  );
  assert.notEqual(records[0].uuid, records[1].uuid);
  const mixed = await book([2]);
  const deposit = await card(mixed, 45000);
  advance(HOUR);
  await pay(mixed, 105000);
  assert.deepEqual(
    (await s.invoicing.recordsFor(mixed.id)).map((x) => [
      x.payment_id,
      x.payment_amount,
    ]),
    [[deposit.entry.id, 45000]],
  );
  assert.equal((await invoices()).length, 3);
});

test("kanca ve consider tekrarlanınca aynı ödeme için tek kayıt açılır", async (t) => {
  const { s, book, card, save, invoices, advance } = await setup(t);
  await save("draft");
  advance();
  const calls = [];
  s.workflow.useInvoicing(async (reference) => {
    calls.push({ reference, inTransaction: s.db.inTransaction() });
    await s.invoicing.consider(reference);
  });
  const r = await book([1]);
  calls.length = 0;
  const { entry } = await card(r, 45000);
  assert.deepEqual(calls, [{ reference: r.reference, inTransaction: false }]);
  await s.invoicing.consider(r.reference);
  await Promise.all([
    s.invoicing.consider(r.reference),
    s.invoicing.consider(r.reference),
  ]);
  const list = await invoices();
  assert.equal(list.length, 1);
  assert.equal(list[0].payment_id, entry.id);
  // Geri alınan işlemdeki kart ödemesi kancayı çalıştırmaz, kayıt açmaz.
  const other = await book([2]);
  calls.length = 0;
  await assert.rejects(
    s.db.transaction(async () => {
      await s.workflow.payment(other.reference, {
        amount: 45000,
        method: CARD,
        externalReference: "VB-yarida",
        by: AGENT,
      });
      throw new Error("işlem yarıda kaldı");
    }),
    /işlem yarıda kaldı/,
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(await s.invoicing.recordsFor(other.id), []);
});

test("okunamayan ayar alanı varsayılanla tamamlanır; mod ve startsAt korunur", async (t) => {
  const { s, book, card, save, advance, now } = await setup(t);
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
  // Fatura işi durmaz: kart ödemesi kuyruğa girer.
  advance();
  const r = await book([1]);
  await card(r, 45000);
  const [rec] = await s.invoicing.recordsFor(r.id);
  assert.equal(rec.status, "queued");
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

test("consider hatası ödeme kaydını bozmaz", async (t) => {
  const { s, book, card, save } = await setup(t);
  await save("draft");
  const errors = t.mock.method(console, "error", () => {});
  s.invoicing.consider = async () => {
    throw new Error("fatura işi çöktü");
  };
  const r = await book([1]);
  await card(r, 45000);
  const { r: paid } = await card(r, 105000);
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
  assert.deepEqual(await s.invoicing.recordsFor(r.id), []);
});

test("faturalanmış kart ödemesinin iadesi uyarı verir; Düzeltildi kaldırır; ikinci iade yeniden uyarır", async (t) => {
  const { s, book, pay, card, save, issue, alerts, advance } = await setup(t, {
    NES_ENV: "production",
  });
  await save("draft");
  advance();
  const r = await book([1]);
  const deposit = await card(r, 45000);
  await pay(r, 30000);
  // Sırada (kesilmemiş) kayıt varken iade uyarı vermez.
  await card(r, 1000, "refund");
  assert.deepEqual(await alerts("invoice_refund"), []);
  let state = await s.invoicing.refundState(await s.workflow.get(r.reference));
  assert.deepEqual(state, {
    billedOnline: 0,
    refundedOnline: 1000,
    acknowledged: 0,
    pending: 0,
  });
  // Fatura kesildi; işleyici kesince consider yeniden çağrılır ve uyarı çıkar.
  await issue(deposit.entry);
  await s.invoicing.consider(r.reference);
  let list = await alerts("invoice_refund");
  assert.equal(list.length, 1);
  assert.match(list[0].subject, new RegExp(r.reference));
  assert.ok(
    list[0].body.includes(
      "Kartla ödenen 450,00 TL'nin faturası kesildi, 10,00 TL iade edildi. NES Portal'da faturayı iptal edin ya da iade faturası düzenleyin.",
    ),
    list[0].body,
  );
  assert.equal(
    list[0].dedupe_key,
    `agency:ekip@rotakars.test:invoice-refund:production:${r.reference}:1000`,
  );
  assert.doesNotMatch(list[0].subject, /Test ortamı/);
  assert.match(list[0].action_url, new RegExp(`ref=${r.reference}$`));
  // Nakit iade sayılmaz; yinelenen kontrol yeni bildirim üretmez.
  advance();
  await pay(r, 5000, "refund");
  await s.invoicing.consider(r.reference);
  assert.equal((await alerts("invoice_refund")).length, 1);
  // Yeni kart iadesi: tutar değişti, yeni uyarı.
  advance();
  await card(r, 19000, "refund");
  list = await alerts("invoice_refund");
  assert.equal(list.length, 2);
  assert.ok(
    list.some((m) =>
      m.body.includes(
        "Kartla ödenen 450,00 TL'nin faturası kesildi, 200,00 TL iade edildi.",
      ),
    ),
  );
  state = await s.invoicing.refundState(await s.workflow.get(r.reference));
  assert.deepEqual(state, {
    billedOnline: 45000,
    refundedOnline: 20000,
    acknowledged: 0,
    pending: 20000,
  });
  // Düzeltildi: onaylanan iade rezervasyonda tutulur, denetim kaydı yazılır.
  advance();
  await s.invoicing.markCorrected(
    r.reference,
    { note: "İade faturası kesildi" },
    OWNER,
  );
  const stored = await s.db.one("reservations", { _id: r.id });
  assert.equal(stored.invoice_refund_ack, 20000);
  state = await s.invoicing.refundState(await s.workflow.get(r.reference));
  assert.equal(state.acknowledged, 20000);
  assert.equal(state.pending, 0);
  const audit = (await s.workflow.audit(r.reference)).filter(
    (a) => a.event === "invoice_refund_corrected",
  );
  assert.equal(audit.length, 1);
  assert.equal(audit[0].details.note, "İade faturası kesildi");
  assert.equal(audit[0].details.acknowledged, 20000);
  assert.deepEqual(audit[0].details.by, { id: "owner-1", name: "Sahip" });
  // Bekleyen düzeltme yokken 409.
  await assert.rejects(
    s.invoicing.markCorrected(r.reference, { note: "tekrar" }, OWNER),
    (e) => e.status === 409,
  );
  await s.invoicing.consider(r.reference);
  assert.equal((await alerts("invoice_refund")).length, 2);
  // İkinci iade yeniden uyarır.
  advance();
  await card(r, 5000, "refund");
  list = await alerts("invoice_refund");
  assert.equal(list.length, 3);
  assert.ok(
    list.some((m) =>
      m.body.includes(
        "Kartla ödenen 450,00 TL'nin faturası kesildi, 250,00 TL iade edildi.",
      ),
    ),
  );
  state = await s.invoicing.refundState(await s.workflow.get(r.reference));
  assert.equal(state.pending, 5000);
});

test("iade uyarısı faturalanan tutarla sınırlı; test ortamında bildirim gitmez", async (t) => {
  const { s, book, card, save, issue, invoiceAlerts, advance } = await setup(t);
  await save("draft");
  advance();
  const r = await book([1]);
  const deposit = await card(r, 45000);
  await card(r, 105000);
  // Yalnız kapora faturalandı (kalanın kaydı sırada); iade kalanınkini de aşıyor.
  await issue(deposit.entry, "draft");
  await card(r, 100000, "refund");
  const state = await s.invoicing.refundState(
    await s.workflow.get(r.reference),
  );
  assert.deepEqual(state, {
    billedOnline: 45000,
    refundedOnline: 100000,
    acknowledged: 0,
    pending: 45000,
  });
  assert.deepEqual(await invoiceAlerts(), []);
  await s.invoicing.markCorrected(r.reference, { note: "İptal edildi" }, OWNER);
  assert.equal(
    (await s.db.one("reservations", { _id: r.id })).invoice_refund_ack,
    45000,
  );
});

test("geçiş: eski kayıtlar superseded olur, kesilmiş kalır; startsAt ilerler; ikinci çalışma değişiklik yapmaz", async (t) => {
  const { s, book, card, save, invoices, advance, now } = await setup(t);
  await save("draft");
  const startedAt = now();
  advance(HOUR);
  const rows = [];
  for (const [seat, status, extra = {}] of [
    [1, "failed"],
    [2, "queued"],
    [3, "pre_launch"],
    [4, "issued"],
    [5, "manual_issued"],
    [6, "draft"],
    // Yüklemesi başlamış (NES'te belgesi olabilir) ya da gönderilmekte olan eski kayıtlar.
    [7, "failed", { uploaded_at: now() }],
    [8, "manual", { uploaded_at: now(), doc_type: "earsiv" }],
    [9, "sending", { lease_until: now() + HOUR, lease_token: "canli-kira" }],
    [10, "dry", { uploaded_at: null }],
  ]) {
    const r = await book([seat]);
    rows.push({ r, status, extra });
  }
  // Eski model: rezervasyon başına kayıt ve (reservation_id, env) benzersiz indeksi.
  await s.db.col("invoices").dropIndex("payment_id_1_env_1");
  await s.db
    .col("invoices")
    .createIndex({ reservation_id: 1, env: 1 }, { unique: true });
  for (const { r, status, extra } of rows)
    await s.db.insert("invoices", `test:${r.id}`, {
      reservation_id: r.id,
      reference: r.reference,
      env: "test",
      uuid: invoiceUuid(r.id, "test"),
      status,
      billed_total: status === "queued" ? null : 150000,
      note: null,
      created_at: now(),
      ...extra,
    });
  await s.db
    .col("integration_settings")
    .updateOne({ _id: "invoicing" }, { $unset: { "body.migratedAt": "" } });
  assert.equal((await s.invoicing.settings()).migratedAt, null);
  advance(HOUR);
  const migratedAt = now();
  await s.invoicing.migrateToPaymentInvoices(migratedAt);
  const byId = new Map((await invoices()).map((x) => [x.reservation_id, x]));
  for (const { r, status, extra } of rows) {
    const rec = byId.get(r.id);
    if (["issued", "manual_issued", "draft"].includes(status)) {
      assert.equal(rec.status, status);
      assert.equal(rec.note, null);
      assert.equal(rec.nes_check, undefined);
      continue;
    }
    const check = Boolean(extra.uploaded_at) || status === "sending";
    assert.equal(rec.status, "superseded", status);
    assert.equal(rec.superseded_from, status);
    assert.equal(rec.note, check ? NES_CHECK_NOTE : SUPERSEDED_NOTE, status);
    assert.equal(rec.nes_check, check, status);
    assert.equal(rec.lease_until, 0);
    assert.equal(rec.lease_token, null);
  }
  // NES'te kontrol gerektirenler "Fatura sorunlu" filtresinde kalır; ötekiler düşer.
  const problems = await s.invoicing.problemIds(
    await Promise.all(rows.map(({ r }) => s.workflow.get(r.reference))),
  );
  assert.deepEqual(
    rows
      .filter(({ r }) => problems.has(r.id))
      .map(({ status }) => status)
      .sort(),
    ["failed", "manual", "sending"],
  );
  assert.ok(problems.has(rows.find((x) => x.extra.uploaded_at).r.id));
  assert.ok(!problems.has(rows[0].r.id), "yüklenmemiş eski hata düşer");
  const settings = await s.invoicing.settings();
  assert.ok(migratedAt > startedAt);
  assert.equal(settings.startsAt.test, migratedAt);
  assert.equal(settings.migratedAt, migratedAt);
  const indexes = (await s.db.col("invoices").indexes()).map((i) => i.name);
  assert.ok(!indexes.includes("reservation_id_1_env_1"), indexes.join());
  assert.ok(indexes.includes("payment_id_1_env_1"), indexes.join());
  // İkinci çalışma hiçbir şeyi değiştirmez.
  const before = await invoices();
  advance(HOUR);
  await s.invoicing.migrateToPaymentInvoices(now());
  assert.deepEqual(await invoices(), before);
  assert.deepEqual(await s.invoicing.settings(), settings);
  assert.equal(
    (await invoices()).filter((x) => x.nes_check === true).length,
    3,
    "ikinci çalışma notları ve bayrağı değiştirmez",
  );
  // Aynı rezervasyonun (eski kesilmiş kaydı olan) iki kart ödemesi ayrı kayıt açar.
  advance();
  const issuedRow = rows.find((x) => x.status === "issued").r;
  await card(issuedRow, 45000);
  advance();
  await card(issuedRow, 105000);
  const records = await s.invoicing.recordsFor(issuedRow.id);
  assert.deepEqual(
    records.map((x) => [x.status, x.payment_amount ?? null]),
    [
      ["issued", null],
      ["queued", 45000],
      ["queued", 105000],
    ],
  );
  // Eski kesilmiş kayıt (ödeme tutarı yok) kesilen tutarıyla (billed_total) faturalanan tutara
  // girer: kart iadesi düzeltme uyarısı verir.
  await card(issuedRow, 10000, "refund");
  const refund = await s.invoicing.refundState(
    await s.workflow.get(issuedRow.reference),
  );
  assert.equal(refund.billedOnline, 150000);
  assert.equal(refund.pending, 10000);
});

test("geçiş mod kapalıyken startsAt'a dokunmaz; ilk kurulumda bir kez çalışır", async (t) => {
  const { s, save, advance, now } = await setup(t);
  // Kurulumda çalıştı: ayarlar yoksa varsayılanlarla geçiş anı yazılır.
  const fresh = await s.invoicing.settings();
  assert.equal(fresh.migratedAt, now());
  assert.equal(fresh.mode, "off");
  advance();
  await save("draft");
  advance();
  await save("off");
  const offStart = (await s.invoicing.settings()).startsAt.test;
  await s.db
    .col("integration_settings")
    .updateOne({ _id: "invoicing" }, { $unset: { "body.migratedAt": "" } });
  advance(HOUR);
  await s.invoicing.migrateToPaymentInvoices(now());
  const after = await s.invoicing.settings();
  assert.equal(after.startsAt.test, offStart);
  assert.equal(after.migratedAt, now());
});
