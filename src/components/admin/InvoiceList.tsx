import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ChevronLeft,
  ChevronRight,
  LoaderCircle,
  TriangleAlert,
} from "lucide-react";
import { api } from "../../lib/api";
import { tlText } from "../../lib/money";
import {
  INVOICE_DOC,
  invoicePath,
  invoiceStamp,
  invoiceStatusLabel,
  invoiceStatusTone,
  type InvoiceDetail,
  type InvoiceDocType,
  type InvoiceList as InvoiceListData,
  type InvoiceStatus,
} from "../../lib/types";
import { Modal } from "../Modal";

// Faturalar bölümünün görünümleri. Yeni görünüm (ör. NES ile karşılaştırma) buraya bir satır ve
// aşağıdaki seçime bir dal olarak eklenir.
const VIEWS = [["list", "Liste"]] as const;
type View = (typeof VIEWS)[number][0];

// Süzgeçteki durumlar (sunucu tam eşleşmeyle süzer; "Kural öncesi" yalnız seçilince gelir).
const STATUS_FILTERS: [InvoiceStatus | "", string][] = [
  ["", "Tümü"],
  ["issued", "Kesildi"],
  ["draft", "Taslak"],
  ["failed", "Hata"],
  ["manual", "Elle kesilmeli"],
  ["manual_issued", "Elle kesildi"],
  ["queued", "Sırada"],
  ["dry", "Kuru"],
  ["superseded", "Kural öncesi"],
];
const reservationHref = (reference: string) =>
  "/yonetim?sekme=reservations&ref=" + encodeURIComponent(reference);
const day = (ms: number) =>
  new Date(ms).toLocaleDateString("tr-TR", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Europe/Istanbul",
  });
const methodLabel = (m: string | null) =>
  !m ? "Bilinmiyor" : m.startsWith("online:") ? "Online kart (Vakıfbank)" : m;

// Panel "Faturalar" sekmesi: görünüm seçici ve seçili görünüm.
export function Invoices() {
  const [view, setView] = useState<View>("list");
  return (
    <>
      <div className="desk-tabs" role="tablist" aria-label="Faturalar görünümü">
        {VIEWS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            className={view === id ? "active" : ""}
            onClick={() => setView(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {view === "list" && <InvoiceList />}
    </>
  );
}

// Fatura kayıtları: süzgeçler (tarih, durum, belge türü, arama), sayfalama ve süzgece uyan bütün
// kayıtların toplamı. Satıra tıklanınca ayrıntı açılır. NES işlemleri rezervasyon kartındadır.
export function InvoiceList() {
  const [from, setFrom] = useState(""),
    [to, setTo] = useState(""),
    [status, setStatus] = useState<InvoiceStatus | "">(""),
    [docType, setDocType] = useState<InvoiceDocType | "">(""),
    [search, setSearch] = useState(""),
    [q, setQ] = useState(""),
    [page, setPage] = useState(1),
    [data, setData] = useState<InvoiceListData | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [open, setOpen] = useState<string | null>(null),
    // Geç gelen eski yanıt yenisinin üzerine yazmasın.
    seq = useRef(0);
  // Süzgeç değişince ilk sayfaya dönülür.
  const filter =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setPage(1);
    };
  // Arama yazarken her tuşta istek atılmaz.
  useEffect(() => {
    const t = setTimeout(() => {
      const next = search.trim();
      if (next !== q) filter(setQ)(next);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    if (from && to && from > to) {
      seq.current++;
      setError("Başlangıç tarihi bitişten sonra olamaz.");
      setData(null);
      setLoading(false);
      return;
    }
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (status) params.set("status", status);
    if (docType) params.set("doc_type", docType);
    if (q) params.set("q", q);
    if (page > 1) params.set("page", String(page));
    const n = ++seq.current;
    setLoading(true);
    setError("");
    api<InvoiceListData>("/admin/invoices?" + params)
      .then((d) => {
        if (n === seq.current) setData(d);
      })
      .catch((e) => {
        if (n !== seq.current) return;
        setError((e as Error).message);
        setData(null);
      })
      .finally(() => {
        if (n === seq.current) setLoading(false);
      });
  }, [from, to, status, docType, q, page]);

  const range =
    !from && !to
      ? "Tarih seçilmedi: son 30 gün gösteriliyor."
      : !from
        ? "Başlangıç seçilmedi: bitişten önceki 30 gün gösteriliyor."
        : "";
  return (
    <>
      <div className="desk-toolbar">
        <label className="field reservation-search">
          Ara
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Referans, müşteri adı veya fatura no"
            maxLength={80}
          />
        </label>
        <label className="field">
          Başlangıç
          <input
            type="date"
            value={from}
            max={to || undefined}
            onChange={(e) => filter(setFrom)(e.target.value)}
          />
        </label>
        <label className="field">
          Bitiş
          <input
            type="date"
            value={to}
            min={from || undefined}
            onChange={(e) => filter(setTo)(e.target.value)}
          />
        </label>
        <label className="field">
          Belge türü
          <select
            value={docType}
            onChange={(e) =>
              filter(setDocType)(e.target.value as InvoiceDocType | "")
            }
          >
            <option value="">Tümü</option>
            <option value="earsiv">e-Arşiv</option>
            <option value="efatura">e-Fatura</option>
          </select>
        </label>
        {(from || to) && (
          <div className="desk-toolbar-actions">
            <button
              type="button"
              className="text-link"
              onClick={() => {
                setFrom("");
                setTo("");
                setPage(1);
              }}
            >
              Tarihi temizle
            </button>
          </div>
        )}
        <div
          className="status-filters"
          role="group"
          aria-label="Duruma göre filtre"
        >
          {STATUS_FILTERS.map(([id, label]) => (
            <button
              key={id || "all"}
              type="button"
              className={"chip" + (status === id ? " active" : "")}
              aria-pressed={status === id}
              onClick={() => filter(setStatus)(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {range && <p className="muted">{range}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {loading && !data && !error && (
        <p className="muted">
          <LoaderCircle className="spin" size={16} /> Faturalar yükleniyor…
        </p>
      )}
      {data && (
        <>
          <div className="admin-metrics invoice-totals" aria-live="polite">
            <div>
              <span>Listelenen kayıt</span>
              <strong>{data.total.count}</strong>
            </div>
            <div>
              <span>Listelenenlerin toplamı (KDV dahil)</span>
              <strong>{tlText(data.total.amount)}</strong>
            </div>
            <div>
              <span>Listelenenlerin KDV toplamı</span>
              <strong>{tlText(data.total.vat)}</strong>
            </div>
          </div>
          {!status && data.total.count > 0 && (
            <p className="muted">
              Toplamlar süzgece uyan bütün kayıtları kapsar; sırada, hatalı ve
              kesilmemiş kayıtların tutarı da sayılır. Yalnız kesilen faturalar
              için "Kesildi"yi seçin.
            </p>
          )}
          {data.rows.length > 0 ? (
            <div className="desk-table-wrap">
              <table className="desk-table">
                <thead>
                  <tr>
                    <th>Fatura tarihi</th>
                    <th>Fatura no</th>
                    <th>Rezervasyon</th>
                    <th>Alıcı</th>
                    <th>Belge</th>
                    <th>Tutar (KDV dahil)</th>
                    <th>Durum</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((x) => (
                    <tr
                      key={x.id}
                      className="clickable-row"
                      tabIndex={0}
                      onClick={() => setOpen(x.id)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setOpen(x.id);
                        }
                      }}
                    >
                      <td>
                        {x.issued_at ? (
                          day(x.issued_at)
                        ) : x.payment_at ? (
                          <>
                            {day(x.payment_at)}
                            <small>ödeme tarihi</small>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>{x.number || "—"}</td>
                      <td>
                        <Link
                          className="text-link"
                          to={reservationHref(x.reference)}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {x.reference}
                        </Link>
                      </td>
                      <td>
                        {x.buyer?.name || "—"}
                        {x.buyer && (
                          <small>
                            {x.buyer.type === "company" ? "Şirket" : "Bireysel"}
                          </small>
                        )}
                      </td>
                      <td>{x.doc_type ? INVOICE_DOC[x.doc_type] : "—"}</td>
                      <td>
                        {x.amount !== null ? tlText(x.amount) : "—"}
                        {x.vat !== null && <small>KDV {tlText(x.vat)}</small>}
                      </td>
                      <td>
                        <span className={"status-tag " + invoiceStatusTone(x)}>
                          {invoiceStatusLabel(x)}
                        </span>
                        {x.env === "test" && <small>Test ortamı</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="admin-empty">Bu süzgece uyan fatura kaydı yok.</p>
          )}
          {data.pages > 1 && (
            <div className="desk-action-buttons invoice-pager">
              <button
                type="button"
                className="btn btn-outline btn-small"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft size={15} /> Önceki
              </button>
              <span className="muted">
                Sayfa {data.page} / {data.pages}
              </span>
              <button
                type="button"
                className="btn btn-outline btn-small"
                disabled={page >= data.pages || loading}
                onClick={() => setPage((p) => p + 1)}
              >
                Sonraki <ChevronRight size={15} />
              </button>
            </div>
          )}
        </>
      )}
      {open && <InvoiceDetailDialog id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

// Satır ayrıntısı: kalemler, alıcı, ödeme, NES belge no ve ETTN, son hata, PDF ve rezervasyon.
function InvoiceDetailDialog({
  id,
  onClose,
}: {
  id: string;
  onClose: () => void;
}) {
  const [d, setD] = useState<InvoiceDetail | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    api<InvoiceDetail>(invoicePath(id)).then(setD, (e) =>
      setError((e as Error).message),
    );
  }, [id]);
  const lines = d?.lines ?? [],
    sum = (k: "net" | "vat") =>
      lines.reduce((n, l) => n + (Number(l[k]) || 0), 0);
  return (
    <Modal
      title={
        "Fatura" + (d?.number ? " · " + d.number : d ? " · " + d.reference : "")
      }
      onClose={onClose}
      wide
    >
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!d && !error && (
        <p className="muted">
          <LoaderCircle className="spin" size={16} /> Yükleniyor…
        </p>
      )}
      {d && (
        <div className="invoice-detail">
          <p>
            <span className={"status-tag " + invoiceStatusTone(d)}>
              {invoiceStatusLabel(d)}
            </span>{" "}
            {d.env === "test" && (
              <span className="status-tag">Test ortamı</span>
            )}
          </p>
          {d.correction && d.correction.pending > 0 && (
            <div className="admin-banner" role="alert">
              <TriangleAlert size={18} aria-hidden="true" />
              <p>
                Faturası kesilmiş kart ödemesinden{" "}
                {tlText(d.correction.pending)} iade edildi. İade/iptal
                faturasını NES Portal'da düzenleyin, sonra rezervasyon kartında
                Düzeltildi'ye basın.
              </p>
            </div>
          )}
          <dl className="price-breakdown">
            <div>
              <dt>Fatura no</dt>
              <dd>{d.number || "—"}</dd>
            </div>
            <div>
              <dt>Fatura tarihi</dt>
              <dd>{d.issued_at ? invoiceStamp(d.issued_at) : "Kesilmedi"}</dd>
            </div>
            <div>
              <dt>Belge türü</dt>
              <dd>{d.doc_type ? INVOICE_DOC[d.doc_type] : "—"}</dd>
            </div>
            {d.uuid && (
              <div>
                <dt>ETTN</dt>
                <dd>{d.uuid}</dd>
              </div>
            )}
            <div>
              <dt>Alıcı</dt>
              <dd>
                {d.buyer
                  ? d.buyer.name +
                    (d.buyer.type === "company" ? " (şirket)" : " (bireysel)")
                  : "—"}
              </dd>
            </div>
            {d.buyer?.type === "company" && (
              <div>
                <dt>Vergi no / dairesi</dt>
                <dd>
                  {[d.buyer.taxNo, d.buyer.taxOffice]
                    .filter(Boolean)
                    .join(" · ") || "—"}
                </dd>
              </div>
            )}
            <div>
              <dt>Ödeme</dt>
              <dd>
                {d.payment
                  ? [
                      methodLabel(d.payment.method),
                      d.payment.at ? invoiceStamp(d.payment.at) : "",
                      d.payment.amount !== null ? tlText(d.payment.amount) : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : "Eski kayıt (rezervasyon başına)"}
              </dd>
            </div>
            <div className="total">
              <dt>Tutar (KDV dahil)</dt>
              <dd>{d.amount !== null ? tlText(d.amount) : "—"}</dd>
            </div>
          </dl>
          {lines.length > 0 && (
            <div className="desk-table-wrap">
              <table className="desk-table">
                <thead>
                  <tr>
                    <th>Kalem</th>
                    <th>Matrah</th>
                    <th>KDV oranı</th>
                    <th>KDV</th>
                    <th>Toplam</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, n) => (
                    <tr key={n}>
                      <td>{l.name || "—"}</td>
                      <td>{tlText(Number(l.net) || 0)}</td>
                      <td>%{l.rate ?? 0}</td>
                      <td>{tlText(Number(l.vat) || 0)}</td>
                      <td>
                        {tlText((Number(l.net) || 0) + (Number(l.vat) || 0))}
                      </td>
                    </tr>
                  ))}
                  {lines.length > 1 && (
                    <tr>
                      <td>
                        <strong>Toplam</strong>
                      </td>
                      <td>{tlText(sum("net"))}</td>
                      <td />
                      <td>{tlText(sum("vat"))}</td>
                      <td>
                        <strong>{tlText(sum("net") + sum("vat"))}</strong>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          {d.last_error && (
            <p className="error" role="alert">
              {d.last_error}
            </p>
          )}
          {d.note && <p className="muted">Not: {d.note}</p>}
          {d.correction?.last && (
            <p className="muted">
              Son iade düzeltmesi: {invoiceStamp(d.correction.last.at)}
              {d.correction.last.by?.name
                ? " · " + d.correction.last.by.name
                : ""}
              {d.correction.last.note ? " · " + d.correction.last.note : ""}
            </p>
          )}
          <div className="desk-action-buttons">
            {d.pdf && (
              <a
                className="btn btn-small"
                href={"/api" + invoicePath(d.id) + "/pdf"}
                target="_blank"
                rel="noreferrer"
              >
                PDF
              </a>
            )}
            <Link
              className="btn btn-small btn-outline"
              to={reservationHref(d.reference)}
            >
              Rezervasyonu aç
            </Link>
          </div>
        </div>
      )}
    </Modal>
  );
}
