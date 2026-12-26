// Sayfanın metni, JavaScript çalıştırmayan okuyucular için ilk HTML'de. Site tarayıcıda
// çizilir (React) ve <div id="root"> boş gelirdi; yapay zekâ botlarının (GPTBot, ClaudeBot,
// PerplexityBot…) çoğu JavaScript çalıştırmadığı için sayfada hiç metin görmüyordu.
// Buradaki metin sayfada ziyaretçinin gördüğü içeriğin aynısıdır ve aynı kaynaklardan gelir
// (katalog, rehber yazıları, places.json); React açılınca yerine asıl tasarım geçer.
// Bota özel farklı içerik yazılmaz: herkese aynı HTML gider.
import { readFileSync } from "node:fs";
import { publishedArticle, publishedArticles } from "./articles.mjs";
import { business, services } from "./catalog.mjs";
import { currentEn } from "./content.mjs";

const places = JSON.parse(readFileSync(new URL("./places.json", import.meta.url), "utf8"));

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const tag = (name, text) => (text ? `<${name}>${esc(text)}</${name}>` : "");
const list = (items) => (items?.length ? `<ul>${items.map((x) => tag("li", x)).join("")}</ul>` : "");
const htmlList = (html) => `<ul>${html.map((x) => `<li>${x}</li>`).join("")}</ul>`;
const link = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`;

const WORDS = {
  tr: {
    price: "Kişi başı", duration: "Süre", route: "Rota", hours: "Saat", next: "İlk hareket",
    closed: "Şu an satışa kapalı", program: "Günün akışı", included: "Fiyata dahil",
    excluded: "Fiyata dahil değil", tours: "Kars çıkışlı turlar", guide: "Kars rehberi",
    phone: "Telefon", address: "Adres", license: "TÜRSAB belge no",
    nav: [["/turlar", "Kars çıkışlı turlar"], ["/gunubirlik-turlar", "Kars çıkışlı günübirlik turlar"], ["/kesfet/cildir", "Çıldır Gölü turu"], ["/kesfet/ani", "Ani Harabeleri turu"], ["/kesfet/sarikamis", "Sarıkamış"], ["/rehber", "Kars rehberi"], ["/hizmetler", "Hizmetlerimiz"], ["/hakkimizda", "Hakkımızda"], ["/iletisim", "İletişim"]],
  },
  en: {
    price: "Per person", duration: "Duration", route: "Route", hours: "Hours", next: "First departure",
    closed: "Currently not on sale", program: "The day’s programme", included: "Included in the price",
    excluded: "Not included in the price", tours: "Tours from Kars", guide: "Kars guide",
    phone: "Phone", address: "Address", license: "TÜRSAB licence no",
    nav: [["/turlar", "Tours from Kars"], ["/gunubirlik-turlar", "Day trips from Kars"], ["/kesfet/cildir", "Lake Çıldır tour"], ["/kesfet/ani", "Ani ruins tour"], ["/rehber", "Kars guide"], ["/hakkimizda", "About us"], ["/iletisim", "Contact"]],
  },
};

const money = (kurus, lang) =>
  new Intl.NumberFormat(lang === "en" ? "en-GB" : "tr-TR", {
    style: "currency",
    currency: "TRY",
    maximumFractionDigits: 0,
  }).format(kurus / 100);
const day = (date, lang) =>
  new Date(date + "T12:00:00Z").toLocaleDateString(lang === "en" ? "en-GB" : "tr-TR", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

// Turun tek satırlık bilgileri: süre, rota, saat, fiyat ve satılabilir ilk tarih. Satışa
// kapalı tur açıkça öyle yazılır; tarih ve boş koltuk katalogdan (canlı) gelir.
function facts(t, lang) {
  const w = WORDS[lang],
    price = t.fromPrice ?? t.price;
  return [
    `${w.duration}: ${t.duration}`,
    `${w.route}: ${t.location}`,
    t.departure && t.end ? `${w.hours}: ${t.departure} – ${t.end}` : "",
    price > 0 ? `${w.price}: ${money(price, lang)}` : "",
    t.salesOpen === false ? w.closed : t.next?.date ? `${w.next}: ${day(t.next.date, lang)}` : "",
  ].filter(Boolean);
}
const included = (t, w) =>
  (t.included?.length ? tag("h3", w.included) + list(t.included) : "") +
  (t.excluded?.length ? tag("h3", w.excluded) + list(t.excluded) : "");

function tourBody(t, lang) {
  const w = WORDS[lang];
  return (
    tag("h1", t.name) +
    tag("p", t.subtitle) +
    tag("p", t.summary) +
    list(facts(t, lang)) +
    (t.itinerary?.length
      ? tag("h2", w.program) +
        t.itinerary.map((s) => tag("h3", [s.time, s.title].filter(Boolean).join(" · ")) + tag("p", s.text)).join("")
      : "") +
    included(t, w) +
    tag("p", t.note)
  );
}
const tourList = (tours, lang, prefix) =>
  tours
    .map((t) => `<h3>${link(`${prefix}/turlar/${t.id}`, t.name)}</h3>` + tag("p", t.summary) + list(facts(t, lang)))
    .join("");
const articleList = (lang, prefix) =>
  publishedArticles()
    .filter((a) => lang === "tr" || a.en)
    .map((a) => {
      const x = lang === "en" ? a.en : a;
      return `<h3>${link(`${prefix}/rehber/${a.slug}`, x.title)}</h3>` + tag("p", x.summary);
    })
    .join("");

// Rehber yazısı: src/lib/markdown.tsx ile aynı sade alt küme. Metin önce kaçışlanır,
// yalnız site içi ve https bağlantılar bağlantı olur.
const inline = (text) =>
  esc(text)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) =>
      /^(\/(?!\/)|https:\/\/)/.test(href) ? `<a href="${href}">${label}</a>` : label,
    );
export function markdownHtml(source) {
  return String(source || "")
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((raw) => {
      const block = raw.trim(),
        lines = block.split("\n");
      if (!block || /^!\[[^\]]*\]\([^)\s]+\)$/.test(block)) return "";
      if (block.startsWith("### ")) return `<h3>${inline(block.slice(4))}</h3>`;
      if (block.startsWith("## ")) return `<h2>${inline(block.slice(3))}</h2>`;
      for (const [name, mark] of [["ul", /^- /], ["ol", /^\d+\. /]])
        if (lines.every((l) => mark.test(l)))
          return `<${name}>${lines.map((l) => `<li>${inline(l.replace(mark, ""))}</li>`).join("")}</${name}>`;
      if (lines.every((l) => l.startsWith(">")))
        return `<blockquote>${inline(lines.map((l) => l.replace(/^>\s?/, "")).join(" "))}</blockquote>`;
      return `<p>${lines.map(inline).join("<br>")}</p>`;
    })
    .join("");
}

const entries = (items) =>
  items.map((s) => tag("h3", [s.year || s.time, s.title || s.name].filter(Boolean).join(" · ")) + tag("p", s.text)).join("");
function placeBody(p, tour) {
  return (
    tag("h1", p.title) +
    tag("p", p.tagline) +
    list(p.facts?.map((f) => `${f.label}: ${f.value}`)) +
    (tour
      ? tag("h2", p.tour.heading) +
        tag("p", p.tour.text) +
        list(facts(tour, "tr")) +
        included(tour, WORDS.tr) +
        `<p>${link(`/turlar/${tour.id}`, tour.name)}</p>`
      : "") +
    [p.intro, p.story]
      .filter(Boolean)
      .map((s) => tag("h2", s.heading) + s.paragraphs.map((x) => tag("p", x)).join(""))
      .join("") +
    tag("h2", p.timeline.heading) +
    entries(p.timeline.items) +
    (p.walk ? tag("h2", p.walk.heading) + tag("p", p.walk.note) + entries(p.walk.stops) : "") +
    (p.highlights ? tag("h2", p.highlights.heading) + entries(p.highlights.items) : "") +
    tag("h2", "Gitmeden bilin.") +
    entries(p.tips)
  );
}

const HEADINGS = {
  tr: { "/turlar": "Kars çıkışlı turlar", "/gunubirlik-turlar": "Kars günübirlik turları" },
  en: { "/turlar": "Tours from Kars", "/gunubirlik-turlar": "Day trips from Kars" },
};
const isDayTrip = (t) => /^(günübirlik|day trip)$/i.test(String(t.duration || "").trim());

// meta: seo.mjs pageMeta() sonucu; tours: listelenen turlar; live: /api/catalog verisi
// (alınamadıysa null). Dizine girmeyen sayfada (kişisel, ödeme, gruba özel tur) boş döner.
export function staticBody(meta, tours, live = null) {
  if (!meta.index || meta.status !== 200) return "";
  const lang = meta.lang === "en" ? "en" : "tr",
    w = WORDS[lang],
    prefix = lang === "en" ? "/en" : "",
    path = lang === "en" ? meta.alternate : meta.path,
    en = lang === "en" ? currentEn().tours : null,
    now = new Map((live?.tours || []).map((t) => [t.id, t]));
  // Satıştakiler önce (sitedeki sıra); İngilizcede çevirisi olmayan tur listelenmez.
  const all = tours
    .filter((t) => !en || en[t.id])
    .map((t) => ({ ...t, ...now.get(t.id), ...en?.[t.id] }))
    .sort((a, b) => Number(b.salesOpen !== false) - Number(a.salesOpen !== false));
  const one = (prefixPath) => (path.startsWith(prefixPath) ? path.slice(prefixPath.length) : null);

  const tour = all.find((t) => t.id === one("/turlar/")),
    place = lang === "tr" && Object.hasOwn(places, one("/kesfet/") || "") ? places[one("/kesfet/")] : null,
    article = publishedArticle(one("/rehber/") || ""),
    service = services.find((s) => s.id === one("/hizmetler/")),
    heading = meta.title.replace(/ \| Rota Kars Turizm$/, "");
  let main;
  if (tour) main = tourBody(tour, lang);
  else if (place) main = placeBody(place, all.find((t) => t.id === (place.tourId || "ani-cildir")));
  else if (article) {
    const a = lang === "en" ? article.en : article;
    main = tag("h1", a.title) + tag("p", a.summary) + markdownHtml(a.body);
  } else if (service) main = tag("h1", service.title) + tag("p", service.text);
  else {
    main = tag("h1", HEADINGS[lang][path] || heading) + tag("p", meta.description);
    if (path === "/" || path === "/turlar") main += tag("h2", w.tours) + tourList(all, lang, prefix);
    if (path === "/gunubirlik-turlar") main += tourList(all.filter(isDayTrip), lang, prefix);
    if (path === "/" || path === "/rehber") main += tag("h2", w.guide) + articleList(lang, prefix);
    if (path === "/hizmetler")
      main += services.map((s) => `<h2>${link(`/hizmetler/${s.id}`, s.title)}</h2>` + tag("p", s.text)).join("");
  }
  return (
    STYLE +
    `<div class="ilk-metin"><main>${main}</main>` +
    `<nav>${htmlList(w.nav.map(([href, text]) => link(prefix + href, text)))}</nav>` +
    `<footer>${tag("p", business.name)}${list([
      `${w.phone}: ${business.phone}`,
      `WhatsApp: ${business.whatsappLabel}`,
      business.email,
      `${w.address}: ${business.address}`,
      `${w.license}: ${business.tursabNo}`,
    ])}</footer></div>`
  );
}
// Ziyaretçide tasarımsız metin bir an görünüp kaybolmasın: metin yer kaplamadan bekler ve
// yalnız uygulama 4 saniyede açılmadıysa (JavaScript yok ya da bağlantı çok yavaş) görünür.
const STYLE =
  "<style>.ilk-metin{max-width:70ch;margin:0 auto;padding:0 20px;overflow:hidden;animation:ilk-metin 1ms 4s both}" +
  "@keyframes ilk-metin{from{max-height:0;visibility:hidden}to{max-height:none;visibility:visible}}</style>";
