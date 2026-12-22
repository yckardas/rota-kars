// Keşif sayfasının (/kesfet/…) üstündeki tur kutusu: yeri anlatan sayfaya "Çıldır Gölü
// turu", "Ani Harabeleri turu" diye gelen ziyaretçi fiyatı, saati, dahil olanları ve
// rezervasyon düğmesini aramadan görür. Bütün bilgiler katalogdan gelir (panelde
// değişince burada da değişir). Satılabilir tarihi yoksa düğme tur sayfasına gider.
import { ArrowRight, CalendarDays, Check, Clock3, Minus, Wallet } from "lucide-react";
import { Link, localeOf, useLang } from "../lib/i18n";
import { currency, hasPrice, type Tour } from "../lib/types";

export function PlaceTour({ tour, heading, text }: { tour: Tour; heading: string; text: string }) {
  const { t } = useLang(),
    price = tour.fromPrice ?? tour.price,
    bookable = tour.salesOpen && !tour.inquiryOnly && Boolean(tour.next?.available);
  return (
    <section className="discover-cta discover-tour" aria-labelledby="place-tour-title">
      <div>
        <h2 id="place-tour-title">{t(heading)}</h2>
        <p className="lead-copy">{t(text)}</p>
        <dl className="kp-facts discover-facts">
          {hasPrice(price) && (
            <div>
              <dt>{t("kişi başı")}</dt>
              <dd>
                <Wallet size={16} /> {currency(price)}
              </dd>
            </div>
          )}
          <div>
            <dt>{tour.duration}</dt>
            <dd>
              <Clock3 size={16} /> {tour.departure} – {tour.end}
            </dd>
          </div>
          {bookable && tour.next && (
            <div>
              <dt>{t("İlk hareket")}</dt>
              <dd>
                <CalendarDays size={16} />{" "}
                {new Date(tour.next.date + "T12:00:00").toLocaleDateString(localeOf(), {
                  day: "numeric",
                  month: "long",
                })}
              </dd>
            </div>
          )}
        </dl>
        <div className="discover-tour-actions">
          {bookable && (
            <Link className="btn" to={"/rezervasyon/" + tour.id}>
              {t("Tarih ve koltuk seç")} <ArrowRight size={17} />
            </Link>
          )}
          <Link className={bookable ? "btn btn-outline" : "btn"} to={"/turlar/" + tour.id}>
            {t("Turu incele")}
          </Link>
        </div>
      </div>
      <div className="inclusions discover-tour-list">
        <div>
          <h3>{t("Fiyata dahil")}</h3>
          {tour.included.map((s) => (
            <p key={s}>
              <Check size={16} />
              {s}
            </p>
          ))}
        </div>
        <div>
          <h3>{t("Fiyata dahil değil")}</h3>
          {tour.excluded.map((s) => (
            <p key={s}>
              <Minus size={16} />
              {s}
            </p>
          ))}
        </div>
      </div>
    </section>
  );
}
