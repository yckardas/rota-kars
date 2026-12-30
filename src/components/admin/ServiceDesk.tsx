import { useEffect, useMemo, useState } from "react";
import { BellRing, Plus } from "lucide-react";
import { api, post } from "../../lib/api";
import {
  REMINDER_DAY_OPTIONS,
  reminderLabel,
  today,
  type Catalog,
  type ServiceJob,
} from "../../lib/types";
import { CustomJobDialog } from "./CustomJobDialog";
import { ExternalJobs } from "./ExternalJobs";
import { ServiceJobs } from "./ServiceJobs";
import { useFeedback } from "./feedback";

const DAY = 86400000;
const shift = (days: number) => new Date(Date.parse(today() + "T12:00:00Z") + days * DAY).toISOString().slice(0, 10);
const PERIODS = [
  ["upcoming", "Yaklaşan"],
  ["past", "Geçmiş"],
  ["external", "Dış transferler"],
] as const;
const TYPES = ["Özel transfer", "Kiralık araç", "Konaklama", "Diğer", "Online transfer"];

// Seferi olmayan işlerin kendi bölümü: panelden açılan özel işler (özel transfer, kiralık araç,
// diğer) ve sitedeki online transferler tek listede. Yeni özel iş buradan açılır; satır
// rezervasyonu açar (tahsilat, onay, düzenleme orada). Ekip bildirimi: özel işte süre formda,
// online transferde buradaki genel ayar.
export function ServiceDesk({
  catalog,
  onReservation,
  startCreating = false,
}: {
  catalog: Catalog;
  onReservation: (reference: string) => void;
  startCreating?: boolean;
}) {
  const feedback = useFeedback();
  const [period, setPeriod] = useState<(typeof PERIODS)[number][0]>("upcoming"),
    [type, setType] = useState(""),
    [query, setQuery] = useState(""),
    [jobs, setJobs] = useState<ServiceJob[] | null>(null),
    [creating, setCreating] = useState(startCreating),
    [transferDays, setTransferDays] = useState<number | null>(null),
    [savingDays, setSavingDays] = useState(false),
    // Yeni iş açılınca dış transfer listesi yeniden okunur.
    [externalVersion, setExternalVersion] = useState(0);
  async function load() {
    if (period === "external") return setExternalVersion((n) => n + 1);
    const range = period === "upcoming" ? `from=${today()}&to=${shift(365)}` : `from=${shift(-365)}&to=${shift(-1)}`;
    const rows = await api<ServiceJob[]>("/admin/services?" + range);
    // Geçmişte en yeni iş üstte; yaklaşanlarda en yakın iş üstte.
    setJobs(period === "past" ? [...rows].reverse() : rows);
  }
  useEffect(() => {
    setJobs(null);
    load().catch(feedback.error);
  }, [period]);
  useEffect(() => {
    api<{ transferDays: number }>("/admin/service-reminders")
      .then((s) => setTransferDays(s.transferDays))
      .catch(feedback.error);
  }, []);
  const shown = useMemo(() => {
    const text = query.trim().toLocaleLowerCase("tr"),
      digits = query.replace(/\D/g, "");
    return (jobs || []).filter(
      (j) =>
        (!type || j.type === type) &&
        (!text ||
          [j.reference, j.name, j.title, j.route, j.type, j.vehicle].some((x) => x?.toLocaleLowerCase("tr").includes(text)) ||
          (digits.length >= 3 && j.phone.replace(/\D/g, "").includes(digits))),
    );
  }, [jobs, type, query]);
  async function saveTransferDays(days: number) {
    setSavingDays(true);
    try {
      const s = await post<{ transferDays: number }>("/admin/service-reminders", { transferDays: days });
      setTransferDays(s.transferDays);
      feedback.ok(days ? `Online transfer ve tura eklenen ekstralarda ekibe ${reminderLabel(days)} ve iş günü sabahı bildirim gider.` : "Online transfer ve ekstralarda ekip bildirimi kapatıldı.");
    } catch (e) {
      feedback.error(e);
    } finally {
      setSavingDays(false);
    }
  }
  return (
    <>
      <p className="muted">
        Panelden açılan özel transfer, kiralık araç ve diğer işler, sitedeki online transferler ve tur
        rezervasyonlarına eklenen ekstralar. Referansa dokununca rezervasyon açılır; tahsilat, onay ve düzenleme oradan
        yapılır.
      </p>
      <div className="desk-toolbar">
        <button className="btn" onClick={() => setCreating(true)}>
          <Plus size={17} /> Yeni özel iş
        </button>
        <div className="status-filters" role="group" aria-label="Liste">
          {PERIODS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={"chip" + (period === id ? " active" : "")}
              aria-pressed={period === id}
              onClick={() => setPeriod(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {period !== "external" && (<>
        <label className="field">
          Tür
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Bütün işler</option>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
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
            placeholder="Müşteri, telefon, referans, güzergâh"
          />
        </label>
        </>)}
      </div>
      {period === "external" ? (
        <ExternalJobs key={externalVersion} onReservation={onReservation} />
      ) : jobs === null ? (
        <p className="muted">Yükleniyor…</p>
      ) : shown.length ? (
        <ServiceJobs
          jobs={shown}
          withDate
          showReminder
          onOpen={onReservation}
          title={period === "upcoming" ? "Yaklaşan işler" : "Geçmiş işler (son bir yıl)"}
        />
      ) : (
        <p className="admin-empty">
          {jobs.length
            ? "Aramaya uyan iş yok."
            : period === "upcoming"
              ? "Yaklaşan özel iş veya transfer yok. Yeni işi \"Yeni özel iş\" ile açın."
              : "Son bir yılda özel iş veya transfer yok."}
        </p>
      )}
      <section className="service-settings">
        <h3>
          <BellRing size={17} aria-hidden="true" /> Ekip bildirimi
        </h3>
        <p className="muted">
          Yönetim uygulamasını telefonuna kuran Sahip ve Operasyon hesaplarına işten önce anlık bildirim gider. Özel
          işte süre iş formunda seçilir (varsayılan 3 gün önce). Tura eklenen ekstralarda ve turla alınan transferde
          saat kayıtlı olmadığı için bildirim sabah 09:00'da gider. Ayrıca iş günü sabahı 07:00'de bir kez daha
          hatırlatılır; 08:00'den erken başlayan işte bu hatırlatma önceki akşam 20:00'de gider.
        </p>
        <label className="field">
          Online transfer ve ekstra bildirimi
          <select
            value={transferDays ?? 3}
            disabled={transferDays === null || savingDays}
            onChange={(e) => saveTransferDays(Number(e.target.value))}
          >
            {REMINDER_DAY_OPTIONS.map((d) => (
              <option key={d} value={d}>
                {reminderLabel(d)}
              </option>
            ))}
          </select>
        </label>
      </section>
      {creating && (
        <CustomJobDialog
          catalog={catalog}
          onClose={() => setCreating(false)}
          onDone={async () => {
            await load();
          }}
        />
      )}
    </>
  );
}
