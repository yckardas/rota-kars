import { CarFront } from "lucide-react";
import { currency, dateLabel, reminderLabel, type ServiceJob } from "../../lib/types";
import { telHref } from "../../lib/phone";

export const SERVICE_STATUS: Record<string, string> = {
  pending_agency: "Onay bekliyor",
  confirmed: "Onaylı",
  completed: "Tamamlandı",
  no_show: "Gelmedi",
};
// "21 Aralık 09:00 → 24 Aralık 18:00" ya da aynı günde "09:00 → 18:00".
export const serviceWhen = (j: ServiceJob, withDate: boolean) => {
  const start = (withDate ? dateLabel(j.date) + " · " : "") + (j.time || (j.kind === "tour_transfer" ? "tur günü" : "saat girilmedi")),
    end = j.endDate && j.endDate !== j.date ? `${dateLabel(j.endDate)}${j.endTime ? " " + j.endTime : ""}` : j.endTime || "";
  return end ? `${start} → ${end}` : start;
};

// Tura eklenen ekstra ya da turla alınan transfer: ekip bildirimi bu işlere gitmez.
export const isTourAddon = (j: ServiceJob) => j.kind === "extra" || j.kind === "tour_transfer";

// Seferi olmayan işler (özel transfer, kiralık araç, diğer, online transfer) ve tura ekler: günlük operasyon
// ve sefer planında seferlerin altında ayrı tablo. onOpen verilirse referans rezervasyonu açar.
export function ServiceJobs({
  jobs,
  withDate = false,
  onOpen,
  title = "Transfer ve özel işler",
  showReminder = false,
}: {
  jobs: ServiceJob[];
  withDate?: boolean;
  // Özel işin ekip bildirimi zamanı (online transferde genel ayar yazılır).
  showReminder?: boolean;
  onOpen?: (reference: string) => void;
  title?: string;
}) {
  if (!jobs.length) return null;
  return (
    <section className="service-jobs" aria-label={title}>
      <h3>
        <CarFront size={17} aria-hidden="true" /> {title} <small>{jobs.length}</small>
      </h3>
      <div className="desk-table-wrap">
        <table className="desk-table">
          <thead>
            <tr>
              <th>İş / saat</th>
              <th>Güzergâh / araç</th>
              <th>Müşteri</th>
              <th>Durum</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id}>
                <td>
                  <strong>{j.type}</strong>
                  {j.title && ` · ${j.title}`}
                  <small>{serviceWhen(j, withDate)}</small>
                  {showReminder && !isTourAddon(j) && (
                    <small className="service-reminder">
                      Bildirim:{" "}
                      {j.reminderDays == null
                        ? "genel ayar"
                        : j.reminderDays === 0
                          ? "yok"
                          : reminderLabel(j.reminderDays)}
                    </small>
                  )}
                </td>
                <td>
                  {j.route || "—"}
                  <small>
                    {j.pax} kişi
                    {j.vehicle ? ` · ${j.vehicle}` : ""}
                  </small>
                </td>
                <td>
                  {j.name}
                  <small>
                    <a href={telHref(j.phone)}>{j.phone}</a>
                  </small>
                </td>
                <td>
                  <span className={"status-tag status-" + j.status}>{SERVICE_STATUS[j.status] || j.status}</span>
                  {j.checkedIn && <small>Bilet okutuldu</small>}
                  {Boolean(j.balanceDue) && <small>Kalan {currency(j.balanceDue || 0)}</small>}
                  {onOpen && (
                    <button type="button" className="text-link" onClick={() => onOpen(j.reference)}>
                      {j.reference}
                    </button>
                  )}
                  {!onOpen && <small>{j.reference}</small>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
