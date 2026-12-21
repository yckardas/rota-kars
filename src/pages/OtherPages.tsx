import { useEffect, useState, type FormEvent } from "react";
import { responsive } from "../lib/images";
import { useSearchParams } from "react-router-dom";
import { Link, useLang } from "../lib/i18n";
import { useMember } from "../lib/member";
import {
  ArrowRight,
  MapPin,
  Phone,
  Mail,
  Instagram,
  ExternalLink,
  Check,
  Search,
  LoaderCircle,
  Clock3,
  MessageSquareText,
  Download,
} from "lucide-react";
import { RequestForm } from "../components/RequestForm";
import { ReservationTicket } from "../components/ReservationTicket";
import { PayDeposit, stampLabel } from "./Payment";
import { api, post } from "../lib/api";
import { openConsentPanel } from "../lib/metaPixel";
import { telHref } from "../lib/phone";
import {
  currency,
  dateLabel,
  type Catalog,
  type Hotel,
  type Reservation,
} from "../lib/types";
// Ön kayıt / bekleme listesi kaydı (BK-…): rezervasyon değildir (server/interest.mjs lookup).
type InterestRecord = {
  reference: string;
  kind: "prereg" | "waitlist" | "notify";
  status: "waiting" | "notified" | "converted" | "cancelled";
  tourId: string;
  tourName: string;
  date: string | null;
  startTime: string | null;
  preferredDate: string;
  count: number;
  createdAt: number;
};
const isInterestRef = (s: string) => /^BK-/i.test(s.trim());
export function Hotels({ catalog }: { catalog: Catalog }) {
  const [hotels, setHotels] = useState<Hotel[]>([]),
    [request, setRequest] = useState(false),
    [hotelId, setHotelId] = useState<string>(),
    [error, setError] = useState(false);
  useEffect(() => {
    api<Hotel[]>("/hotels")
      .then(setHotels)
      .catch(() => setError(true));
  }, []);
  return (
    <>
      <section className="hotel-hero">
        <img
          {...responsive("/images/tours/sarikamis.webp", "100vw")}
          alt="Sarıkamış’ta karlı çam ormanı ve Allahuekber Dağları"
          decoding="async"
        />
        <div className="container">
          <h1>
            Kars’ta güzel
            <br />
            bir mola.
          </h1>
          <p>
            Anlaşmalı otellerimizde konaklamanızı planlayın.
            <br />
            Tarihlerinizi paylaşın, size uygun seçenekleri birlikte bulalım.
          </p>
          <button className="btn btn-white" onClick={() => setRequest(true)}>
            Konaklama talebi oluştur <ArrowRight size={17} />
          </button>
        </div>
        <small>Sarıkamış · Allahuekber Dağları</small>
      </section>
      <section className="container section">
        <div className="section-heading">
          <div>
            <h2>İyi bir yolculuğa, iyi bir konaklama.</h2>
          </div>
        </div>
        {hotels.length > 0 ? (
          <div className="tour-grid">
            {hotels.map((h) => (
              <article className="hotel-card" key={h.id}>
                {h.image && <img src={h.image} alt={h.name} loading="lazy" />}
                <div>
                  <span className="muted">
                    <MapPin size={14} />
                    {h.location}
                  </span>
                  <h3>{h.name}</h3>
                  <p>{h.description}</p>
                  <div className="hotel-amenities">
                    {h.amenities.map((a) => (
                      <span key={a}>
                        <Check size={13} />
                        {a}
                      </span>
                    ))}
                  </div>
                  <button
                    className="btn"
                    onClick={() => {
                      setHotelId(h.id);
                      setRequest(true);
                    }}
                  >
                    Müsaitlik talep et
                  </button>
                </div>
              </article>
            ))}
          </div>
        ) : (
          error && (
            <p className="muted">
              Otel listesine şu anda erişilemiyor. Talep bırakarak
              seçeneklerinizi sorabilirsiniz.
            </p>
          )
        )}
        <div className="stay-process">
          <div>
            <span>1</span>
            <h3>Tarihlerinizi paylaşın</h3>
            <p>Giriş, çıkış ve kişi sayısını bize iletin.</p>
          </div>
          <div>
            <span>2</span>
            <h3>Seçenekleri değerlendirin</h3>
            <p>Acente güncel müsaitlik ve fiyatı teyit eder.</p>
          </div>
          <div>
            <span>3</span>
            <h3>Konaklamanız netleşsin</h3>
            <p>Seçiminiz ve acente onayı sonrasında rezervasyon kesinleşir.</p>
          </div>
        </div>
      </section>
      {request && (
        <RequestForm
          hotels={hotels}
          hotelId={hotelId}
          hours={catalog.business.hours}
          onClose={() => setRequest(false)}
        />
      )}
    </>
  );
}
export function Lookup({ catalog }: { catalog: Catalog }) {
  const [params] = useSearchParams(),
    { member } = useMember(),
    { t } = useLang();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [result, setResult] = useState<Reservation | null>(null),
    [interest, setInterest] = useState<InterestRecord | null>(null),
    [credentials, setCredentials] = useState({
      reference: (params.get("ref") || "").slice(0, 30),
      email: member?.email || "",
    }),
    [confirm, setConfirm] = useState(false),
    [viaMember, setViaMember] = useState(false);
  useEffect(() => {
    if (member)
      setCredentials((current) => ({
        ...current,
        email: current.email || member.email,
      }));
  }, [member]);
  // Üyelik sayfasından gelen üye için bilet e-posta sorulmadan açılır: sahipliği
  // sunucu üye oturumundan doğrular. Olmazsa sorgulama formu olduğu gibi kalır.
  const refParam = (params.get("ref") || "").slice(0, 30);
  // BK- (ön kayıt/haber listesi) rezervasyon değildir; e-postayla sorgulanır.
  const memberRef = member && !isInterestRef(refParam) ? refParam : "";
  useEffect(() => {
    if (!memberRef) return;
    let alive = true;
    setBusy(true);
    post<Reservation>("/member/reservations/lookup", { reference: memberRef })
      .then((r) => {
        if (!alive) return;
        setResult(r);
        setViaMember(true);
        setCredentials({ reference: r.reference, email: r.email });
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [memberRef]);
  async function lookup(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setResult(null);
    setInterest(null);
    setConfirm(false);
    setViaMember(false);
    try {
      // Ücretsiz ön kayıt ve bekleme listesi numarası BK- ile başlar; durumu ayrı gösterilir.
      if (isInterestRef(credentials.reference))
        setInterest(
          await post<InterestRecord>("/interest/lookup", credentials),
        );
      else
        setResult(await post<Reservation>("/reservations/lookup", credentials));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  // Fatura PDF'i: üye oturumundan açılan kayıtta e-posta sorulmaz.
  async function downloadInvoice(invoice: {
    id: string;
    number: string | null;
  }) {
    if (!result) return;
    setError("");
    const res = await fetch(
      viaMember
        ? "/api/member/reservations/invoice.pdf"
        : "/api/reservations/invoice.pdf",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Rota-Client": "web" },
        body: JSON.stringify(
          viaMember
            ? { reference: result.reference, invoiceId: invoice.id }
            : {
                reference: result.reference,
                email: credentials.email,
                invoiceId: invoice.id,
              },
        ),
      },
    ).catch(() => null);
    if (!res || !res.ok) {
      const data = res ? await res.json().catch(() => null) : null;
      throw new Error(
        data?.message || t("Fatura indirilemedi. Lütfen yeniden deneyin."),
      );
    }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = `Fatura-${invoice.number || result.reference}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function cancel() {
    setBusy(true);
    try {
      setResult(await post<Reservation>("/reservations/cancel", credentials));
      setConfirm(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="container lookup-page">
      <h1>{t("Rezervasyonunuz burada.")}</h1>
      <p className="muted">
        {t(
          "Rezervasyon (RK-…) ya da ücretsiz ön kayıt (BK-…) numaranız ve e-posta adresinizle sorgulayın.",
        )}
      </p>
      <form className="lookup-form" onSubmit={lookup}>
        <label className="field">
          {t("Referans numarası")}
          <input
            value={credentials.reference}
            onChange={(e) =>
              setCredentials({ ...credentials, reference: e.target.value })
            }
            placeholder="RK-…"
            maxLength={30}
            required
          />
        </label>
        <label className="field">
          {t("E-posta adresiniz")}
          <input
            type="email"
            value={credentials.email}
            onChange={(e) =>
              setCredentials({ ...credentials, email: e.target.value })
            }
            autoComplete="email"
            required
          />
        </label>
        <button className="btn" disabled={busy}>
          {busy ? (
            <LoaderCircle className="spin" size={17} />
          ) : (
            <Search size={17} />
          )}
          {t("Sorgula")}
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {interest && <InterestStatus record={interest} />}
      {result && (
        <>
          {Boolean(result.cancellation_requested_at) &&
            result.status !== "cancelled" && (
              <div className="notice-success cancel-pending" role="status">
                <p>
                  <strong>
                    {t("İptal talebiniz acente değerlendirmesini bekliyor.")}
                  </strong>{" "}
                  <RefundSummary reservation={result} pending />
                </p>
              </div>
            )}
          <PayDeposit
            catalog={catalog}
            reservation={result}
            email={credentials.email}
          />
          <ReservationTicket reservation={result} catalog={catalog} />
          <ReservationDocuments
            key={result.reference}
            reservation={result}
            onDownloadInvoice={downloadInvoice}
          />
          {["pending_agency", "confirmed"].includes(result.status) &&
            !result.cancellation_requested_at &&
            (confirm ? (
              <div className="cancel-confirm">
                <p>
                  {/* Özel işte müşteri iptali yalnız talep olarak kaydedilir (acente iptal eder). */}
                  {result.status === "pending_agency" &&
                  !result.net_paid &&
                  result.kind !== "custom" ? (
                    t(
                      "Ön rezervasyon iptal edilecek ve koltuklarınız serbest bırakılacak.",
                    )
                  ) : (
                    <>
                      {t("İptal talebiniz acenteye iletilecek.")}{" "}
                      <RefundSummary reservation={result} />
                    </>
                  )}
                </p>
                <div className="button-row">
                  <button
                    className="btn btn-danger"
                    onClick={cancel}
                    disabled={busy}
                  >
                    {t("İptali onayla")}
                  </button>
                  <button
                    className="btn btn-outline"
                    onClick={() => setConfirm(false)}
                  >
                    {t("Vazgeç")}
                  </button>
                </div>
              </div>
            ) : (
              <button className="text-link" onClick={() => setConfirm(true)}>
                {t("İptal talebi oluşturmak istiyorum")}
              </button>
            ))}
        </>
      )}
    </div>
  );
}
export function About({ catalog }: { catalog: Catalog }) {
  const [request, setRequest] = useState<"private-tour" | "vehicle" | null>(
    null,
  );
  const { t } = useLang();
  return (
    <>
      <section className="container about-layout section">
        <div>
          <h1>
            {t("Bu coğrafyanın")}
            <br />
            {t("bir parçasıyız.")}
          </h1>
          <p className="lead-copy">
            {t(
              "Rota Kars Turizm olarak Kars merkezli turlar, özel grup programları ve turizm taşımacılığı hizmetleri sunuyoruz.",
            )}
          </p>
          <p>
            {t(
              "Bir şehri tanımanın en güzel yolu, hikâyesini bilen insanlarla yürümek. Ani’den Çıldır’a, Sarıkamış’tan komşu rotalara uzanan programlarımızda bu yaklaşımı benimsiyoruz.",
            )}
          </p>
          <p>
            {t(
              "Küçük gruplar için VIP minibüslerle ulaşımı, rehberli geziyi ve konaklama planlamasını bir arada ele alıyoruz.",
            )}
          </p>
          <div className="button-row">
            <button className="btn" onClick={() => setRequest("private-tour")}>
              {t("Özel tur planlayın")}
            </button>
            <button
              className="btn btn-outline"
              onClick={() => setRequest("vehicle")}
            >
              {t("Araç kiralama talebi")}
            </button>
          </div>
        </div>
        {/* Güncel, canlı fotoğraflardan kurulu kolaj: Çıldır'da atlı kızak, üstünde Ani'den
            bir kare ve kuruluş yılı etiketi. */}
        <figure className="rk-about-collage">
          <img
            className="rk-about-main"
            {...responsive(
              "/images/tours/cildir-atli-kizak.webp",
              "(max-width: 950px) 100vw, 46vw",
            )}
            alt={t("Çıldır Gölü’nün buzunda atlı kızak")}
            width="1400"
            height="934"
            decoding="async"
          />
          <img
            className="rk-about-inset"
            {...responsive("/images/tours/ani-aziz-gregor.webp", "260px")}
            alt={t("Ani’de Aziz Gregor Kilisesi")}
            width="1302"
            height="1208"
            loading="lazy"
            decoding="async"
          />
          <span className="rk-about-badge">
            {t("{year}’dan beri Kars’ta", { year: catalog.business.founded })}
          </span>
        </figure>
      </section>
      <section className="about-note">
        <div className="container">
          <h2>
            {t("İyi bildiğimiz yollar,")}
            <br />
            {t("birlikte biriktireceğimiz anılar.")}
          </h2>
          <Link to="/turlar" className="text-link">
            {t("Rotalarımızla tanışın")} <ArrowRight size={17} />
          </Link>
        </div>
      </section>
      {request && (
        <RequestForm kind={request} onClose={() => setRequest(null)} />
      )}
    </>
  );
}
export function Contact({ catalog }: { catalog: Catalog }) {
  const b = catalog.business;
  const { t } = useLang();
  const [writing, setWriting] = useState(false);
  return (
    <>
      <div className="container contact-page section">
        <div>
          <h1>
            {t("Yolculuğu")}
            <br />
            {t("birlikte konuşalım.")}
          </h1>
          <p>
            {t("Tur, ulaşım ve konaklama planlarınız için")}
            <br />
            {t("Kars’taki ekibimizle iletişime geçin.")}
          </p>
          <div className="contact-actions">
            <a href={telHref(b.mobile)} className="btn">
              <Phone size={17} />
              {b.mobile}
            </a>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setWriting(true)}
            >
              <MessageSquareText size={17} />
              {t("Bize yazın")}
            </button>
          </div>
        </div>
        <div className="contact-details">
          {b.hours && (
            <div className="contact-hours">
              <Clock3 />
              <div>
                <span>{t("Çalışma saatleri")}</span>
                <strong>{b.hours}</strong>
              </div>
            </div>
          )}
          <a href={b.mapsUrl} target="_blank" rel="noreferrer">
            <MapPin />
            <div>
              <span>{t("Ofisimiz")}</span>
              <strong>{b.address}</strong>
              <small>
                {t("Google Haritalar’da yol tarifi")} <ExternalLink size={12} />
              </small>
            </div>
          </a>
          <a href={telHref(b.phone)}>
            <Phone />
            <div>
              <span>{t("Sabit hat")}</span>
              <strong>{b.phone}</strong>
            </div>
          </a>
          {b.mobile2 && (
            <a href={telHref(b.mobile2)}>
              <Phone />
              <div>
                <span>{t("Cep telefonu")}</span>
                <strong>{b.mobile2}</strong>
              </div>
            </a>
          )}
          <a href={"mailto:" + b.email}>
            <Mail />
            <div>
              <span>{t("E-posta")}</span>
              <strong>{b.email}</strong>
            </div>
          </a>
          <a href={b.instagram} target="_blank" rel="noreferrer">
            <Instagram />
            <div>
              <span>Instagram</span>
              <strong>@rotakarstur</strong>
            </div>
          </a>
        </div>
        <section
          className="legal-imprint"
          id="kunye"
          aria-labelledby="kunye-title"
        >
          <h2 id="kunye-title">{t("Yasal bilgiler")}</h2>
          <dl>
            {legalRows(b, t).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
      {/* Sayfanın dışında: .contact-page p biçimi formun metinlerine sızmasın. */}
      {writing && (
        <RequestForm
          kind="message"
          hours={b.hours}
          onClose={() => setWriting(false)}
        />
      )}
    </>
  );
}
// Rezervasyona kaydedilen, müşterinin onayladığı belgeler (bağlayıcı metin Türkçe).
// İptal penceresi ve bekleyen talep: iptal ve iade koşullarına göre iade (sunucu hesaplar).
function RefundSummaryBase({
  reservation: r,
  pending = false,
}: {
  reservation: Reservation;
  pending?: boolean;
}) {
  const { t } = useLang();
  const q = r.cancellation_quote;
  if (!q) return null;
  // Özel işin iadesini acente belirler: hesaplanan tutar gösterilmez. Ödeme yoksa aşağıdaki
  // "iade edilecek tutar yok" metni geçerlidir.
  if (q.agency_decides && q.net_paid > 0)
    return <>{t("İade tutarı acenteyle birlikte belirlenir.")}</>;
  const how = t(
    "İade, acente iptali onayladıktan sonra en geç {days} gün içinde ödemenin yapıldığı yönteme (kartla ödediyseniz aynı karta) yapılır.",
    { days: q.refund_days },
  );
  if (!q.net_paid)
    return (
      <>
        {pending
          ? null
          : t("Ödeme yapmadığınız için iade edilecek bir tutar yok.")}
      </>
    );
  // Tutulan tutar kapora ile iade edilmez ekstraları birlikte içerir; kapora payı ayrı.
  const extras = q.non_refundable || 0,
    deposit = Math.max(0, q.retained - extras);
  if (pending)
    return (
      <>
        {q.refund
          ? t("İptal ve iade koşullarına göre iade edilecek tutar: {refund}.", {
              refund: currency(q.refund),
            }) +
            " " +
            how
          : deposit
            ? t(
                "Talebiniz kesintisiz iptal süresi dolduktan sonra ulaştığı için iptal ve iade koşullarına göre kapora ({retained}) iade edilmez.",
                { retained: currency(deposit) },
              )
            : t(
                "Talebiniz kesintisiz iptal süresi dolduktan sonra ulaştığı için ödediğiniz tutar iade edilmez ek hizmetler kapsamında kaldığından iade edilmez.",
              )}
      </>
    );
  if (!q.late && q.non_refundable)
    return (
      <>
        <strong>
          {t("Bugün iptal ederseniz {refund} iade edilir.", {
            refund: currency(q.refund),
          })}
        </strong>{" "}
        {t("Kesintisiz iptal süresinin sonu: {deadline}.", {
          deadline: stampLabel(q.free_until),
        })}{" "}
        {how}
      </>
    );
  if (!q.late)
    return (
      <>
        <strong>
          {t(
            "Bugün iptal ederseniz ödediğiniz tutarın tamamı ({paid}) iade edilir.",
            {
              paid: currency(q.net_paid),
            },
          )}
        </strong>{" "}
        {t("Kesintisiz iptal süresinin sonu: {deadline}.", {
          deadline: stampLabel(q.free_until),
        })}{" "}
        {how}
      </>
    );
  return (
    <>
      <strong>
        {q.refund
          ? deposit
            ? t(
                "Kesintisiz iptal süresi doldu: kapora ({retained}) iade edilmez, {refund} iade edilir.",
                {
                  retained: currency(deposit),
                  refund: currency(q.refund),
                },
              )
            : t("Kesintisiz iptal süresi doldu: {refund} iade edilir.", {
                refund: currency(q.refund),
              })
          : !extras
            ? t(
                "Kesintisiz iptal süresi doldu: ödediğiniz {paid} kapora kapsamında kaldığı için iade edilmez.",
                { paid: currency(q.net_paid) },
              )
            : deposit
              ? t(
                  "Kesintisiz iptal süresi doldu: ödediğiniz {paid} kapora ve iade edilmez ek hizmetler kapsamında kaldığı için iade edilmez.",
                  { paid: currency(q.net_paid) },
                )
              : t(
                  "Kesintisiz iptal süresi doldu: ödediğiniz {paid} iade edilmez ek hizmetler kapsamında kaldığı için iade edilmez.",
                  { paid: currency(q.net_paid) },
                )}
      </strong>{" "}
      {q.refund ? how : null}
    </>
  );
}
function RefundSummary(props: { reservation: Reservation; pending?: boolean }) {
  const { t } = useLang(),
    q = props.reservation.cancellation_quote;
  return (
    <>
      <RefundSummaryBase {...props} />
      {q?.net_paid && q.non_refundable && !q.agency_decides ? (
        <>
          <br />
          {t("İade edilmez ek hizmetler: {amount}", {
            amount: currency(q.non_refundable),
          })}
        </>
      ) : null}
    </>
  );
}
const interestStatus: Record<InterestRecord["status"], string> = {
  waiting: "Bekliyor",
  notified: "Rezervasyon açıldı",
  converted: "Rezervasyona dönüştü",
  cancelled: "Listeden çıkıldı",
};
// Ön kayıt / bekleme listesi kaydı: rezervasyon olmadığını ve nasıl ilerleyeceğini söyler.
function InterestStatus({ record: x }: { record: InterestRecord }) {
  const { t } = useLang();
  const prereg = x.kind === "prereg",
    notify = x.kind === "notify";
  return (
    <article className="ticket-check interest-status" aria-live="polite">
      <span
        className={
          "status-stamp " +
          (x.status === "cancelled" ? "is-void" : "is-pending")
        }
      >
        {prereg ? t("Ücretsiz ön kayıt") : notify ? t("Haber listesi") : t("Bekleme listesi")}
      </span>
      <h2>{t(x.tourName)}</h2>
      <div className="ticket-reference">
        <span>
          {prereg
            ? t("Ön kayıt numarası")
            : notify
              ? t("Haber listesi numarası")
              : t("Bekleme listesi numarası")}
        </span>
        <strong>{x.reference}</strong>
      </div>
      <dl className="ticket-lines">
        <div>
          <dt>{t("Durum")}</dt>
          <dd>{t(interestStatus[x.status])}</dd>
        </div>
        <div>
          <dt>{t("Tarih")}</dt>
          <dd>
            {x.date
              ? dateLabel(x.date) + (x.startTime ? " · " + x.startTime : "")
              : x.preferredDate || t("Tarih henüz belli değil")}
          </dd>
        </div>
        <div>
          <dt>{t("Kişi")}</dt>
          <dd>{x.count}</dd>
        </div>
      </dl>
      <p className="ticket-check-note">
        {t("Bu bir rezervasyon değildir: koltuk tutulmaz, ödeme alınmaz.")}{" "}
        {x.status === "notified"
          ? t(
              "Rezervasyon açıldı ve size e-postayla haber verdik. Koltuklar ilk rezervasyonu tamamlayana ayrılır.",
            )
          : x.status === "converted"
            ? t(
                "Bu kayıtla rezervasyon yaptınız; rezervasyonunuzu RK- ile başlayan numaranızla sorgulayın.",
              )
            : x.status === "cancelled"
              ? t(
                  "Bu listeden çıktınız; size bu konuda e-posta göndermeyeceğiz.",
                )
              : prereg
                ? t(
                    "Yeterli talep oluşunca tur kesinleşir; rezervasyon açıldığında size e-postayla haber veririz.",
                  )
                : t(
                    "Bu seferde yer açılınca size e-postayla haber veririz. Yer, ilk rezervasyonu tamamlayana ayrılır.",
                  )}
      </p>
      {x.status === "notified" ? (
        <Link
          className="btn"
          to={"/rezervasyon/" + x.tourId + (x.date ? "?date=" + x.date : "")}
        >
          {t("Rezervasyon yap")} <ArrowRight size={17} />
        </Link>
      ) : x.status !== "cancelled" ? (
        <Link className="btn btn-outline" to={"/turlar/" + x.tourId}>
          {t("Turu incele")}
        </Link>
      ) : null}
    </article>
  );
}
function ReservationDocuments({
  reservation,
  onDownloadInvoice,
}: {
  reservation: Reservation;
  onDownloadInvoice: (invoice: {
    id: string;
    number: string | null;
  }) => Promise<void>;
}) {
  const { t } = useLang();
  const [downloading, setDownloading] = useState(""),
    [invoiceError, setInvoiceError] = useState("");
  const invoices = reservation.invoice?.invoices ?? [];
  const docs = [
    [
      reservation.kind === "transfer"
        ? t("Transfer Hizmet Sözleşmesi")
        : t("Tur Hizmet Sözleşmesi"),
      reservation.contract_text,
    ],
    [t("Ön Bilgilendirme Formu"), reservation.pre_info_text],
  ].filter((d): d is [string, string] => Boolean(d[1]));
  if (!docs.length && !invoices.length) return null;
  return (
    <section className="reservation-documents" aria-label={t("Belgeleriniz")}>
      <h2>{t("Belgeleriniz")}</h2>
      {docs.map(([title, text]) => (
        <details key={title}>
          <summary>{title}</summary>
          <div className="pre-info-text" tabIndex={0} lang="tr">
            {text}
          </div>
        </details>
      ))}
      {invoices.length > 0 && (
        <div className="invoice-download">
          {invoices.map((invoice) => (
            <button
              key={invoice.id}
              type="button"
              className="btn btn-outline"
              disabled={Boolean(downloading)}
              onClick={async () => {
                setDownloading(invoice.id);
                setInvoiceError("");
                try {
                  await onDownloadInvoice(invoice);
                } catch (e) {
                  setInvoiceError((e as Error).message);
                } finally {
                  setDownloading("");
                }
              }}
            >
              {downloading === invoice.id ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <Download size={17} />
              )}
              {invoice.number
                ? t("Faturayı indir · {no}", { no: invoice.number })
                : t("Faturayı indir")}
            </button>
          ))}
          {invoiceError && (
            <p className="error" role="alert">
              {invoiceError}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
// Künye: 6563 sayılı Kanun md. 3 kapsamında hizmet sağlayıcı bilgileri.
function legalRows(b: Catalog["business"], t: (s: string, v?: Record<string, string | number>) => string) {
  return [
    [t("Ticaret unvanı"), b.legalName],
    [t("Acenta unvanı"), b.name],
    [
      t("Seyahat acentası belgesi"),
      t("T.C. Kültür ve Turizm Bakanlığı, {group} Grubu, Belge No {no}", {
        group: b.licenseGroup,
        no: b.tursabNo,
      }),
    ],
    [t("Meslek birliği"), t("TÜRSAB (Türkiye Seyahat Acentaları Birliği) üyesi")],
    [t("Merkez adresi"), b.address],
    [t("MERSİS no"), b.mersis],
    [t("Ticaret sicili"), `${b.tradeRegistry} · ${t("Sicil No")} ${b.tradeRegistryNo}`],
    [t("Meslek odası"), `${b.chamber} · ${t("Oda Sicil No")} ${b.chamberNo}`],
    [t("Vergi dairesi / no"), `${t("{office} Vergi Dairesi", { office: b.taxOffice })} · ${b.taxNo}`],
    [t("Telefon"), [b.phone, b.mobile, b.mobile2].filter(Boolean).join(" · ")],
    [t("E-posta"), b.email],
    ["KEP", b.kep],
  ] as const;
}
// Yasal bilgilendirme. Kaynak taslaklar docs/yasal/; ön bilgilendirme formu ve
// sözleşmenin kişiye özel hâli server/legal.mjs'te üretilir. Bağlayıcı metin Türkçedir.
// Eski bağlantılar (#kvkk, #iptal, #haklar, #uyelik, #asistan) korunur.
const LEGAL_UPDATED = "16 Kasım 2026";
// Meta Pikseli (META_PIXEL_ID) veya Google Ads etiketi (GOOGLE_ADS_ID) açıkken çerez
// politikası ve aydınlatma metni genişler.
const PIXEL_LEGAL_UPDATED = "15 Aralık 2026";
const GOOGLE_ADS_LEGAL_UPDATED = "21 Aralık 2026";
export function Information({ catalog }: { catalog: Catalog }) {
  const demo = Boolean(catalog.demo),
    b = catalog.business,
    // Reklam ölçümü (Meta Pikseli, Google Ads) yalnız kimlik tanımlıyken anlatılır.
    meta = Boolean(catalog.metaPixelId),
    google = Boolean(catalog.googleAds),
    ads = meta || google,
    // Metinlerde araçların ve reklam kanallarının adı.
    adTools = meta && google ? "Meta Pikseli ve Google Ads" : meta ? "Meta Pikseli" : "Google Ads",
    adNetworks = meta && google ? "Facebook, Instagram ve Google" : meta ? "Facebook ve Instagram" : "Google",
    adRecipients = meta && google ? "Meta’ya ve Google’a" : meta ? "Meta’ya" : "Google’a",
    { lang } = useLang();
  return (
    <article className="container legal-page section">
      <h1>Yasal bilgilendirme</h1>
      <p className="legal-updated">
        Son güncelleme: {google ? GOOGLE_ADS_LEGAL_UPDATED : ads ? PIXEL_LEGAL_UPDATED : LEGAL_UPDATED} ·{" "}
        {b.legalName}
      </p>
      {lang === "en" && <LegalSummaryEn meta={meta} google={google} />}
      {demo && (
        <div className="info-note legal-review-note" role="note">
          <p>
            <strong>Demo sürümü.</strong> İletilen bilgiler yerel veritabanında
            saklanır; testlerde gerçek kimlik veya kart bilgisi kullanmayın.
          </p>
        </div>
      )}
      <nav className="legal-toc" aria-label="Sayfa içeriği">
        <a href="#kvkk">Aydınlatma metni</a>
        <a href="#cerez">Çerez politikası</a>
        <a href="#iptal">İptal ve iade koşulları</a>
        <a href="#sozlesme">Ön bilgilendirme ve sözleşme</a>
        <a href="#acik-riza">Açık rıza ve izinler</a>
        <a href="#asistan">Yapay zekâ asistanı</a>
        <a href="#uyelik">Üyelik ve kampanyalar</a>
      </nav>

      <section className="legal-part" aria-labelledby="kvkk">
        <h2 id="kvkk">Kişisel Verilerin Korunması Aydınlatma Metni</h2>
        <h3>1. Veri sorumlusu</h3>
        <p>
          6698 sayılı Kişisel Verilerin Korunması Kanunu (“KVKK”) uyarınca
          kişisel verileriniz, veri sorumlusu sıfatıyla{" "}
          <strong>{b.legalName}</strong> (“Rota Kars Turizm”) tarafından
          aşağıda açıklanan şekilde işlenir.
        </p>
        <ul className="legal-list">
          <li>Adres: {b.address}</li>
          <li>MERSİS: {b.mersis}</li>
          <li>
            E-posta: <a href={"mailto:" + b.email}>{b.email}</a> · KEP: {b.kep}
          </li>
          <li>
            Telefon: <a href={telHref(b.phone)}>{b.phone}</a>
          </li>
        </ul>

        <h3 id="veriler">2. Hangi kişisel verileri işliyoruz</h3>
        <ul className="legal-list">
          <li>
            <strong>Kimlik:</strong> ad soyad; yolcuların adı soyadı, uyruğu,
            cinsiyeti, T.C. kimlik numarası (T.C. vatandaşları) veya pasaport
            numarası (yabancılar).
          </li>
          <li>
            <strong>İletişim:</strong> e-posta, telefon.
          </li>
          <li>
            <strong>Müşteri işlem:</strong> tur, tarih, koltuk, tutar, kapora,
            tahsilat ve iade kayıtları; online ödemede bankanın ilettiği işlem
            sonucu ve maskeli kart numarası (ilk 6 ve son 4 hane); rezervasyon
            notları, iptal talepleri, bilet ve biniş kayıtları; onayladığınız ön
            bilgilendirme formu ve sözleşmenin metni.
          </li>
          <li>
            <strong>Talep:</strong> konaklama, araç kiralama ve özel tur
            formlarına yazdıklarınız.
          </li>
          <li>
            <strong>Üyelik:</strong> hesap bilgileri, güvenli özetlenmiş parola,
            kupon ve davet kayıtları; Google veya Facebook ile girişte
            sağlayıcının ilettiği ad, e-posta ve hesap kimliği; “Yol
            arkadaşlarım” bölümüne kaydettiğiniz en çok 10 kişinin adı, uyruğu,
            cinsiyeti ve kimlik / pasaport numarası.
          </li>
          <li>
            <strong>İşlem güvenliği:</strong> IP adresi, tarayıcı bilgisi, oturum
            kayıtları, bot doğrulama sonucu, onay kayıtlarının zamanı ve sürümü.
          </li>
          <li>
            <strong>Pazarlama:</strong> ticari elektronik ileti izniniz ve izin
            tarihi (isteğe bağlı).
          </li>
          {ads && (
            <li>
              <strong>Reklam ölçümü (yalnız çerez onayı verirseniz):</strong>{" "}
              gezdiğiniz sayfaların adresi, incelediğiniz turlar, başlattığınız
              rezervasyonun ve ödemenin tutarı, IP adresi, tarayıcı ve cihaz
              bilgisi
              {meta && ", Meta çerez kimlikleri (_fbp, _fbc)"}
              {google && ", Google reklam tıklama kimliği (gclid) ve Google çerez kimlikleri (_gcl_aw, _gcl_au)"}.
              Ad, e-posta, telefon ve kimlik bilgileriniz bu kapsamda
              gönderilmez.
            </li>
          )}
        </ul>
        <p>
          <strong>Kart bilgileri:</strong> Kartla ödemede kart bilgileriniz
          sitemizdeki güvenli ödeme formunda girilir, şifreli bağlantıyla
          Vakıfbank sanal POS’una iletilir ve 3D Secure doğrulaması süresince (en
          fazla 15 dakika) yalnız sunucu belleğinde şifreli tutulur. Kart
          numarası, son kullanma tarihi ve güvenlik kodu veritabanımıza yazılmaz
          ve saklanmaz.
        </p>
        <p>
          T.C. kimlik ve pasaport numaraları veritabanımızda şifrelenmiş olarak
          tutulur; size gönderilen bilet ve belgelerde yalnız son 3 hanesi
          görünür.
        </p>
        <p>
          <strong>Başkası adına bilgi verirseniz:</strong> Rezervasyonda diğer
          yolcuların veya “Yol arkadaşlarım” bölümünde aile ve arkadaşlarınızın
          bilgilerini girdiğinizde bu kişileri bilgilendirdiğinizi ve
          bilgilerini paylaşmaya yetkili olduğunuzu beyan edersiniz. Bu metni
          onlarla paylaşmanızı rica ederiz. 18 yaşından küçük yolcuların
          bilgileri veli veya vasileri tarafından girilmelidir. Özel nitelikli
          kişisel veri (sağlık, din vb.) talep etmiyoruz.
        </p>

        <h3 id="yontem">3. Toplama yöntemi</h3>
        <p>
          Verileriniz; sitemizdeki rezervasyon, üyelik, talep ve iletişim
          formları, telefon, WhatsApp ve e-posta görüşmeleri, ofisimizde ve tur
          sırasında yapılan işlemler aracılığıyla, kısmen otomatik (site
          formları ve güvenlik kayıtları) ve otomatik olmayan (telefon, ofis)
          yollarla toplanır.
        </p>

        <h3 id="amaclar">4. Amaçlar ve hukuki sebepler</h3>
        <ul className="legal-list">
          <li>
            <strong>Sözleşmenin kurulması ve ifası (md. 5/2-c):</strong> ön
            rezervasyonun alınması ve onaylanması; turun, konaklamanın ve
            transferin sunulması; bilet, yolcu ve koltuk listelerinin
            hazırlanması; online kapora ödemesinin alınması, ödemenin
            rezervasyonla eşleştirilmesi ve iadeler; üyelik hesabının ve yol
            arkadaşı kayıtlarının yönetimi.
          </li>
          <li>
            <strong>
              Hukuki yükümlülük (md. 5/2-ç) ve kanunlarda açıkça öngörülme (md.
              5/2-a):
            </strong>{" "}
            fatura ve muhasebe kayıtları (şirket adına fatura istenmişse unvan,
            vergi numarası, vergi dairesi ve fatura adresi dahil); turizm
            taşımacılığında yolcu listesinin (ad soyad, uyruk, T.C. kimlik /
            pasaport no, cinsiyet) Ulaştırma Elektronik Takip ve Denetim
            Sistemi’ne (U-ETDS) bildirilmesi; yetkili kurumların talepleri.
          </li>
          <li>
            <strong>Bir hakkın tesisi, kullanılması veya korunması (md.
            5/2-e):</strong> uyuşmazlıklarda onay ve sözleşme kayıtlarının
            delil olarak saklanması.
          </li>
          <li>
            <strong>Meşru menfaat (md. 5/2-f):</strong> site güvenliği, kötüye
            kullanımın ve sahte kayıtların önlenmesi, yönetici işlemlerinin
            denetim kaydı, müşteri şikâyetlerinin takibi.
          </li>
          <li>
            <strong>Açık rıza (md. 5/1):</strong> kampanya ve yeni rotalar
            hakkında e-posta ve SMS gönderimi (6563 sayılı Kanun kapsamında
            ticari elektronik ileti onayı){ads ? ", " : " ve "}yapay zekâ
            asistanı için yurt dışına aktarım
            {ads && ` ve ${adNetworks} reklamlarımızın etkisinin ${adTools} çerezleriyle ölçülmesi`}
            . Açık rıza isteğe bağlıdır; vermemeniz hizmetten yararlanmanızı
            engellemez ve dilediğiniz zaman geri alabilirsiniz.
          </li>
        </ul>

        <h3 id="aktarim">5. Kimlere aktarıyoruz</h3>
        <p>
          <strong>Yurt içinde:</strong>
        </p>
        <ul className="legal-list">
          <li>
            Ulaştırma ve Altyapı Bakanlığı (U-ETDS): her sefer öncesinde yolcu
            listesi; aynı bildirimde şoför ve rehberin bilgileri de yer alır.
          </li>
          <li>
            Türkiye Vakıflar Bankası T.A.O. (sanal POS): online ödemenin
            alınması ve iadesi için kart bilgileri, tutar ve rezervasyon
            numarası. Kartınızı veren banka 3D Secure doğrulamasını kendisi
            yapar.
          </li>
          <li>
            Diğer yetkili kamu kurum ve kuruluşları (vergi idaresi, Kültür ve
            Turizm Bakanlığı, emniyet, yargı mercileri): mevzuatın gerektirdiği
            hâllerde ve ölçüde.
          </li>
          <li>
            Konaklamalı turlarda otel ve tesisler: yalnız konaklama için gereken
            ad ve tarih bilgisi.
          </li>
          <li>
            Sigorta şirketi: zorunlu koltuk ferdi kaza sigortası kapsamında,
            gerektiğinde.
          </li>
          <li>Muhasebe ve hukuk danışmanlarımız: sır saklama yükümlülüğü altında.</li>
        </ul>
        <p>
          <strong>Yurt dışındaki hizmet sağlayıcılar:</strong> Aşağıdaki
          sağlayıcıların sunucuları yurt dışında bulunabilir; aktarımlar KVKK
          md. 9 kapsamında yapılır.
        </p>
        <div className="legal-table-wrap">
          <table className="legal-table">
            <thead>
              <tr>
                <th scope="col">Sağlayıcı</th>
                <th scope="col">Ne için</th>
                <th scope="col">Ülke</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Railway</td>
                <td>Sitenin, veritabanının ve dosyaların barındırılması</td>
                <td>ABD merkezli</td>
              </tr>
              <tr>
                <td>Cloudflare</td>
                <td>
                  Formlarda bot doğrulaması (Turnstile); veritabanının şifreli
                  gece yedeğinin saklanması (R2)
                </td>
                <td>ABD / küresel</td>
              </tr>
              <tr>
                <td>Google</td>
                <td>
                  Harita (yalnız “Haritayı göster”e bastığınızda), Google ile
                  giriş, ekip telefonlarına anlık bildirim (Firebase)
                  {google && "; yalnız çerez onayı verirseniz reklam ölçümü (Google Ads)"}
                </td>
                <td>ABD</td>
              </tr>
              <tr>
                <td>Meta</td>
                <td>
                  Instagram gönderisi (yalnız bir gönderiyi açtığınızda),
                  Facebook ile giriş
                  {meta &&
                    "; yalnız çerez onayı verirseniz reklam ölçümü (Meta Pikseli)"}
                </td>
                <td>{meta ? "İrlanda / ABD" : "ABD"}</td>
              </tr>
              <tr>
                <td>E-posta sağlayıcısı</td>
                <td>Rezervasyon, doğrulama ve bildirim e-postaları</td>
                <td>Sağlayıcıya göre</td>
              </tr>
              <tr>
                <td>Anthropic</td>
                <td>
                  Yalnız sohbet penceresinde açık rıza verirseniz, yerel
                  asistanın yanıtlayamadığı soru metni
                </td>
                <td>ABD</td>
              </tr>
            </tbody>
          </table>
        </div>

        <h3 id="saklama">6. Saklama süreleri</h3>
        <ul className="legal-list">
          <li>
            T.C. kimlik / pasaport numaraları: tur tarihinden 1 yıl sonra
            otomatik silinir.
          </li>
          <li>Ödemesiz ön rezervasyonlar: 1 yıl.</li>
          <li>
            Ödemeli rezervasyon, tahsilat, fatura kayıtları (şirket adına fatura
            istenmişse unvan, vergi numarası, vergi dairesi ve fatura adresi
            dahil) ve onaylanan sözleşmeler: 10 yıl (Vergi Usul Kanunu, Türk
            Ticaret Kanunu).
          </li>
          <li>Konaklama ve özel tur talepleri: 2 yıl.</li>
          <li>Gönderilmiş bildirimler: 90 gün.</li>
          <li>Güvenlik ve denetim kayıtları: 2 yıl.</li>
          <li>
            Veritabanının şifreli gece yedekleri: en çok 12 ay (son 7 günün,
            son 4 haftanın ve son 12 ayın birer yedeği). Silinen veya anonim
            hâle getirilen kayıtlar bu süre sonunda yedeklerden de çıkar;
            yedekler yalnız veri kaybında geri yükleme için kullanılır.
          </li>
          <li>
            Sahiplenilmeyen şans çarkı hediyeleri (IP adresinin geri
            döndürülemez özeti dahil): hediyenin süresi dolduktan 30 gün sonra.
          </li>
          <li>
            Üyelik hesabı ve yol arkadaşı kayıtları: siz silene veya hesabınız
            silinene kadar (yasal saklama gerektiren kayıtlar hariç).
          </li>
          <li>
            Ticari elektronik ileti onayı ve ret kayıtları: onayın sona
            ermesinden itibaren 3 yıl.
          </li>
        </ul>
        <p>
          Süresi dolan kayıtlar silinir, yok edilir veya kimliğinizle ilişkisi
          kaldırılarak anonim hâle getirilir.
        </p>

        <h3 id="haklar">7. Haklarınız (KVKK md. 11)</h3>
        <p>
          Kişisel verilerinizin işlenip işlenmediğini öğrenme; işlenmişse bilgi
          talep etme; işlenme amacını ve amacına uygun kullanılıp
          kullanılmadığını öğrenme; yurt içinde veya yurt dışında aktarıldığı
          üçüncü kişileri bilme; eksik veya yanlış işlenmişse düzeltilmesini
          isteme; md. 7 çerçevesinde silinmesini veya yok edilmesini isteme;
          düzeltme ve silme işlemlerinin aktarıldığı üçüncü kişilere
          bildirilmesini isteme; münhasıran otomatik sistemlerle analiz
          edilmesi sonucu aleyhinize bir sonucun ortaya çıkmasına itiraz etme;
          kanuna aykırı işleme nedeniyle zarara uğramanız hâlinde zararın
          giderilmesini talep etme haklarına sahipsiniz.
        </p>

        <h3 id="basvuru">8. Başvuru</h3>
        <p>Başvurunuzu kimliğinizi gösteren bilgilerle birlikte</p>
        <ul className="legal-list">
          <li>yazılı olarak yukarıdaki adresimize,</li>
          <li>KEP adresimize ({b.kep}),</li>
          <li>
            güvenli elektronik veya mobil imzalı olarak ya da daha önce bize
            bildirdiğiniz ve sistemimizde kayıtlı e-posta adresinizden{" "}
            <a href={"mailto:" + b.email}>{b.email}</a> adresine
          </li>
        </ul>
        <p>
          iletebilirsiniz. Başvurular en geç 30 gün içinde ücretsiz
          sonuçlandırılır; işlemin ayrıca bir maliyet gerektirmesi hâlinde
          Kurul’un belirlediği tarife uygulanabilir. Üyelerimiz{" "}
          <Link to="/hesabim">Hesabım</Link> sayfasından verilerinin bir
          kopyasını indirebilir veya hesaplarını silebilir.
        </p>
      </section>

      <section className="legal-part" aria-labelledby="cerez">
        <h2 id="cerez">Çerez Politikası</h2>
        <p>
          Çerezler, ziyaret ettiğiniz sitenin tarayıcınıza kaydettiği küçük
          metin dosyalarıdır. Benzer şekilde çalışan tarayıcı depolama
          alanlarını (localStorage, sessionStorage) da bu politikada çerez gibi
          ele alıyoruz.
        </p>
        {ads ? (
          <p>
            Sitemiz zorunlu çerez ve depolamanın yanında,{" "}
            <strong>yalnız onay verirseniz</strong> reklam ölçümü için{" "}
            {adTools} çerezlerini kullanır. Profilleme veya ziyaretçi istatistiği
            (analitik) için başka bir çerez kullanmayız. Zorunlu çerezler
            sitenin çalışması için gerekli olduğundan onayınız aranmadan
            kullanılır; tarayıcınızdan engellerseniz giriş ve rezervasyon gibi
            işlevler çalışmayabilir.
          </p>
        ) : (
          <p>
            Sitemiz <strong>yalnız zorunlu çerez ve depolama</strong> kullanır.
            Reklam, profilleme veya ziyaretçi istatistiği (analitik) çerezi
            kullanmayız. Zorunlu çerezler sitenin çalışması için gerekli olduğundan
            onayınız aranmadan kullanılır; tarayıcınızdan engellerseniz giriş ve
            rezervasyon gibi işlevler çalışmayabilir.
          </p>
        )}
        <div className="legal-table-wrap">
          <table className="legal-table">
            <thead>
              <tr>
                <th scope="col">Ad</th>
                <th scope="col">Tür</th>
                <th scope="col">Amaç</th>
                <th scope="col">Süre</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>rota_member</td>
                <td>Çerez, birinci taraf</td>
                <td>Üye oturumunu sürdürmek</td>
                <td>7 gün</td>
              </tr>
              <tr>
                <td>rota_oauth</td>
                <td>Çerez, birinci taraf</td>
                <td>Google veya Facebook ile girişte güvenlik doğrulaması</td>
                <td>10 dakika</td>
              </tr>
              <tr>
                <td>rota_admin</td>
                <td>Çerez, birinci taraf</td>
                <td>Yalnız acente personelinin yönetim paneli oturumu</td>
                <td>8 saat (cihazı hatırla seçilirse daha uzun)</td>
              </tr>
              <tr>
                <td>rota_wheel</td>
                <td>Çerez, birinci taraf</td>
                <td>
                  Üye olmadan çevirdiğiniz şans çarkı hediyesini üyeliğinizle
                  eşleştirmek
                </td>
                <td>7 gün (üye olunca silinir)</td>
              </tr>
              <tr>
                <td>rota-wheel-prize-v1</td>
                <td>localStorage</td>
                <td>Kazandığınız çark hediyesini üyelik sayfasında göstermek</td>
                <td>7 gün (üye olunca silinir)</td>
              </tr>
              <tr>
                <td>rota-membership-invite-v1</td>
                <td>localStorage</td>
                <td>Üyelik davetini bir kez gösterdikten sonra tekrar göstermemek</td>
                <td>Siz silene kadar</td>
              </tr>
              <tr>
                <td>rota-chat-abroad-consent</td>
                <td>localStorage</td>
                <td>Sohbet asistanı için verdiğiniz yurt dışı aktarım onayını hatırlamak</td>
                <td>Onayı geri alana kadar</td>
              </tr>
              <tr>
                <td>Sohbet geçmişi</td>
                <td>sessionStorage</td>
                <td>Sohbet penceresindeki son mesajları sayfa değişince korumak</td>
                <td>Sekme kapanınca silinir</td>
              </tr>
              <tr>
                <td>rk-pending-booking</td>
                <td>sessionStorage</td>
                <td>
                  Kart ödeme ekranından geri dönerseniz yeni kayıt açmadan aynı
                  ön rezervasyonun ödemesine dönmek (yalnız rezervasyon numarası
                  ve ödeme bağlantısı)
                </td>
                <td>30 dakika; sekme kapanınca silinir</td>
              </tr>
              {ads && (
                <tr>
                  <td>rota-cookie-consent-v1</td>
                  <td>localStorage</td>
                  <td>Reklam ölçüm çerezleri için verdiğiniz kabul veya ret seçimini hatırlamak</td>
                  <td>12 ay (sonra yeniden sorulur)</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {ads && (
          <>
            <h3>Reklam ölçüm çerezleri (yalnız onayınızla)</h3>
            <div className="legal-table-wrap">
              <table className="legal-table">
                <thead>
                  <tr>
                    <th scope="col">Ad</th>
                    <th scope="col">Tür</th>
                    <th scope="col">Amaç</th>
                    <th scope="col">Süre</th>
                  </tr>
                </thead>
                <tbody>
                  {meta && (
                    <>
                  <tr>
                    <td>_fbp</td>
                    <td>Çerez, birinci taraf (Meta Pikseli)</td>
                    <td>
                      Tarayıcınızı Meta’nın reklam ölçümünde ayırt etmek; hangi
                      reklamın ziyarete ve rezervasyona dönüştüğünü saymak
                    </td>
                    <td>90 gün</td>
                  </tr>
                  <tr>
                    <td>_fbc</td>
                    <td>Çerez, birinci taraf (Meta Pikseli)</td>
                    <td>Siteye tıkladığınız Facebook / Instagram reklamını eşleştirmek</td>
                    <td>90 gün</td>
                  </tr>
                  <tr>
                    <td>fr ve diğer Meta çerezleri</td>
                    <td>Çerez, üçüncü taraf (facebook.com)</td>
                    <td>
                      Facebook veya Instagram hesabınız tarayıcıda açıksa Meta’nın
                      kendi ölçümü ve reklam gösterimi
                    </td>
                    <td>Meta’nın politikasına göre</td>
                  </tr>
                    </>
                  )}
                  {google && (
                    <>
                      <tr>
                        <td>_gcl_aw</td>
                        <td>Çerez, birinci taraf (Google Ads)</td>
                        <td>
                          Siteye tıkladığınız Google reklamını (gclid) rezervasyon,
                          talep veya iletişim tıklamasıyla eşleştirmek
                        </td>
                        <td>90 gün</td>
                      </tr>
                      <tr>
                        <td>_gcl_au</td>
                        <td>Çerez, birinci taraf (Google Ads)</td>
                        <td>Tarayıcınızı Google’ın dönüşüm ölçümünde ayırt etmek</td>
                        <td>90 gün</td>
                      </tr>
                      <tr>
                        <td>_gcl_gb</td>
                        <td>Çerez, birinci taraf (Google Ads)</td>
                        <td>iPhone / iPad’de tıklanan Google reklamını (gbraid) eşleştirmek</td>
                        <td>90 gün</td>
                      </tr>
                      <tr>
                        <td>Google çerezleri</td>
                        <td>Çerez, üçüncü taraf (google.com, doubleclick.net)</td>
                        <td>Google hesabınız tarayıcıda açıksa Google’ın kendi ölçümü</td>
                        <td>Google’ın politikasına göre</td>
                      </tr>
                    </>
                  )}
                </tbody>
              </table>
            </div>
            <p>
              Bu çerezler <strong>yalnız ilk ziyaretinizde açılan banttaki “Kabul
              et” seçeneğiyle</strong> (KVKK md. 5/1, açık rıza) devreye girer;
              “Reddet” derseniz veya seçim yapmazsanız {adRecipients} hiçbir
              istek gönderilmez.
              {meta && (
                <>
                  {" "}
                  Onay verirseniz Meta Platforms Ireland Ltd.’ye (İrlanda)
                  gezdiğiniz sayfaların adresi, incelediğiniz turlar,
                  rezervasyon ve ödeme tutarı, IP adresi ile tarayıcı ve cihaz
                  bilgileri aktarılır; Meta bu verileri ABD’deki sunucularında
                  da işleyebilir.
                </>
              )}
              {google && (
                <>
                  {" "}
                  Onay verirseniz Google LLC’ye (ABD) yalnız rezervasyon (ödeme),
                  talep / ön rezervasyon ve WhatsApp ya da telefon tıklaması
                  olduğunda o sayfanın adresi, rezervasyon tutarı, rezervasyon
                  numaranızdan türetilmiş tek yönlü bir kod, tıkladığınız Google
                  reklamının kimliği, IP adresi ile tarayıcı ve cihaz bilgileri
                  aktarılır. Ayrıca Google etiketi yüklendiğinde açık olan
                  sayfanın adresi ve başlığı da gider; site içinde gezdiğiniz
                  diğer sayfalar Google’a ayrıca bildirilmez. Bu veriler
                  kişiselleştirilmiş reklam (yeniden pazarlama) için kullanılmaz.
                </>
              )}{" "}
              Aktarım KVKK md. 9 kapsamında yapılır. Bilet, ödeme ve parola
              bağlantıları gibi adresinde kişisel anahtar bulunan sayfalarda
              hiçbir ölçüm yapılmaz; ad, e-posta, telefon ve kimlik bilgileriniz{" "}
              {adRecipients} gönderilmez. {meta && google ? "Meta ve Google" : meta ? "Meta" : "Google"} bu
              verileri kendi politikasına göre ayrıca işleyebilir.
            </p>
            <p>
              Seçiminizi istediğiniz zaman sayfanın altındaki “Çerez
              tercihleri” bağlantısından ya da{" "}
              <button
                type="button"
                className="link-inline"
                onClick={openConsentPanel}
              >
                buradan
              </button>{" "}
              değiştirebilirsiniz. Onayı geri aldığınızda ölçüm durur ve{" "}
              {meta && google ? "_fbp, _fbc ve _gcl_ ile başlayan" : meta ? "_fbp ile _fbc" : "_gcl_ ile başlayan"}{" "}
              çerezler tarayıcınızdan silinir.
            </p>
          </>
        )}
        <p>
          <strong>Üçüncü taraf içerikler:</strong> Formlarda bot doğrulaması
          için Cloudflare Turnstile çalışır ve cihaz ile tarayıcı sinyallerini
          Cloudflare’e gönderir. Google Haritalar yalnız “Haritayı göster”e
          bastığınızda, Instagram oynatıcısı yalnız bir gönderiyi açtığınızda
          yüklenir; bu sağlayıcılar kendi çerezlerini kullanabilir ve kendi
          politikalarına tabidir.
        </p>
        <p>
          Çerezleri ve site verilerini tarayıcınızın ayarlarından silebilir veya
          engelleyebilirsiniz.
        </p>
      </section>

      <section className="legal-part" aria-labelledby="iptal">
        <h2 id="iptal">İptal ve İade Koşulları</h2>
        <p>{catalog.cancellationPolicy}</p>
        <h3>Ödeme yapılmamış ön rezervasyonlar</h3>
        <p>
          Henüz ödeme kaydedilmemiş ön rezervasyonunuzu istediğiniz zaman
          ücretsiz iptal edebilirsiniz (<Link to="/rezervasyonum">Rezervasyonum</Link>{" "}
          sayfasından ya da bizi arayarak). 24 saat içinde ödeme yapılmayan ön
          rezervasyonlar kendiliğinden düşer.
        </p>
        <h3>Onaylanmış rezervasyonlarda sizin iptaliniz</h3>
        <div className="legal-table-wrap">
          <table className="legal-table">
            <thead>
              <tr>
                <th scope="col">Tur</th>
                <th scope="col">Kesintisiz iptal</th>
                <th scope="col">Bu süreden sonra</th>
                <th scope="col">Gelmeme</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Yurt içi turlar (Ani–Çıldır, Sarıkamış, Van ve diğerleri)</td>
                <td>
                  Hareketten 3 gün (72 saat) öncesine kadar: kapora dahil
                  ödediğiniz tutarın tamamı iade edilir.
                </td>
                <td>
                  Kapora (toplam bedelin %30’u) iade edilmez; kaporayı aşan
                  ödemeniz iade edilir.
                </td>
                <td>Ödediğiniz tutar iade edilmez.</td>
              </tr>
              <tr>
                <td>Yurt dışı turlar (tüm yurt dışı rotalar)</td>
                <td>
                  Hareketten 5 gün (120 saat) öncesine kadar: tamamı iade
                  edilir.
                </td>
                <td>
                  Kapora (toplam bedelin %30’u) iade edilmez; kaporayı aşan
                  ödemeniz iade edilir.
                </td>
                <td>Ödediğiniz tutar iade edilmez.</td>
              </tr>
            </tbody>
          </table>
        </div>
        <ul className="legal-list">
          <li>
            Süre, iptal talebinizin bize ulaştığı an ile turun hareket saati
            arasında hesaplanır.
          </li>
          <li>
            <strong>Son dakika rezervasyonu:</strong> kesintisiz iptal süresi
            içinde kalan bir tur için online ödeme yaparsanız rezervasyonunuz
            ödemeyle onaylanır ve iptalde kapora iade edilmez. Bu durum ödeme
            öncesinde rezervasyon ekranında ayrıca gösterilir.
          </li>
          <li>
            Haber vermeden tura katılmamak, buluşma saatinde hazır bulunmamak
            veya yurt dışı turda geçerli giriş belgesi olmaması nedeniyle tura
            katılamamak gelmeme sayılır.
          </li>
          <li>
            Yolcu adı değişikliği kalkıştan önce bildirilirse ücretsizdir.
          </li>
        </ul>
        <h3>Online ödemede</h3>
        <ul className="legal-list">
          <li>
            Kaporayı veya tamamını kartla öderseniz rezervasyonunuz ödemeyle
            birlikte otomatik onaylanır ve yukarıdaki kurallar uygulanır.
          </li>
          <li>
            Otomatik onaydan sonra turu yapamazsak (ör. araç arızası, sistem
            hatası) ödediğiniz tutarın tamamı kesintisiz iade edilir veya
            dilerseniz başka bir tarihe geçersiniz.
          </li>
          <li>
            Ödeme tamamlanmaz veya başarısız olursa rezervasyon onaylanmaz;
            koltuklar tutma süresi sonunda serbest kalır. Kartınızdan çekim
            yapılmış ama rezervasyon onaylanmamışsa tutar aynı karta iade
            edilir.
          </li>
        </ul>
        <h3>Bizim iptalimiz</h3>
        <p>
          Asgari katılımcı sayısına ulaşılamaz, hava, yol veya sınır koşulları
          turu güvenle yapmamıza izin vermez ya da resmî bir karar turu
          engellerse sizi hemen ararız. Başka bir tarihe geçebilir ya da
          ödediğiniz tutarın tamamını kesintisiz geri alabilirsiniz.
        </p>
        <h3>İade nasıl yapılır</h3>
        <p>
          İadeler, iptal kesinleştikten sonra en geç 14 gün içinde yapılır:
          kartla online ödediyseniz aynı karta, havale ile ödediyseniz
          bildirdiğiniz IBAN’a, nakit ödediyseniz ofisimizde ya da IBAN’ınıza.
          Karta iadenin hesabınıza yansıma süresi bankanıza bağlıdır. Kesintisiz
          iade hâllerinde hiçbir kesinti yapılmaz.
        </p>
      </section>

      <section className="legal-part" aria-labelledby="sozlesme">
        <h2 id="sozlesme">Ön Bilgilendirme Formu ve Tur Hizmet Sözleşmesi</h2>
        <p>
          Rezervasyonun son adımında, seçtiğiniz tura, tarihe, yolculara ve
          ödeme planına göre doldurulmuş <strong>Ön Bilgilendirme Formu</strong>{" "}
          gösterilir. Formu onaylamadan ön rezervasyon gönderilemez. Onayladığınız
          metin, onay zamanı ve sürümüyle rezervasyonunuza kaydedilir ve
          e-postanıza gönderilir. Rezervasyon onaylandığında{" "}
          <strong>Tur Hizmet Sözleşmesi</strong> kurulur ve onay e-postasıyla
          birlikte size iletilir. Temel hükümler:
        </p>
        <ul className="legal-list">
          <li>
            <strong>Taraflar:</strong> {b.legalName} (A Grubu Seyahat Acentası,
            belge no {b.tursabNo}, MERSİS {b.mersis}) ile rezervasyonu yapan
            müşteri.
          </li>
          <li>
            <strong>Sözleşmenin kurulması:</strong> siteden gönderilen kayıt,
            ödeme yapılana kadar bir ön rezervasyon talebidir; koltuklar 24
            saat tutulur. Online ödemede ödeme başarıyla tamamlandığı anda,
            havale/EFT veya nakit ödemede acentenin onayı e-postayla
            bildirildiği anda sözleşme kurulur.
          </li>
          <li>
            <strong>Fiyat ve ödeme:</strong> fiyatlar Türk lirası ve KDV
            dahildir. Onay için toplam bedelin %30’u kapora olarak ödenir; kalan
            bedel en geç tur günü hareketten önce ödenir. Dilerseniz tamamını
            baştan ödeyebilirsiniz. Sözleşme kurulduktan sonra toplam bedel
            artırılmaz.
          </li>
          <li>
            <strong>Cayma hakkı:</strong> belirli bir tarihte yapılması gereken
            ve boş zamanın değerlendirilmesine ilişkin hizmetlerde Mesafeli
            Sözleşmeler Yönetmeliği md. 15/1-(g) uyarınca 14 günlük cayma hakkı
            bulunmaz. Konaklamalı paket turlarda 6502 sayılı Kanun md. 51 ve
            Paket Tur Sözleşmeleri Yönetmeliği uygulanır. Bunların yerine
            yukarıdaki iptal ve iade koşulları geçerlidir.
          </li>
          <li>
            <strong>Program değişikliği:</strong> program hava, yol, sınır ve
            mevsim koşullarına göre değişebilir; mevsime bağlı deneyimler (buz,
            kar, atlı kızak vb.) garanti edilmez. Turun esaslı bir unsuru
            (tarih, ana duraklar, konaklama yeri, araç sınıfı) değişirse
            sözleşmeden ücretsiz dönebilirsiniz.
          </li>
          <li>
            <strong>Devir:</strong> konaklamalı paket turda, tur başlangıcından
            en az 7 gün önce bildirerek turu koşulları taşıyan başka birine
            devredebilirsiniz.
          </li>
          <li>
            <strong>Yükümlülükleriniz:</strong> buluşma saatinde hazır olmak,
            yurt dışı turlarda geçerli giriş belgesini yanınızda bulundurmak,
            rehberin güvenlik talimatlarına uymak. Kimlik bilgileri U-ETDS’ye
            bildirildiği için kimlik belgesiyle aynı olmalıdır.
          </li>
          <li>
            <strong>Şikâyet ve uyuşmazlık:</strong> şikâyetlerinizi önce{" "}
            <a href={"mailto:" + b.email}>{b.email}</a> veya {b.phone}{" "}
            numarasına iletebilirsiniz. Ticaret Bakanlığı’nca her yıl
            belirlenen parasal sınırlar içinde tüketici hakem heyetlerine, bu
            sınırları aşan uyuşmazlıklarda tüketici mahkemelerine
            başvurabilirsiniz; başvuru e-Devlet’teki TÜBİS üzerinden de
            yapılabilir. Kanunda öngörülen hâllerde dava açmadan önce
            arabulucuya başvurulması zorunludur.
          </li>
        </ul>
        <p>
          Acentemiz telefonla, e-postayla veya mesajla kart bilgisi, parola ya
          da doğrulama kodu istemez. Rezervasyonunuza ait form ve sözleşmeye{" "}
          <Link to="/rezervasyonum">Rezervasyonum</Link> sayfasından da
          ulaşabilirsiniz.
        </p>
      </section>

      <section className="legal-part" aria-labelledby="acik-riza">
        <h2 id="acik-riza">Açık Rıza ve İzin Metinleri</h2>
        <h3>Ticari elektronik ileti onayı</h3>
        <p>
          Rezervasyon ve üyelik formlarındaki isteğe bağlı kutuyu
          işaretlerseniz, {b.legalNameShort}’nin kampanya, indirim ve yeni
          rotalar hakkında size e-posta ve SMS ile ticari elektronik ileti
          göndermesine ve bu amaçla ad, e-posta ve telefon bilgilerinizin
          işlenmesine onay vermiş olursunuz. Kutu varsayılan olarak boştur ve
          hizmet şartı değildir. Onayınızı her iletideki ret bağlantısından
          veya <a href={"mailto:" + b.email}>{b.email}</a> adresine yazarak
          ücretsiz geri alabilirsiniz. İletiler, onayınız İleti Yönetim
          Sistemi’ne (İYS) kaydedildikten sonra gönderilir.
        </p>
        {ads && (
          <>
            <h3>Reklam ölçüm çerezleri ({adTools})</h3>
            <p>
              Sitemizi ilk açtığınızda görünen çerez bandında “Kabul et”i
              seçerseniz, {adNetworks} reklamlarımızın siteye kaç ziyaret, talep
              ve rezervasyon getirdiğini ölçmek amacıyla {adTools} çerezlerinin
              kullanılmasına ve{" "}
              <a href="#cerez">Çerez politikası</a>nda sayılan verilerin{" "}
              {meta && "Meta Platforms Ireland Ltd.’ye (İrlanda; veriler ABD’de de işlenebilir)"}
              {meta && google && " ve "}
              {google && "Google LLC’ye (ABD)"} aktarılmasına açık rıza vermiş
              olursunuz. ABD için Kişisel Verileri
              Koruma Kurulu’nun yeterlilik kararı yoktur. Bu onay isteğe
              bağlıdır, rezervasyon veya hizmet şartı değildir; “Reddet” seçeneği
              “Kabul et” kadar kolaydır ve onayınızı sayfanın altındaki “Çerez
              tercihleri”nden istediğiniz zaman geri alabilirsiniz.
            </p>
          </>
        )}
        <h3>Başkası adına bilgi girme beyanı</h3>
        <p>
          Birden fazla yolcu için rezervasyon yaparken ve “Yol arkadaşlarım”
          bölümüne kişi eklerken, bu kişilerin bilgilerini onların bilgisi
          dahilinde girdiğinizi, kimlik bilgilerinin kimlik belgeleriyle aynı
          olduğunu ve onları bu aydınlatma metni hakkında bilgilendireceğinizi
          beyan edersiniz. Bu beyan açık rıza değildir; diğer kişinin rızası
          yerine geçmez.
        </p>
        <p>
          Onaylarınız; verildiği zaman, metnin sürümü ve kanalıyla birlikte
          kayıt altına alınır. E-posta adresiniz onay kayıtlarında açık
          tutulmaz, karma (hash) olarak saklanır.
        </p>
      </section>

      <section className="legal-part" aria-labelledby="asistan">
        <h2 id="asistan">Yapay Zekâ Asistanı</h2>
        <p>
          Sağ alttaki asistana yazdığınız mesajlar önce sitemizdeki yerel
          asistanla yanıtlanır, yalnız yanıt üretmek için kullanılır ve
          sunucuda saklanmaz. Yerel asistanın yanıtlayamadığı bir soru, yalnız
          sohbet penceresinde açıkça onay vermeniz hâlinde Anthropic PBC (ABD)
          tarafından sunulan Claude yapay zekâ hizmetine iletilir.
        </p>
        <p>
          Bu aktarım açık rızanıza dayanır. ABD için Kişisel Verileri Koruma
          Kurulu’nun yeterlilik kararı yoktur; verileriniz Türkiye’deki koruma
          düzeyine eşdeğer bir güvenceye sahip olmayabilir. Mesajlarınıza ad,
          kimlik, telefon veya ödeme bilgisi yazmayın. Onayınız o tarayıcıda,
          sohbet penceresindeki “Onayı geri al” bağlantısıyla geri alana kadar
          geçerlidir. Onay vermeseniz de sorunuzu WhatsApp’tan ekibimize
          iletebilirsiniz.
        </p>
      </section>

      <section className="legal-part" aria-labelledby="uyelik">
        <h2 id="uyelik">Üyelik ve Kampanya Koşulları</h2>
        <p>
          Üyelik ücretsizdir. Ad, e-posta ve parola ile oluşturulan hesaplarda
          parola tek yönlü güvenli özet olarak saklanır. Oturum için zorunlu
          bir çerez kullanılır. E-posta doğrulama ve parola yenileme
          bağlantıları e-postayla iletilir. Sosyal girişler yalnız firma
          tarafından yapılandırılan sağlayıcılarla açılır. Kampanya e-postası ve
          SMS’i yalnız isteğe bağlı onay kutusunu işaretlediyseniz gönderilir.
        </p>
        <p>
          <strong>Şans çarkı:</strong> Her dilim bir tur indirimidir; boş dilim
          yoktur. Sonuç sunucuda, dilimlerin kampanya ayarındaki şanslarına
          göre seçilir; güncel ödüller ve şansları çarkın altında “Şanslar ve
          koşullar” bölümünde yazılıdır. Çark üye olmadan çevrilebilir; kazanılan
          hediye 7 gün boyunca o tarayıcı için ayrılır ve aynı tarayıcıdan üye
          olunduğunda veya giriş yapıldığında hesaba bağlanır. Hediye, e-posta
          adresi doğrulandığında kupon olarak tanımlanır. Her hesap yalnız bir
          çark hediyesi alabilir; aynı IP adresinden günde en çok 3 kez
          çevrilebilir. Sabit tutarlı (TL) indirimler kampanya ayarında
          belirtilen en düşük tur bedeli (şu an 1.000 TL) ve üzerindeki
          rezervasyonlarda geçerlidir ve indirim tur bedelini aşmaz. Kuponlar
          üzerlerinde belirtilen son tarihe kadar geçerlidir, tek kullanımlıdır,
          nakde çevrilemez ve devredilemez. Aynı rezervasyonda yalnız bir kupon
          uygulanır. Konaklama ve ekstra hizmetler kapsam dışındadır.
        </p>
        <p>
          Davet koduyla üye olan arkadaş turunu tamamladığında veya kampanya
          ayarına göre tam ödemesi kaydedildiğinde, davet eden ve davet edilen
          hesabın her birine sonraki rezervasyonda kullanılmak üzere birer %10
          kupon tanımlanır. Aynı arkadaş için ödül yalnız bir kez verilir. Kişi
          kendi hesabını davet edemez. Ön rezervasyon iptal edilirse kullanılan
          ve süresi geçmemiş kupon yeniden kullanılabilir; davet ödülü
          tekrarlanmaz.
        </p>
        <h3>Google yorumları</h3>
        <p>
          Yorumlar Google’dan kaynak ve yazar bilgileriyle gösterilir. Rota
          sayfaları ilgili turdan bahseden veya yönetici tarafından o turla
          eşleştirilen yorumları içerir. İşletme puanı, tur puanı olarak
          sunulmaz.
        </p>
        <h3>Konaklama</h3>
        <p>
          Konaklama talepleri güncel müsaitlik ve fiyat teyidine tabidir. Talep
          oluşturmak otelde kesin rezervasyon yapıldığı anlamına gelmez.
        </p>
      </section>
    </article>
  );
}
// İngilizce sürümde bağlayıcı Türkçe metnin önünde kısa özet.
function LegalSummaryEn({ meta, google }: { meta: boolean; google: boolean }) {
  const tools = meta && google ? "Meta Pixel and Google Ads" : meta ? "Meta Pixel" : "Google Ads";
  return (
    <section className="legal-summary-en" lang="en" aria-label="English summary">
      <p>
        <strong>English summary.</strong> The binding legal texts below are in
        Turkish. In short:
      </p>
      <ul className="legal-list">
        <li>
          <strong>Data controller:</strong> Rota Kars Turizm Taşımacılık Seyahat
          Acentası Ltd. Şti., Kars, Türkiye. We process your data to handle
          bookings, report passenger lists to the Ministry (U-ETDS), keep legal
          records and, only with your consent, send marketing messages or pass
          chat questions to an AI provider in the USA. You can exercise your
          rights under Turkish data protection law (KVKK art. 11) by writing to
          info@rotakarsturizm.com.
        </li>
        <li>
          <strong>Cookies:</strong>{" "}
          {meta || google
            ? `strictly necessary cookies, plus ${tools} advertising-measurement cookies only if you accept them in the cookie banner (you can change this any time under “Cookie settings” at the bottom of the page). No analytics.`
            : "only strictly necessary cookies; no advertising or analytics."}{" "}
          Google Maps and Instagram load only when you ask for them.
        </li>
        <li>
          <strong>Cancellation:</strong> unpaid pre-bookings can be cancelled
          free at any time. Confirmed bookings: full refund up to 3 days
          (domestic) or 5 days (abroad) before departure; after that the 30%
          deposit is kept; no-shows are not refunded. If we cancel, you get a
          full refund or another date. Refunds within 14 days.
        </li>
        <li>
          <strong>Contract:</strong> you approve a pre-information form before
          booking; the contract is formed when online payment succeeds or when
          the agency confirms by e-mail. Both are e-mailed to you.
        </li>
      </ul>
    </section>
  );
}
