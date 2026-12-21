import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { openStore } from "../server/store.mjs";
import { createApp } from "../server/app.mjs";
import { buildXlsx, sheetNames } from "../server/xlsx.mjs";

// .xlsx (ZIP) okuyucu: merkez dizinden dosyaları açar.
function unzip(buf) {
  const files = {};
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, "ZIP sonu bulunur");
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const size = buf.readUInt32LE(p + 20),
      nameLen = buf.readUInt16LE(p + 28),
      extra = buf.readUInt16LE(p + 30),
      comment = buf.readUInt16LE(p + 32),
      local = buf.readUInt32LE(p + 42),
      name = buf.subarray(p + 46, p + 46 + nameLen).toString();
    const start =
      local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    files[name] = inflateRawSync(buf.subarray(start, start + size)).toString();
    p += 46 + nameLen + extra + comment;
  }
  return files;
}
const sheetText = (xml) =>
  [
    ...xml.matchAll(/<t xml:space="preserve">([^<]*)<\/t>|<v>([^<]*)<\/v>/g),
  ].map((m) => m[1] ?? m[2]);

test("xlsx yazıcı: geçerli paket, benzersiz sayfa adları, metin kaçışı", () => {
  assert.deepEqual(
    sheetNames(["Seferler", "seferler", "a/b:c?", "x".repeat(40)]),
    ["Seferler", "seferler~2", "a-b-c-", "x".repeat(31)],
  );
  const files = unzip(
    buildXlsx([
      {
        name: "Liste",
        rows: [
          ["Ad", "Tutar"],
          ['=HYPERLINK("x") <b>&', 12.5],
        ],
        money: [1],
      },
    ]),
  );
  for (const f of [
    "[Content_Types].xml",
    "_rels/.rels",
    "xl/workbook.xml",
    "xl/styles.xml",
    "xl/worksheets/sheet1.xml",
  ])
    assert.ok(files[f], f);
  const sheet = files["xl/worksheets/sheet1.xml"];
  // Formül hücresi yok; metin satır içi dize olarak kaçışlı yazılır, sayı sayı kalır.
  assert.ok(!sheet.includes("<f>"));
  assert.match(
    sheet,
    /t="inlineStr"[^>]*><is><t xml:space="preserve">=HYPERLINK\(&quot;x&quot;\) &lt;b&gt;&amp;<\/t>/,
  );
  assert.match(sheet, /<c r="B2" s="2"><v>12.5<\/v><\/c>/);
  assert.match(sheet, /state="frozen"/);
});

async function app(t) {
  const store = await openStore(":memory:"),
    password = randomBytes(32).toString("hex");
  const server = createApp(store, { env: { ADMIN_PASSWORD: password } }).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await store.db.close();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  let cookie = "";
  const req = (path, body) =>
    fetch(base + "/api" + path, {
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      headers: {
        "Content-Type": "application/json",
        "X-Rota-Client": "web",
        Cookie: cookie,
      },
    });
  return {
    store,
    req,
    async login() {
      cookie = (await req("/admin/login", { password })).headers
        .get("set-cookie")
        .split(";")[0];
    },
    async book(departureId, seats, details, extra = {}) {
      const hold = await (await req("/holds", { departureId, seats })).json();
      return req("/reservations", {
        holdToken: hold.token,
        name: "Ayşe Nur Yılmaz",
        email: "ayse@example.com",
        phone: "05551112233",
        passengers: ["Ayşe Nur Yılmaz", "Jonas Weber"].slice(0, seats.length),
        passengerDetails: details,
        paymentMode: "deposit",
        consents: {
          preInfo: true,
          contract: true,
          cancellation: true,
          privacy: true,
        },
        othersDeclaration: true,
        ...extra,
      });
    },
  };
}
const TR = { nationality: "TR", idNumber: "10000000146", gender: "K" },
  DE = { nationality: "DE", idNumber: "C01X00T47", gender: "E" };
const xlsx = async (res) => {
  assert.equal(res.status, 200, await res.clone().text());
  assert.match(res.headers.get("content-type"), /spreadsheetml\.sheet/);
  return unzip(Buffer.from(await res.arrayBuffer()));
};
const sheetRows = (xml) =>
  [...xml.matchAll(/<row r="\d+">(.*?)<\/row>/g)].map((m) =>
    [
      ...m[1].matchAll(
        /<c r="([A-Z]+)\d+"[^>]*?(?:\/>|>(?:<is><t xml:space="preserve">([^<]*)<\/t><\/is>|<v>([^<]*)<\/v>)<\/c>)/g,
      ),
    ].reduce((row, c) => {
      row[c[1].charCodeAt(0) - 65] = c[2] ?? c[3] ?? "";
      return row;
    }, []),
  );

test("konaklamalı tur kuralı: kategori, süre ya da adda gece/konaklama geçer", async () => {
  const { birthDateRequired } = await import("../server/passenger-id.mjs");
  assert.equal(birthDateRequired({ category: "Konaklamalı", duration: "2 gün · 1 gece", name: "Van" }), true);
  assert.equal(birthDateRequired({ category: "Yurt dışı", duration: "3 gün · 2 gece", name: "Bakü" }), true);
  // Panelden eklenen tur: süre alanında "Konaklamalı" yazıyor.
  assert.equal(birthDateRequired({ category: "Yurt dışı", duration: "Konaklamalı", name: "Konaklamalı Batum Turu" }), true);
  assert.equal(birthDateRequired({ category: "Yurt dışı", duration: "Günübirlik", name: "Günübirlik Batum" }), false);
  assert.equal(birthDateRequired({ category: "Kültür ve Doğa", duration: "Günübirlik", name: "Tuzluca Tuz Mağarası" }), false);
  assert.equal(birthDateRequired(undefined), false);
});

test("konaklamalı turda sitede doğum tarihi zorunlu, günübirlikte isteğe bağlı; şifreli saklanır, müşteriye dönmez", async (t) => {
  const { store, req, book } = await app(t);
  const day = (await store.listDepartures("ani-cildir"))[0],
    stay = (await store.listDepartures("van"))[0];
  assert.ok(stay, "van turunun seferi var");
  // Günübirlik: doğum tarihi olmadan da olur.
  assert.equal((await book(day.id, [1], [TR])).status, 201);
  // Konaklamalı: eksikse 400, ilk eksik yolcu söylenir.
  const missing = await book(
    stay.id,
    [1, 2],
    [{ ...TR, birthDate: "1990-05-17" }, DE],
  );
  assert.equal(missing.status, 400);
  assert.match(
    (await missing.json()).message,
    /2\. yolcu: konaklamalı turda doğum tarihi zorunludur/,
  );
  // Geçersiz tarih reddedilir (her deneme ayrı koltukla: başarısız denemenin ayırması sürer).
  for (const [seat, bad] of [
    [3, "2099-01-01"],
    [4, "1990-02-30"],
  ]) {
    const res = await book(stay.id, [seat], [{ ...TR, birthDate: bad }]);
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /doğum tarihi/i);
  }
  const ok = await book(
    stay.id,
    [5, 6],
    [
      { ...TR, birthDate: "1990-05-17" },
      { ...DE, birthDate: "1985-11-02" },
    ],
  );
  assert.equal(ok.status, 201);
  const r = await ok.json();
  assert.ok(
    !JSON.stringify(r).includes("1990-05-17"),
    "müşteri yanıtında doğum tarihi yok",
  );
  const raw = await store.db.one("reservations", { reference: r.reference });
  assert.match(raw.passenger_details[0].birthDate, /^enc:v1:/);
  assert.equal(
    (await store.workflow.get(r.reference)).passenger_details[1].birthDate,
    "1985-11-02",
  );
  // Katalog, formun zorunluluğu bilmesi için işareti taşır.
  const catalog = await (await req("/catalog")).json();
  assert.equal(
    catalog.tours.find((x) => x.id === "van").birthDateRequired,
    true,
  );
  assert.equal(
    catalog.tours.find((x) => x.id === "ani-cildir").birthDateRequired,
    false,
  );
});

test("yolcu listeleri: seçilen tarihlerdeki seferler ve iki Excel şablonu (U-ETDS, operasyon)", async (t) => {
  const { store, req, login, book } = await app(t);
  const d = (await store.listDepartures("ani-cildir"))[0];
  const created = await book(
    d.id,
    [3, 4],
    [{ ...TR, birthDate: "1990-05-17" }, DE],
  );
  assert.equal(created.status, 201);
  const r = await created.json();

  assert.equal((await req("/admin/passenger-lists")).status, 401);
  assert.equal((await req("/admin/passengers.xlsx")).status, 401);
  await login();

  // Panel listesi: aralıktaki seferler, yolcu ve eksik sayıları.
  const lists = await (
    await req(`/admin/passenger-lists?from=${d.date}&to=${d.date}`)
  ).json();
  const row = lists.find((x) => x.id === d.id);
  assert.equal(row.passengers, 2);
  assert.equal(row.confirmedPassengers, 0);
  assert.equal(row.missingBirthDate, 1);
  assert.equal(row.missingId, 0);
  assert.equal(row.birthDateRequired, false);
  assert.ok(
    !JSON.stringify(lists).includes("10000000146"),
    "liste kişisel veri taşımaz",
  );
  assert.equal(
    (await req("/admin/passenger-lists?from=2030-02-01&to=2030-01-01")).status,
    400,
  );

  // Operasyon şablonu: doğum tarihi, alınma yeri/saati, ödenen ve kalan.
  const op = await xlsx(
    await req(`/admin/departures/${d.id}/passengers.xlsx?template=operasyon`),
  );
  const opRows = sheetRows(op["xl/worksheets/sheet1.xml"]);
  assert.deepEqual(opRows[0], [
    "Koltuk No",
    "Yolcu Adı",
    "Yolcu Soyadı",
    "TC/Pasaport No",
    "Doğum Tarihi",
    "Telefon",
    "Alınma Yeri",
    "Alınma Saati",
    "Ödenen (TL)",
    "Kalan (TL)",
    "Referans",
    "Durum",
    "Not",
  ]);
  const detail = await store.workflow.get(r.reference);
  assert.equal(opRows[1][0], "3");
  assert.equal(opRows[1][1], "Ayşe Nur");
  assert.equal(opRows[1][2], "Yılmaz");
  assert.equal(opRows[1][3], "10000000146");
  assert.equal(opRows[1][4], "17.05.1990");
  assert.equal(opRows[1][5], "05551112233");
  assert.equal(opRows[1][6], d.pickup);
  assert.equal(opRows[1][7], d.start_time);
  assert.equal(Number(opRows[1][8]), detail.net_paid / 100);
  assert.equal(Number(opRows[1][9]), detail.balance_due / 100);
  assert.equal(opRows[2][2], "Weber");
  assert.equal(opRows[2][4] ?? "", "");
  assert.equal(opRows[2][8] ?? "", "", "tutar yalnız ilk yolcunun satırında");
  assert.equal(opRows.at(-1)[1], "TOPLAM");

  // U-ETDS şablonu yalnız onaylı rezervasyonları içerir.
  let ue = sheetRows(
    (
      await xlsx(
        await req(`/admin/departures/${d.id}/passengers.xlsx?template=uetds`),
      )
    )["xl/worksheets/sheet1.xml"],
  );
  assert.deepEqual(ue[0], [
    "Uyruk/Ülke",
    "Yolcu Adı",
    "Yolcu Soyadı",
    "TC/Pasaport No",
    "Cinsiyet",
    "Telefon",
    "Koltuk No",
  ]);
  assert.equal(
    ue.length,
    1,
    "onay bekleyen rezervasyon U-ETDS listesine girmez",
  );
  await store.workflow.confirm(r.reference, { belowDeposit: true });
  ue = sheetRows(
    (
      await xlsx(
        await req(`/admin/departures/${d.id}/passengers.xlsx?template=uetds`),
      )
    )["xl/worksheets/sheet1.xml"],
  );
  assert.deepEqual(ue[1], [
    "TR",
    "Ayşe Nur",
    "Yılmaz",
    "10000000146",
    "K",
    "05551112233",
    "3",
  ]);
  assert.deepEqual(ue[2], [
    "DE",
    "Jonas",
    "Weber",
    "C01X00T47",
    "E",
    "05551112233",
    "4",
  ]);

  // Seçilen birden çok sefer: her sefer ayrı sayfa.
  const other = (await store.listDepartures("sarikamis"))[0];
  const multi = await xlsx(
    await req(`/admin/passengers.xlsx?template=uetds&ids=${d.id},${other.id}`),
  );
  assert.equal([...multi["xl/workbook.xml"].matchAll(/<sheet /g)].length, 2);
  assert.equal(
    (await req("/admin/passengers.xlsx?template=bozuk")).status,
    400,
  );
  assert.equal(
    (await req("/admin/passengers.xlsx?ids=yok-boyle-sefer")).status,
    404,
  );
});

test("doğum tarihi kimlik numarasıyla birlikte tur tarihinden 1 yıl sonra silinir", async (t) => {
  let now = Date.now();
  const store = await openStore(":memory:", { clock: () => now });
  t.after(() => store.db.close());
  const d = (await store.listDepartures("van"))[0];
  const h = await store.hold(d.id, [1]);
  const r = await store.reserve({
    holdToken: h.token,
    name: "Ayşe Yılmaz",
    email: "ayse@example.com",
    phone: "05551112233",
    passengers: ["Ayşe Yılmaz"],
    passengerDetails: [{ ...TR, birthDate: "1990-05-17" }],
    paymentMode: "deposit",
  });
  now = Date.parse(d.date + "T12:00:00+03:00") + 366 * 86400000;
  await store.privacy.runRetention();
  const raw = await store.db.one("reservations", { reference: r.reference });
  assert.equal(raw.passenger_details[0].idNumber, "");
  assert.equal(raw.passenger_details[0].birthDate, "");
  assert.equal(raw.passenger_details[0].nationality, "TR");
});
