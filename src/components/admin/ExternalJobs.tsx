import { useEffect, useMemo, useState } from "react";
import { Check, Truck } from "lucide-react";
import { api, post } from "../../lib/api";
import { companyKey } from "../../lib/external";
import { tlText } from "../../lib/money";
import { currency, dateLabel, type ExternalJob } from "../../lib/types";
import { useFeedback } from "./feedback";
import { SERVICE_STATUS } from "./ServiceJobs";

const PAY = [
  ["", "Hepsi"],
  ["due", "Ödenecek"],
  ["paid", "Ödendi"],
] as const;
// Borç takibinde kuruş yuvarlanmaz.
const money = (kurus: number) => (kurus % 100 ? tlText(kurus) : currency(kurus));
const NO_COMPANY = "Firma yazılmamış";
const monthLabel = (ym: string) =>
  new Date(ym + "-15T12:00:00Z").toLocaleDateString("tr-TR", { month: "long", year: "numeric", timeZone: "UTC" });
const sum = (rows: ExternalJob[], pick: (j: ExternalJob) => number) => rows.reduce((n, j) => n + pick(j), 0);

// Dış transfere verilen işler: kime verildi, ne kadar, ödendi mi, bize ne kaldı. Ödeme işareti
// yalnız kayıttır (para göndermez). Kapsam Finans'la aynı: iptal ve süresi dolmuş iş girmez.
export function ExternalJobs({ onReservation }: { onReservation: (reference: string) => void }) {
  const feedback = useFeedback();
  const [jobs, setJobs] = useState<ExternalJob[] | null>(null),
    [pay, setPay] = useState<(typeof PAY)[number][0]>(""),
    [month, setMonth] = useState(""),
    [company, setCompany] = useState(""),
    [query, setQuery] = useState(""),
    [saving, setSaving] = useState("");
  const load = async () => setJobs(await api<ExternalJob[]>("/admin/external-jobs"));
  useEffect(() => {
    load().catch(feedback.error);
  }, []);
  // Aynı firmanın büyük/küçük harf farkıyla yazılışları tek satırda toplanır (en yeni yazılış görünür).
  const companies = useMemo(() => {
    const names = new Map<string, string>();
    for (const j of jobs || []) if (!names.has(companyKey(j.company))) names.set(companyKey(j.company), j.company || NO_COMPANY);
    return [...names].sort((a, b) => a[1].localeCompare(b[1], "tr"));
  }, [jobs]);
  const months = useMemo(() => [...new Set((jobs || []).map((j) => j.date.slice(0, 7)))].sort().reverse(), [jobs]);
  const shown = useMemo(() => {
    const text = query.trim().toLocaleLowerCase("tr");
    return (jobs || []).filter(
      (j) =>
        (!pay || (pay === "due" ? j.due > 0 : j.due === 0)) &&
        (!month || j.date.startsWith(month)) &&
        (!company || "c:" + companyKey(j.company) === company) &&
        (!text || [j.reference, j.name, j.title, j.route, j.type, j.company].some((x) => x.toLocaleLowerCase("tr").includes(text))),
    );
  }, [jobs, pay, month, company, query]);
  const byCompany = useMemo(
    () =>
      companies
        .map(([key, name]) => ({ key, name, rows: shown.filter((j) => companyKey(j.company) === key) }))
        .filter((c) => c.rows.length)
        .sort((a, b) => sum(b.rows, (j) => j.due) - sum(a.rows, (j) => j.due) || a.name.localeCompare(b.name, "tr")),
    [companies, shown],
  );
  async function mark(j: ExternalJob, paid: boolean) {
    setSaving(j.reference);
    try {
      await post(`/admin/custom-jobs/${j.reference}/external-payment`, { paid });
      await load();
      feedback.ok(paid ? `${money(j.cost)} ödendi olarak işaretlendi.` : "Ödeme işareti kaldırıldı.");
    } catch (e) {
      feedback.error(e);
    } finally {
      setSaving("");
    }
  }
  if (jobs === null) return <p className="muted">Yükleniyor…</p>;
  if (!jobs.length)
    return (
      <p className="admin-empty">
        Dış transfere verilmiş iş yok. Özel iş formunda "Dış transfer" kutucuğunu işaretleyince iş burada görünür.
      </p>
    );
  const due = sum(shown, (j) => j.due);
  return (
    <>
      <div className="desk-toolbar">
        <div className="status-filters" role="group" aria-label="Ödeme">
          {PAY.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={"chip" + (pay === id ? " active" : "")}
              aria-pressed={pay === id}
              onClick={() => setPay(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="field">
          Ay
          <select value={month} onChange={(e) => setMonth(e.target.value)}>
            <option value="">Bütün aylar</option>
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Firma
          <select value={company} onChange={(e) => setCompany(e.target.value)}>
            <option value="">Bütün firmalar</option>
            {companies.map(([key, name]) => (
              <option key={key} value={"c:" + key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="field reservation-search">
          Ara
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Firma, müşteri, referans, güzergâh"
          />
        </label>
      </div>
      <div className="admin-metrics external-metrics">
        <div>
          <span>Dış transfere verilen</span>
          <strong>{money(sum(shown, (j) => j.cost))}</strong>
          <small>
            {shown.length} iş · işlerin toplamı {money(sum(shown, (j) => j.total))}
          </small>
        </div>
        <div>
          <span>Ödenecek</span>
          <strong>{money(due)}</strong>
          <small>Ödenen {money(sum(shown, (j) => j.paid))}</small>
        </div>
        <div>
          <span>Bize kalan</span>
          <strong>{money(sum(shown, (j) => j.total - j.cost))}</strong>
          <small>İşin fiyatı eksi dış transfere verilen</small>
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="admin-empty">Seçilen süzgece uyan dış transfer yok.</p>
      ) : (
        <>
          <section className="service-jobs" aria-label="Firmalara göre">
            <h3>Firmalara göre</h3>
            <div className="desk-table-wrap">
              <table className="desk-table">
                <thead>
                  <tr>
                    <th>Firma / şoför</th>
                    <th>İş</th>
                    <th>Verilen</th>
                    <th>Ödenen</th>
                    <th>Ödenecek</th>
                  </tr>
                </thead>
                <tbody>
                  {byCompany.map((c) => (
                    <tr key={c.key}>
                      <td>
                        <strong>{c.name}</strong>
                      </td>
                      <td>{c.rows.length}</td>
                      <td>{money(sum(c.rows, (j) => j.cost))}</td>
                      <td>{money(sum(c.rows, (j) => j.paid))}</td>
                      <td>
                        <strong>{money(sum(c.rows, (j) => j.due))}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section className="service-jobs" aria-label="Dış transfere verilen işler">
            <h3>
              <Truck size={17} aria-hidden="true" /> Dış transfere verilen işler <small>{shown.length}</small>
            </h3>
            <div className="desk-table-wrap">
              <table className="desk-table">
                <thead>
                  <tr>
                    <th>İş / tarih</th>
                    <th>Kime verildi / ödeme</th>
                    <th>Tutarlar</th>
                    <th>Müşteri</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((j) => (
                    <tr key={j.reference}>
                      <td>
                        <strong>{j.type}</strong>
                        {j.title && ` · ${j.title}`}
                        <small>
                          {dateLabel(j.date)} · {j.time}
                        </small>
                        <small>{j.route}</small>
                      </td>
                      <td>
                        <span className="external-company">{j.company || <span className="muted">{NO_COMPANY}</span>}</span>
                        {j.due > 0 ? (
                          <>
                            <strong className="external-due">{money(j.due)} ödenecek</strong>
                            {j.paid > 0 && <small>{money(j.paid)} ödendi</small>}
                            <button
                              type="button"
                              className="btn btn-outline btn-small"
                              disabled={Boolean(saving)}
                              onClick={() => mark(j, true)}
                            >
                              Ödendi işaretle
                            </button>
                          </>
                        ) : (
                          <>
                            <span className="external-paid">
                              <Check size={14} aria-hidden="true" /> Ödendi
                            </span>
                            {j.paidAt && <small>{new Date(j.paidAt).toLocaleDateString("tr-TR", { timeZone: "Europe/Istanbul" })}</small>}
                            <button
                              type="button"
                              className="text-link"
                              disabled={Boolean(saving)}
                              onClick={() => mark(j, false)}
                            >
                              Geri al
                            </button>
                          </>
                        )}
                      </td>
                      <td>
                        <strong>{money(j.cost)}</strong> verildi
                        <small>İşin fiyatı {money(j.total)}</small>
                        <small>Bize kalan {money(j.total - j.cost)}</small>
                      </td>
                      <td>
                        {j.name}
                        <small>{SERVICE_STATUS[j.status] || j.status}</small>
                        <button type="button" className="text-link" onClick={() => onReservation(j.reference)}>
                          {j.reference}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted">"Ödendi işaretle" yalnız kayıt tutar, para göndermez. İptal edilen işler "İptal raporu"nda.</p>
          </section>
        </>
      )}
    </>
  );
}
