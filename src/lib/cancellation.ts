// Panelde seçilen iptal nedenleri (server/cancellations.mjs CANCEL_REASONS ile aynı).
export const CANCEL_REASONS: Record<string, string> = {
  customer_gave_up: "Müşteri vazgeçti",
  price: "Fiyat / bütçe",
  date_change: "Tarih uymadı",
  weather_road: "Hava / yol",
  vehicle_driver: "Araç / şoför sorunu",
  low_demand: "Yeterli katılımcı yok",
  unreachable: "Müşteriye ulaşılamadı / ödeme gelmedi",
  duplicate: "Mükerrer / hatalı kayıt",
  other: "Diğer",
};
export type CancelledJob = {
  reference: string;
  kind: "tour" | "transfer" | "custom";
  service: string;
  title: string;
  name: string;
  date: string;
  time: string;
  // İptal zamanı ve iptal eden yönetici (eski kayıtta boş olabilir).
  at: number | null;
  by: string;
  reason: string;
  reasonLabel: string;
  note: string;
  total: number;
  lost: number;
  kept: number;
  refunded: number;
  company: string;
  externalPaid: number;
};
