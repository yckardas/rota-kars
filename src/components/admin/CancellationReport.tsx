import { useEffect, useMemo, useState } from "react";
import { api, post } from "../../lib/api";
import type { CancelledJob } from "../../lib/cancellation";
import { tlText } from "../../lib/money";
import { currency, dateLabel } from "../../lib/types";
import { useFeedback } from "./feedback";

const KINDS = [
  ["", "Hepsi"],
  ["tour", "Tur"],
  ["custom", "Özel iş"],
  ["transfer", "Online transfer"],
] as const;
const money = (kurus: number) => (kurus % 100 ? tlText(kurus) : currency(kurus));
const sum = (rows: CancelledJob[], pick: (j: CancelledJob) => number) => rows.reduce((n, j) => n + pick(j), 0);
const day = (ms: number) => new Date(ms).toLocaleDateString("sv-SE", { timeZone: "Europe/Istanbul" });
const monthOf = (j: CancelledJob) => (j.at ? day(j.at) : j.date).slice(0, 7);
const monthLabel = (ym: string) =>
  new Date(ym + "-15T12:00:00Z").toLocaleDateString("tr-TR", { month: "long", year: "numeric", timeZone: "UTC" });

// İptal raporu: neden iptal oluyor, ne kadar ciro kaçıyor, iptale rağmen dış firmaya ne ödendi.
// Aylar iptalin yapıldığı güne göredir.
export function CancellationReport({ onReservation }: { onReservation: (reference: string) => void }) {
  const feedback = useFeedback();
  const [jobs, setJobs] = useState<CancelledJob[] | null>(null),
    [kind, setKind] = useState<(typeof KINDS)[number][0]>(""),
    [month, setMonth] = useState(""),
    [reason, setReason] = useState(""),
    [query, setQuery] = useState(""),
    [saving, setSaving] = useState(false);
  const load = async () => setJobs(await api<CancelledJob[]>("/admin/cancellations"));
  useEffect(() => {
    load().catch(feedback.error);
  }, []);
  const months = useMemo(() => [...new Set((jobs || []).map(monthOf))].sort().reverse(), [jobs]);
  const reasons = useMemo(() => [...new Map((jobs || []).map((j) => [j.reason, j.reasonLabel]))], [jobs]);
  const shown = useMemo(() => {
    const text = query.trim().toLocaleLowerCase("tr");
    return (jobs || []).filter(
      (j) =>
        (!kind || j.kind === kind) &&
        (!month || monthOf(j) === month) &&
        (!reason || j.reason === reason) &&
        (!text ||
          [j.reference, j.name, j.service, j.title, j.note, j.company].some((x) => x.toLocaleLowerCase("tr").includes(text))),
    );
  }, [jobs, kind, month, reason, query]);
  const byReason = reasons
    .map(([id, label]) => ({ id, label, rows: shown.filter((j) => j.reason === id) }))
    .filter((x) => x.rows.length)
    .sort((a, b) => sum(b.rows, (j) => j.lost) - sum(a.rows, (j) => j.lost) || b.rows.length - a.rows.length);
  // Firma parayı geri verdiyse işaret kaldırılır; tutar rapordan düşer.
  async function returned(j: CancelledJob) {
    const ok = await feedback.confirm({
      title: `${money(j.externalPaid)} geri alındı mı?`,
      body: `${j.company || "Dış firma"} bu parayı size geri verdiyse onaylayın. Yalnız kayıt değişir; tutar rapordan düşer.`,
      confirmLabel: "Evet, geri aldık",
    });
    if (!ok) return;
    setSaving(true);
    try {
      await post(`/admin/custom-jobs/${j.reference}/external-payment`, { paid: false });
      await load();
      feedback.ok("Dış firmadan geri alındı olarak kaydedildi.");
    } catch (e) {
      feedback.error(e);
    } finally {
      setSaving(false);
    }
  }
  if (jobs === null) return <p className="muted">Yükleniyor…</p>;
  if (!jobs.length) return <p className="admin-empty">İptal edilmiş kayıt yok.</p>;
  const duplicates = shown.filter((j) => j.reason === "duplicate").length;
  return (
    <>
      <p className="muted">
        İptal edilen turlar, özel işler ve online transferler. Aylar iptalin yapıldığı güne göredir; ödenmeden süresi
        dolan ön rezervasyonlar girmez.
      </p>
      <div className="desk-toolbar">
        <div className="status-filters" role="group" aria-label="Tür">
          {KINDS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={"chip" + (kind === id ? " active" : "")}
              aria-pressed={kind === id}
              onClick={() => setKind(id)}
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
          Neden
          <select value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="">Bütün nedenler</option>
            {reasons.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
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
            placeholder="Müşteri, referans, açıklama, firma"
          />
        </label>
      </div>
      <div className="admin-metrics external-metrics">
        <div>
          <span>İptal</span>
          <strong>{shown.length}</strong>
          <small>{duplicates ? `${duplicates} tanesi mükerrer / hatalı kayıt` : "kayıt"}</small>
        </div>
        <div>
          <span>Kaçan ciro</span>
          <strong>{money(sum(shown, (j) => j.lost))}</strong>
          <small>Dış transfere verilecek tutar ve mükerrer kayıtlar düşülmüş</small>
        </div>
        <div>
          <span>Elimizde kalan tahsilat</span>
          <strong>{money(sum(shown, (j) => j.kept))}</strong>
          <small>Kesinti ya da henüz yapılmamış iade · iade edilen {money(sum(shown, (j) => j.refunded))}</small>
        </div>
        <div>
          <span>Dış firmaya ödenmiş</span>
          <strong>{money(sum(shown, (j) => j.externalPaid))}</strong>
          <small>İptal olduğu hâlde ödenen</small>
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="admin-empty">Seçilen süzgece uyan iptal yok.</p>
      ) : (
        <>
          <section className="service-jobs" aria-label="Nedenlere göre">
            <h3>Nedenlere göre</h3>
            <div className="desk-table-wrap">
              <table className="desk-table">
                <thead>
                  <tr>
                    <th>Neden</th>
                    <th>İptal</th>
                    <th>Kaçan ciro</th>
                    <th>Dış firmaya ödenmiş</th>
                  </tr>
                </thead>
                <tbody>
                  {byReason.map((x) => (
                    <tr key={x.id}>
                      <td>
                        <strong>{x.label}</strong>
                      </td>
                      <td>
                        {x.rows.length} <span className="muted">(%{Math.round((x.rows.length / shown.length) * 100)})</span>
                      </td>
                      <td>
                        <strong>{money(sum(x.rows, (j) => j.lost))}</strong>
                      </td>
                      <td>{money(sum(x.rows, (j) => j.externalPaid))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section className="service-jobs" aria-label="İptal edilen kayıtlar">
            <h3>
              İptal edilen kayıtlar <small>{shown.length}</small>
            </h3>
            <div className="desk-table-wrap">
              <table className="desk-table">
                <thead>
                  <tr>
                    <th>İş / tarih</th>
                    <th>Neden</th>
                    <th>Tutarlar</th>
                    <th>Müşteri</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((j) => (
                    <tr key={j.reference}>
                      <td>
                        <strong>{j.service}</strong>
                        {j.title && ` · ${j.title}`}
                        <small>
                          {dateLabel(j.date)}
                          {j.time ? ` · ${j.time}` : ""}
                        </small>
                      </td>
                      <td>
                        <strong>{j.reasonLabel}</strong>
                        {j.note && <span className="cancel-note">{j.note}</span>}
                        {(j.at || j.by) && (
                          <small>
                            {[j.at ? dateLabel(day(j.at)) : "", j.by].filter(Boolean).join(" · ")}
                          </small>
                        )}
                      </td>
                      <td>
                        {money(j.total)}
                        {j.kept > 0 && <small>Elimizde kalan {money(j.kept)}</small>}
                        {j.refunded > 0 && <small>İade edilen {money(j.refunded)}</small>}
                        {j.externalPaid > 0 && (
                          <>
                            <strong className="external-due">
                              {j.company || "Dış firmaya"} · {money(j.externalPaid)} ödendi
                            </strong>
                            <button type="button" className="text-link" disabled={saving} onClick={() => returned(j)}>
                              Firmadan geri aldık
                            </button>
                          </>
                        )}
                      </td>
                      <td>
                        {j.name}
                        <button type="button" className="text-link" onClick={() => onReservation(j.reference)}>
                          {j.reference}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </>
  );
}
