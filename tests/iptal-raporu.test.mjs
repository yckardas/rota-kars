import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../server/store.mjs";
import { createApp } from "../server/app.mjs";
import { CANCEL_REASONS, cancellationRows } from "../server/cancellations.mjs";
import { CANCEL_REASONS as CLIENT_REASONS } from "../src/lib/cancellation.ts";

const OWNER = { email: "sahip@example.com", password: "cok-gizli-parola-1" };
async function fixture(t) {
  const env = { ADMIN_PASSWORD: "ilk-kurulum-parolasi", SITE_URL: "https://rotakarsturizm.com", PAYMENT_PROVIDER: "test" };
  let now = Date.UTC(2026, 10, 27, 9);
  const store = await openStore(":memory:", { clock: () => now, env });
  const app = createApp(store, { env, reviewsService: { get: async () => ({ status: "not_configured", reviews: [] }) } });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await store.db.close();
  });
  let cookie = "";
  const call = async (path, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: { "Content-Type": "application/json", "X-Rota-Client": "web", ...(cookie ? { Cookie: cookie } : {}) },
    });
    const set = r.headers.get("set-cookie");
    if (set && ["/admin/login", "/admin/users"].includes(path)) cookie = set.split(";")[0];
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  assert.equal((await call("/admin/login", { password: env.ADMIN_PASSWORD })).status, 200);
  assert.equal((await call("/admin/users", { ...OWNER, name: "Sahip", role: "owner" })).status, 201);
  const create = async (over = {}) => {
    const r = await call("/admin/custom-jobs", {
      type: "private_transfer",
      title: "Havalimanı → Ani",
      startDate: "2026-12-05",
      startTime: "09:00",
      pickup: "Havalimanı",
      destination: "Ani",
      pax: 2,
      amount: 350000,
      paymentMode: "on_tour",
      name: "Ayşe Yılmaz",
      phone: "+90 555 000 00 00",
      email: "ayse@example.com",
      confirm: true,
      ...over,
    });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.reference;
  };
  return { store, call, create, now: () => now, tick: (n) => (now += n) };
}

test("iptal nedenleri panelde ve sunucuda aynı", () => assert.deepEqual(CLIENT_REASONS, CANCEL_REASONS));

test("iptal: neden ve açıklama zorunlu; eksikse kayıt iptal edilmez, müşteriye gitmez", async (t) => {
  const { store, call, create, now } = await fixture(t);
  const ref = await create();
  const cancel = (body) => call(`/admin/reservations/${ref}/cancel`, body);
  for (const [body, message] of [
    [{}, /nedenini seçin/],
    [{ note: "Müşteri aradı" }, /nedenini seçin/],
    [{ reason: "customer_site", note: "Müşteri aradı" }, /nedenini seçin/],
    [{ reason: "price" }, /açıklamasını yazın/],
    [{ reason: "price", note: "   " }, /açıklamasını yazın/],
  ]) {
    const r = await cancel(body);
    assert.equal(r.status, 400);
    assert.match(r.json.message, message);
  }
  assert.equal((await store.workflow.get(ref)).status, "confirmed");
  const ok = await cancel({ reason: "price", note: " Rakip daha ucuz verdi " });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.reservation.cancellation.reason, "price");
  assert.equal(ok.json.reservation.cancellation.note, "Rakip daha ucuz verdi");
  assert.equal(ok.json.reservation.cancellation.at, now());
  assert.equal(ok.json.reservation.cancellation.by.name, "Sahip");
  // Müşteri yanıtı ve e-postası.
  const mine = await call("/reservations/lookup", { reference: ref, email: "ayse@example.com" });
  assert.equal(mine.status, 200);
  assert.equal(mine.json.status, "cancelled");
  assert.doesNotMatch(JSON.stringify(mine.json), /Rakip|"cancellation"/);
  const mails = await store.db.find("notification_outbox", {});
  assert.ok(mails.some((m) => m.kind === "reservation_cancelled"));
  assert.doesNotMatch(JSON.stringify(mails), /Rakip/);
  // KVKK silmede açıklama gider, neden kalır.
  await store.privacy.eraseByEmail("ayse@example.com");
  const anon = await store.db.one("reservations", { reference: ref });
  assert.equal(anon.cancellation.reason, "price");
  assert.doesNotMatch(anon.cancellation.note, /Rakip/);
});

test("iptal raporu: kaçan ciro, kalan tahsilat, dış firmaya ödenmiş; mükerrer kayıt ciro sayılmaz", async (t) => {
  const { store, call, create, tick } = await fixture(t);
  const a = await create({
    externalCost: 200000,
    externalCompany: "Kars VIP",
    payment: { amount: 100000, method: "cash" },
  });
  const pay = (paid) => call(`/admin/custom-jobs/${a}/external-payment`, { paid });
  assert.equal((await pay(true)).status, 200);
  const dup = await create({ name: "İkinci Kayıt" }),
    old = await create({ name: "Eski İptal" });
  await create({ name: "Süren İş" });
  await store.workflow.cancel(old);
  // Kuraldan önceki iptal: kayıtta iptal alanı yok, zaman denetim satırından gelir.
  await store.db.update("reservations", { reference: old }, { cancellation: null });
  tick(60000);
  await call(`/admin/reservations/${a}/cancel`, {
    reason: "vehicle_driver",
    note: "Araç arızalandı",
    refund: { amount: 40000, method: "cash" },
  });
  tick(60000);
  await call(`/admin/reservations/${dup}/cancel`, { reason: "duplicate", note: "İki kez açılmış" });

  const rows = (await call("/admin/cancellations")).json;
  assert.deepEqual(rows.map((r) => r.reference), [dup, a, old]);
  const [d, x, o] = rows;
  assert.equal(d.lost, 0);
  assert.equal(x.service, "Özel transfer");
  assert.equal(x.reasonLabel, "Araç / şoför sorunu");
  assert.equal(x.by, "Sahip");
  assert.deepEqual([x.total, x.lost, x.kept, x.refunded, x.externalPaid], [350000, 150000, 60000, 40000, 200000]);
  assert.equal(o.reasonLabel, "Nedeni yazılmamış");
  assert.ok(o.at, "eski iptalin zamanı denetim kaydından gelir");

  // Dış transferler listesinden çıkar; firma parayı geri verdiyse işaret kalkar, yeniden konmaz.
  assert.deepEqual((await call("/admin/external-jobs")).json, []);
  assert.equal((await pay(true)).status, 409);
  assert.equal((await pay(false)).status, 200);
  assert.equal((await call("/admin/cancellations")).json.find((r) => r.reference === a).externalPaid, 0);
});

test("müşterinin siteden iptali açıklama istemez, raporda ayrı neden olur", () => {
  const [row] = cancellationRows({
    reservations: [
      { id: "1", reference: "RK-1", status: "cancelled", total: 100, cancellation: { reason: "customer_site", note: "", at: 5, by: null } },
    ],
    audits: [],
    nameOf: () => "Ani",
    externalCostOf: () => 0,
    externalPaidOf: () => 0,
  });
  assert.equal(row.reasonLabel, "Müşteri siteden iptal etti");
  assert.equal(row.lost, 100);
});
