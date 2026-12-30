import { localeOf } from "./i18n";
import type { ChildPriceConfig, Party, PrivateTourConfig, RoomsConfig } from "./stay";
import type {
  PricedTransfer,
  TransferBooking,
  TransferConfig,
} from "./transfer";
// decisionDate: kesinleşme kararının en geç verileceği gün (hareket − asgari katılımcı bildirim süresi).
export type DemandDate = {
  id: string;
  date: string;
  start_time: string;
  price: number;
  count?: number;
  decisionDate?: string;
};
export type Tour = {
  // Kart fotoğrafındaki şerit yazısı (panelden); boşsa güzergâhtaki yer adı.
  cardLabel?: string;
  // Satışı açık turun ilk seferi (katalogda sunucu ekler).
  next?: { date: string; startTime: string; available: number };
  // Açık seferlerin en düşük fiyatı (yoksa tur fiyatı); "…’den" gösterimleri bunu kullanır.
  fromPrice?: number;
  // Tur bazında transfer fiyatları (panelden; bkz. lib/transfer.ts).
  transfer?: TransferConfig;
  // "demand": talep toplama (koltuk satılmaz, ücretsiz ön kayıt). Eşik kişi sayısıdır;
  // count yalnız panelde "ilerlemeyi göster" açıksa gelir.
  mode?: "online" | "demand";
  demand?: { threshold: number; showProgress: boolean; count?: number };
  // Talep toplayan tarihler (seferler; count yalnız "ilerlemeyi göster" açıksa).
  demandDates?: DemandDate[];
  id: string;
  // Yurt dışı tur (katalogda yalnız yurt dışı turlarda bulunur).
  abroad?: boolean;
  // Panelden kopyalanan tur ve kaynağı (bkz. server/content.mjs).
  custom?: boolean;
  sourceId?: string;
  salesOpen: boolean;
  vehicle: Vehicle;
  name: string;
  subtitle: string;
  category: string;
  duration: string;
  location: string;
  image: string;
  gallery: string[];
  price: number;
  departure: string;
  end: string;
  inquiryOnly: boolean;
  season: string;
  summary: string;
  included: string[];
  excluded: string[];
  itinerary: { time: string; title: string; text: string }[];
  note: string;
  // Gerekli belgeler ve önemli notlar (yurt dışı turlarında kimlik, pasaport...).
  documents?: string[];
  minParticipants?: number;
  minNoticeHours?: number;
  // Oda dağılımı ve çocuk fiyatı (panelden; bkz. lib/stay.ts).
  rooms?: RoomsConfig;
  // Konaklamalı tur: sitede her yolcunun doğum tarihi zorunlu (sunucu hesaplar).
  birthDateRequired?: boolean;
  childPrice?: ChildPriceConfig;
  // Gruba özel tur: listelenmez, yalnız bağlantıyla açılır.
  privateTour?: PrivateTourConfig;
  source: string;
};
export type Story = {
  id: string;
  tourId: string;
  title: string;
  image: string;
  location: string;
  scenes: {
    title: string;
    text: string;
    image?: string;
    video?: string;
    motion?: "snow";
  }[];
};
export type VehicleModel = {
  id: string;
  name: string;
  min: number;
  max: number;
  seats: number;
  columns: number;
};
export type Vehicle = {
  modelId?: string;
  id: string;
  name: string;
  passengerSeats: number;
  driverSeats: number;
  guideSeats: number;
  sellableSeats: number;
  layout: (string | number | null)[][];
  description: string;
  // Gövde çizimi: binek, minibüs, midibüs, turizm midibüsü, otobüs.
  shape?: "car" | "van" | "midibus" | "bus" | "coach";
  // Araç sınıfının fotoğrafları; koltuk seçiminde dıştan içe geçişte kullanılır.
  photos?: { exterior: string; interior: string };
  // Sefere filodan bir araç atanmışsa; plaka yalnız panel yanıtlarında gelir.
  unit?: { id: string; name: string; year: number; plate?: string };
};
export type FleetVehicle = {
  id: string;
  plate: string;
  name: string;
  year: number;
  vehicleModel: string;
  passengerSeats: number;
  note: string;
};
export type Catalog = {
  business: {
    name: string;
    phone: string;
    mobile: string;
    mobile2: string;
    email: string;
    address: string;
    mapsUrl: string;
    instagram: string;
    facebook: string;
    whatsapp: string;
    whatsappLabel: string;
    hours: string;
    tursabNo: string;
    founded: number;
    legalName: string;
    legalNameShort: string;
    licenseGroup: string;
    mersis: string;
    taxOffice: string;
    taxNo: string;
    tradeRegistry: string;
    tradeRegistryNo: string;
    chamber: string;
    chamberNo: string;
    kep: string;
  };
  features: { icon: string; title: string; text: string; rating?: boolean }[];
  services: {
    id: string;
    title: string;
    image: string;
    imageAlt?: string;
    text: string;
    // Hizmet sayfasındaki araç kartları; ilk fotoğraf kapak (panelden düzenlenir).
    vehicles?: { name: string; photos: string[] }[];
  }[];
  fleet: {
    note: string;
    tourism: string[];
    vip: string[];
    perks: string[];
    slides?: { label: string; photo: string }[];
  };
  cancellationPolicy: string;
  tours: Tour[];
  stories: Story[];
  vehicle: Vehicle;
  vehicleModels: VehicleModel[];
  photoCredits: {
    id: string;
    path: string;
    title: string;
    author: string;
    license?: string;
    licenseUrl?: string;
    source?: string;
    changes: string;
  }[];
  // İngilizce sürüm metinleri (server/catalog-en.mjs).
  translations?: { en: Record<string, any> };
  payment: {
    enabled: boolean;
    message: string;
    test?: boolean;
    // Vakıfbank: kart sitenin formunda alınır, 3D Secure ile bankada doğrulanır.
    cardForm?: boolean;
    // Ödeme kapalıyken kart ekranının önizlemesi (PAYMENT_PREVIEW=1).
    preview?: boolean;
    simulator?: boolean;
    depositPercent?: number;
  };
  preview: boolean;
  demo?: boolean;
  // Sitenin en üstündeki duyuru şeridi (panelden; kapalıyken null).
  announcement?: { text: string; textEn: string; link: string } | null;
  turnstileSiteKey?: string | null;
  // Meta Pikseli kimliği (sunucuda META_PIXEL_ID); yoksa piksel ve çerez bandı kapalı.
  metaPixelId?: string | null;
  // Google Ads dönüşüm etiketi (sunucuda GOOGLE_ADS_ID + GOOGLE_ADS_LABELS); yoksa kapalı.
  googleAds?: GoogleAdsConfig | null;
};
export type GoogleAdsConversion = "purchase" | "lead" | "contact";
export type GoogleAdsConfig = {
  id: string;
  labels: Partial<Record<GoogleAdsConversion, string>>;
};
export type Departure = {
  id: string;
  tour_id: string;
  date: string;
  // Geçerli kişi başı fiyat (özel fiyat yoksa turun fiyatı).
  price: number;
  // Bu sefere özel fiyat; null ise sefer tur fiyatını izler.
  custom_price: number | null;
  active: number;
  available: number;
  start_time: string;
  pickup: string;
  guide_name: string;
  guide_phone: string;
  vehicle_id?: string;
  vehicle: Vehicle;
  // Aynı tarihteki ek araçlar: group_id 1. aracın id'si, vehicle_no 1, 2, 3…
  group_id?: string;
  vehicle_no?: number;
  // Panel: online satışa kapalı koltuklar ve bunların boş olanlarının sayısı.
  closed_seats?: number[];
  closed?: number;
  // Halka açık liste: tarihin satışı açık araçları (sırayla) ve boş yerleri.
  vehicles?: { id: string; available: number }[];
  // Panel listesi: online satış şu an açık mı (tarih geçmemiş, aktif, kesim saatinden önce).
  salesOpen?: boolean;
  // Satış modu: sales_mode null ise turun moduna uyar; demand = talep toplayan tarih.
  sales_mode?: "demand" | "online" | null;
  mode?: "demand" | "online";
  demand?: boolean;
};
// Seferi olmayan iş satırı (panelden özel iş, online transferin bir bacağı): günlük operasyon
// ve sefer planı için (server/workflow.mjs services).
export type ServiceJob = {
  id: string;
  reference: string;
  // extra: tur rezervasyonuna eklenen hizmet; tour_transfer: sitede turla birlikte alınan transfer.
  kind: "custom" | "transfer" | "extra" | "tour_transfer";
  type: string;
  title: string;
  date: string;
  // Tura ek işlerde boş (saati kayıtta yok).
  time: string;
  endDate: string | null;
  endTime: string | null;
  route: string;
  vehicle: string;
  pax: number;
  name: string;
  phone: string;
  status: string;
  // Rehbere gönderilmez.
  balanceDue?: number;
  checkedIn: boolean;
  // Özel işte ekip bildirimi (gün önce; 0 = yok); online transferde null (genel ayar geçerli).
  reminderDays?: number | null;
};
// Dış transfere verilen iş (/admin/external-jobs); tutarlar kuruş.
export type ExternalJob = {
  reference: string;
  type: string;
  title: string;
  date: string;
  time: string;
  route: string;
  name: string;
  status: string;
  company: string;
  total: number;
  cost: number;
  paid: number;
  due: number;
  paidAt: number | null;
};
// Ekip bildirimi seçenekleri (server/custom-job.mjs REMINDER_DAY_OPTIONS ile aynı).
export const REMINDER_DAY_OPTIONS = [0, 1, 2, 3, 4, 5, 7, 10, 14];
export const reminderLabel = (days: number) =>
  days === 0 ? "Bildirim yok" : days === 1 ? "1 gün önce" : `${days} gün önce`;
// "closed": satışa kapalı koltuk; yalnız panelde gelir (müşteriye "occupied").
export type Seat = { number: number; status: "occupied" | "available" | "closed" };
export type Hold = { token: string; seats: number[]; expiresAt: number };
export type PassengerDetail = {
  nationality: string;
  idNumber: string;
  gender: "K" | "E";
  // YYYY-AA-GG; konaklamalı turda zorunlu, diğerlerinde isteğe bağlı.
  birthDate?: string;
};
// Panelden yapılan manuel indirim (server/discounts.mjs). Tutar kuruş; yüzde girildiyse bilgi amaçlı.
export type ManualDiscount = {
  id: string;
  amount: number;
  percent: number | null;
  reason: string;
  created_at: number;
  created_by: { id: string | null; name: string } | null;
};
// Fatura bilgisi (server/invoice-info.mjs). Müşteri yanıtlarında yalnız type ve title gelir.
export type InvoiceInfo =
  | { type: "individual" }
  | {
      type: "company";
      title: string;
      taxNo: string;
      taxOffice: string;
      address: string;
      district: string;
      city: string;
    };
export type Reservation = {
  // Canlıda kesilip imzalanmış her online kart ödemesinin faturası (ödeme başına bir kayıt).
  invoice?: {
    invoices: {
      id: string;
      number: string | null;
      amount: number;
      issued_at: string | null;
    }[];
  };
  invoice_info?: InvoiceInfo | { type: "company"; title: string } | null;
  ticket_token: string;
  // Onaylanan yasal belgeler (server/legal.mjs); Türkçe düz metin.
  pre_info_text?: string | null;
  contract_text?: string | null;
  // Panelden eklenen kayıtta kimliği alınmamış yolcu null olur.
  passenger_details?: (PassengerDetail | null)[];
  ticketUrl?: string;
  qrDataUrl?: string;
  net_paid?: number;
  payment_mode?: "deposit" | "full" | "on_tour";
  paid_total?: number;
  refunded_total?: number;
  balance_due?: number;
  start_time?: string;
  pickup?: string;
  guide_name?: string;
  cancellation_requested_at?: number;
  // İptalin nedeni ve açıklaması (yalnız panelde gelir; eski iptallerde yok).
  cancellation?: { reason: string | null; note: string; at: number; by: { name: string } | null };
  // Müşteri iptal ederse iptal ve iade koşullarına göre iade (server/app.mjs customerReceipt).
  cancellation_quote?: {
    net_paid: number;
    refund: number;
    retained: number;
    non_refundable?: number;
    agency_decides?: boolean;
    late: boolean;
    free_until: number;
    refund_days: number;
  };
  checked_in_at?: number;
  created_at?: number;
  notes?: string;
  // Müşterinin rezervasyonda yazdığı yolculuk bilgileri (isteğe bağlı).
  pickup_address?: string;
  children?: { ages: string; seat: boolean } | null;
  customer_note?: string;
  source?: string;
  ledger?: {
    id: string;
    kind: string;
    amount: number;
    method: string;
    external_reference: string;
    note?: string;
    recorded_by?: { id: string | null; name: string } | null;
    created_at?: number;
  }[];
  vehicle?: Vehicle | null;
  // Turun seferi aynı tarihte birden çok araçlıysa (panel yanıtında): aracın sırası,
  // gruptaki araç sayısı ve plaka (araç atanmadıysa boş).
  vehicle_no?: number;
  vehicle_count?: number;
  vehicle_plate?: string;
  subtotal?: number;
  discount_amount?: number;
  discount_percent?: number;
  // Panelden yapılan manuel indirimlerin toplamı (müşteriye de gelir).
  manual_discount_amount?: number;
  // Manuel indirim satırları: açıklama ve yapan yalnız panel yanıtında (müşteriye gelmez).
  manual_discounts?: ManualDiscount[];
  // Sözleşmenin kurulduğu an (onayda); geri almada panel uyarısı için.
  contract_at?: number | null;
  // Oda/çocuk dökümü (konaklamalı turda; ayar kapalıysa null).
  party?: Party | null;
  coupon_id?: string | null;
  // Kullanılan üyelik kuponu (panel yanıtında; kupon yoksa null).
  coupon?: {
    kind: "percent" | "amount";
    percent: number;
    amount: number;
    source: string;
  } | null;
  transfer?: PricedTransfer | null;
  transfer_amount?: number;
  // Turdan bağımsız online transfer: koltuk yok (seats boş), kişi ve güzergâh ayrıntısı.
  kind?: "transfer" | "custom";
  // Özel iş (panelden açılır): tür, başlık, güzergâh ve araç. Acentenin iç notu müşteriye gelmez.
  custom_job?: {
    type: "private_transfer" | "vehicle_rental" | "other";
    title: string;
    pickup: string;
    destination?: string | null;
    vehicle?: string | null;
    endDate?: string | null;
    endTime?: string | null;
    // Ekip bildirimi: işten kaç gün önce (0 = yok).
    reminderDays?: number;
    // Dış transfere verilen tutar (kuruş; 0 = yok). Ciroya girmez.
    externalCost?: number;
    // İşin verildiği firma / şoför ve ona yapılan ödemenin işareti (işaretlendiği andaki tutarla).
    externalCompany?: string;
    externalPaid?: { amount: number; at: number } | null;
  };
  // Tura sonradan eklenen ek hizmetler (kimin eklediği müşteriye gelmez) ve sunucunun
  // yazdığı satırlar ("(iptalde iade edilmez)" ibaresi dahil).
  extras?: {
    id?: string;
    created_by?: { id: string | null; name: string } | null;
    type: "private_transfer" | "accommodation" | "other";
    label: string;
    amount: number;
    nonRefundable: boolean;
    date?: string;
  }[];
  extras_amount?: number;
  // Müşterinin dili (e-posta ve bilet); panelden açılan özel işte seçilir.
  lang?: "tr" | "en";
  extra_lines?: string[];
  extra_lines_en?: string[];
  pax?: number;
  tourName?: string;
  transfer_booking?: TransferBooking | null;
  // Yolcu çıkarmada kesilen kapora payı; toplama dahildir.
  cancellation_fee?: number;
  reference: string;
  departure_id: string;
  email: string;
  name: string;
  phone: string;
  passengers: string[];
  seats: number[];
  total: number;
  deposit: number;
  status: string;
  date: string;
  tourId: string;
  expires_at: number;
};
export type Hotel = {
  id: string;
  name: string;
  location: string;
  description: string;
  amenities: string[];
  image: string | null;
  active: number;
};
export type Review = {
  id: string;
  author: string;
  authorUrl: string | null;
  avatar: string | null;
  text: string;
  rating: number;
  date: string;
  url: string;
  tourIds: string[];
  relativeDate?: string;
};
export type ReviewsResponse = {
  status: string;
  reviews: Review[];
  rating: number | null;
  total: number | null;
  mapsUrl: string;
  sort: string | null;
  fetchedAt?: string;
  scope?: "all" | "tour" | "agency";
  terms?: { term: string; exact: boolean }[];
  // Tur kapsamında metninde tur kelimesi geçen yorum sayısı (gerisi panelden eşlenmiş).
  textMatched?: number;
  // Tur sayfasında acentenin onayladığı katılımcı yorumları.
  verified?: VerifiedReview[];
};
export type VerifiedReview = {
  id: string;
  name: string;
  rating: number;
  text: string;
  date: string;
};
export const currency = (value: number) =>
  new Intl.NumberFormat(localeOf(), {
    style: "currency",
    currency: "TRY",
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 0,
  }).format(value / 100);
// Fiyatı henüz girilmemiş tur (price 0): tutar yerine "Fiyat için arayın" gösterilir.
export const hasPrice = (value: number | undefined) => Number(value) > 0;
export const dateLabel = (s: string) =>
  new Date(s + "T12:00:00").toLocaleDateString(localeOf(), {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
export const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
// Rehber yazısı (server/articles.mjs). body yalnız yazı sayfasında gelir.
export type Article = {
  id: string;
  slug: string;
  title: string;
  summary: string;
  category: "aktivite" | "rehber" | "kultur";
  cover: string;
  tourIds: string[];
  publishedAt: number | null;
  updatedAt: number;
  body?: string;
  // Gösterilen dil (/en'de İngilizcesi yoksa "tr" gelir) ve paneldeki İngilizce sürüm.
  lang?: "tr" | "en";
  en?: { title: string; summary: string; body: string } | null;
  status?: "draft" | "published";
  author?: string | null;
};
export const ARTICLE_CATEGORIES: Record<Article["category"], string> = {
  aktivite: "Aktivite",
  rehber: "Gezi rehberi",
  kultur: "Tarih ve kültür",
};
// Seferin varsayılan buluşma bilgisi (sunucudaki server/departures.mjs ile aynı).
export const DEFAULT_PICKUP =
  "Kars merkezde ev, otel ve yakın noktalardan alıp bırakma";

// Otomatik fatura (server/invoicing.mjs): kayıt ödeme başınadır. Tutarlar kuruştur.
export type InvoiceStatus =
  | "queued"
  | "sending"
  | "dry"
  | "draft"
  | "issued"
  | "manual"
  | "failed"
  | "manual_issued"
  | "superseded"
  | "void"
  | "refunded"
  | "pre_launch";
export type InvoiceDocType = "earsiv" | "efatura";
// Kalem: matrah (net), KDV oranı ve KDV; ödemeye oranla bölünmüş tutarlar.
export type InvoiceLine = {
  name?: string;
  rate?: number;
  net?: number;
  vat?: number;
  gross?: number;
  discount?: number;
};
export type InvoiceRowAction = "retry" | "queue" | "manual" | "pdf" | "checked";
// Rezervasyon kartındaki fatura satırı (bir kart ödemesi).
export type InvoiceRow = {
  id: string;
  status: InvoiceStatus;
  doc_type: InvoiceDocType | null;
  env: "test" | "production";
  number: string | null;
  amount: number | null;
  payment_at: number | null;
  issued_at: number | null;
  last_error: string | null;
  draft_stale: boolean;
  lines: InvoiceLine[] | null;
  note: string | null;
  // Kural öncesi eski kayıt NES'e yüklenmeye başlamıştı: NES Portal'da kontrol bekler.
  nes_check: boolean;
  actions: InvoiceRowAction[];
};
export type InvoiceRefund = {
  billedOnline: number;
  refundedOnline: number;
  // Düzeltme bekleyen iade ("Düzeltildi" ile kapanır).
  pending: number;
};
export type InvoiceCardData = {
  invoices: InvoiceRow[];
  refund: InvoiceRefund;
  actions: ("corrected" | "edit_info")[];
};
export type InvoiceBuyer = {
  type: "company" | "individual";
  name: string;
  taxNo?: string;
  taxOffice?: string;
};
// Faturalar listesinin satırı (GET /api/admin/invoices).
export type InvoiceListRow = {
  id: string;
  issued_at: number | null;
  payment_at: number | null;
  number: string | null;
  reference: string;
  buyer: InvoiceBuyer | null;
  doc_type: InvoiceDocType | null;
  amount: number | null;
  vat: number | null;
  status: InvoiceStatus;
  env: "test" | "production";
};
export type InvoiceList = {
  rows: InvoiceListRow[];
  // Süzgece uyan bütün kayıtların toplamı (yalnız bu sayfanın değil).
  total: { count: number; amount: number; vat: number };
  // Süzgece uyan kayıtlardan yalnız kesilmiş ve elle kesilmiş faturaların toplamı (taslak hariç).
  billed: { count: number; amount: number; vat: number };
  page: number;
  pages: number;
};
// Satır ayrıntısı (GET /api/admin/invoices/:id).
export type InvoiceDetail = InvoiceListRow & {
  lines: InvoiceLine[] | null;
  payment: {
    method: string | null;
    at: number | null;
    amount: number | null;
  } | null;
  uuid: string | null;
  last_error: string | null;
  note: string | null;
  nes_check: boolean;
  pdf: boolean;
  correction:
    | (InvoiceRefund & {
        acknowledged: number;
        last: {
          note: string | null;
          by: { name?: string } | null;
          at: number;
        } | null;
      })
    | null;
};
// Faturalar "Kontrol" (GET /api/admin/invoices/reconcile): online kart ödemesi başına fatura
// durumu. auto: kendi otomatik faturası (kesilmiş ya da elle kesilmiş); matched: NES'te elle
// kesilmiş tek fatura; pending: aday yok ya da kendi taslağımız NES Portal onayı bekliyor (draft);
// unsure: emin olunamayan aday (bkz. ReconcileReason).
export type ReconcileState = "auto" | "matched" | "pending" | "unsure";
// "Emin değilim"in nedeni: referansla bulunan belgenin tutarı farklı, birden çok aday, belge başka
// ödemeyle de eşleşiyor, aynı kişinin aynı tutarda nakit/havale ödemesi var.
export type ReconcileReason =
  | "amount_mismatch"
  | "multiple_candidates"
  | "shared_document"
  | "other_payment_same_amount";
export type ReconcileMatch = {
  uuid: string;
  number: string | null;
  doc_type: InvoiceDocType;
  // Belge tarihi (YYYY-AA-GG); onaylı eşleşmede yok.
  issue_date: string | null;
  payable: number | null;
  buyer_name: string | null;
  confidence: "reference" | "heuristic" | "confirmed";
};
export type ReconcileRow = {
  payment_id: string;
  reference: string | null;
  amount: number;
  payment_at: number;
  buyer: InvoiceBuyer | null;
  state: ReconcileState;
  // Yalnız unsure satırda.
  reason: ReconcileReason | null;
  // Kendi taslağımız NES Portal'da onay bekliyor (pending satırda; Kesildi sayılmaz).
  draft: boolean;
  // Rezervasyonun kartla iade edilen toplamı (kuruş).
  refunded: number;
  // Rezervasyon toplamı (kuruş): "Bu fatura"da tutar karşılaştırması için.
  reservation_total: number | null;
  // Kendi fatura kaydı (auto ve taslak).
  invoice: {
    id: string;
    number: string | null;
    doc_type: InvoiceDocType | null;
    status: InvoiceStatus;
    pdf: boolean;
  } | null;
  matches: ReconcileMatch[];
};
export type ReconcileData = {
  from: string;
  to: string;
  // refresh=1 istendi ve NES listesi yeniden çekildi (süreç başına 30 saniyede bir).
  refreshed: boolean;
  // NES listesi sayfa sınırına takıldı: bazı faturalar karşılaştırılmadı.
  truncated: boolean;
  // Referans araması 50 ödemeyle sınırlandı.
  search_limited: boolean;
  counts: { issued: number; pending: number; unsure: number };
  groups: {
    issued: ReconcileRow[];
    pending: ReconcileRow[];
    unsure: ReconcileRow[];
  };
};
// NES'teki (elle kesilmiş) faturanın panel PDF yolu.
export const nesPdfPath = (m: { doc_type: InvoiceDocType; uuid: string }) =>
  "/admin/invoices/nes/" +
  (m.doc_type === "efatura" ? "einvoice" : "earchive") +
  "/" +
  encodeURIComponent(m.uuid) +
  "/pdf";
// Panelde fatura durumlarının adları.
export const INVOICE_STATUS: Record<InvoiceStatus, string> = {
  queued: "Sırada",
  sending: "Sırada",
  dry: "Kuru (anahtar yok)",
  draft: "Taslak, NES'te onay bekliyor",
  issued: "Kesildi",
  failed: "Hata",
  manual: "Elle kesilmeli",
  manual_issued: "Elle kesildi",
  superseded: "Kural öncesi (gönderilmedi)",
  void: "Ödeme kaydı yok",
  refunded: "Faturalanmadan iade edildi",
  pre_launch: "Açılıştan önce",
};
export const INVOICE_DOC: Record<InvoiceDocType, string> = {
  efatura: "e-Fatura",
  earsiv: "e-Arşiv",
};
// Kapanmış kayıtlar: NES'e gönderilmez, işlem yapılmaz (NES kontrolü bekleyen eski kayıt hariç).
export const INVOICE_CLOSED: InvoiceStatus[] = [
  "superseded",
  "void",
  "refunded",
];
export const invoiceStatusLabel = (x: {
  status: InvoiceStatus;
  nes_check?: boolean;
}) =>
  x.status === "superseded" && x.nes_check
    ? "Kural öncesi — NES Portal'da kontrol edin"
    : INVOICE_STATUS[x.status] || x.status;
// Durum etiketinin rengi (.status-tag): kesilen yeşil, ilgilenilmesi gereken kırmızı, kapanan gri,
// süreçte olan (sırada, taslak, kuru) varsayılan hardal.
export const invoiceStatusTone = (x: {
  status: InvoiceStatus;
  nes_check?: boolean;
}) =>
  x.status === "issued" || x.status === "manual_issued"
    ? "status-confirmed"
    : x.status === "failed" ||
        x.status === "manual" ||
        (x.status === "superseded" && x.nes_check)
      ? "status-alert"
      : INVOICE_CLOSED.includes(x.status)
        ? "inactive"
        : "";
// Fatura kaydının panel yolu (işlemler ve PDF kayıt kimliğiyle çalışır).
export const invoicePath = (id: string) =>
  "/admin/invoices/" + encodeURIComponent(id);
// Fatura ve ödeme anı (İstanbul saatiyle): "21 Ara 2026 14:05".
export const invoiceStamp = (ms: number | null | undefined) =>
  ms
    ? new Date(ms).toLocaleString("tr-TR", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/Istanbul",
      })
    : "";
