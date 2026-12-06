import { z } from "zod";
import { AppError } from "./store.mjs";
// Konaklamalı turda oda dağılımı ve çocuk fiyatı (Aralık 2026 müşteri talebi).
//
// Tur fiyatı (sefer fiyatı) çift kişilik odada kişi başı fiyattır. Panelden tur
// başına ayarlanır (tutarlar kuruş):
//   rooms: { enabled, single, triple }
//     single: tek kişilik odanın fiyat farkı (oda başına, tek kişi kaldığı için)
//     triple: üç kişilik odada kişi başı indirim (0 = indirim yok)
//   childPrice: { enabled, maxAge, infantMaxAge, mode, value }
//     maxAge yaşına kadar (dahil) koltuklu çocuk; mode "percent" ise tur fiyatından
//     yüzde indirim, "fixed" ise sabit çocuk fiyatı. infantMaxAge yaşına kadar bebek
//     koltuk almaz, ücretsizdir (yolcu sayısına girmez; bilgi olarak yazılır).
// Ayar kapalıysa fiyat eskisi gibidir: koltuk sayısı × sefer fiyatı.
export const emptyRooms = () => ({ enabled: false, single: 0, triple: 0 });
export const emptyChildPrice = () => ({
  enabled: false,
  maxAge: 11,
  infantMaxAge: 2,
  mode: "percent",
  value: 0,
});
const int = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
export function normalizeRooms(raw) {
  if (!raw || typeof raw !== "object") return emptyRooms();
  return {
    enabled: Boolean(raw.enabled),
    single: int(raw.single, 0, 100000000, 0),
    triple: int(raw.triple, 0, 100000000, 0),
  };
}
export function normalizeChildPrice(raw) {
  if (!raw || typeof raw !== "object") return emptyChildPrice();
  const infantMaxAge = int(raw.infantMaxAge, 0, 6, 2);
  return {
    enabled: Boolean(raw.enabled),
    maxAge: Math.max(infantMaxAge + 1, int(raw.maxAge, 1, 17, 11)),
    infantMaxAge,
    mode: raw.mode === "fixed" ? "fixed" : "percent",
    value:
      raw.mode === "fixed"
        ? int(raw.value, 0, 100000000, 0)
        : int(raw.value, 0, 100, 0),
  };
}
// Varsayılan oda dağılımı: tek kişi tek kişilik odada; çiftler çift kişilik
// odalarda; tek sayıda kalabalıkta bir oda üç kişilik olur.
export function defaultRooms(count) {
  if (count <= 1) return { single: 1, double: 0, triple: 0 };
  if (count % 2 === 0) return { single: 0, double: count / 2, triple: 0 };
  return { single: 0, double: (count - 3) / 2, triple: 1 };
}
export const childUnitPrice = (config, unit) =>
  config.mode === "fixed"
    ? Math.min(unit, config.value)
    : Math.max(0, unit - Math.round((unit * config.value) / 100));
// Kişi/oda seçimine göre tur bedeli. choice: { rooms?: { single, double, triple },
// childCount? }. Dönen party kayda yazılır; lines rezervasyonda ve panelde döküm olur.
export function priceParty(tour, unit, count, choice = {}) {
  const rooms = normalizeRooms(tour?.rooms),
    child = normalizeChildPrice(tour?.childPrice);
  if (!rooms.enabled && !child.enabled)
    return { subtotal: unit * count, party: null };
  const childCount = child.enabled ? int(choice?.childCount, 0, count, 0) : 0;
  if (childCount && childCount >= count)
    throw new AppError(400, "Rezervasyonda en az bir yetişkin yolcu olmalı.");
  let plan = null;
  if (rooms.enabled) {
    plan = choice?.rooms
      ? {
          single: int(choice.rooms.single, 0, count, 0),
          double: int(choice.rooms.double, 0, count, 0),
          triple: int(choice.rooms.triple, 0, count, 0),
        }
      : defaultRooms(count);
    if (plan.single + plan.double * 2 + plan.triple * 3 !== count)
      throw new AppError(
        400,
        `Oda dağılımı yolcu sayısıyla eşleşmiyor: ${count} yolcu için odaların toplam kişi sayısı ${count} olmalı.`,
      );
  }
  const childUnit = childCount ? childUnitPrice(child, unit) : unit,
    adults = count - childCount,
    lines = [
      {
        key: "adult",
        label: `${adults} yetişkin × kişi başı`,
        amount: adults * unit,
      },
    ];
  if (childCount)
    lines.push({
      key: "child",
      label: `${childCount} çocuk (${child.infantMaxAge + 1}–${child.maxAge} yaş) × çocuk fiyatı`,
      amount: childCount * childUnit,
    });
  if (plan?.single && rooms.single)
    lines.push({
      key: "single",
      label: `Tek kişilik oda farkı × ${plan.single}`,
      amount: plan.single * rooms.single,
    });
  if (plan?.triple && rooms.triple)
    lines.push({
      key: "triple",
      label: `Üç kişilik oda indirimi × ${plan.triple * 3} kişi`,
      amount: -Math.min(unit, rooms.triple) * plan.triple * 3,
    });
  const subtotal = Math.max(
    0,
    lines.reduce((n, l) => n + l.amount, 0),
  );
  return {
    subtotal,
    party: {
      unit,
      count,
      adults,
      childCount,
      childUnit: childCount ? childUnit : null,
      rooms: plan,
      lines,
    },
  };
}
// Kayıttaki seçimi başka fiyatla yeniden hesaplamak için (sefer değişikliği, yolcu ekleme).
export const choiceOf = (party) =>
  party
    ? { rooms: party.rooms || undefined, childCount: party.childCount || 0 }
    : {};
// Oda dağılımının okunur hâli: "1 çift, 1 tek kişilik oda".
export function roomsLabel(rooms) {
  if (!rooms) return "";
  const parts = [
    rooms.double && `${rooms.double} çift`,
    rooms.triple && `${rooms.triple} üç kişilik`,
    rooms.single && `${rooms.single} tek kişilik`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") + " oda" : "";
}
// İstemcinin gönderdiği seçim (fiyat sunucuda hesaplanır).
export const partyChoiceSchema = z.object({
  rooms: z
    .object({
      single: z.number().int().min(0).max(53),
      double: z.number().int().min(0).max(53),
      triple: z.number().int().min(0).max(53),
    })
    .optional(),
  childCount: z.number().int().min(0).max(53).optional(),
});
