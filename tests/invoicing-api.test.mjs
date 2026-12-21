// Fatura panel ve müşteri API'si: ayarlar (yalnız sahip), NES bağlantı testi, rezervasyon fatura
// kartı ve aksiyonları (Tekrar dene, Şimdi kes, Faturası elle kesildi, Düzeltildi), "Fatura
// sorunlu" filtresi, PDF indirme (panel, müşteri, üye) ve müşteri belgesindeki fatura özeti.
// Sahte NES, openStore'un nesFetch seçeneğiyle verilir.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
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
  // Panelden açılan rezervasyon: koltuk başı 1.500,00 TL; full ise tam tahsilatla (commit
  // sonrası kuyrukta), değilse tahsilatsız ya da verilen kaporayla.
  const book = (
    seats,
    { full = true, pay = 0, email = "ayse@example.com" } = {},
  ) =>
    store.adminReserve(
      {
        departureId: d.id,
        seats,
        name: "Ayşe Yılmaz",
        phone: "05551112233",
        email,
        passengers: seats.map((n) => "Yolcu " + n),
        paymentMode: full ? "full" : "deposit",
        notes: "",
        confirm: full,
        ...(full
          ? { payment: { amount: 150000 * seats.length, method: "cash" } }
          : pay
            ? { payment: { amount: pay, method: "cash" } }
            : {}),
      },
      AGENT,
    );
  const pay = (r, amount, kind = "payment") =>
    store.workflow.payment(r.reference, {
      amount,
      method: "cash",
      kind,
      by: AGENT,
    });
  const record = (r) => store.invoicing.recordFor(r.id);
  const setRecord = (r, set) =>
    store.db.update("invoices", { _id: `${nesEnv}:${r.id}` }, set);
  const card = (r, options) =>
    call(`/admin/reservations/${r.reference}/invoice`, undefined, options);
  const act = (r, action, body = {}, options) =>
    call(`/admin/reservations/${r.reference}/invoice/${action}`, body, options);
  return {
    store,
    nes,
    call,
    download,
    addUser,
    d,
    book,
    pay,
    record,
    setRecord,
    card,
    act,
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

test("fatura kartı durum ve aksiyonları döner; guide erişemez", async (t) => {
  const {
    store,
    call,
    card,
    act,
    addUser,
    book,
    save,
    setRecord,
    now,
    download,
  } = await fixture(t);
  await save("draft");
  const unpaid = await book([5], { full: false });
  let c = await card(unpaid);
  assert.equal(c.status, 200, JSON.stringify(c.json));
  assert.deepEqual(c.json, {
    status: null,
    doc_type: null,
    env: "test",
    number: null,
    billed_total: null,
    total: 150000,
    net_paid: 0,
    last_error: null,
    needs_correction: false,
    unbilled: false,
    draft_stale: false,
    paused: false,
    lines: null,
    correction: null,
    issued_at: null,
    actions: ["manual", "edit_info"],
  });
  const r = await book([1]);
  c = (await card(r)).json;
  assert.equal(c.status, "queued");
  assert.deepEqual(c.actions, ["manual", "edit_info"]);
  await store.invoicing.processBatch();
  c = (await card(r)).json;
  assert.equal(c.status, "draft");
  assert.equal(c.doc_type, "earsiv");
  assert.equal(c.billed_total, 150000);
  assert.equal(c.total, 150000);
  assert.equal(c.needs_correction, false);
  assert.equal(c.draft_stale, false);
  assert.deepEqual(
    c.lines.map((l) => [l.name, l.gross]),
    [["Tur hizmeti", 150000]],
  );
  assert.deepEqual(c.actions, ["pdf"]);
  // 3 günden eski taslak "uzun süredir onay bekliyor".
  await setRecord(r, { issued_at: now() - 3 * DAY - MINUTE });
  assert.equal((await card(r)).json.draft_stale, true);
  // Hata, elle kesilmeli ve takılı kayıtlar.
  await setRecord(r, {
    status: "failed",
    last_error: "KDV oranı eksik: Transfer",
  });
  c = (await card(r)).json;
  assert.equal(c.last_error, "KDV oranı eksik: Transfer");
  // Yüklemesi başlamış kayıtta fatura bilgisi kilitlidir.
  assert.deepEqual(c.actions, ["retry", "manual"]);
  await setRecord(r, { status: "manual", uploaded_at: null });
  assert.deepEqual((await card(r)).json.actions, [
    "retry",
    "manual",
    "edit_info",
  ]);
  await setRecord(r, { status: "queued", last_error: "NES'e ulaşılamadı" });
  assert.deepEqual((await card(r)).json.actions, [
    "retry",
    "manual",
    "edit_info",
  ]);
  await setRecord(r, { status: "sending", lease_until: now() + MINUTE });
  assert.deepEqual((await card(r)).json.actions, []);
  await setRecord(r, { status: "sending", lease_until: now() - MINUTE });
  assert.deepEqual((await card(r)).json.actions, ["retry"]);
  await setRecord(r, { status: "dry", last_error: null, lease_until: 0 });
  assert.deepEqual((await card(r)).json.actions, [
    "queue",
    "manual",
    "edit_info",
  ]);
  await setRecord(r, { status: "manual_issued", number: "ELLE-1" });
  c = (await card(r)).json;
  assert.equal(c.number, "ELLE-1");
  assert.deepEqual(c.actions, []);
  // Mod kapalıyken kuyruğa alma ve yeniden deneme sunulmaz.
  await setRecord(r, { status: "failed" });
  await save("off");
  assert.deepEqual((await card(r)).json.actions, ["manual", "edit_info"]);
  // Rehber kartı, aksiyonları ve PDF'i göremez; operasyon görür.
  const guide = await addUser("rehber@rotakars.test", "guide"),
    ops = await addUser("ops@rotakars.test", "operations");
  assert.equal((await card(r, { as: guide })).status, 403);
  for (const action of ["retry", "queue", "manual", "corrected"])
    assert.equal(
      (await act(r, action, { number: "X", note: "Y" }, { as: guide })).status,
      403,
    );
  assert.equal(
    (
      await download(
        `/admin/reservations/${r.reference}/invoice.pdf`,
        undefined,
        {
          as: guide,
        },
      )
    ).status,
    403,
  );
  assert.equal((await card(r, { as: ops })).status, 200);
  assert.equal((await call("/admin/reservations/RK-YOK/invoice")).status, 404);
  assert.equal((await act(r, "sil")).status, 404);
});

test("manual numarası girilince manual_issued ve bir daha kuyruğa girmez", async (t) => {
  const { store, nes, card, act, book, pay, save, record, now } =
    await fixture(t);
  await save("draft");
  const r = await book([1], { full: false, pay: 45000 });
  assert.equal(await record(r), null);
  for (const body of [{ number: "  " }, {}]) {
    const empty = await act(r, "manual", body);
    assert.equal(empty.status, 400);
    assert.equal(empty.json.message, "Faturanın numarasını girin.");
  }
  const res = await act(r, "manual", {
    number: " RKA2026000000099 ",
    note: "NES Portal'dan elle kesildi",
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.status, "manual_issued");
  assert.equal(res.json.number, "RKA2026000000099");
  assert.deepEqual(res.json.actions, []);
  const rec = await record(r);
  assert.equal(rec._id, `test:${r.id}`);
  assert.equal(rec.uuid, invoiceUuid(r.id, "test"));
  assert.equal(rec.env, "test");
  assert.equal(rec.status, "manual_issued");
  assert.equal(rec.number, "RKA2026000000099");
  assert.equal(rec.note, "NES Portal'dan elle kesildi");
  assert.equal(rec.billed_total, 150000);
  assert.equal(rec.billed_key, "150000:false");
  assert.equal(rec.issued_at, now());
  assert.equal(rec.manual_by.name, "Sahip");
  // Kalan ödenince kuyruğa girmez, NES'e gidilmez; ikinci işaretleme ve kuyruğa alma 409.
  await pay(r, 105000);
  assert.equal((await record(r)).status, "manual_issued");
  await store.invoicing.processBatch();
  assert.equal(nes.uploads().length, 0);
  for (const action of ["manual", "queue", "retry"])
    assert.equal(
      (await act(r, action, { number: "RKA2026000000100" })).status,
      409,
      action,
    );
  assert.equal((await card(r)).json.needs_correction, false);
  // Hatalı kayıt da elle kesildi işaretlenebilir; kayıt kimliği aynı kalır.
  const failed = await book([2]);
  await store.db.update(
    "invoices",
    { _id: `test:${failed.id}` },
    { status: "failed", last_error: "Alıcı vergi dairesi eksik" },
  );
  assert.equal(
    (await act(failed, "manual", { number: "ELLE-2" })).json.status,
    "manual_issued",
  );
  assert.equal((await record(failed)).last_error, null);
  await store.invoicing.processBatch();
  assert.equal(nes.uploads().length, 0);
});

test("yüklemesi başlamış kayıt NES'te belge varken elle kesildi işaretlenmez", async (t) => {
  const { store, nes, card, act, book, save, record, setRecord, now } =
    await fixture(t);
  await save("draft");
  const r = await book([1]);
  // Yükleme NES'e ulaştı ama yanıt kayboldu: kayıt yükleme iziyle yeniden denemeye kalır.
  nes.on("POST /earchive/v1/uploads/document", async (real) => {
    await real();
    throw new TypeError("socket hang up");
  });
  await store.invoicing.processBatch();
  let rec = await record(r);
  assert.equal(rec.status, "queued");
  assert.ok(rec.uploaded_at);
  // Kuyrukta ya da gönderilirken işaretlenmez; kart sunmaz.
  assert.deepEqual((await card(r)).json.actions, ["retry"]);
  let res = await act(r, "manual", { number: "ELLE-1" });
  assert.equal(res.status, 409);
  await setRecord(r, { status: "sending", lease_until: now() + MINUTE });
  assert.equal((await act(r, "manual", { number: "ELLE-1" })).status, 409);
  // 24 saat sonra failed olmuş gibi: NES'te taslak duruyor, işaretleme reddedilir.
  await setRecord(r, { status: "failed", lease_until: 0, lease_token: null });
  assert.deepEqual((await card(r)).json.actions, ["retry", "manual"]);
  res = await act(r, "manual", { number: "ELLE-1" });
  assert.equal(res.status, 409);
  assert.match(res.json.message, /NES'te bu rezervasyonun belgesi var/);
  assert.equal((await record(r)).status, "failed");
  // Taslak NES Portal'da silinince işaretlenir.
  nes.docs.delete(rec.uuid);
  res = await act(r, "manual", { number: "ELLE-1", note: "Taslak silindi" });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  rec = await record(r);
  assert.equal(rec.status, "manual_issued");
  assert.equal(rec.number, "ELLE-1");
  await store.invoicing.processBatch();
  assert.equal(nes.uploads().length, 1);
});

test("anahtar yokken yükleme izli kayıt elle kesildi işaretlenmez: önce NES Portal", async (t) => {
  const { store, act, book, save, record, setRecord, now } = await fixture(t, {
    key: false,
  });
  await save("draft");
  const r = await book([1]);
  await store.invoicing.processBatch();
  assert.equal((await record(r)).status, "dry");
  await setRecord(r, { status: "failed", uploaded_at: now() - DAY });
  const res = await act(r, "manual", { number: "ELLE-1" });
  assert.equal(res.status, 409);
  assert.match(res.json.message, /NES Portal'da kontrol edin/);
  assert.equal((await record(r)).status, "failed");
});

test("Tekrar dene: deneme sayısı ve yükleme izi kalır, 24 saat penceresi ve mükellef sayacı sıfırlanır", async (t) => {
  const { nes, act, book, save, record, setRecord, now, advance } =
    await fixture(t);
  await save("draft");
  const r = await book([1]);
  const before = await record(r);
  await setRecord(r, {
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
  const res = await act(r, "retry");
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.status, "queued");
  const rec = await record(r);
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
  // Yaşayan kiradaki kayda dokunulmaz; süresi dolmuş kira takılı sayılır.
  await setRecord(r, {
    status: "sending",
    lease_until: now() + MINUTE,
    lease_token: "t-1",
  });
  assert.equal((await act(r, "retry")).status, 409);
  assert.equal((await record(r)).lease_token, "t-1");
  await setRecord(r, { status: "sending", lease_until: now() - MINUTE });
  assert.equal((await act(r, "retry")).status, 200);
  assert.equal((await record(r)).lease_token, null);
  // Kesilmiş kayıt yeniden denenmez; mod kapalıyken de denenmez.
  await setRecord(r, { status: "draft" });
  assert.equal((await act(r, "retry")).status, 409);
  await setRecord(r, { status: "failed" });
  await save("off");
  assert.equal((await act(r, "retry")).status, 409);
  assert.equal((await record(r)).status, "failed");
  assert.equal(nes.uploads().length, 0);
});

test("Tekrar dene yanıtı kaybolmuş yüklemeyi yeniden yüklemez, NES'teki belgeyi sahiplenir", async (t) => {
  const { store, nes, act, book, save, record, setRecord } = await fixture(t);
  await save("draft");
  const r = await book([1]);
  nes.on("POST /earchive/v1/uploads/document", async (real) => {
    await real();
    throw new TypeError("socket hang up");
  });
  await store.invoicing.processBatch();
  const lost = await record(r);
  await setRecord(r, {
    status: "failed",
    last_error: "NES'e 24 saat boyunca ulaşılamadı",
  });
  assert.equal((await act(r, "retry")).status, 200);
  const queued = await record(r);
  assert.equal(queued.uploaded_at, lost.uploaded_at);
  await store.invoicing.processBatch();
  const rec = await record(r);
  assert.equal(rec.status, "draft");
  assert.equal(nes.uploads().length, 1, "ikinci yükleme yok");
});

test("Şimdi kes: kuru kayıt ve kaydı olmayan tam ödenmiş rezervasyon kuyruğa girer; kesilmiş kayıtta 409", async (t) => {
  const { store, card, act, book, save, record, setRecord, now } =
    await fixture(t, { key: false });
  await save("draft");
  const r = await book([1]);
  await store.invoicing.processBatch();
  let rec = await record(r);
  assert.equal(rec.status, "dry");
  await setRecord(r, { uploaded_at: now() - DAY });
  let res = await act(r, "queue");
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.status, "queued");
  rec = await record(r);
  assert.equal(rec.status, "queued");
  assert.equal(rec.next_attempt_at, now());
  assert.equal(rec.uploaded_at, now() - DAY);
  assert.equal((await act(r, "queue")).status, 409, "zaten sırada");
  // Kaydı kaybolmuş tam ödenmiş rezervasyon (ör. kontrol hata verdi): personel kuyruğa alır.
  const missing = await book([2]);
  await store.db.remove("invoices", { _id: `test:${missing.id}` });
  assert.deepEqual((await card(missing)).json.actions, [
    "queue",
    "manual",
    "edit_info",
  ]);
  res = await act(missing, "queue");
  assert.equal(res.status, 200, JSON.stringify(res.json));
  rec = await record(missing);
  assert.equal(rec._id, `test:${missing.id}`);
  assert.equal(rec.uuid, invoiceUuid(missing.id, "test"));
  assert.equal(rec.status, "queued");
  assert.equal(rec.mode, "draft");
  // Tam ödenmemiş rezervasyon ve kesilmiş kayıt kuyruğa alınmaz.
  const unpaid = await book([3], { full: false, pay: 45000 });
  assert.equal((await act(unpaid, "queue")).status, 409);
  assert.equal(await record(unpaid), null);
  await setRecord(r, { status: "draft" });
  assert.equal((await act(r, "queue")).status, 409);
  await setRecord(r, { status: "pre_launch" });
  assert.equal((await act(r, "queue")).status, 409);
  // Mod kapalıyken kuyruğa alınmaz.
  await setRecord(r, { status: "dry" });
  await save("off");
  assert.equal((await act(r, "queue")).status, 409);
  assert.equal((await record(r)).status, "dry");
});

test("duraklamada açılıştan önce sayılan kayıt Şimdi kes ile kuyruğa girer ya da elle kesildi işaretlenir; ilk açılışın kaydı girmez", async (t) => {
  const { store, nes, card, act, book, pay, save, record, advance } =
    await fixture(t);
  const before = await book([1]);
  advance(MINUTE);
  await save("draft");
  advance(MINUTE);
  const waiting = await book([2]),
    later = await book([3], { full: false, pay: 45000 }),
    gone = await book([4]);
  advance(MINUTE);
  await save("off");
  advance(MINUTE);
  await pay(later, 105000);
  await store.workflow.cancel(gone.reference);
  advance(MINUTE);
  await save("draft");
  for (const r of [waiting, later]) {
    const c = (await card(r)).json;
    assert.equal(c.status, "pre_launch");
    assert.equal(c.paused, true);
    assert.deepEqual(c.actions, ["queue", "manual"]);
  }
  // İlk açılışta işaretlenen kayıt: faturası elle kesildi, yeniden kesilmez.
  const first = (await card(before)).json;
  assert.equal(first.status, "pre_launch");
  assert.equal(first.paused, false);
  assert.deepEqual(first.actions, []);
  assert.equal((await act(before, "queue")).status, 409);
  assert.equal((await act(before, "manual", { number: "X-1" })).status, 409);
  // Şimdi kes: kayıt kuyruğa girer, işleyici NES'e yükler.
  const res = await act(waiting, "queue");
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.status, "queued");
  let rec = await record(waiting);
  assert.equal(rec.billed_total, null);
  assert.equal(rec.billed_key, null);
  assert.equal(rec.note, null);
  await store.invoicing.processBatch();
  rec = await record(waiting);
  assert.equal(rec.status, "draft");
  assert.equal(rec.billed_total, 150000);
  assert.equal(nes.uploads().length, 1);
  // Faturası elle kesildi.
  const manual = await act(later, "manual", { number: "ELLE-7" });
  assert.equal(manual.status, 200, JSON.stringify(manual.json));
  assert.equal(manual.json.status, "manual_issued");
  assert.equal((await record(later)).number, "ELLE-7");
  // Duraklamada iptal edilen kayıt pre_launch olmadı; işleyici kuyruktan siler.
  assert.equal(await record(gone), null);
  // İptal edilmiş rezervasyonun duraklama kaydı kuyruğa alınmaz.
  const cancelled = await book([5]);
  advance(MINUTE);
  await save("off");
  advance(MINUTE);
  await save("draft");
  assert.equal((await record(cancelled)).paused, true);
  await store.workflow.cancel(cancelled.reference);
  assert.deepEqual((await card(cancelled)).json.actions, [
    "manual",
    "corrected",
  ]);
  assert.equal((await act(cancelled, "queue")).status, 409);
  assert.equal((await record(cancelled)).status, "pre_launch");
});

test("düzeltildi uyarıyı kaldırır; tutar yeniden değişince needs_correction döner", async (t) => {
  const { store, card, act, book, save, record } = await fixture(t);
  await save("draft");
  const r = await book([1]);
  await store.invoicing.processBatch();
  assert.equal((await act(r, "corrected", { note: "Gerek yok" })).status, 409);
  const extra = await store.workflow.addExtra(
    r.reference,
    { type: "other", label: "Öğle yemeği", amount: 25000 },
    { by: AGENT, notify: false },
  );
  let c = (await card(r)).json;
  assert.equal(c.total, 175000);
  assert.equal(c.billed_total, 150000);
  assert.equal(c.needs_correction, true);
  assert.deepEqual(c.actions, ["corrected", "pdf"]);
  assert.equal((await act(r, "corrected", { note: " " })).status, 400);
  const res = await act(r, "corrected", { note: "Ek fatura RKA2026000000007" });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  c = res.json;
  assert.equal(c.needs_correction, false);
  assert.equal(c.billed_total, 175000);
  assert.equal(c.correction.total, 175000);
  assert.equal(c.correction.note, "Ek fatura RKA2026000000007");
  assert.equal(c.correction.by.name, "Sahip");
  assert.deepEqual(c.actions, ["pdf"]);
  const rec = await record(r);
  assert.equal(rec.billed_key, "175000:false");
  assert.equal(rec.billed_total, 150000, "NES'teki belgenin tutarı değişmez");
  // Ekstra kaldırılınca tutar yeniden değişir: uyarı döner.
  await store.workflow.removeExtra(r.reference, extra.extras[0].id, {
    by: AGENT,
    notify: false,
  });
  c = (await card(r)).json;
  assert.equal(c.total, 150000);
  assert.equal(c.needs_correction, true);
  // İptal de düzeltme gerektirir.
  assert.equal(
    (await act(r, "corrected", { note: "İade faturası" })).status,
    200,
  );
  await store.workflow.cancel(r.reference);
  assert.equal((await card(r)).json.needs_correction, true);
});

test("flag=invoice yalnız sorunlu rezervasyonları listeler", async (t) => {
  const { store, call, book, save, setRecord, now, advance } = await fixture(t);
  // Açılıştan önce tam ödenen: pre_launch, sorun değil.
  const preLaunch = await book([1]);
  advance(MINUTE);
  await save("draft");
  advance(MINUTE);
  const fine = await book([2]),
    failed = await book([3]),
    manual = await book([4]),
    correction = await book([5]),
    stale = await book([6]),
    queued = await book([7]),
    unpaid = await book([8], { full: false }),
    unbilled = await book([9], { full: false, pay: 45000 }),
    otherEnv = await book([10], { full: false });
  await store.invoicing.processBatch();
  await store.invoicing.processBatch();
  await setRecord(failed, { status: "failed", last_error: "Hata" });
  await setRecord(manual, { status: "manual", last_error: "Elle" });
  await setRecord(stale, { issued_at: now() - 4 * DAY });
  await setRecord(queued, { status: "queued" });
  await store.workflow.addExtra(
    correction.reference,
    { type: "other", label: "Öğle yemeği", amount: 25000 },
    { by: AGENT, notify: false },
  );
  // Kaporası alıkonarak iptal: faturasız tahsilat.
  await store.workflow.cancel(unbilled.reference);
  // Başka ortamın kaydı sayılmaz.
  await store.db.insert("invoices", `production:${otherEnv.id}`, {
    reservation_id: otherEnv.id,
    reference: otherEnv.reference,
    env: "production",
    status: "failed",
  });
  const res = await call("/admin/reservations?flag=invoice");
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.deepEqual(
    res.json.map((r) => r.reference).sort(),
    [failed, manual, correction, stale, unbilled]
      .map((r) => r.reference)
      .sort(),
  );
  for (const r of [preLaunch, fine, queued, unpaid, otherEnv])
    assert.ok(!res.json.some((x) => x.reference === r.reference));
  // Diğer filtrelerle birlikte çalışır.
  const cancelled = await call(
    "/admin/reservations?flag=invoice&status=cancelled",
  );
  assert.deepEqual(
    cancelled.json.map((r) => r.reference),
    [unbilled.reference],
  );
  const card = (await call(`/admin/reservations/${unbilled.reference}/invoice`))
    .json;
  assert.equal(card.unbilled, true);
  assert.equal(card.net_paid, 45000);
  assert.deepEqual(card.actions, ["manual", "edit_info"]);
  // Elle kesildi işaretlenince listeden düşer.
  await call(`/admin/reservations/${unbilled.reference}/invoice/manual`, {
    number: "ELLE-9",
  });
  const after = await call("/admin/reservations?flag=invoice");
  assert.ok(!after.json.some((x) => x.reference === unbilled.reference));
});

test("anahtar yokken müşteriye fatura indirilebilir görünmez, PDF 404", async (t) => {
  const { call, download, book, save, setRecord } = await fixture(t, {
    nesEnv: "production",
    key: false,
  });
  await save("draft");
  const r = await book([1]);
  // Anahtarla kesilmiş, imzalanmış fatura; anahtar sonradan kaldırıldı.
  await setRecord(r, {
    status: "issued",
    signed: true,
    number: "RKA2026000000001",
    doc_type: "earsiv",
  });
  const body = { reference: r.reference, email: "ayse@example.com" };
  const lookup = await call("/reservations/lookup", body, { as: "" });
  assert.deepEqual(lookup.json.invoice, { available: false, number: null });
  const pdf = await download("/reservations/invoice.pdf", body, { as: "" });
  assert.equal(pdf.status, 404);
  assert.doesNotMatch(pdf.text, /anahtar|NES_API_KEY/i);
});

test("müşteri PDF'i test ortamında 404, canlıda doğru e-postayla akar, yanlış e-postayla 404", async (t) => {
  // Test ortamı: panel taslağın ve imzalı faturanın PDF'ini alır, müşteri alamaz.
  {
    const { store, nes, call, download, book, save, record, advance } =
      await fixture(t);
    await save("draft");
    const r = await book([1]);
    await store.invoicing.processBatch();
    let pdf = await download(`/admin/reservations/${r.reference}/invoice.pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.text, `%PDF-1.4 ${(await record(r)).uuid}`);
    nes.approve((await record(r)).uuid);
    advance(10 * MINUTE);
    await store.invoicing.pollOpenDocuments();
    assert.equal((await record(r)).signed, true);
    pdf = await download(
      `/admin/reservations/${r.reference.toLowerCase()}/invoice.pdf`,
    );
    assert.equal(pdf.status, 200);
    assert.match(pdf.type, /^application\/pdf/);
    assert.equal(pdf.cache, "private, no-store");
    assert.match(
      pdf.disposition,
      new RegExp(`^attachment; filename="?Fatura-${r.reference}\\.pdf"?$`),
    );
    const customer = await download("/reservations/invoice.pdf", {
      reference: r.reference,
      email: "ayse@example.com",
    });
    assert.equal(customer.status, 404);
    const lookup = await call("/reservations/lookup", {
      reference: r.reference,
      email: "ayse@example.com",
    });
    assert.deepEqual(lookup.json.invoice, { available: false, number: null });
    // Alıcı bilgili PDF'in panelden indirilmesi denetim kaydına dışa aktarım olarak yazılır.
    const exports = await store.db.find("admin_audit", { action: "export" });
    assert.ok(
      exports.some(
        (a) =>
          a.details.path ===
          `/api/admin/reservations/${r.reference}/invoice.pdf`,
      ),
    );
  }
  // Canlı: direkt kesilen fatura imzalanınca müşteri e-postasıyla ya da üye oturumuyla indirir.
  const { store, nes, call, download, book, save, record, advance } =
    await fixture(t, { nesEnv: "production" });
  await save("direct");
  const r = await book([1]);
  await store.invoicing.processBatch();
  let rec = await record(r);
  assert.equal(rec.status, "issued");
  assert.equal(rec.signed, false);
  const body = { reference: r.reference, email: "AYSE@example.com" };
  assert.equal(
    (await download("/reservations/invoice.pdf", body)).status,
    404,
    "imzalanmadan müşteri alamaz",
  );
  advance(10 * MINUTE);
  await store.invoicing.pollOpenDocuments();
  rec = await record(r);
  assert.equal(rec.signed, true);
  const pdf = await download("/reservations/invoice.pdf", body, { as: "" });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.text, `%PDF-1.4 ${rec.uuid}`);
  assert.equal(pdf.cache, "private, no-store");
  assert.match(
    pdf.disposition,
    new RegExp(`^attachment; filename="?Fatura-${r.reference}\\.pdf"?$`),
  );
  const [get] = nes.calls.filter((c) => c.route.endsWith("/pdf")).slice(-1);
  assert.equal(get.route, `GET /earchive/v1/invoices/${rec.uuid}/pdf`);
  assert.equal(get.auth, `Bearer ${KEY}`);
  const wrong = await download(
    "/reservations/invoice.pdf",
    { reference: r.reference, email: "baska@example.com" },
    { as: "" },
  );
  assert.equal(wrong.status, 404);
  assert.doesNotMatch(wrong.text, /PDF/);
  const lookup = await call(
    "/reservations/lookup",
    { reference: r.reference, email: "ayse@example.com" },
    { as: "" },
  );
  assert.deepEqual(lookup.json.invoice, {
    available: true,
    number: rec.number,
  });
  assert.doesNotMatch(JSON.stringify(lookup.json), /SECRET/);
  // Üye: oturum sahipliği kanıtlar, e-posta sorulmaz.
  assert.equal(
    (
      await download(
        "/member/reservations/invoice.pdf",
        { reference: r.reference },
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
    { reference: r.reference.toLowerCase() },
    { as: sid },
  );
  assert.equal(memberPdf.status, 200);
  assert.equal(memberPdf.text, `%PDF-1.4 ${rec.uuid}`);
  const memberLookup = await call(
    "/member/reservations/lookup",
    { reference: r.reference },
    { as: sid },
  );
  assert.equal(memberLookup.json.invoice.available, true);
  // NES PDF'i veremezse 502 ve Türkçe mesaj; anahtar sızmaz.
  nes.on(`GET /earchive/v1/invoices/${rec.uuid}/pdf`, () =>
    json(500, { message: `Hata ${KEY}` }),
  );
  const failed = await call("/reservations/invoice.pdf", body, { as: "" });
  assert.equal(failed.status, 502);
  assert.match(failed.json.message, /NES'ten alınamadı/);
  assert.doesNotMatch(JSON.stringify(failed.json), /SECRET/);
});
