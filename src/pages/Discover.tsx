// Keşif sayfası: Ani Harabeleri (/kesfet/ani). Hatıra kartı dünyasının parçaları
// üstüne kurulur: açılışta çok görüntülü kart (kart masaya yerleşir, başlık şeridi
// oturur), tarih rota çizgisi olarak ekrana girince çizilir, örnek yürüyüş şematik
// haritada kırmızı rota olarak akar ve duraklar sırayla belirir. Hareket azaltma
// tercihinde her şey baştan yerinde ve durağandır.
import { useState, type CSSProperties } from "react";
import { useParams } from "react-router-dom";
import { ArrowRight, ChevronRight, Clock3, Footprints, MapPin, Shirt, Sun, Ticket, TriangleAlert, type LucideIcon } from "lucide-react";
import { Link, useLang } from "../lib/i18n";
import { responsive } from "../lib/images";
import { develop, useReveal } from "../lib/reveal";
import { PlaceTour } from "../components/PlaceTour";
import { TourCard } from "../components/TourCard";
import type { Catalog } from "../lib/types";
import { ANI, PLACES } from "../lib/discover-places";
import { DiscoverPlace } from "./DiscoverPlace";

// Şematik yürüyüş haritasında (ölçekli değil) duraklar arasındaki rota; durakların yeri ve
// metni server/places.json'da.
const ROUTE =
  "M300 62 C 380 80, 440 110, 468 150 S 505 210, 510 245 C 470 268, 420 268, 368 262 S 290 290, 250 318 C 262 352, 290 372, 318 388 M250 318 C 190 290, 140 240, 130 168 S 220 70, 300 62";

const TIP_ICONS: Record<string, LucideIcon> = { sun: Sun, clock: Clock3, shirt: Shirt, ticket: Ticket, alert: TriangleAlert };

export function Discover({ catalog }: { catalog: Catalog }) {
  const { slug } = useParams(),
    { t } = useLang();
  if (slug === "ani") return <AniPage catalog={catalog} />;
  const place = slug ? PLACES[slug] : undefined;
  if (place) return <DiscoverPlace key={place.slug} place={place} catalog={catalog} />;
  return (
      <div className="container empty-state">
        <h1>{t("Bu sayfa bulunamadı.")}</h1>
        <Link className="btn" to="/turlar">
          {t("Turlara dön")}
        </Link>
      </div>
  );
}

function AniPage({ catalog }: { catalog: Catalog }) {
  const { t } = useLang();
  const timeline = useReveal<HTMLDivElement>(),
    walk = useReveal<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const tour = catalog.tours.find((x) => x.id === "ani-cildir");
  return (
    <div className="discover-page">
      <div className="container breadcrumb">
        <Link to="/">{t("Ana sayfa")}</Link>
        <ChevronRight size={12} />
        <Link to="/turlar/ani-cildir">{tour?.name || "Ani"}</Link>
        <ChevronRight size={12} />
        <span>{t(ANI.title)}</span>
      </div>
      <section className="container kp-detail-card discover-hero" aria-labelledby="discover-title">
        <div className="kp-card">
          <div className="kp-views kp-views-single">
            <div className="kp-main-view">
              <img
                {...responsive("/images/tours/ani.webp", "(max-width: 760px) 100vw, 62vw")}
                alt={t("Ani Katedrali ve çevresindeki ovada kalıntılar")}
                width="1280"
                height="720"
                fetchPriority="high"
              />
              <div className="kp-title">
                <h1 id="discover-title">{t(ANI.title)}</h1>
                <p>{t(ANI.tagline)}</p>
              </div>
            </div>
          </div>
          <div className="kp-strip kp-detail-strip">
          <dl className="kp-facts discover-facts">
            <div>
              <dt>{t("Konum")}</dt>
              <dd>
                <MapPin size={16} /> {t("Kars’a yaklaşık 45 km")}
              </dd>
            </div>
            <div>
              <dt>{t("Koruma")}</dt>
              <dd>{t("UNESCO Dünya Mirası · 2016")}</dd>
            </div>
            <div>
              <dt>{t("Yürüyüş")}</dt>
              <dd>
                <Footprints size={16} /> {t("2–3 saat")}
              </dd>
            </div>
          </dl>
          <Link className="btn" to="/turlar/ani-cildir">
            {t("Rehberle gezin")} <ArrowRight size={17} />
          </Link>
          </div>
          <p className="kp-printed">
            <span>{t("Arpaçay kanyonunun kıyısında, Türkiye–Ermenistan sınırında")}</span>
            <span>
              <Link to="/gorsel-kaynaklari">{t("Fotoğraf: Martin Lopatka, CC BY-SA 2.0")}</Link>
            </span>
          </p>
        </div>
      </section>

      <div className="container discover-layout">
        {tour && (
          <PlaceTour
            tour={tour}
            heading={ANI.tour.heading}
            text={ANI.tour.text}
          />
        )}
        <section className="detail-content discover-intro">
          <figure className="discover-photo">
            <img
              {...responsive("/images/ani.webp", "(max-width: 860px) 100vw, 36vw")}
              {...develop}
              alt={t("Karla kaplı Ani’de bir kilise")}
              loading="lazy"
              decoding="async"
            />
            <figcaption>{t("Kışın Ani: karın altında bin yıllık taşlar.")}</figcaption>
          </figure>
          <h2>{t(ANI.intro.heading)}</h2>
          {ANI.intro.paragraphs.map((text) => (
            <p key={text} className="lead-copy">
              {t(text)}
            </p>
          ))}
        </section>

        <section className="detail-content discover-timeline" aria-labelledby="timeline-title">
          <h2 id="timeline-title">{t(ANI.timeline.heading)}</h2>
          <div className="itinerary kp-await" ref={timeline}>
            {ANI.timeline.items.map((s, i) => (
              <div key={s.year} style={{ "--i": i } as CSSProperties}>
                <span className="itinerary-time">{s.year}</span>
                <div>
                  <h3>{t(s.title)}</h3>
                  <p>{t(s.text)}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="detail-content discover-walk" aria-labelledby="walk-title">
          <h2 id="walk-title">{t(ANI.walk.heading)}</h2>
          <p className="muted">{t(ANI.walk.note)}</p>
          <div className="walk-grid kp-await" ref={walk}>
            <figure className="walk-map">
              <svg viewBox="0 0 600 420" role="img" aria-labelledby="walk-map-title">
                <title id="walk-map-title">{t("Ani yürüyüş rotasının şematik haritası")}</title>
                <path className="walk-river" d="M560 0 C 600 120, 560 240, 540 300 S 430 410, 330 418 S 150 400, 90 360" />
                <text className="walk-river-label" x="548" y="118" transform="rotate(78 548 118)">
                  Arpaçay
                </text>
                <path className="walk-wall" d="M60 120 L 120 70 L 220 46 L 300 40 L 390 52 L 470 88 L 520 130" />
                <text className="walk-wall-label" x="168" y="50">
                  {t("Surlar")}
                </text>
                <path className="walk-route" d={ROUTE} pathLength={1} />
                {ANI.walk.stops.map((s, i) => (
                  <g
                    key={s.name}
                    className={"walk-stop" + (active === i ? " is-active" : "")}
                    style={{ "--i": i } as CSSProperties}
                    transform={`translate(${s.x} ${s.y})`}
                    onMouseEnter={() => setActive(i)}
                    onMouseLeave={() => setActive(null)}
                  >
                    <circle r="13" />
                    <text dy="4.5">{i + 1}</text>
                  </g>
                ))}
              </svg>
            </figure>
            <ol className="walk-stops">
              {ANI.walk.stops.map((s, i) => (
                <li key={s.name} className={active === i ? "is-active" : ""} style={{ "--i": i } as CSSProperties}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(i)}
                    onMouseLeave={() => setActive(null)}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive(null)}
                    aria-describedby={`walk-stop-${i}`}
                  >
                    <b>{i + 1}</b>
                    <span>{t(s.name)}</span>
                  </button>
                  <p id={`walk-stop-${i}`}>{t(s.text)}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="discover-tips" aria-labelledby="tips-title">
          <h2 id="tips-title">{t("Gitmeden bilin.")}</h2>
          <div className="discover-tip-grid">
            {ANI.tips.map((tip) => {
              const Icon = TIP_ICONS[tip.icon];
              return (
                <article key={tip.title} className="discover-tip">
                  <h3>
                    <Icon size={17} /> {t(tip.title)}
                  </h3>
                  <p>{t(tip.text)}</p>
                </article>
              );
            })}
          </div>
        </section>

        {tour && (
          <section className="discover-cta" aria-labelledby="cta-title">
            <div>
              <h2 id="cta-title">{t("Ani’yi rehberle gezin.")}</h2>
              <p className="lead-copy">
                {t("Ani, Çıldır Gölü ve Kars şehir turunu tek günde birleştiren rotamızda rehberimiz Ani’nin hikâyesini yerinde anlatır.")}
              </p>
              <Link className="btn" to="/turlar/ani-cildir">
                {t("Turu incele")} <ArrowRight size={17} />
              </Link>
            </div>
            <div className="discover-cta-card">
              <TourCard tour={tour} />
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
