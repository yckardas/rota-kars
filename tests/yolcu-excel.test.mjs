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

test("panel: süren ve gelecek seferlerin yolcu listesi Excel olarak iner", async (t) => {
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
  const d = (await store.listDepartures("ani-cildir"))[0];
  const hold = await (
    await req("/holds", { departureId: d.id, seats: [3, 4] })
  ).json();
  const created = await req("/reservations", {
    holdToken: hold.token,
    name: "Ayşe Yılmaz",
    email: "ayse@example.com",
    phone: "05551112233",
    passengers: ["Ayşe Yılmaz", "Jonas Weber"],
    passengerDetails: [
      { nationality: "TR", idNumber: "10000000146", gender: "K" },
      { nationality: "DE", idNumber: "C01X00T47", gender: "E" },
    ],
    paymentMode: "deposit",
    consents: {
      preInfo: true,
      contract: true,
      cancellation: true,
      privacy: true,
    },
    othersDeclaration: true,
  });
  assert.equal(created.status, 201);
  const reference = (await created.json()).reference;

  assert.equal((await req("/admin/passengers.xlsx")).status, 401);
  cookie = (await req("/admin/login", { password })).headers
    .get("set-cookie")
    .split(";")[0];

  const res = await req("/admin/passengers.xlsx");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /spreadsheetml\.sheet/);
  assert.match(
    res.headers.get("content-disposition"),
    /attachment; filename="yolcu-listeleri-\d{4}-\d{2}-\d{2}-sonrasi\.xlsx"/,
  );
  const files = unzip(Buffer.from(await res.arrayBuffer()));
  const workbook = files["xl/workbook.xml"];
  assert.match(workbook, /<sheet name="Seferler"/);
  assert.match(workbook, /<sheet name="Tüm yolcular"/);
  // Yolcusu olan sefer kendi sayfasını alır (ör. "21.12 08.30 Ani ...").
  const label = `${d.date.slice(8, 10)}.${d.date.slice(5, 7)} ${d.start_time.replace(":", ".")}`;
  assert.ok(workbook.includes(`<sheet name="${label}`), workbook);

  const all = sheetText(files["xl/worksheets/sheet2.xml"]);
  for (const v of [
    "Ayşe Yılmaz",
    "Jonas Weber",
    "10000000146",
    "C01X00T47",
    "Almanya (DE)",
    reference,
    "05551112233",
    "ayse@example.com",
  ])
    assert.ok(all.includes(v), v);
  const summary = sheetText(files["xl/worksheets/sheet1.xml"]);
  assert.ok(summary.includes(d.date));

  // Aralık ve tur filtresi: başka turda bu yolcular yok; ters aralık reddedilir.
  const other = unzip(
    Buffer.from(
      await (
        await req("/admin/passengers.xlsx?tourId=yok-boyle-tur")
      ).arrayBuffer(),
    ),
  );
  assert.ok(
    !sheetText(other["xl/worksheets/sheet2.xml"]).includes("Jonas Weber"),
  );
  assert.equal(
    (await req("/admin/passengers.xlsx?from=2030-02-01&to=2030-01-01")).status,
    400,
  );
  assert.equal((await req("/admin/passengers.xlsx?from=bozuk")).status, 400);

  // Tek sefer Excel'i.
  const one = await req(`/admin/departures/${d.id}/passengers.xlsx`);
  assert.equal(one.status, 200);
  const oneFiles = unzip(Buffer.from(await one.arrayBuffer()));
  assert.ok(
    sheetText(oneFiles["xl/worksheets/sheet1.xml"]).includes("10000000146"),
  );
});
