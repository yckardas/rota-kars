// Aralık 2026 müşteri talepleri: konaklamalı turda oda dağılımı (tek kişilik fark,
// üç kişilik indirim), çocuk fiyatı ve panelden rezervasyona yolcu ekleme.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openStore } from "../server/store.mjs";
import { defaultRooms, priceParty } from "../server/stay.mjs";
import { preInfoText, legalDataFromReservation } from "../server/legal.mjs";
import { tours } from "../server/catalog.mjs";

async function setup(t) {
  const now = Date.parse("2026-10-17T06:00:00Z");
  const s = await openStore(":memory:", { clock: () => now, env: {} });
  t.after(() => s.db.close());
  return { s };
}
const departure = (s, extra = {}) =>
  s.departures.save({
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
    ...extra,
  });
async function booking(s, d, seats, extra = {}) {
  const h = await s.hold(d.id, seats);
  return s.reserve({
    holdToken: h.token,
    name: "Ayşe Yılmaz",
    email: "ayse@example.com",
    phone: "05551112233",
    passengers: seats.map((n) => "Yolcu " + n),
    paymentMode: "deposit",
    ...extra,
  });
}
const stay = {
  rooms: { enabled: true, single: 40000, triple: 10000 },
  childPrice: {
    enabled: true,
    maxAge: 11,
    infantMaxAge: 2,
    mode: "percent",
    value: 50,
  },
};

test("ayar kapalıyken fiyat koltuk × sefer fiyatıdır", () => {
  assert.deepEqual(priceParty({}, 100000, 3, { childCount: 1 }), {
    subtotal: 300000,
    party: null,
  });
});

test("varsayılan oda dağılımı: tek kişi tek, çift sayı çift, tek sayıda bir üç kişilik oda", () => {
  assert.deepEqual(defaultRooms(1), { single: 1, double: 0, triple: 0 });
  assert.deepEqual(defaultRooms(4), { single: 0, double: 2, triple: 0 });
  assert.deepEqual(defaultRooms(5), { single: 0, double: 1, triple: 1 });
});

test("tek kişilik fark, üç kişilik indirim ve çocuk fiyatı hesaplanır", () => {
  // Tek yolcu: otomatik tek kişilik oda.
  assert.equal(priceParty(stay, 100000, 1).subtotal, 140000);
  // 3 kişi (1 çocuk), bir çift + bir tek oda: 2×1000 + 500 + 400.
  const p = priceParty(stay, 100000, 3, {
    rooms: { single: 1, double: 1, triple: 0 },
    childCount: 1,
  });
  assert.equal(p.subtotal, 200000 + 50000 + 40000);
  assert.equal(p.party.childUnit, 50000);
  assert.deepEqual(
    p.party.lines.map((l) => l.key),
    ["adult", "child", "single"],
  );
  // Üç kişilik oda: kişi başı 100 TL indirim.
  assert.equal(
    priceParty(stay, 100000, 3, { rooms: { single: 0, double: 0, triple: 1 } })
      .subtotal,
    270000,
  );
  // Sabit çocuk fiyatı tur fiyatını aşmaz.
  const fixed = {
    childPrice: { ...stay.childPrice, mode: "fixed", value: 150000 },
  };
  assert.equal(
    priceParty(fixed, 100000, 2, { childCount: 1 }).subtotal,
    200000,
  );
});

test("oda dağılımı yolcu sayısıyla eşleşmeli, en az bir yetişkin olmalı", () => {
  assert.throws(
    () =>
      priceParty(stay, 100000, 3, {
        rooms: { single: 0, double: 1, triple: 0 },
      }),
    /Oda dağılımı yolcu sayısıyla eşleşmiyor/,
  );
  assert.throws(
    () => priceParty(stay, 100000, 2, { childCount: 2 }),
    /en az bir yetişkin/,
  );
});

test("rezervasyon oda ve çocuk dökümüyle kaydedilir; ön bilgilendirmede satırlar yazar", async (t) => {
  const { s } = await setup(t);
  await s.content.saveTour("ani-cildir", stay);
  const d = await departure(s);
  const r = await booking(s, d, [1, 2, 3], {
    party: { rooms: { single: 1, double: 1, triple: 0 }, childCount: 1 },
  });
  assert.equal(r.subtotal, 290000);
  assert.equal(r.total, 290000);
  assert.equal(r.deposit, 87000);
  assert.deepEqual(r.party.rooms, { single: 1, double: 1, triple: 0 });
  const text = preInfoText(
    legalDataFromReservation(
      r,
      tours.find((x) => x.id === "ani-cildir"),
      { depositPercent: 30 },
    ),
  );
  assert.match(text, /Tek kişilik oda farkı × 1: 400,00/);
  assert.match(text, /Oda dağılımı: 1 çift, 1 tek kişilik oda/);
});

test("başka sefere taşımada oda/çocuk dökümü yeni fiyatla yeniden hesaplanır", async (t) => {
  const { s } = await setup(t);
  await s.content.saveTour("ani-cildir", stay);
  const d = await departure(s),
    d2 = await departure(s, { date: "2026-10-26", price: 120000 });
  const r = await booking(s, d, [1]);
  assert.equal(r.total, 140000, "tek yolcu tek kişilik oda farkı öder");
  const moved = await s.workflow.move(r.reference, {
    departureId: d2.id,
    seats: [2],
  });
  assert.equal(moved.total, 160000);
  assert.equal(moved.party.unit, 120000);
});

test("panelden yolcu eklenir: koltuk kilitlenir, tek kişilik fark düşer, bedel ve kapora güncellenir", async (t) => {
  const { s } = await setup(t);
  await s.content.saveTour("ani-cildir", stay);
  const d = await departure(s);
  const r = await booking(s, d, [1]);
  assert.equal(r.total, 140000);
  const q = await s.workflow.additionQuote(r.reference, { seats: [2] });
  // 2 kişi çift odada: 2000 TL; önceki 1400 TL → fark 600 TL.
  assert.equal(q.extra, 60000);
  assert.equal(q.total, 200000);
  const after = await s.workflow.addPassengers(r.reference, {
    seats: [2],
    passengers: ["Mehmet Yılmaz"],
  });
  assert.deepEqual(after.seats, [1, 2]);
  assert.deepEqual(after.passengers, ["Yolcu 1", "Mehmet Yılmaz"]);
  assert.equal(after.total, 200000);
  assert.equal(after.deposit, 60000);
  assert.deepEqual(after.party.rooms, { single: 0, double: 1, triple: 0 });
  const seats = (await s.availability(d.id)).seats;
  assert.equal(seats.find((x) => x.number === 2).status, "occupied");
  const mail = (await s.db.find("notification_outbox", {})).find(
    (m) => m.kind === "passengers_added",
  );
  assert.match(mail.body, /Eklenen yolcu: Mehmet Yılmaz \(koltuk 2\)/);
  const audit = await s.db.find("reservation_audit", {
    event: "passengers_added",
  });
  assert.equal(audit.length, 1);
});

test("ayarsız turda yolcu ekleme seferin güncel fiyatıyla; kupon indirimi aynen kalır", async (t) => {
  const { s } = await setup(t);
  const d = await departure(s);
  const r = await booking(s, d, [1, 2]);
  await s.db.update(
    "reservations",
    { _id: r.id },
    { discount_amount: 20000, total: r.total - 20000 },
  );
  const after = await s.workflow.addPassengers(r.reference, {
    seats: [3],
    passengers: ["Can Demir"],
  });
  assert.equal(after.subtotal, 300000);
  assert.equal(after.total, 280000);
});

test("dolu koltuğa, aynı koltuğa veya iptal kayda yolcu eklenmez", async (t) => {
  const { s } = await setup(t);
  const d = await departure(s);
  const r = await booking(s, d, [1]);
  await booking(s, d, [5], { email: "baska@example.com" });
  await assert.rejects(
    s.workflow.addPassengers(r.reference, { seats: [5], passengers: ["X Y"] }),
    /Koltuk 5 dolu/,
  );
  await assert.rejects(
    s.workflow.addPassengers(r.reference, { seats: [1], passengers: ["X Y"] }),
    /zaten bu rezervasyonda/,
  );
  await assert.rejects(
    s.workflow.addPassengers(r.reference, {
      seats: [3, 4],
      passengers: ["X Y"],
    }),
    /yolcu adı/,
  );
  await s.workflow.cancel(r.reference, {});
  await assert.rejects(
    s.workflow.addPassengers(r.reference, { seats: [3], passengers: ["X Y"] }),
    /yolcu eklenemez/,
  );
});
