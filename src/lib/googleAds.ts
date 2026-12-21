// Google Ads dönüşüm etiketi (gtag.js): Google arama ve Haritalar reklamlarının
// getirdiği rezervasyon, talep ve WhatsApp/telefon tıklamalarını ölçer. Meta
// Pikseliyle aynı çerez onayına bağlıdır (onay ve olay akışı metaPixel.ts'te):
// ziyaretçi "Kabul et" demeden Google'a hiçbir istek gitmez, betik de yüklenmez.
//
// Yeniden pazarlama ve sayfa görüntüleme gönderilmez; yalnız dönüşüm olayları gider.
// Gelişmiş dönüşümler (e-posta/telefon gönderimi) kullanılmaz.
import type { GoogleAdsConfig, GoogleAdsConversion } from "./types";

type Gtag = (...args: unknown[]) => void;
type GoogleWindow = Window & { dataLayer?: unknown[]; gtag?: Gtag };

let config: GoogleAdsConfig | null = null,
  loaded = false;

// Reklam tıklamasının kimliği (gclid / gbraid) yalnız açılış adresinde gelir. Ziyaretçi
// onayı başka bir sayfada verirse adres değişmiş olur; bu yüzden kimlik açılışta yalnız
// bellekte tutulur (onaysız hiçbir yere yazılmaz) ve onayla birlikte Google'ın kendi
// çerez biçimiyle kaydedilir ki dönüşüm doğru reklama bağlansın.
const CLICK_ID = /^[A-Za-z0-9_-]{10,200}$/;
const landingClick = (() => {
  try {
    const q = new URLSearchParams(location.search);
    const pick = (k: string) => {
      const v = q.get(k);
      return v && CLICK_ID.test(v) ? v : null;
    };
    return { gclid: pick("gclid"), gbraid: pick("gbraid") };
  } catch {
    return { gclid: null, gbraid: null };
  }
})();

const cookieDomain = () => {
  const host = location.hostname.replace(/^www\./, "");
  return /^[\d.]+$|^localhost$|\.localhost$/.test(host)
    ? ""
    : `; domain=.${host}`;
};

function hasCookie(name: string) {
  return document.cookie.split(/;\s*/).some((c) => c.startsWith(name + "="));
}

function rememberClick() {
  const now = Math.floor(Date.now() / 1000),
    secure = location.protocol === "https:" ? "; Secure" : "",
    // Google'ın dönüşüm bağlayıcısının süresi: 90 gün.
    attrs = `; Max-Age=${90 * 24 * 60 * 60}; path=/${cookieDomain()}; SameSite=Lax${secure}`;
  if (landingClick.gclid && !hasCookie("_gcl_aw"))
    document.cookie = `_gcl_aw=GCL.${now}.${landingClick.gclid}${attrs}`;
  if (landingClick.gbraid && !hasCookie("_gcl_gb"))
    document.cookie = `_gcl_gb=GCL.${now}.${landingClick.gbraid}${attrs}`;
}

export function configureGoogleAds(next: GoogleAdsConfig | null | undefined) {
  config = next && /^AW-\d{6,15}$/.test(next.id) && next.labels ? next : null;
}

export const googleAdsEnabled = () => Boolean(config);

const gtag = (...args: unknown[]) => (window as GoogleWindow).gtag?.(...args);

// Yalnız çerez onayından sonra çağrılır (metaPixel.ts).
export function loadGoogleAds() {
  if (loaded || !config) return;
  loaded = true;
  rememberClick();
  const w = window as GoogleWindow;
  w.dataLayer = w.dataLayer || [];
  if (!w.gtag)
    // Google'ın resmî yükleyicisinin satır içi betik olmadan (CSP) karşılığı. gtag.js
    // kuyruğa dizi değil "arguments" nesnesi bekler.
    w.gtag = function () {
      // eslint-disable-next-line prefer-rest-params
      w.dataLayer!.push(arguments);
    };
  // Onay bandında kabul edildiği için ölçüm açık; kişiselleştirilmiş reklam (yeniden
  // pazarlama) kullanılmadığı için kapalı.
  gtag("consent", "default", {
    ad_storage: "granted",
    ad_user_data: "granted",
    ad_personalization: "denied",
    analytics_storage: "denied",
  });
  gtag("js", new Date());
  gtag("config", config.id, {
    send_page_view: false,
    allow_ad_personalization_signals: false,
  });
  const s = document.createElement("script");
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(config.id)}`;
  document.head.appendChild(s);
}

export function grantGoogleAds() {
  if (!loaded) return loadGoogleAds();
  gtag("consent", "update", { ad_storage: "granted", ad_user_data: "granted" });
}

// Onay geri alınınca ölçüm durur ve Google'ın birinci taraf çerezleri silinir.
export function revokeGoogleAds() {
  if (loaded)
    gtag("consent", "update", {
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
    });
  const domain = cookieDomain();
  for (const name of ["_gcl_au", "_gcl_aw", "_gcl_gb", "_gcl_dc"])
    for (const d of ["", domain, domain.replace("domain=.", "domain=")])
      document.cookie = `${name}=; Max-Age=0; path=/${d}`;
}

// Dönüşüm olayı. value kuruş verilir (sitenin her yerindeki gibi), Google'a TL gider.
// transactionId aynı satın almanın iki kez sayılmasını önler; rezervasyon numarasının
// kendisi değil, özetidir.
export function googleConversion(
  kind: GoogleAdsConversion,
  data: { value?: unknown; transactionId?: string } = {},
) {
  const label = config?.labels[kind];
  if (!config || !label) return;
  loadGoogleAds();
  gtag("event", "conversion", {
    send_to: `${config.id}/${label}`,
    ...(typeof data.value === "number" && data.value > 0
      ? { value: Math.round(data.value) / 100, currency: "TRY" }
      : {}),
    ...(data.transactionId ? { transaction_id: data.transactionId } : {}),
  });
}
