// Konaklamalı turda oda dağılımı ve çocuk fiyatı (sunucuda server/stay.mjs).
// Fiyat her zaman sunucuda hesaplanır; burada yalnız seçim ve gösterim yardımcıları var.
export type RoomsConfig = { enabled: boolean; single: number; triple: number };
export type ChildPriceConfig = {
  enabled: boolean;
  maxAge: number;
  infantMaxAge: number;
  mode: "percent" | "fixed";
  value: number;
};
export type PrivateTourConfig = {
  enabled: boolean;
  groupName: string;
  priceText: string;
};
export type RoomPlan = { single: number; double: number; triple: number };
export type PartyChoice = { rooms?: RoomPlan; childCount?: number };
export type PartyLine = { key: string; label: string; amount: number };
export type Party = {
  unit: number;
  count: number;
  adults: number;
  childCount: number;
  childUnit: number | null;
  rooms: RoomPlan | null;
  lines: PartyLine[];
};
export const emptyRooms = (): RoomsConfig => ({
  enabled: false,
  single: 0,
  triple: 0,
});
export const emptyChildPrice = (): ChildPriceConfig => ({
  enabled: false,
  maxAge: 11,
  infantMaxAge: 2,
  mode: "percent",
  value: 0,
});
export const emptyPrivateTour = (): PrivateTourConfig => ({
  enabled: false,
  groupName: "",
  priceText: "",
});
export function defaultRooms(count: number): RoomPlan {
  if (count <= 1) return { single: 1, double: 0, triple: 0 };
  if (count % 2 === 0) return { single: 0, double: count / 2, triple: 0 };
  return { single: 0, double: (count - 3) / 2, triple: 1 };
}
export const roomCapacity = (r: RoomPlan) =>
  r.single + r.double * 2 + r.triple * 3;
export const childUnitPrice = (c: ChildPriceConfig, unit: number) =>
  c.mode === "fixed"
    ? Math.min(unit, c.value)
    : Math.max(0, unit - Math.round((unit * c.value) / 100));
export const offersStay = (t?: {
  rooms?: RoomsConfig;
  childPrice?: ChildPriceConfig;
}) => Boolean(t?.rooms?.enabled || t?.childPrice?.enabled);
// "1 çift, 1 tek kişilik oda"
export function roomsLabel(
  r: RoomPlan | null | undefined,
  t: (s: string, v?: Record<string, string | number>) => string,
) {
  if (!r) return "";
  const parts = [
    r.double ? t("{n} çift", { n: r.double }) : "",
    r.triple ? t("{n} üç kişilik", { n: r.triple }) : "",
    r.single ? t("{n} tek kişilik", { n: r.single }) : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") + " " + t("oda") : "";
}
// Döküm satırının (sunucudaki key'e göre) çevrilebilir etiketi.
export function partyLineLabel(
  l: PartyLine,
  p: Party,
  t: (s: string, v?: Record<string, string | number>) => string,
) {
  switch (l.key) {
    case "adult":
      return t("{n} yetişkin", { n: p.adults });
    case "child":
      return t("{n} çocuk", { n: p.childCount });
    case "single":
      return t("Tek kişilik oda farkı × {n}", { n: p.rooms?.single || 0 });
    case "triple":
      return t("Üç kişilik oda indirimi × {n} kişi", {
        n: (p.rooms?.triple || 0) * 3,
      });
    default:
      return l.label;
  }
}
