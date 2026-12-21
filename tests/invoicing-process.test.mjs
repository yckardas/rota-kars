// Fatura işleyicisi: online (kart) ödeme başına kuyruk kaydını sahte NES'e gönderir (tutar
// ödemenin tutarı), geçici hatada yeniden dener, NES'te zaten olan belgeyi sahiplenir (ikinci
// yükleme yok), taslakları yoklar, iade edilen ya da tahsilat kaydı kaybolan ödemenin kaydını
// kapatır ve kaydı kaçan kart ödemelerini tarar. Sahte NES, openStore'un nesFetch seçeneğiyle
// verilir.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openStore } from "../server/store.mjs";
import { invoiceUuid } from "../server/invoice-ubl.mjs";
import { VAT_KEYS } from "../server/invoice-amounts.mjs";
import { invoiceInfoSchema, sealInvoiceInfo } from "../server/invoice-info.mjs";
import { piiCipher } from "../server/pii.mjs";

const KEY = "nes-test-key-SECRET-123";
const AGENT = { id: "ops-1", role: "operations", name: "Operasyon" };
const OWNER = { id: "owner-1", role: "owner", name: "Sahip" };
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SELLER_VKN = "7351872966";
const CARD = "online:vakifbank";
const VOID_NOTE = "Ödeme kaydı bulunamadı";
const REFUNDED_NOTE = "Ödeme faturalanmadan iade edildi";
const GB = "urn:mail:defaultgb@rotakarsturizm.example";
const VAT = Object.fromEntries(
  VAT_KEYS.map((k) => [
    k,
    { rate: 20, exemption_code: "", exemption_reason: "" },
  ]),
);
const LOOKUP_FAILED = "Mükellefiyet doğrulanamadı; NES Portal'dan elle kesin";
const CUT_BY_HAND =
  'Faturayı NES Portal\'da kesin, ardından panelde "Faturası elle kesildi" olarak işaretleyin.';
const CHECK_DOCUMENT =
  'NES Portal\'da belgenin durumunu kontrol edin; belge yoksa "Tekrar dene" ya da "Faturası elle kesildi" kullanın.';
const COMPANY = {
  title: "Kuzey Turizm A.Ş.",
  taxNo: "987 654-3209",
  taxOffice: "Kars",
  address: "Faik Bey Cad. No: 5",
  district: "Merkez",
  city: "Kars",
};

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
/** İlk `<name …>değer</name>` değeri. */
const tag = (xml, name) =>
  new RegExp(`<${name}(?: [^>]*)?>([^<]*)</${name}>`).exec(xml)?.[1] ?? null;
const uuidOf = (xml) => tag(xml, "cbc:UUID");
/** Rezervasyonun son kart ödemesi (tahsilat kaydı). */
const cardOf = (r) =>
  r.ledger
    .filter((p) => p.kind === "payment" && p.method.startsWith("online:"))
    .at(-1);
/** XML'deki kalemlerin KDV dahil tutarları (kuruş): LineExtensionAmount + TaxAmount. */
const lineTotals = (xml) =>
  [...xml.matchAll(/<cac:InvoiceLine>(.*?)<\/cac:InvoiceLine>/g)].map(
    ([, line]) =>
      Math.round(Number(tag(line, "cbc:LineExtensionAmount")) * 100) +
      Math.round(Number(tag(line, "cbc:TaxAmount")) * 100),
  );

/**
 * Bellek içi NES: yüklenen belgeyi UUID'siyle tutar, find (liste ve taslak), mükellef ve
 * gönderici etiketi, hesap kimliği ve e-posta uçlarını yanıtlar. `on(route, ...)` sıradaki
 * çağrıları bir kez, `always(route, fn)` her zaman yönlendirir; yönlendirici gerçek işleyiciyi
 * `real()` ile çağırabilir (NES yüklemeyi yapmış ama yanıt kaybolmuş gibi).
 */
function fakeNes() {
  const docs = new Map(),
    // Yüklenmiş belgelerin SourceAppRecordId'leri: NES aynı kimliği var olan belge sayar.
    recordIds = new Set(),
    calls = [],
    once = {},
    always = {};
  let seq = 0;
  const nes = {
    docs,
    calls,
    emails: [],
    identity: [{ id: "i-1", schemeId: "VKN", value: SELLER_VKN }],
    registered: new Map(),
    gb: GB,
    // NES'te tanımlı belge serileri (GET .../definitions/series?status=Active).
    series: [{ serie: "RKA", isDefault: true, activeStatus: "Active" }],
    on: (route, ...fns) => (once[route] ||= []).push(...fns),
    always: (route, fn) => (always[route] = fn),
    uploads: () => calls.filter((c) => c.route.endsWith("/uploads/document")),
    routes: () => calls.map((c) => c.route),
    /** NES Portal'da taslak gönderilir: numara alır ve imzalanır. */
    approve(uuid) {
      const doc = docs.get(uuid);
      doc.draft = false;
      doc.number = `RKA2026${String(++seq).padStart(9, "0")}`;
      doc.status = "Signed";
    },
  };
  const list = (doc) =>
    doc.docType === "efatura"
      ? {
          id: doc.uuid,
          documentNumber: doc.number,
          payableAmount: doc.payable / 100,
          outgoingStatus: doc.status,
        }
      : {
          id: doc.uuid,
          documentNumber: doc.number,
          payableAmount: doc.payable / 100,
          isCanceled: Boolean(doc.canceled),
          archiveDocumentStatus: doc.status,
        };
  async function handle(url, init, call) {
    const path = url.pathname,
      method = init.method || "GET";
    const upload = /^\/(earchive|einvoice)\/v1\/uploads\/document$/.exec(path);
    if (method === "POST" && upload) {
      // Canlı NES boş belge numarasını şematron hatasıyla reddeder (2026-12-19).
      if (!/^[A-Z0-9]{3}$/.test(tag(call.xml, "cbc:ID") ?? ""))
        return json(422, {
          message: "HATALI ISTEK",
          errors: [
            {
              code: "1000",
              description: "SCHEMATRON_CHECK_RESULT_HAS_FAILED",
              detail: "DOKUMAN NUMARASI (<cbc:ID>) GECERSIZ",
            },
          ],
        });
      // Canlı NES e-Arşivde gönderim tipini SEND_TYPE koduyla ister (2026-12-21).
      if (
        upload[1] === "earchive" &&
        !/<cbc:ID>(ELEKTRONIK|KAGIT)<\/cbc:ID><cbc:IssueDate>[^<]*<\/cbc:IssueDate><cbc:DocumentTypeCode>SEND_TYPE</.test(
          call.xml,
        )
      )
        return json(422, {
          message: "HATALI ISTEK",
          errors: [
            {
              code: "1000",
              description: "SCHEMATRON_CHECK_RESULT_HAS_FAILED",
              detail: "GONDERIM TIPI GECERSIZ : SEND_TYPE",
            },
          ],
        });
      const uuid = uuidOf(call.xml);
      if (docs.has(uuid) || recordIds.has(call.form.SourceAppRecordId))
        return json(422, {
          errors: [{ code: "15", description: "RECORD_EXISTS" }],
        });
      recordIds.add(call.form.SourceAppRecordId);
      const direct = call.form.IsDirectSend === "true",
        docType = upload[1] === "earchive" ? "earsiv" : "efatura";
      const doc = {
        uuid,
        docType,
        draft: !direct,
        number: direct ? `RKA2026${String(++seq).padStart(9, "0")}` : "",
        payable: Math.round(Number(tag(call.xml, "cbc:PayableAmount")) * 100),
        status: direct
          ? docType === "efatura"
            ? "EnvelopeHasBeenTransferredToReceiverSuccessfully"
            : "Signed"
          : "",
      };
      docs.set(uuid, doc);
      return json(200, { uuid, documentNumber: doc.number });
    }
    const found =
      /^\/(earchive\/v1\/invoices|einvoice\/v1\/outgoing\/invoices)(\/drafts)?$/.exec(
        path,
      );
    if (method === "GET" && found) {
      const doc = docs.get(url.searchParams.get("uuid"));
      const docType = found[1].startsWith("earchive") ? "earsiv" : "efatura";
      const hit =
        doc && doc.docType === docType && doc.draft === Boolean(found[2]);
      return json(200, { data: hit ? [list(doc)] : [] });
    }
    if (
      method === "GET" &&
      /^\/(earchive|einvoice)\/v1\/definitions\/series$/.test(path)
    )
      return json(200, nes.series);
    const alias = /^\/einvoice\/v1\/users\/(\d+)\/(Pk|Gb)$/.exec(path);
    if (alias) {
      const value =
        alias[2] === "Gb"
          ? alias[1] === SELLER_VKN && nes.gb
          : nes.registered.get(alias[1]);
      return value
        ? json(200, { identifier: alias[1], aliases: [{ alias: value }] })
        : json(404, {});
    }
    if (path === "/general/v1/management/identifications")
      return json(200, nes.identity);
    if (method === "POST" && path === "/earchive/v1/invoices/email/send") {
      nes.emails.push(JSON.parse(init.body));
      return new Response("", { status: 200 });
    }
    return json(404, {});
  }
  nes.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const call = {
      route: `${init.method || "GET"} ${url.pathname}`,
      url: String(input),
      auth: init.headers?.Authorization ?? null,
    };
    if (init.body instanceof FormData) {
      call.form = Object.fromEntries(
        [...init.body.entries()].filter(([k]) => k !== "File"),
      );
      call.xml = await init.body.get("File").text();
    }
    calls.push(call);
    const real = () => handle(url, init, call);
    const next = once[call.route]?.shift() ?? always[call.route];
    return next ? next(real, call) : real();
  };
  return nes;
}

async function setup(t, { key = true, nesEnv = "test" } = {}) {
  let now = Date.parse("2026-10-17T06:00:00Z");
  const nes = fakeNes();
  const s = await openStore(":memory:", {
    clock: () => now,
    env: {
      AGENCY_EMAIL: "ekip@rotakars.test",
      PUBLIC_BASE_URL: "https://rotakars.test",
      NES_ENV: nesEnv,
      ...(key ? { NES_API_KEY: KEY } : {}),
    },
    nesFetch: nes.fetch,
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
  await s.invoicing.saveSettings({ mode: "draft", vat: VAT }, OWNER);
  now += MINUTE;
  // Panelden açılıp tamamı kartla (ödeme bağlantısı) ödenen rezervasyon: koltuk başı 1.500,00
  // TL; kart ödemesinin kaydı commit sonrası kuyrukta. method ile nakit/havale/POS da verilebilir.
  const book = (
    seats,
    {
      name = "Ayşe Nur Yılmaz",
      email = "ayse@example.com",
      amount = 150000 * seats.length,
      method = CARD,
    } = {},
  ) =>
    s.adminReserve(
      {
        departureId: d.id,
        seats,
        name,
        phone: "05551112233",
        email,
        passengers: seats.map((n) => "Yolcu " + n),
        paymentMode: "full",
        notes: "",
        confirm: amount >= 150000 * seats.length,
        payment: { amount, method },
      },
      AGENT,
    );
  // Sonraki tahsilat ya da iade: kartla (sanal POS) ya da panelden elle; güncel rezervasyon döner.
  const pay = (r, amount, { method = CARD, kind = "payment" } = {}) =>
    s.workflow.payment(r.reference, {
      amount,
      method,
      kind,
      ...(method.startsWith("online:")
        ? { externalReference: "VB-" + randomUUID() }
        : { by: AGENT }),
    });
  // Rezervasyonun kayıtları (ödeme anına göre) ve son kaydı.
  const records = (r) => s.invoicing.recordsFor(r.id);
  const record = async (r) => (await records(r)).at(-1) ?? null;
  const setCompany = (r, info) =>
    s.db.update(
      "reservations",
      { _id: r.id },
      {
        invoice_info: sealInvoiceInfo(
          invoiceInfoSchema().parse({ type: "company", ...info }),
          piiCipher({}),
        ),
      },
    );
  const problems = async () =>
    (await s.db.find("notification_outbox", {})).filter(
      (m) => m.kind === "agency_invoice_problem",
    );
  return {
    s,
    d,
    nes,
    book,
    pay,
    records,
    record,
    setCompany,
    problems,
    now: () => now,
    advance: (ms) => (now += ms),
  };
}

test("anahtar yokken dry olur, NES çağrılmaz", async (t) => {
  const { s, nes, book, record } = await setup(t, { key: false });
  const r = await book([1]);
  assert.equal((await record(r)).status, "queued");
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 1 });
  const rec = await record(r);
  assert.equal(rec.status, "dry");
  assert.equal(rec.doc_type, "earsiv");
  assert.equal(rec.billed_total, null);
  assert.ok(!("billed_key" in rec));
  assert.equal(rec.issued_at, null);
  assert.deepEqual(
    rec.lines.map((l) => [l.name, l.gross, l.rate, l.net, l.vat]),
    [["Tur hizmeti", 150000, 20, 125000, 25000]],
  );
  assert.deepEqual(rec.buyer, { type: "individual", name: "Ayşe Nur Yılmaz" });
  assert.equal(nes.calls.length, 0);
  // Kuru kayıt kendiliğinden yeniden alınmaz; yoklama da NES'e gitmez.
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 0 });
  await s.invoicing.pollOpenDocuments();
  assert.equal(nes.calls.length, 0);
});

test("bireysel e-Arşiv test ortamında taslak yüklenir ve draft olur", async (t) => {
  const { s, nes, book, record, now, problems } = await setup(t);
  const r = await book([1]);
  const queued = await record(r);
  assert.equal(queued._id, `test:pay:${cardOf(r).id}`);
  assert.equal(queued.payment_amount, 150000);
  // Kayıt kuyruğa girdiği anki modu taşır; yükleme kipi yükleme anındaki ayar ve ortamdan
  // hesaplanır: test ortamında her zaman taslak.
  await s.db.update("invoices", { _id: queued._id }, { mode: "direct" });
  // Elle kesilmiş ve açılıştan önceki (eski, rezervasyon başı) kayıtlar hiç işlenmez.
  for (const status of ["manual_issued", "pre_launch"])
    await s.db.insert("invoices", `test:other-${status}`, {
      reservation_id: `other-${status}`,
      reference: "RK-X",
      env: "test",
      status,
      next_attempt_at: 0,
      lease_until: 0,
    });
  const uploadedAt = now();
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 1 });
  assert.deepEqual(nes.routes(), [
    "GET /earchive/v1/invoices",
    "GET /earchive/v1/invoices/drafts",
    "GET /general/v1/management/identifications",
    "GET /earchive/v1/definitions/series",
    "POST /earchive/v1/uploads/document",
  ]);
  const [up] = nes.uploads();
  assert.equal(
    up.url,
    "https://apitest.nes.com.tr/earchive/v1/uploads/document",
  );
  assert.equal(up.auth, `Bearer ${KEY}`);
  assert.equal(up.form.IsDirectSend, "false");
  assert.equal(up.form.SourceApp, "RotaKars");
  // NES'teki kayıt kimliği ödeme başınadır; referans önekiyle NES Portal'da aranabilir.
  assert.equal(
    up.form.SourceAppRecordId,
    `${r.reference}-${cardOf(r).id.slice(0, 8)}`,
  );
  assert.equal(up.form.ReceiverAlias, undefined);
  assert.equal(tag(up.xml, "cbc:ProfileID"), "EARSIVFATURA");
  // Belge numarası yerine NES'teki varsayılan seri öneki gider; numarayı NES verir.
  assert.equal(tag(up.xml, "cbc:ID"), "RKA");
  assert.equal(uuidOf(up.xml), invoiceUuid(cardOf(r).id, "test"));
  assert.equal(tag(up.xml, "cbc:PayableAmount"), "1500.00");
  // Fatura tarihi yükleme anıdır (İstanbul saati).
  assert.equal(tag(up.xml, "cbc:IssueDate"), "2026-10-17");
  assert.equal(tag(up.xml, "cbc:IssueTime"), "09:01:00");
  const seller = up.xml.slice(
    up.xml.indexOf("<cac:AccountingSupplierParty>"),
    up.xml.indexOf("</cac:AccountingSupplierParty>"),
  );
  assert.match(
    seller,
    /<cbc:WebsiteURI>https:\/\/rotakars\.test<\/cbc:WebsiteURI>/,
  );
  assert.match(seller, /schemeID="VKN">7351872966</);
  assert.match(
    seller,
    /<cbc:Name>Rota Kars Turizm Taşımacılık Seyahat Acentası Limited Şirketi<\/cbc:Name>/,
  );
  assert.match(
    seller,
    /<cbc:StreetName>Yeni Mah\. Cumhuriyet Cad\. Köşk Apt\. No:26 İç Kapı:13<\/cbc:StreetName><cbc:CitySubdivisionName>Merkez<\/cbc:CitySubdivisionName><cbc:CityName>Kars<\/cbc:CityName>/,
  );
  assert.match(seller, /<cac:TaxScheme><cbc:Name>Kars<\/cbc:Name>/);
  assert.match(seller, /<cbc:ElectronicMail>info@rotakarsturizm\.com</);
  const buyer = up.xml.slice(
    up.xml.indexOf("<cac:AccountingCustomerParty>"),
    up.xml.indexOf("</cac:AccountingCustomerParty>"),
  );
  assert.match(buyer, /schemeID="TCKN">11111111111</);
  assert.match(
    buyer,
    /<cbc:FirstName>Ayşe Nur<\/cbc:FirstName><cbc:FamilyName>Yılmaz<\/cbc:FamilyName>/,
  );
  assert.match(buyer, /<cbc:ElectronicMail>ayse@example\.com</);
  const rec = await record(r);
  assert.equal(rec.status, "draft");
  assert.equal(rec.doc_type, "earsiv");
  assert.equal(rec.mode, "draft");
  assert.equal(rec.number, null);
  assert.equal(rec.billed_total, 150000);
  assert.ok(!("billed_key" in rec));
  assert.equal(rec.issued_at, uploadedAt);
  assert.equal(rec.attempts, 1);
  assert.equal(rec.last_error, null);
  assert.equal(rec.lease_until, 0);
  // Taslak müşteriye e-postalanmaz; sorun bildirimi yok.
  assert.equal(nes.emails.length, 0);
  assert.equal((await problems()).length, 0);
  assert.equal(
    (await s.db.one("invoices", { _id: "test:other-pre_launch" })).status,
    "pre_launch",
  );
});

test("canlıda direkt mod yükleme anındaki ayardan okunur; imza yoklanınca e-posta bir kez gider", async (t) => {
  const { s, nes, book, record, advance } = await setup(t, {
    nesEnv: "production",
  });
  const r = await book([1]);
  assert.equal((await record(r)).mode, "draft");
  await s.invoicing.saveSettings({ mode: "direct", vat: VAT }, OWNER);
  await s.invoicing.processBatch();
  const [up] = nes.uploads();
  assert.match(up.url, /^https:\/\/api\.nes\.com\.tr\/earchive\//);
  assert.equal(up.form.IsDirectSend, "true");
  let rec = await record(r);
  assert.equal(rec._id, `production:pay:${cardOf(r).id}`);
  assert.equal(rec.uuid, invoiceUuid(cardOf(r).id, "production"));
  assert.equal(rec.status, "issued");
  assert.equal(rec.mode, "direct");
  assert.equal(rec.signed, false);
  assert.equal(rec.number, "RKA2026000000001");
  assert.equal(nes.emails.length, 0, "imzalanmadan e-posta gitmez");
  // 10 dakika dolmadan yoklanmaz.
  const calls = nes.calls.length;
  await s.invoicing.pollOpenDocuments();
  assert.equal(nes.calls.length, calls);
  advance(10 * MINUTE);
  await s.invoicing.pollOpenDocuments();
  rec = await record(r);
  assert.equal(rec.status, "issued");
  assert.equal(rec.signed, true);
  assert.deepEqual(nes.emails, [
    { uuids: [rec.uuid], emailAdresses: ["ayse@example.com"] },
  ]);
  // İmzalı, numaralı fatura bir daha yoklanmaz; e-posta tekrar gitmez.
  advance(HOUR);
  const after = nes.calls.length;
  await s.invoicing.pollOpenDocuments();
  assert.equal(nes.calls.length, after);
  assert.equal(nes.emails.length, 1);
  assert.equal(nes.uploads().length, 1);
});

test("yükleme zaman aşımı sonra yeniden deneme belgeyi find ile sahiplenir, ikinci yükleme yok", async (t) => {
  const { s, nes, book, record, advance, now, problems } = await setup(t);
  const route = "POST /earchive/v1/uploads/document";
  const a = await book([1]);
  // NES belgeyi aldı, yanıt yolda kayboldu.
  nes.on(route, async (real) => {
    await real();
    throw new TypeError("fetch failed");
  });
  await s.invoicing.processBatch();
  let rec = await record(a);
  assert.equal(rec.status, "queued");
  assert.equal(rec.attempts, 1);
  assert.equal(rec.next_attempt_at, now() + MINUTE);
  assert.match(rec.last_error, /NES'e ulaşılamadı, yeniden denenecek/);
  assert.equal(rec.billed_total, null);
  assert.equal(rec.doc_type, "earsiv");
  // Bekleme dolmadan yeniden alınmaz.
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 0 });
  advance(MINUTE);
  const before = nes.calls.length;
  await s.invoicing.processBatch();
  assert.equal(nes.calls[before].route, "GET /earchive/v1/invoices");
  rec = await record(a);
  assert.equal(rec.status, "draft");
  assert.equal(rec.attempts, 2);
  assert.equal(rec.billed_total, 150000);
  assert.equal(rec.last_error, null);
  assert.equal(nes.uploads().length, 1, "ikinci yükleme yok");

  // Okunamayan 2xx yanıt (uuid yok, geçici bad_response): sonraki deneme önce find yapar.
  const b = await book([2]);
  nes.on(route, async (real) => {
    await real();
    return new Response("<html>tamam</html>", { status: 200 });
  });
  await s.invoicing.processBatch();
  assert.equal((await record(b)).status, "queued");
  advance(MINUTE);
  await s.invoicing.processBatch();
  rec = await record(b);
  assert.equal(rec.status, "draft");
  assert.equal(rec.billed_total, 150000);
  const uploadsOf = (r) =>
    nes
      .uploads()
      .filter((c) => uuidOf(c.xml) === invoiceUuid(cardOf(r).id, "test"));
  assert.equal(uploadsOf(b).length, 1);

  // İşleyici yükleme sırasında durdu (kira süresi doldu): kayıt yeniden alınır, belge sahiplenilir.
  const c = await book([3]);
  nes.on(route, async (real, call) => {
    await real();
    await s.db.update(
      "invoices",
      { _id: `test:pay:${cardOf(c).id}` },
      { lease_token: "eski-isleyici" },
    );
    return json(200, { uuid: uuidOf(call.xml), documentNumber: "" });
  });
  await s.invoicing.processBatch();
  rec = await record(c);
  assert.equal(rec.status, "sending", "kirası kaybolan işleyici sonucu yazmaz");
  advance(5 * MINUTE);
  await s.invoicing.processBatch();
  rec = await record(c);
  assert.equal(rec.status, "draft");
  assert.equal(uploadsOf(c).length, 1);
  assert.equal((await problems()).length, 0);
});

test("yükleme kalıcı hata verirse bir kez daha find: belge NES'teyse sahiplenilir", async (t) => {
  const { s, nes, book, record } = await setup(t);
  const r = await book([1]);
  // Paralel ya da kaybolmuş yükleme: belge NES'te, yükleme 422 RECORD_EXISTS döner.
  nes.on("POST /earchive/v1/uploads/document", async (real) => {
    await real();
    return json(422, {
      errors: [{ code: "15", description: "RECORD_EXISTS" }],
    });
  });
  await s.invoicing.processBatch();
  assert.deepEqual(nes.routes().slice(-3), [
    "POST /earchive/v1/uploads/document",
    "GET /earchive/v1/invoices",
    "GET /earchive/v1/invoices/drafts",
  ]);
  const rec = await record(r);
  assert.equal(rec.status, "draft");
  assert.equal(rec.billed_total, 150000);
});

test("kalıcı yükleme hatasından sonraki NES araması hata verirse kayıt failed olmaz, yeniden denenir", async (t) => {
  const { s, nes, book, record, advance, problems } = await setup(t);
  const r = await book([1]);
  const list = "GET /earchive/v1/invoices";
  // Yükleme reddedilir; reddin "belge zaten var" olup olmadığını soran arama NES'e ulaşamaz.
  nes.on("POST /earchive/v1/uploads/document", () =>
    json(422, { errors: [{ code: "E42", description: "Geçersiz belge" }] }),
  );
  nes.on(
    list,
    (real) => real(),
    () => {
      throw new TypeError("fetch failed");
    },
  );
  await s.invoicing.processBatch();
  let rec = await record(r);
  assert.equal(rec.status, "queued");
  assert.match(rec.last_error, /yeniden denenecek/);
  assert.doesNotMatch(rec.last_error, /reddetti/);
  assert.equal((await problems()).length, 0);
  // Sonraki deneme belgeyi arar; yoksa yeniden yükler.
  advance(MINUTE);
  await s.invoicing.processBatch();
  rec = await record(r);
  assert.equal(rec.status, "draft");
  assert.equal(nes.uploads().length, 2);
});

test("NES'teki belgenin tutarı farklıysa sahiplenilir ve uyarı yazılır", async (t) => {
  const { s, nes, book, record } = await setup(t, { nesEnv: "production" });
  const r = await book([1]);
  const uuid = invoiceUuid(cardOf(r).id, "production");
  nes.docs.set(uuid, {
    uuid,
    docType: "earsiv",
    draft: true,
    number: "",
    payable: 140000,
    status: "",
  });
  await s.invoicing.processBatch();
  assert.equal(nes.uploads().length, 0);
  const rec = await record(r);
  assert.equal(rec.status, "draft");
  assert.equal(rec.billed_total, 140000);
  assert.match(
    rec.last_error,
    /NES'teki fatura tutarı ödeme tutarından farklı/,
  );
});

test("mükellef şirket efatura yoluna etiketle gider; mükellef olmayan earsiv", async (t) => {
  const { s, nes, book, record, setCompany } = await setup(t);
  const registered = await book([1]),
    plain = await book([2]),
    sole = await book([3]);
  nes.registered.set("9876543209", "urn:mail:defaultpk@kuzey.example");
  nes.registered.set("10000000146", "urn:mail:defaultpk@ali.example");
  await setCompany(registered, COMPANY);
  await setCompany(plain, {
    ...COMPANY,
    title: "Güney Ltd. Şti.",
    taxNo: "9876543217",
  });
  // Şahıs şirketi: 11 haneli T.C. kimlik numarası.
  await setCompany(sole, {
    ...COMPANY,
    title: "Ali Veli Ticaret",
    taxNo: "10000000146",
  });
  await s.invoicing.processBatch();
  // Vergi numarası boşluk/tire temizlenmiş haliyle sorulur.
  assert.ok(nes.routes().includes("GET /einvoice/v1/users/9876543209/Pk"));
  // Gönderici etiketi geçiş başına bir kez sorulur.
  assert.equal(
    nes.routes().filter((r) => r === "GET /einvoice/v1/users/7351872966/Gb")
      .length,
    1,
  );
  const uploadOf = (r) =>
    nes
      .uploads()
      .find((c) => c.form.SourceAppRecordId.startsWith(r.reference + "-"));

  const e = uploadOf(registered);
  assert.equal(
    e.url,
    "https://apitest.nes.com.tr/einvoice/v1/uploads/document",
  );
  assert.equal(e.form.ReceiverAlias, "urn:mail:defaultpk@kuzey.example");
  assert.equal(e.form.SenderAlias, GB);
  assert.equal(e.form.IsDirectSend, "false");
  assert.equal(tag(e.xml, "cbc:ProfileID"), "TEMELFATURA");
  assert.doesNotMatch(e.xml, /EXT_/);
  assert.match(e.xml, /schemeID="VKN">9876543209</);
  assert.match(e.xml, /<cac:PartyName><cbc:Name>Kuzey Turizm A\.Ş\.</);
  assert.match(e.xml, /<cbc:StreetName>Faik Bey Cad\. No: 5</);
  let rec = await record(registered);
  assert.equal(rec.status, "draft");
  assert.equal(rec.doc_type, "efatura");
  assert.deepEqual(rec.buyer, { type: "company", name: "Kuzey Turizm A.Ş." });

  const a = uploadOf(plain);
  assert.equal(
    a.url,
    "https://apitest.nes.com.tr/earchive/v1/uploads/document",
  );
  assert.equal(a.form.ReceiverAlias, undefined);
  assert.equal(a.form.SenderAlias, undefined);
  assert.equal(tag(a.xml, "cbc:ProfileID"), "EARSIVFATURA");
  assert.match(a.xml, /schemeID="VKN">9876543217</);
  assert.match(a.xml, /<cac:PartyTaxScheme><cac:TaxScheme><cbc:Name>Kars</);
  rec = await record(plain);
  assert.equal(rec.status, "draft");
  assert.equal(rec.doc_type, "earsiv");

  const p = uploadOf(sole);
  assert.equal(tag(p.xml, "cbc:ProfileID"), "TEMELFATURA");
  assert.match(p.xml, /schemeID="TCKN">10000000146</);
  assert.match(p.xml, /<cbc:FirstName>Ali Veli<\/cbc:FirstName>/);
  assert.equal((await record(sole)).doc_type, "efatura");
});

test("e-Fatura yanıtı kaybolursa yeniden deneme belgeyi aynı türle bulur, mükellef sorgusu tekrarlanmaz", async (t) => {
  const { s, nes, book, record, setCompany, advance } = await setup(t);
  const r = await book([1]);
  nes.registered.set("9876543209", "urn:mail:defaultpk@kuzey.example");
  await setCompany(r, COMPANY);
  nes.on("POST /einvoice/v1/uploads/document", async (real) => {
    await real();
    throw new TypeError("fetch failed");
  });
  await s.invoicing.processBatch();
  let rec = await record(r);
  assert.equal(rec.status, "queued");
  assert.equal(rec.doc_type, "efatura");
  assert.equal(rec.receiver_alias, "urn:mail:defaultpk@kuzey.example");
  advance(MINUTE);
  const before = nes.calls.length;
  await s.invoicing.processBatch();
  assert.deepEqual(nes.routes().slice(before), [
    "GET /einvoice/v1/outgoing/invoices",
    "GET /einvoice/v1/outgoing/invoices/drafts",
  ]);
  rec = await record(r);
  assert.equal(rec.status, "draft");
  assert.equal(rec.doc_type, "efatura");
  assert.equal(nes.uploads().length, 1);
  assert.equal(
    nes.routes().filter((x) => x === "GET /einvoice/v1/users/9876543209/Pk")
      .length,
    1,
  );
});

test("e-Fatura gönderici etiketi bulunamazsa manual, belge yüklenmez", async (t) => {
  const { s, nes, book, record, setCompany, problems } = await setup(t);
  const r = await book([1]);
  nes.registered.set("9876543209", "urn:mail:defaultpk@kuzey.example");
  nes.gb = null;
  await setCompany(r, COMPANY);
  await s.invoicing.processBatch();
  const rec = await record(r);
  assert.equal(rec.status, "manual");
  assert.match(rec.last_error, /gönderici etiketi/);
  assert.equal(nes.uploads().length, 0);
  assert.equal((await problems()).length, 1);
});

test("mükellef sorgusu 500 üç kez: manual, hiçbir belge yüklenmez", async (t) => {
  const { s, nes, book, record, setCompany, advance, problems } =
    await setup(t);
  const r = await book([1]);
  await setCompany(r, COMPANY);
  const route = "GET /einvoice/v1/users/9876543209/Pk";
  nes.always(route, () => json(500, {}));
  await s.invoicing.processBatch();
  let rec = await record(r);
  assert.equal(rec.status, "queued");
  assert.equal(rec.lookup_failures, 1);
  advance(MINUTE);
  await s.invoicing.processBatch();
  rec = await record(r);
  assert.equal(rec.status, "queued");
  assert.equal(rec.lookup_failures, 2);
  advance(5 * MINUTE);
  await s.invoicing.processBatch();
  rec = await record(r);
  assert.equal(rec.status, "manual");
  assert.equal(rec.last_error, LOOKUP_FAILED);
  assert.equal(nes.routes().filter((x) => x === route).length, 3);
  assert.equal(nes.uploads().length, 0);
  const [alert] = await problems();
  assert.equal(
    alert.dedupe_key,
    `agency:ekip@rotakars.test:invoice:test:${r.reference}:${cardOf(r).id}:manual:3`,
  );
  assert.match(alert.subject, new RegExp(r.reference));
  assert.ok(alert.body.includes(LOOKUP_FAILED));
  // Belge hiç yüklenmedi: NES Portal'da elle kesilir.
  assert.ok(alert.body.includes(CUT_BY_HAND), alert.body);
  assert.ok(!alert.body.includes(CHECK_DOCUMENT));
  // manual kendiliğinden yeniden alınmaz.
  advance(DAY);
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 0 });
});

test("mükellef sorgusunda yetki hatası ya da zaman aşımı hemen manual; e-Arşiv kesilmez", async (t) => {
  const { s, nes, book, record, setCompany } = await setup(t);
  const denied = await book([1]),
    timedOut = await book([2]);
  await setCompany(denied, COMPANY);
  await setCompany(timedOut, { ...COMPANY, taxNo: "9876543217" });
  nes.on("GET /einvoice/v1/users/9876543209/Pk", () => json(401, {}));
  nes.on("GET /einvoice/v1/users/9876543217/Pk", () => {
    throw new TypeError("The operation was aborted due to timeout");
  });
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 2 });
  for (const r of [denied, timedOut]) {
    const rec = await record(r);
    assert.equal(rec.status, "manual");
    assert.equal(rec.last_error, LOOKUP_FAILED);
  }
  assert.equal(nes.uploads().length, 0);
});

test("422 doğrulama hatası failed ve NES mesajı last_error'da, anahtar yok", async (t) => {
  const { s, nes, book, record, advance, problems } = await setup(t);
  const r = await book([1]);
  nes.on("POST /earchive/v1/uploads/document", () =>
    json(422, {
      message: "HATALI ISTEK",
      errors: [
        { code: "E42", description: `Alıcı adresi eksik (istek ${KEY})` },
      ],
    }),
  );
  await s.invoicing.processBatch();
  const rec = await record(r);
  assert.equal(rec.status, "failed");
  assert.match(rec.last_error, /^NES faturayı reddetti: Alıcı adresi eksik/);
  assert.ok(!rec.last_error.includes(KEY));
  assert.equal(rec.billed_total, null);
  const [alert] = await problems();
  assert.equal(
    alert.dedupe_key,
    `agency:ekip@rotakars.test:invoice:test:${r.reference}:${cardOf(r).id}:failed:1`,
  );
  assert.ok(alert.body.includes("Alıcı adresi eksik"));
  assert.ok(!JSON.stringify(await problems()).includes(KEY));
  // failed kendiliğinden yeniden denenmez.
  advance(DAY);
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 0 });
  assert.equal(nes.uploads().length, 1);
});

test("KDV oranı eksikse failed ve Türkçe mesaj, NES'e gidilmez", async (t) => {
  const { s, nes, book, record } = await setup(t);
  const r = await book([1]);
  await s.db.update(
    "integration_settings",
    { _id: "invoicing" },
    { "body.vat.tour_domestic.rate": null },
  );
  await s.invoicing.processBatch();
  const rec = await record(r);
  assert.equal(rec.status, "failed");
  assert.equal(rec.last_error, "KDV oranı eksik: Yurt içi tur");
  assert.equal(nes.calls.length, 0);
});

test("geçici hatalar 24 saat sonra failed", async (t) => {
  const { s, nes, book, record, now, advance, problems } = await setup(t);
  const r = await book([1]);
  nes.always("POST /earchive/v1/uploads/document", () => json(503, {}));
  const first = (await record(r)).first_at;
  const waits = [];
  let rec;
  for (let i = 0; i < 40; i++) {
    await s.invoicing.processBatch();
    rec = await record(r);
    if (rec.status !== "queued") break;
    assert.match(rec.last_error, /yeniden denenecek \(HTTP 503\)/);
    waits.push((rec.next_attempt_at - now()) / MINUTE);
    advance(rec.next_attempt_at - now());
  }
  assert.equal(rec.status, "failed");
  assert.match(rec.last_error, /24 saat/);
  assert.match(rec.last_error, /HTTP 503/);
  assert.deepEqual(waits.slice(0, 5), [1, 5, 15, 60, 60]);
  assert.ok(now() - first >= DAY);
  assert.ok(now() - first < DAY + HOUR);
  assert.equal((await problems()).length, 1);
  assert.equal(nes.uploads().length, rec.attempts);
});

test("iki kart ödemesi iki belge üretir: tutarlar ödemelerin, UUID'ler farklı", async (t) => {
  const { s, nes, book, pay, records, advance } = await setup(t);
  // Kapora kartla, kalan da kartla: her ödemenin ayrı kaydı ve belgesi.
  const r = await book([1], { amount: 45000 });
  advance(MINUTE);
  const paid = await pay(r, 105000);
  const payments = paid.ledger.filter((p) => p.kind === "payment");
  assert.deepEqual(
    (await records(r)).map((x) => [x.payment_id, x.payment_amount, x.status]),
    [
      [payments[0].id, 45000, "queued"],
      [payments[1].id, 105000, "queued"],
    ],
  );
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 2 });
  const byUuid = new Map(
    nes.uploads().map((c) => [uuidOf(c.xml), tag(c.xml, "cbc:PayableAmount")]),
  );
  assert.deepEqual(
    payments.map((p) => byUuid.get(invoiceUuid(p.id, "test"))),
    ["450.00", "1050.00"],
  );
  assert.equal(byUuid.size, 2);
  // Aynı rezervasyonun iki belgesi ayrı SourceAppRecordId ile gider (NES aynısını reddeder).
  assert.deepEqual(
    nes
      .uploads()
      .map((c) => c.form.SourceAppRecordId)
      .sort(),
    payments.map((p) => `${r.reference}-${p.id.slice(0, 8)}`).sort(),
  );
  const after = await records(r);
  assert.deepEqual(
    after.map((x) => [x.status, x.billed_total, x.uuid]),
    payments.map((p) => ["draft", Number(p.amount), invoiceUuid(p.id, "test")]),
  );
  assert.equal(nes.uploads().length, 2);
});

test("nakit, havale ve POS tahsilatı kayıt açmaz, yükleme yapmaz; karışık ödemede yalnız kart kısmı", async (t) => {
  const { s, nes, book, pay, records } = await setup(t);
  const cash = await book([1], { method: "cash" }),
    eft = await book([2], { method: "bank_transfer" }),
    pos = await book([3], { method: "pos" });
  await s.invoicing.sweep();
  for (const r of [cash, eft, pos]) assert.deepEqual(await records(r), []);
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 0 });
  assert.equal(nes.calls.length, 0);
  // Kapora nakit, kalan kartla: yalnız kart ödemesi faturalanır.
  const mixed = await book([4], { amount: 45000, method: "cash" });
  await pay(mixed, 105000);
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 1 });
  const [up] = nes.uploads();
  assert.equal(tag(up.xml, "cbc:PayableAmount"), "1050.00");
  assert.deepEqual(
    (await records(mixed)).map((x) => [x.payment_amount, x.status]),
    [[105000, "draft"]],
  );
});

test("toplam artsa da kart ödemesi kendi tutarıyla kesilir; kalem payları ödemeye eşit", async (t) => {
  const { s, nes, book, pay, records, advance } = await setup(t);
  const r = await book([1]);
  await s.workflow.addExtra(
    r.reference,
    { type: "other", label: "Müze girişi", amount: 20000 },
    { by: AGENT },
  );
  // Toplam 1.700,00 TL; kart ödemesinin kaydı kuyrukta kalır, tutarı ödemeninkidir.
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 1 });
  const [first] = nes.uploads();
  assert.equal(tag(first.xml, "cbc:PayableAmount"), "1500.00");
  // 1.500 × 1.500/1.700 = 1.323,529…; 1.500 × 200/1.700 = 176,470…; artan kuruş sondaki kaleme.
  assert.deepEqual(lineTotals(first.xml), [132352, 17648]);
  const [rec] = await records(r);
  assert.equal(rec.status, "draft");
  assert.equal(rec.billed_total, 150000);
  assert.deepEqual(
    rec.lines.map((l) => [l.name, l.gross, l.net + l.vat]),
    [
      ["Tur hizmeti", 132352, 132352],
      ["Müze girişi", 17648, 17648],
    ],
  );
  // Fark kartla ödenince ikinci belge kesilir; payları yine ödemeye eşit.
  advance(MINUTE);
  await pay(r, 20000);
  await s.invoicing.processBatch();
  const second = nes.uploads()[1];
  assert.equal(tag(second.xml, "cbc:PayableAmount"), "200.00");
  assert.deepEqual(lineTotals(second.xml), [17647, 2353]);
  assert.deepEqual(
    (await records(r)).map((x) => [x.status, x.billed_total]),
    [
      ["draft", 150000],
      ["draft", 20000],
    ],
  );
});

test("payı 0 olan kalem yazılmaz; ödeme toplamı aşarsa failed ve Türkçe mesaj", async (t) => {
  const { s, nes, book, pay, record, problems } = await setup(t);
  const r = await book([1], { amount: 45000, method: "cash" });
  await s.workflow.addExtra(
    r.reference,
    { type: "other", label: "Müze girişi", amount: 20000 },
    { by: AGENT },
  );
  // 0,01 TL'lik kart ödemesi: ana kalemin payı 0, kuruş sondaki kaleme.
  const small = await pay(r, 1);
  await s.invoicing.processBatch();
  const [up] = nes.uploads();
  assert.equal(tag(up.xml, "cbc:PayableAmount"), "0.01");
  assert.deepEqual(lineTotals(up.xml), [1]);
  assert.match(up.xml, /<cbc:Name>Müze girişi<\/cbc:Name>/);
  assert.doesNotMatch(up.xml, /Tur hizmeti/);
  let rec = await record(small);
  assert.equal(rec.status, "draft");
  assert.deepEqual(
    rec.lines.map((l) => [l.name, l.gross]),
    [["Müze girişi", 1]],
  );

  // Kart ödemesinden sonra toplam ödemenin altına indi: belge kesilmez.
  const big = await book([2]);
  await s.db.update("reservations", { _id: big.id }, { total: 100000 });
  await s.invoicing.processBatch();
  rec = await record(big);
  assert.equal(rec.status, "failed");
  assert.equal(rec.last_error, "Ödeme rezervasyon toplamını aşıyor");
  assert.equal(nes.uploads().length, 1);
  assert.equal((await problems()).length, 1);

  // Tutarı bozuk kayıt (0): belge kesilmez.
  const zero = await book([3]);
  await s.db.update(
    "invoices",
    { _id: (await record(zero))._id },
    { payment_amount: 0 },
  );
  await s.invoicing.processBatch();
  rec = await record(zero);
  assert.equal(rec.status, "failed");
  assert.equal(rec.last_error, "Ödeme tutarı geçersiz");
  assert.equal(nes.uploads().length, 1);
});

test("işlenmeden önce tamamen iade edilen ödeme refunded olur, belge kesilmez, yeniden açılmaz", async (t) => {
  const { s, nes, book, pay, records, record, advance } = await setup(t);
  const r = await book([1], { amount: 45000 });
  await pay(r, 45000, { kind: "refund" });
  assert.equal((await record(r)).status, "queued");
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 1 });
  let rec = await record(r);
  assert.equal(rec.status, "refunded");
  assert.equal(rec.last_error, REFUNDED_NOTE);
  assert.equal(rec.lease_until, 0);
  assert.equal(rec.lease_token, null);
  assert.equal(nes.calls.length, 0);
  // consider ve tarama kaydı yeniden açmaz; işleyici bir daha almaz.
  await s.invoicing.consider(r.reference);
  await s.invoicing.sweep();
  assert.deepEqual(
    (await records(r)).map((x) => x.status),
    ["refunded"],
  );
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 0 });
  // Yeniden kartla ödenen tutar faturalanır: önceki iade, iade edilen ödemeye sayılmıştır.
  advance(MINUTE);
  await pay(r, 45000);
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 1 });
  assert.deepEqual(
    (await records(r)).map((x) => x.status),
    ["refunded", "draft"],
  );
  assert.equal(tag(nes.uploads()[0].xml, "cbc:PayableAmount"), "450.00");
  // Kısmi iade: ödemenin tamamı faturalanır.
  const partial = await book([2]);
  await pay(partial, 50000, { kind: "refund" });
  await s.invoicing.processBatch();
  rec = await record(partial);
  assert.equal(rec.status, "draft");
  assert.equal(rec.billed_total, 150000);
  assert.equal(tag(nes.uploads()[1].xml, "cbc:PayableAmount"), "1500.00");
});

test("tahsilat kaydı ya da rezervasyon silinen ödeme void olur, belge kesilmez, yeniden açılmaz", async (t) => {
  const { s, nes, book, records, record } = await setup(t);
  const r = await book([1]);
  await s.db.remove("payment_ledger", { _id: cardOf(r).id });
  const gone = await book([2]);
  await s.db.remove("reservations", { _id: gone.id });
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 2 });
  for (const x of [r, gone]) {
    const rec = await record(x);
    assert.equal(rec.status, "void");
    assert.equal(rec.last_error, VOID_NOTE);
    assert.equal(rec.lease_until, 0);
  }
  assert.equal(nes.calls.length, 0);
  await s.invoicing.consider(r.reference);
  await s.invoicing.sweep();
  assert.deepEqual(
    (await records(r)).map((x) => x.status),
    ["void"],
  );
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 0 });
});

test("ödemeden önceki iade ödemeyi iade edilmiş saymaz: geçişten önceki kapora iadesi sonraki kart ödemesini kapatmaz", async (t) => {
  const { s, nes, book, pay, records, advance } = await setup(t);
  // Kural öncesi (mod kapalı): 1.000 TL kart kaporası, 500 TL'si karta iade.
  await s.invoicing.saveSettings({ mode: "off", vat: VAT }, OWNER);
  advance(MINUTE);
  const r = await book([1], { amount: 100000 });
  advance(MINUTE);
  await pay(r, 50000, { kind: "refund" });
  advance(MINUTE);
  await s.invoicing.saveSettings({ mode: "draft", vat: VAT }, OWNER);
  advance(MINUTE);
  // Geçişten sonra 400 TL kartla: faturalanır.
  await pay(r, 40000);
  const list = await records(r);
  assert.deepEqual(
    list.map((x) => [x.payment_amount, x.status]),
    [[40000, "queued"]],
  );
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 1 });
  const [rec] = await records(r);
  assert.equal(rec.status, "draft");
  assert.equal(rec.billed_total, 40000);
  assert.equal(tag(nes.uploads()[0].xml, "cbc:PayableAmount"), "400.00");
});

test("NES yüklemede başka bir UUID döndürürse kayıt manual olur, yabancı UUID yazılmaz", async (t) => {
  const { s, nes, book, record, problems } = await setup(t);
  const route = "POST /earchive/v1/uploads/document";
  const r = await book([1]);
  const own = invoiceUuid(cardOf(r).id, "test");
  nes.on(route, async (real) => {
    await real();
    return json(200, {
      uuid: "00000000-0000-4000-8000-000000000001",
      documentNumber: "",
    });
  });
  await s.invoicing.processBatch();
  let rec = await record(r);
  assert.equal(rec.status, "manual");
  assert.equal(
    rec.last_error,
    "NES farklı bir belge döndürdü; NES Portal'da kontrol edin",
  );
  assert.equal(rec.uuid, own);
  assert.equal(rec.billed_total, null);
  assert.equal(rec.number, null);
  assert.equal((await problems()).length, 1);
  // Büyük/küçük harf farkı aynı belgedir.
  const b = await book([2]);
  nes.on(route, async (real, call) => {
    await real();
    return json(200, {
      uuid: uuidOf(call.xml).toUpperCase(),
      documentNumber: "",
    });
  });
  await s.invoicing.processBatch();
  rec = await record(b);
  assert.equal(rec.status, "draft");
  assert.equal(rec.uuid, invoiceUuid(cardOf(b).id, "test"));
});

test("eski (rezervasyon başı, payment_id'siz) kuyruk kaydı hiç işlenmez", async (t) => {
  const { s, nes, book, now } = await setup(t);
  const r = await book([1], { method: "cash" });
  const legacy = (id, status) =>
    s.db.insert("invoices", id, {
      reservation_id: r.id,
      reference: r.reference,
      env: "test",
      uuid: invoiceUuid(r.id, "test"),
      status,
      attempts: 0,
      first_at: now(),
      next_attempt_at: 0,
      lease_until: 0,
      lease_token: null,
      created_at: now(),
    });
  // Kayan dağıtımda eski konteynerin açtığı kuyruk kaydı ve kirası dolmuş gönderim.
  await legacy(`test:${r.id}`, "queued");
  await legacy("test:legacy-sending", "sending");
  assert.deepEqual(await s.invoicing.processBatch(), { processed: 0 });
  assert.equal(nes.calls.length, 0);
  assert.equal(
    (await s.db.one("invoices", { _id: `test:${r.id}` })).status,
    "queued",
  );
  assert.equal(
    (await s.db.one("invoices", { _id: "test:legacy-sending" })).attempts,
    0,
  );
});

test("taslak NES'te gönderilince issued ve numara okunur; silinince manual", async (t) => {
  const { s, nes, book, record, advance, problems } = await setup(t);
  const a = await book([1]),
    b = await book([2], { email: "" }),
    c = await book([3]);
  await s.invoicing.processBatch();
  const [recA, recB, recC] = [
    await record(a),
    await record(b),
    await record(c),
  ];
  assert.deepEqual(
    [recA.status, recB.status, recC.status],
    ["draft", "draft", "draft"],
  );
  nes.approve(recA.uuid);
  nes.approve(recB.uuid);
  nes.docs.delete(recC.uuid);
  advance(10 * MINUTE);
  await s.invoicing.pollOpenDocuments();
  let rec = await record(a);
  assert.equal(rec.status, "issued");
  assert.equal(rec.number, "RKA2026000000001");
  assert.equal(rec.signed, true);
  assert.equal(rec.billed_total, 150000);
  // Test ortamındaki belge gerçek müşteriye e-postalanmaz (canlıda bir kez gider; bkz. direkt
  // mod testi).
  assert.deepEqual(nes.emails, []);
  assert.equal((await record(b)).status, "issued");
  rec = await record(c);
  assert.equal(rec.status, "manual");
  assert.match(rec.last_error, /Taslak NES'te silindi/);
  const alerts = await problems();
  assert.equal(alerts.length, 1);
  assert.ok(alerts[0].subject.includes(c.reference));
  // NES'e yüklenmiş belge için "elle kesin" denmez (ikinci fatura riski): önce NES'e bakılır.
  assert.ok(alerts[0].body.includes(CHECK_DOCUMENT), alerts[0].body);
  assert.ok(!alerts[0].body.includes(CUT_BY_HAND));
  // Hiçbir durumda yeniden yükleme yapılmaz; kapanan kayıtlar bir daha yoklanmaz.
  advance(HOUR);
  const calls = nes.calls.length;
  await s.invoicing.pollOpenDocuments();
  await s.invoicing.processBatch();
  assert.equal(nes.calls.length, calls);
  assert.equal(nes.uploads().length, 3);
  assert.equal(nes.emails.length, 0);
});

test("7 gün imzasız kalan fatura manual olur", async (t) => {
  const { s, nes, book, record, advance, problems } = await setup(t, {
    nesEnv: "production",
  });
  await s.invoicing.saveSettings({ mode: "direct", vat: VAT }, OWNER);
  const r = await book([1]);
  await s.invoicing.processBatch();
  const rec = await record(r);
  // NES imzayı bekletiyor.
  nes.docs.get(rec.uuid).status = "Waiting";
  advance(DAY);
  await s.invoicing.pollOpenDocuments();
  assert.equal((await record(r)).status, "issued");
  assert.equal((await record(r)).signed, false);
  advance(7 * DAY);
  await s.invoicing.pollOpenDocuments();
  const after = await record(r);
  assert.equal(after.status, "manual");
  assert.match(after.last_error, /7 gün/);
  assert.equal(nes.uploads().length, 1);
  assert.equal(nes.emails.length, 0);
  const [alert] = await problems();
  assert.ok(alert.body.includes(CHECK_DOCUMENT), alert.body);
  assert.ok(!alert.body.includes(CUT_BY_HAND));
});

test("NES hesabı VKN'si farklıysa failed", async (t) => {
  const { s, nes, book, record, problems } = await setup(t);
  const r = await book([1]);
  nes.identity = [{ value: "1234567890" }];
  await s.invoicing.processBatch();
  const rec = await record(r);
  assert.equal(rec.status, "failed");
  assert.match(rec.last_error, /vergi numarası/);
  assert.equal(nes.uploads().length, 0);
  assert.equal((await problems()).length, 1);
});

test("siteden kartla ödenen rezervasyonda her belge internet satışı ve kendi ödeme tarihiyle; panel rezervasyonunda EXT_* yok", async (t) => {
  const { s, d, nes, book, advance } = await setup(t);
  const site = async (seat, name) => {
    const h = await s.hold(d.id, [seat]);
    return s.reserve({
      holdToken: h.token,
      name,
      email: "web@example.com",
      phone: "05550000000",
      passengers: [name],
      paymentMode: "full",
    });
  };
  const card = await site(5, "Can Demir"),
    eft = await site(6, "Ece Kaya");
  advance(MINUTE);
  // 2026-10-17 06:02 UTC = 09:02 İstanbul: kapora kartla.
  await s.workflow.payment(card.reference, {
    amount: 45000,
    method: "online:vakifbank",
    externalReference: "VB-1",
  });
  await s.workflow.payment(eft.reference, {
    amount: eft.total,
    method: "bank_transfer",
    by: AGENT,
  });
  // Ertesi gün kalan kartla; ilk ödeme ancak şimdi işlenir.
  advance(DAY);
  const paid = await s.workflow.payment(card.reference, {
    amount: card.total - 45000,
    method: "online:vakifbank",
    externalReference: "VB-2",
  });
  const panel = await book([1]);
  await s.invoicing.processBatch();
  const xmlOf = (r) =>
    nes
      .uploads()
      .find((c) => c.form.SourceAppRecordId.startsWith(r.reference + "-")).xml;
  const ref = (xml, code) =>
    new RegExp(
      `<cac:AdditionalDocumentReference><cbc:ID>([^<]*)</cbc:ID><cbc:IssueDate>[^<]*</cbc:IssueDate><cbc:DocumentTypeCode>${code}</cbc:DocumentTypeCode>`,
    ).exec(xml)?.[1] ?? null;
  const [deposit, rest] = paid.ledger
    .filter((p) => p.kind === "payment")
    .map(
      (p) =>
        nes.uploads().find((c) => uuidOf(c.xml) === invoiceUuid(p.id, "test"))
          .xml,
    );
  for (const web of [deposit, rest]) {
    assert.equal(ref(web, "SEND_TYPE"), "ELEKTRONIK");
    assert.equal(ref(web, "EXT_IS_ONLINE_SALE"), ".");
    assert.equal(ref(web, "EXT_ONLINE_STORE_URL"), "https://rotakars.test");
    assert.equal(ref(web, "EXT_PAYMENT_METHOD"), "KREDIKARTI/BANKAKARTI");
    assert.equal(tag(web, "cbc:PaymentMeansCode"), "48");
    assert.equal(tag(web, "cbc:IssueDate"), "2026-10-18");
    // GİB internet satışı: hizmeti veren (satıcı) taşıyıcı, hizmet (sefer) tarihi gönderim tarihi.
    assert.equal(tag(web, "cbc:ActualDespatchDate"), d.date);
    assert.match(
      web,
      /<cac:CarrierParty><cac:PartyIdentification><cbc:ID schemeID="VKN">/,
    );
  }
  // Ödeme tarihi her belgede o ödemenin anıdır.
  assert.equal(ref(deposit, "EXT_PAYMENT_DATE"), "2026-10-17");
  assert.equal(ref(rest, "EXT_PAYMENT_DATE"), "2026-10-18");
  assert.equal(tag(deposit, "cbc:PayableAmount"), "450.00");
  // Havaleyle ödenen site rezervasyonu faturalanmaz.
  assert.ok(
    !nes
      .uploads()
      .some((c) => c.form.SourceAppRecordId.startsWith(eft.reference + "-")),
  );
  const agency = xmlOf(panel);
  assert.doesNotMatch(agency, /<cac:Delivery>/);
  assert.equal(ref(agency, "SEND_TYPE"), "ELEKTRONIK");
  assert.doesNotMatch(
    agency,
    /EXT_IS_ONLINE_SALE|EXT_ONLINE_STORE_URL|EXT_PAYMENT_METHOD|EXT_PAYMENT_DATE/,
  );
  assert.doesNotMatch(agency, /PaymentMeans/);
});

const outboxOf = async (s, kind) =>
  (await s.db.find("notification_outbox", {})).filter(
    (m) => m.kind === "agency_" + kind,
  );

test("yanıtı kaybolan yüklemeden sonra ödeme iade edilirse belge find ile sahiplenilir, iade uyarısı gider", async (t) => {
  const { s, nes, book, pay, record, advance } = await setup(t, {
    nesEnv: "production",
  });
  const r = await book([1]);
  nes.on("POST /earchive/v1/uploads/document", async (real) => {
    await real();
    throw new TypeError("fetch failed");
  });
  await s.invoicing.processBatch();
  assert.ok((await record(r)).uploaded_at);
  await pay(r, 150000, { kind: "refund" });
  // NES'e o an ulaşılamazsa kayıt kapanmaz, yeniden denenir.
  nes.on("GET /earchive/v1/invoices", () => json(503, {}));
  advance(MINUTE);
  await s.invoicing.processBatch();
  let rec = await record(r);
  assert.equal(rec.status, "queued");
  assert.match(rec.last_error, /yeniden denenecek \(HTTP 503\)/);
  assert.equal((await outboxOf(s, "invoice_refund")).length, 0);
  advance(5 * MINUTE);
  await s.invoicing.processBatch();
  rec = await record(r);
  assert.equal(rec.status, "draft");
  assert.equal(rec.billed_total, 150000);
  assert.equal(rec.last_error, null);
  assert.equal(nes.uploads().length, 1);
  const [alert] = await outboxOf(s, "invoice_refund");
  assert.ok(
    alert.body.includes(
      "Kartla ödenen 1.500,00 TL'nin faturası kesildi, 1.500,00 TL iade edildi.",
    ),
    alert.body,
  );
});

test("yanıtı kaybolan yükleme find ile sahiplenilir; arada toplam artsa da tutar ödemeninkidir", async (t) => {
  const { s, nes, book, record, advance } = await setup(t);
  const r = await book([1]);
  nes.on("POST /earchive/v1/uploads/document", async (real) => {
    await real();
    throw new TypeError("fetch failed");
  });
  await s.invoicing.processBatch();
  await s.workflow.addExtra(
    r.reference,
    { type: "other", label: "Müze girişi", amount: 20000 },
    { by: AGENT },
  );
  advance(MINUTE);
  const before = nes.calls.length;
  await s.invoicing.processBatch();
  assert.deepEqual(nes.routes().slice(before), [
    "GET /earchive/v1/invoices",
    "GET /earchive/v1/invoices/drafts",
  ]);
  const rec = await record(r);
  assert.equal(rec.status, "draft");
  assert.equal(rec.billed_total, 150000);
  assert.equal(rec.last_error, null);
  assert.equal(nes.uploads().length, 1);
});

test("yüklemesi başlamış ama NES'te olmayan, tamamen iade edilen ödeme refunded olur; yeniden yüklenmez", async (t) => {
  const { s, nes, book, pay, record, advance } = await setup(t, {
    nesEnv: "production",
  });
  const r = await book([1]);
  // İstek NES'e hiç ulaşmadı.
  nes.on("POST /earchive/v1/uploads/document", () => {
    throw new TypeError("fetch failed");
  });
  await s.invoicing.processBatch();
  assert.ok((await record(r)).uploaded_at);
  await pay(r, 150000, { kind: "refund" });
  advance(MINUTE);
  const before = nes.calls.length;
  await s.invoicing.processBatch();
  assert.deepEqual(nes.routes().slice(before), [
    "GET /earchive/v1/invoices",
    "GET /earchive/v1/invoices/drafts",
  ]);
  const rec = await record(r);
  assert.equal(rec.status, "refunded");
  assert.equal(rec.last_error, REFUNDED_NOTE);
  assert.equal(nes.uploads().length, 1);
  assert.equal((await outboxOf(s, "invoice_refund")).length, 0);
});

test("tarama kaydı kaçan kart ödemesini kuyruğa alır; nakit ödemeyi ve kaydı olanı almaz", async (t) => {
  const { s, book, records, record, advance } = await setup(t);
  const r = await book([1]);
  const cash = await book([2], { method: "cash" });
  // Kuyruğa alma hatası olmuş gibi: kayıt yok.
  await s.db.remove("invoices", {});
  advance(MINUTE);
  const considered = [],
    consider = s.invoicing.consider;
  s.invoicing.consider = (reference, ...rest) => {
    considered.push(reference);
    return consider(reference, ...rest);
  };
  await s.invoicing.sweep();
  assert.deepEqual(considered, [r.reference]);
  const rec = await record(r);
  assert.equal(rec.status, "queued");
  assert.equal(rec.payment_id, cardOf(r).id);
  assert.deepEqual(await records(cash), []);
  // Kaydı olan ödeme için consider çağrılmaz.
  await s.invoicing.sweep();
  assert.deepEqual(considered, [r.reference]);
  // Mod kapalıyken tarama kuyruğa almaz.
  await s.db.remove("invoices", {});
  await s.invoicing.saveSettings({ mode: "off", vat: VAT }, OWNER);
  await s.invoicing.sweep();
  assert.equal(await record(r), null);
});

test("belge serisi: panelde girilen seri NES varsayılanından önce gelir; seri yoksa ya da okunamazsa belge gönderilmez", async (t) => {
  const { s, nes, book, record } = await setup(t);
  // Panelde seri girilir: NES'e seri sorulmaz, belge numarası o seriyle gider.
  await s.invoicing.saveSettings(
    { mode: "draft", series: { earsiv: "web" } },
    OWNER,
  );
  assert.equal((await s.invoicing.settings()).series.earsiv, "WEB");
  const a = await book([1]);
  await s.invoicing.processBatch();
  assert.equal(tag(nes.uploads()[0].xml, "cbc:ID"), "WEB");
  assert.ok(!nes.routes().includes("GET /earchive/v1/definitions/series"));
  assert.equal((await record(a)).status, "draft");
  await assert.rejects(
    s.invoicing.saveSettings(
      { mode: "draft", series: { earsiv: "GIB" } },
      OWNER,
    ),
  );

  // Panelde seri yok, NES'te de varsayılan yok: belge gönderilmez, sebep yazılır.
  await s.invoicing.saveSettings(
    { mode: "draft", series: { earsiv: "" } },
    OWNER,
  );
  nes.series = [{ serie: "ESK", isDefault: false, activeStatus: "Active" }];
  const b = await book([2]);
  await s.invoicing.processBatch();
  const rb = await record(b);
  assert.equal(rb.status, "failed");
  assert.match(rb.last_error, /varsayılan e-Arşiv serisi yok/);
  assert.equal(nes.uploads().length, 1);
});

test("belge serisi okunamazsa (yetki) fatura failed olur, yükleme yapılmaz", async (t) => {
  const { nes, book, record, s } = await setup(t);
  nes.always("GET /earchive/v1/definitions/series", () =>
    json(403, { message: "Forbidden" }),
  );
  const r = await book([3]);
  await s.invoicing.processBatch();
  const rec = await record(r);
  assert.equal(rec.status, "failed");
  assert.match(rec.last_error, /NES belge serileri okunamadı/);
  assert.equal(nes.uploads().length, 0);
});

test("eski (payment_id'siz) taslak NES'te silinince manual olur; bildirim Tekrar dene demez", async (t) => {
  const { s, book, now, advance, problems } = await setup(t);
  const r = await book([1], { method: "cash" });
  await s.db.insert("invoices", `test:${r.id}`, {
    reservation_id: r.id,
    reference: r.reference,
    env: "test",
    uuid: invoiceUuid(r.id, "test"),
    status: "draft",
    doc_type: "earsiv",
    number: null,
    signed: null,
    billed_total: 150000,
    attempts: 1,
    uploaded_at: now(),
    issued_at: now(),
    checked_at: null,
    lease_until: 0,
    lease_token: null,
    created_at: now(),
  });
  advance(10 * MINUTE);
  await s.invoicing.pollOpenDocuments();
  const rec = await s.db.one("invoices", { _id: `test:${r.id}` });
  assert.equal(rec.status, "manual");
  const alerts = await problems();
  assert.equal(alerts.length, 1);
  assert.ok(!alerts[0].body.includes("Tekrar dene"), alerts[0].body);
  assert.ok(alerts[0].body.includes("Faturası elle kesildi"), alerts[0].body);
});
