import { useEffect, useState } from "react";
import {
  AlarmClock,
  CalendarDays,
  CarFront,
  LoaderCircle,
  Plus,
  QrCode,
  TriangleAlert,
  Users,
} from "lucide-react";
import { api } from "../../lib/api";
import { currency, dateLabel, type ServiceJob } from "../../lib/types";
import { PassengerList } from "./MobileApp";
import { TicketScanner } from "./TicketScanner";
import { SeatCourse } from "./SeatCourse";

type OverviewData = {
  today: string;
  todayDepartures: {
    id: string;
    tourName: string;
    startTime: string;
    pickup: string;
    guideName: string | null;
    booked: number;
    capacity: number;
    active: boolean;
  }[];
  // Bugünkü özel transfer, kiralık araç ve online transferler (seferi yok).
  todayServices: ServiceJob[];
  pending: {
    count: number;
    items: {
      reference: string;
      name: string;
      phone: string;
      tourName: string;
      date: string;
      seats: number;
      total: number;
      expiresAt: number;
    }[];
  };
  cancellationRequests: number;
  newRequests: number;
  week: { departures: number; booked: number; capacity: number };
  // Bugün/yarın yolcusu olup rehberi veya plakası atanmamış seferler.
  staffing?: { id: string; tourName: string; date: string; startTime: string; booked: number; missing: string[] }[];
};

const JOB_STATUS: Record<string, string> = {
  pending_agency: "Onay bekliyor",
  confirmed: "Onaylı",
  completed: "Tamamlandı",
  no_show: "Gelmedi",
};
const timeLeft = (at: number) => {
  const ms = at - Date.now();
  if (ms <= 0) return "süresi doldu";
  const h = Math.floor(ms / 3600000),
    m = Math.floor((ms % 3600000) / 60000);
  return h ? `${h} sa ${m} dk kaldı` : `${m} dk kaldı`;
};

// Yönetim ana ekranı: telefonda ilk bakışta günün işi.
export function Overview({
  go,
}: {
  go: (tab: string, options?: { status?: string; flag?: string; create?: boolean; ref?: string }) => void;
}) {
  const [data, setData] = useState<OverviewData | null>(null),
    [error, setError] = useState(""),
    [passengers, setPassengers] = useState(""),
    [scanning, setScanning] = useState(false);
  useEffect(() => {
    const load = () =>
      api<OverviewData>("/admin/overview")
        .then(setData)
        .catch((e) => setError(e.message));
    load();
    // Panel açık kaldıkça dakikada bir tazelenir.
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, []);
  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!data)
    return (
      <p className="muted">
        <LoaderCircle className="spin" size={16} /> Özet yükleniyor…
      </p>
    );
  // Seferler ve sefersiz işler tek listede saat sırasıyla; çok günlü işin sonraki günlerinde
  // saat yerine "Sürüyor" yazar.
  const jobs = data.todayServices || [],
    todayRows = [
      ...data.todayDepartures.map((d) => ({ at: d.startTime, departure: d, job: null })),
      ...jobs.map((j) => ({ at: j.date === data.today ? j.time : "00:00", departure: null, job: j })),
    ].sort((a, b) => a.at.localeCompare(b.at));
  const urgent = data.pending.items.filter((p) => p.expiresAt - Date.now() < 6 * 3600000).length;
  return (
    <div className="overview">
      <div className="overview-actions">
        <button className="btn" onClick={() => go("reservations", { create: true })}>
          <Plus size={16} /> Yeni rezervasyon
        </button>
        <button className="btn btn-outline" onClick={() => go("departures", { create: true })}>
          <CalendarDays size={16} /> Sefer aç
        </button>
        <button className="btn btn-outline" onClick={() => setScanning(true)}>
          <QrCode size={16} /> Bilet okut
        </button>
      </div>
      <div className="work-band" role="group" aria-label="Bekleyen iş">
        <button className={data.pending.count ? "attention" : ""} onClick={() => go("reservations", { status: "pending_agency" })}>
          <strong>{data.pending.count}</strong>
          <span>onay bekleyen</span>
          {urgent > 0 && <small>{urgent} tanesi 6 saatten az</small>}
        </button>
        <button className={data.cancellationRequests ? "attention" : ""} onClick={() => go("reservations", { flag: "cancel_request" })}>
          <strong>{data.cancellationRequests}</strong>
          <span>iptal talebi</span>
        </button>
        <button className={data.newRequests ? "attention" : ""} onClick={() => go("requests")}>
          <strong>{data.newRequests}</strong>
          <span>yeni talep</span>
        </button>
        <button onClick={() => go("departures")}>
          <strong>
            {data.week.booked}
            <em>/{data.week.capacity}</em>
          </strong>
          <span>7 günlük doluluk · {data.week.departures} sefer</span>
        </button>
      </div>

      {data.staffing?.length ? (
        <section className="overview-section staffing-alert" role="alert">
          <h2>
            <TriangleAlert size={18} /> Atama eksik · bugün ve yarın
          </h2>
          <ul className="overview-list">
            {data.staffing.map((x) => (
              <li key={x.id}>
                <button type="button" className="staffing-row" onClick={() => go("departures", { ref: x.id })}>
                  <time>
                    {x.date === data.today ? "Bugün" : "Yarın"} {x.startTime}
                  </time>
                  <span>
                    <strong>{x.tourName}</strong>
                    <small>
                      {x.booked} yolcu · {x.missing.join(" ve ")} atanmadı
                    </small>
                  </span>
                  <em>Ata</em>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="overview-section">
        <h2>Bugün kalkan seferler · {dateLabel(data.today)}</h2>
        {todayRows.length === 0 && <p className="muted">Bugün sefer yok.</p>}
        <ul className="overview-list departures-today">
          {todayRows.map(({ departure: d, job: j }) =>
            j ? (
              <li key={j.id} className="service-today">
                {j.date === data.today ? <time>{j.time || "—"}</time> : <time className="ongoing">Sürüyor</time>}
                <span>
                  <strong>
                    <CarFront size={15} aria-hidden="true" /> {j.type}
                    {j.title ? ` · ${j.title}` : ""}
                  </strong>
                  <small>
                    {[j.route, `${j.pax} kişi`, j.vehicle, j.name].filter(Boolean).join(" · ")}
                  </small>
                </span>
                <span className="course-cell">
                  <span className={"status-tag status-" + j.status}>{JOB_STATUS[j.status] || j.status}</span>
                  {Boolean(j.balanceDue) && <small>Kalan {currency(j.balanceDue || 0)}</small>}
                </span>
                <button className="btn btn-outline btn-small" onClick={() => go("reservations", { ref: j.reference })}>
                  Aç
                </button>
              </li>
            ) : d ? (
            <li key={d.id}>
              <time>{d.startTime}</time>
              <span>
                <strong>{d.tourName}</strong>
                <small>
                  {d.pickup} · Rehber: {d.guideName || "atanmadı"}
                </small>
              </span>
              <span className="course-cell">
                <SeatCourse sold={d.booked} total={d.capacity} />
                <b className={d.booked >= d.capacity ? "is-full" : ""}>
                  {d.booked >= d.capacity ? "Dolu" : `${d.booked}/${d.capacity}`}
                </b>
              </span>
              <button className="btn btn-outline btn-small" onClick={() => setPassengers(d.id)}>
                <Users size={15} /> Yolcular
              </button>
            </li>
            ) : null,
          )}
        </ul>
      </section>

      <section className="overview-section">
        <h2>Onay bekleyenler (süresi yaklaşan önce)</h2>
        {data.pending.items.length === 0 && <p className="muted">Onay bekleyen ön rezervasyon yok.</p>}
        <ul className="overview-list">
          {data.pending.items.map((p) => (
            <li key={p.reference}>
              <AlarmClock size={18} />
              <span>
                <strong>
                  {p.name} · {p.seats} kişi · {currency(p.total)}
                </strong>
                <small>
                  {p.reference} · {p.tourName} · {dateLabel(p.date)} · {timeLeft(p.expiresAt)}
                </small>
              </span>
              <a className="btn btn-outline btn-small" href={"tel:" + p.phone.replace(/[^\d+]/g, "")}>
                Ara
              </a>
              <button className="btn btn-small" onClick={() => go("reservations", { ref: p.reference })}>
                Aç
              </button>
            </li>
          ))}
        </ul>
        {data.pending.count > data.pending.items.length && (
          <button className="text-link" onClick={() => go("reservations", { status: "pending_agency" })}>
            Tümünü gör ({data.pending.count})
          </button>
        )}
      </section>
      {passengers && <PassengerList departureId={passengers} onClose={() => setPassengers("")} />}
      {scanning && <TicketScanner onClose={() => setScanning(false)} />}
    </div>
  );
}
