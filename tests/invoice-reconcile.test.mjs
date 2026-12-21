// Faturalar "Kontrol": NES'teki faturalar (portaldan elle kesilenler dahil) online kart
// ödemeleriyle eşleştirilir. Kendi otomatik faturası olan ödeme `auto`, NES'te elle kesilmiş tek
// adayı olan `matched` (referansla ya da ad + tutar + tarihle), adayı olmayan `pending`, birden çok
// adayı olan `unsure`. Onaylanan eşleşme her zaman `matched`. Nakit ödemeler listelenmez, kendi
// faturalarımız elle kesilmiş sayılmaz. Tarih aralığı en çok 92 gün; NES listesi 20 sayfayla
// sınırlı ve 10 dakika önbellekte. Rehber hiçbir uca erişemez. Sahte NES, openStore'un nesFetch
// seçeneğiyle verilir.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { openStore } from "../server/store.mjs";
import { createApp } from "../server/app.mjs";
import { invoiceUuid } from "../server/invoice-ubl.mjs";
import { spans } from "../server/invoice-reconcile.mjs";

const KEY = "nes-test-key-SECRET-123";
const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;
const AGENT = { id: "ops-1", role: "operations", name: "Operasyon" };
const OWNER = {
  email: "sahip@rotakars.test",
  name: "Sahip",
  password: "sahip-parolasi-2026",
};
const CARD = "online:vakifbank";
const TODAY = "2026-10-17";

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * Bellek içi NES faturaları: `add(docType, doc)` ile belge eklenir (`text` NES'in serbest metin
 * aramasında bulunan içeriktir, ör. nottaki rezervasyon referansı). Liste uçları tarih (belge
 * tarihi), arama ve uuid süzgeciyle sayfalı döner; PDF ucu her belge için PDF verir. Yalın gün
 * `endDate` o günün 00:00'ı sayılır (son gün hariç). Belgenin durum alanları (`status`,
 * `outgoingStatus`, `recordStatus`, `documentAnswer`, `typeCode`, `currency`) verilebilir;
 * `leaky` iptal belgesi iptal süzgecine rağmen listede gelir.
 */
function fakeNes() {
  const docs = { earsiv: [], efatura: [] },
    calls = [],
    always = {};
  const nes = {
    docs,
    calls,
    always: (route, fn) => (always[route] = fn),
    add(docType, doc) {
      const full = {
        id: randomUUID(),
        number: "ELL2026" + String(docs[docType].length + 1).padStart(9, "0"),
        issueDate: TODAY,
        canceled: false,
        text: "",
        ...doc,
      };
      docs[docType].push(full);
      return full;
    },
    lists: (docType) =>
      calls.filter(
        (c) =>
          c.path ===
            (docType === "earsiv"
              ? "/earchive/v1/invoices"
              : "/einvoice/v1/outgoing/invoices") &&
          !c.params.query &&
          !c.params.uuid,
      ),
    searches: () => calls.filter((c) => c.params.query),
  };
  const item = (d, docType) => ({
    id: d.id,
    createdAt: d.issueDate + "T10:00:00+03:00",
    issueDate: d.issueDate + "T00:00:00",
    documentNumber: d.number,
    payableAmount: d.payable / 100,
    isCanceled: d.canceled,
    archiveDocumentStatus: d.status ?? "Signed",
    outgoingStatus:
      d.outgoingStatus ?? "EnvelopeHasBeenTransferredToReceiverSuccessfully",
    recordStatus: d.recordStatus ?? "Succeed",
    documentAnswer: d.documentAnswer ?? "None",
    invoiceTypeCode: d.typeCode ?? "SATIS",
    documentCurrencyCode: d.currency ?? "TRY",
    accountingCustomerParty: {
      partyIdentification: d.buyerId || "11111111111",
      partyName: d.partyName || "",
      firstName: d.firstName || "",
      familyName: d.familyName || "",
      ...(docType === "efatura" ? { alias: "urn:mail:pk@x.com" } : {}),
    },
  });
  function handle(url) {
    const path = url.pathname,
      p = Object.fromEntries(url.searchParams);
    const list =
      /^\/(earchive\/v1\/invoices|einvoice\/v1\/outgoing\/invoices)(\/drafts)?$/.exec(
        path,
      );
    if (list) {
      const docType = list[1].startsWith("earchive") ? "earsiv" : "efatura";
      if (list[2]) return json(200, { data: [] });
      // Canlı NES: tek istekte tarih aralığı en fazla 31 gün (2026-12-22 canlıda görüldü).
      // Güvenli yorum: bitiş ile başlangıç arasında en çok 30 gün fark.
      if (
        p.startDate &&
        p.endDate &&
        (Date.parse(p.endDate) - Date.parse(p.startDate)) / 86400000 > 30
      )
        return json(400, {
          message: "Maksimum tarih aralığı aşıldı",
          errors: [
            {
              code: "MAX_DATE_RANGE",
              description: "Tarih aralığı en fazla 31 gün olabilir",
            },
          ],
        });
      let rows = docs[docType].filter(
        (d) =>
          (!p.uuid || d.id === p.uuid) &&
          (!p.query || d.text.includes(p.query)) &&
          (!p.startDate || d.issueDate >= p.startDate) &&
          (!p.endDate || d.issueDate < p.endDate) &&
          (p.includeCanceledDocuments !== "false" || !d.canceled || d.leaky),
      );
      const size = Number(p.pageSize) || 10,
        page = Number(p.page) || 1;
      const total = rows.length;
      rows = rows.slice((page - 1) * size, page * size);
      return json(200, {
        page,
        pageSize: size,
        totalCount: total,
        data: rows.map((d) => item(d, docType)),
      });
    }
    const pdf =
      /^\/(?:earchive\/v1\/invoices|einvoice\/v1\/outgoing\/invoices)\/([^/]+)\/pdf$/.exec(
        path,
      );
    if (pdf)
      return new Response(Buffer.from(`%PDF-1.4 ${pdf[1]}`), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });
    if (path === "/general/v1/management/identifications")
      return json(200, [{ value: "7351872966" }]);
    return json(404, {});
  }
  nes.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const call = {
      route: `${init.method || "GET"} ${url.pathname}`,
      path: url.pathname,
      params: Object.fromEntries(url.searchParams),
      auth: init.headers?.Authorization ?? null,
    };
    calls.push(call);
    const real = () => handle(url);
    const next = always[call.route];
    return next ? next(real, call, init) : real();
  };
  return nes;
}

async function fixture(t, { key = true, extraEnv = {} } = {}) {
  let now = Date.parse(`${TODAY}T06:00:00Z`);
  const nes = fakeNes();
  const env = {
      ADMIN_PASSWORD: "ilk-kurulum-parolasi",
      SITE_URL: "https://rotakarsturizm.com",
      PAYMENT_PROVIDER: "test",
      AGENCY_EMAIL: "ekip@rotakars.test",
      NES_ENV: "test",
      ...(key ? { NES_API_KEY: KEY } : {}),
      ...extraEnv,
    },
    store = await openStore(":memory:", {
      clock: () => now,
      env,
      nesFetch: nes.fetch,
    }),
    server = createApp(store, { env }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await store.db.close();
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = "";
  const send = (path, body, { as = cookie } = {}) =>
    fetch(base + path, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "Content-Type": "application/json",
        "X-Rota-Client": "web",
        Cookie: as,
      },
    });
  const call = async (path, body, options) => {
    const r = await send(path, body, options);
    return {
      status: r.status,
      json: await r.json().catch(() => null),
      cookie: r.headers.get("set-cookie")?.split(";")[0],
    };
  };
  const download = async (path, options) => {
    const r = await send(path, undefined, options);
    const buffer = Buffer.from(await r.arrayBuffer());
    return {
      status: r.status,
      type: r.headers.get("content-type"),
      cache: r.headers.get("cache-control"),
      text: buffer.toString("utf8"),
    };
  };
  cookie = (await call("/admin/login", { password: "ilk-kurulum-parolasi" }))
    .cookie;
  cookie = (await call("/admin/users", { ...OWNER, role: "owner" })).cookie;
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
  let seat = 0;
  // Panelden açılan rezervasyon: tek koltuk, 1.500,00 TL.
  const book = (name) =>
    store.adminReserve(
      {
        departureId: d.id,
        seats: [++seat],
        name,
        phone: "05551112233",
        email: `m${seat}@example.com`,
        passengers: [name],
        paymentMode: "deposit",
        notes: "",
        confirm: false,
      },
      AGENT,
    );
  const pay = async (r, amount, method = CARD) => {
    const externalReference = "VB-" + randomUUID();
    await store.workflow.payment(r.reference, {
      amount,
      method,
      kind: "payment",
      externalReference,
      ...(method === CARD ? {} : { by: AGENT }),
    });
    return store.db.one("payment_ledger", {
      external_reference: externalReference,
    });
  };
  // Ödemenin kendi fatura kaydı (işleyicinin yazdığı alanlarla).
  const record = (r, p, status, extra = {}) =>
    store.db.col("invoices").updateOne(
      { _id: `test:pay:${p.id}` },
      {
        $set: {
          reservation_id: r.id,
          reference: r.reference,
          env: "test",
          payment_id: p.id,
          payment_amount: p.amount,
          payment_at: p.created_at,
          uuid: invoiceUuid(p.id, "test"),
          status,
          doc_type: "earsiv",
          number: null,
          created_at: p.created_at,
          ...extra,
        },
      },
      { upsert: true },
    );
  const reconcile = (query = "", options) =>
    call(
      "/admin/invoices/reconcile" + (query ? "?" + query : ""),
      undefined,
      options,
    );
  const rowOf = (res, paymentId) => {
    for (const [group, rows] of Object.entries(res.json.groups)) {
      const row = rows.find((x) => x.payment_id === paymentId);
      if (row) return { group, ...row };
    }
    return null;
  };
  return {
    store,
    nes,
    call,
    download,
    addUser,
    book,
    pay,
    record,
    reconcile,
    rowOf,
    now: () => now,
    advance: (ms) => (now += ms),
  };
}

test("ad + tutar + tarihle tek aday matched, iki aday unsure, aday yok pending; nakit listelenmez", async (t) => {
  const { nes, book, pay, reconcile, rowOf } = await fixture(t);
  const mehmet = await book("Mehmet Demir"),
    zeynep = await book("Zeynep Kaya"),
    ali = await book("Ali Can"),
    fatma = await book("Fatma Şahin"),
    nakit = await book("Nakit Müşteri");
  const pm = await pay(mehmet, 50000),
    mehmetCash = await pay(mehmet, 10000, "cash"),
    pz = await pay(zeynep, 30000),
    pa = await pay(ali, 20000),
    pf = await pay(fatma, 50000),
    cashOnly = await pay(nakit, 40000, "cash");
  // Türkçe büyük harf, noktalama ve boşluk farkı eşleşmeyi bozmaz.
  const m = nes.add("earsiv", {
    firstName: "mehmet",
    familyName: "  demir.",
    payable: 50000,
  });
  nes.add("earsiv", { partyName: "ZEYNEP KAYA", payable: 30000 });
  nes.add("efatura", {
    partyName: "Zeynep  Kaya",
    payable: 30000,
    issueDate: "2026-10-15",
  });
  // Ali'nin tutarındaki belge ödemeden 5 gün önce: pencere dışında.
  nes.add("earsiv", {
    partyName: "ALİ CAN",
    payable: 20000,
    issueDate: "2026-10-12",
  });
  // Fatma'nınki rezervasyon toplamıyla (1.500,00 TL) kesilmiş.
  const f = nes.add("earsiv", { partyName: "FATMA ŞAHİN", payable: 150000 });

  const res = await reconcile();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.truncated, false);
  const ids = Object.values(res.json.groups)
    .flat()
    .map((x) => x.payment_id);
  assert.ok(!ids.includes(mehmetCash.id), "nakit listelenmez");
  assert.ok(!ids.includes(cashOnly.id), "nakit listelenmez");
  assert.equal(ids.length, 4);

  const rm = rowOf(res, pm.id);
  assert.equal(rm.group, "issued");
  assert.equal(rm.state, "matched");
  assert.equal(rm.reference, mehmet.reference);
  assert.equal(rm.amount, 50000);
  assert.equal(rm.payment_at, pm.created_at);
  assert.deepEqual(rm.buyer, { type: "individual", name: "Mehmet Demir" });
  assert.equal(rm.matches.length, 1);
  assert.equal(rm.matches[0].uuid, m.id);
  assert.equal(rm.matches[0].number, m.number);
  assert.equal(rm.matches[0].confidence, "heuristic");
  assert.equal(rm.matches[0].doc_type, "earsiv");
  assert.equal(rm.reason, null);
  assert.equal(rm.draft, false);
  assert.equal(rm.refunded, 0);
  assert.equal(rm.reservation_total, 150000);

  const rz = rowOf(res, pz.id);
  assert.equal(rz.group, "unsure");
  assert.equal(rz.state, "unsure");
  assert.equal(rz.matches.length, 2);
  assert.equal(rz.reason, "multiple_candidates");
  assert.deepEqual(rz.matches.map((x) => x.doc_type).sort(), [
    "earsiv",
    "efatura",
  ]);

  const ra = rowOf(res, pa.id);
  assert.equal(ra.group, "pending");
  assert.equal(ra.state, "pending");
  assert.deepEqual(ra.matches, []);
  assert.equal(ra.reason, null);

  const rf = rowOf(res, pf.id);
  assert.equal(rf.state, "matched");
  assert.equal(rf.matches[0].uuid, f.id);

  assert.deepEqual(res.json.counts, { issued: 2, pending: 1, unsure: 1 });
  // NES listeleri iki belge türü için 100'lük sayfayla, iptaller hariç çekilir.
  for (const docType of ["earsiv", "efatura"]) {
    const [first] = nes.lists(docType);
    assert.equal(first.params.pageSize, "100");
    assert.equal(first.auth, `Bearer ${KEY}`);
  }
  assert.equal(nes.lists("earsiv")[0].params.includeCanceledDocuments, "false");
});

test("referansla aranınca tek belge: kesin eşleşme; arama yalnız adaysız ya da çok adaylı ödemede", async (t) => {
  const { nes, book, pay, reconcile, rowOf } = await fixture(t);
  const hasan = await book("Hasan Öz"),
    mehmet = await book("Mehmet Demir");
  const ph = await pay(hasan, 40000),
    pm = await pay(mehmet, 50000);
  const h = nes.add("earsiv", {
    partyName: "Öz Ticaret Ltd. Şti.",
    payable: 40000,
    text: `Rezervasyon ${hasan.reference}`,
  });
  nes.add("earsiv", { partyName: "Mehmet Demir", payable: 50000 });
  const res = await reconcile();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const rh = rowOf(res, ph.id);
  assert.equal(rh.state, "matched");
  assert.equal(rh.matches[0].uuid, h.id);
  assert.equal(rh.matches[0].confidence, "reference");
  assert.equal(rowOf(res, pm.id).matches[0].confidence, "heuristic");
  const searched = nes.searches().map((c) => c.params.query);
  assert.ok(searched.includes(hasan.reference));
  assert.ok(!searched.includes(mehmet.reference), "tek adaylı ödeme aranmaz");
});

test("kendi otomatik faturamız elle kesilmiş sayılmaz; issued, manual_issued ve eski kayıt auto; iade edilen listelenmez", async (t) => {
  const { store, nes, book, pay, record, reconcile, rowOf, advance, now } =
    await fixture(t);
  const ayse = await book("Ayşe Yılmaz"),
    kemal = await book("Kemal Ak"),
    selin = await book("Selin Er"),
    iade = await book("İade Müşteri"),
    eski = await book("Eski Müşteri");
  const pa = await pay(ayse, 50000),
    pk = await pay(kemal, 60000),
    ps = await pay(selin, 70000),
    pi = await pay(iade, 80000);
  // Ayşe'nin kaydı hatada; NES'te bu kaydın ETTN'li belgesi ad, tutar, tarih ve referansla
  // eşleşse de elle kesilmiş aday sayılmaz.
  await record(ayse, pa, "failed");
  nes.add("earsiv", {
    id: invoiceUuid(pa.id, "test"),
    partyName: "AYŞE YILMAZ",
    payable: 50000,
    text: ayse.reference,
  });
  await record(kemal, pk, "issued", { number: "RKA2026000000001" });
  await record(selin, ps, "manual_issued", { number: "ELLE-1" });
  await record(iade, pi, "refunded");
  nes.add("earsiv", { partyName: "İADE MÜŞTERİ", payable: 80000 });
  // Eski rezervasyon başı kesilmiş kayıt: geçişten önceki kart ödemesi auto, sonraki değil.
  await store.db.update(
    "integration_settings",
    { _id: "invoicing" },
    { "body.migratedAt": now() + MINUTE },
  );
  const before = await pay(eski, 30000);
  advance(2 * MINUTE);
  const after = await pay(eski, 40000);
  await store.db.insert("invoices", `test:${eski.id}`, {
    reservation_id: eski.id,
    reference: eski.reference,
    env: "test",
    uuid: invoiceUuid(eski.id, "test"),
    status: "issued",
    doc_type: "earsiv",
    number: "RKA2026000000099",
    billed_total: 30000,
    issued_at: now() - MINUTE,
    created_at: now() - 3 * MINUTE,
  });

  const res = await reconcile();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const ra = rowOf(res, pa.id);
  assert.equal(ra.state, "pending");
  assert.deepEqual(ra.matches, []);
  const rk = rowOf(res, pk.id);
  assert.equal(rk.state, "auto");
  assert.equal(rk.group, "issued");
  assert.equal(rk.invoice.number, "RKA2026000000001");
  assert.equal(rk.invoice.id, `test:pay:${pk.id}`);
  assert.equal(rowOf(res, ps.id).state, "auto");
  assert.equal(rowOf(res, pi.id), null, "iade edilen ödeme listelenmez");
  const rb = rowOf(res, before.id);
  assert.equal(rb.state, "auto");
  assert.equal(rb.invoice.number, "RKA2026000000099");
  assert.equal(rowOf(res, after.id).state, "pending");
});

test("onaylanan eşleşme matched olur ve denetim kaydı yazılır; kendi faturamız, nakit ve geçersiz girdi reddedilir", async (t) => {
  const { store, nes, book, pay, record, reconcile, rowOf, call } =
    await fixture(t);
  const zeynep = await book("Zeynep Kaya"),
    ayse = await book("Ayşe Yılmaz");
  const pz = await pay(zeynep, 30000),
    cash = await pay(zeynep, 10000, "cash"),
    pa = await pay(ayse, 20000);
  await record(ayse, pa, "failed");
  const a = nes.add("earsiv", { partyName: "Zeynep Kaya", payable: 30000 });
  nes.add("efatura", { partyName: "Zeynep Kaya", payable: 30000 });
  const first = await reconcile();
  assert.equal(rowOf(first, pz.id).state, "unsure");

  const confirm = (body, options) =>
    call("/admin/invoices/reconcile/confirm", body, options);
  const ok = await confirm({ paymentId: pz.id, nesUuid: a.id });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const res = await reconcile();
  const rz = rowOf(res, pz.id);
  assert.equal(rz.state, "matched");
  assert.equal(rz.group, "issued");
  assert.equal(rz.matches[0].uuid, a.id);
  assert.equal(rz.matches[0].number, a.number);
  assert.equal(rz.matches[0].confidence, "confirmed");
  const saved = await store.db.find("invoice_matches", { payment_id: pz.id });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].nes_uuid, a.id);
  assert.equal(saved[0].confidence, "confirmed");
  assert.equal(saved[0].by.name, "Sahip");
  const audit = await store.db.find("reservation_audit", {
    reservation_id: zeynep.id,
    event: "invoice_match_confirmed",
  });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].details.nes_uuid, a.id);
  // Aynı ödeme yeniden onaylanınca tek eşleşme kalır.
  assert.equal(
    (await confirm({ paymentId: pz.id, nesUuid: a.id })).status,
    200,
  );
  assert.equal(
    (await store.db.find("invoice_matches", { payment_id: pz.id })).length,
    1,
  );

  const own = await confirm({
    paymentId: pz.id,
    nesUuid: invoiceUuid(pa.id, "test"),
  });
  assert.equal(own.status, 409);
  assert.match(own.json.message, /otomatik/);
  assert.equal(
    (await confirm({ paymentId: cash.id, nesUuid: a.id })).status,
    404,
  );
  assert.equal(
    (await confirm({ paymentId: "yok", nesUuid: a.id })).status,
    404,
  );
  assert.equal(
    (await confirm({ paymentId: pz.id, nesUuid: "not-a-uuid" })).status,
    400,
  );
  const missing = await confirm({ paymentId: pz.id, nesUuid: randomUUID() });
  assert.equal(missing.status, 404);
});

test("tarih aralığı: varsayılan son 30 gün, gerçek tarih, en çok 92 gün; NES listesi önbellekte", async (t) => {
  const { nes, reconcile, advance, book, pay } = await fixture(t);
  // Eşleşme bekleyen ödeme yoksa NES'e hiç gidilmez; bu yüzden bir kart ödemesi var.
  await pay(await book("Ayşe Yılmaz"), 50000);
  const res = await reconcile();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.to, TODAY);
  assert.equal(res.json.from, "2026-09-17");
  for (const q of [
    "from=2026-02-31&to=2026-03-02",
    "from=2026-10-01&to=2026-13-01",
    "from=2026-10-10&to=2026-10-01",
    "from=17.10.2026",
  ]) {
    const bad = await reconcile(q);
    assert.equal(bad.status, 400, q);
    assert.ok(bad.json.message, q);
  }
  const wide = await reconcile("from=2026-06-01&to=2026-10-01");
  assert.equal(wide.status, 400);
  assert.match(wide.json.message, /92 gün/);
  assert.equal(
    (await reconcile("from=2026-07-01&to=2026-10-01")).status,
    200,
    "92 gün kabul",
  );
  // Aynı aralık 10 dakika içinde NES'ten yeniden çekilmez.
  const listed = nes.lists("earsiv").length;
  await reconcile();
  assert.equal(nes.lists("earsiv").length, listed);
  advance(11 * MINUTE);
  await reconcile();
  assert.ok(nes.lists("earsiv").length > listed);
});

test("NES listesi 20 sayfayla sınırlı: truncated; NES hatası 502, anahtar sızmaz; anahtar yoksa 409", async (t) => {
  const { nes, reconcile, book, pay } = await fixture(t);
  await pay(await book("Ayşe Yılmaz"), 50000);
  nes.always("GET /earchive/v1/invoices", (_real, c) =>
    json(200, {
      page: Number(c.params.page),
      pageSize: 100,
      totalCount: 100000,
      data: [
        {
          id: randomUUID(),
          createdAt: TODAY + "T10:00:00+03:00",
          issueDate: TODAY + "T00:00:00",
          documentNumber: "X",
          payableAmount: 1,
          isCanceled: false,
          accountingCustomerParty: {
            partyIdentification: "1",
            partyName: "Başka",
            firstName: "",
            familyName: "",
          },
        },
      ],
    }),
  );
  const res = await reconcile();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.truncated, true);
  // Varsayılan pencere iki parça (en çok 30 gün): her parça 20 sayfada kesilir.
  assert.equal(nes.lists("earsiv").length, 40);

  nes.always("GET /einvoice/v1/outgoing/invoices", () =>
    json(500, { message: `boom ${KEY}` }),
  );
  const failed = await reconcile("from=2026-10-02&to=2026-10-17");
  assert.equal(failed.status, 502);
  assert.match(failed.json.message, /NES/);
  assert.ok(!JSON.stringify(failed.json).includes(KEY));

  const { reconcile: noKey } = await fixture(t, { key: false });
  const none = await noKey();
  assert.equal(none.status, 409);
  assert.equal(none.json.message, "NES anahtarı tanımlı değil");
});

test("NES PDF'i: belge türü ve ETTN doğrulanır; rehber hiçbir Kontrol ucuna erişemez", async (t) => {
  const { download, addUser, call, reconcile, book, pay } = await fixture(t);
  const p = await pay(await book("Ayşe Yılmaz"), 50000);
  const uuid = randomUUID();
  const ok = await download(`/admin/invoices/nes/earchive/${uuid}/pdf`);
  assert.equal(ok.status, 200);
  assert.match(ok.type, /pdf/);
  assert.equal(ok.cache, "private, no-store");
  assert.equal(ok.text, `%PDF-1.4 ${uuid}`);
  assert.equal(
    (await download(`/admin/invoices/nes/einvoice/${uuid}/pdf`)).status,
    200,
  );
  assert.equal(
    (await download(`/admin/invoices/nes/earsiv/${uuid}/pdf`)).status,
    400,
  );
  assert.equal(
    (await download(`/admin/invoices/nes/earchive/abc/pdf`)).status,
    400,
  );
  const ops = await addUser("ops@rotakars.test", "operations");
  assert.equal((await reconcile("", { as: ops })).status, 200);
  const guide = await addUser("rehber@rotakars.test", "guide");
  assert.equal((await reconcile("", { as: guide })).status, 403);
  assert.equal(
    (
      await call(
        "/admin/invoices/reconcile/confirm",
        { paymentId: p.id, nesUuid: uuid },
        { as: guide },
      )
    ).status,
    403,
  );
  assert.equal(
    (await download(`/admin/invoices/nes/earchive/${uuid}/pdf`, { as: guide }))
      .status,
    403,
  );
});

test("referans araması tutarı tutmayan belgeyi kabul etmez: kaporaya kesilen fatura bakiye ödemesini Kesildi yapmaz", async (t) => {
  const { nes, book, pay, reconcile, rowOf } = await fixture(t);
  const r = await book("Deniz Arslan");
  const deposit = await pay(r, 50000),
    balance = await pay(r, 100000);
  const d = nes.add("earsiv", {
    partyName: "DENİZ ARSLAN",
    payable: 50000,
    text: `Kapora ${r.reference}`,
  });
  const res = await reconcile();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const rd = rowOf(res, deposit.id);
  assert.equal(rd.state, "matched");
  assert.equal(rd.matches[0].uuid, d.id);
  assert.equal(rd.reason, null);
  const rb = rowOf(res, balance.id);
  assert.equal(rb.state, "unsure");
  assert.equal(rb.reason, "amount_mismatch");
  assert.deepEqual(
    rb.matches.map((m) => [m.uuid, m.confidence]),
    [[d.id, "reference"]],
  );
  assert.deepEqual(res.json.counts, { issued: 1, pending: 0, unsure: 1 });
});

test("bir NES belgesi iki ödemeyi Kesildi yapmaz: ikisi de Emin değilim; onaylanan eşleşme belgeyi diğerinden alır", async (t) => {
  const { nes, book, pay, reconcile, rowOf, call } = await fixture(t);
  const a = await book("Ayşe Yılmaz"),
    b = await book("Ayşe Yılmaz");
  const pa = await pay(a, 50000),
    pb = await pay(b, 50000);
  const d = nes.add("earsiv", { partyName: "AYŞE YILMAZ", payable: 50000 });
  const res = await reconcile();
  for (const p of [pa, pb]) {
    const row = rowOf(res, p.id);
    assert.equal(row.state, "unsure", p.id);
    assert.equal(row.reason, "shared_document", p.id);
    assert.ok(row.matches.some((m) => m.uuid === d.id));
  }
  // Ortak belge referansla bulunursa da aynı kural geçerli.
  const c = await book("Can Ece"),
    e = await book("Efe Su");
  const pc = await pay(c, 20000),
    pe = await pay(e, 20000);
  nes.add("earsiv", {
    partyName: "Toplu Fatura",
    payable: 20000,
    text: `${c.reference} ${e.reference}`,
  });
  const res2 = await reconcile("refresh=1");
  assert.equal(rowOf(res2, pc.id).state, "unsure");
  assert.equal(rowOf(res2, pe.id).state, "unsure");
  assert.equal(rowOf(res2, pc.id).reason, "shared_document");
  assert.equal(rowOf(res2, pe.id).reason, "shared_document");

  const ok = await call("/admin/invoices/reconcile/confirm", {
    paymentId: pa.id,
    nesUuid: d.id,
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const after = await reconcile();
  assert.equal(rowOf(after, pa.id).state, "matched");
  assert.equal(rowOf(after, pa.id).matches[0].confidence, "confirmed");
  const rb = rowOf(after, pb.id);
  assert.equal(rb.state, "pending");
  assert.deepEqual(rb.matches, []);
});

test("hatalı, reddedilen, iptal, iade ve dövizli belgeler aday ya da eşleşme olmaz; onayda da reddedilir", async (t) => {
  const { nes, book, pay, reconcile, rowOf, call } = await fixture(t);
  const r = await book("Mehmet Demir");
  const p = await pay(r, 50000);
  const base = {
    partyName: "MEHMET DEMİR",
    payable: 50000,
    text: r.reference,
  };
  const bad = [
    nes.add("earsiv", { ...base, status: "Error" }),
    nes.add("earsiv", { ...base, status: "XmlParseError" }),
    nes.add("earsiv", { ...base, canceled: true, leaky: true }),
    nes.add("earsiv", { ...base, typeCode: "IADE" }),
    nes.add("earsiv", { ...base, typeCode: "TEVKIFATIADE" }),
    nes.add("earsiv", { ...base, currency: "USD" }),
    nes.add("efatura", { ...base, documentAnswer: "Rejected" }),
    nes.add("efatura", {
      ...base,
      outgoingStatus: "ErrorHasBeenDetectedInEnvelopeByGib",
    }),
    nes.add("efatura", {
      ...base,
      recordStatus: "Error",
      outgoingStatus: "Waiting",
    }),
  ];
  const res = await reconcile();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const row = rowOf(res, p.id);
  assert.equal(row.state, "pending");
  assert.deepEqual(row.matches, []);
  assert.ok(nes.searches().length > 0, "referans araması da yapıldı");
  for (const d of bad) {
    const out = await call("/admin/invoices/reconcile/confirm", {
      paymentId: p.id,
      nesUuid: d.id,
    });
    assert.equal(out.status, 409, d.id);
    assert.ok(out.json.message);
  }
  // Süreçteki (imza bekleyen) belge aday olabilir.
  const waiting = nes.add("earsiv", { ...base, status: "WaitingSign" });
  const res2 = await reconcile("refresh=1");
  assert.equal(rowOf(res2, p.id).state, "matched");
  assert.equal(rowOf(res2, p.id).matches[0].uuid, waiting.id);
});

test("ad karşılaştırması Türkçe harfleri ASCII'ye katlar (AYSE = Ayşe, ALI = Ali)", async (t) => {
  const { nes, book, pay, reconcile, rowOf } = await fixture(t);
  const pa = await pay(await book("Ayşe Yılmaz"), 50000),
    pb = await pay(await book("Ali Çağlar Öztürk"), 30000);
  nes.add("earsiv", { partyName: "AYSE YILMAZ", payable: 50000 });
  nes.add("earsiv", {
    firstName: "ALI CAGLAR",
    familyName: "OZTURK",
    payable: 30000,
  });
  const res = await reconcile();
  assert.equal(rowOf(res, pa.id).state, "matched");
  assert.equal(rowOf(res, pb.id).state, "matched");
});

test("NES penceresinin son günü dahil: endDate son günün ertesi; refresh=1 önbelleği atlar, 30 saniyede bir", async (t) => {
  const { nes, book, pay, reconcile, rowOf, advance } = await fixture(t);
  const p = await pay(await book("Ayşe Yılmaz"), 50000);
  const d = nes.add("earsiv", { partyName: "Ayşe Yılmaz", payable: 50000 });
  const res = await reconcile();
  assert.equal(rowOf(res, p.id).matches[0]?.uuid, d.id, "bugünkü belge");
  // Pencere 2026-09-14 → 2026-10-18 (son günün ertesi); NES'e en çok 30 günlük parçalarla gider.
  const [first, second] = nes.lists("earsiv");
  assert.equal(first.params.startDate, "2026-09-14");
  assert.equal(first.params.endDate, "2026-10-14");
  assert.equal(second.params.startDate, "2026-10-14");
  assert.equal(second.params.endDate, "2026-10-18");
  assert.equal(res.json.refreshed, false);

  // Her karşılaştırma iki parça ister.
  const n = () => nes.lists("earsiv").length;
  const before = n();
  const fresh = await reconcile("refresh=1");
  assert.equal(fresh.json.refreshed, true);
  assert.equal(n(), before + 2);
  const again = await reconcile("refresh=1");
  assert.equal(again.json.refreshed, false, "30 saniye dolmadı");
  assert.equal(n(), before + 2);
  advance(31000);
  assert.equal((await reconcile("refresh=1")).json.refreshed, true);
  assert.equal(n(), before + 4);
  assert.equal((await reconcile("refresh=x")).status, 400);
});

test("NES süre sınırı: istek tümüyle sınırı aşarsa 502 ve Türkçe mesaj; eşzamanlı istekler aynı listeyi paylaşır", async (t) => {
  const { nes, book, pay, reconcile } = await fixture(t, {
    extraEnv: { NES_RECONCILE_DEADLINE_MS: "400" },
  });
  await pay(await book("Ayşe Yılmaz"), 50000);
  // Önce gecikmeli ama sınır içinde yanıt: iki eşzamanlı istek NES listesini bir kez çeker.
  nes.always("GET /earchive/v1/invoices", async (real, c) => {
    if (!c.params.query) await new Promise((r) => setTimeout(r, 150));
    return real();
  });
  const [a, b] = await Promise.all([reconcile(), reconcile()]);
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.equal(b.status, 200, JSON.stringify(b.json));
  // Pencerenin iki parçası, iki istek için yine yalnız bir kez çekilir.
  assert.equal(nes.lists("earsiv").length, 2);

  // Yanıt vermeyen NES: sınırda kesilir.
  nes.always(
    "GET /earchive/v1/invoices",
    (_real, _c, init) =>
      new Promise((_res, rej) =>
        init.signal.addEventListener("abort", () => rej(new Error("abort"))),
      ),
  );
  const started = Date.now();
  const slow = await reconcile("from=2026-10-02&to=2026-10-17");
  assert.equal(slow.status, 502);
  assert.equal(
    slow.json.message,
    "NES yanıtı çok uzun sürdü; daha kısa bir tarih aralığıyla tekrar deneyin.",
  );
  assert.ok(Date.now() - started < 5000);
});

test("aynı NES belgesi eşzamanlı iki onayda tek ödemeye yazılır: ikincisi 409", async (t) => {
  const { store, nes, book, pay, call } = await fixture(t);
  const pa = await pay(await book("Zeynep Kaya"), 30000),
    pb = await pay(await book("Zeynep Kaya"), 30000);
  const d = nes.add("earsiv", { partyName: "Zeynep Kaya", payable: 30000 });
  const indexes = await store.db.col("invoice_matches").indexes();
  assert.ok(
    indexes.some((i) => i.unique && i.key.env === 1 && i.key.nes_uuid === 1),
    JSON.stringify(indexes),
  );
  const confirm = (p) =>
    call("/admin/invoices/reconcile/confirm", {
      paymentId: p.id,
      nesUuid: d.id,
    });
  const out = await Promise.all([confirm(pa), confirm(pb)]);
  assert.deepEqual(out.map((x) => x.status).sort(), [200, 409]);
  const lost = out.find((x) => x.status === 409);
  assert.equal(
    lost.json.message,
    "Bu fatura başka bir ödemeyle eşleştirilmiş.",
  );
  assert.equal(
    (await store.db.find("invoice_matches", { nes_uuid: d.id })).length,
    1,
  );
});

test("Bu fatura: tutarı ödemeyi ya da rezervasyon toplamını tutmayan belge acceptMismatch olmadan 409, onayla 200", async (t) => {
  const { store, nes, book, pay, call, reconcile, rowOf } = await fixture(t);
  const r = await book("Deniz Arslan");
  const p = await pay(r, 100000);
  // Kaporaya (500,00 TL) kesilmiş fatura: ne ödeme (1.000,00) ne toplam (1.500,00).
  const d = nes.add("earsiv", {
    partyName: "DENİZ ARSLAN",
    payable: 50000,
    text: r.reference,
  });
  const res = await reconcile();
  assert.equal(rowOf(res, p.id).reason, "amount_mismatch");
  const confirm = (body) => call("/admin/invoices/reconcile/confirm", body);
  const refused = await confirm({ paymentId: p.id, nesUuid: d.id });
  assert.equal(refused.status, 409);
  assert.equal(
    refused.json.message,
    "Faturanın tutarı (500,00 TL) ödemeden (1.000,00 TL) farklı. Yine de eşleştirmek için onaylayın.",
  );
  assert.equal(
    (await store.db.find("invoice_matches", { payment_id: p.id })).length,
    0,
  );
  assert.equal(
    (
      await confirm({
        paymentId: p.id,
        nesUuid: d.id,
        acceptMismatch: "evet",
      })
    ).status,
    400,
  );
  const ok = await confirm({
    paymentId: p.id,
    nesUuid: d.id,
    acceptMismatch: true,
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const [saved] = await store.db.find("invoice_matches", { payment_id: p.id });
  assert.equal(saved.amount_mismatch, true);
  const [audit] = await store.db.find("reservation_audit", {
    reservation_id: r.id,
    event: "invoice_match_confirmed",
  });
  assert.equal(audit.details.amount_mismatch, true);
  assert.equal(rowOf(await reconcile(), p.id).state, "matched");
  // Rezervasyon toplamıyla kesilmiş belge onay istemez.
  const r2 = await book("Efe Su");
  const p2 = await pay(r2, 50000);
  const whole = nes.add("earsiv", { partyName: "Başka Ad", payable: 150000 });
  const plain = await confirm({ paymentId: p2.id, nesUuid: whole.id });
  assert.equal(plain.status, 200, JSON.stringify(plain.json));
  const [saved2] = await store.db.find("invoice_matches", {
    payment_id: p2.id,
  });
  assert.equal(saved2.amount_mismatch, false);
});

test("kendi taslağımız Kesildi sayılmaz: Bekliyor'da taslak işaretiyle; issued ve manual_issued Kesildi", async (t) => {
  const { store, book, pay, record, reconcile, rowOf, now } = await fixture(t);
  const a = await book("Ayşe Yılmaz"),
    k = await book("Kemal Ak"),
    eski = await book("Eski Müşteri");
  const pa = await pay(a, 50000),
    pk = await pay(k, 60000);
  await record(a, pa, "draft");
  await record(k, pk, "issued", { number: "RKA2026000000001" });
  // Eski rezervasyon başı taslak da Kesildi sayılmaz.
  await store.db.update(
    "integration_settings",
    { _id: "invoicing" },
    { "body.migratedAt": now() + MINUTE },
  );
  const pe = await pay(eski, 30000);
  await store.db.insert("invoices", `test:${eski.id}`, {
    reservation_id: eski.id,
    reference: eski.reference,
    env: "test",
    uuid: invoiceUuid(eski.id, "test"),
    status: "draft",
    doc_type: "earsiv",
    number: null,
    billed_total: 30000,
    issued_at: now(),
    created_at: now(),
  });
  const res = await reconcile();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  for (const p of [pa, pe]) {
    const row = rowOf(res, p.id);
    assert.equal(row.group, "pending", p.id);
    assert.equal(row.state, "pending", p.id);
    assert.equal(row.draft, true, p.id);
    assert.equal(row.invoice.status, "draft", p.id);
    assert.deepEqual(row.matches, [], p.id);
  }
  const rk = rowOf(res, pk.id);
  assert.equal(rk.group, "issued");
  assert.equal(rk.draft, false);
  assert.deepEqual(res.json.counts, { issued: 1, pending: 2, unsure: 0 });
});

test("GİB'in alıcıya iletemediği e-Fatura (EnvelopeCouldNotTransferredToReceiverByGib) aday olmaz, onaylanamaz", async (t) => {
  const { nes, book, pay, reconcile, rowOf, call } = await fixture(t);
  const r = await book("Mehmet Demir");
  const p = await pay(r, 50000);
  const d = nes.add("efatura", {
    partyName: "MEHMET DEMİR",
    payable: 50000,
    text: r.reference,
    outgoingStatus: "EnvelopeCouldNotTransferredToReceiverByGib",
  });
  const res = await reconcile();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const row = rowOf(res, p.id);
  assert.equal(row.state, "pending");
  assert.deepEqual(row.matches, []);
  assert.deepEqual(res.json.counts, { issued: 0, pending: 1, unsure: 0 });
  const out = await call("/admin/invoices/reconcile/confirm", {
    paymentId: p.id,
    nesUuid: d.id,
  });
  assert.equal(out.status, 409);
});

test("aynı kişinin aynı tutarda nakit ödemesi varsa ad + tutar eşleşmesi Emin değilim'e düşer", async (t) => {
  const { nes, book, pay, reconcile, rowOf } = await fixture(t);
  // Aynı rezervasyonda aynı tutarda nakit ödeme.
  const mehmet = await book("Mehmet Demir");
  const pm = await pay(mehmet, 50000);
  await pay(mehmet, 50000, "cash");
  const m = nes.add("earsiv", { partyName: "MEHMET DEMİR", payable: 50000 });
  // Aynı kişinin başka rezervasyonunda aynı tutarda havale.
  const ali1 = await book("Ali Can"),
    ali2 = await book("Ali Can");
  const pa = await pay(ali1, 30000);
  await pay(ali2, 30000, "bank_transfer");
  nes.add("earsiv", { partyName: "ALİ CAN", payable: 30000 });
  // Farklı tutarda nakit ödeme eşleşmeyi bozmaz.
  const zeynep = await book("Zeynep Kaya");
  const pz = await pay(zeynep, 40000);
  await pay(zeynep, 10000, "cash");
  nes.add("earsiv", { partyName: "ZEYNEP KAYA", payable: 40000 });
  // Referansla bulunan belge de aynı rezervasyonun aynı tutardaki nakit ödemesinin faturası
  // olabilir.
  const hasan = await book("Hasan Öz");
  const ph = await pay(hasan, 20000);
  await pay(hasan, 20000, "cash");
  nes.add("earsiv", {
    partyName: "Öz Ticaret Ltd. Şti.",
    payable: 20000,
    text: hasan.reference,
  });
  const res = await reconcile();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const rm = rowOf(res, pm.id);
  assert.equal(rm.state, "unsure");
  assert.equal(rm.reason, "other_payment_same_amount");
  assert.deepEqual(
    rm.matches.map((x) => x.uuid),
    [m.id],
  );
  const ra = rowOf(res, pa.id);
  assert.equal(ra.state, "unsure");
  assert.equal(ra.reason, "other_payment_same_amount");
  assert.equal(rowOf(res, pz.id).state, "matched");
  const rh = rowOf(res, ph.id);
  assert.equal(rh.state, "unsure");
  assert.equal(rh.reason, "other_payment_same_amount");
});

test("Bekliyor satırı rezervasyonun kart iadelerini gösterir (refunded); nakit iade sayılmaz", async (t) => {
  const { store, book, pay, reconcile, rowOf } = await fixture(t);
  const r = await book("Ayşe Yılmaz");
  const p = await pay(r, 80000);
  await pay(r, 20000, "cash");
  await store.workflow.payment(r.reference, {
    amount: 30000,
    method: CARD,
    kind: "refund",
    externalReference: "VB-" + randomUUID(),
  });
  await store.workflow.payment(r.reference, {
    amount: 5000,
    method: "cash",
    kind: "refund",
    by: AGENT,
  });
  const other = await pay(await book("Kemal Ak"), 50000);
  const res = await reconcile();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const row = rowOf(res, p.id);
  assert.equal(row.state, "pending");
  assert.equal(row.refunded, 30000);
  assert.equal(rowOf(res, other.id).refunded, 0);
});

test("NES 31 gün sınırı: pencere en çok 30 gün farklı parçalara bölünür; 92 günlük aralıkta her parçadaki belge bulunur, sınırdaki belge tek sayılır", async (t) => {
  assert.deepEqual(spans("2026-09-14", "2026-10-18"), [
    { startDate: "2026-09-14", endDate: "2026-10-14" },
    { startDate: "2026-10-14", endDate: "2026-10-18" },
  ]);
  assert.deepEqual(spans("2026-10-01", "2026-10-02"), [
    { startDate: "2026-10-01", endDate: "2026-10-02" },
  ]);
  assert.deepEqual(spans(undefined, undefined), [
    { startDate: undefined, endDate: undefined },
  ]);
  const { nes, book, pay, reconcile, rowOf } = await fixture(t);
  const p = await pay(await book("Ayşe Yılmaz"), 50000);
  const d = nes.add("earsiv", { partyName: "Ayşe Yılmaz", payable: 50000 });
  // 92 gün: pencere 2026-07-14 → 2026-10-18, dört parça; hepsi NES sınırının içinde.
  const res = await reconcile("from=2026-07-17&to=2026-10-17");
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(rowOf(res, p.id).matches[0]?.uuid, d.id);
  const parts = nes.lists("earsiv").map((c) => c.params);
  assert.ok(parts.length >= 4);
  for (const x of parts)
    assert.ok(
      (Date.parse(x.endDate) - Date.parse(x.startDate)) / 86400000 <= 30,
      JSON.stringify(x),
    );
});
