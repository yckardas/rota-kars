// Meta Pikseli: Facebook/Instagram reklamlarının siteye getirdiği ziyaret, talep ve
// rezervasyonları ölçer. Yalnız sunucuda META_PIXEL_ID tanımlıysa ve ziyaretçi çerez
// bandında "Kabul et" dediyse yüklenir; reddederse ya da hiç seçmezse Meta'ya hiçbir
// istek gitmez. Yönetim paneli ve Android yönetici uygulamasında hiç çalışmaz.
//
// Meta her olayla sayfanın tam adresini alır. Bu yüzden adresinde bilet, ödeme oturumu
// veya parola anahtarı taşıyan sayfalarda olay gönderilmez; sayfa geçişlerini de
// piksel değil biz sayarız (disablePushState), böylece bu sayfalar atlanır.
import { useSyncExternalStore } from "react";
import { stripLang } from "./i18n";
import { isNativeApp } from "./native";
import {
  configureGoogleAds,
  googleAdsEnabled,
  googleConversion,
  grantGoogleAds,
  loadGoogleAds,
  revokeGoogleAds,
} from "./googleAds";
import type { GoogleAdsConfig, GoogleAdsConversion } from "./types";

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[][];
  push: Fbq;
  loaded: boolean;
  version: string;
  disablePushState?: boolean;
  allowDuplicatePageViews?: boolean;
};
type MetaWindow = Window & { fbq?: Fbq; _fbq?: Fbq };

export type ConsentChoice = "granted" | "denied";
export const CONSENT_KEY = "rota-cookie-consent-v1";
// Seçim bir yıl geçerli; sonra band yeniden sorar.
const CONSENT_MAX_AGE = 365 * 24 * 60 * 60 * 1000;
const SCRIPT_SRC = "https://connect.facebook.net/en_US/fbevents.js";

// Adresinde kişiye özel anahtar ya da rezervasyon numarası olan sayfalar. Ödeme
// sonucunun kimliksiz adresi (/odeme/sonuc) satın alma olayı için açıktır.
const PRIVATE_PATH =
  /^\/(odeme|bilet|yorum|yonetim|hesabim|rezervasyonum|uyelik\/(eposta-dogrula|parola-yenile|parolami-unuttum))(\/|$)/;
export const isPrivatePath = (pathname: string) => {
  const p = stripLang(pathname);
  return p !== "/odeme/sonuc" && PRIVATE_PATH.test(p);
};

let pixelId: string | null = null,
  loaded = false,
  // localStorage yazılamıyorsa (gizli sekme) seçim bu sayfa açıkken bellekte tutulur.
  memoryChoice: ConsentChoice | null = null,
  // Seçim yapılmışken band alt bilgiden yeniden açıldı mı?
  reopened = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

function readStored(): { choice: ConsentChoice; at: number } | null {
  try {
    const raw = localStorage.getItem(CONSENT_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { choice?: unknown; at?: unknown };
    const at = Number(v.at);
    if (
      (v.choice !== "granted" && v.choice !== "denied") ||
      !Number.isFinite(at)
    )
      return null;
    if (Date.now() - at > CONSENT_MAX_AGE) return null;
    return { choice: v.choice, at };
  } catch {
    return null;
  }
}
export const readConsent = (): ConsentChoice | null =>
  readStored()?.choice ?? memoryChoice;

// Reklam ölçümü bu sitede kullanılıyor mu (Meta Pikseli veya Google Ads etiketi
// tanımlı, yönetici uygulaması değil)? Çerez bandı buna göre görünür.
export const metaPixelActive = () => Boolean(pixelId);
export const pixelEnabled = () =>
  (Boolean(pixelId) || googleAdsEnabled()) && !isNativeApp();
const canTrack = () => pixelEnabled() && readConsent() === "granted";

function load() {
  if (loaded || !pixelId) return;
  loaded = true;
  const w = window as MetaWindow;
  if (!w.fbq) {
    // Meta'nın resmî yükleyicisinin satır içi betik olmadan (CSP) karşılığı: betik
    // gelene kadar çağrılar kuyrukta bekler.
    const q = function (...args: unknown[]) {
      if (q.callMethod) q.callMethod(...args);
      else q.queue.push(args);
    } as Fbq;
    q.push = q;
    q.loaded = true;
    q.version = "2.0";
    q.queue = [];
    w.fbq = q;
    if (!w._fbq) w._fbq = q;
  }
  w.fbq.disablePushState = true;
  w.fbq.allowDuplicatePageViews = true;
  const s = document.createElement("script");
  s.async = true;
  s.src = SCRIPT_SRC;
  document.head.appendChild(s);
  // Otomatik düğme/sayfa verisi toplama kapalı: yalnız bizim gönderdiğimiz olaylar gider.
  w.fbq("set", "autoConfig", false, pixelId);
  w.fbq("init", pixelId);
}

// Onay geri alınınca Meta'nın birinci taraf çerezleri silinir.
function clearMetaCookies() {
  const host = location.hostname.replace(/^www\./, "");
  for (const name of ["_fbp", "_fbc"])
    for (const domain of ["", `; domain=${host}`, `; domain=.${host}`])
      document.cookie = `${name}=; Max-Age=0; path=/${domain}`;
}

// Katalogdaki reklam ölçümü ayarı: Meta Pikseli kimliği ve Google Ads etiketi. Her
// çizimde çağrılır; yalnız ayar değişince bir şey yapar.
let configKey = "";
export function configureMetaPixel(
  id: string | null | undefined,
  googleAds?: GoogleAdsConfig | null,
) {
  const next = id && /^\d{6,20}$/.test(id) ? id : null;
  const key = JSON.stringify([next, googleAds ?? null]);
  if (key === configKey) return;
  configKey = key;
  pixelId = next;
  configureGoogleAds(googleAds);
  if (canTrack()) {
    load();
    loadGoogleAds();
  }
  // Çizim sırasında çağrılır: dinleyiciler (çerez bandı) çizim bittikten sonra uyarılır.
  queueMicrotask(notify);
}

export function setConsent(choice: ConsentChoice) {
  try {
    localStorage.setItem(
      CONSENT_KEY,
      JSON.stringify({ choice, at: Date.now() }),
    );
  } catch {
    /* gizli sekme */
  }
  memoryChoice = choice;
  const fbq = (window as MetaWindow).fbq;
  if (choice === "granted") {
    if (loaded) fbq?.("consent", "grant");
    else load();
    grantGoogleAds();
    pageView(location.pathname);
  } else {
    if (loaded) fbq?.("consent", "revoke");
    clearMetaCookies();
    revokeGoogleAds();
  }
  reopened = false;
  notify();
}
// Çerez bandını yeniden açmak için (alt bilgideki "Çerez tercihleri").
export function openConsentPanel() {
  reopened = true;
  notify();
}

// Çerez bandı ve alt bilgi için; değer değişince yeniden çizilir.
type ConsentState = {
  enabled: boolean;
  choice: ConsentChoice | null;
  reopened: boolean;
};
let snapshot: ConsentState = { enabled: false, choice: null, reopened: false };
const getSnapshot = () => {
  const enabled = pixelEnabled(),
    choice = readConsent();
  if (
    snapshot.enabled !== enabled ||
    snapshot.choice !== choice ||
    snapshot.reopened !== reopened
  )
    snapshot = { enabled, choice, reopened };
  return snapshot;
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const useCookieConsent = () =>
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

// Google Ads'te dönüşüm sayılan Meta olayları.
const GOOGLE_CONVERSIONS: Partial<Record<string, GoogleAdsConversion>> = {
  Purchase: "purchase",
  Lead: "lead",
  Contact: "contact",
};

function send(
  method: "track" | "trackCustom",
  event: string,
  data?: Record<string, unknown>,
  eventID?: string,
) {
  if (!canTrack()) return;
  if (isPrivatePath(location.pathname)) return;
  const google = GOOGLE_CONVERSIONS[event];
  if (google)
    googleConversion(google, { value: data?.value, transactionId: eventID });
  if (!pixelId) return;
  load();
  // Sitede tutarlar kuruş; Meta TL bekler.
  const payload =
    data && typeof data.value === "number"
      ? { ...data, value: Math.round(data.value) / 100 }
      : (data ?? {});
  (window as MetaWindow).fbq?.(
    method,
    event,
    payload,
    ...(eventID ? [{ eventID }] : []),
  );
}

export function pageView(pathname: string) {
  if (isPrivatePath(pathname)) return;
  send("track", "PageView");
}

// Meta standart olayları. value kuruş verilir (sitenin her yerindeki gibi), TL'ye
// burada çevrilir; içerik kimliği tur kimliğidir.
export type PixelEvent =
  | "ViewContent"
  | "InitiateCheckout"
  | "AddPaymentInfo"
  | "Lead"
  | "Contact"
  | "Purchase";
export function trackEvent(
  event: PixelEvent,
  data?: Record<string, unknown>,
  eventID?: string,
) {
  send("track", event, data, eventID);
}

// WhatsApp ve telefon bağlantılarına tıklama: "Contact" olayı. Tüm site için tek
// dinleyici; bağlantının hangi bileşende olduğu önemli değil.
let contactListener = false;
export function listenForContactClicks() {
  if (contactListener) return;
  contactListener = true;
  document.addEventListener(
    "click",
    (e) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      const href = a?.getAttribute("href") || "";
      const channel = /^https:\/\/(wa\.me|api\.whatsapp\.com)\//.test(href)
        ? "whatsapp"
        : href.startsWith("tel:")
          ? "phone"
          : null;
      if (channel) trackEvent("Contact", { content_category: channel });
    },
    { capture: true },
  );
}

// Olay kimliği: Meta aynı satın almayı iki kez sayarsa birleştirir (ileride sunucudan
// da gönderilirse aynı kimlik kullanılır). Rezervasyon numarasının kendisi gitmez.
async function eventIdFor(kind: string, reference: string) {
  try {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`rota-kars:${kind}:${reference}`),
    );
    return (
      kind +
      "_" +
      Array.from(new Uint8Array(digest).slice(0, 12), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("")
    );
  } catch {
    return undefined;
  }
}

// Satın alma (ödeme sonucu sayfası). Sayfanın adresinde ödeme oturumu kimliği var;
// önce cleanUrl ile kimliksiz adrese geçilir, olay ancak adres temizse gönderilir.
export function trackPurchase(
  cleanUrl: () => void,
  p: {
    reference: string;
    value: number;
    contentId?: string;
    contentName?: string;
    count?: number;
  },
) {
  if (!canTrack()) return;
  cleanUrl();
  void (async () => {
    const eventID = await eventIdFor("purchase", p.reference);
    // Yönlendirici adresi aynı anda değiştirmediyse kısa süre beklenir; temizlenmezse
    // olay hiç gönderilmez.
    for (let i = 0; i < 20 && isPrivatePath(location.pathname); i++)
      await new Promise((r) => setTimeout(r, 50));
    trackEvent(
      "Purchase",
      {
        value: p.value,
        currency: "TRY",
        content_type: "product",
        ...(p.contentId ? { content_ids: [p.contentId] } : {}),
        ...(p.contentName ? { content_name: p.contentName } : {}),
        ...(p.count ? { num_items: p.count } : {}),
      },
      eventID,
    );
  })();
}
