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
 * tarihi), arama ve uuid süzgeciyle sayfalı döner; PDF ucu her belge için PDF verir.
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
    archiveDocumentStatus: "Signed",
    outgoingStatus: "EnvelopeHasBeenTransferredToReceiverSuccessfully",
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
      let rows = docs[docType].filter(
        (d) =>
          (!p.uuid || d.id === p.uuid) &&
          (!p.query || d.text.includes(p.query)) &&
          (!p.startDate || d.issueDate >= p.startDate) &&
          (!p.endDate || d.issueDate <= p.endDate) &&
          (p.includeCanceledDocuments !== "false" || !d.canceled),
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
    return next ? next(real, call) : real();
  };
  return nes;
}

async function fixture(t, { key = true } = {}) {
  let now = Date.parse(`${TODAY}T06:00:00Z`);
  const nes = fakeNes();
  const env = {
      ADMIN_PASSWORD: "ilk-kurulum-parolasi",
      SITE_URL: "https://rotakarsturizm.com",
      PAYMENT_PROVIDER: "test",
      AGENCY_EMAIL: "ekip@rotakars.test",
      NES_ENV: "test",
      ...(key ? { NES_API_KEY: KEY } : {}),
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

  const rz = rowOf(res, pz.id);
  assert.equal(rz.group, "unsure");
  assert.equal(rz.state, "unsure");
  assert.equal(rz.matches.length, 2);
  assert.deepEqual(rz.matches.map((x) => x.doc_type).sort(), [
    "earsiv",
    "efatura",
  ]);

  const ra = rowOf(res, pa.id);
  assert.equal(ra.group, "pending");
  assert.equal(ra.state, "pending");
  assert.deepEqual(ra.matches, []);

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
  assert.equal(nes.lists("earsiv").length, 20);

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
