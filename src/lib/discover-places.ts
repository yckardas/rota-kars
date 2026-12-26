import places from "../../server/places.json";
// Veriyle beslenen keşif sayfaları (Çıldır Gölü, Sarıkamış). Ani'nin kendine özgü
// yürüyüş haritalı sayfası Discover.tsx'tedir; buradakiler aynı hatıra kartı parçalarını
// paylaşır: açılış kartı, tanıtım ve fotoğraf, rota çizgisi, mevsim takvimi, öne çıkanlar,
// ipuçları, ilgili rehber yazıları ve tur kartı. Metinler Türkçedir; İngilizcesi
// src/lib/en/discover.ts'tedir (t() anahtarı Türkçe metnin kendisi). Metinler
// server/places.json'dadır: sunucu da aynı metni ilk HTML'e yazar (server/static-body.mjs).
export type PlaceTip = { icon: "sun" | "shirt" | "ice" | "ticket" | "camera" | "ski" | "mountain"; title: string; text: string };
export type Place = {
  slug: string;
  title: string;
  tagline: string;
  hero: { src: string; alt: string };
  credit: string;
  printed: string;
  facts: { label: string; value: string; icon: "pin" | "mountain" | "snow" | "calendar" }[];
  tourId: string;
  intro: { heading: string; paragraphs: string[]; photo: { src: string; alt: string; caption: string } };
  timeline: { heading: string; items: { time: string; title: string; text: string }[] };
  // Ay numaraları 1–12; "from > to" yıl sonundan başa sarar (ör. Aralık–Mart).
  seasons: { heading: string; note: string; rows: { label: string; from: number; to: number }[] };
  story?: { heading: string; paragraphs: string[]; photo: { src: string; alt: string; caption: string } };
  highlights: { heading: string; items: { title: string; text: string; image?: string }[] };
  tips: PlaceTip[];
  articles: string[];
  // Sayfanın üstündeki tur kutusu (fiyat ve saatler katalogdan gelir).
  tour: { heading: string; text: string };
  cta: { heading: string; text: string };
};

const { ani, ...others } = places;
export const ANI = ani;
// JSON'daki simge adları düz metin olarak gelir; değerleri tests/static-body.test.mjs denetler.
export const PLACES = others as Record<string, unknown> as Record<string, Place>;
