import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createNesClient,
  NesError,
  nesConfig,
  saleInvoice,
  scrub,
} from "../server/nes.mjs";

const cfg = {
  apiKey: "secret-key-123",
  baseUrl: "https://apitest.nes.com.tr",
  env: "test",
};

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
function client(handler) {
  const calls = [];
  const send = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return { nes: createNesClient(cfg, send), calls };
}
const caught = async (p) => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  assert.fail("expected rejection");
};
const upOpts = { docType: "earsiv", recordId: "RK-1", direct: false };

test("bearer ve multipart alanları: File, IsDirectSend, SourceApp=RotaKars, SourceAppRecordId", async () => {
  const { nes, calls } = client(() =>
    json(200, { uuid: "u-1", documentNumber: "ABC2026000000001" }),
  );
  const out = await nes.upload("<Invoice/>", upOpts);
  assert.deepEqual(out, { uuid: "u-1", number: "ABC2026000000001" });
  const { url, init } = calls[0];
  assert.equal(url, "https://apitest.nes.com.tr/earchive/v1/uploads/document");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, "Bearer secret-key-123");
  assert.ok(init.signal instanceof AbortSignal);
  const form = init.body;
  assert.equal(form.get("SourceApp"), "RotaKars");
  assert.equal(form.get("SourceAppRecordId"), "RK-1");
  assert.equal(form.get("IsDirectSend"), "false");
  assert.equal(form.get("ReceiverAlias"), null);
  const file = form.get("File");
  assert.equal(file.name, "invoice.xml");
  assert.equal(await file.text(), "<Invoice/>");
});

test("boş documentNumber number=null olur; uuid yoksa kalıcı bad_response", async () => {
  const { nes } = client(() => json(200, { uuid: "u-2", documentNumber: "" }));
  assert.deepEqual(await nes.upload("<a/>", { ...upOpts, direct: true }), {
    uuid: "u-2",
    number: null,
  });
  const e = await caught(
    client(() => json(200, {})).nes.upload("<a/>", upOpts),
  );
  assert.equal(e.code, "bad_response");
});

test("efatura yüklemesi efatura yoluna ve alıcı etiketiyle gider", async () => {
  const { nes, calls } = client(() => json(200, { uuid: "u-3" }));
  await nes.upload("<a/>", {
    docType: "efatura",
    recordId: "RK-2",
    direct: true,
    receiverAlias: "urn:mail:defaultpk@firma.com.tr",
    senderAlias: "urn:mail:defaultgb@rotakars.com",
  });
  assert.equal(
    calls[0].url,
    "https://apitest.nes.com.tr/einvoice/v1/uploads/document",
  );
  const form = calls[0].init.body;
  assert.equal(form.get("ReceiverAlias"), "urn:mail:defaultpk@firma.com.tr");
  assert.equal(form.get("SenderAlias"), "urn:mail:defaultgb@rotakars.com");
  assert.equal(form.get("IsDirectSend"), "true");
  assert.equal(form.get("SourceApp"), "RotaKars");
});

test("408/409/429/5xx geçici; 400/401/403/404/422 kalıcı", async () => {
  let e = await caught(
    client(() =>
      json(422, {
        message: "HATALI ISTEK",
        errors: [{ code: "E42", description: "VKN gecersiz" }],
      }),
    ).nes.upload("x", upOpts),
  );
  assert.ok(e instanceof NesError);
  assert.equal(e.permanent, true);
  assert.equal(e.status, 422);
  assert.equal(e.code, "E42");
  assert.match(e.message, /^NES HTTP 422: VKN gecersiz/);

  e = await caught(
    client(() =>
      json(400, {
        message: "GECERSIZ ISTEK",
        invalidFields: [{ field: "File", description: "Dosya bos" }],
      }),
    ).nes.pdf("u", "earsiv"),
  );
  assert.equal(e.permanent, true);
  assert.match(e.message, /Dosya bos/);

  e = await caught(
    client(() =>
      json(500, {
        Message: "x",
        Errors: [{ Code: "P1", Description: "Pascal hata" }],
      }),
    ).nes.pdf("u", "earsiv"),
  );
  assert.equal(e.permanent, false);
  assert.equal(e.code, "P1");
  assert.match(e.message, /Pascal hata/);

  e = await caught(
    client(() => new Response("bad gateway", { status: 503 })).nes.pdf(
      "u",
      "earsiv",
    ),
  );
  assert.equal(e.permanent, false);
  assert.equal(e.code, "http_503");

  for (const status of [408, 409, 429, 500, 502]) {
    e = await caught(client(() => json(status, {})).nes.pdf("u", "earsiv"));
    assert.equal(e.permanent, false, String(status));
  }
  for (const status of [400, 401, 403, 404, 422]) {
    e = await caught(client(() => json(status, {})).nes.pdf("u", "earsiv"));
    assert.equal(e.permanent, true, String(status));
  }
});

const page = (data) =>
  json(200, { page: 1, pageSize: 1, totalCount: data.length, data });

test("find earsiv: issued, canceled, draft, missing ve yollar", async () => {
  let n = client((url) =>
    url.includes("/drafts")
      ? page([])
      : page([
          {
            id: "u",
            documentNumber: "A1",
            payableAmount: 123.45,
            isCanceled: false,
            archiveDocumentStatus: "Signed",
          },
        ]),
  );
  assert.deepEqual(await n.nes.find("u", "earsiv"), {
    state: "issued",
    number: "A1",
    payable: 12345,
  });
  assert.match(n.calls[0].url, /\/earchive\/v1\/invoices\?uuid=u&pageSize=1$/);

  n = client((url) =>
    url.includes("/drafts")
      ? page([])
      : page([
          {
            id: "u",
            documentNumber: "A1",
            payableAmount: 10.1,
            isCanceled: true,
          },
        ]),
  );
  assert.deepEqual(await n.nes.find("u", "earsiv"), {
    state: "canceled",
    number: "A1",
    payable: 1010,
  });

  n = client((url) =>
    url.includes("/drafts")
      ? page([{ id: "u", documentNumber: "", payableAmount: 5 }])
      : page([]),
  );
  assert.deepEqual(await n.nes.find("u", "earsiv"), {
    state: "draft",
    number: null,
    payable: 500,
  });
  assert.match(
    n.calls[1].url,
    /\/earchive\/v1\/invoices\/drafts\?uuid=u&pageSize=1$/,
  );

  n = client(() => page([]));
  assert.deepEqual(await n.nes.find("u", "earsiv"), {
    state: "missing",
    number: null,
    payable: null,
  });
});

test("find yalnız {data: []} için missing der; bozuk yanıt ve uyuşmayan id geçici bad_response", async () => {
  const bodies = [
    new Response("<html>oops</html>", { status: 200 }),
    new Response("", { status: 200 }),
    json(200, { items: [] }),
    json(200, { data: "x" }),
    json(200, {
      data: [{ id: "other", documentNumber: "Z", payableAmount: 1 }],
    }),
  ];
  for (const docType of ["earsiv", "efatura"]) {
    for (const body of bodies) {
      const e = await caught(client(() => body.clone()).nes.find("u", docType));
      assert.ok(e instanceof NesError);
      assert.equal(e.code, "bad_response");
      assert.equal(e.permanent, false);
    }
  }
  const ok = client(() =>
    json(200, {
      data: [
        {
          id: "U",
          documentNumber: "A",
          payableAmount: 1,
          archiveDocumentStatus: "Signed",
        },
      ],
    }),
  );
  assert.equal((await ok.nes.find("u", "earsiv")).state, "issued");
});

test("find isCanceled'i her şeyin önünde canceled sayar; Signed issued, Error rejected", async () => {
  const one = (item) =>
    page([
      {
        id: "u",
        documentNumber: "A1",
        payableAmount: 1,
        isCanceled: false,
        ...item,
      },
    ]);
  for (const status of ["Waiting", "WaitingSign", undefined]) {
    const n = client(() => one({ archiveDocumentStatus: status }));
    assert.deepEqual(
      await n.nes.find("u", "earsiv"),
      { state: "pending", number: "A1", payable: 100 },
      String(status),
    );
  }
  let n = client(() =>
    one({
      archiveDocumentStatus: "XmlParseError",
      errorDescription: "Imza hatasi secret-key-123",
    }),
  );
  assert.deepEqual(await n.nes.find("u", "earsiv"), {
    state: "rejected",
    number: "A1",
    payable: 100,
    reason: "XmlParseError: Imza hatasi [redacted]",
  });
  assert.equal(n.calls.length, 1);
  n = client((url) =>
    url.endsWith("/earchive/v1/invoices/u")
      ? json(200, { id: "u", errorDescription: "Sertifika bulunamadi" })
      : one({ archiveDocumentStatus: "Error" }),
  );
  assert.equal(
    (await n.nes.find("u", "earsiv")).reason,
    "Error: Sertifika bulunamadi",
  );
  n = client((url) =>
    url.endsWith("/invoices/u")
      ? json(503, {})
      : one({ archiveDocumentStatus: "XmlFileDoesNotExist" }),
  );
  assert.deepEqual(await n.nes.find("u", "earsiv"), {
    state: "rejected",
    number: "A1",
    payable: 100,
    reason: "XmlFileDoesNotExist",
  });
  n = client(() => one({ archiveDocumentStatus: "Error", isCanceled: true }));
  assert.equal((await n.nes.find("u", "earsiv")).state, "canceled");
});

test("find efatura: giden fatura yolları ve outgoingStatus eşlemesi", async () => {
  const one = (item) =>
    page([{ id: "u", documentNumber: "B1", payableAmount: 2, ...item }]);
  let n = client(() =>
    one({ outgoingStatus: "EnvelopeHasBeenTransferredToReceiverSuccessfully" }),
  );
  assert.deepEqual(await n.nes.find("u", "efatura"), {
    state: "issued",
    number: "B1",
    payable: 200,
  });
  assert.match(
    n.calls[0].url,
    /^https:\/\/apitest\.nes\.com\.tr\/einvoice\/v1\/outgoing\/invoices\?uuid=u&pageSize=1$/,
  );
  n = client(() => one({ outgoingStatus: "WaitingToBeSend" }));
  assert.equal((await n.nes.find("u", "efatura")).state, "pending");
  n = client(() =>
    one({
      outgoingStatus: "ErrorHasBeenDetectedInEnvelopeByGib",
      errorDescription: "Zarf hatasi",
    }),
  );
  assert.deepEqual(await n.nes.find("u", "efatura"), {
    state: "rejected",
    number: "B1",
    payable: 200,
    reason: "ErrorHasBeenDetectedInEnvelopeByGib: Zarf hatasi",
  });
  n = client((url) => (url.includes("/drafts") ? one({}) : page([])));
  assert.equal((await n.nes.find("u", "efatura")).state, "draft");
  assert.match(
    n.calls[1].url,
    /\/einvoice\/v1\/outgoing\/invoices\/drafts\?uuid=u&pageSize=1$/,
  );
  n = client(() => page([]));
  assert.equal((await n.nes.find("u", "efatura")).state, "missing");
});

test("pdf baytları döner; yol türe göre", async () => {
  let n = client(() => new Response(Buffer.from("%PDF-1.4"), { status: 200 }));
  assert.equal((await n.nes.pdf("abc", "earsiv")).toString(), "%PDF-1.4");
  assert.match(n.calls[0].url, /\/earchive\/v1\/invoices\/abc\/pdf$/);
  n = client(() => new Response(Buffer.from("%PDF-1.4"), { status: 200 }));
  await n.nes.pdf("abc", "efatura");
  assert.match(n.calls[0].url, /\/einvoice\/v1\/outgoing\/invoices\/abc\/pdf$/);
});

test("eInvoiceAlias 404'te null, 200'de etiket", async () => {
  let n = client(() =>
    json(200, {
      identifier: "1234567890",
      aliases: [
        { alias: "urn:mail:defaultpk@firma.com.tr", type: "Pk" },
        { alias: "urn:mail:second@firma.com.tr", type: "Pk" },
      ],
    }),
  );
  assert.equal(
    await n.nes.eInvoiceAlias("1234567890"),
    "urn:mail:defaultpk@firma.com.tr",
  );
  assert.match(n.calls[0].url, /\/einvoice\/v1\/users\/1234567890\/Pk$/);
  n = client(() => json(404, {}));
  assert.equal(await n.nes.eInvoiceAlias("1234567890"), null);
  const e = await caught(
    client(() => json(500, {})).nes.eInvoiceAlias("1234567890"),
  );
  assert.equal(e.permanent, false);
  const bad = await caught(
    client(() => json(200, { aliases: [] })).nes.eInvoiceAlias("1234567890"),
  );
  assert.equal(bad.code, "bad_response");
});

test("eInvoiceAlias Gb ile gönderici etiketini sorar", async () => {
  const n = client(() =>
    json(200, {
      identifier: "7351872966",
      aliases: [{ alias: "urn:mail:defaultgb@rotakars.example", type: "Gb" }],
    }),
  );
  assert.equal(
    await n.nes.eInvoiceAlias("7351872966", "Gb"),
    "urn:mail:defaultgb@rotakars.example",
  );
  assert.match(n.calls[0].url, /\/einvoice\/v1\/users\/7351872966\/Gb$/);
});

test("sendEmail uuids ve emailAdresses gövdesiyle POST eder", async () => {
  const { nes, calls } = client(() => new Response("", { status: 200 }));
  assert.equal(await nes.sendEmail("u-1", ["a@b.com"]), undefined);
  assert.equal(
    calls[0].url,
    "https://apitest.nes.com.tr/earchive/v1/invoices/email/send",
  );
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    uuids: ["u-1"],
    emailAdresses: ["a@b.com"],
  });
  const e = await caught(
    client(() => json(400, {})).nes.sendEmail("u", ["a@b.com"]),
  );
  assert.equal(e.permanent, true);
});

test("identity ve credits", async () => {
  let c = client(() =>
    json(200, [{ id: "i", schemeId: "VKN", value: "1234567890" }]),
  );
  assert.deepEqual(await c.nes.identity(), { id: "1234567890", scheme: "VKN" });
  assert.match(c.calls[0].url, /\/general\/v1\/management\/identifications$/);
  c = client(() => json(200, [{ value: "12345678901" }]));
  assert.deepEqual(await c.nes.identity(), {
    id: "12345678901",
    scheme: "TCKN",
  });
  c = client(() => json(200, []));
  const none = await caught(c.nes.identity());
  assert.equal(none.permanent, true);
  assert.equal(none.code, "no_identity");
  for (const body of [
    new Response("<html>busy</html>", { status: 200 }),
    json(200, { value: "1234567890" }),
  ]) {
    const e = await caught(client(() => body).nes.identity());
    assert.equal(e.code, "bad_response");
    assert.equal(e.permanent, false);
  }
  c = client(() => json(200, { totalDefinedCount: 100, totalUsedCount: 7 }));
  assert.deepEqual(await c.nes.credits(), { defined: 100, used: 7 });
  assert.match(c.calls[0].url, /\/general\/v1\/management\/creditsummary$/);
});

test("ağ hatası status 0 geçici; hata mesajlarında anahtar geçmez", async () => {
  const net = await caught(
    client(() => {
      throw new Error(
        "connect failed with Authorization: Bearer secret-key-123",
      );
    }).nes.pdf("u", "earsiv"),
  );
  assert.equal(net.status, 0);
  assert.equal(net.code, "network");
  assert.equal(net.permanent, false);
  assert.equal(net.message, "NES request failed (network or timeout)");

  const echo = () =>
    json(422, {
      message: "Bearer secret-key-123 rejected",
      errors: [{ code: "X", description: "key secret-key-123 bad" }],
    });
  const e = await caught(client(echo).nes.upload("x", upOpts));
  assert.ok(!e.message.includes("secret-key-123"));
  assert.ok(!JSON.stringify(e).includes("secret-key-123"));
  assert.ok(!String(e.stack).includes("secret-key-123"));
  assert.equal(scrub("a secret-key-123 b", "secret-key-123"), "a [redacted] b");
  assert.equal(scrub("x".repeat(500), "k").length, 300);
});

test("nesConfig: anahtar yoksa null, NES_ENV=prod hata, varsayılan test", () => {
  assert.equal(nesConfig({}), null);
  assert.equal(nesConfig({ NES_API_KEY: "  " }), null);
  assert.deepEqual(nesConfig({ NES_API_KEY: " k " }), {
    apiKey: "k",
    baseUrl: "https://apitest.nes.com.tr",
    env: "test",
  });
  assert.deepEqual(nesConfig({ NES_API_KEY: "k", NES_ENV: "production" }), {
    apiKey: "k",
    baseUrl: "https://api.nes.com.tr",
    env: "production",
  });
  assert.throws(
    () => nesConfig({ NES_API_KEY: "k", NES_ENV: "prod" }),
    /NES_ENV must be test or production\./,
  );
  assert.throws(
    () => nesConfig({ NES_ENV: "prod" }),
    /NES_ENV must be test or production\./,
  );
});

test("şematron reddinde NES'in detail ve data alanları hata metnine girer, anahtar geçmez", async () => {
  const { nes } = client(() =>
    json(422, {
      message: "HATALI ISTEK",
      errors: [
        {
          code: "1000",
          description: "SCHEMATRON_CHECK_RESULT_HAS_FAILED",
          detail: "ŞEMATRON KONTROL SONUCU HATALI",
          data: ["gonderiBilgileri zorunludur", "secret-key-123"],
        },
      ],
    }),
  );
  const e = await caught(nes.upload("<a/>", upOpts));
  assert.ok(e instanceof NesError);
  assert.equal(e.code, "1000");
  assert.equal(e.permanent, true);
  assert.match(e.message, /SCHEMATRON_CHECK_RESULT_HAS_FAILED/);
  assert.match(e.message, /ŞEMATRON KONTROL SONUCU HATALI/);
  assert.match(e.message, /gonderiBilgileri zorunludur/);
  assert.doesNotMatch(e.message, /secret-key-123/);
  assert.ok(e.message.length <= 300);
});

test("defaultSeries: etkin ve varsayılan seriyi türüne göre döner; yoksa null; okunamazsa geçici hata", async () => {
  const series = (list) => client(() => json(200, list));
  const row = (serie, isDefault, activeStatus = "Active") => ({
    id: "x",
    createdAt: "2026-12-19T00:00:00+03:00",
    activeStatus,
    serie,
    isDefault,
    isPortal: true,
    counters: [],
  });
  const a = series([
    row("ABC", false),
    row("RKT", true),
    row("OLD", true, "Passive"),
  ]);
  assert.equal(await a.nes.defaultSeries("earsiv"), "RKT");
  assert.equal(
    a.calls[0].url,
    "https://apitest.nes.com.tr/earchive/v1/definitions/series?status=Active",
  );
  const e = series([row("EFT", true)]);
  assert.equal(await e.nes.defaultSeries("efatura"), "EFT");
  assert.equal(
    e.calls[0].url,
    "https://apitest.nes.com.tr/einvoice/v1/definitions/series?status=Active",
  );
  assert.equal(
    await series([row("ABC", false)]).nes.defaultSeries("earsiv"),
    null,
  );
  const bad = await caught(series({ nope: 1 }).nes.defaultSeries("earsiv"));
  assert.equal(bad.code, "bad_response");
  assert.equal(bad.permanent, false);
  const denied = client(() => json(403, { message: "Forbidden" }));
  const e403 = await caught(denied.nes.defaultSeries("earsiv"));
  assert.equal(e403.status, 403);
  assert.equal(e403.permanent, true);
});

test("listInvoices: e-Arşiv listesi NES şemasındaki parametrelerle; öğeler kuruş ve alıcı adıyla döner", async () => {
  const party = (o) => ({
    partyIdentification: "",
    partyName: "",
    firstName: "",
    familyName: "",
    ...o,
  });
  const { nes, calls } = client(() =>
    json(200, {
      page: 2,
      pageSize: 100,
      totalCount: 250,
      data: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          createdAt: "2026-10-18T09:00:00+03:00",
          issueDate: "2026-10-18T00:00:00",
          documentNumber: "RKA2026000000007",
          payableAmount: 1234.56,
          isCanceled: false,
          archiveDocumentStatus: "Signed",
          invoiceTypeCode: "SATIS",
          documentCurrencyCode: "TRY",
          accountingCustomerParty: party({
            partyIdentification: "9876543209",
            partyName: "Kuzey Turizm A.Ş.",
          }),
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          createdAt: "2026-10-19T09:00:00+03:00",
          issueDate: "2026-10-19T00:00:00",
          documentNumber: "RKA2026000000008",
          payableAmount: 500,
          isCanceled: true,
          accountingCustomerParty: party({
            partyIdentification: "11111111111",
            firstName: "Ayşe",
            familyName: "Yılmaz",
          }),
        },
      ],
    }),
  );
  const out = await nes.listInvoices("earsiv", {
    startDate: "2026-10-01",
    endDate: "2026-10-31",
    page: 2,
    pageSize: 100,
    query: "RK-ABC123",
  });
  const url = new URL(calls[0].url);
  assert.equal(
    url.origin + url.pathname,
    "https://apitest.nes.com.tr/earchive/v1/invoices",
  );
  assert.equal(calls[0].init.headers.Authorization, "Bearer secret-key-123");
  assert.equal(url.searchParams.get("page"), "2");
  assert.equal(url.searchParams.get("pageSize"), "100");
  assert.equal(url.searchParams.get("startDate"), "2026-10-01");
  assert.equal(url.searchParams.get("endDate"), "2026-10-31");
  assert.equal(url.searchParams.get("query"), "RK-ABC123");
  assert.equal(url.searchParams.get("includeCanceledDocuments"), "false");
  assert.ok(url.searchParams.get("sort"), "sort NES'te zorunlu");
  assert.deepEqual(out, {
    page: 2,
    pages: 3,
    items: [
      {
        uuid: "11111111-1111-4111-8111-111111111111",
        number: "RKA2026000000007",
        issueDate: "2026-10-18T00:00:00",
        createdAt: "2026-10-18T09:00:00+03:00",
        payable: 123456,
        buyerName: "Kuzey Turizm A.Ş.",
        buyerId: "9876543209",
        canceled: false,
        state: "issued",
        typeCode: "SATIS",
        currency: "TRY",
      },
      {
        uuid: "22222222-2222-4222-8222-222222222222",
        number: "RKA2026000000008",
        issueDate: "2026-10-19T00:00:00",
        createdAt: "2026-10-19T09:00:00+03:00",
        payable: 50000,
        buyerName: "Ayşe Yılmaz",
        buyerId: "11111111111",
        canceled: true,
        state: "canceled",
        typeCode: null,
        currency: null,
      },
    ],
  });
});

test("listInvoices: e-Fatura giden listesi; boş sayfa; okunamayan yanıt geçici bad_response, anahtar sızmaz", async () => {
  const e = client(() =>
    json(200, { page: 1, pageSize: 100, totalCount: 0, data: [] }),
  );
  assert.deepEqual(
    await e.nes.listInvoices("efatura", { page: 1, pageSize: 100 }),
    { items: [], page: 1, pages: 1 },
  );
  const url = new URL(e.calls[0].url);
  assert.equal(url.pathname, "/einvoice/v1/outgoing/invoices");
  assert.equal(url.searchParams.get("query"), null);
  assert.equal(url.searchParams.get("startDate"), null);
  for (const body of [{}, { data: "x" }, [1, 2]]) {
    const bad = await caught(
      client(() => json(200, body)).nes.listInvoices("earsiv", {
        page: 1,
        pageSize: 100,
      }),
    );
    assert.ok(bad instanceof NesError);
    assert.equal(bad.code, "bad_response");
    assert.equal(bad.permanent, false);
  }
  const broken = await caught(
    client(() => new Response("<html>", { status: 200 })).nes.listInvoices(
      "earsiv",
      { page: 1, pageSize: 100 },
    ),
  );
  assert.equal(broken.code, "bad_response");
  const denied = await caught(
    client(() =>
      json(401, { message: "invalid key secret-key-123" }),
    ).nes.listInvoices("earsiv", { page: 1, pageSize: 100 }),
  );
  assert.equal(denied.status, 401);
  assert.ok(!denied.message.includes("secret-key-123"));
});

test("listInvoices durumu find() gibi eşler; saleInvoice yalnız kesilmiş ya da süreçteki TRY satış faturasını kabul eder; uuid ile arama iptalleri de getirir", async () => {
  const doc = (id, extra) => ({
    id,
    issueDate: "2026-10-18T00:00:00",
    documentNumber: "N" + id,
    payableAmount: 10,
    accountingCustomerParty: {
      partyIdentification: "1",
      partyName: "A",
      firstName: "",
      familyName: "",
    },
    ...extra,
  });
  const states = async (docType, data) =>
    (
      await client(() =>
        json(200, { page: 1, pageSize: 100, totalCount: data.length, data }),
      ).nes.listInvoices(docType, { page: 1, pageSize: 100 })
    ).items.map((x) => [x.uuid, x.state]);
  assert.deepEqual(
    await states("earsiv", [
      doc("a1", { archiveDocumentStatus: "Signed" }),
      doc("a2", { archiveDocumentStatus: "WaitingSign" }),
      doc("a3", { archiveDocumentStatus: "Error" }),
      doc("a4", { archiveDocumentStatus: "XmlParseError" }),
      doc("a5", { archiveDocumentStatus: "Signed", isCanceled: true }),
    ]),
    [
      ["a1", "issued"],
      ["a2", "pending"],
      ["a3", "failed"],
      ["a4", "failed"],
      ["a5", "canceled"],
    ],
  );
  const delivered = "EnvelopeHasBeenTransferredToReceiverSuccessfully";
  assert.deepEqual(
    await states("efatura", [
      doc("e1", { outgoingStatus: delivered, recordStatus: "Succeed" }),
      doc("e2", { outgoingStatus: "WaitingToBeSend" }),
      doc("e3", { outgoingStatus: "ErrorHasBeenDetectedInEnvelopeByGib" }),
      doc("e4", { outgoingStatus: "Waiting", recordStatus: "Error" }),
      doc("e5", { outgoingStatus: delivered, documentAnswer: "Rejected" }),
      doc("e6", { outgoingStatus: delivered, documentAnswer: "Accepted" }),
      // GİB zarfı alıcıya iletemedi: liste için kesin hata (find() değişmez).
      doc("e7", {
        outgoingStatus: "EnvelopeCouldNotTransferredToReceiverByGib",
      }),
    ]),
    [
      ["e1", "issued"],
      ["e2", "pending"],
      ["e3", "failed"],
      ["e4", "failed"],
      ["e5", "rejected"],
      ["e6", "issued"],
      ["e7", "failed"],
    ],
  );
  const item = (extra) => ({
    state: "issued",
    typeCode: "SATIS",
    currency: "TRY",
    canceled: false,
    ...extra,
  });
  assert.equal(saleInvoice(item()), true);
  assert.equal(saleInvoice(item({ state: "pending" })), true);
  assert.equal(saleInvoice(item({ typeCode: null, currency: null })), true);
  for (const bad of [
    { state: "failed" },
    { state: "rejected" },
    { state: "canceled" },
    { canceled: true },
    { typeCode: "IADE" },
    { typeCode: "TEVKIFATIADE" },
    { typeCode: "YTBIADE" },
    { currency: "USD" },
  ])
    assert.equal(saleInvoice(item(bad)), false, JSON.stringify(bad));
  const { nes, calls } = client(() =>
    json(200, { page: 1, pageSize: 1, totalCount: 0, data: [] }),
  );
  await nes.listInvoices("earsiv", {
    uuid: "11111111-1111-4111-8111-111111111111",
    includeCanceled: true,
    page: 1,
    pageSize: 1,
  });
  const url = new URL(calls[0].url);
  assert.equal(
    url.searchParams.get("uuid"),
    "11111111-1111-4111-8111-111111111111",
  );
  assert.equal(url.searchParams.get("includeCanceledDocuments"), "true");
});

test("listInvoices istek dışından gelen sinyalle iptal edilebilir", async () => {
  const { nes } = client(
    (_url, init) =>
      new Promise((_res, rej) =>
        init.signal.addEventListener("abort", () => rej(new Error("abort"))),
      ),
  );
  const ctrl = new AbortController();
  const pending = nes.listInvoices("earsiv", {
    page: 1,
    pageSize: 100,
    signal: ctrl.signal,
  });
  ctrl.abort();
  const e = await caught(pending);
  assert.ok(e instanceof NesError);
  assert.equal(e.code, "network");
});
