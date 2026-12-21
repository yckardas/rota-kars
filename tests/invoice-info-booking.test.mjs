// Rezervasyonda fatura bilgisi: her açılış yolunda (site, panel, online transfer, özel iş)
// şirket bilgisi alınır, veritabanında şifreli saklanır, panelde açık okunur; müşteriye yalnız
// tür ve unvan döner. Fatura NES'e yüklenmeye başladıysa panelden değişmez.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../server/store.mjs";
import { createApp } from "../server/app.mjs";

const HOUR = 3600000;
const NOW = Date.parse("2026-10-17T06:00:00Z");
const OWNER = {
  email: "sahip@rotakars.test",
  name: "Sahip",
  password: "sahip-parolasi-2026",
};
const COMPANY = {
  type: "company",
  title: "Kars Gıda Ticaret Ltd. Şti.",
  taxNo: "123 456-7808",
  taxOffice: "Kars",
  address: "Faikbey Cad. No 5",
  district: "Merkez",
  city: "Kars",
};
const consents = {
  preInfo: true,
  contract: true,
  cancellation: true,
  privacy: true,
};
const LOCK = "Fatura kesildi; bilgi değişikliği NES Portal'dan elle yapılır.";

async function fixture(t) {
  const env = {
      ADMIN_PASSWORD: "ilk-kurulum-parolasi",
      SITE_URL: "https://rotakarsturizm.com",
      PAYMENT_PROVIDER: "test",
      AGENCY_EMAIL: "ekip@rotakars.test",
    },
    store = await openStore(":memory:", { clock: () => NOW, env }),
    server = createApp(store, { env }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await store.db.close();
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = "";
  const call = async (path, body, method) => {
    const r = await fetch(base + path, {
      method: method || (body ? "POST" : "GET"),
      body: body ? JSON.stringify(body) : undefined,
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
  cookie = (await call("/admin/users", { ...OWNER, role: "owner" })).cookie;
  const departure = await store.departures.save({
    tourId: "ani-cildir",
    date: "2026-10-25",
    startTime: "12:30",
    pickup: "Kars Garı",
    guideName: "Rehber",
    guidePhone: "05550000000",
    price: 100000,
    vehicleModel: "vip-minibus",
    passengerSeats: 9,
    active: true,
  });
  const stored = (r) => store.db.one("reservations", { _id: r.id });
  const web = async (seat, extra = {}) => {
    const h = await store.hold(departure.id, [seat]);
    return call("/reservations", {
      holdToken: h.token,
      name: "Ayşe Yılmaz",
      email: "ayse@example.com",
      phone: "05551112233",
      passengers: ["Ayşe Yılmaz"],
      passengerDetails: [
        { nationality: "TR", idNumber: "10000000146", gender: "K" },
      ],
      paymentMode: "deposit",
      consents,
      ...extra,
    });
  };
  return { store, call, departure, web, stored };
}

test("site rezervasyonu şirket bilgisiyle açılır, veritabanında şifreli, panelde açık okunur", async (t) => {
  const { store, call, web, stored } = await fixture(t);
  const res = await web(1, { invoiceInfo: COMPANY });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  // Müşteriye yalnız tür ve unvan döner.
  assert.deepEqual(res.json.invoice_info, {
    type: "company",
    title: COMPANY.title,
  });
  assert.doesNotMatch(JSON.stringify(res.json), /1234567808|Faikbey/);
  // Veritabanında şifreli metin; vergi no ve adres düz yazı olarak yok.
  const raw = await stored(res.json);
  assert.equal(typeof raw.invoice_info, "string");
  assert.doesNotMatch(
    JSON.stringify(raw.invoice_info),
    /1234567808|Faikbey|Kars Gıda/,
  );
  // Panel: açık ve temizlenmiş vergi no.
  const parsed = await store.workflow.get(res.json.reference);
  assert.equal(parsed.invoice_info.taxNo, "1234567808");
  assert.equal(parsed.invoice_info.address, COMPANY.address);
  // Müşteri sorgusu da yalnız tür ve unvan döndürür.
  const lookup = await call("/reservations/lookup", {
    reference: res.json.reference,
    email: "ayse@example.com",
  });
  assert.equal(lookup.status, 200, JSON.stringify(lookup.json));
  assert.deepEqual(lookup.json.invoice_info, {
    type: "company",
    title: COMPANY.title,
  });
  assert.doesNotMatch(JSON.stringify(lookup.json), /1234567808|Faikbey/);
  // Panelde (admin uç noktası) tam bilgi okunur.
  const list = await call("/admin/reservations");
  assert.equal(list.status, 200);
  assert.equal(
    (list.json.reservations ?? list.json).find(
      (x) => x.reference === res.json.reference,
    ).invoice_info.taxNo,
    "1234567808",
  );
});

test("invoiceInfo gönderilmezse bireysel", async (t) => {
  const { store, web, stored } = await fixture(t);
  const res = await web(2);
  assert.equal(res.status, 201);
  assert.deepEqual(res.json.invoice_info, { type: "individual" });
  assert.equal((await stored(res.json)).invoice_info, null);
  assert.deepEqual(
    (await store.workflow.get(res.json.reference)).invoice_info,
    {
      type: "individual",
    },
  );
});

test("geçersiz VKN 400 ve alan adı", async (t) => {
  const { web, call, departure } = await fixture(t);
  const bad = await web(3, {
    invoiceInfo: { ...COMPANY, taxNo: "1234567809" },
  });
  assert.equal(bad.status, 400);
  assert.match(bad.json.message, /vergi kimlik numarası/);
  const noTitle = await web(4, { invoiceInfo: { ...COMPANY, title: "" } });
  assert.equal(noTitle.status, 400);
  assert.match(noTitle.json.message, /fatura unvanı/);
  const noAddress = await web(5, { invoiceInfo: { ...COMPANY, address: "" } });
  assert.equal(noAddress.status, 400);
  assert.match(noAddress.json.message, /fatura adresi/);
  assert.doesNotMatch(noAddress.json.message, /otel/);
  void call;
  void departure;
});

test("panel rezervasyonu, online transfer ve özel iş invoiceInfo saklar", async (t) => {
  const { store, call, departure } = await fixture(t);
  // Panel rezervasyonu.
  const panel = await call("/admin/reservations", {
    departureId: departure.id,
    seats: [4],
    name: "Telefon Müşteri",
    phone: "05551112233",
    passengers: ["Telefon Müşteri"],
    paymentMode: "deposit",
    invoiceInfo: COMPANY,
  });
  assert.equal(panel.status, 201, JSON.stringify(panel.json));
  assert.equal(panel.json.invoice_info.taxNo, "1234567808");
  assert.equal(
    typeof (await store.db.one("reservations", { _id: panel.json.id }))
      .invoice_info,
    "string",
  );
  // Online transfer.
  const s = (await call("/admin/transfer-service")).json,
    { paymentEnabled, ...settings } = s;
  void paymentEnabled;
  assert.equal(
    (await call("/admin/transfer-service", { ...settings, enabled: true }))
      .status,
    200,
  );
  const at = NOW + 48 * HOUR,
    ymd = new Date(at + 3 * HOUR).toISOString().slice(0, 10),
    hm = new Date(at + 3 * HOUR).toISOString().slice(11, 16);
  const transfer = await call("/transfers/reservations", {
    point: "airport",
    destination: "kars",
    direction: "arrival",
    arrival: { date: ymd, time: hm, flight: "TK2734" },
    pax: 1,
    bags: 1,
    address: "Kars Otel",
    name: "Ayşe Yılmaz",
    email: "ayse@example.com",
    phone: "05551112233",
    notes: "",
    consents,
    invoiceInfo: COMPANY,
  });
  assert.equal(transfer.status, 201, JSON.stringify(transfer.json));
  assert.deepEqual(transfer.json.invoice_info, {
    type: "company",
    title: COMPANY.title,
  });
  assert.equal(
    (await store.workflow.get(transfer.json.reference)).invoice_info.taxNo,
    "1234567808",
  );
  const badTransfer = await call("/transfers/reservations", {
    ...JSON.parse(JSON.stringify({ point: "airport" })),
    invoiceInfo: { ...COMPANY, taxNo: "1" },
  });
  assert.equal(badTransfer.status, 400);
  // Özel iş: açılışta saklanır; düzenlemede gönderilmezse korunur, gönderilirse değişir.
  const job = {
    type: "private_transfer",
    title: "Havalimanı → Ani Ören Yeri",
    startDate: ymd,
    startTime: hm,
    pickup: "Kars Harakani Havalimanı",
    pax: 3,
    amount: 350000,
    paymentMode: "full",
    name: "Ayşe Yılmaz",
    phone: "05551112233",
    invoiceInfo: COMPANY,
  };
  const created = await call("/admin/custom-jobs", job);
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.invoice_info.taxNo, "1234567808");
  const { invoiceInfo: _drop, ...noInfo } = job;
  const kept = await call(`/admin/custom-jobs/${created.json.reference}`, {
    ...noInfo,
    pax: 4,
  });
  assert.equal(kept.status, 200, JSON.stringify(kept.json));
  assert.equal(
    (await store.workflow.get(created.json.reference)).invoice_info.taxNo,
    "1234567808",
  );
  const changed = await call(`/admin/custom-jobs/${created.json.reference}`, {
    ...noInfo,
    pax: 4,
    invoiceInfo: { type: "individual" },
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.json));
  assert.equal(
    (await store.workflow.get(created.json.reference)).invoice_info.type,
    "individual",
  );
});

test("panelden fatura bilgisi düzeltilir; kayıt denetim kaydına düşer", async (t) => {
  const { store, call, web } = await fixture(t);
  const res = await web(5);
  const ref = res.json.reference,
    url = `/admin/reservations/${ref}/invoice-info`;
  const set = await call(url, COMPANY);
  assert.equal(set.status, 200, JSON.stringify(set.json));
  assert.equal(set.json.reservation.invoice_info.taxNo, "1234567808");
  assert.equal(
    (await store.workflow.get(ref)).invoice_info.title,
    COMPANY.title,
  );
  assert.equal(
    (
      await store.db.find("reservation_audit", {
        event: "invoice_info_changed",
      })
    ).length,
    1,
  );
  assert.equal((await call(url, { ...COMPANY, taxNo: "123" })).status, 400);
  const back = await call(url, { type: "individual" });
  assert.equal(back.status, 200);
  assert.equal(
    (await store.db.one("reservations", { _id: res.json.id })).invoice_info,
    null,
  );
  assert.equal(
    (await call("/admin/reservations/RK-YOKTUR/invoice-info", COMPANY)).status,
    404,
  );
});

test("fatura kesildikten sonra invoice-info 409", async (t) => {
  const { store, call, web } = await fixture(t);
  const res = await web(1);
  assert.equal(res.status, 201);
  const id = res.json.id,
    url = `/admin/reservations/${res.json.reference}/invoice-info`,
    key = `${store.invoicing.env ?? "test"}:${id}`;
  const cases = [
    ["draft", {}, 409],
    ["issued", {}, 409],
    ["manual_issued", {}, 409],
    // Gönderiliyor ya da yükleme izi varsa NES'te eski alıcıyla belge olabilir.
    ["sending", {}, 409],
    ["queued", { uploaded_at: NOW }, 409],
    ["failed", { uploaded_at: NOW }, 409],
    // Henüz yüklenmemiş kayıtlar değişebilir.
    ["queued", {}, 200],
    ["manual", {}, 200],
    ["failed", {}, 200],
    // Geçişte bırakılan eski kayıt NES'e gönderilmedi.
    ["superseded", {}, 200],
  ];
  for (const [status, extra, expected] of cases) {
    await store.db.remove("invoices", { _id: key });
    await store.db.insert("invoices", key, {
      reservation_id: id,
      reference: res.json.reference,
      env: store.invoicing.env ?? "test",
      status,
      ...extra,
    });
    assert.deepEqual(
      (await store.invoicing.recordsFor(id)).map((x) => x.status),
      [status],
    );
    await store.db.update("reservations", { _id: id }, { invoice_info: null });
    const out = await call(url, COMPANY);
    assert.equal(
      out.status,
      expected,
      status + JSON.stringify(extra) + JSON.stringify(out.json),
    );
    const saved = (await store.db.one("reservations", { _id: id }))
      .invoice_info;
    if (expected === 409) {
      assert.equal(out.json.message, LOCK);
      assert.equal(saved, null, "kilitli kayıt değişmemeli");
    } else assert.equal(typeof saved, "string");
  }
  // Fatura kaydı hiç yoksa da düzeltilebilir.
  await store.db.remove("invoices", { _id: key });
  assert.equal((await call(url, COMPANY)).status, 200);
});

test("özel iş düzenlemesi fatura kilidine tabidir: değişiklik 409, aynı değer ya da hiç göndermemek 200", async (t) => {
  const { store, call } = await fixture(t);
  const at = NOW + 48 * HOUR,
    date = new Date(at + 3 * HOUR).toISOString().slice(0, 10),
    time = new Date(at + 3 * HOUR).toISOString().slice(11, 16);
  const job = {
    type: "private_transfer",
    title: "Havalimanı → Ani Ören Yeri",
    startDate: date,
    startTime: time,
    pickup: "Kars Harakani Havalimanı",
    pax: 3,
    amount: 350000,
    paymentMode: "full",
    name: "Ayşe Yılmaz",
    phone: "05551112233",
    invoiceInfo: COMPANY,
  };
  const created = await call("/admin/custom-jobs", job);
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const { id, reference } = created.json,
    url = `/admin/custom-jobs/${reference}`,
    key = `${store.invoicing.env ?? "test"}:${id}`;
  await store.db.insert("invoices", key, {
    reservation_id: id,
    reference,
    env: store.invoicing.env ?? "test",
    status: "issued",
  });
  const before = await store.db.one("reservations", { _id: id });
  // Kilitli + farklı bilgi: 409, başka hiçbir alan değişmez.
  const changed = await call(url, {
    ...job,
    pax: 5,
    invoiceInfo: { ...COMPANY, title: "Başka Ticaret A.Ş." },
  });
  assert.equal(changed.status, 409);
  assert.equal(changed.json.message, LOCK);
  const after = await store.db.one("reservations", { _id: id });
  assert.equal(after.pax, 3);
  assert.equal(after.invoice_info, before.invoice_info);
  assert.equal(
    (await store.workflow.get(reference)).invoice_info.title,
    COMPANY.title,
  );
  // Kilitli + bireysele çevirmek de değişikliktir.
  assert.equal(
    (await call(url, { ...job, invoiceInfo: { type: "individual" } })).status,
    409,
  );
  // Kilitli + aynı değer (taxNo biçimi farklı yazılsa da temizlenmiş hâli aynı): 200.
  const same = await call(url, { ...job, pax: 4 });
  assert.equal(same.status, 200, JSON.stringify(same.json));
  assert.equal((await store.db.one("reservations", { _id: id })).pax, 4);
  assert.equal(
    (await store.workflow.get(reference)).invoice_info.taxNo,
    "1234567808",
  );
  // Kilitli + hiç göndermemek: 200.
  const { invoiceInfo: _drop, ...omitted } = job;
  const kept = await call(url, { ...omitted, pax: 2 });
  assert.equal(kept.status, 200, JSON.stringify(kept.json));
  assert.equal(
    (await store.workflow.get(reference)).invoice_info.title,
    COMPANY.title,
  );
});
