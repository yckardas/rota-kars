// Fatura panel ve müşteri API'si: ayarlar (yalnız sahip), NES bağlantı testi, rezervasyon fatura
// kartı (ödeme başına satırlar) ve "Düzeltildi", kayıt kimliğiyle aksiyonlar (Tekrar dene, Şimdi
// kes, Faturası elle kesildi, Kontrol edildi), kapanmış kayıtların reddi, "Fatura sorunlu"
// filtresi, Faturalar listesi ve ayrıntısı, PDF indirme (panel, müşteri, üye) kayıt kimliğiyle ve
// müşteri belgesindeki fatura listesi. Rehber hiçbir fatura ucuna erişemez. Sahte NES,
// openStore'un nesFetch seçeneğiyle verilir.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { openStore } from "../server/store.mjs";
import { createApp } from "../server/app.mjs";
import { invoiceUuid } from "../server/invoice-ubl.mjs";
import { VAT_KEYS } from "../server/invoice-amounts.mjs";

const KEY = "nes-test-key-SECRET-123";
const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;
const SELLER_VKN = "7351872966";
const AGENT = { id: "ops-1", role: "operations", name: "Operasyon" };
const OWNER = {
  email: "sahip@rotakars.test",
  name: "Sahip",
  password: "sahip-parolasi-2026",
};
const VAT = Object.fromEntries(
  VAT_KEYS.map((k) => [
    k,
    { rate: 20, exemption_code: "", exemption_reason: "" },
  ]),
);
const HINT =
  "Canlı ortama geçildi; faturalamayı başlatmak için ayarları kaydedin.";

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const tag = (xml, name) =>
  new RegExp(`<${name}(?: [^>]*)?>([^<]*)</${name}>`).exec(xml)?.[1] ?? null;

/**
 * Bellek içi NES: yükleme, find (liste ve taslak), PDF, hesap kimliği, kontör ve e-posta uçları.
 * `on(route, fn)` sıradaki çağrıyı bir kez, `always(route, fn)` her zaman yönlendirir;
 * yönlendirici gerçek işleyiciyi `real()` ile çağırabilir (yanıtı kaybolmuş yükleme gibi).
 */
function fakeNes() {
  const docs = new Map(),
    calls = [],
    queue = {},
    always = {};
  let seq = 0;
  const nes = {
    docs,
    calls,
    identity: [{ id: "i-1", schemeId: "VKN", value: SELLER_VKN }],
    credits: { totalDefinedCount: 1000, totalUsedCount: 12 },
    on: (route, fn) => (queue[route] ||= []).push(fn),
    always: (route, fn) => (always[route] = fn),
    uploads: () => calls.filter((c) => c.route.endsWith("/uploads/document")),
    /** NES Portal'da taslak gönderilir: numara alır ve imzalanır. */
    approve(uuid) {
      const doc = docs.get(uuid);
      doc.draft = false;
      doc.number = `RKA2026${String(++seq).padStart(9, "0")}`;
      doc.status = "Signed";
    },
  };
  async function handle(url, init, call) {
    const path = url.pathname,
      method = init.method || "GET";
    const upload = /^\/(earchive|einvoice)\/v1\/uploads\/document$/.exec(path);
    if (method === "POST" && upload) {
      const uuid = tag(call.xml, "cbc:UUID");
      if (docs.has(uuid))
        return json(422, {
          errors: [{ code: "15", description: "RECORD_EXISTS" }],
        });
      const direct = call.form.IsDirectSend === "true";
      const doc = {
        uuid,
        docType: upload[1] === "earchive" ? "earsiv" : "efatura",
        draft: !direct,
        number: direct ? `RKA2026${String(++seq).padStart(9, "0")}` : "",
        payable: Math.round(Number(tag(call.xml, "cbc:PayableAmount")) * 100),
        status: direct ? "Signed" : "",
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
      return json(200, {
        data: hit
          ? [
              {
                id: doc.uuid,
                documentNumber: doc.number,
                payableAmount: doc.payable / 100,
                isCanceled: false,
                archiveDocumentStatus: doc.status,
              },
            ]
          : [],
      });
    }
    const pdf =
      /^\/(?:earchive\/v1\/invoices|einvoice\/v1\/outgoing\/invoices)\/([^/]+)\/pdf$/.exec(
        path,
      );
    if (method === "GET" && pdf) {
      const doc = docs.get(decodeURIComponent(pdf[1]));
      return doc
        ? new Response(Buffer.from(`%PDF-1.4 ${doc.uuid}`), {
            status: 200,
            headers: { "content-type": "application/pdf" },
          })
        : json(404, {});
    }
    if (/^\/einvoice\/v1\/users\/\d+\/(Pk|Gb)$/.test(path))
      return json(404, {});
    if (/^\/(earchive|einvoice)\/v1\/definitions\/series$/.test(path))
      return json(200, [
        { serie: "RKA", isDefault: true, activeStatus: "Active" },
      ]);
    if (path === "/general/v1/management/identifications")
      return json(200, nes.identity);
    if (path === "/general/v1/management/creditsummary")
      return json(200, nes.credits);
    if (method === "POST" && path === "/earchive/v1/invoices/email/send")
      return new Response("", { status: 200 });
    return json(404, {});
  }
  nes.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const call = {
      route: `${init.method || "GET"} ${url.pathname}`,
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
    const next = queue[call.route]?.shift() ?? always[call.route];
    return next ? next(real, call) : real();
  };
  return nes;
}

const CARD = "online:vakifbank";
const COMPANY = {
  type: "company",
  title: "Kuzey Turizm A.Ş.",
  taxNo: "9876543209",
  taxOffice: "Kars",
  address: "Faik Bey Cad. No: 5",
  district: "Merkez",
  city: "Kars",
};
// Kapanmış kayıtların Türkçe ret mesajları (bkz. invoicing.mjs CLOSED_REFUSAL).
const CLOSED_REFUSAL = {
  superseded:
    "Bu kayıt kural değişikliği (2026-12-21) öncesine ait; NES'e gönderilmez.",
  void: "Bu kaydın ödemesi bulunamadı; NES'e gönderilmez.",
  refunded: "Bu ödeme faturalanmadan iade edildi; NES'e gönderilmez.",
};
const NES_CHECK_NOTE =
  "Kural değişikliği (2026-12-21) öncesi; NES'e yükleme başlamıştı — NES Portal'da kontrol edin";

async function fixture(t, { nesEnv = "test", key = true } = {}) {
  let now = Date.parse("2026-10-17T06:00:00Z");
  const nes = fakeNes();
  const env = {
      ADMIN_PASSWORD: "ilk-kurulum-parolasi",
      SITE_URL: "https://rotakarsturizm.com",
      PAYMENT_PROVIDER: "test",
      AGENCY_EMAIL: "ekip@rotakars.test",
      NES_ENV: nesEnv,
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
  const send = (path, body, { as = cookie, method } = {}) =>
    fetch(base + path, {
      method: method || (body ? "POST" : "GET"),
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
  // İkili yanıt (PDF): başlıklar ve gövde.
  const download = async (path, body, options) => {
    const r = await send(path, body, options);
    const buffer = Buffer.from(await r.arrayBuffer());
    return {
      status: r.status,
      type: r.headers.get("content-type"),
      cache: r.headers.get("cache-control"),
      disposition: r.headers.get("content-disposition"),
      buffer,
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
  // Panelden açılan rezervasyon (koltuk başı 1.500,00 TL), tahsilatsız ya da verilen nakit
  // kaporayla. Nakit faturalanmaz; fatura kaydını kart ödemesi açar (cardPay).
  const book = (
    seats,
    { cash = 0, name = "Ayşe Yılmaz", email = "ayse@example.com" } = {},
  ) =>
    store.adminReserve(
      {
        departureId: d.id,
        seats,
        name,
        phone: "05551112233",
        email,
        passengers: seats.map((n) => "Yolcu " + n),
        paymentMode: "deposit",
        notes: "",
        confirm: false,
        ...(cash ? { payment: { amount: cash, method: "cash" } } : {}),
      },
      AGENT,
    );
  // Kart ödemesi ya da kart iadesi (ödeme bağlantısı / sanal POS): tahsilat kaydı döner (aynı
  // anda yazılmış kayıtlar karışmasın diye banka referansıyla bulunur).
  const cardPay = async (r, amount, kind = "payment") => {
    const externalReference = "VB-" + randomUUID();
    await store.workflow.payment(r.reference, {
      amount,
      method: CARD,
      kind,
      externalReference,
    });
    return store.db.one("payment_ledger", {
      external_reference: externalReference,
    });
  };
  const cash = (r, amount) =>
    store.workflow.payment(r.reference, {
      amount,
      method: "cash",
      kind: "payment",
      by: AGENT,
    });
  const idOf = (entry) => `${nesEnv}:pay:${entry.id}`;
  const record = (id) => store.db.col("invoices").findOne({ _id: id });
  const setRecord = (id, set) => store.db.update("invoices", { _id: id }, set);
  // Geçişte bırakılmış eski rezervasyon başı kayıt.
  const legacy = (r, extra = {}) =>
    store.db.insert("invoices", `${nesEnv}:${r.id}`, {
      reservation_id: r.id,
      reference: r.reference,
      env: nesEnv,
      uuid: invoiceUuid(r.id, nesEnv),
      status: "superseded",
      superseded_from: "failed",
      note: NES_CHECK_NOTE,
      nes_check: true,
      doc_type: "earsiv",
      number: null,
      billed_total: null,
      lines: null,
      uploaded_at: now - DAY,
      issued_at: null,
      created_at: now - 2 * DAY,
      lease_until: 0,
      lease_token: null,
      ...extra,
    });
  const card = (r, options) =>
    call(`/admin/reservations/${r.reference}/invoice`, undefined, options);
  const act = (id, action, body = {}, options) =>
    call(`/admin/invoices/${encodeURIComponent(id)}/${action}`, body, options);
  const row = async (id) =>
    (
      await card({ reference: (await record(id)).reference })
    ).json.invoices.find((x) => x.id === id);
  return {
    store,
    nes,
    call,
    download,
    addUser,
    d,
    book,
    cardPay,
    cash,
    idOf,
    record,
    setRecord,
    legacy,
    card,
    act,
    row,
    now: () => now,
    advance: (ms) => (now += ms),
    save: (mode = "draft") =>
      call("/admin/invoicing", { mode, vat: VAT }).then((res) => {
        assert.equal(res.status, 200, JSON.stringify(res.json));
        return res.json;
      }),
  };
}

test("ayar kaydı yalnız owner; operations 403", async (t) => {
  const { call, addUser, nes, now } = await fixture(t);
  const ops = await addUser("ops@rotakars.test", "operations"),
    guide = await addUser("rehber@rotakars.test", "guide");
  // Operasyon ayarları ve bağlantı durumunu görür ama kaydedemez; rehber hiç göremez.
  assert.equal(
    (await call("/admin/invoicing", undefined, { as: ops })).status,
    200,
  );
  assert.equal(
    (await call("/admin/invoicing", undefined, { as: guide })).status,
    403,
  );
  for (const as of [ops, guide])
    assert.equal(
      (await call("/admin/invoicing", { mode: "draft", vat: VAT }, { as }))
        .status,
      403,
    );
  assert.equal(nes.uploads().length, 0);
  const saved = await call("/admin/invoicing", { mode: "draft", vat: VAT });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.mode, "draft");
  assert.deepEqual(saved.json.startsAt, { test: now(), production: null });
  // Test ortamında direkt mod ve boş oran 409; geçersiz gövde 400.
  assert.equal(
    (await call("/admin/invoicing", { mode: "direct", vat: VAT })).status,
    409,
  );
  assert.equal((await call("/admin/invoicing", { mode: "acik" })).status, 400);
  // Bağlantı testi: NES hesabının VKN'sinin yalnız son 4 hanesi, kontör ve satıcı eşleşmesi.
  const overview = await call("/admin/invoicing");
  assert.equal(overview.status, 200);
  assert.deepEqual(
    {
      configured: overview.json.configured,
      env: overview.json.env,
      mode: overview.json.mode,
      identity: overview.json.identity,
      credits: overview.json.credits,
      sellerMatches: overview.json.sellerMatches,
      error: overview.json.error,
      hint: overview.json.hint,
    },
    {
      configured: true,
      env: "test",
      mode: "draft",
      identity: { scheme: "VKN", last4: "2966" },
      credits: { defined: 1000, used: 12 },
      sellerMatches: true,
      error: null,
      hint: null,
    },
  );
  assert.equal(overview.json.settings.vat.transfer.rate, 20);
  assert.doesNotMatch(JSON.stringify(overview.json), /7351872966|SECRET/);
});

test("bağlantı testi: geçersiz anahtar, ulaşılamayan NES, kimliksiz ve farklı hesap Türkçe; anahtar sızmaz", async (t) => {
  const { call, nes } = await fixture(t);
  const credits = "GET /general/v1/management/creditsummary";
  nes.on(credits, () => json(401, { message: `Unauthorized key ${KEY}` }));
  let o = (await call("/admin/invoicing")).json;
  assert.equal(o.error, "NES anahtarı geçersiz veya yetkisiz (HTTP 401).");
  assert.equal(o.credits, null);
  assert.doesNotMatch(JSON.stringify(o), /SECRET/);
  nes.on(credits, () => {
    throw new TypeError(`fetch failed ${KEY}`);
  });
  o = (await call("/admin/invoicing")).json;
  assert.equal(
    o.error,
    "NES'e ulaşılamadı. Bağlantıyı birazdan yeniden test edin.",
  );
  nes.on(credits, () => json(500, { message: `İç hata ${KEY}` }));
  o = (await call("/admin/invoicing")).json;
  assert.match(o.error, /^NES bağlantısı kurulamadı: NES HTTP 500/);
  assert.doesNotMatch(JSON.stringify(o), /SECRET/);
  // Hesapta VKN/TCKN listelenmiyor: kontör okunur, satıcı karşılaştırılamaz.
  nes.identity = [
    { id: "m-1", schemeId: "MERSISNO", value: "0123456789012345" },
  ];
  o = (await call("/admin/invoicing")).json;
  assert.deepEqual(o.credits, { defined: 1000, used: 12 });
  assert.equal(o.identity, null);
  assert.equal(o.sellerMatches, null);
  assert.equal(o.error, "NES hesabında VKN/TCKN tanımlı değil.");
  // Başka bir hesabın VKN'si: eşleşmez; TCKN hiç gösterilmez.
  nes.identity = [{ id: "i-2", schemeId: "VKN", value: "1234567890" }];
  o = (await call("/admin/invoicing")).json;
  assert.deepEqual(o.identity, { scheme: "VKN", last4: "7890" });
  assert.equal(o.sellerMatches, false);
  assert.equal(o.error, null);
  nes.identity = [{ id: "i-3", schemeId: "TCKN", value: "10000000146" }];
  o = (await call("/admin/invoicing")).json;
  assert.deepEqual(o.identity, { scheme: "TCKN", last4: null });
  assert.equal(o.sellerMatches, false);
  assert.doesNotMatch(JSON.stringify(o), /10000000146/);
});

test("integrations yanıtında anahtar yokken configured false", async (t) => {
  const { call, nes, save } = await fixture(t, { key: false });
  let res = await call("/admin/integrations");
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.invoicing, {
    configured: false,
    env: "test",
    mode: "off",
  });
  await save("draft");
  res = await call("/admin/integrations");
  assert.deepEqual(res.json.invoicing, {
    configured: false,
    env: "test",
    mode: "draft",
  });
  // Anahtar yokken bağlantı testi NES'e gitmez.
  const o = (await call("/admin/invoicing")).json;
  assert.equal(o.configured, false);
  assert.equal(o.identity, null);
  assert.equal(o.credits, null);
  assert.equal(o.sellerMatches, null);
  assert.equal(o.error, null);
  assert.equal(nes.calls.length, 0);
});

test("canlıya geçişte startsAt boşsa bağlantı ekranı ayarı kaydetmeyi söyler; kayıt açılışı yapar", async (t) => {
  const { store, call, now } = await fixture(t, { nesEnv: "production" });
  // Test ortamında açılmış ayar, NES_ENV=production ile açılan sunucuda.
  await store.db.upsert("integration_settings", "invoicing", {
    id: "invoicing",
    body: {
      mode: "draft",
      startsAt: { test: now() - DAY, production: null },
      vat: VAT,
    },
    updated_at: now() - DAY,
    updated_by: null,
  });
  let o = (await call("/admin/invoicing")).json;
  assert.equal(o.env, "production");
  assert.equal(o.mode, "draft");
  assert.equal(o.hint, HINT);
  const saved = await call("/admin/invoicing", { mode: "draft", vat: VAT });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.startsAt.production, now());
  o = (await call("/admin/invoicing")).json;
  assert.equal(o.hint, null);
  // Mod kapalıyken ipucu yok.
  await store.db.upsert("integration_settings", "invoicing", {
    id: "invoicing",
    body: { mode: "off", startsAt: { test: null, production: null }, vat: VAT },
    updated_at: now(),
    updated_by: null,
  });
  assert.equal((await call("/admin/invoicing")).json.hint, null);
});

test("fatura kartı ödeme başına satırlar ve aksiyonlar döner; rehber hiçbir fatura ucuna erişemez", async (t) => {
  const {
    store,
    call,
    card,
    act,
    row,
    addUser,
    book,
    cardPay,
    cash,
    idOf,
    save,
    setRecord,
    now,
    advance,
    download,
  } = await fixture(t);
  await save("draft");
  const r = await book([5]);
  let c = await card(r);
  assert.equal(c.status, 200, JSON.stringify(c.json));
  assert.deepEqual(c.json, {
    invoices: [],
    refund: { billedOnline: 0, refundedOnline: 0, pending: 0 },
    actions: ["edit_info"],
  });
  // Nakit tahsilat faturalanmaz.
  await cash(r, 30000);
  assert.deepEqual((await card(r)).json.invoices, []);
  advance(MINUTE);
  const first = await cardPay(r, 45000);
  const id = idOf(first);
  c = (await card(r)).json;
  assert.deepEqual(c.invoices, [
    {
      id,
      status: "queued",
      doc_type: null,
      env: "test",
      number: null,
      amount: 45000,
      payment_at: first.created_at,
      issued_at: null,
      last_error: null,
      draft_stale: false,
      lines: null,
      note: null,
      nes_check: false,
      actions: ["manual"],
    },
  ]);
  assert.deepEqual(c.actions, ["edit_info"]);
  await store.invoicing.processBatch();
  c = (await card(r)).json;
  let x = c.invoices[0];
  assert.equal(x.status, "draft");
  assert.equal(x.doc_type, "earsiv");
  assert.equal(x.amount, 45000);
  assert.deepEqual(
    x.lines.map((l) => [l.name, l.gross, l.vat]),
    [["Tur hizmeti", 45000, 7500]],
  );
  assert.deepEqual(x.actions, ["pdf"]);
  // Yüklenmiş kayıt fatura bilgisini kilitler.
  assert.deepEqual(c.actions, []);
  // İkinci kart ödemesi ikinci satırdır (ödeme anına göre).
  advance(MINUTE);
  const second = await cardPay(r, 60000);
  c = (await card(r)).json;
  assert.deepEqual(
    c.invoices.map((i) => [i.id, i.status, i.amount]),
    [
      [id, "draft", 45000],
      [idOf(second), "queued", 60000],
    ],
  );
  // 3 günden eski taslak "uzun süredir onay bekliyor".
  await setRecord(id, { issued_at: now() - 3 * DAY - MINUTE });
  assert.equal((await row(id)).draft_stale, true);
  // Hata, elle kesilmeli ve takılı kayıtlar; aksiyonlar kayıt başına.
  await setRecord(id, {
    status: "failed",
    last_error: "KDV oranı eksik: Transfer",
  });
  x = await row(id);
  assert.equal(x.last_error, "KDV oranı eksik: Transfer");
  assert.deepEqual(x.actions, ["retry", "manual"]);
  await setRecord(id, { status: "manual", uploaded_at: null });
  assert.deepEqual((await row(id)).actions, ["retry", "manual"]);
  assert.deepEqual((await card(r)).json.actions, ["edit_info"]);
  await setRecord(id, { status: "queued", last_error: "NES'e ulaşılamadı" });
  assert.deepEqual((await row(id)).actions, ["retry", "manual"]);
  await setRecord(id, { status: "sending", lease_until: now() + MINUTE });
  assert.deepEqual((await row(id)).actions, []);
  await setRecord(id, { status: "sending", lease_until: now() - MINUTE });
  assert.deepEqual((await row(id)).actions, ["retry"]);
  await setRecord(id, { status: "dry", last_error: null, lease_until: 0 });
  assert.deepEqual((await row(id)).actions, ["queue", "manual"]);
  await setRecord(id, { status: "manual_issued", number: "ELLE-1" });
  x = await row(id);
  assert.equal(x.number, "ELLE-1");
  assert.deepEqual(x.actions, []);
  // Mod kapalıyken kuyruğa alma ve yeniden deneme sunulmaz.
  await setRecord(id, { status: "failed" });
  await save("off");
  assert.deepEqual((await row(id)).actions, ["manual"]);
  // Rehber kartı, listeyi, ayrıntıyı, aksiyonları ve PDF'i göremez; operasyon görür.
  const guide = await addUser("rehber@rotakars.test", "guide"),
    ops = await addUser("ops@rotakars.test", "operations");
  const path = `/admin/invoices/${encodeURIComponent(id)}`;
  assert.equal((await card(r, { as: guide })).status, 403);
  assert.equal(
    (await call("/admin/invoices", undefined, { as: guide })).status,
    403,
  );
  assert.equal((await call(path, undefined, { as: guide })).status, 403);
  for (const action of ["retry", "queue", "manual", "checked"])
    assert.equal(
      (await act(id, action, { number: "X", note: "Y" }, { as: guide })).status,
      403,
      action,
    );
  assert.equal(
    (
      await call(
        `/admin/reservations/${r.reference}/invoice/corrected`,
        { note: "Y" },
        { as: guide },
      )
    ).status,
    403,
  );
  assert.equal(
    (await download(`${path}/pdf`, undefined, { as: guide })).status,
    403,
  );
  assert.equal((await card(r, { as: ops })).status, 200);
  assert.equal(
    (await call("/admin/invoices", undefined, { as: ops })).status,
    200,
  );
  assert.equal((await call(path, undefined, { as: ops })).status, 200);
  assert.equal((await call("/admin/reservations/RK-YOK/invoice")).status, 404);
  assert.equal((await act("test:pay:yok", "retry")).status, 404);
  assert.equal((await call("/admin/invoices/test%3Apay%3Ayok")).status, 404);
  assert.equal((await act(id, "sil")).status, 404);
  // Eski rezervasyon düzeyindeki aksiyon uçları kalktı.
  assert.equal(
    (await call(`/admin/reservations/${r.reference}/invoice/retry`, {})).status,
    404,
  );
});

test("manual numarası girilince manual_issued ve bir daha kuyruğa girmez", async (t) => {
  const { store, nes, act, book, cardPay, idOf, save, record, setRecord, now } =
    await fixture(t);
  await save("draft");
  const r = await book([1]);
  const entry = await cardPay(r, 45000);
  const id = idOf(entry);
  for (const body of [{ number: "  " }, {}]) {
    const empty = await act(id, "manual", body);
    assert.equal(empty.status, 400);
    assert.equal(empty.json.message, "Faturanın numarasını girin.");
  }
  const res = await act(id, "manual", {
    number: " RKA2026000000099 ",
    note: "NES Portal'dan elle kesildi",
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  // Yanıt rezervasyonun güncel kartıdır.
  const x = res.json.invoices.find((i) => i.id === id);
  assert.equal(x.status, "manual_issued");
  assert.equal(x.number, "RKA2026000000099");
  assert.deepEqual(x.actions, []);
  const rec = await record(id);
  assert.equal(rec.uuid, invoiceUuid(entry.id, "test"));
  assert.equal(rec.env, "test");
  assert.equal(rec.status, "manual_issued");
  assert.equal(rec.number, "RKA2026000000099");
  assert.equal(rec.note, "NES Portal'dan elle kesildi");
  assert.equal(rec.billed_total, 45000);
  assert.equal(rec.issued_at, now());
  assert.equal(rec.manual_by.name, "Sahip");
  assert.equal(rec.nes_check, undefined);
  // NES'e gidilmez; ikinci işaretleme, kuyruğa alma ve yeniden deneme 409.
  await store.invoicing.processBatch();
  assert.equal(nes.uploads().length, 0);
  for (const action of ["manual", "queue", "retry"])
    assert.equal(
      (await act(id, action, { number: "RKA2026000000100" })).status,
      409,
      action,
    );
  // Hatalı kayıt da elle kesildi işaretlenebilir; kayıt kimliği aynı kalır.
  const other = await cardPay(r, 30000),
    otherId = idOf(other);
  await setRecord(otherId, {
    status: "failed",
    last_error: "Alıcı vergi dairesi eksik",
  });
  const marked = await act(otherId, "manual", { number: "ELLE-2" });
  assert.equal(marked.status, 200, JSON.stringify(marked.json));
  assert.equal((await record(otherId)).status, "manual_issued");
  assert.equal((await record(otherId)).last_error, null);
  await store.invoicing.processBatch();
  assert.equal(nes.uploads().length, 0);
});

test("yüklemesi başlamış kayıt NES'te belge varken elle kesildi işaretlenmez", async (t) => {
  const {
    store,
    nes,
    act,
    row,
    book,
    cardPay,
    idOf,
    save,
    record,
    setRecord,
    now,
  } = await fixture(t);
  await save("draft");
  const r = await book([1]);
  const id = idOf(await cardPay(r, 45000));
  // Yükleme NES'e ulaştı ama yanıt kayboldu: kayıt yükleme iziyle yeniden denemeye kalır.
  nes.on("POST /earchive/v1/uploads/document", async (real) => {
    await real();
    throw new TypeError("socket hang up");
  });
  await store.invoicing.processBatch();
  let rec = await record(id);
  assert.equal(rec.status, "queued");
  assert.ok(rec.uploaded_at);
  // Kuyrukta ya da gönderilirken işaretlenmez; satır sunmaz.
  assert.deepEqual((await row(id)).actions, ["retry"]);
  assert.equal((await act(id, "manual", { number: "ELLE-1" })).status, 409);
  await setRecord(id, { status: "sending", lease_until: now() + MINUTE });
  assert.equal((await act(id, "manual", { number: "ELLE-1" })).status, 409);
  // 24 saat sonra failed olmuş gibi: NES'te taslak duruyor, işaretleme reddedilir.
  await setRecord(id, { status: "failed", lease_until: 0, lease_token: null });
  assert.deepEqual((await row(id)).actions, ["retry", "manual"]);
  let res = await act(id, "manual", { number: "ELLE-1" });
  assert.equal(res.status, 409);
  assert.match(res.json.message, /NES'te bu ödemenin belgesi var/);
  assert.equal((await record(id)).status, "failed");
  // Taslak NES Portal'da silinince işaretlenir.
  nes.docs.delete(rec.uuid);
  res = await act(id, "manual", { number: "ELLE-1", note: "Taslak silindi" });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  rec = await record(id);
  assert.equal(rec.status, "manual_issued");
  assert.equal(rec.number, "ELLE-1");
  await store.invoicing.processBatch();
  assert.equal(nes.uploads().length, 1);
});

test("anahtar yokken yükleme izli kayıt elle kesildi işaretlenmez: önce NES Portal", async (t) => {
  const { store, act, book, cardPay, idOf, save, record, setRecord, now } =
    await fixture(t, { key: false });
  await save("draft");
  const r = await book([1]);
  const id = idOf(await cardPay(r, 45000));
  await store.invoicing.processBatch();
  assert.equal((await record(id)).status, "dry");
  await setRecord(id, { status: "failed", uploaded_at: now() - DAY });
  const res = await act(id, "manual", { number: "ELLE-1" });
  assert.equal(res.status, 409);
  assert.match(res.json.message, /NES Portal'da kontrol edin/);
  assert.equal((await record(id)).status, "failed");
});

test("Tekrar dene: deneme sayısı ve yükleme izi kalır, 24 saat penceresi ve mükellef sayacı sıfırlanır", async (t) => {
  const {
    nes,
    act,
    book,
    cardPay,
    idOf,
    save,
    record,
    setRecord,
    now,
    advance,
  } = await fixture(t);
  await save("draft");
  const r = await book([1]);
  const id = idOf(await cardPay(r, 45000));
  const before = await record(id);
  await setRecord(id, {
    status: "manual",
    attempts: 4,
    lookup_failures: 3,
    first_at: now() - 2 * DAY,
    next_attempt_at: now() - DAY,
    doc_type: "efatura",
    receiver_alias: "urn:mail:defaultpk@kuzey.example",
    uploaded_at: now() - DAY,
    last_error: "Mükellefiyet doğrulanamadı; NES Portal'dan elle kesin",
  });
  advance(MINUTE);
  const res = await act(id, "retry");
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.invoices.find((i) => i.id === id).status, "queued");
  const rec = await record(id);
  assert.equal(rec.status, "queued");
  assert.equal(rec.attempts, 4);
  assert.equal(rec.lookup_failures, 0);
  assert.equal(rec.first_at, now());
  assert.equal(rec.next_attempt_at, now());
  assert.equal(rec.last_error, null);
  assert.equal(rec.doc_type, "efatura");
  assert.equal(rec.receiver_alias, "urn:mail:defaultpk@kuzey.example");
  assert.equal(rec.uploaded_at, now() - MINUTE - DAY);
  assert.equal(rec.uuid, before.uuid);
  assert.equal(rec.last_action.kind, "retry");
  assert.equal(rec.last_action.by.name, "Sahip");
  // Yaşayan kiradaki kayda dokunulmaz; süresi dolmuş kira takılı sayılır.
  await setRecord(id, {
    status: "sending",
    lease_until: now() + MINUTE,
    lease_token: "t-1",
  });
  assert.equal((await act(id, "retry")).status, 409);
  assert.equal((await record(id)).lease_token, "t-1");
  await setRecord(id, { status: "sending", lease_until: now() - MINUTE });
  assert.equal((await act(id, "retry")).status, 200);
  assert.equal((await record(id)).lease_token, null);
  // Kesilmiş kayıt yeniden denenmez; mod kapalıyken de denenmez.
  await setRecord(id, { status: "draft" });
  assert.equal((await act(id, "retry")).status, 409);
  await setRecord(id, { status: "failed" });
  await save("off");
  assert.equal((await act(id, "retry")).status, 409);
  assert.equal((await record(id)).status, "failed");
  assert.equal(nes.uploads().length, 0);
});

test("Tekrar dene yanıtı kaybolmuş yüklemeyi yeniden yüklemez, NES'teki belgeyi sahiplenir", async (t) => {
  const { store, nes, act, book, cardPay, idOf, save, record, setRecord } =
    await fixture(t);
  await save("draft");
  const r = await book([1]);
  const id = idOf(await cardPay(r, 45000));
  nes.on("POST /earchive/v1/uploads/document", async (real) => {
    await real();
    throw new TypeError("socket hang up");
  });
  await store.invoicing.processBatch();
  const lost = await record(id);
  await setRecord(id, {
    status: "failed",
    last_error: "NES'e 24 saat boyunca ulaşılamadı",
  });
  assert.equal((await act(id, "retry")).status, 200);
  assert.equal((await record(id)).uploaded_at, lost.uploaded_at);
  await store.invoicing.processBatch();
  assert.equal((await record(id)).status, "draft");
  assert.equal(nes.uploads().length, 1, "ikinci yükleme yok");
});

test("Şimdi kes: kuru kayıt kuyruğa girer; sıradaki, kesilmiş ve mod kapalıyken 409", async (t) => {
  const { store, act, row, book, cardPay, idOf, save, record, setRecord, now } =
    await fixture(t, { key: false });
  await save("draft");
  const r = await book([1]);
  const id = idOf(await cardPay(r, 45000));
  await store.invoicing.processBatch();
  assert.equal((await record(id)).status, "dry");
  assert.deepEqual((await row(id)).actions, ["queue", "manual"]);
  await setRecord(id, { uploaded_at: now() - DAY });
  const res = await act(id, "queue");
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.invoices[0].status, "queued");
  const rec = await record(id);
  assert.equal(rec.status, "queued");
  assert.equal(rec.next_attempt_at, now());
  assert.equal(rec.uploaded_at, now() - DAY);
  const again = await act(id, "queue");
  assert.equal(again.status, 409, "zaten sırada");
  assert.equal(again.json.message, "Fatura zaten sırada.");
  await setRecord(id, { status: "draft" });
  assert.equal((await act(id, "queue")).status, 409);
  await setRecord(id, { status: "failed" });
  assert.equal((await act(id, "queue")).status, 409);
  // Mod kapalıyken kuyruğa alınmaz.
  await setRecord(id, { status: "dry" });
  await save("off");
  assert.equal((await act(id, "queue")).status, 409);
  assert.equal((await record(id)).status, "dry");
});

test("kapanmış kayıt (superseded, void, refunded) Tekrar dene, Şimdi kes ve elle kesildi'yi 409 ile reddeder", async (t) => {
  const {
    store,
    nes,
    act,
    row,
    book,
    cardPay,
    idOf,
    legacy,
    save,
    record,
    setRecord,
  } = await fixture(t, { key: false });
  await save("draft");
  const r = await book([1]);
  const id = idOf(await cardPay(r, 45000));
  for (const status of ["void", "refunded"]) {
    await setRecord(id, { status, last_error: "Kapandı" });
    assert.deepEqual((await row(id)).actions, [], status);
    for (const action of ["retry", "queue", "manual"]) {
      const res = await act(id, action, { number: "ELLE-1" });
      assert.equal(res.status, 409, `${status} ${action}`);
      assert.equal(res.json.message, CLOSED_REFUSAL[status]);
    }
    assert.equal((await record(id)).status, status);
  }
  // NES kontrolü beklemeyen eski kayıt da kapalıdır.
  const old = await book([2]);
  await legacy(old, { nes_check: false, uploaded_at: null, note: "Eski" });
  const oldId = `test:${old.id}`;
  assert.deepEqual((await row(oldId)).actions, []);
  for (const action of ["retry", "queue", "manual"]) {
    const res = await act(oldId, action, { number: "ELLE-1" });
    assert.equal(res.status, 409, action);
    assert.equal(res.json.message, CLOSED_REFUSAL.superseded);
  }
  // NES kontrolü bekleyen eski kayıt da yeniden denenmez, kuyruğa alınmaz.
  const check = await book([3]);
  await legacy(check);
  for (const action of ["retry", "queue"]) {
    const res = await act(`test:${check.id}`, action);
    assert.equal(res.status, 409, action);
    assert.equal(res.json.message, CLOSED_REFUSAL.superseded);
  }
  assert.equal((await record(`test:${check.id}`)).status, "superseded");
  await store.invoicing.processBatch();
  assert.equal(nes.uploads().length, 0);
});

test("NES kontrolü bekleyen eski kayıt: Kontrol edildi ya da elle kesildi nes_check'i kapatır, sorunlu filtresinden düşer", async (t) => {
  const {
    store,
    nes,
    call,
    act,
    row,
    book,
    legacy,
    save,
    record,
    addUser,
    now,
  } = await fixture(t);
  await save("draft");
  const a = await book([1]),
    b = await book([2]),
    c = await book([3]);
  await legacy(a);
  await legacy(b);
  await legacy(c, { nes_check: false, uploaded_at: null });
  const [aId, bId, cId] = [a, b, c].map((r) => `test:${r.id}`);
  let x = await row(aId);
  assert.equal(x.status, "superseded");
  assert.equal(x.note, NES_CHECK_NOTE);
  assert.equal(x.nes_check, true);
  assert.deepEqual(x.actions, ["manual", "checked"]);
  assert.deepEqual((await row(cId)).actions, []);
  const flagged = async () =>
    (await call("/admin/reservations?flag=invoice")).json
      .map((r) => r.reference)
      .sort();
  assert.deepEqual(await flagged(), [a.reference, b.reference].sort());
  // Rehber işaretleyemez.
  const guide = await addUser("rehber@rotakars.test", "guide");
  assert.equal((await act(aId, "checked", {}, { as: guide })).status, 403);
  assert.equal((await record(aId)).nes_check, true);
  // Kontrol edildi: kayıt superseded kalır, bayrak kalkar, denetim kaydı yazılır.
  const res = await act(aId, "checked");
  assert.equal(res.status, 200, JSON.stringify(res.json));
  x = res.json.invoices.find((i) => i.id === aId);
  assert.equal(x.status, "superseded");
  assert.equal(x.nes_check, false);
  assert.deepEqual(x.actions, []);
  let rec = await record(aId);
  assert.equal(rec.nes_check, false);
  assert.equal(rec.checked_at, now());
  assert.equal(rec.checked_by.name, "Sahip");
  const audit = await store.db.find("reservation_audit", {
    reservation_id: a.id,
    event: "invoice_nes_checked",
  });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].details.invoice_id, aId);
  assert.equal(audit[0].details.by.name, "Sahip");
  // İkinci kez ve kontrol beklemeyen kayıtta 409.
  for (const id of [aId, cId]) {
    const again = await act(id, "checked");
    assert.equal(again.status, 409);
    assert.equal(again.json.message, "Bu kayıt NES kontrolü beklemiyor.");
  }
  // Elle kesildi: NES'e sorulmadan işaretlenir (personel NES Portal'a baktı), bayrak kalkar.
  const before = nes.calls.length;
  const manual = await act(bId, "manual", { number: "RKA2026000000042" });
  assert.equal(manual.status, 200, JSON.stringify(manual.json));
  assert.equal(nes.calls.length, before);
  rec = await record(bId);
  assert.equal(rec.status, "manual_issued");
  assert.equal(rec.number, "RKA2026000000042");
  assert.equal(rec.nes_check, false);
  assert.equal(rec.checked_by.name, "Sahip");
  assert.deepEqual(await flagged(), []);
});

test("Düzeltildi rezervasyon düzeyinde: faturalı kart ödemesinin iadesi uyarı verir, onaylanınca kalkar", async (t) => {
  const { store, act, card, call, book, cardPay, save } = await fixture(t);
  await save("draft");
  const r = await book([1]);
  await cardPay(r, 45000);
  await store.invoicing.processBatch();
  const corrected = (body) =>
    call(`/admin/reservations/${r.reference}/invoice/corrected`, body);
  assert.equal((await corrected({ note: "Gerek yok" })).status, 409);
  await cardPay(r, 20000, "refund");
  let c = (await card(r)).json;
  assert.deepEqual(c.refund, {
    billedOnline: 45000,
    refundedOnline: 20000,
    pending: 20000,
  });
  assert.deepEqual(c.actions, ["corrected"]);
  assert.equal((await corrected({ note: " " })).status, 400);
  const res = await corrected({ note: "İade faturası RKA2026000000007" });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  c = res.json;
  assert.equal(c.refund.pending, 0);
  assert.deepEqual(c.actions, []);
  const audit = await store.db.find("reservation_audit", {
    reservation_id: r.id,
    event: "invoice_refund_corrected",
  });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].details.note, "İade faturası RKA2026000000007");
  assert.equal((await corrected({ note: "tekrar" })).status, 409);
  // Kayıt kimliğiyle "corrected" yoktur.
  assert.equal(
    (await act(c.invoices[0].id, "corrected", { note: "x" })).status,
    404,
  );
});

test("flag=invoice yalnız sorunlu rezervasyonları listeler", async (t) => {
  const {
    store,
    call,
    book,
    cardPay,
    cash,
    idOf,
    save,
    setRecord,
    legacy,
    now,
    advance,
  } = await fixture(t);
  await save("draft");
  advance(MINUTE);
  const make = async (seat) => {
    const r = await book([seat]);
    return { r, id: idOf(await cardPay(r, 45000)) };
  };
  const fine = await make(2),
    failed = await make(3),
    manual = await make(4),
    refund = await make(5),
    stale = await make(6),
    queued = await make(7);
  const cashOnly = await book([8], { cash: 45000 }),
    nesCheck = await book([9]),
    otherEnv = await book([10]);
  await store.invoicing.processBatch();
  await setRecord(failed.id, { status: "failed", last_error: "Hata" });
  await setRecord(manual.id, { status: "manual", last_error: "Elle" });
  await setRecord(stale.id, { issued_at: now() - 4 * DAY });
  await setRecord(queued.id, { status: "queued" });
  await cardPay(refund.r, 10000, "refund");
  await legacy(nesCheck);
  await cash(cashOnly, 10000);
  // Başka ortamın kaydı sayılmaz.
  await store.db.insert("invoices", `production:pay:x-1`, {
    reservation_id: otherEnv.id,
    reference: otherEnv.reference,
    env: "production",
    payment_id: "x-1",
    status: "failed",
  });
  const res = await call("/admin/reservations?flag=invoice");
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.deepEqual(
    res.json.map((r) => r.reference).sort(),
    [failed.r, manual.r, refund.r, stale.r, nesCheck]
      .map((r) => r.reference)
      .sort(),
  );
  for (const r of [fine.r, queued.r, cashOnly, otherEnv])
    assert.ok(!res.json.some((x) => x.reference === r.reference));
});

test("Faturalar listesi: geçerli ortam, süzgeçler, arama, sayfalama ve toplamlar; tek sorgu ve tek toplu rezervasyon okuması", async (t) => {
  const {
    store,
    call,
    book,
    cardPay,
    idOf,
    save,
    setRecord,
    legacy,
    now,
    advance,
  } = await fixture(t);
  await save("draft");
  advance(MINUTE);
  const ayse = await book([1]),
    kuzey = await book([2], { name: "Mehmet Demir", email: "m@example.com" });
  const info = await call(
    `/admin/reservations/${kuzey.reference}/invoice-info`,
    COMPANY,
  );
  assert.equal(info.status, 200, JSON.stringify(info.json));
  const a1 = await cardPay(ayse, 45000);
  advance(MINUTE);
  const k1 = await cardPay(kuzey, 60000);
  advance(MINUTE);
  const a2 = await cardPay(ayse, 30000);
  await store.invoicing.processBatch();
  // Taslakların tarihi yükleme anıdır; sıra belli olsun diye ayrı anlara alınır.
  advance(MINUTE);
  await setRecord(idOf(k1), { issued_at: now() - 2 * MINUTE });
  await setRecord(idOf(a2), { issued_at: now() - MINUTE });
  await setRecord(idOf(a1), {
    status: "issued",
    number: "RKA2026000000001",
    issued_at: now(),
  });
  // Gizli ya da dışarıda kalanlar: eski kayıt (superseded), başka ortam, 30 günden eski kayıt.
  const old = await book([3]);
  await legacy(old, { nes_check: false, uploaded_at: null });
  await store.db.insert("invoices", "production:pay:x-1", {
    reservation_id: ayse.id,
    reference: ayse.reference,
    env: "production",
    payment_id: "x-1",
    payment_amount: 99900,
    payment_at: now(),
    status: "issued",
    created_at: now(),
  });
  const ancient = await book([4]);
  await store.db.insert("invoices", "test:pay:eski", {
    reservation_id: ancient.id,
    reference: ancient.reference,
    env: "test",
    payment_id: "eski",
    payment_amount: 12300,
    payment_at: now() - 40 * DAY,
    issued_at: null,
    status: "failed",
    created_at: now() - 40 * DAY,
    lines: null,
  });
  const list = (query = "") => call(`/admin/invoices${query}`);
  let res = await list();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  // En yeni üstte (fatura tarihi, yoksa ödeme anı).
  assert.deepEqual(
    res.json.rows.map((x) => x.id),
    [idOf(a1), idOf(a2), idOf(k1)],
  );
  assert.deepEqual(res.json.rows[0], {
    id: idOf(a1),
    issued_at: now(),
    payment_at: a1.created_at,
    number: "RKA2026000000001",
    reference: ayse.reference,
    buyer: { type: "individual", name: "Ayşe Yılmaz" },
    doc_type: "earsiv",
    amount: 45000,
    vat: 7500,
    status: "issued",
    env: "test",
  });
  const company = res.json.rows.find((x) => x.id === idOf(k1));
  assert.deepEqual(company.buyer, {
    type: "company",
    name: "Kuzey Turizm A.Ş.",
  });
  assert.equal(company.vat, 10000);
  assert.deepEqual(res.json.total, {
    count: 3,
    amount: 135000,
    vat: 22500,
  });
  // Kesilen faturaların toplamı yalnız issued ve manual_issued (taslaklar sayılmaz).
  assert.deepEqual(res.json.billed, { count: 1, amount: 45000, vat: 7500 });
  assert.equal(res.json.page, 1);
  assert.equal(res.json.pages, 1);
  assert.doesNotMatch(JSON.stringify(res.json), /9876543209/);
  // Durum ve belge türü süzgeci; superseded yalnız istenirse.
  res = await list("?status=issued");
  assert.deepEqual(
    res.json.rows.map((x) => x.id),
    [idOf(a1)],
  );
  assert.deepEqual(res.json.total, { count: 1, amount: 45000, vat: 7500 });
  assert.deepEqual(res.json.billed, { count: 1, amount: 45000, vat: 7500 });
  res = await list("?status=draft");
  assert.deepEqual(res.json.billed, { count: 0, amount: 0, vat: 0 });
  res = await list("?status=superseded");
  assert.deepEqual(
    res.json.rows.map((x) => [x.id, x.amount, x.vat]),
    [[`test:${old.id}`, null, null]],
  );
  assert.equal((await list("?doc_type=efatura")).json.total.count, 0);
  assert.equal((await list("?doc_type=earsiv")).json.total.count, 3);
  // Arama: referans, fatura no, müşteri adı ve unvan (büyük/küçük harf duyarsız).
  const ids = async (q) =>
    (await list(`?q=${encodeURIComponent(q)}`)).json.rows.map((x) => x.id);
  assert.deepEqual(await ids(kuzey.reference.toLowerCase()), [idOf(k1)]);
  assert.deepEqual(await ids("2026000000001"), [idOf(a1)]);
  assert.deepEqual(await ids("ayşe"), [idOf(a1), idOf(a2)]);
  assert.deepEqual(await ids("Kuzey Turizm"), [idOf(k1)]);
  assert.deepEqual(await ids("Mehmet"), [idOf(k1)]);
  assert.deepEqual(await ids("yok-boyle-biri"), []);
  assert.deepEqual(await ids("a.*"), []);
  // Tarih aralığı (Türkiye saatiyle gün): 40 gün önceki kayıt yalnız aralık verilince.
  const day = (ms) => new Date(ms + 3 * 60 * MINUTE).toISOString().slice(0, 10);
  res = await list(
    `?from=${day(now() - 41 * DAY)}&to=${day(now() - 39 * DAY)}`,
  );
  assert.deepEqual(
    res.json.rows.map((x) => x.id),
    ["test:pay:eski"],
  );
  res = await list(`?from=${day(now() - 41 * DAY)}`);
  assert.equal(res.json.total.count, 4);
  res = await list(`?to=${day(now() - DAY)}`);
  assert.equal(res.json.total.count, 0);
  assert.equal((await list("?from=2026-10-10&to=2026-10-01")).status, 400);
  assert.equal((await list("?status=sil")).status, 400);
  assert.equal((await list("?from=17.10.2026")).status, 400);
  // Takvimde olmayan gün 400 (2026-02-31).
  for (const q of ["?from=2026-02-31", "?to=2026-13-01", "?from=2026-02-29"]) {
    const bad = await list(q);
    assert.equal(bad.status, 400, q);
    assert.ok(bad.json.message, q);
  }
  // Sayfalama: 50'lik sayfalar; sayfa başına tek sorgu ve tek toplu rezervasyon okuması.
  const many = [];
  for (let n = 0; n < 52; n++) {
    const r = n % 2 ? ayse : kuzey;
    many.push({
      _id: `test:pay:toplu-${n}`,
      reservation_id: r.id,
      reference: r.reference,
      env: "test",
      payment_id: `toplu-${n}`,
      payment_amount: 1000,
      payment_at: now() - DAY - n * MINUTE,
      issued_at: null,
      status: "queued",
      created_at: now() - DAY,
      lines: null,
    });
  }
  await store.db.col("invoices").insertMany(many);
  const original = store.db.col,
    used = [];
  store.db.col = (name) => {
    used.push(name);
    return original(name);
  };
  try {
    res = await list("?page=1");
  } finally {
    store.db.col = original;
  }
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.rows.length, 50);
  assert.deepEqual(res.json.total, {
    count: 55,
    amount: 135000 + 52000,
    vat: 22500,
  });
  assert.deepEqual(res.json.billed, { count: 1, amount: 45000, vat: 7500 });
  assert.equal(res.json.pages, 2);
  assert.deepEqual(used.sort(), ["invoices", "reservations"]);
  res = await list("?page=2");
  assert.equal(res.json.page, 2);
  assert.deepEqual(
    res.json.rows.map((x) => x.id),
    [47, 48, 49, 50, 51].map((n) => `test:pay:toplu-${n}`),
  );
  assert.ok(
    res.json.rows.every((x) => x.buyer?.name),
    "ikinci sayfada da alıcı adı",
  );
});

test("fatura ayrıntısı: kalemler, alıcı (şirkette unvan ve vergi no), ödeme, ETTN ve düzeltme", async (t) => {
  const { store, call, book, cardPay, idOf, save, record } = await fixture(t);
  await save("draft");
  const r = await book([1], { name: "Mehmet Demir" });
  assert.equal(
    (await call(`/admin/reservations/${r.reference}/invoice-info`, COMPANY))
      .status,
    200,
  );
  const entry = await cardPay(r, 45000);
  const id = idOf(entry);
  const path = `/admin/invoices/${encodeURIComponent(id)}`;
  // Sıradaki kayıt: ETTN henüz yok, PDF yok.
  let res = await call(path);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.uuid, null);
  assert.equal(res.json.pdf, false);
  assert.equal(res.json.lines, null);
  await store.invoicing.processBatch();
  const rec = await record(id);
  assert.equal(rec.status, "draft");
  res = await call(path);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const out = res.json;
  assert.equal(out.id, id);
  assert.equal(out.reference, r.reference);
  assert.equal(out.status, "draft");
  assert.equal(out.doc_type, "earsiv");
  assert.equal(out.amount, 45000);
  assert.equal(out.vat, 7500);
  assert.equal(out.env, "test");
  assert.deepEqual(out.buyer, {
    type: "company",
    name: "Kuzey Turizm A.Ş.",
    taxNo: "9876543209",
    taxOffice: "Kars",
  });
  assert.deepEqual(
    out.lines.map((l) => [l.name, l.rate, l.net, l.vat]),
    [["Tur hizmeti", 20, 37500, 7500]],
  );
  assert.deepEqual(out.payment, {
    method: CARD,
    at: entry.created_at,
    amount: 45000,
  });
  assert.equal(out.uuid, rec.uuid);
  assert.equal(out.last_error, null);
  assert.equal(out.note, null);
  assert.equal(out.pdf, true);
  assert.deepEqual(out.correction, {
    billedOnline: 45000,
    refundedOnline: 0,
    acknowledged: 0,
    pending: 0,
    last: null,
  });
  // Başka ortamın ya da olmayan kaydın ayrıntısı 404.
  await store.db.insert("invoices", "production:pay:x-1", {
    reservation_id: r.id,
    reference: r.reference,
    env: "production",
    payment_id: "x-1",
    status: "issued",
  });
  assert.equal(
    (await call(`/admin/invoices/${encodeURIComponent("production:pay:x-1")}`))
      .status,
    404,
  );
  assert.equal((await call("/admin/invoices/test%3Apay%3Ayok")).status, 404);
});

test("anahtar yokken müşteriye fatura listelenmez, PDF 404", async (t) => {
  const { call, download, book, cardPay, idOf, save, setRecord } =
    await fixture(t, { nesEnv: "production", key: false });
  await save("draft");
  const r = await book([1]);
  const id = idOf(await cardPay(r, 45000));
  // Anahtarla kesilmiş, imzalanmış fatura; anahtar sonradan kaldırıldı.
  await setRecord(id, {
    status: "issued",
    signed: true,
    number: "RKA2026000000001",
    doc_type: "earsiv",
  });
  const body = { reference: r.reference, email: "ayse@example.com" };
  const lookup = await call("/reservations/lookup", body, { as: "" });
  assert.deepEqual(lookup.json.invoice, { invoices: [] });
  const pdf = await download(
    "/reservations/invoice.pdf",
    { ...body, invoiceId: id },
    { as: "" },
  );
  assert.equal(pdf.status, 404);
  assert.doesNotMatch(pdf.text, /anahtar|NES_API_KEY/i);
});

test("müşteri PDF'i kayıt kimliğiyle: test ortamında 404, canlıda her imzalı fatura ayrı iner; başka rezervasyonun kaydı 404", async (t) => {
  // Test ortamı: panel taslağın PDF'ini kayıt kimliğiyle alır, müşteri alamaz.
  {
    const { store, call, download, book, cardPay, idOf, save, record } =
      await fixture(t);
    await save("draft");
    const r = await book([1]);
    const id = idOf(await cardPay(r, 45000));
    const adminPath = `/admin/invoices/${encodeURIComponent(id)}/pdf`;
    assert.equal((await download(adminPath)).status, 404, "henüz belge yok");
    await store.invoicing.processBatch();
    const pdf = await download(adminPath);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.text, `%PDF-1.4 ${(await record(id)).uuid}`);
    assert.match(pdf.type, /^application\/pdf/);
    assert.equal(pdf.cache, "private, no-store");
    const customer = await download("/reservations/invoice.pdf", {
      reference: r.reference,
      email: "ayse@example.com",
      invoiceId: id,
    });
    assert.equal(customer.status, 404);
    const lookup = await call("/reservations/lookup", {
      reference: r.reference,
      email: "ayse@example.com",
    });
    assert.deepEqual(lookup.json.invoice, { invoices: [] });
    // Alıcı bilgili PDF'in panelden indirilmesi denetim kaydına dışa aktarım olarak yazılır.
    const exports = await store.db.find("admin_audit", { action: "export" });
    assert.ok(
      exports.some((a) => a.details.path.endsWith("/pdf")),
      JSON.stringify(exports.map((a) => a.details.path)),
    );
  }
  // Canlı: direkt kesilen iki kart ödemesinin faturası imzalanınca müşteri e-postasıyla ya da
  // üye oturumuyla, her biri kendi kimliğiyle iner.
  const {
    store,
    nes,
    call,
    download,
    book,
    cardPay,
    idOf,
    save,
    record,
    advance,
  } = await fixture(t, { nesEnv: "production" });
  await save("direct");
  const r = await book([1]),
    other = await book([2], { email: "baska@example.com" });
  const first = idOf(await cardPay(r, 45000));
  advance(MINUTE);
  const second = idOf(await cardPay(r, 105000));
  const foreign = idOf(await cardPay(other, 45000));
  await store.invoicing.processBatch();
  for (const id of [first, second, foreign]) {
    const rec = await record(id);
    assert.equal(rec.status, "issued");
    assert.equal(rec.signed, false);
  }
  const body = { reference: r.reference, email: "AYSE@example.com" };
  assert.equal(
    (await download("/reservations/invoice.pdf", { ...body, invoiceId: first }))
      .status,
    404,
    "imzalanmadan müşteri alamaz",
  );
  advance(10 * MINUTE);
  await store.invoicing.pollOpenDocuments();
  const recs = await Promise.all([first, second].map(record));
  assert.ok(recs.every((x) => x.signed === true));
  const lookup = await call(
    "/reservations/lookup",
    { reference: r.reference, email: "ayse@example.com" },
    { as: "" },
  );
  assert.deepEqual(lookup.json.invoice, {
    invoices: recs.map((x) => ({
      id: x._id,
      number: x.number,
      amount: x.payment_amount,
      issued_at: x.issued_at,
    })),
  });
  assert.doesNotMatch(JSON.stringify(lookup.json), /SECRET/);
  for (const rec of recs) {
    const pdf = await download(
      "/reservations/invoice.pdf",
      { ...body, invoiceId: rec._id },
      { as: "" },
    );
    assert.equal(pdf.status, 200);
    assert.equal(pdf.text, `%PDF-1.4 ${rec.uuid}`);
    assert.equal(pdf.cache, "private, no-store");
    assert.match(
      pdf.disposition,
      new RegExp(`^attachment; filename="?Fatura-${rec.number}\\.pdf"?$`),
    );
  }
  const [get] = nes.calls.filter((c) => c.route.endsWith("/pdf")).slice(-1);
  assert.equal(get.route, `GET /earchive/v1/invoices/${recs[1].uuid}/pdf`);
  assert.equal(get.auth, `Bearer ${KEY}`);
  // Başka rezervasyonun kaydı, olmayan kayıt, yanlış e-posta: 404. Kimliksiz istek 400.
  for (const [input, status] of [
    [{ ...body, invoiceId: foreign }, 404],
    [{ ...body, invoiceId: "production:pay:yok" }, 404],
    [{ ...body, invoiceId: first.replace("production", "test") }, 404],
    [
      {
        reference: r.reference,
        email: "baska@example.com",
        invoiceId: first,
      },
      404,
    ],
    [body, 400],
  ]) {
    const res = await download("/reservations/invoice.pdf", input, { as: "" });
    assert.equal(res.status, status, JSON.stringify(input));
    assert.doesNotMatch(res.text, /PDF-1/);
  }
  // Üye: oturum sahipliği kanıtlar, e-posta sorulmaz.
  assert.equal(
    (
      await download(
        "/member/reservations/invoice.pdf",
        { reference: r.reference, invoiceId: first },
        { as: "" },
      )
    ).status,
    401,
  );
  const member = await store.members.register({
    name: "Ayşe Yılmaz",
    email: "ayse@example.com",
    password: "test-password-1234",
  });
  await store.db.update("members", { _id: member.id }, { email_verified: 1 });
  const sid = "rota_member=" + (await store.members.session(member.id));
  const memberPdf = await download(
    "/member/reservations/invoice.pdf",
    { reference: r.reference.toLowerCase(), invoiceId: second },
    { as: sid },
  );
  assert.equal(memberPdf.status, 200);
  assert.equal(memberPdf.text, `%PDF-1.4 ${recs[1].uuid}`);
  assert.equal(
    (
      await download(
        "/member/reservations/invoice.pdf",
        { reference: r.reference, invoiceId: foreign },
        { as: sid },
      )
    ).status,
    404,
  );
  const memberLookup = await call(
    "/member/reservations/lookup",
    { reference: r.reference },
    { as: sid },
  );
  assert.equal(memberLookup.json.invoice.invoices.length, 2);
  // Panel PDF'i kayıt kimliğiyle.
  const admin = await download(
    `/admin/invoices/${encodeURIComponent(first)}/pdf`,
  );
  assert.equal(admin.status, 200);
  assert.equal(admin.text, `%PDF-1.4 ${recs[0].uuid}`);
  // NES PDF'i veremezse 502 ve Türkçe mesaj; anahtar sızmaz.
  nes.on(`GET /earchive/v1/invoices/${recs[0].uuid}/pdf`, () =>
    json(500, { message: `Hata ${KEY}` }),
  );
  const failed = await call(
    "/reservations/invoice.pdf",
    { ...body, invoiceId: first },
    { as: "" },
  );
  assert.equal(failed.status, 502);
  assert.match(failed.json.message, /NES'ten alınamadı/);
  assert.doesNotMatch(JSON.stringify(failed.json), /SECRET/);
});

test("eski (payment_id'siz) kayıt: Tekrar dene ve Şimdi kes sunulmaz, 409; elle kesildi kesilen tutarı korur", async (t) => {
  const { act, row, book, legacy, save, record, nes } = await fixture(t);
  await save("draft");
  const LEGACY_REFUSAL =
    "Eski kayıt; NES'e yeniden gönderilmez — elle kesip işaretleyin";
  const a = await book([1]),
    b = await book([2]);
  // Yoklamada elle kesilmeye düşmüş eski taslak ve hatalı eski kayıt.
  await legacy(a, {
    status: "manual",
    superseded_from: undefined,
    nes_check: false,
    uploaded_at: null,
    billed_total: 45000,
    last_error: "Taslak NES'te silindi",
  });
  await legacy(b, {
    status: "dry",
    superseded_from: undefined,
    nes_check: false,
    uploaded_at: null,
    billed_total: 30000,
  });
  const [aId, bId] = [a, b].map((r) => `test:${r.id}`);
  assert.deepEqual((await row(aId)).actions, ["manual"]);
  assert.deepEqual((await row(bId)).actions, ["manual"]);
  for (const [id, action] of [
    [aId, "retry"],
    [aId, "queue"],
    [bId, "queue"],
    [bId, "retry"],
  ]) {
    const res = await act(id, action);
    assert.equal(res.status, 409, `${id} ${action}`);
    assert.equal(res.json.message, LEGACY_REFUSAL, `${id} ${action}`);
  }
  assert.equal((await record(aId)).status, "manual");
  assert.equal((await record(bId)).status, "dry");
  // Elle kesildi: eski kaydın kesilen tutarı (billed_total) silinmez.
  const res = await act(aId, "manual", { number: "ELLE-9" });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const rec = await record(aId);
  assert.equal(rec.status, "manual_issued");
  assert.equal(rec.billed_total, 45000);
  assert.equal(nes.uploads().length, 0);
});

test("eski rezervasyon başı kesilmiş kayıt (billed_total) kart iadesinde düzeltme uyarısı verir", async (t) => {
  const { card, book, cardPay, legacy } = await fixture(t);
  const r = await book([1]);
  await cardPay(r, 45000);
  await legacy(r, {
    status: "issued",
    superseded_from: undefined,
    nes_check: false,
    number: "RKA2026000000077",
    billed_total: 45000,
    issued_at: Date.parse("2026-10-16T06:00:00Z"),
  });
  await cardPay(r, 20000, "refund");
  const c = (await card(r)).json;
  assert.deepEqual(c.refund, {
    billedOnline: 45000,
    refundedOnline: 20000,
    pending: 20000,
  });
  assert.deepEqual(c.actions, ["corrected"]);
});
