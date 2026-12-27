import { randomUUID } from "node:crypto";
import { cancelInputSchema } from "./cancellations.mjs";
import { tourIdSchema } from "./tour-id.mjs";
import { isIP } from "node:net";
import express from "express";
import QRCode from "qrcode";
import compression from "compression";
import { attachAdvancedApi, receipt, siteBase } from "./advanced-api.mjs";
import { attachTransferApi } from "./transfer-api.mjs";
import { attachInvoicingApi } from "./invoicing-api.mjs";
import { readFileSync } from "node:fs";
const photoCredits = JSON.parse(
  readFileSync(new URL("./photo-credits.json", import.meta.url), "utf8"),
);
const androidRelease = (() => {
  try {
    return JSON.parse(readFileSync(new URL("./android-release.json", import.meta.url), "utf8"));
  } catch {
    return {};
  }
})();
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { invoiceInfoSchema } from "./invoice-info.mjs";
import {
  business,
  tours,
  stories,
  vehicle,
  features,
  services,
  fleet,
  cancellationPolicy,
} from "./catalog.mjs";
import { createChatService } from "./chat.mjs";
import { attachSeoRoutes } from "./seo.mjs";
import { roleAllows, ROLES } from "./admin-auth.mjs";
import { createStorage, MEDIA_LIMITS } from "./storage.mjs";
import { createBackup } from "./backup.mjs";
import { vehicleModels, fleetVehicles } from "./operations.mjs";
import { birthDate, birthDateRequired, passengerDetail } from "./passenger-id.mjs";
import {
  preInfoText,
  contractText,
  cancellationRules,
  cancellationQuote,
  isLateBooking,
  freeCancelDays,
  REFUND_DAYS,
} from "./legal.mjs";
import { announcement, currentEn, emptyPrivateTour, EN_FIELDS, TOUR_SLUG } from "./content.mjs";
import { emptyChildPrice, emptyRooms, partyChoiceSchema, priceParty } from "./stay.mjs";
import { attachSocialAuth, cookieValue } from "./social-auth.mjs";
import { createTurnstile } from "./turnstile.mjs";
import { fcmHint, webPushEndpointOk } from "./push.mjs";
import { normalizeInstagramUrl, createInstagramFeed } from "./instagram.mjs";
import { AppError, REQUEST_STATUS } from "./store.mjs";
import { BUDGETS, ROOM_TYPES } from "./requests.mjs";
import { createReviewsService } from "./reviews.mjs";
import {
  createPayments,
  depositFor,
  DEPOSIT_PERCENT,
  VAKIFBANK_RETURN_PATH,
} from "./payments.mjs";
import { attachBankSimulator } from "./bank-simulator.mjs";
import { ARTICLE_CATEGORIES } from "./articles.mjs";
import { priceTransfer, transferChoiceSchema, transferConfigSchema } from "./transfer.mjs";
import { tripInfoSchema } from "./trip-info.mjs";
import { extraInputSchema, nonRefundableAmount } from "./extras.mjs";
const clean = z.string().trim().min(2).max(100),
  email = z.string().trim().email().max(254),
  phone = z
    .string()
    .trim()
    .min(10)
    .max(24)
    .regex(/^[+\d\s()-]+$/);
// Referanslar "RK-" + onaltılık rakamdır; O harfi hiç geçmez. Biletten elle
// yazılırken karışan O, sıfıra çevrilir; boşluklar atılır.
const referenceInput = z
  .string()
  .trim()
  .min(3)
  .max(30)
  .transform((s) => s.replace(/\s+/g, "").toUpperCase().replace(/O/g, "0"));
const ymd = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (s) =>
      !Number.isNaN(new Date(s + "T12:00:00Z").getTime()) &&
      new Date(s + "T12:00:00Z").toISOString().slice(0, 10) === s,
    "Geçerli bir tarih seçin.",
  );
const requestSchema = z
  .object({
    // message: iletişim sayfasındaki "Bize yazın"; tarih ve kişi sayısı sorulmaz.
    kind: z.enum(["hotel", "tour-info", "private-tour", "vehicle", "message"]),
    name: clean,
    email,
    phone,
    checkIn: ymd.optional(),
    checkOut: ymd.optional(),
    guests: z.number().int().min(1).max(50).optional(),
    hotelId: z.string().uuid().optional(),
    // Tur sayfasından gelen talepte (konaklama, tur bilgisi) tourId de olur.
    tourId: tourIdSchema.optional(),
    rooms: z.number().int().min(1).max(20).optional(),
    roomType: z.enum(Object.keys(ROOM_TYPES)).optional(),
    children: z.number().int().min(0).max(20).optional(),
    budget: z.enum(Object.keys(BUDGETS)).optional(),
    notes: z.string().trim().max(2000).default(""),
    consent: z.literal(true),
  })
  .superRefine((r, ctx) => {
    if (r.kind === "message") {
      if (r.notes.length < 2)
        ctx.addIssue({
          code: "custom",
          path: ["notes"],
          message: "Mesajınızı yazın.",
        });
      return;
    }
    if (!r.checkIn)
      ctx.addIssue({
        code: "custom",
        path: ["checkIn"],
        message: "Bir tarih seçin.",
      });
    if (r.guests === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["guests"],
        message: "Kişi sayısını yazın.",
      });
  })
  .refine(
    (r) => !r.checkIn || r.checkIn >= new Date().toISOString().slice(0, 10),
    {
      message: "Gelecek bir tarih seçin.",
    },
  )
  .refine((r) => r.kind !== "tour-info" || r.tourId, {
    message: "Bilgi almak istediğiniz turu seçin.",
  })
  .refine((r) => r.kind !== "hotel" || (r.checkOut && r.checkOut > r.checkIn), {
    message: "Çıkış tarihi giriş tarihinden sonra olmalıdır.",
  });
// Rezervasyonun son adımındaki zorunlu onay kutuları (her biri ayrı).
const legalConsents = z
  .object({
    preInfo: z.literal(true),
    contract: z.literal(true),
    cancellation: z.literal(true),
    privacy: z.literal(true),
  })
  .strict();
const bookingSchema = z.object({
  holdToken: z.string().regex(/^[a-f0-9]{48}$/),
  name: clean,
  email,
  phone,
  passengers: z.array(clean).min(1).max(53),
  // Her yolcu için kimlik bilgisi (yolcu adlarıyla aynı sırada). Üye, kayıtlı
  // yol arkadaşını yalnız kimliğiyle (companionId) seçebilir; sunucu doldurur.
  passengerDetails: z
    .array(
      z.union([
        // Konaklamalı turda kayıtlı yol arkadaşının doğum tarihi formda ayrıca girilir.
        z.object({ companionId: z.string().uuid(), birthDate: birthDate.optional() }).strict(),
        passengerDetail,
      ]),
    )
    .min(1)
    .max(53),
  paymentMode: z.enum(["deposit", "full"]),
  // Ayrı ayrı işaretlenen onay kutuları: ön bilgilendirme formu, tur hizmet
  // sözleşmesi, iptal-iade koşulları ve KVKK aydınlatma metni. Hepsi zorunlu.
  consents: legalConsents,
  // Birden çok yolcuda zorunlu: diğer yolcular adına bilgi girme beyanı.
  othersDeclaration: z.boolean().optional(),
  // İsteğe bağlı ticari elektronik ileti izni (varsayılan kapalı).
  marketingConsent: z.boolean().optional(),
  couponId: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .optional(),
  // İsteğe bağlı transfer (havalimanı / otogar / gar); fiyat sunucuda hesaplanır.
  transfer: transferChoiceSchema.optional(),
  // Konaklamalı turda oda dağılımı ve çocuk sayısı; fiyat sunucuda hesaplanır.
  party: partyChoiceSchema.optional(),
  // İsteğe bağlı yolculuk bilgileri: alınış yeri, çocuklar ve not (fiyatı değiştirmez).
  ...tripInfoSchema,
  // Şirket faturası istenirse unvan, vergi no ve adres; yoksa bireysel.
  invoiceInfo: invoiceInfoSchema().optional(),
});
// Sitedeki görseller: paketlenmiş /images dosyaları veya bucket'a yüklenen /media dosyaları.
const localImage = /^(\/images\/(?:[\w-]+\/)*[\w-][\w.-]*|\/media\/[a-f0-9-]{36}\.(jpg|png|webp|avif))$/;
const localVideo = /^(\/videos\/[A-Za-z0-9_-]+\.(mp4|webm)|\/media\/[a-f0-9-]{36}\.(mp4|webm))$/;
// Google Ads dönüşüm ayarı: "AW-123..." kimliği ve "tür:etiket" çiftleri (virgülle).
// Yalnız bilinen türler (satın alma, talep, iletişim) ve düzgün biçimli etiketler
// alınır; kimlik bozuksa ya da hiç etiket yoksa Google etiketi tamamen kapalıdır.
const GOOGLE_ADS_KINDS = new Set(["purchase", "lead", "contact"]);
export function parseGoogleAds(rawId, rawLabels) {
  const id = String(rawId ?? "").trim();
  if (!/^AW-\d{6,15}$/.test(id)) return null;
  const labels = {};
  for (const part of String(rawLabels ?? "").split(",")) {
    const [kind, label] = part.split(":").map((s) => s?.trim());
    if (GOOGLE_ADS_KINDS.has(kind) && /^[A-Za-z0-9_-]{6,64}$/.test(label ?? "")) labels[kind] = label;
  }
  return Object.keys(labels).length ? { id, labels } : null;
}
// Limitler için istemci anahtarı: IPv6'da tek kişi genelde bütün bir /64 bloğa
// sahiptir; adres değiştirerek limit aşılmasın diye /64 öneki kullanılır.
// İstemci IP'si: Railway uç sunucusu X-Real-IP başlığını her istekte gerçek istemci
// adresiyle yeniden yazar (istemcinin gönderdiği kopya ezilir). req.ip ise Railway'in
// iç katmanı yüzünden uç sunucunun adresini verebiliyor; o zaman aynı uçtan geçen
// herkes tek kovayı paylaşır, yeni bağlantı açan da limiti aşar. Başlık yalnız
// TRUST_PROXY=1 iken okunur; CLIENT_IP_HEADER ile değiştirilir, boş bırakılırsa kapanır.
const clientIp = (req) => {
  const header = req.app?.get("client ip header");
  const fromHeader = header ? String(req.headers[header] || "").split(",")[0].trim() : "";
  return (isIP(fromHeader) ? fromHeader : String(req.ip || "")).replace(/^::ffff:/, "");
};
const clientKey = (req) => {
  const ip = clientIp(req);
  if (!ip.includes(":")) return ip;
  const parts = ip.split("::")[0].split(":");
  return parts.slice(0, 4).join(":") + "::/64";
};
// Doğrulama hatasında müşteriye hangi alanın eksik/yanlış olduğu söylenir.
const FIELD_LABELS = {
  name: "ad soyad",
  email: "e-posta adresi",
  phone: "telefon numarası",
  passengers: "yolcu adı",
  nationality: "uyruk",
  idNumber: "kimlik / pasaport numarası",
  gender: "cinsiyet",
  birthDate: "doğum tarihi",
  consents: "sözleşme onay kutuları",
  terms: "sözleşme onay kutusu",
  consent: "onay kutusu",
  holdToken: "koltuk seçimi",
  checkIn: "tarih",
  checkOut: "çıkış tarihi",
  guests: "kişi sayısı",
  pickupAddress: "alınış yeri",
  ages: "çocuk yaşları",
  note: "not",
  // Online transfer formu.
  pax: "kişi sayısı",
  bags: "bagaj sayısı",
  address: "otel / adres",
  flight: "uçuş veya sefer bilgisi",
  // Panelde özel iş formu.
  title: "başlık",
  startDate: "başlangıç tarihi",
  startTime: "başlangıç saati",
  endDate: "bitiş tarihi",
  endTime: "bitiş saati",
  pickup: "alınış yeri",
  destination: "varış / güzergâh",
  vehicle: "araç",
  amount: "tutar",
  paymentMode: "ödeme şekli",
  customerNote: "müşteriye görünen not",
};
// Fatura bilgisi alanları: "address" ve "title" başka formlarda başka anlam taşıdığı için
// yola (invoiceInfo) bakılarak ayrı etiketlenir.
const INVOICE_LABELS = {
  invoiceInfo: "fatura bilgisi",
  type: "fatura türü",
  title: "fatura unvanı",
  taxNo: "vergi kimlik numarası",
  taxOffice: "vergi dairesi",
  address: "fatura adresi",
  district: "fatura ilçesi",
  city: "fatura ili",
};
const validationMessage = (err) => {
  const issue = err.issues[0];
  if (!issue) return "Bilgileri kontrol edin.";
  if (issue.path[0] === "invoiceInfo") {
    const label = INVOICE_LABELS[issue.path[issue.path.length - 1]] || INVOICE_LABELS.invoiceInfo;
    return issue.code === "custom"
      ? issue.message
      : "Bilgileri kontrol edin: " + label + " eksik veya hatalı.";
  }
  const path = issue.path,
    passenger =
      path[0] === "passengers" || path[0] === "passengerDetails" ? Number(path[1]) + 1 : 0,
    key =
      path[0] === "passengers"
        ? "passengers"
        : [...path].reverse().find((k) => typeof k === "string" && FIELD_LABELS[k]),
    // Şemada özel yazılmış Türkçe mesajlar olduğu gibi gösterilir.
    custom = issue.code === "custom";
  if (custom) return (passenger ? passenger + ". yolcu: " : "") + issue.message;
  if (!key) return "Bilgileri kontrol edin.";
  return passenger
    ? "Bilgileri kontrol edin: " + passenger + ". yolcunun " +
        (key === "passengers" ? "ad soyadı" : FIELD_LABELS[key]) + " eksik veya hatalı."
    : "Bilgileri kontrol edin: " + FIELD_LABELS[key] + " eksik veya hatalı.";
};
// Panelde tur kaydı reddedilirse hangi alanın neden reddedildiği yazılır.
const TOUR_LABELS = {
  name: "Tur adı",
  subtitle: "Alt başlık",
  category: "Kategori",
  duration: "Süre",
  location: "Güzergâh",
  season: "Sezon",
  departure: "Hareket saati",
  end: "Dönüş saati",
  price: "Başlayan fiyat",
  summary: "Özet",
  image: "Kapak fotoğrafı",
  gallery: "Galeri",
  included: "Fiyata dahil",
  excluded: "Fiyata dahil değil",
  itinerary: "Program",
  note: "Not",
  documents: "Gerekli belgeler",
  minParticipants: "Asgari katılımcı sayısı",
  minNoticeHours: "İptal bildirim süresi",
  cardLabel: "Kart şeridi yazısı",
  rooms: "Oda fiyatları",
  childPrice: "Çocuk fiyatı",
  privateTour: "Özel tur",
};
// Nesne alanlarının alt etiketleri (rooms.single → "Tek kişilik oda farkı").
const NESTED_LABELS = {
  rooms: { single: "Tek kişilik oda farkı", triple: "Üç kişilik oda indirimi" },
  childPrice: { maxAge: "Çocuk yaş sınırı", infantMaxAge: "Bebek yaş sınırı", value: "Çocuk fiyatı / indirimi" },
  privateTour: { groupName: "Özel tur grup adı", priceText: "Özel tur fiyat metni" },
};
const STEP_LABELS = { time: "saati", title: "başlığı", text: "açıklaması" };
const LIST_ITEMS = {
  gallery: "fotoğraf",
  included: "madde",
  excluded: "madde",
  itinerary: "adım",
  documents: "madde",
};
const tourIssueMessage = (issue) => {
  // İngilizce alanlar (en.name, en.itinerary.0.title...) aynı etiketle, "İngilizce" önekiyle.
  if (issue.path[0] === "en" && issue.path.length > 1) {
    const inner = tourIssueMessage({ ...issue, path: issue.path.slice(1) });
    return "İngilizce " + inner[0].toLocaleLowerCase("tr-TR") + inner.slice(1);
  }
  const [field, index, part] = issue.path;
  if (issue.code === "custom" || !TOUR_LABELS[field]) return issue.message;
  if (NESTED_LABELS[field]) {
    const label = NESTED_LABELS[field][index] || TOUR_LABELS[field];
    if (issue.origin === "string" && issue.code === "too_big")
      return `${label} en fazla ${issue.maximum} karakter olabilir.`;
    return `${label} geçersiz.`;
  }
  let label = TOUR_LABELS[field];
  if (index !== undefined) label += `, ${index + 1}. ${LIST_ITEMS[field]}`;
  if (STEP_LABELS[part]) label += " " + STEP_LABELS[part];
  if (issue.code === "invalid_format") return `${label}: ${issue.message}`;
  if (issue.origin === "string" && issue.code === "too_big")
    return `${label} en fazla ${issue.maximum} karakter olabilir.`;
  if (issue.origin === "string" && issue.code === "too_small")
    return issue.minimum === 1
      ? `${label} boş bırakılamaz.`
      : `${label} en az ${issue.minimum} karakter olmalı.`;
  if (issue.origin === "array" && issue.code === "too_big")
    return `${label} en fazla ${issue.maximum} ${LIST_ITEMS[field]} olabilir.`;
  return `${label} geçersiz.`;
};
// Herkese açık sefer bilgisinde rehberin adı/telefonu yer almaz (yalnız yönetim ve bilette).
// Plaka da yalnız panelde: halka açık seferde araç adı ve yılı kalır.
// Rehber, plaka ve satışa kapalı koltuk bilgisi halka açık yanıta girmez.
// eslint-disable-next-line no-unused-vars
const publicDeparture = ({ guide_name, guide_phone, closed_seats, closed, group_available, ...d }) => {
  const plate = d.vehicle?.unit?.plate;
  if (!plate) return d;
  const { plate: _, ...unit } = d.vehicle.unit;
  return { ...d, vehicle: { ...d.vehicle, unit } };
};
export function createApp(
  store,
  {
    env = process.env,
    reviewsService = createReviewsService(env),
    chatService = createChatService(env, null, {
      store,
    }),
    socialFetch = fetch,
    bankFetch = null,
    instagramFeed = createInstagramFeed({
      env,
      settings: store.instagramSettings,
    }),
    storage = createStorage({ env, db: store.db }),
    backup = createBackup({ env, db: store.db, notifications: store.notifications, clock: store.clock || Date.now }),
    turnstile = createTurnstile(env),
  } = {},
) {
  const payments = createPayments(store.db, {
      clock: store.clock || Date.now,
      workflow: store.workflow,
      notifications: store.notifications,
      env,
      bankFetch,
    }),
    paymentStatus = payments.config;
  // Turdan önceki hatırlatma e-postası: kalan bakiye varsa güvenli ödeme bağlantısı.
  // Yalnız tam adresli (PUBLIC_BASE_URL) bağlantı e-postaya girer.
  store.workflow.useBalanceLink?.(async (r) => {
    if (!payments.provider || !payments.dueAmount(r)) return null;
    const link = await payments.paymentLink(r),
      url = link.startsWith("/") ? String(env.PUBLIC_BASE_URL || "").replace(/\/$/, "") + link : link;
    return /^https?:\/\//.test(url) ? url : null;
  });
  // Giriş denemesi sınırları: IP başına limite ek olarak hesap (e-posta) başına ve
  // IP'den bağımsız toplam sınır; sahte X-Forwarded-For ile dağıtık deneme işe yaramaz.
  const failures = new Map();
  const tooManyFailures = (key, max) => {
    const f = failures.get(key);
    return f && f.reset > Date.now() && f.n >= max;
  };
  const recordFailure = (key) => {
    const now = Date.now();
    const f = failures.get(key);
    if (!f || f.reset < now) failures.set(key, { n: 1, reset: now + 15 * 60 * 1000 });
    else f.n++;
    if (failures.size > 20000)
      for (const [k, v] of failures) if (v.reset < now) failures.delete(k);
  };
  // Çok sayıda hatalı deneme girişi tümden kapatmaz (aksi halde saldırgan herkesi
  // dışarıda bırakabilirdi): fn(throttled) bu durumda daha sıkı bir yol izler.
  // Yönetici: yalnız parola + geçerli iki adımlı kod geçer. Üye: Turnstile doğrulaması
  // zorunlu; Turnstile kapalıysa hesap başına sınır yine engeller.
  const guardLogin = async (scope, account, fn, { canBypass = false } = {}) => {
    const accountKey = `${scope}:account:${String(account || "").toLowerCase()}`,
      globalKey = `${scope}:global`,
      throttled =
        tooManyFailures(accountKey, 8) || tooManyFailures(globalKey, Number(env.LOGIN_GLOBAL_LIMIT || 200));
    if (throttled && !canBypass)
      throw new AppError(429, "Çok fazla başarısız giriş denemesi. 15 dakika sonra tekrar deneyin.");
    try {
      return await fn(throttled);
    } catch (e) {
      if (e instanceof AppError && e.status === 401) {
        recordFailure(accountKey);
        recordFailure(globalKey);
      }
      throw e;
    }
  };
  const app = express(),
    limits = new Map(),
    activeHolds = new Map();
  app.disable("x-powered-by");
  // Yollar birebir eşleşir: /api/admin/USERS veya /api/admin/users/ ayrı yol sayılır (404).
  app.set("case sensitive routing", true);
  app.set("strict routing", true);
  // HTML, JS, CSS ve JSON yanıtları gzip ile sıkıştırılır (görseller zaten sıkıştırılmış).
  app.use(compression({ threshold: 1024 }));
  // Tüm yanıtlar (HTML sayfaları dahil) için güvenlik başlıkları.
  const production = env.NODE_ENV === "production";
  // Meta Pikseli (reklam dönüşü ölçümü): kimlik tanımlıysa ziyaretçinin çerez onayıyla
  // yüklenir. Tanımlı değilse site ve CSP eskisi gibidir.
  const metaPixelId = /^\d{6,20}$/.test(String(env.META_PIXEL_ID ?? "").trim())
    ? String(env.META_PIXEL_ID).trim()
    : null;
  // Piksel betiği connect.facebook.net'ten gelir; olaylar www.facebook.com/tr'ye
  // görsel, sendBeacon/fetch ya da (büyük yükte) gizli form ile gider.
  const meta = metaPixelId ? { script: " https://connect.facebook.net", send: " https://www.facebook.com" } : { script: "", send: "" };
  // Google Ads dönüşüm etiketi (gtag.js): GOOGLE_ADS_ID (AW-...) ve en az bir dönüşüm
  // etiketi (GOOGLE_ADS_LABELS="purchase:...,lead:...,contact:...") tanımlıysa Meta
  // Pikseliyle aynı çerez onayıyla yüklenir. Tanımlı değilse site ve CSP değişmez.
  const googleAds = parseGoogleAds(env.GOOGLE_ADS_ID, env.GOOGLE_ADS_LABELS);
  // Google'ın etiket güvenlik (CSP) rehberindeki Google Ads dönüşüm alan adları; ölçüm
  // istekleri ad., googleads.g. ve td.doubleclick.net gibi alt alan adlarına da gider.
  const gads = googleAds
    ? {
        script:
          " https://www.googletagmanager.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://www.google.com",
        send: " https://www.google.com https://www.google.com.tr https://google.com https://www.googleadservices.com https://*.doubleclick.net https://pagead2.googlesyndication.com https://www.googletagmanager.com",
        frame: " https://td.doubleclick.net https://bid.g.doubleclick.net https://www.googletagmanager.com",
      }
    : { script: "", send: "", frame: "" };
  const csp = [
    "default-src 'self'",
    // Yalnız Cloudflare Turnstile betiği; Instagram gönderileri iframe (frame-src) ile gömülür.
    "script-src 'self' https://challenges.cloudflare.com" + meta.script + gads.script,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "font-src 'self' data:",
    "connect-src 'self'" + meta.send + gads.send,
    "frame-src https://www.google.com https://maps.google.com https://www.instagram.com https://challenges.cloudflare.com" +
      gads.frame,
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "form-action 'self'" + meta.send,
    "object-src 'none'",
  ].join("; ");
  app.use((req, res, next) => {
    req.id = randomUUID();
    res.set({
      "X-Request-Id": req.id,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Frame-Options": "SAMEORIGIN",
      // Kamera yalnız yönetim panelinde (bilet QR okuyucu) açılır.
      "Permissions-Policy": `camera=${req.path === "/yonetim" || req.path.startsWith("/yonetim/") ? "(self)" : "()"}, microphone=(), geolocation=(), payment=()`,
      "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
    });
    // Vite geliştirme sunucusu satır içi betik kullandığı için CSP yalnızca yayında.
    if (production) {
      res.set("Content-Security-Policy", csp);
      if (req.secure)
        res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });
  if (env.TRUST_PROXY === "1") {
    app.set("trust proxy", 1);
    app.set("client ip header", String(env.CLIENT_IP_HEADER ?? "x-real-ip").trim().toLowerCase());
  }
  // CSRF: istek yalnız sitenin kendi adresinden gelebilir. Ayarlı site adresleri her
  // zaman kabul edilir (TRUST_PROXY eksik olsa da https girişi kırılmaz).
  const configuredOrigins = [env.PUBLIC_BASE_URL, env.SITE_URL]
    .map((u) => {
      try {
        return /^https?:\/\//.test(u || "") ? new URL(u).origin : null;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const sameSite = (req) =>
    req.headers.origin === `${req.protocol}://${req.headers.host}` ||
    configuredOrigins.includes(req.headers.origin);
  // Bankanın 3D Secure dönüşü tarayıcıdan form olarak gelir.
  app.use(
    VAKIFBANK_RETURN_PATH,
    express.urlencoded({ extended: false, limit: "16kb" }),
  );
  app.use(
    express.json({
      limit: "32kb",
    }),
  );
  app.use("/api", (req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    });
    // Banka 3D dönüşü başka siteden gelen form gönderimidir; bankayla sunucudan
    // sunucuya onayla korunur.
    const crossSiteForm =
      req.method === "POST" && "/api" + req.path === VAKIFBANK_RETURN_PATH;
    if (req.method !== "GET" && req.method !== "HEAD" && !crossSiteForm) {
      if (req.headers.origin && !sameSite(req))
        return res.status(403).json({
          message: "Bu kaynaktan işlem yapılamaz.",
        });
      if (req.headers["x-rota-client"] !== "web")
        return res.status(403).json({
          message: "Geçersiz istek.",
        });
    }
    const bucket =
        req.path.includes("/admin/login") ||
        (req.path.startsWith("/auth/") && req.method === "POST") ||
        req.path.startsWith("/auth/start/")
          ? "login"
          : req.path === "/chat"
            ? "chat"
            : req.method === "POST" && req.path.startsWith("/payments/card/")
              ? "card"
              : req.method === "POST" && req.path === "/holds"
              ? "hold"
              : req.method === "POST" && (req.path === "/reservations" || req.path === "/transfers/reservations")
                ? "booking"
                : // Yönetim paneli kendi sınırını kullanır: sefer düzenlerken art arda
                  // yüklemeler sitenin genel sınırını doldurup paneli (ve aynı ofis
                  // IP'sindeki müşterileri) kilitlemesin.
                  req.path.startsWith("/admin/")
                  ? "admin"
                  : "api",
      key = clientKey(req) + ":" + bucket,
      now = Date.now();
    let l = limits.get(key);
    if (!l || l.reset < now) {
      l = {
        n: 0,
        reset: now + 15 * 60 * 1000,
      };
      limits.set(key, l);
    }
    l.n++;
    if (
      l.n >
      {
        login: 10,
        chat: 60,
        // Koltuk tutma ve ön rezervasyon, seferleri dolu gösterme amaçlı
        // kötüye kullanıma karşı ayrıca sınırlanır.
        hold: Number(env.HOLD_LIMIT_PER_15MIN || 20),
        booking: Number(env.BOOKING_LIMIT_PER_15MIN || 6),
        // Kart denemesi: çalıntı kart denemelerine karşı IP başına ayrıca sınırlı.
        card: 12,
        admin: Number(env.ADMIN_LIMIT_PER_15MIN || 3000),
        api: 300,
      }[bucket]
    )
      return res
        .status(429)
        .set("Retry-After", String(Math.max(1, Math.ceil((l.reset - now) / 1000))))
        .json({
          message: "Çok fazla istek. Biraz sonra tekrar deneyin.",
        });
    // Reddedilen rezervasyon denemesi (eksik/yanlış bilgi) sınırdan düşülmez;
    // müşteri bilgisini düzeltip yeniden gönderirken "çok fazla istek"e takılmasın.
    if (bucket === "booking")
      res.on("finish", () => {
        if (res.statusCode === 400 || res.statusCode === 409) l.n = Math.max(0, l.n - 1);
      });
    if (limits.size > 5000)
      for (const [k, v] of limits) if (v.reset < now) limits.delete(k);
    next();
  });
  const human = (q, action) =>
    turnstile.verify(q.body?.turnstileToken, clientIp(q), action);
  const route = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (e) {
      next(e);
    }
  };
  // Yönetici oturumu + rol + (gerekiyorsa) iki adımlı doğrulama kontrolü.
  const requireAdmin = async (req, res, next) => {
    try {
      const ctx = await store.adminAuth.fromSession(cookieValue(req, "rota_admin"));
      if (!ctx)
        return res.status(401).json({ message: "Yönetici oturumu gerekli." });
      req.admin = ctx.user;
      req.adminCtx = ctx;
      const path = req.baseUrl + req.path;
      if (ctx.needs2faSetup && !/^\/api\/admin\/(session|me|me\/.*|logout)$/.test(path))
        return res.status(403).json({
          code: "2FA_REQUIRED",
          message: "Devam etmek için hesabınızda iki adımlı doğrulamayı açın.",
        });
      if (!roleAllows(ctx.user.role, req.method, path))
        return res.status(403).json({ message: "Bu işlem için yetkiniz yok." });
      next();
    } catch (e) {
      next(e);
    }
  };
  // Değişiklik yapan her yönetici isteği ve kişisel veri içeren dışa aktarımlar (yolcu
  // listesi, CSV, alıcı bilgili fatura PDF'i) denetim kaydına yazılır (kim, ne zaman, hangi işlem).
  app.use("/api/admin", (q, r, next) => {
    r.on("finish", () => {
      if (!q.admin || r.statusCode >= 400) return;
      const path = q.baseUrl + q.path;
      const exported = /manifest|export|\.csv|\.xlsx|[./]pdf$/.test(path);
      if (q.method === "GET" && !exported) return;
      if (/\/api\/admin\/(login|logout)$/.test(path)) return;
      store.adminAuth
        .audit(q.admin, exported ? "export" : q.method.toLowerCase(), { path }, clientIp(q))
        .catch(() => {});
    });
    next();
  });
  app.use("/api", async (q, _r, next) => {
    q.member = await store.members.fromSession(cookieValue(q, "rota_member"));
    next();
  });
  const requireMember = (q, r, next) =>
    q.member
      ? next()
      : r.status(401).json({
          message: "Üye girişi gerekli.",
        });
  const memberCookie = {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 7 * 86400000,
  };
  // Misafirin çevirdiği çark hediyesi (rota_wheel) oturum açılınca üyeye bağlanır.
  const wheelCookie = { ...memberCookie };
  const setSession = async (r, id) => {
    r.cookie("rota_member", await store.members.session(id), memberCookie);
    const wheel = cookieValue(r.req, "rota_wheel");
    if (wheel) {
      await store.members.claimWheel(id, wheel).catch(() => null);
      r.clearCookie("rota_wheel", { ...wheelCookie, maxAge: 0 });
    }
  };
  // Davet penceresindeki çark: üye olmadan çevrilir, hediye üyelikle sahiplenilir.
  app.post(
    "/api/wheel/spin",
    route(async (q, r) => {
      if (q.member)
        throw new AppError(409, "Üyesiniz; çarkı Hesabım sayfasında çevirebilirsiniz.");
      await human(q, "wheel");
      const result = await store.members.guestSpin({
        token: cookieValue(q, "rota_wheel"),
        ip: clientKey(q),
      });
      r.cookie("rota_wheel", result.token, { ...wheelCookie, maxAge: Math.max(0, result.expiresAt - Date.now()) });
      const { token, ...rest } = result;
      r.json(rest);
    }),
  );
  app.get("/api/auth/me", (q, r) =>
    r.json({
      member: q.member,
    }),
  );
  app.post(
    "/api/auth/register",
    route(async (q, r) => {
      const input = z
        .object({
          name: clean,
          email,
          password: z
            .string()
            .min(10, "Parola en az 10 karakter olmalı.")
            .max(128),
          consent: z.literal(true),
          marketingConsent: z.boolean().optional(),
          referralCode: z
            .string()
            .regex(/^[a-f0-9]{10}$/i)
            .optional(),
        })
        .parse(q.body);
      await human(q, "register");
      const member = await store.members.register(input);
      await store.privacy.recordConsent({ email: input.email, memberId: member.id, type: "kvkk_notice", source: "register" });
      if (input.marketingConsent)
        await store.privacy.recordConsent({ email: input.email, memberId: member.id, type: "marketing", source: "register" });
      await setSession(r, member.id);
      const verification = await store.accountSecurity.requestVerification(
        member,
        siteBase(q, env),
      );
      r.status(201).json({ member, verification });
    }),
  );
  app.post(
    "/api/auth/login",
    route(async (q, r) => {
      const input = z
        .object({
          email,
          password: z.string().min(1).max(128),
        })
        .parse(q.body);
      // Turnstile ayarlıysa her üye girişi bot doğrulamasından geçer; bu durumda
      // toplu hatalı denemeler girişleri kilitlemez.
      await human(q, "login");
      const member = await guardLogin(
        "member",
        input.email,
        () => store.members.login(input.email, input.password),
        { canBypass: turnstile.enabled },
      );
      await setSession(r, member.id);
      r.json({
        member,
      });
    }),
  );
  app.post("/api/auth/logout", async (q, r) => {
    await store.members.logout(cookieValue(q, "rota_member"));
    r.clearCookie("rota_member", {
      ...memberCookie,
      maxAge: 0,
    });
    r.status(204).end();
  });
  // KVKK md. 11: üyenin kendi verilerini indirmesi ve hesabını silmesi.
  app.get(
    "/api/member/data-export",
    requireMember,
    route(async (q, r) => {
      const data = await store.privacy.memberExport(q.member.id);
      r.set({
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="rota-kars-kisisel-verilerim.json"',
      }).send(JSON.stringify(data, null, 2));
    }),
  );
  app.post(
    "/api/member/delete",
    requireMember,
    route(async (q, r) => {
      z.object({ confirm: z.literal("SİL") }).parse(q.body);
      const result = await store.privacy.memberDelete(q.member.id);
      r.clearCookie("rota_member", { path: "/" });
      r.json({ ok: true, ...result });
    }),
  );
  // Kayıtlı yol arkadaşları: numara maskeli döner.
  app.get(
    "/api/member/companions",
    requireMember,
    route(async (q, r) => r.json(await store.companions.list(q.member.id))),
  );
  app.post(
    "/api/member/companions",
    requireMember,
    route(async (q, r) => {
      const { declaration, ...input } = z
        .object({
          name: clean,
          // Kişinin bilgisi dahilinde kaydedildiği ve aydınlatıldığı beyanı.
          declaration: z.literal(true, {
            error: "Bu kişiyi bilgilendirdiğinize dair beyan kutusunu işaretleyin.",
          }),
        })
        .and(passengerDetail)
        .parse(q.body);
      const added = await store.companions.add(q.member.id, input);
      if (declaration)
        await store.privacy.recordConsent({ email: q.member.email, memberId: q.member.id, type: "others_declaration", source: "companion" });
      r.status(201).json(added);
    }),
  );
  app.delete(
    "/api/member/companions/:id",
    requireMember,
    route(async (q, r) =>
      r.json(
        await store.companions.remove(
          q.member.id,
          z.string().uuid().parse(q.params.id),
        ),
      ),
    ),
  );
  app.get(
    "/api/member/dashboard",
    requireMember,
    route(async (q, r) => {
      await store.cleanup();
      r.json(await store.members.dashboard(q.member.id));
    }),
  );
  app.post(
    "/api/member/spin",
    requireMember,
    route(async (q, r) => r.json(await store.members.spin(q.member.id))),
  );
  app.post(
    "/api/reservations/quote",
    route(async (q, r) => {
      const input = z
        .object({
          departureId: z.string().min(1).max(100),
          count: z.number().int().min(1).max(53),
          couponId: z
            .string()
            .regex(/^[a-f0-9]{32}$/)
            .optional(),
          transfer: transferChoiceSchema.optional(),
          party: partyChoiceSchema.optional(),
        })
        .parse(q.body);
      const available = await store.availability(input.departureId);
      if (input.count > available.vehicle.sellableSeats)
        throw new AppError(400, "Yolcu sayısı araç kapasitesini aşıyor.");
      const priced = priceParty(
        tours.find((t) => t.id === available.departure.tour_id),
        available.departure.price,
        input.count,
        input.party || {},
      );
      const subtotal = priced.subtotal;
      const quote = await store.members.priceCoupon(
        q.member?.id,
        input.couponId,
        subtotal,
        available.departure.tour_id,
      );
      const transfer = priceTransfer(
        (await store.operations.get(available.departure.tour_id)).transfer,
        input.transfer,
        input.count,
      );
      const total = quote.total + (transfer?.amount || 0);
      r.json({
        subtotal,
        party: priced.party,
        discount: quote.discount,
        transfer,
        total,
        deposit: depositFor(total),
        depositPercent: paymentStatus.depositPercent,
      });
    }),
  );
  // Rezervasyonun 3. adımında gösterilen ön bilgilendirme formu. Kayıt anında aynı
  // üretici (server/legal.mjs) rezervasyonun kendi verisiyle metni yeniden yazar.
  app.post(
    "/api/reservations/pre-info",
    route(async (q, r) => {
      const input = z
        .object({
          departureId: z.string().min(1).max(100),
          seats: z.array(z.number().int().min(1).max(99)).min(1).max(53),
          name: z.string().trim().max(120).default(""),
          email: z.string().trim().max(200).default(""),
          phone: z.string().trim().max(40).default(""),
          passengers: z
            .array(
              z.object({
                name: z.string().trim().max(120).default(""),
                nationality: z.string().trim().max(3).default(""),
              }),
            )
            .max(53),
          paymentMode: z.enum(["deposit", "full"]),
          couponId: z
            .string()
            .regex(/^[a-f0-9]{32}$/)
            .optional(),
          transfer: transferChoiceSchema.optional(),
          party: partyChoiceSchema.optional(),
        })
        .parse(q.body);
      const { departure: d } = await store.availability(input.departureId);
      const tour = tours.find((t) => t.id === d.tour_id);
      if (!tour) throw new AppError(404, "Tur bulunamadı.");
      const count = input.seats.length,
        { subtotal, party } = priceParty(tour, d.price, count, input.party || {}),
        priced = await store.members.priceCoupon(q.member?.id, input.couponId, subtotal, d.tour_id),
        transfer = priceTransfer((await store.operations.get(d.tour_id)).transfer, input.transfer, count),
        total = priced.total + (transfer?.amount || 0),
        deposit = input.paymentMode === "deposit" ? depositFor(total) : total;
      const data = {
        tour,
        date: d.date,
        startTime: d.start_time,
        pickup: d.pickup,
        vehicleName: d.vehicle?.name || "",
        customer: { name: input.name, email: input.email, phone: input.phone },
        passengers: input.seats.map((seat, i) => ({
          name: input.passengers[i]?.name || `${i + 1}. yolcu`,
          nationality: input.passengers[i]?.nationality || "",
          seat,
        })),
        unitPrice: d.price,
        count,
        party,
        discount: priced.discount,
        transfer,
        total,
        deposit,
        paymentMode: input.paymentMode,
        onlinePayment: Boolean(paymentStatus.enabled),
        depositPercent: paymentStatus.depositPercent,
      };
      r.json({
        lateBooking: isLateBooking(tour, d.date, d.start_time),
        freeCancelDays: freeCancelDays(tour),
        text: preInfoText(data),
        // Onay kutularının açılır pencerelerinde gösterilen metinler.
        contract:
          "TASLAK · Bu sözleşme rezervasyonunuz onaylandığında (online ödemede ödemeyle birlikte) aşağıdaki hükümlerle kurulur; sözleşme no rezervasyon numaranızdır.\n\n" +
          contractText({ ...data, reference: "kayıtta verilecek", draft: true }),
        cancellation: cancellationRules(tour, {
          depositPercent: paymentStatus.depositPercent,
        }),
      });
    }),
  );
  attachSocialAuth(app, {
    env,
    store,
    route,
    setSession,
    fetchImpl: socialFetch,
  });
  app.get(
    "/api/admin/vehicles",
    requireAdmin,
    route(async (_q, r) => r.json(fleetVehicles)),
  );
  app.get(
    "/api/admin/operations",
    requireAdmin,
    route(async (_q, r) =>
      r.json({
        tours: await store.operations.list(),
        vehicleModels,
      }),
    ),
  );
  app.post(
    "/api/admin/operations/:id",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          salesOpen: z.boolean(),
          vehicleModel: z.enum(vehicleModels.map((v) => v.id)),
          passengerSeats: z.number().int().min(4).max(54),
        })
        .parse(q.body);
      r.json(await store.operations.update(q.params.id, input));
    }),
  );
  // Tur bazında satış modu: online satış ya da talep toplama (eşik ve sitede ilerleme).
  app.post(
    "/api/admin/operations/:id/mode",
    requireAdmin,
    route(async (q, r) => {
      const id = tourIdSchema.parse(q.params.id);
      const input = z
        .object({
          mode: z.enum(["online", "demand"]),
          threshold: z.number().int().min(1).max(200),
          showProgress: z.boolean(),
        })
        .parse(q.body);
      r.json(await store.operations.setMode(id, input));
    }),
  );
  // Talep toplamayı bitir: online satışı aç ve bekleyen ön kayıtlılara e-postayla haber ver.
  app.post(
    "/api/admin/operations/:id/open-sales",
    requireAdmin,
    route(async (q, r) => {
      const id = tourIdSchema.parse(q.params.id);
      r.json(await store.interest.openSales(id));
    }),
  );
  // Tek bir talep tarihini satışa aç: tarihin tüm araçları online satışa geçer, o tarihe
  // ön kayıt bırakanlara rezervasyon bağlantısı gider.
  app.post(
    "/api/admin/departures/:id/open-sales",
    requireAdmin,
    route(async (q, r) => {
      const id = z.string().min(1).max(100).parse(q.params.id);
      r.json(await store.interest.openDate(id));
    }),
  );
  app.get(
    "/api/admin/interest",
    requireAdmin,
    route(async (_q, r) => {
      const ops = await store.operations.list();
      r.json({
        items: await store.interest.list(),
        tours: await Promise.all(
          ops.map(async (t) => ({
            id: t.id,
            name: t.name,
            mode: t.mode,
            demand: t.demand,
            salesOpen: t.salesOpen,
            preregCount: await store.interest.demandCount(t.id),
            // Satışa kapalı turda "tarih açılınca haber ver" bekleyen kişi.
            notifyCount: await store.interest.notifyCount(t.id),
            dates: await store.interest.adminDates(t.id),
          })),
        ),
      });
    }),
  );
  app.post(
    "/api/admin/interest/:id",
    requireAdmin,
    route(async (q, r) => {
      const input = z.object({ status: z.enum(["waiting", "notified", "converted", "cancelled"]) }).parse(q.body);
      r.json(await store.interest.setStatus(z.string().uuid().parse(q.params.id), input.status));
    }),
  );
  // Tur bazında transfer fiyat tablosu (grup başına toplam, kuruş).
  app.post(
    "/api/admin/operations/:id/transfer",
    requireAdmin,
    route(async (q, r) => {
      const id = tourIdSchema.parse(q.params.id);
      r.json(await store.operations.saveTransfer(id, transferConfigSchema.parse(q.body)));
    }),
  );
  attachAdvancedApi(app, {
    store,
    env,
    route,
    requireAdmin,
    requireMember,
    schemas: { ymd, clean, email, phone },
  });
  attachTransferApi(app, {
    store,
    env,
    payments,
    route,
    requireAdmin,
    human,
    schemas: { clean, email, phone },
  });
  // Otomatik fatura: ayarlar, fatura kartı ve aksiyonları, PDF (panel ve müşteri).
  attachInvoicingApi(app, {
    store,
    env,
    route,
    requireAdmin,
    requireMember,
    schemas: { email, reference: referenceInput },
  });
  // Railway/Docker sağlık kontrolü: veritabanına gerçekten ulaşılabiliyor mu?
  app.get("/api/health", async (_q, r) => {
    let database = "ok";
    try {
      await store.db.ping();
    } catch {
      database = "unavailable";
    }
    r.status(database === "ok" ? 200 : 503).json({
      ok: database === "ok",
      localPreview: env.NODE_ENV !== "production",
      dialect: store.db.dialect,
      mode: store.db.mode,
      database,
    });
  });
  // Yüklenen görsel/videolar: bucket özel olduğu için kısa ömürlü imzalı adrese yönlendirilir.
  app.get(
    "/media/:file",
    route(async (q, r) => {
      const url = await storage.signedUrl("/media/" + q.params.file);
      r.set("Cache-Control", "private, max-age=300");
      r.redirect(302, url);
    }),
  );
  // Gece yedeği: durum herkese açık değil, yalnız yönetim paneline. Elle yedek sahibe özel.
  app.locals.backup = backup;
  app.get("/api/admin/backup", requireAdmin, route(async (_q, r) => r.json(await backup.status())));
  // Bağlantılar sayfası: ödeme ve e-posta hizmetinin gerçek durumu (anahtarlar istemciye gitmez).
  app.get(
    "/api/admin/integrations",
    requireAdmin,
    route(async (_q, r) =>
      r.json({
        payment: {
          enabled: Boolean(paymentStatus.enabled),
          provider: paymentStatus.provider || null,
          test: Boolean(paymentStatus.test),
          simulator: Boolean(paymentStatus.simulator),
        },
        email: { delivery: store.notifications.delivery || null },
        invoicing: await store.invoicing.status(),
      }),
    ),
  );
  app.post(
    "/api/admin/backup",
    requireAdmin,
    route(async (_q, r) => {
      if (!backup.configured) throw new AppError(503, "Gece yedeği yapılandırılmamış. BACKUP_* değişkenlerini Railway'de tanımlayın.");
      try {
        r.status(201).json(await backup.run({ reason: "manual" }));
      } catch (e) {
        throw new AppError(502, "Yedek alınamadı. " + e.message);
      }
    }),
  );
  app.get("/api/admin/uploads", requireAdmin, async (_q, r) =>
    r.json({ configured: storage.configured, items: storage.configured ? await storage.list() : [] }),
  );
  app.post(
    "/api/admin/uploads",
    requireAdmin,
    express.raw({ type: () => true, limit: MEDIA_LIMITS.video }),
    route(async (q, r) => {
      let name = "";
      try {
        name = decodeURIComponent(String(q.headers["x-file-name"] || ""));
      } catch {}
      r.status(201).json(await storage.upload(q.body, { name }));
    }),
  );
  app.delete(
    "/api/admin/uploads/:id",
    requireAdmin,
    route(async (q, r) => {
      await storage.remove(z.string().uuid().parse(q.params.id));
      r.status(204).end();
    }),
  );
  attachSeoRoutes(app, env);
  // Aynı veri HTML'e de gömülür (app.locals.catalog): ilk boyamada ek istek gerekmez.
  // Kartlarda ilk hareket ve boş koltuk: bu acentenin rakiplerde olmayan bilgisi.
  const withNextDeparture = (list) =>
    Promise.all(
      list.map(async (t) => {
        if (t.inquiryOnly) return { ...t, fromPrice: t.price };
        // Siteyi tarih belirler: satılabilir sefer (talep turunda satışa açılan tarih dahil)
        // "ilk hareket" olur; talep toplayan tarihler ayrıca listelenir. Talep toplama turunda
        // ilerleme açıksa tarihsiz ön kayıtlı kişi sayısı da verilir.
        const showProgress = Boolean(t.demand?.showProgress),
          rows = await store.departures.list({ tourId: t.id }).catch(() => []),
          open = await store.listDepartures(t.id, { rows }).catch(() => []),
          demandDates = await store.interest.demandDates(t.id, { withCount: showProgress, rows }).catch(() => []),
          [d] = open,
          // Anasayfa, tur kartı ve tur detayı aynı "…’den" fiyatını gösterir.
          fromPrice = open.length ? Math.min(...open.map((x) => x.price)) : t.price;
        return {
          ...t,
          fromPrice,
          ...(d ? { next: { date: d.date, startTime: d.start_time, available: Math.max(0, d.available) } } : {}),
          ...(demandDates.length ? { demandDates } : {}),
          ...(t.mode === "demand"
            ? {
                demand: {
                  ...t.demand,
                  ...(showProgress ? { count: await store.interest.demandCount(t.id) } : {}),
                },
              }
            : {}),
        };
      }),
    );
  // "Müşteri memnuniyeti" kartı: puan ve yorum sayısı elle yazılmaz, yorumlar
  // servisinden gelir (canlı Google verisi ya da tarihli anlık görüntü). Veri
  // yoksa sayı verilmez; eskimiş bir sayı reklamda yanıltıcı olur.
  const ratingFeatures = async () => {
    // Google'a ulaşılamazsa katalog beklemesin: 1,5 sn sonra sayısız metin.
    const rv = await Promise.race([
        reviewsService.get().catch(() => null),
        new Promise((done) => setTimeout(done, 1500, null).unref()),
      ]),
      ok = rv && rv.rating && rv.total,
      date = rv?.status === "snapshot" && rv.fetchedAt ? new Date(rv.fetchedAt + "T12:00:00") : null,
      trText = ok
        ? `Google'da ${rv.total.toLocaleString("tr-TR")} değerlendirmede ${rv.rating.toLocaleString("tr-TR")} puan${date ? ` (${date.toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric" })} itibarıyla)` : ""}.`
        : "Misafirlerimizin Google değerlendirmeleri sitemizde.",
      enText = ok
        ? `Rated ${rv.rating} from ${rv.total.toLocaleString("en-US")} reviews on Google${date ? ` (as of ${date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })})` : ""}.`
        : "Read our guests' Google reviews on the site.";
    // Çeviriler aynı sıradadır (localize.ts dizine göre eşler).
    const at = features.findIndex((f) => f.rating),
      swap = (list, text) => list.map((f, i) => (i === at ? { ...f, text } : f));
    return { tr: swap(features, trText), en: swap(currentEn().features, enText) };
  };
  const catalogData = async () => {
    const rated = await ratingFeatures();
    return {
      business,
      // Panelden kopyalanıp henüz yayınlanmamış (taslak) turlar sitede görünmez.
      tours: (await withNextDeparture((await store.operations.list()).filter((t) => !t.hidden))).map((t) => ({
        ...t,
        birthDateRequired: birthDateRequired(t),
      })),
      vehicleModels,
      photoCredits,
      stories,
      vehicle,
      features: rated.tr,
      services,
      fleet,
      cancellationPolicy,
      payment: paymentStatus,
      // Duyuru şeridi yalnız açık ve metni varken gönderilir.
      announcement:
        announcement.enabled && announcement.text
          ? { text: announcement.text, textEn: announcement.textEn, link: announcement.link }
          : null,
      translations: { en: { ...currentEn(), features: rated.en } },
      preview: true,
      demo: env.DEMO_MODE === "1",
      turnstileSiteKey: turnstile.siteKey,
      metaPixelId,
      googleAds,
    };
  };
  app.locals.catalog = catalogData;
  app.get("/api/catalog", async (_q, r) => r.json(await catalogData()));
  // Android yönetici uygulaması güncelleme bilgisi (uygulama açılışta sorar).
  // Son yayımlanan sürümü mobile/scripts/publish-apk.mjs android-release.json'a yazar;
  // Railway'de ANDROID_APP_VERSION tanımlıysa onun takımı geçerli olur.
  app.get("/api/app/android", (_q, r) => {
    const release = env.ANDROID_APP_VERSION
      ? {
          version: env.ANDROID_APP_VERSION,
          minVersion: env.ANDROID_APP_MIN_VERSION,
          apkUrl: env.ANDROID_APK_URL,
          notes: env.ANDROID_APP_NOTES,
        }
      : androidRelease;
    const apkUrl = /^https:\/\//.test(release.apkUrl || "") ? release.apkUrl : null;
    r.json({
      latestVersion: release.version || null,
      minVersion: release.minVersion || null,
      apkUrl,
      notes: String(release.notes || "").slice(0, 500),
    });
  });
  app.get(
    "/api/tours/:id/departures",
    route(async (q, r) => r.json((await store.listDepartures(q.params.id)).map(publicDeparture))),
  );
  app.get(
    "/api/departures/:id/seats",
    route(async (q, r) => {
      const a = await store.availability(q.params.id);
      r.json({ ...a, departure: publicDeparture(a.departure) });
    }),
  );
  app.post(
    "/api/holds",
    route(async (q, r) => {
      const input = z
        .object({
          departureId: z.string().min(1).max(100),
          seats: z.array(z.number().int()).min(1).max(53),
        })
        .parse(q.body);
      // Tek rezervasyonda en fazla bu kadar koltuk (üyeler dahil); büyük
      // gruplar acenteyle planlanır.
      const guestMax = Number(env.GUEST_MAX_SEATS || 4);
      if (input.seats.length > guestMax)
        throw new AppError(
          400,
          `Tek rezervasyonda en fazla ${guestMax} koltuk seçebilirsiniz. Daha büyük gruplar için WhatsApp'tan yazın.`,
        );
      // Aynı IP'nin eşzamanlı tuttuğu toplam koltuk sınırlıdır. Kota, veritabanı
      // beklenmeden (aynı olay döngüsü adımında) ayrılır: paralel istekler aynı eski
      // sayıyı okuyup sınırı birlikte aşamaz. Tutma başarısız olursa ayrılan pay geri verilir.
      const now = Date.now(),
        key = clientKey(q),
        mine = (activeHolds.get(key) || []).filter((h) => h.expiresAt > now),
        heldSeats = mine.reduce((n, h) => n + h.seats, 0),
        ipMax = Number(env.IP_MAX_HELD_SEATS || 20);
      if (heldSeats + input.seats.length > ipMax)
        throw new AppError(
          429,
          "Aynı anda çok fazla koltuk tutuluyor. Önceki seçimlerinizi tamamlayın ya da birkaç dakika sonra deneyin.",
        );
      const pending = { token: null, seats: input.seats.length, expiresAt: now + 15 * 60000 };
      mine.push(pending);
      activeHolds.set(key, mine);
      let hold;
      try {
        hold = await store.hold(input.departureId, input.seats);
      } catch (e) {
        const list = activeHolds.get(key);
        if (list) activeHolds.set(key, list.filter((h) => h !== pending));
        throw e;
      }
      pending.token = hold.token;
      pending.expiresAt = hold.expiresAt;
      if (activeHolds.size > 5000)
        for (const [k, v] of activeHolds)
          if (!v.some((h) => h.expiresAt > now)) activeHolds.delete(k);
      r.status(201).json(hold);
    }),
  );
  app.post(
    "/api/holds/:token/extend",
    route(async (q, r) => {
      const token = z.string().regex(/^[a-f0-9]{48}$/).parse(q.params.token);
      r.json(await store.extendHold(token));
    }),
  );
  app.delete(
    "/api/holds/:token",
    route(async (q, r) => {
      const token = z
        .string()
        .regex(/^[a-f0-9]{48}$/)
        .parse(q.params.token);
      await store.release(token);
      const mine = activeHolds.get(clientKey(q));
      if (mine)
        activeHolds.set(
          clientKey(q),
          mine.filter((h) => h.token !== token),
        );
      r.status(204).end();
    }),
  );
  // Müşteriye dönen rezervasyon belgesi. Etkin kayıtta "Rezervasyonum"daki iptal penceresi
  // için iade hesabı eklenir: iptal ve iade koşullarıyla aynı kural (server/legal.mjs);
  // iptal talebi varsa talebin ulaştığı ana göre.
  // Fatura özeti (invoice.invoices): canlıda kesilip imzalanmış her fatura "Faturayı indir" ile
  // kayıt kimliğiyle indirilir.
  const customerReceipt = async (res, q) => {
    const out = {
      ...(await receipt(res, q, env, { customer: true })),
      invoice: await store.invoicing.customerSummary(res),
    };
    if (!["pending_agency", "confirmed"].includes(res.status)) return out;
    // Özel işin iptal ve iadesini acente belirler: kural hesabı yapılmaz, öneri tam iadedir.
    if (res.kind === "custom")
      return {
        ...out,
        cancellation_quote: {
          net_paid: res.net_paid,
          refund: res.net_paid,
          retained: 0,
          late: false,
          free_until: null,
          refund_days: REFUND_DAYS,
          agency_decides: true,
        },
      };
    const quote = cancellationQuote({
      tour: tours.find((t) => t.id === res.tourId),
      date: res.date,
      startTime: res.start_time,
      total: res.total,
      netPaid: res.net_paid,
      requestedAt: res.cancellation_requested_at || null,
      now: (store.clock || Date.now)(),
      depositPercent: DEPOSIT_PERCENT,
      nonRefundable: nonRefundableAmount(res),
    });
    return {
      ...out,
      cancellation_quote: {
        net_paid: quote.netPaid,
        refund: quote.customer.refund,
        retained: quote.customer.retained,
        non_refundable: quote.nonRefundable,
        late: quote.late,
        free_until: quote.freeUntil,
        refund_days: REFUND_DAYS,
      },
    };
  };
  app.post(
    "/api/reservations",
    route(async (q, r) => {
      // Site güncellenmeden önce açılmış sekme eski onay alanını gönderir.
      if (q.body && "consent" in q.body && !("consents" in q.body))
        throw new AppError(
          409,
          "Site güncellendi. Sayfayı yenileyip rezervasyonu yeniden yapın.",
        );
      const input = bookingSchema.parse(q.body);
      if (input.passengers.length > 1 && input.othersDeclaration !== true)
        throw new AppError(
          400,
          "Diğer yolcular adına bilgi girdiğinize dair beyan kutusunu işaretleyin.",
        );
      await human(q, "booking");
      if (q.member && input.email.toLowerCase() !== q.member.email)
        throw new AppError(
          400,
          "Üye rezervasyonunda hesabınızın e-posta adresini kullanın.",
        );
      const passengers = [...input.passengers],
        passengerDetails = [];
      for (const [i, p] of input.passengerDetails.entries()) {
        if (!("companionId" in p)) {
          passengerDetails.push(p);
          continue;
        }
        if (!q.member)
          throw new AppError(401, "Kayıtlı yol arkadaşı için giriş yapın.");
        const c = await store.companions.resolve(q.member.id, p.companionId);
        passengers[i] = c.name;
        passengerDetails.push(p.birthDate ? { ...c.detail, birthDate: p.birthDate } : c.detail);
      }
      const reservation = await store.reserve({
        ...input,
        passengers,
        passengerDetails,
        memberId: q.member?.id,
        legal: {
          onlinePayment: Boolean(paymentStatus.enabled),
          depositPercent: paymentStatus.depositPercent,
          othersDeclared: input.othersDeclaration === true,
        },
      });
      for (const type of ["kvkk_notice", "pre_info", "service_contract", "cancellation_terms"])
        await store.privacy.recordConsent({ email: input.email, memberId: q.member?.id, type, source: "booking" });
      if (input.othersDeclaration)
        await store.privacy.recordConsent({ email: input.email, memberId: q.member?.id, type: "others_declaration", source: "booking" });
      if (input.marketingConsent)
        await store.privacy.recordConsent({ email: input.email, memberId: q.member?.id, type: "marketing", source: "booking" });
      r.status(201).json(await customerReceipt(reservation, q));
    }),
  );
  app.post(
    "/api/reservations/lookup",
    route(async (q, r) => {
      const input = z
        .object({
          reference: referenceInput,
          email,
        })
        .parse(q.body);
      r.json(
        await customerReceipt(
          await store.lookup(input.reference, input.email),
          q,
        ),
      );
    }),
  );
  // Üyelik sayfasındaki "Sorgula": üye oturumu sahipliği kanıtlar, e-posta sorulmaz.
  app.post(
    "/api/member/reservations/lookup",
    requireMember,
    route(async (q, r) => {
      const input = z.object({ reference: referenceInput }).parse(q.body);
      const res = await store.lookupForMember(input.reference, q.member.id);
      r.json({
        ...(await receipt(res, q, env, { customer: true })),
        invoice: await store.invoicing.customerSummary(res),
      });
    }),
  );
  app.post(
    "/api/reservations/cancel",
    route(async (q, r) => {
      const input = z
        .object({
          reference: referenceInput,
          email,
        })
        .parse(q.body);
      r.json(
        await customerReceipt(
          await store.cancel(input.reference, input.email),
          q,
        ),
      );
    }),
  );
  app.post(
    "/api/chat",
    route(async (q, r) => {
      const { messages, context, abroadConsent } = z
        .object({
          messages: z
            .array(
              z.object({
                role: z.enum(["user", "assistant"]),
                content: z.string().trim().min(1).max(4000),
              }),
            )
            .min(1)
            .max(24)
            .refine((m) => m[0].role === "user" && m.at(-1).role === "user")
            .refine((m) =>
              m.every(
                (item, i) =>
                  (item.role !== "user" || item.content.length <= 1200) &&
                  (i === 0 || item.role !== m[i - 1].role),
              ),
            )
            .refine(
              (m) => m.reduce((n, item) => n + item.content.length, 0) <= 12000,
            ),
          context: z
            .object({
              tourId: tourIdSchema.optional(),
            })
            .optional(),
          abroadConsent: z.boolean().optional(),
        })
        .parse(q.body);
      // Yanıtlanamayan sorular yalnız ziyaretçi yurt dışı aktarıma onay verdiyse
      // (Anthropic, ABD) bulut modeline gider; aksi halde yerel yanıt kullanılır.
      r.json(await chatService.reply(messages, { ...context, abroadConsent, client: clientKey(q) }));
    }),
  );
  app.get("/api/payment/status", (_q, r) => r.json(paymentStatus));
  // Eski uç: ödeme artık /api/payments/start ile başlar. Kapalıyken 503 kalır.
  app.post("/api/payment/checkout", (_q, r) =>
    r.status(paymentStatus.enabled ? 400 : 503).json({
      code: paymentStatus.enabled ? "USE_PAYMENTS_START" : "PAYMENT_NOT_CONFIGURED",
      message: paymentStatus.message,
    }),
  );
  // Online ödeme başlatma: referans + e-posta ile; sağlayıcının sayfasına yönlendirir.
  app.post(
    "/api/payments/start",
    route(async (q, r) => {
      const input = z
        .object({ reference: referenceInput, email, lang: z.enum(["tr", "en"]).optional() })
        .parse(q.body);
      r.json(await payments.start(input.reference, input.email, { lang: input.lang }));
    }),
  );
  // Acentenin gönderdiği ödeme bağlantısı (/odeme/bakiye/:token): bilet belirteciyle.
  app.post(
    "/api/payments/start-ticket",
    route(async (q, r) => {
      const input = z
        .object({ token: z.string().min(16).max(128), lang: z.enum(["tr", "en"]).optional() })
        .parse(q.body);
      r.json(await payments.startByTicket(input.token, { lang: input.lang }));
    }),
  );
  // Vakıfbank kart ödemesi. Kart bilgisi veritabanına ve loglara yazılmaz; 3D
  // Secure süresince bellekte şifreli tutulur (server/vakifbank.mjs).
  const paymentSessionId = z.string().regex(/^[a-f0-9]{48}$/);
  app.post(
    "/api/payments/card/:id",
    route(async (q, r) => {
      const id = paymentSessionId.parse(q.params.id),
        card = z
          .object({
            holder: z.string().max(80),
            pan: z.string().max(30),
            expiry: z.string().max(10),
            cvv: z.string().max(6),
          })
          .parse(q.body);
      r.json(await payments.card(id, card));
    }),
  );
  // Ödeme ekranında kapora / tam ödeme seçimi (henüz ödeme alınmamışsa).
  app.post(
    "/api/payments/mode/:id",
    route(async (q, r) => {
      const id = paymentSessionId.parse(q.params.id),
        input = z.object({ mode: z.enum(["deposit", "full"]) }).strict().parse(q.body);
      r.json(await payments.changeMode(id, input.mode));
    }),
  );
  // Ödeme ekranındaki tek birleşik onay (ön bilgilendirme, sözleşme, iptal-iade;
  // ayrıntılı dört onay rezervasyonda alınır): kart bilgisi alınmadan önce ödeme
  // oturumuna ve rıza kayıtlarına yazılır (önizleme modunda da).
  app.post(
    "/api/payments/consent/:id",
    route(async (q, r) => {
      const id = paymentSessionId.parse(q.params.id);
      z.object({ terms: z.literal(true) }).strict().parse(q.body);
      const owner = await payments.consent(id, {
        ip: clientIp(q),
      });
      for (const type of owner.custom
        ? ["pre_info", "cancellation_terms"]
        : ["pre_info", "service_contract", "cancellation_terms"])
        await store.privacy.recordConsent({
          email: owner.email,
          memberId: owner.memberId,
          type,
          source: "payment",
        });
      r.json({ ok: true });
    }),
  );
  // Bankanın 3D dönüşü: sonuç sayfasına (başarılı) veya kart formuna (yeniden dene) döner.
  app.post(
    VAKIFBANK_RETURN_PATH,
    route(async (q, r) => {
      const result = await payments.completeCard(
        q.body || {},
        clientIp(q),
      );
      if (!result.sessionId) return r.redirect(303, "/");
      const prefix = result.lang === "en" ? "/en" : "";
      r.redirect(
        303,
        prefix +
          (result.retry ? "/odeme/kart/" : "/odeme/sonuc/") +
          result.sessionId,
      );
    }),
  );
  // Kartı veren bankanın 3D Secure sayfasına otomatik gönderilen form. Bankanın
  // adresi kart veren bankaya göre değiştiğinden bu sayfa her https adrese form gönderebilir.
  app.get(
    "/odeme/3d/:id",
    route(async (q, r) => {
      const html = await payments.threeDsPage(String(q.params.id));
      r.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
      if (production)
        r.set("Content-Security-Policy", csp.replace("form-action 'self'", "form-action 'self' https:"));
      if (!html) return r.redirect(303, "/rezervasyonum");
      r.type("html").send(html);
    }),
  );
  if (paymentStatus.simulator) attachBankSimulator(app);
  app.get(
    "/api/payments/sessions/:id",
    route(async (q, r) =>
      r.json(
        await payments.session(
          z.string().regex(/^[a-f0-9]{48}$/).parse(q.params.id),
        ),
      ),
    ),
  );
  // Ödeme sonucu sayfasındaki bilet: ödenmiş oturumun kimliğiyle, e-posta sorulmadan.
  app.get(
    "/api/payments/sessions/:id/reservation",
    route(async (q, r) => {
      r.set("Cache-Control", "no-store");
      r.json(
        await customerReceipt(
          await payments.paidReservation(paymentSessionId.parse(q.params.id)),
          q,
        ),
      );
    }),
  );
  // Deneme sağlayıcısı: deneme sayfası sonucu, gerçek sağlayıcının imzalı
  // sunucu bildirimi gibi işlenir. Yalnız PAYMENT_PROVIDER=test iken açıktır.
  app.post(
    "/api/payments/test/:id/result",
    route(async (q, r) => {
      if (!payments.config.test) throw new AppError(404, "Bulunamadı.");
      const id = z.string().regex(/^[a-f0-9]{48}$/).parse(q.params.id),
        result = z.enum(["paid", "failed"]).parse(q.body?.result);
      r.json(
        await payments.complete({
          sessionId: id,
          result,
          signature: payments.provider.sign(id, result),
        }),
      );
    }),
  );
  // Kartla alınmış tahsilatın karta iadesi / iptali (Vakıfbank). Durumu operasyon da
  // görür; bankaya iade göndermek ve askıdaki iadeyi sonuçlandırmak yalnız sahiptedir
  // (admin-auth OWNER_ONLY ile birlikte burada da denetlenir).
  const ownerOnly = (q) => {
    if (q.admin?.role !== "owner")
      throw new AppError(403, "Karta iade yalnız sahip rolündeki yönetici tarafından yapılabilir.");
  };
  app.get(
    "/api/admin/reservations/:reference/card-payments",
    requireAdmin,
    route(async (q, r) =>
      r.json({
        ...(await payments.cardPayments(q.params.reference)),
        canRefund: q.admin.role === "owner",
        enabled: payments.provider?.name === "vakifbank",
      }),
    ),
  );
  app.post(
    "/api/admin/reservations/:reference/card-refunds",
    requireAdmin,
    route(async (q, r) => {
      ownerOnly(q);
      const input = z
        .object({
          paymentId: z.string().min(1).max(100),
          amount: z.number().int().min(1).max(100000000),
          confirm: z.literal(true),
        })
        .parse(q.body);
      const result = await payments.refundCard(q.params.reference, {
        paymentId: input.paymentId,
        amount: input.amount,
        admin: q.admin,
        clientIp: clientIp(q),
      });
      r.status(result.status === "succeeded" ? 200 : 202).json(result);
    }),
  );
  // İptal penceresi: kurallara göre iade tutarı ve karta bugün iade yapılabilirliği.
  app.get(
    "/api/admin/reservations/:reference/cancel-quote",
    requireAdmin,
    route(async (q, r) =>
      r.json({
        ...(await payments.cancelQuote(q.params.reference)),
        canRefundCard: q.admin.role === "owner",
      }),
    ),
  );
  // İptal ve yolcu çıkarmayla birlikte yapılan iade. Karta iade bankaya gider (yalnız
  // sahip); havale / nakit / POS iadesi dışarıda yapılmış işlemin kaydıdır.
  const refundInput = z
    .object({
      amount: z.number().int().min(1).max(100000000),
      method: z.enum(["card", "cash", "bank_transfer", "pos"]),
      note: z.string().trim().max(200).optional(),
      externalReference: z.string().trim().max(200).optional(),
      requestId: z.string().uuid().optional(),
    })
    .optional();
  // İşlemden önce: tutar sınırı, rol ve karta iadenin bugün yapılabilirliği.
  const checkRefund = async (q, reference, refund, max) => {
    if (!refund) return;
    if (refund.amount > max) throw new AppError(409, "İade tutarı iade edilebilir tutarı aşamaz.");
    if (refund.method === "card") {
      ownerOnly(q);
      await payments.checkCardRefund(reference, refund.amount);
    }
  };
  const refundNote = (refund) => {
    if (!refund) return "";
    const text = (refund.amount / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2 }) + " TL";
    return refund.method === "card"
      ? `${text} ödediğiniz karta iade ediliyor; hesabınıza yansıma süresi bankanıza bağlıdır.`
      : `${text} iadeniz acente tarafından yapıldı.`;
  };
  const settleRefund = async (q, reference, refund) => {
    if (!refund) return null;
    if (refund.method === "card")
      try {
        return await payments.refundToCard(reference, {
          amount: refund.amount,
          admin: q.admin,
          clientIp: clientIp(q),
        });
      } catch (e) {
        return { status: "failed", amount: 0, message: e.message };
      }
    await store.workflow.payment(reference, {
      amount: refund.amount,
      method: refund.method,
      externalReference: refund.requestId ? "PANEL-" + refund.requestId : undefined,
      note: refund.note ?? refund.externalReference ?? "",
      kind: "refund",
      by: q.admin,
    });
    return { status: "succeeded", amount: refund.amount, message: "İade kaydedildi." };
  };
  // İptal; neden ve açıklama zorunlu, isteğe bağlı olarak iadeyle birlikte. Karta iade bugün yapılamayacaksa iptal
  // yapılmadan reddedilir.
  app.post(
    "/api/admin/reservations/:reference/cancel",
    requireAdmin,
    route(async (q, r) => {
      const { refund } = z.object({ refund: refundInput }).parse(q.body || {}),
        { reason, note } = cancelInputSchema().parse(q.body || {});
      const reference = q.params.reference,
        before = await store.workflow.get(reference);
      await checkRefund(q, reference, refund, before.net_paid);
      const cancelled = await store.workflow.cancel(reference, {
        refundNote: refundNote(refund),
        reason,
        note,
        by: q.admin,
        // İadeli iptalde fatura kontrolü iade denemesinden sonra yapılır (başarılı ya da değil).
        invoicing: !refund,
      });
      let refundResult;
      try {
        refundResult = await settleRefund(q, reference, refund);
      } finally {
        if (refund) await store.workflow.touched(reference);
      }
      r.json({
        reservation: await receipt(refund ? await store.workflow.get(reference) : cancelled, q, env),
        refund: refundResult,
      });
    }),
  );
  // Müşteri iptalden vazgeçti (acente teyit etti): talep kaldırılır, ödeme yolu yeniden açılır.
  app.post(
    "/api/admin/reservations/:reference/cancellation-request/dismiss",
    requireAdmin,
    route(async (q, r) =>
      r.json(
        await receipt(
          await store.workflow.dismissCancellation(q.params.reference),
          q,
          env,
        ),
      ),
    ),
  );
  // Manuel indirim: açıklama zorunlu, en çok kalan bakiye kadar; geri alma her zaman serbest.
  // "Kim" kaydı kişisel hesap ister (ilk kurulum hesabıyla yapılmaz).
  const discountAgent = (q) => {
    if (q.adminCtx?.bootstrap)
      throw new AppError(403, "İndirim için kendi yönetici hesabınızla giriş yapın.");
    return q.admin;
  };
  app.post(
    "/api/admin/reservations/:reference/discounts",
    requireAdmin,
    route(async (q, r) => {
      const by = discountAgent(q),
        { notify = true, ...input } = q.body || {},
        updated = await store.workflow.addDiscount(q.params.reference, input, {
          by,
          notify: z.boolean().parse(notify),
        });
      r.status(201).json({ reservation: await receipt(updated, q, env) });
    }),
  );
  // Fatura bilgisi (bireysel / şirket) düzeltmesi. Toplamı değiştirmez, faturayı tetiklemez;
  // fatura NES'e yüklenmişse reddedilir (bkz. store.setInvoiceInfo).
  app.post(
    "/api/admin/reservations/:reference/invoice-info",
    requireAdmin,
    route(async (q, r) => {
      const info = invoiceInfoSchema().parse(q.body),
        updated = await store.setInvoiceInfo(q.params.reference, info, q.admin);
      r.json({ reservation: await receipt(updated, q, env) });
    }),
  );
  app.post(
    "/api/admin/reservations/:reference/discounts/:id/remove",
    requireAdmin,
    route(async (q, r) => {
      const by = discountAgent(q),
        { notify } = z.object({ notify: z.boolean().default(true) }).parse(q.body || {}),
        updated = await store.workflow.removeDiscount(q.params.reference, String(q.params.id), { by, notify });
      r.json({ reservation: await receipt(updated, q, env) });
    }),
  );
  // Yolcu çıkarma (kısmi iptal) penceresi: seçilen koltuklara göre yeni bedel ve iade önerisi.
  const seatList = z
    .array(z.number().int().min(1).max(60))
    .min(1)
    .max(53);
  app.get(
    "/api/admin/reservations/:reference/removal-quote",
    requireAdmin,
    route(async (q, r) => {
      const seats = seatList.parse(
        String(q.query.seats || "")
          .split(",")
          .filter(Boolean)
          .map(Number),
      );
      r.json({
        ...(await payments.removalQuote(q.params.reference, seats)),
        canRefundCard: q.admin.role === "owner",
      });
    }),
  );
  // Yolcu çıkarma, isteğe bağlı iadeyle birlikte. waive: acente kararı, kesinti yapılmaz.
  // İade en çok yeni bedeli aşan tahsilat kadardır.
  // Panelden rezervasyona yolcu ekleme (aynı sefer, boş koltuk).
  const additionInput = z.object({
    seats: seatList,
    party: partyChoiceSchema.optional(),
  });
  app.post(
    "/api/admin/reservations/:reference/addition-quote",
    requireAdmin,
    route(async (q, r) => {
      r.json(await store.workflow.additionQuote(q.params.reference, additionInput.parse(q.body || {})));
    }),
  );
  app.post(
    "/api/admin/reservations/:reference/add-passengers",
    requireAdmin,
    route(async (q, r) => {
      const input = additionInput
        .extend({
          passengers: z.array(z.string().trim().min(2, "Yolcu adı en az 2 karakter olmalı.").max(120)).min(1).max(53),
          passengerDetails: z.array(passengerDetail.nullable()).max(53).optional(),
        })
        .parse(q.body || {});
      const updated = await store.workflow.addPassengers(q.params.reference, input);
      r.json({ reservation: await receipt(updated, q, env) });
    }),
  );
  app.post(
    "/api/admin/reservations/:reference/remove-passengers",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({ seats: seatList, waive: z.boolean().default(false), refund: refundInput })
        .parse(q.body || {});
      const reference = q.params.reference,
        quote = await store.workflow.removalQuote(reference, input.seats);
      await checkRefund(q, reference, input.refund, quote[input.waive ? "agency" : "customer"].refund);
      const updated = await store.workflow.removePassengers(reference, input.seats, {
        waive: input.waive,
        refundNote: refundNote(input.refund),
      });
      const refundResult = await settleRefund(q, reference, input.refund);
      r.json({
        reservation: await receipt(input.refund ? await store.workflow.get(reference) : updated, q, env),
        refund: refundResult,
      });
    }),
  );
  // Tur rezervasyonuna serbest fiyatlı ekstra kalem (özel transfer, konaklama, diğer).
  // Silme / düşürmede fazla tahsilat için isteğe bağlı iade, işlemden önce hesaplanan sınırla.
  const extraBody = z.object({ extra: extraInputSchema(), notify: z.boolean().default(true), refund: refundInput });
  app.post(
    "/api/admin/reservations/:reference/extras/quote",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({ id: z.string().min(1).max(100).optional(), extra: extraInputSchema().optional(), remove: z.boolean().optional() })
        .parse(q.body || {});
      if (input.id && !input.extra && !input.remove) throw new AppError(400, "Düzenleme için ekstra bilgisi, silme için remove gerekli.");
      r.json({
        ...(await payments.extraQuote(q.params.reference, input.id, input.remove ? null : input.extra)),
        canRefundCard: q.admin.role === "owner",
      });
    }),
  );
  app.post(
    "/api/admin/reservations/:reference/extras",
    requireAdmin,
    route(async (q, r) => {
      const input = extraBody.omit({ refund: true }).parse(q.body || {}),
        updated = await store.workflow.addExtra(q.params.reference, input.extra, { by: q.admin, notify: input.notify });
      r.status(201).json({ reservation: await receipt(updated, q, env) });
    }),
  );
  app.post(
    "/api/admin/reservations/:reference/extras/:id",
    requireAdmin,
    route(async (q, r) => {
      const input = extraBody.parse(q.body || {}),
        { reference, id } = q.params,
        quote = await store.workflow.extraQuote(reference, id, input.extra);
      await checkRefund(q, reference, input.refund, quote.refundable);
      const updated = await store.workflow.updateExtra(reference, id, input.extra, {
        by: q.admin,
        notify: input.notify,
        refundNote: refundNote(input.refund),
      });
      const refundResult = await settleRefund(q, reference, input.refund);
      const fresh = input.refund ? await store.workflow.get(reference) : updated;
      r.json({
        reservation: await receipt(fresh, q, env),
        refund: refundResult,
        refundable: Math.max(0, fresh.net_paid - fresh.total),
      });
    }),
  );
  app.post(
    "/api/admin/reservations/:reference/extras/:id/remove",
    requireAdmin,
    route(async (q, r) => {
      const input = extraBody.omit({ extra: true }).parse(q.body || {}),
        { reference, id } = q.params,
        quote = await store.workflow.extraQuote(reference, id);
      await checkRefund(q, reference, input.refund, quote.refundable);
      const updated = await store.workflow.removeExtra(reference, id, {
        by: q.admin,
        notify: input.notify,
        refundNote: refundNote(input.refund),
      });
      const refundResult = await settleRefund(q, reference, input.refund);
      const fresh = input.refund ? await store.workflow.get(reference) : updated;
      r.json({
        reservation: await receipt(fresh, q, env),
        refund: refundResult,
        refundable: Math.max(0, fresh.net_paid - fresh.total),
      });
    }),
  );
  // Panelden özel iş (özel transfer, kiralık araç, diğer): turdan bağımsız, serbest alanlı ve
  // serbest fiyatlı kayıt (server/custom-job.mjs). Panel rezervasyonu gibi kişisel hesap ister.
  const customJobAgent = (q) => {
    if (q.adminCtx?.bootstrap)
      throw new AppError(403, "Özel iş için kendi yönetici hesabınızla giriş yapın.");
    return q.admin;
  };
  app.post(
    "/api/admin/custom-jobs",
    requireAdmin,
    route(async (q, r) => {
      const created = await store.customJobs.create(q.body || {}, customJobAgent(q));
      r.status(201).json(await receipt(created, q, env));
    }),
  );
  // Dış firmaya yapılan ödemenin işareti (yalnız kayıt; para göndermez).
  app.post(
    "/api/admin/custom-jobs/:reference/external-payment",
    requireAdmin,
    route(async (q, r) => {
      const updated = await store.customJobs.markExternalPaid(
        q.params.reference,
        q.body || {},
        customJobAgent(q),
      );
      r.json({ reservation: await receipt(updated, q, env) });
    }),
  );
  // Düzenleme; tutar düşerse fazla tahsilat için isteğe bağlı iade, yazmadan önce hesaplanan
  // sınırla (ekstra kalem düzenlemesindeki gibi). Müşteriye görünen bir alan ya da tutar
  // değişirse müşteriye "Rezervasyonunuz güncellendi." e-postası gider (notify: false → gitmez).
  app.post(
    "/api/admin/custom-jobs/:reference",
    requireAdmin,
    route(async (q, r) => {
      const agent = customJobAgent(q),
        { refund, notify } = z
          .object({ refund: refundInput, notify: z.boolean().default(true) })
          .parse(q.body || {}),
        reference = q.params.reference,
        quote = await store.customJobs.quote(reference, q.body || {});
      await checkRefund(q, reference, refund, quote.refundable);
      const updated = await store.customJobs.update(reference, q.body || {}, agent, {
        notify,
        refundNote: refundNote(refund),
      });
      const refundResult = await settleRefund(q, reference, refund);
      const fresh = refund ? await store.workflow.get(reference) : updated;
      r.json({
        reservation: await receipt(fresh, q, env),
        refund: refundResult,
        refundable: Math.max(0, fresh.net_paid - fresh.total),
      });
    }),
  );
  // Müşteriye kartla ödeme bağlantısı: adresi döner; send=email ise e-postayla gönderir.
  app.post(
    "/api/admin/reservations/:reference/payment-link",
    requireAdmin,
    route(async (q, r) => {
      const input = z.object({ send: z.enum(["email"]).optional() }).parse(q.body || {});
      if (!payments.provider) throw new AppError(503, "Online kartla ödeme şu an kapalı.");
      const res = await store.workflow.get(q.params.reference),
        amount = payments.dueAmount(res);
      if (res.cancellation_requested_at && ["pending_agency", "confirmed"].includes(res.status))
        throw new AppError(409, "Müşterinin iptal talebi bekliyor; ödeme bağlantısı gönderilemez. Talep geri alınırsa ödeme yeniden açılır.");
      if (!amount) throw new AppError(409, "Bu rezervasyonda kartla ödenecek tutar yok.");
      // PUBLIC_BASE_URL yoksa (yerel) adres isteğin geldiği siteden tamamlanır.
      const link = await payments.paymentLink(res),
        url = link.startsWith("/") ? siteBase(q, env) + link : link;
      r.json({
        url,
        amount,
        ...(input.send === "email" ? await store.workflow.sendPaymentLink(res.reference, url) : {}),
      });
    }),
  );
  app.post(
    "/api/admin/card-refunds/:id/resolve",
    requireAdmin,
    route(async (q, r) => {
      ownerOnly(q);
      const input = z
        .object({ outcome: z.enum(["succeeded", "failed"]), confirm: z.literal(true) })
        .parse(q.body);
      r.json(await payments.resolveRefund(q.params.id, { outcome: input.outcome, admin: q.admin }));
    }),
  );
  app.get(
    "/api/reviews",
    route(async (q, r) => {
      const tourId = q.query.tour
        ? tourIdSchema.parse(q.query.tour)
        : null;
      const data = await reviewsService.get(await store.assignments(), tourId);
      // Tur sayfasında acentenin onayladığı katılımcı yorumları ayrıca döner.
      r.json(
        tourId
          ? { ...data, verified: await store.guestReviews.forTour(tourId) }
          : data,
      );
    }),
  );
  // Tur sonrası yorum bağlantısı (/yorum/:token): belirteç tek kullanımlık ve kişiye özel.
  const reviewToken = z.string().regex(/^[a-f0-9]{64}$/, "Bağlantı geçersiz.");
  app.get(
    "/api/guest-reviews/:token",
    route(async (q, r) => {
      r.set("Cache-Control", "no-store");
      r.json(
        await store.guestReviews.request(reviewToken.parse(q.params.token)),
      );
    }),
  );
  app.post(
    "/api/guest-reviews/:token",
    route(async (q, r) => {
      const input = z
        .object({
          rating: z.number().int().min(1, "Puan seçin.").max(5),
          text: z
            .string()
            .trim()
            .max(1000, "Yorum en fazla 1000 karakter olabilir.")
            .default(""),
          consent: z.literal(true, {
            error: "Yorumunuzun yayımlanmasına izin verdiğinizi işaretleyin.",
          }),
        })
        .parse(q.body);
      r.status(201).json(
        await store.guestReviews.submit(
          reviewToken.parse(q.params.token),
          input,
        ),
      );
    }),
  );
  app.post(
    "/api/guest-reviews/:token/opt-out",
    route(async (q, r) =>
      r.json(
        await store.guestReviews.optOut(reviewToken.parse(q.params.token)),
      ),
    ),
  );
  app.get("/api/hotels", async (_q, r) => r.json(await store.hotels()));
  // Rehber yazıları (yalnız yayındakiler). ?kategori= ve ?tur= ile süzülür; ?lang=en
  // İngilizcesi olan yazıyı İngilizce verir (yanıttaki lang gösterilen dildir).
  const articleLang = (q) => (q.query.lang === "en" ? "en" : "tr");
  app.get(
    "/api/articles",
    route(async (q, r) => {
      const category = typeof q.query.kategori === "string" ? q.query.kategori : undefined,
        tourId = typeof q.query.tur === "string" ? q.query.tur : undefined;
      r.json(await store.articles.listPublic({ category, tourId, lang: articleLang(q) }));
    }),
  );
  app.get(
    "/api/articles/:slug",
    route(async (q, r) =>
      r.json(await store.articles.getPublic(z.string().max(100).parse(q.params.slug), { lang: articleLang(q) })),
    ),
  );
  // Bekleme listesi (dolu sefer), talep toplama modundaki tura ücretsiz ön kayıt ve satışa
  // kapalı tur için "tarih açılınca haber ver".
  app.post(
    "/api/interest",
    route(async (q, r) => {
      const input = z
        .object({
          kind: z.enum(["waitlist", "prereg", "notify"]),
          lang: z.enum(["tr", "en"]).optional(),
          tourId: tourIdSchema,
          departureId: z.string().min(1).max(100).optional(),
          preferredDate: z.string().trim().max(60).optional(),
          count: z.number().int().min(1).max(50),
          name: clean,
          email,
          phone,
          notes: z.string().trim().max(1000).default(""),
          consent: z.literal(true),
        })
        .parse(q.body);
      await human(q, "request");
      r.status(201).json(await store.interest.add(input));
    }),
  );
  // "Rezervasyonum"da ön kayıt / bekleme listesi numarası (BK-…) ve e-postayla durum sorgusu.
  app.post(
    "/api/interest/lookup",
    route(async (q, r) => {
      const input = z
        .object({ reference: referenceInput, email })
        .parse(q.body);
      r.json(await store.interest.lookup(input.reference, input.email));
    }),
  );
  // E-postadaki "listeden çık" bağlantısı: tek tıkla, giriş gerektirmeden.
  app.get(
    "/api/interest/:token/cancel",
    route(async (q, r) => {
      const token = z.string().regex(/^[a-f0-9]{36}$/).parse(q.params.token);
      const { tourName } = await store.interest.cancelByToken(token);
      const safe = String(tourName).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      r.type("html").send(
        `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Listeden çıkarıldınız · Rota Kars</title></head>` +
          `<body style="font-family:Arial,sans-serif;background:#e9eef1;color:#1a2846;padding:40px 16px"><main style="max-width:520px;margin:auto;background:#fff;border-radius:5px;padding:28px">` +
          `<h1 style="font-size:22px;margin:0 0 12px">Listeden çıkarıldınız.</h1><p>${safe} için bekleme, ön kayıt ve haber listesinden çıktınız. Size bu konuda e-posta göndermeyeceğiz.</p>` +
          `<p><a href="/turlar" style="color:#c2342b">Turlara göz atın</a></p></main></body></html>`,
      );
    }),
  );
  app.get("/api/instagram", async (_q, r) => {
    // Instagram API bağlıysa hesabın son videoları gerçek dosyalarıyla gelir;
    // değilse yönetim panelinden girilen paylaşımlar kullanılır.
    const live = await instagramFeed.posts();
    r.json({
      posts: live?.length ? live : await store.instagramPosts(),
      source: live?.length ? "instagram" : "manual",
      profileUrl: business.instagram,
    });
  });
  app.get("/api/admin/instagram", requireAdmin, async (_q, r) =>
    r.json(await store.instagramPosts(true)),
  );
  app.post(
    "/api/admin/instagram",
    requireAdmin,
    route(async (q, r) => {
      const post = z
        .object({
          id: z.string().uuid().optional(),
          title: clean,
          permalink: z
            .string()
            .max(500)
            .transform(normalizeInstagramUrl)
            .refine(
              Boolean,
              "Geçerli bir Instagram Reels veya gönderi bağlantısı girin.",
            ),
          cover: z.string().regex(localImage),
          videoSrc: z
            .string()
            .regex(localVideo)
            .nullable()
            .optional(),
          position: z.number().int().min(0).max(99),
          active: z.boolean(),
        })
        .parse(q.body);
      r.json(await store.upsertInstagramPost(post));
    }),
  );
  app.post(
    "/api/requests",
    route(async (q, r) => {
      const input = requestSchema.parse(q.body);
      await human(q, "request");
      if (
        input.hotelId &&
        !(await store.hotels()).some((h) => h.id === input.hotelId)
      )
        throw new AppError(400, "Bu otel şu anda talep almıyor.");
      r.status(201).json(await store.request(input.kind, input));
    }),
  );
  const adminCookie = (sid, maxAge = 28800) =>
    `rota_admin=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${env.NODE_ENV === "production" ? "; Secure" : ""}`;
  // Oturum listesinde görünecek kısa cihaz adı (ör. "Android · Pixel 7", "Mac · Chrome").
  const deviceLabel = (ua = "") => {
    const android = ua.match(/Android [\d.]+; ([^;)]+)/)?.[1]?.replace(/\s*Build\/.*$/, "").trim();
    const app = /RotaKarsYonetim|; wv\)/.test(ua) ? " · uygulama" : "";
    if (android) return ("Android · " + android + app).slice(0, 80);
    const os = /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "Cihaz";
    const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
    return [os, browser].filter(Boolean).join(" · ");
  };
  // E-posta + parola (+ iki adımlı kod). E-posta verilmezse ilk kurulum parolası.
  app.post(
    "/api/admin/login",
    route(async (q, r) => {
      const input = z
        .object({
          email: z.string().trim().email().max(254).optional(),
          password: z.string().min(1).max(300),
          code: z.string().trim().regex(/^\d{6}$/).optional(),
          remember: z.boolean().optional(),
        })
        .parse(q.body);
      const result = await guardLogin(
        "admin",
        input.email || "bootstrap",
        (throttled) => {
          if (!input.email) {
            if (throttled)
              throw new AppError(429, "Çok fazla başarısız giriş denemesi. 15 dakika sonra tekrar deneyin.");
            return store.adminAuth.bootstrapLogin(input.password, env.ADMIN_PASSWORD);
          }
          return store.adminAuth.login({
            ...input,
            strict: throttled,
            device: deviceLabel(String(q.headers["user-agent"] || "")),
          });
        },
        { canBypass: Boolean(input.email) },
      );
      if (result.needsCode) return r.json({ ok: false, needsCode: true });
      r.setHeader("Set-Cookie", adminCookie(result.sid, result.maxAge));
      r.json({
        ok: true,
        bootstrap: Boolean(result.bootstrap),
        user: result.user || null,
        remembered: Boolean(result.remembered),
      });
    }),
  );
  app.get(
    "/api/admin/me/sessions",
    requireAdmin,
    route(async (q, r) => r.json(await store.adminAuth.sessions(q.admin.id, cookieValue(q, "rota_admin")))),
  );
  app.post(
    "/api/admin/me/sessions/revoke-others",
    requireAdmin,
    route(async (q, r) =>
      r.json({ removed: await store.adminAuth.revokeOtherSessions(q.admin, cookieValue(q, "rota_admin")) }),
    ),
  );
  app.post("/api/admin/logout", async (q, r) => {
    await store.adminAuth.logout(cookieValue(q, "rota_admin"));
    r.setHeader("Set-Cookie", "rota_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
    r.json({ ok: true });
  });
  app.get("/api/admin/me", requireAdmin, (q, r) =>
    r.json({
      user: q.admin,
      bootstrap: q.adminCtx.bootstrap,
      needs2faSetup: q.adminCtx.needs2faSetup,
      require2fa: store.adminAuth.require2fa,
      pushEnabled: true,
    }),
  );
  // Yönetici uygulaması: bu telefona bildirim gönderilsin diye cihaz kaydı.
  // Rehber rolü bu uçlara erişemez (müşteri bilgisi içeren bildirimler).
  const pushToken = z.string().min(20).max(4096).regex(/^[\w:.\-]+$/);
  const realAdmin = (q) => {
    if (q.adminCtx.bootstrap)
      throw new AppError(403, "Bildirim için kendi yönetici hesabınızla giriş yapın.");
  };
  app.get(
    "/api/admin/devices",
    requireAdmin,
    route(async (q, r) =>
      r.json({
        enabled: store.push.enabled,
        status: store.push.status,
        statusReason: store.push.statusReason,
        devices: await store.push.devices(q.admin.id),
      }),
    ),
  );
  // Tarayıcıdan yüklenen uygulama (PWA) bu açık anahtarla bildirim aboneliği açar.
  app.get(
    "/api/admin/devices/web-key",
    requireAdmin,
    route(async (_q, r) => r.json({ publicKey: await store.push.webPublicKey() })),
  );
  const webSubscription = z.object({
    endpoint: z.string().max(1024).refine(webPushEndpointOk, "Bilinmeyen bildirim servisi."),
    keys: z.object({
      p256dh: z.string().min(40).max(200).regex(/^[\w-]+=*$/),
      auth: z.string().min(16).max(64).regex(/^[\w-]+=*$/),
    }),
  });
  app.post(
    "/api/admin/devices",
    requireAdmin,
    route(async (q, r) => {
      realAdmin(q);
      const label = z.string().max(60).optional();
      const input = z
        .union([
          z.object({ platform: z.literal("web"), subscription: webSubscription, label }),
          z.object({ token: pushToken, platform: z.literal("android").default("android"), label }),
        ])
        .parse(q.body);
      r.status(201).json(await store.push.register(q.admin.id, input));
    }),
  );
  app.post(
    "/api/admin/devices/remove",
    requireAdmin,
    route(async (q, r) => {
      const input = z.union([z.object({ token: pushToken }), z.object({ endpoint: webSubscription.shape.endpoint })]).parse(q.body);
      r.json({ removed: await store.push.unregister(q.admin.id, input.token || input.endpoint) });
    }),
  );
  // Sahip: ekipte kimin telefonu kayıtlı, herkese test gönderip cihaz bazında sonuç.
  app.get(
    "/api/admin/devices/team",
    requireAdmin,
    route(async (_q, r) => r.json({ enabled: true, team: await store.push.team() })),
  );
  app.post(
    "/api/admin/devices/test-team",
    requireAdmin,
    route(async (q, r) => {
      realAdmin(q);
      const result = await store.push.notifyAdmins({
        title: "Rota Kars Yönetim",
        body: `Ekip testi (${q.admin.name}): bu telefon bildirim alıyor.`,
        url: "/yonetim",
        kind: "test",
      });
      r.json({ ...result, results: result.results.map((x) => ({ ...x, hint: x.code ? fcmHint(x.code) : null })) });
    }),
  );
  app.post(
    "/api/admin/devices/test",
    requireAdmin,
    route(async (q, r) => {
      realAdmin(q);
      const result = await store.push.notifyAdmins(
        { title: "Rota Kars Yönetim", body: "Test bildirimi: bu telefon bildirim alıyor.", url: "/yonetim", kind: "test" },
        { adminIds: [q.admin.id] },
      );
      r.json({ ...result, errors: result.errors.map((e) => ({ ...e, hint: fcmHint(e.code) })) });
    }),
  );
  const adminPassword = z.string().min(12, "Yönetici parolası en az 12 karakter olmalı.").max(200);
  app.post(
    "/api/admin/me/password",
    requireAdmin,
    route(async (q, r) => {
      const input = z.object({ current: z.string().max(300), next: adminPassword }).parse(q.body);
      await store.adminAuth.changePassword(q.admin, input);
      r.setHeader("Set-Cookie", "rota_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
      r.json({ ok: true, message: "Parola değişti. Yeni parolanızla tekrar giriş yapın." });
    }),
  );
  app.post(
    "/api/admin/me/2fa/setup",
    requireAdmin,
    route(async (q, r) => {
      if (q.adminCtx.bootstrap)
        throw new AppError(409, "Önce kendi yönetici hesabınızı oluşturun.");
      const setup = await store.adminAuth.beginTotp(q.admin);
      r.json({ ...setup, qrDataUrl: await QRCode.toDataURL(setup.otpauthUrl, { width: 220, margin: 1 }) });
    }),
  );
  app.post(
    "/api/admin/me/2fa/enable",
    requireAdmin,
    route(async (q, r) => {
      const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(q.body);
      await store.adminAuth.enableTotp(q.admin, code);
      await store.notifications
        .notifyAgency({
          subject: `Güvenlik: ${q.admin.name} iki adımlı doğrulamayı açtı`,
          body: `Güvenlik bildirimi\n${q.admin.name} (${q.admin.email}) hesabında iki adımlı doğrulama açıldı.\nBu işlemi o kişi yapmadıysa Kullanıcılar ekranından hesabı kapatıp 2FA'yı sıfırlayın.`,
          kind: "security_2fa_enabled",
          dedupeKey: "2fa:" + q.admin.id + ":" + Date.now(),
          pushUrl: "/yonetim?sekme=users",
        })
        .catch(() => {});
      r.json({ ok: true });
    }),
  );
  app.post(
    "/api/admin/me/2fa/disable",
    requireAdmin,
    route(async (q, r) => {
      const input = z.object({ password: z.string().max(300), code: z.string().regex(/^\d{6}$/) }).parse(q.body);
      await store.adminAuth.disableTotp(q.admin, input);
      r.json({ ok: true });
    }),
  );
  app.get(
    "/api/admin/users",
    requireAdmin,
    route(async (_q, r) => r.json(await store.adminAuth.listUsers())),
  );
  app.post(
    "/api/admin/users",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({ email: z.string().trim().email().max(254), name: clean, role: z.enum(ROLES), password: adminPassword })
        .parse(q.body);
      const user = await store.adminAuth.createUser(q.admin, input);
      // İlk kurulumda oluşturulan sahip hesabıyla doğrudan oturum açılır.
      if (q.adminCtx.bootstrap) {
        const login = await store.adminAuth.login({ email: input.email, password: input.password });
        if (login.sid) r.setHeader("Set-Cookie", adminCookie(login.sid));
      }
      r.status(201).json(user);
    }),
  );
  app.patch(
    "/api/admin/users/:id",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({ role: z.enum(ROLES).optional(), disabled: z.boolean().optional(), name: clean.optional() })
        .parse(q.body);
      if (q.params.id === q.admin.id && (input.disabled || (input.role && input.role !== "owner")))
        throw new AppError(409, "Kendi hesabınızın rolünü düşüremez veya kapatamazsınız.");
      r.json(await store.adminAuth.updateUser(q.admin, z.string().uuid().parse(q.params.id), input));
    }),
  );
  app.post(
    "/api/admin/users/:id/reset",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({ password: adminPassword.optional(), resetTotp: z.boolean().optional() })
        .parse(q.body);
      r.json(await store.adminAuth.resetUser(q.admin, z.string().uuid().parse(q.params.id), input));
    }),
  );
  // KVKK başvuruları (yalnız sahip): e-postaya göre veri dökümü ve silme.
  app.post(
    "/api/admin/kvkk/export",
    requireAdmin,
    route(async (q, r) => {
      const { email: target } = z.object({ email }).parse(q.body);
      r.json(await store.privacy.exportByEmail(target));
    }),
  );
  app.post(
    "/api/admin/kvkk/erase",
    requireAdmin,
    route(async (q, r) => {
      const { email: target } = z.object({ email, confirm: z.literal("SİL") }).parse(q.body);
      const result = await store.privacy.eraseByEmail(target);
      // Silinen kişinin e-postası denetim kaydına açık yazılmaz.
      await store.adminAuth.audit(
        q.admin,
        "kvkk_erase",
        { target: createHash("sha256").update(target.toLowerCase()).digest("hex").slice(0, 12), ...result },
        clientIp(q),
      );
      r.json(result);
    }),
  );
  app.get(
    "/api/admin/kvkk/retention",
    requireAdmin,
    (_q, r) => r.json(store.privacy.retention),
  );
  app.get(
    "/api/admin/audit",
    requireAdmin,
    route(async (_q, r) => r.json(await store.adminAuth.listAudit())),
  );
  app.get(
    "/api/admin/dashboard",
    requireAdmin,
    route(async (_q, r) => r.json(await store.dashboard())),
  );
  // Site içerikleri: tur metinleri/fotoğrafları (sahip + operasyon), iletişim bilgileri (sahip).
  const line = (max) => z.string().trim().max(max);
  const imagePath = z
    .string()
    .trim()
    .max(200)
    .regex(
      /^\/(images\/[\w-]+(?:\/[\w-]+)*\.(?:webp|jpe?g|png)|media\/[0-9a-f-]{36}\.(?:jpg|png|webp|avif))$/,
      "Geçersiz görsel yolu.",
    );
  // Alanların İngilizcesi (/en); boş alan eski çeviriyle ya da Türkçe gösterilir.
  const tourEnContent = z
    .object({
      name: line(80),
      subtitle: line(140),
      category: line(30),
      duration: line(40),
      location: line(80),
      season: line(40),
      departure: line(20),
      end: line(40),
      summary: line(1500),
      included: z.array(line(160).min(1)).max(20),
      excluded: z.array(line(160).min(1)).max(20),
      itinerary: z
        .array(
          z.object({ time: line(40), title: line(80).min(1), text: line(600) }),
        )
        .max(15),
      note: line(600),
      documents: z.array(line(300).min(1)).max(12),
      cardLabel: line(24),
    })
    .partial();
  const tourContent = z.object({
    name: line(80).min(3),
    subtitle: line(140),
    category: line(30),
    duration: line(40),
    location: line(80),
    season: line(40),
    departure: line(20),
    end: line(40),
    price: z.number().int().min(0).max(100000000),
    summary: line(1500).min(10),
    image: imagePath,
    gallery: z.array(imagePath).max(12),
    included: z.array(line(160).min(1)).max(20),
    excluded: z.array(line(160).min(1)).max(20),
    itinerary: z
      .array(z.object({ time: line(40), title: line(80).min(1), text: line(600) }))
      .max(15),
    note: line(600),
    documents: z.array(line(300).min(1)).max(12).default([]),
    minParticipants: z.number().int().min(0).max(60).default(0),
    minNoticeHours: z.number().int().min(0).max(720).default(0),
    cardLabel: line(24).default(""),
    // Oda dağılımı ve çocuk fiyatı (kuruş; bkz. stay.mjs).
    rooms: z
      .object({
        enabled: z.boolean(),
        single: z.number().int().min(0).max(100000000),
        triple: z.number().int().min(0).max(100000000),
      })
      .default(emptyRooms()),
    childPrice: z
      .object({
        enabled: z.boolean(),
        maxAge: z.number().int().min(1).max(17),
        infantMaxAge: z.number().int().min(0).max(6),
        mode: z.enum(["percent", "fixed"]),
        value: z.number().int().min(0).max(100000000),
      })
      .refine((c) => c.mode !== "percent" || c.value <= 100, {
        message: "Çocuk indirimi yüzde 100'ü aşamaz.",
        path: ["value"],
      })
      .refine((c) => c.maxAge > c.infantMaxAge, {
        message: "Çocuk yaş sınırı bebek yaş sınırından büyük olmalı.",
        path: ["maxAge"],
      })
      .default(emptyChildPrice()),
    privateTour: z
      .object({
        enabled: z.boolean(),
        groupName: line(80).default(""),
        priceText: line(160).default(""),
      })
      .default(emptyPrivateTour()),
    en: tourEnContent.optional(),
    enConfirm: z.array(z.enum(EN_FIELDS)).max(EN_FIELDS.length).optional(),
  }).refine((t) => !t.minParticipants || t.minNoticeHours >= 1, {
    message: "Asgari katılımcı sayısı girildiyse iptal bildirim süresi de girilmeli.",
    path: ["minNoticeHours"],
  });
  const parseTourContent = (body) => {
    const result = tourContent.safeParse(body);
    if (result.success) return result.data;
    throw new z.ZodError(
      result.error.issues.map((i) => ({ ...i, code: "custom", message: tourIssueMessage(i) })),
    );
  };
  const tourParam = (q) => tourIdSchema.parse(q.params.id);
  // Tur kopyalama (bkz. content.mjs): liste taslakları da içerir.
  app.get(
    "/api/admin/content/tours",
    requireAdmin,
    route(async (_q, r) => r.json(store.content.listTours())),
  );
  app.post(
    "/api/admin/content/tours/:id/copy",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          id: z
            .string()
            .trim()
            .min(3, "Adres en az 3 karakter olmalı.")
            .max(60, "Adres en fazla 60 karakter olabilir.")
            .regex(TOUR_SLUG, "Adreste yalnız küçük harf, rakam ve tire kullanın (ör. tiflis-gunubirlik)."),
          name: line(80).min(3),
        })
        .parse(q.body);
      r.status(201).json(await store.content.copyTour(tourParam(q), input, q.admin));
    }),
  );
  app.post(
    "/api/admin/content/tours/:id/visibility",
    requireAdmin,
    route(async (q, r) => {
      const { hidden } = z.object({ hidden: z.boolean() }).parse(q.body);
      r.json(await store.content.setTourHidden(tourParam(q), hidden));
    }),
  );
  app.delete(
    "/api/admin/content/tours/:id",
    requireAdmin,
    route(async (q, r) => r.json(await store.content.deleteTour(tourParam(q)))),
  );
  app.get(
    "/api/admin/content/tours/:id",
    requireAdmin,
    route(async (q, r) => r.json(await store.content.tour(tourParam(q)))),
  );
  app.post(
    "/api/admin/content/tours/:id",
    requireAdmin,
    route(async (q, r) => r.json(await store.content.saveTour(tourParam(q), parseTourContent(q.body), q.admin))),
  );
  app.post(
    "/api/admin/content/tours/:id/reset",
    requireAdmin,
    route(async (q, r) => r.json(await store.content.resetTour(tourParam(q), { keepPrice: true }))),
  );
  const https = (host) =>
    z.union([
      z.literal(""),
      z
        .string()
        .trim()
        .max(300)
        .url()
        .refine((u) => {
          try {
            const url = new URL(u);
            return url.protocol === "https:" && host.test(url.hostname);
          } catch {
            return false;
          }
        }, "Geçersiz bağlantı."),
    ]);
  const businessContent = z.object({
    phone: line(30).min(7),
    mobile: line(30),
    mobile2: line(30).default(""),
    email: z.string().trim().email().max(200),
    address: line(200).min(5),
    hours: line(120),
    whatsapp: z.string().trim().regex(/^\d{10,15}$/, "WhatsApp numarasını ülke koduyla, yalnız rakam girin (ör. 905459353410)."),
    whatsappLabel: line(40),
    instagram: https(/(^|\.)instagram\.com$/),
    facebook: https(/(^|\.)facebook\.com$/),
    mapsUrl: https(/(^|\.)(google\.[a-z.]+|goo\.gl|maps\.app\.goo\.gl)$/),
  });
  app.get(
    "/api/admin/content/business",
    requireAdmin,
    route(async (_q, r) => r.json(await store.content.business())),
  );
  app.post(
    "/api/admin/content/business",
    requireAdmin,
    route(async (q, r) => r.json(await store.content.saveBusiness(businessContent.parse(q.body), q.admin))),
  );
  // Duyuru şeridi: site içi yol ("/turlar/van") ya da https bağlantısı; başka şema kabul edilmez.
  const announcementContent = z
    .object({
      enabled: z.boolean(),
      text: line(140),
      textEn: line(140),
      link: z.union([
        z.literal(""),
        z
          .string()
          .trim()
          .max(300)
          .refine(
            (v) => (v.startsWith("/") && !v.startsWith("//")) || /^https:\/\/[^\s]+$/.test(v),
            "Bağlantı site içi bir yol (/turlar gibi) ya da https:// ile başlayan bir adres olmalı.",
          ),
      ]),
    })
    .refine((v) => !v.enabled || v.text.length >= 3, {
      message: "Duyuruyu açmak için Türkçe metni yazın.",
      path: ["text"],
    });
  app.get(
    "/api/admin/content/announcement",
    requireAdmin,
    route(async (_q, r) => r.json(await store.content.announcement())),
  );
  app.post(
    "/api/admin/content/announcement",
    requireAdmin,
    route(async (q, r) => r.json(await store.content.saveAnnouncement(announcementContent.parse(q.body), q.admin))),
  );
  // Hizmet sayfalarındaki araç kartları (sahip + operasyon, turlardaki fotoğraflar gibi).
  const serviceContent = z.object({
    vehicles: z
      .array(
        z.object({
          name: line(60).min(2),
          photos: z.array(imagePath).min(1).max(10),
        }),
      )
      .max(8),
  });
  const serviceIssueMessage = (issue) => {
    const [, index, part] = issue.path;
    if (index === undefined) return issue.code === "too_big" ? "En fazla 8 araç eklenebilir." : "Araç listesi geçersiz.";
    const label = `${index + 1}. araç`;
    if (part === "name")
      return issue.code === "too_big"
        ? `${label}: adı en fazla 60 karakter olabilir.`
        : `${label}: adını yazın (en az 2 karakter).`;
    if (part === "photos") {
      if (issue.code === "too_small") return `${label}: en az bir fotoğraf ekleyin.`;
      if (issue.code === "too_big") return `${label}: en fazla 10 fotoğraf olabilir.`;
      return `${label}: fotoğraflardan biri geçersiz.`;
    }
    return `${label} geçersiz.`;
  };
  const parseServiceContent = (body) => {
    const result = serviceContent.safeParse(body);
    if (result.success) return result.data;
    throw new z.ZodError(result.error.issues.map((i) => ({ ...i, code: "custom", message: serviceIssueMessage(i) })));
  };
  const serviceParam = (q) => z.string().regex(TOUR_SLUG).max(60).parse(q.params.id);
  app.get(
    "/api/admin/content/services",
    requireAdmin,
    route(async (_q, r) => r.json(store.content.listServices())),
  );
  app.get(
    "/api/admin/content/services/:id",
    requireAdmin,
    route(async (q, r) => r.json(await store.content.service(serviceParam(q)))),
  );
  app.post(
    "/api/admin/content/services/:id",
    requireAdmin,
    route(async (q, r) => r.json(await store.content.saveService(serviceParam(q), parseServiceContent(q.body), q.admin))),
  );
  app.post(
    "/api/admin/content/services/:id/reset",
    requireAdmin,
    route(async (q, r) => r.json(await store.content.resetService(serviceParam(q)))),
  );
  app.post(
    "/api/admin/requests/:id",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          status: z.enum(Object.keys(REQUEST_STATUS)).optional(),
          note: z.string().trim().min(1).max(1000).optional(),
        })
        .refine((v) => v.status || v.note, "Durum veya not girin.")
        .parse(q.body);
      r.json(await store.updateRequest(z.string().uuid().parse(q.params.id), input, q.admin));
    }),
  );
  app.get(
    "/api/admin/counts",
    requireAdmin,
    route(async (_q, r) => r.json(await store.counts())),
  );
  app.get(
    "/api/admin/overview",
    requireAdmin,
    route(async (_q, r) => r.json(await store.overview())),
  );
  app.post(
    "/api/admin/hotels",
    requireAdmin,
    route(async (q, r) => {
      const hotel = z
        .object({
          id: z.string().uuid().optional(),
          name: clean,
          location: clean,
          description: z.string().trim().min(10).max(2000),
          amenities: z.array(z.string().trim().min(1).max(80)).max(12),
          image: z.string().regex(localImage).optional(),
          active: z.boolean(),
        })
        .parse(q.body);
      r.json(await store.upsertHotel(hotel));
    }),
  );
  app.get(
    "/api/admin/articles",
    requireAdmin,
    route(async (_q, r) => r.json(await store.articles.adminList())),
  );
  // Yazı kaydı: yeni ya da düzenleme (id ile). Gövde Markdown alt kümesidir.
  const articleImage =
    /^(\/images\/[\w-]+(?:\/[\w-]+)*\.(?:webp|jpe?g|png)|\/media\/[0-9a-f-]{36}\.(?:jpg|png|webp|avif))$/;
  app.post(
    "/api/admin/articles",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          id: z.string().uuid().optional(),
          slug: z
            .string()
            .trim()
            .max(80)
            .regex(/^([a-z0-9]+(?:-[a-z0-9]+)*)?$/, "Adres yalnız küçük harf, rakam ve tire içerebilir.")
            .default(""),
          title: z.string().trim().min(5).max(140),
          summary: z.string().trim().min(20).max(320),
          category: z.enum(Object.keys(ARTICLE_CATEGORIES)),
          cover: z.string().regex(articleImage, "Kapak görseli sitedeki ya da yüklenen bir görsel olmalı."),
          body: z.string().trim().min(50).max(30000),
          tourIds: z.array(tourIdSchema).max(10).default([]),
          status: z.enum(["draft", "published"]),
          // İsteğe bağlı İngilizce sürüm (/en/rehber); üçü dolunca İngilizce gösterilir.
          en: z
            .object({
              title: z.string().trim().max(140).default(""),
              summary: z.string().trim().max(320).default(""),
              body: z.string().trim().max(30000).default(""),
            })
            .nullable()
            .optional(),
        })
        .parse(q.body);
      r.json(await store.articles.save(input, q.admin));
    }),
  );
  app.delete(
    "/api/admin/articles/:id",
    requireAdmin,
    route(async (q, r) => {
      await store.articles.remove(z.string().uuid().parse(q.params.id));
      r.status(204).end();
    }),
  );
  app.delete(
    "/api/admin/hotels/:id",
    requireAdmin,
    route(async (q, r) => r.json(await store.removeHotel(z.string().uuid().parse(q.params.id)))),
  );
  app.get(
    "/api/admin/reviews",
    requireAdmin,
    route(async (_q, r) =>
      r.json({
        ...(await reviewsService.get(await store.assignments())),
        assignments: await store.assignments(),
      }),
    ),
  );
  // Katılımcı yorumları: onay bekleyenler önce. Onaylanan tur sayfasında görünür.
  app.get(
    "/api/admin/guest-reviews",
    requireAdmin,
    route(async (_q, r) => r.json(await store.guestReviews.adminList())),
  );
  app.post(
    "/api/admin/guest-reviews/:id",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({ status: z.enum(["approved", "rejected", "pending"]) })
        .parse(q.body);
      r.json(
        await store.guestReviews.moderate(
          z.string().uuid().parse(q.params.id),
          input.status,
        ),
      );
    }),
  );
  app.delete(
    "/api/admin/guest-reviews/:id",
    requireAdmin,
    route(async (q, r) =>
      r.json(
        await store.guestReviews.remove(z.string().uuid().parse(q.params.id)),
      ),
    ),
  );
  app.post(
    "/api/admin/reviews/assign",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          reviewId: z.string().min(1).max(500),
          tourIds: z.array(tourIdSchema).max(100),
        })
        .parse(q.body);
      await store.assignReview(input.reviewId, input.tourIds);
      r.json({
        ok: true,
      });
    }),
  );
  app.use("/api", (_q, r) =>
    r.status(404).json({
      message: "Bu işlem bulunamadı.",
    }),
  );
  app.use((err, q, r, _next) => {
    if (err instanceof z.ZodError)
      return r.status(400).json({
        message: validationMessage(err),
        details: err.issues.map((i) => ({
          field: i.path.join("."),
          message: i.message,
        })),
      });
    if (err instanceof AppError)
      return r.status(err.status).json({
        message: err.message,
      });
    if (err.type === "entity.too.large")
      return r.status(413).json({
        message: "Dosya çok büyük. Görseller en fazla 8 MB, videolar en fazla 150 MB olabilir.",
      });
    if (err.type === "entity.parse.failed")
      return r.status(400).json({
        message: "Geçersiz istek.",
      });
    // Kişisel veri sızdırmadan teşhis için yeterli bilgi: istek kimliği, yol ve yığın.
    console.error(
      JSON.stringify({
        level: "error",
        requestId: q.id,
        method: q.method,
        path: q.path,
        error: err.name,
        message: String(err.message || "").slice(0, 300),
        stack: String(err.stack || "")
          .split("\n")
          .slice(0, 6)
          .join(" | "),
      }),
    );
    r.status(500).json({
      message: "İşlem tamamlanamadı. Lütfen yeniden deneyin.",
    });
  });
  return app;
}
