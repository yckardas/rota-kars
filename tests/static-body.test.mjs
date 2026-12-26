// İlk HTML'deki sayfa metni: JavaScript çalıştırmayan yapay zekâ botları da içeriği okur.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pageMeta, renderHtml } from "../server/seo.mjs";
import { markdownHtml } from "../server/static-body.mjs";
import { tours } from "../server/catalog.mjs";

const BASE = "https://rotakarsturizm.com";
const TEMPLATE = '<!doctype html><html lang="tr"><head></head><body><div id="root"></div></body></html>';
const body = (path, catalog = null) => {
  const html = renderHtml(TEMPLATE, pageMeta(path, BASE), BASE, catalog);
  return html.slice(html.indexOf("<body"));
};
const text = (html) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const count = (html, needle) => html.split(needle).length - 1;

test("public pages carry their visible text, one h1 and links in the first HTML", () => {
  for (const [path, ...expected] of [
    ["/", "Kars çıkışlı turlar", "Ani, Çıldır ve Kars", "0474 223 65 44"],
    ["/turlar", "Kars çıkışlı turlar", "Konaklamalı Van Turu"],
    ["/gunubirlik-turlar", "Kars günübirlik turları", "Günübirlik Batum"],
    ["/turlar/ani-cildir", "Günün akışı", "Ani’nin izinde", "Kişi başı: ₺1.000", "Fiyata dahil değil"],
    ["/kesfet/cildir", "Çıldır Gölü turu", "Kars’a yaklaşık 1 saat", "Buz güvenliği", "Kişi başı: ₺1.000"],
    ["/kesfet/ani", "Ani Harabeleri turu", "Aslanlı Kapı", "UNESCO Dünya Mirası Listesi", "Ne kadar sürer?"],
    ["/kesfet/sarikamis", "Sarıkamış’ı keşfet", "Sarıkamış Harekâtı"],
    ["/en/turlar/ani-cildir", "Per person: TRY", "The day’s programme"],
  ]) {
    const html = body(path);
    assert.equal(count(html, "<h1>"), 1, path);
    for (const e of expected) assert.ok(text(html).includes(e), `${path}: ${e}`);
    assert.ok(count(html, "<a href=") >= 5, path);
  }
  assert.ok(!text(body("/gunubirlik-turlar")).includes("Karadeniz Turu"));
});

test("English pages declare lang=en and link to English pages", () => {
  const html = renderHtml(TEMPLATE, pageMeta("/en/turlar", BASE), BASE);
  assert.match(html, /<html lang="en"/);
  assert.match(html, /<a href="\/en\/turlar\/ani-cildir">/);
  assert.match(renderHtml(TEMPLATE, pageMeta("/turlar", BASE), BASE), /<html lang="tr"/);
});

test("private, unknown and group-only pages keep an empty root", () => {
  for (const p of ["/yonetim", "/hesabim", "/rezervasyon/ani-cildir", "/odeme", "/yok"])
    assert.match(body(p), /<div id="root"><\/div>/, p);
  const tour = tours.find((t) => t.id === "ani-cildir"),
    before = tour.privateTour;
  tour.privateTour = { enabled: true, groupName: "Gizli Grup", priceText: "" };
  try {
    assert.match(body("/turlar/ani-cildir"), /<div id="root"><\/div>/);
    assert.ok(!body("/turlar").includes("/turlar/ani-cildir"));
  } finally {
    tour.privateTour = before;
  }
});

test("live catalog decides price, first departure and closed sales", () => {
  const live = {
    tours: [
      { id: "ani-cildir", fromPrice: 130000, salesOpen: true, next: { date: "2026-12-28", available: 4 } },
      { id: "batum", salesOpen: false },
    ],
  };
  const ani = text(body("/turlar/ani-cildir", live));
  assert.ok(ani.includes("Kişi başı: ₺1.300") && ani.includes("İlk hareket: 28 Aralık 2026"), ani.slice(0, 400));
  assert.ok(text(body("/turlar/batum", live)).includes("Şu an satışa kapalı"));
  assert.ok(!ani.includes("Şu an satışa kapalı"));
});

test("panel text is escaped and article markdown cannot inject HTML", () => {
  const tour = tours.find((t) => t.id === "ani-cildir"),
    before = tour.summary;
  tour.summary = '<img src=x onerror=alert(1)> "$` & </div>';
  try {
    const html = body("/turlar/ani-cildir");
    assert.ok(!html.includes("<img"));
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt; &quot;$` &amp; &lt;/div&gt;"));
  } finally {
    tour.summary = before;
  }
  assert.equal(
    markdownHtml('## Başlık\n\n- **a** <b>\n- [x](/turlar) [y](javascript:alert(1)) [z](//kotu.example)\n\n![k](/images/a.webp)\n\n[q](/a"onclick="x)'),
    '<h2>Başlık</h2><ul><li><strong>a</strong> &lt;b&gt;</li><li><a href="/turlar">x</a> y) z</li></ul><p><a href="/a&quot;onclick=&quot;x">q</a></p>',
  );
});

test("guide text file is complete for the client", () => {
  const { ani, ...places } = JSON.parse(readFileSync(new URL("../server/places.json", import.meta.url), "utf8"));
  for (const tip of ani.tips) assert.ok(["sun", "clock", "shirt", "ticket", "alert"].includes(tip.icon), tip.icon);
  for (const s of ani.walk.stops) assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y) && s.name && s.text);
  for (const [slug, p] of Object.entries(places)) {
    assert.equal(p.slug, slug);
    assert.ok(tours.some((t) => t.id === p.tourId), slug);
    for (const f of p.facts) assert.ok(["pin", "mountain", "snow", "calendar"].includes(f.icon), f.icon);
    for (const tip of p.tips)
      assert.ok(["sun", "shirt", "ice", "ticket", "camera", "ski", "mountain"].includes(tip.icon), tip.icon);
    for (const r of p.seasons.rows) assert.ok(r.from >= 1 && r.from <= 12 && r.to >= 1 && r.to <= 12);
  }
});
