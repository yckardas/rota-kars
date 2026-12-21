import { useEffect, useRef } from "react";
import { Link, useLang } from "../lib/i18n";
import { googleAdsEnabled } from "../lib/googleAds";
import {
  metaPixelActive,
  setConsent,
  useCookieConsent,
} from "../lib/metaPixel";
// Reklam ölçüm çerezleri (Meta Pikseli, Google Ads) için onay bandı. Yalnız biri tanımlıyken ve
// ziyaretçi henüz seçim yapmamışsa (ya da alt bilgiden yeniden açtıysa) görünür.
// "Reddet" ve "Kabul et" eşit ağırlıkta; seçim yapılmadan hiçbir ölçüm çerezi yazılmaz.
// Bant metni, sitede hangi ölçüm araçları açıksa onları anar.
function bannerText() {
  const meta = metaPixelActive(),
    google = googleAdsEnabled();
  if (meta && google)
    return "Sitenin çalışması için gereken zorunlu çerezler her zaman açık. İzin verirseniz Facebook, Instagram ve Google reklamlarımızın sonuç verip vermediğini ölçmek için Meta Pikseli ve Google Ads çerezlerini de kullanırız; bu durumda gezdiğiniz sayfalar, incelediğiniz turlar, rezervasyon tutarı ve tarayıcı bilgileriniz yurt dışındaki Meta’ya ve Google’a aktarılır.";
  if (google)
    return "Sitenin çalışması için gereken zorunlu çerezler her zaman açık. İzin verirseniz Google reklamlarımızın sonuç verip vermediğini ölçmek için Google Ads çerezlerini de kullanırız; bu durumda rezervasyon, talep ve iletişim tıklamalarınız, tutarı, ilgili sayfanın adresi ve tarayıcı bilgileriniz yurt dışındaki Google’a aktarılır.";
  return "Sitenin çalışması için gereken zorunlu çerezler her zaman açık. İzin verirseniz Facebook ve Instagram reklamlarımızın sonuç verip vermediğini ölçmek için Meta Pikseli çerezlerini de kullanırız; bu durumda gezdiğiniz sayfalar, incelediğiniz turlar, rezervasyon tutarı ve tarayıcı bilgileriniz yurt dışındaki Meta’ya aktarılır.";
}
export function CookieConsent() {
  const { enabled, choice, reopened } = useCookieConsent(),
    { t } = useLang(),
    ref = useRef<HTMLElement>(null);
  const open = enabled && (!choice || reopened);
  // Alt bilgiden açılınca odak banda taşınır (klavye kullanıcısı nerede olduğunu bilsin).
  useEffect(() => {
    if (open && reopened) ref.current?.focus();
  }, [open, reopened]);
  if (!open) return null;
  return (
    <section
      ref={ref}
      className="cookie-consent"
      role="region"
      aria-labelledby="cookie-consent-title"
      tabIndex={-1}
    >
      <h2 id="cookie-consent-title">{t("Çerez tercihiniz")}</h2>
      <p>
        {t(bannerText())}{" "}
        <Link to="/bilgilendirme#cerez">{t("Çerez politikası")}</Link>
      </p>
      <div className="cookie-consent-actions">
        <button
          type="button"
          className="btn btn-small"
          onClick={() => setConsent("denied")}
        >
          {t("Reddet")}
        </button>
        <button
          type="button"
          className="btn btn-small"
          onClick={() => setConsent("granted")}
        >
          {t("Kabul et")}
        </button>
      </div>
      {choice && (
        <p className="cookie-consent-current">
          {choice === "granted"
            ? t("Şu anki seçiminiz: kabul edildi.")
            : t("Şu anki seçiminiz: reddedildi.")}
        </p>
      )}
    </section>
  );
}
