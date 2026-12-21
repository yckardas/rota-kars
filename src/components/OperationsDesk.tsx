import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import {
  Pencil,
  Plus,
  Check,
  Download,
  LoaderCircle,
  RefreshCw,
  CalendarDays,
  Ticket,
  Armchair,
  Mail,
  Users,
  QrCode,
  Phone,
  MessageCircle,
  UserX,
  UserMinus,
  UserPlus,
  Trash2,
  Send,
  MapPin,
  BadgePercent,
  FileSpreadsheet,
} from "lucide-react";
import { TicketScanner } from "./admin/TicketScanner";
import { BoardingBoard } from "./admin/BoardingBoard";
import { UetdsPanel } from "./admin/UetdsPanel";
import { PassengerIdFields, detailFrom, draftFrom, idProblem, type IdDraft } from "./admin/PassengerIdFields";
import { useFeedback } from "./admin/feedback";
import { SeatCourse } from "./admin/SeatCourse";
import { ClosedSeats } from "./admin/ClosedSeats";
import { bookingVehicle, groupSizes, groupedOrder, soldSeats, vehicleTag } from "./admin/vehicleGroup";
import { Modal } from "./Modal";
import { downloadCsv } from "../lib/csv";
import { telHref, waNumber } from "../lib/phone";
import { whatsappLink } from "../lib/whatsapp";
import { api, post } from "../lib/api";
import {
  currency,
  dateLabel,
  today,
  type Catalog,
  type Departure,
  type FleetVehicle,
  type Reservation,
  type ServiceJob,
  type Tour,
  DEFAULT_PICKUP,
} from "../lib/types";
import { SeatMap } from "./SeatMap";
import { PassengerList } from "./admin/MobileApp";
import { NewReservation } from "./admin/NewReservation";
import { CardRefunds } from "./admin/CardRefunds";
import { CancelDialog } from "./admin/CancelDialog";
import { RemovePassengersDialog } from "./admin/RemovePassengersDialog";
import { AddPassengersDialog } from "./admin/AddPassengersDialog";
import { CustomJobDialog } from "./admin/CustomJobDialog";
import { ExtrasDialog } from "./admin/ExtrasDialog";
import { DiscountDialog, DiscountList } from "./admin/DiscountDialog";
import { InvoiceCard } from "./admin/InvoiceCard";
import { roomsLabel } from "../lib/stay";
import { PaymentLink } from "./admin/PaymentLink";
import { DepartureCalendar } from "./admin/DepartureCalendar";
import { ServiceJobs } from "./admin/ServiceJobs";
import { isNativeApp } from "../lib/native";
import { countryName } from "../lib/countries";
import { sectorOdds, toSectors, type WheelSector } from "./PrizeWheel";
export type Campaign = {
  active: boolean;
  sectors: WheelSector[];
  // Sabit tutarlı kuponların geçerli olduğu en düşük tur bedeli (kuruş).
  amountMinTotal: number;
  validDays: number;
  minTotal: number;
  tourIds: string[];
  referralTrigger: "paid" | "completed";
  requireVerified: boolean;
};
const WEEKDAYS = [
  [1, "Pzt"],
  [2, "Sal"],
  [3, "Çar"],
  [4, "Per"],
  [5, "Cum"],
  [6, "Cmt"],
  [0, "Paz"],
] as const;
export function DepartureManager({
  catalog,
  startCreating = false,
  openId = "",
  onReservation,
}: {
  catalog: Catalog;
  startCreating?: boolean;
  // Özet'teki "Atama eksik" satırından gelince bu sefer düzenlemede açılır.
  openId?: string;
  // Özel iş / transfer çipinden ya da satırından rezervasyona geçiş.
  onReservation?: (reference: string) => void;
}) {
  const feedback = useFeedback();
  const [items, setItems] = useState<Departure[]>([]),
    // Seferi olmayan işler (özel transfer, kiralık araç, online transfer): bir yıl geri, bir yıl ileri.
    [services, setServices] = useState<ServiceJob[]>([]),
    [editing, setEditing] = useState<Departure | null | false>(startCreating ? null : false),
    [busy, setBusy] = useState(false),
    [tourFilter, setTourFilter] = useState(""),
    [passengers, setPassengers] = useState(""),
    [uetds, setUetds] = useState(""),
    // Telefonla satılan koltukları bu seferde kapatma (panelden rezervasyon).
    [closing, setClosing] = useState(""),
    [showPast, setShowPast] = useState(false),
    // Toplu Excel yolcu listesi penceresi (tarih aralığı seçimi).
    [exporting, setExporting] = useState(false),
    [view, setView] = useState<"calendar" | "list">("calendar"),
    // Talep tarihlerinin ön kayıt sayıları (tarihin 1. aracının id'si) ve tur eşikleri.
    [demandInfo, setDemandInfo] = useState<{ counts: Record<string, number>; thresholds: Record<string, number> }>({
      counts: {},
      thresholds: {},
    });
  async function load() {
    const shift = (days: number) => new Date(Date.parse(today() + "T12:00:00Z") + days * 86400000).toISOString().slice(0, 10);
    const [rows, interest, jobs] = await Promise.all([
      api<Departure[]>("/admin/departures" + (tourFilter ? "?tourId=" + tourFilter : "")),
      api<{ tours: { id: string; demand: { threshold: number }; dates: { id: string; count: number }[] }[] }>(
        "/admin/interest",
      ).catch(() => ({ tours: [] })),
      api<ServiceJob[]>(`/admin/services?from=${shift(-365)}&to=${shift(365)}`).catch(() => []),
    ]);
    setItems(rows);
    setServices(jobs);
    const counts: Record<string, number> = {},
      thresholds: Record<string, number> = {};
    for (const t of interest.tours) {
      thresholds[t.id] = t.demand?.threshold || 14;
      for (const x of t.dates || []) counts[x.id] = x.count;
    }
    setDemandInfo({ counts, thresholds });
  }
  const demandCount = (d: Departure) => demandInfo.counts[d.group_id || d.id] || 0,
    demandLabel = (d: Departure) =>
      `Talep · ${demandCount(d)}/${demandInfo.thresholds[d.tour_id] || 14} kişi`;
  // Talep tarihini satışa aç: tarihin tüm araçları satışa geçer, o tarihe kayıtlılara e-posta gider.
  async function openDate(d: Departure) {
    const n = demandCount(d);
    const ok = await feedback.confirm({
      title: `${dateLabel(d.date)} satışa açılsın mı?`,
      body: n
        ? `Bu tarihe kayıtlı ${n} kişiye rezervasyon bağlantısı e-postayla gider.`
        : "Bu tarihe henüz ön kayıt yok; tarih online satışa geçer.",
      confirmLabel: "Satışa aç",
    });
    if (!ok) return;
    try {
      const r = await post<{ notified: number }>(`/admin/departures/${encodeURIComponent(d.group_id || d.id)}/open-sales`, {});
      feedback.ok(`${dateLabel(d.date)} satışa açıldı; ${r.notified} kişiye haber verildi.`);
      setEditing(false);
      await load();
    } catch (e) {
      feedback.error(e);
    }
  }
  useEffect(() => {
    load().catch(feedback.error);
  }, [tourFilter]);
  // Derin bağlantı bir kez uygulanır; sonra filtre değişse de editör kendiliğinden açılmaz.
  const openedFromLink = useRef(false);
  useEffect(() => {
    if (!openId || openedFromLink.current) return;
    const target = items.find((d) => d.id === openId);
    if (target) {
      openedFromLink.current = true;
      setEditing(target);
      window.scrollTo({ top: 0 });
    }
  }, [openId, items]);
  async function remove(d: Departure) {
    const ok = await feedback.confirm({
      title: "Sefer silinsin mi?",
      body: `${dateLabel(d.date)} · ${d.start_time}. Rezervasyonu olan sefer silinmez; onu satışa kapatın.`,
      confirmLabel: "Seferi sil",
      danger: true,
    });
    if (!ok) return;
    try {
      await api("/admin/departures/" + encodeURIComponent(d.id), { method: "DELETE" });
      setEditing(false);
      feedback.ok("Sefer silindi.");
      await load();
    } catch (e) {
      feedback.error(e);
    }
  }
  // Dolan tarihe ek araç: ortak plan 1. araçtan gelir, plaka ve rehber yeni araçta seçilir.
  async function addVehicle(d: Departure) {
    const ok = await feedback.confirm({
      title: "Bu tarihe araç eklensin mi?",
      body: `${dateLabel(d.date)} · ${d.start_time}. Müşteri tarihi tek satır görür; online satışta önce mevcut araç dolar, sonra yeni araç açılır.`,
      confirmLabel: "Araç ekle",
    });
    if (!ok) return;
    try {
      const added = await post<Departure>(`/admin/departures/${encodeURIComponent(d.id)}/vehicles`, {});
      feedback.ok(`${added.vehicle_no}. araç eklendi; plakayı ve rehberi seçin.`);
      await load();
      setEditing(added);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      feedback.error(e);
    }
  }
  const sizes = groupSizes(items);
  const listed = groupedOrder(showPast ? items : items.filter((d) => d.date >= today()));
  // "Tur fiyatını kullan" seçiliyse fiyat gönderilmez (null): sefer panelden
  // düzenlenen tur fiyatını izler; değilse bu sefere özel fiyat kaydedilir.
  const priceOf = (f: FormData) =>
    f.get("followTour") === "on" ? null : Math.round(Number(f.get("price")) * 100);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    try {
      // Yeni seferde "tekrarlayan" seçildiyse tarih aralığına toplu sefer açılır.
      if (!editing && f.get("repeat") === "on") {
        const r = await post<{ created: number; skipped: number }>("/admin/departures/bulk", {
          tourId: f.get("tourId"),
          from: f.get("from"),
          to: f.get("to"),
          weekdays: f.getAll("weekdays").map(Number),
          startTime: f.get("startTime"),
          price: priceOf(f),
          pickup: f.get("pickup"),
          guideName: f.get("guideName"),
          guidePhone: f.get("guidePhone"),
          vehicleModel: f.get("vehicleModel"),
          passengerSeats: Number(f.get("passengerSeats")),
          vehicleId: f.get("vehicleId") || "",
          active: f.get("active") === "on",
        });
        setEditing(false);
        feedback.ok(
          `${r.created} sefer açıldı` + (r.skipped ? `; ${r.skipped} tarihte aynı saatte sefer zaten vardı, atlandı.` : "."),
        );
        await load();
        return;
      }
      // Talep tarihine kayıtlı kişiler tarih değişikliğini kendiliğinden öğrenmez.
      if (
        editing &&
        demandCount(editing) > 0 &&
        (f.get("date") !== editing.date || f.get("startTime") !== editing.start_time) &&
        !(await feedback.confirm({
          title: "Tarih değişsin mi?",
          body: `Bu tarihe kayıtlı ${demandCount(editing)} kişi var; tarih değişikliğini onlara siz bildirin.`,
          confirmLabel: "Kaydet",
        }))
      )
        return;
      await post("/admin/departures", {
        ...(editing ? { id: editing.id } : {}),
        salesMode: f.get("salesMode") ? f.get("salesMode") : null,
        tourId: f.get("tourId"),
        date: f.get("date"),
        startTime: f.get("startTime"),
        price: priceOf(f),
        pickup: f.get("pickup"),
        guideName: f.get("guideName"),
        guidePhone: f.get("guidePhone"),
        vehicleModel: f.get("vehicleModel"),
        passengerSeats: Number(f.get("passengerSeats")),
        vehicleId: f.get("vehicleId") || "",
        active: f.get("active") === "on",
      });
      setEditing(false);
      feedback.ok("Sefer kaydedildi.");
      await load();
    } catch (e) {
      feedback.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p className="muted">
        Aynı turun farklı günlerine farklı araç, fiyat ve rehber atayın.
        Ayrılmış koltuğu olan seferin tarih/fiyat/araç planı değiştirilemez;
        rezervasyonu başka sefere taşıyın.
      </p>
      <div className="desk-toolbar">
        <button className="btn" onClick={() => setEditing(null)}>
          <Plus size={17} />
          Sefer oluştur
        </button>
        <label className="field">
          Tur filtresi
          <select
            value={tourFilter}
            onChange={(e) => setTourFilter(e.target.value)}
          >
            <option value="">Bütün turlar</option>
            {catalog.tours.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <div className="status-filters" role="group" aria-label="Görünüm">
          {(
            [
              ["calendar", "Takvim"],
              ["list", "Liste"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" className={"chip" + (view === id ? " active" : "")} aria-pressed={view === id} onClick={() => setView(id)}>
              {label}
            </button>
          ))}
        </div>
        {view === "list" && (
          <label className="checkbox-label">
            <input type="checkbox" checked={showPast} onChange={(e) => setShowPast(e.target.checked)} />
            <span>Geçmiş seferleri de göster</span>
          </label>
        )}
        {!isNativeApp() && (
          <div className="desk-toolbar-actions">
            <button className="btn btn-outline" onClick={() => setExporting(true)}>
              <FileSpreadsheet size={16} />
              Yolcu listeleri (Excel)
            </button>
          </div>
        )}
      </div>
      {exporting && (
        <PassengerExport
          catalog={catalog}
          initialTourId={tourFilter}
          onClose={() => setExporting(false)}
        />
      )}
      {editing !== false && (
        <DepartureEditor
          key={editing?.id || "new"}
          catalog={catalog}
          departure={editing}
          save={save}
          busy={busy}
          cancel={() => setEditing(false)}
          remove={editing ? () => remove(editing) : undefined}
          closeSeats={editing && editing.date >= today() && !editing.demand ? () => setClosing(editing.id) : undefined}
          addVehicle={editing && editing.date >= today() ? () => addVehicle(editing) : undefined}
          tag={editing ? vehicleTag(editing, sizes) : ""}
          onSeatsSaved={() => load().catch(feedback.error)}
          openDate={editing && editing.demand && editing.date >= today() ? () => openDate(editing) : undefined}
          demandNote={editing && editing.demand ? demandLabel(editing) : ""}
        />
      )}
      {closing && (
        <NewReservation
          catalog={catalog}
          initialDepartureId={closing}
          onClose={() => setClosing("")}
          onCreated={() => load().catch(feedback.error)}
        />
      )}
      {passengers && (
        <PassengerList departureId={passengers} onClose={() => setPassengers("")} />
      )}
      {uetds && <UetdsPanel departureId={uetds} onClose={() => setUetds("")} />}
      {view === "calendar" && (
        <DepartureCalendar
          items={items}
          services={tourFilter ? [] : services}
          onService={onReservation}
          catalog={catalog}
          onPick={(d) => {
            setEditing(d);
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        />
      )}
      {/* Seferi olmayan işler uzun sefer listesinin altında kaybolmasın diye üstte. */}
      {view === "list" && !tourFilter && (
        <ServiceJobs
          jobs={services.filter((j) => showPast || (j.endDate || j.date) >= today())}
          withDate
          onOpen={onReservation}
        />
      )}
      <div className="desk-table-wrap" hidden={view !== "list"}>
        <table className="desk-table">
          <thead>
            <tr>
              <th>Tur / tarih</th>
              <th>Araç / kontenjan</th>
              <th>Fiyat</th>
              <th>Buluşma / rehber</th>
              <th>Durum</th>
              <th>İşlem</th>
            </tr>
          </thead>
          <tbody>
            {listed.map((d) => (
              <tr key={d.id}>
                <td>
                  <strong>
                    {catalog.tours.find((t) => t.id === d.tour_id)?.name}
                  </strong>
                  <small>
                    {dateLabel(d.date)} · {d.start_time}
                    {vehicleTag(d, sizes) && <strong className="vehicle-tag"> · {vehicleTag(d, sizes)}</strong>}
                  </small>
                </td>
                <td>
                  {d.vehicle?.unit
                    ? `${d.vehicle.unit.name} · ${d.vehicle.unit.plate}`
                    : `${d.vehicle?.passengerSeats}+1 · ${d.vehicle?.name}`}
                  <SeatCourse sold={soldSeats(d)} total={d.vehicle?.sellableSeats || 0} size="sm" />
                  <small>
                    {d.available} / {d.vehicle?.sellableSeats} koltuk boş
                    {d.closed ? ` · ${d.closed} satışa kapalı` : ""}
                  </small>
                </td>
                <td>
                  {currency(d.price)}
                  <small>{d.custom_price == null ? "Tur fiyatı" : "Özel fiyat"}</small>
                </td>
                <td>
                  {d.pickup}
                  <small>{d.guide_name || "Rehber atanmadı"}</small>
                </td>
                <td>
                  <span
                    className={
                      "operation-status " + (d.active ? "open" : "closed")
                    }
                  >
                    {d.active ? "Açık" : "Kapalı"}
                  </span>
                  {d.demand && <small className="demand-tag">{demandLabel(d)}</small>}
                </td>
                <td>
                  <button
                    className="text-link"
                    onClick={() => {
                      setEditing(d);
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                  >
                    Düzenle
                  </button>
                  {d.demand && d.date >= today() && (d.vehicle_no || 1) === 1 && (
                    <button className="text-link" onClick={() => openDate(d)}>
                      <Check size={14} />
                      Satışa aç
                    </button>
                  )}
                  {d.date >= today() && !d.demand && (
                    <button className="text-link" onClick={() => setClosing(d.id)}>
                      <Armchair size={14} />
                      Rezervasyon ekle
                    </button>
                  )}
                  {d.date >= today() && (
                    <button className="text-link" onClick={() => addVehicle(d)}>
                      <Plus size={14} />
                      Araç ekle
                    </button>
                  )}
                  <button className="text-link" onClick={() => setPassengers(d.id)}>
                    <Users size={14} />
                    Yolcu listesi
                  </button>
                  {!isNativeApp() && (
                    <a
                      className="text-link"
                      href={"/api/admin/departures/" + d.id + "/passengers.xlsx"}
                    >
                      <FileSpreadsheet size={14} />
                      Excel
                    </a>
                  )}
                  {!isNativeApp() && (
                    <a
                      className="text-link"
                      href={"/api/admin/departures/" + d.id + "/passengers.csv"}
                    >
                      <Download size={14} />
                      CSV
                    </a>
                  )}
                  <button className="text-link" onClick={() => setUetds(d.id)}>
                    <Send size={14} />
                    U-ETDS
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!listed.length && <p className="admin-empty">Gösterilecek sefer yok.</p>}
      </div>
    </>
  );
}
// Süren ve gelecek seferlerin yolcu listeleri tek Excel dosyasında: "Seferler" özeti,
// "Tüm yolcular" ve her sefer için ayrı sayfa. Bitiş boşsa bugünden sonraki bütün seferler.
function PassengerExport({
  catalog,
  initialTourId,
  onClose,
}: {
  catalog: Catalog;
  initialTourId: string;
  onClose: () => void;
}) {
  const [from, setFrom] = useState(today()),
    [to, setTo] = useState(""),
    [tourId, setTourId] = useState(initialTourId);
  const shift = (days: number) =>
    new Date(Date.parse(today() + "T12:00:00Z") + days * 86400000).toISOString().slice(0, 10);
  const params = new URLSearchParams();
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  if (tourId) params.set("tourId", tourId);
  const invalid = Boolean(from && to && from > to);
  return (
    <Modal title="Yolcu listeleri (Excel)" onClose={onClose}>
      <div className="admin-editor cancel-dialog passenger-export">
        <p className="muted">
          Seçilen aralıktaki seferlerin yolcuları tek dosyada iner: seferler özeti, bütün yolcular ve her
          sefer için ayrı sayfa. Kimlik numarası gibi kişisel veriler içerir; indirme denetim kaydına yazılır.
        </p>
        <div className="status-filters" role="group" aria-label="Hazır aralıklar">
          {(
            [
              ["Bugün ve sonrası", today(), ""],
              ["Bugün", today(), today()],
              ["7 gün", today(), shift(6)],
              ["30 gün", today(), shift(29)],
            ] as const
          ).map(([label, f, t]) => (
            <button
              key={label}
              type="button"
              className={"chip" + (from === f && to === t ? " active" : "")}
              aria-pressed={from === f && to === t}
              onClick={() => {
                setFrom(f);
                setTo(t);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="desk-toolbar">
          <label className="field">
            Başlangıç
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            Bitiş (boşsa bütün gelecek seferler)
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label className="field">
            Tur
            <select value={tourId} onChange={(e) => setTourId(e.target.value)}>
              <option value="">Bütün turlar</option>
              {catalog.tours.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="desk-toolbar-actions">
          {invalid ? (
            <span className="muted">Başlangıç tarihi bitişten sonra olamaz.</span>
          ) : (
            <a
              className="btn"
              href={"/api/admin/passengers.xlsx?" + params.toString()}
              onClick={() => setTimeout(onClose, 300)}
            >
              <Download size={16} />
              Excel indir
            </a>
          )}
          <button type="button" className="text-link" onClick={onClose}>
            Vazgeç
          </button>
        </div>
      </div>
    </Modal>
  );
}
function DepartureEditor({
  catalog,
  departure: d,
  save,
  busy,
  cancel,
  remove,
  closeSeats,
  addVehicle,
  tag = "",
  onSeatsSaved,
  openDate,
  demandNote = "",
}: {
  catalog: Catalog;
  departure: Departure | null;
  save: (e: FormEvent<HTMLFormElement>) => void;
  busy: boolean;
  cancel: () => void;
  remove?: () => void;
  closeSeats?: () => void;
  addVehicle?: () => void;
  // "2. araç" gibi; tek araçlı seferde boş.
  tag?: string;
  onSeatsSaved?: () => void;
  // Talep tarihinde: "Satışa aç" ve "Talep · 3/14 kişi" notu.
  openDate?: () => void;
  demandNote?: string;
}) {
  // Yeni sefer, turun "Tur ve araç planı"ndaki araçla açılır; listenin ilk sınıfıyla
  // (4 kişilik binek) değil. Plan yoksa ilk sınıfa düşülür.
  const planOf = (id: string) => {
    const v = catalog.tours.find((t) => t.id === id)?.vehicle,
      known = catalog.vehicleModels.find((x) => x.id === v?.modelId);
    return known && v
      ? { model: known.id, capacity: v.passengerSeats }
      : { model: catalog.vehicleModels[0].id, capacity: catalog.vehicleModels[0].seats };
  };
  const initial = planOf(d?.tour_id || catalog.tours[0].id);
  const [model, setModel] = useState(d?.vehicle?.modelId || initial.model),
    [capacity, setCapacity] = useState(d?.vehicle?.passengerSeats || initial.capacity),
    m = catalog.vehicleModels.find((v) => v.id === model)!,
    [repeat, setRepeat] = useState(false),
    [fleet, setFleet] = useState<FleetVehicle[]>([]),
    [unitId, setUnitId] = useState(d?.vehicle_id || ""),
    [tourId, setTourId] = useState(d?.tour_id || catalog.tours[0].id),
    [followTour, setFollowTour] = useState(d ? d.custom_price == null : true),
    tourPrice = catalog.tours.find((t) => t.id === tourId)?.price || 0;
  useEffect(() => {
    api<FleetVehicle[]>("/admin/vehicles")
      .then(setFleet)
      .catch(() => setFleet([]));
  }, []);
  // Filodan araç seçilince sınıf ve kapasite o araca kilitlenir.
  function pickUnit(id: string) {
    setUnitId(id);
    const unit = fleet.find((v) => v.id === id);
    if (unit) {
      setModel(unit.vehicleModel);
      setCapacity(unit.passengerSeats);
    }
  }
  return (
    <form className="admin-editor departure-editor" onSubmit={save}>
      <h2>{d ? "Seferi düzenle" + (tag ? " · " + tag : "") : "Yeni sefer"}</h2>
      {tag && (
        <p className="info-note group-note">
          Bu tarihte birden fazla araç var. Tarih, saat, fiyat ve buluşma noktası gruptaki bütün araçlara uygulanır;
          araç, plaka, rehber ve satış durumu bu araca özeldir.
        </p>
      )}
      <div className="form-grid">
        <label className="field">
          Tur
          <select
            name="tourId"
            value={tourId}
            onChange={(e) => {
              setTourId(e.target.value);
              // Yeni seferde tur değişince araç da o turun planına geçer (filodan araç seçilmediyse).
              if (!d && !unitId) {
                const plan = planOf(e.target.value);
                setModel(plan.model);
                setCapacity(plan.capacity);
              }
            }}
          >
            {catalog.tours.map((t) => (
              <option
                key={t.id}
                value={t.id}
                disabled={Boolean(d && t.id !== d.tour_id)}
              >
                {t.name}
              </option>
            ))}
          </select>
        </label>
        {!d && (
          <label className="checkbox-label departure-repeat">
            <input type="checkbox" name="repeat" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} />
            <span>Tekrarlayan sefer (tarih aralığına toplu aç)</span>
          </label>
        )}
        {repeat && !d ? (
          <>
            <label className="field">
              Başlangıç
              <input name="from" type="date" defaultValue={today()} min={today()} required />
            </label>
            <label className="field">
              Bitiş
              <input name="to" type="date" required min={today()} />
            </label>
            <fieldset className="choice-row weekday-picker">
              <legend>Günler</legend>
              {WEEKDAYS.map(([n, label]) => (
                <label key={n} className="checkbox-label">
                  <input type="checkbox" name="weekdays" value={n} defaultChecked />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
          </>
        ) : (
          <label className="field">
            Sefer tarihi
            <input
              name="date"
              type="date"
              defaultValue={d?.date || today()}
              required
            />
          </label>
        )}
        <label className="field">
          Hareket saati
          <input
            name="startTime"
            type="time"
            defaultValue={d?.start_time || "08:30"}
            required
          />
        </label>
        <label className="checkbox-label departure-follow-price">
          <input
            type="checkbox"
            name="followTour"
            checked={followTour}
            onChange={(e) => setFollowTour(e.target.checked)}
          />
          <span>
            Tur fiyatını kullan ({currency(tourPrice)})
            <small>Turun fiyatı panelden değişince bu sefer de güncellenir.</small>
          </span>
        </label>
        {!followTour && (
          <label className="field">
            Bu sefere özel kişi başı fiyat (TL)
            <input
              name="price"
              type="number"
              step="0.01"
              min="0.01"
              defaultValue={(d?.custom_price || d?.price || tourPrice) / 100}
              required
            />
          </label>
        )}
        <label className="field">
          Araç
          <select
            name="vehicleId"
            value={unitId}
            onChange={(e) => pickUnit(e.target.value)}
          >
            <option value="">Henüz atanmadı (yalnız sınıf seç)</option>
            {fleet.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} {v.passengerSeats}+1 · {v.year} · {v.plate}
                {v.note ? " · " + v.note : ""}
              </option>
            ))}
          </select>
          <small>
            Aynı araç aynı gün tek sefere atanabilir.
          </small>
        </label>
        <label className="field">
          Araç sınıfı
          {/* Kilitli (disabled) alan gönderilmez; sınıf gizli alandan gider. */}
          {unitId && <input type="hidden" name="vehicleModel" value={model} />}
          <select
            name={unitId ? undefined : "vehicleModel"}
            value={model}
            disabled={Boolean(unitId)}
            onChange={(e) => {
              setModel(e.target.value);
              setCapacity(
                catalog.vehicleModels.find((v) => v.id === e.target.value)!
                  .seats,
              );
            }}
          >
            {catalog.vehicleModels.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Rehber dahil yolcu kapasitesi
          <input
            name="passengerSeats"
            type="number"
            min={m.min}
            max={m.max}
            value={capacity}
            readOnly={Boolean(unitId)}
            onChange={(e) => setCapacity(Number(e.target.value))}
            required
          />
          <small>{capacity - 1} misafir koltuğu</small>
        </label>
        <label className="field">
          Buluşma noktası
          <input
            name="pickup"
            defaultValue={d?.pickup || DEFAULT_PICKUP}
            minLength={2}
            maxLength={100}
            required
          />
        </label>
        <label className="field">
          Rehber adı
          <input
            name="guideName"
            defaultValue={d?.guide_name || ""}
            maxLength={100}
          />
        </label>
        <label className="field">
          Rehber telefonu
          <input
            name="guidePhone"
            defaultValue={d?.guide_phone || ""}
            type="tel"
          />
        </label>
      </div>
      <label className="checkbox-label">
        <input
          type="checkbox"
          name="active"
          defaultChecked={d ? Boolean(d.active) : true}
        />
        <span>Sefer rezervasyona açık</span>
      </label>
      <label className="field">
        Satış
        <select name="salesMode" defaultValue={d?.sales_mode || ""}>
          <option value="">
            Turun ayarı (şu an: {catalog.tours.find((t) => t.id === tourId)?.mode === "demand" ? "talep toplama" : "online satış"})
          </option>
          <option value="online">Online satış</option>
          <option value="demand">Talep toplama (koltuk satılmaz, ücretsiz ön kayıt)</option>
        </select>
        <small className="muted">
          {tag
            ? "Satış modu bu tarihin tüm araçlarında ortaktır."
            : "Talep toplayan tarih sitede \"ön kayıt\" olarak görünür; eşik dolunca \"Satışa aç\" deyin."}
          {demandNote ? " " + demandNote + "." : ""}
        </small>
      </label>
      {d && d.date >= today() && <ClosedSeats key={d.id} departure={d} onSaved={() => onSeatsSaved?.()} />}
      <div className="button-row">
        <button className="btn" disabled={busy}>
          {busy ? (
            <LoaderCircle className="spin" size={16} />
          ) : (
            <Check size={16} />
          )}
          Seferi kaydet
        </button>
        <button className="text-link" type="button" onClick={cancel}>
          Vazgeç
        </button>
        {closeSeats && (
          <button className="btn btn-outline" type="button" onClick={closeSeats}>
            <Armchair size={16} /> Bu sefere rezervasyon ekle
          </button>
        )}
        {openDate && (
          <button className="btn btn-outline" type="button" onClick={openDate}>
            <Check size={16} /> Satışa aç
          </button>
        )}
        {addVehicle && (
          <button className="btn btn-outline" type="button" onClick={addVehicle}>
            <Plus size={16} /> Araç ekle
          </button>
        )}
        {remove && (
          <button className="text-link danger-text push-right" type="button" onClick={remove}>
            <Trash2 size={15} /> Seferi sil
          </button>
        )}
      </div>
    </form>
  );
}
const statusLabels: Record<string, string> = {
  pending_agency: "Onay bekliyor",
  confirmed: "Onaylı",
  completed: "Tamamlandı",
  cancelled: "İptal",
  expired: "Süresi doldu",
  no_show: "Gelmedi",
};
// Durum ve hızlı filtreler tek sırada: "flag:" ile başlayanlar sunucuda ayrı süzülür.
const STATUS_FILTERS = [
  ["", "Tümü"],
  ["pending_agency", "Onay bekleyen"],
  ["flag:cancel_request", "İptal talebi"],
  ["flag:balance", "Bakiyesi kalan"],
  ["flag:transfer", "Online transfer"],
  ["flag:custom", "Özel iş"],
  ["flag:invoice", "Fatura sorunlu"],
  ["confirmed", "Onaylı"],
  ["completed", "Tamamlandı"],
  ["no_show", "Gelmedi"],
  ["cancelled", "İptal"],
] as const;
const PAGE = 50;
const MODE_LABELS = { on_tour: "Araçta / elden", deposit: "Kapora", full: "Tam ödeme" } as const;
const RES_FILTERS = "rota-reservation-filters";
const AUDIT_LABELS: Record<string, string> = {
  created: "Kayıt oluşturuldu",
  confirmed: "Acente onayı verildi",
  payment: "Tahsilat kaydedildi",
  refund: "İade kaydedildi",
  cancellation_requested: "Müşteri iptal talep etti",
  cancellation_dismissed: "İptal talebi geri alındı",
  cancelled: "İptal edildi",
  moved: "Tarih/koltuk değiştirildi",
  passengers_updated: "Yolcu adları güncellendi",
  pickup_updated: "Alınış yeri güncellendi",
  passengers_removed: "Yolcu çıkarıldı",
  passengers_added: "Yolcu eklendi",
  completed: "Tur tamamlandı",
  checked_in: "Bilet okutuldu (bindi)",
  boarding_updated: "Biniş güncellendi",
  check_in_undone: "Biniş geri alındı",
  no_show: "Gelmedi olarak işaretlendi",
  payment_link_sent: "Kartla ödeme bağlantısı e-postayla gönderildi",
  extra_added: "Ekstra eklendi",
  extra_updated: "Ekstra güncellendi",
  extra_removed: "Ekstra silindi",
  manual_discount_added: "İndirim uygulandı",
  manual_discount_removed: "İndirim geri alındı",
  custom_job_updated: "Özel iş güncellendi",
};
// Kupon özeti: "%10 · Şans çarkı" / "150 ₺ · Arkadaş daveti".
const couponLabel = (r: Reservation) => {
  const c = r.coupon,
    value = c
      ? c.kind === "amount"
        ? currency(c.amount)
        : "%" + c.percent
      : r.discount_percent
        ? "%" + r.discount_percent
        : "";
  const source = c?.source === "wheel" ? "Şans çarkı" : c?.source?.startsWith("referral") ? "Arkadaş daveti" : c ? "Üyelik kuponu" : "";
  return [value, source].filter(Boolean).join(" · ");
};
// Tahsilat / iade yöntemi adı (kayıtlar ve geçmiş).
const methodLabel = (m: string) =>
  m === "cash"
    ? "Nakit"
    : m === "bank_transfer"
      ? "Havale / EFT"
      : m === "pos"
        ? "Kredi kartı (POS)"
        : m.startsWith("online:")
          ? "Online kart (Vakıfbank)"
          : m;
// Tahsilat satırında acentenin yazdığı not; eski kayıtlarda girilen dekont referansı.
// Panelin kendi ürettiği iç referans (PANEL-…) gösterilmez.
const receiptText = (p: { note?: string; external_reference: string }) =>
  p.note || (p.external_reference.startsWith("PANEL-") ? "" : p.external_reference);
// CSV'de tur kaydının ek hizmetleri (Not sütununda): ad ve tutar, iade edilmez işaretiyle.
const extrasSummary = (r: Reservation) =>
  (r.extras || []).length
    ? "Ek hizmetler: " +
      (r.extras || [])
        .map(
          (e) =>
            `${e.label} ${(e.amount / 100).toFixed(2)}${e.nonRefundable ? " (iade edilmez)" : ""}`,
        )
        .join(" · ")
    : "";
// CSV'de manuel indirimler (Not sütununda): tutar ve açıklama (acentenin iç dosyası).
const discountSummary = (r: Reservation) =>
  (r.manual_discounts || []).length
    ? "İndirim: " +
      (r.manual_discounts || []).map((x) => `-${(x.amount / 100).toFixed(2)} (${x.reason})`).join(" · ")
    : "";
// Online transfer satırı (CSV): bacaklar ve adres.
const transferSummary = (r: Reservation) =>
  [
    ...(r.transfer_booking?.legs || []).map(
      (l) => `${l.type === "arrival" ? "Geliş" : "Dönüş"} ${l.date} ${l.time}${l.flight ? " " + l.flight : ""}`,
    ),
    `${r.transfer_booking?.bags || 0} bagaj`,
    r.transfer_booking?.address || "",
  ].join(" / ");
const stamp = (ms?: number) =>
  ms
    ? new Date(ms).toLocaleString("tr-TR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
    : "";
export function ReservationManager({
  catalog,
  initialStatus = "",
  initialFlag = "",
  openRef = "",
  canCreate = true,
  startCreating = false,
}: {
  catalog: Catalog;
  initialStatus?: string;
  initialFlag?: string;
  openRef?: string;
  canCreate?: boolean;
  startCreating?: boolean;
}) {
  const feedback = useFeedback();
  // Üstteki "Yenile" sekmeyi yeniden kurar; filtreler bu sekme boyunca korunur.
  // Özet'ten/aramadan belirli bir filtreyle gelinirse o filtre geçerlidir.
  const linked = Boolean(initialStatus || initialFlag || openRef);
  const kept = (() => {
    if (linked) return null;
    try {
      const v = JSON.parse(sessionStorage.getItem(RES_FILTERS) || "null");
      return v && typeof v === "object" ? (v as { from?: string; to?: string; filter?: string; query?: string }) : null;
    } catch {
      return null;
    }
  })();
  const [rows, setRows] = useState<Reservation[]>([]),
    [loading, setLoading] = useState(true),
    [selected, setSelected] = useState(openRef.toUpperCase()),
    [busy, setBusy] = useState(false),
    // Tur tarihi aralığı (iki uç dahil); boşsa tüm tarihler.
    [from, setFrom] = useState(kept?.from || ""),
    [to, setTo] = useState(kept?.to || ""),
    [filter, setFilter] = useState(initialFlag ? "flag:" + initialFlag : initialStatus || kept?.filter || ""),
    [search, setSearch] = useState(openRef || kept?.query || ""),
    [query, setQuery] = useState(openRef || kept?.query || ""),
    [shown, setShown] = useState(PAGE),
    [creating, setCreating] = useState(startCreating),
    [creatingJob, setCreatingJob] = useState(false);
  // Arama yazarken her tuşta değil, kısa bir duraksamadan sonra sorgulanır.
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  async function load() {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (filter.startsWith("flag:")) params.set("flag", filter.slice(5));
    else if (filter) params.set("status", filter);
    if (query) params.set("q", query);
    try {
      setRows(await api<Reservation[]>("/admin/reservations" + (params.size ? "?" + params : "")));
    } catch (e) {
      feedback.error(e);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    setShown(PAGE);
    load();
    try {
      sessionStorage.setItem(RES_FILTERS, JSON.stringify({ from, to, filter, query }));
    } catch {}
  }, [from, to, filter, query]);
  async function action(ref: string, path: string, body: unknown = {}, done = "Kaydedildi.") {
    setBusy(true);
    try {
      await post("/admin/reservations/" + ref + "/" + path, body);
      await load();
      feedback.ok(done);
      return true;
    } catch (e) {
      feedback.error(e);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const tourName = (id: string) => catalog.tours.find((t) => t.id === id)?.name || id;
  const serviceName = (r: Reservation) =>
    r.kind === "transfer" ? r.tourName || "Online transfer" : r.kind === "custom" ? r.tourName || "Özel iş" : tourName(r.tourId);
  // "Tümü"nde iptal ve süresi dolan kayıtlar en sona iner (kendi içinde en yeni üstte kalır).
  // Online transfer listesi gün görünümü gibi: alınış tarihi ve saatine göre.
  const ordered =
    filter === "flag:transfer" || filter === "flag:custom"
      ? [...rows].sort((a, b) => (a.date + (a.start_time || "")).localeCompare(b.date + (b.start_time || "")))
      : filter
    ? rows
    : [...rows].sort(
        (a, b) => Number(["cancelled", "expired"].includes(a.status)) - Number(["cancelled", "expired"].includes(b.status)),
      );
  function exportCsv() {
    downloadCsv("rezervasyonlar-" + today() + ".csv", [
      [
        "Referans",
        "Durum",
        "Tur",
        "Tarih",
        "Saat",
        "Araç",
        "Koltuk",
        "Müşteri",
        "Telefon",
        "E-posta",
        "Yolcular",
        "Toplam",
        "Net tahsilat",
        "Kalan",
        "Not",
        "Alınış yeri",
        "Çocuk",
        "Müşteri notu",
      ],
      ...rows.map((r) => [
        r.reference,
        statusLabels[r.status] || r.status,
        serviceName(r),
        r.date,
        r.start_time,
        bookingVehicle(r),
        r.kind === "transfer" || r.kind === "custom" ? `${r.pax} kişi` : r.seats.join(" "),
        r.name,
        r.phone,
        r.email,
        r.passengers.join("; "),
        (r.total / 100).toFixed(2),
        ((r.net_paid || 0) / 100).toFixed(2),
        ((r.balance_due || 0) / 100).toFixed(2),
        [
          r.notes,
          r.kind === "transfer" ? transferSummary(r) : "",
          extrasSummary(r),
          discountSummary(r),
        ]
          .filter(Boolean)
          .join(" · "),
        r.pickup_address || "",
        childrenText(r.children),
        r.customer_note || "",
      ]),
    ]);
  }
  const booking = rows.find((r) => r.reference === selected);
  return (
    <>
      <div className="desk-toolbar">
        {canCreate && (
          <button className="btn" onClick={() => setCreating(true)}>
            <Plus size={16} />
            Yeni rezervasyon
          </button>
        )}
        {canCreate && (
          <button className="btn btn-outline" onClick={() => setCreatingJob(true)}>
            <Plus size={16} />
            Yeni özel iş
          </button>
        )}
        <label className="field reservation-search">
          Ara
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Referans, ad, telefon veya e-posta"
            maxLength={80}
          />
        </label>
        <label className="field">
          Tur tarihi · başlangıç
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field">
          Bitiş
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </label>
        <div className="desk-toolbar-actions">
          <button
            className="text-link"
            onClick={() => {
              const start = today(),
                d = new Date(start + "T12:00:00Z");
              d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7));
              setFrom(start);
              setTo(d.toISOString().slice(0, 10));
            }}
          >
            Bu hafta
          </button>
          {(from || to) && (
            <button
              className="text-link"
              onClick={() => {
                setFrom("");
                setTo("");
              }}
            >
              Tarihi temizle
            </button>
          )}
          {!isNativeApp() && rows.length > 0 && (
            <button className="text-link" onClick={exportCsv}>
              <Download size={15} />
              CSV
            </button>
          )}
        </div>
        <div className="status-filters" role="group" aria-label="Duruma göre filtre">
          {STATUS_FILTERS.map(([id, label]) => (
            <button
              key={id || "all"}
              type="button"
              className={"chip" + (filter === id ? " active" : "")}
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="desk-table-wrap">
        <table className="desk-table">
          <thead>
            <tr>
              <th>Referans / yolcu</th>
              <th>Tur / koltuk</th>
              <th>Bedel / tahsilat</th>
              <th>Durum</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {ordered.slice(0, shown).map((r) => {
              const wa = waNumber(r.phone);
              const inactive = ["cancelled", "expired"].includes(r.status);
              return (
                <tr key={r.reference} className={"clickable-row" + (inactive ? " row-inactive" : "")} onClick={() => setSelected(r.reference)}>
                  <td>
                    <strong>{r.reference}</strong>
                    <small>
                      {r.name} ·{" "}
                      <a href={telHref(r.phone)} onClick={(e) => e.stopPropagation()}>
                        {r.phone}
                      </a>
                      {wa && (
                        <>
                          {" · "}
                          <a
                            href={"https://wa.me/" + wa}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                          >
                            WhatsApp
                          </a>
                        </>
                      )}
                    </small>
                    {/* Tek yolcu iletişim kişisiyle aynıysa tekrar yazılmaz. */}
                    {!(r.passengers.length === 1 && r.passengers[0].trim().toLocaleLowerCase("tr") === r.name.trim().toLocaleLowerCase("tr")) && (
                      <small>{r.passengers.join(", ")}</small>
                    )}
                    {r.notes && <small className="row-note">Not: {r.notes}</small>}
                    <TripInfoNotes booking={r} as="small" />
                    {r.transfer && r.kind !== "transfer" && (
                      <small className="row-note">
                        Transfer: {r.transfer.pointLabel}
                        {r.transfer.destinationLabel
                          ? ` ↔ ${r.transfer.destinationLabel}`
                          : ""}{" "}
                        · {r.transfer.directionLabel}
                        {r.transfer.info ? ` · ${r.transfer.info}` : ""}
                      </small>
                    )}
                  </td>
                  {r.kind === "transfer" ? (
                    <td>
                      {serviceName(r)}
                      {r.transfer_booking?.legs.map((l) => (
                        <small key={l.type}>
                          {l.type === "arrival" ? "Geliş" : "Dönüş"}: {dateLabel(l.date)} · {l.time}
                          {l.flight ? ` · ${l.flight}` : ""}
                        </small>
                      ))}
                      <small>
                        {r.pax} kişi · {r.transfer_booking?.bags || 0} bagaj · {r.transfer_booking?.address}
                      </small>
                    </td>
                  ) : r.kind === "custom" ? (
                    <td>
                      {serviceName(r)}
                      <small>
                        {dateLabel(r.date)} · {r.start_time}
                        {r.custom_job?.endDate ? ` → ${dateLabel(r.custom_job.endDate)}` : ""}
                        {r.custom_job?.endTime ? ` ${r.custom_job.endTime}` : ""}
                      </small>
                      <small>
                        {r.pax} kişi · {r.custom_job?.pickup || r.pickup}
                        {r.custom_job?.vehicle ? ` · ${r.custom_job.vehicle}` : ""}
                      </small>
                    </td>
                  ) : (
                    <td>
                      {tourName(r.tourId)}
                      <small>
                        {dateLabel(r.date)} · {r.start_time}
                      </small>
                      <small>
                        {bookingVehicle(r) && <strong className="vehicle-tag">{bookingVehicle(r)} · </strong>}
                        Koltuk: {r.seats.join(", ")}
                      </small>
                      {Boolean(r.extras?.length) && <small>Ek hizmet: {r.extras!.length} kalem</small>}
                    </td>
                  )}
                  <td>
                    {currency(r.total)}
                    {Number(r.discount_amount) > 0 && (
                      <small className="coupon-note">
                        Kupon −{currency(r.discount_amount || 0)}
                        {couponLabel(r) && ` (${couponLabel(r)})`}
                      </small>
                    )}
                    {Number(r.manual_discount_amount) > 0 && (
                      <small className="coupon-note">İndirim −{currency(r.manual_discount_amount || 0)}</small>
                    )}
                    <small>Net tahsilat: {currency(r.net_paid || 0)}</small>
                    {Number(r.balance_due) > 0 && <small>Kalan: {currency(r.balance_due || 0)}</small>}
                  </td>
                  <td>
                    <span className={"status-tag status-" + r.status}>{statusLabels[r.status] || r.status}</span>
                    {Boolean(r.cancellation_requested_at) && r.status !== "cancelled" && (
                      <small className="error">İptal talebi var</small>
                    )}
                    {r.status === "cancelled" && Number(r.net_paid) > 0 && (
                      <small>İade bekleyen: {currency(r.net_paid || 0)}</small>
                    )}
                  </td>
                  <td>
                    <button className="btn btn-outline btn-small">Yönet</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {loading && <p className="admin-empty">Yükleniyor…</p>}
      {!loading && !rows.length && <p className="admin-empty">Bu filtrede rezervasyon yok.</p>}
      {rows.length > shown && (
        <button className="btn btn-outline load-more" onClick={() => setShown((n) => n + PAGE)}>
          Daha fazla göster ({rows.length - shown} kayıt daha)
        </button>
      )}
      {creating && (
        <NewReservation catalog={catalog} onClose={() => setCreating(false)} onCreated={load} />
      )}
      {creatingJob && <CustomJobDialog catalog={catalog} onClose={() => setCreatingJob(false)} onDone={load} />}
      {booking && (
        <BookingControls
          key={booking.reference}
          booking={booking}
          tourName={serviceName(booking)}
          busy={busy}
          action={action}
          reload={load}
          close={() => setSelected("")}
          paymentsOn={Boolean(catalog.payment?.enabled)}
          tour={catalog.tours.find((t) => t.id === booking.tourId)}
          catalog={catalog}
        />
      )}
    </>
  );
}
type AuditRow = { id: string; event: string; details: Record<string, unknown>; created_at: number };
// Kapora altı verilen onayın tutarları (sunucu "confirmed" kaydına yazar).
const belowDeposit = (d?: Record<string, unknown>) => d?.belowDeposit as { paid: number; deposit: number } | undefined;
// Müşterinin rezervasyonda yazdığı yolculuk bilgileri: alınış yeri, çocuk, not.
function childrenText(children: Reservation["children"]) {
  if (!children) return "";
  return [
    children.ages ? `yaşları ${children.ages}` : "yaş belirtilmedi",
    children.seat && "çocuk koltuğu gerekiyor",
  ]
    .filter(Boolean)
    .join(" · ");
}
function TripInfoNotes({
  booking: r,
  as: Tag,
  pickup = true,
}: {
  booking: Reservation;
  as: "small" | "p";
  pickup?: boolean;
}) {
  return (
    <>
      {pickup && r.pickup_address && (
        <Tag className="row-note">Alınış: {r.pickup_address}</Tag>
      )}
      {r.children && (
        <Tag className="row-note">Çocuk: {childrenText(r.children)}</Tag>
      )}
      {r.customer_note && (
        <Tag className="row-note row-note-pre">
          Müşteri notu: {r.customer_note}
        </Tag>
      )}
    </>
  );
}
// Alınış yeri: müşteri sonradan WhatsApp/telefonla iletirse operasyon buraya yazar.
function PickupEditor({
  booking: r,
  busy,
  action,
}: {
  booking: Reservation;
  busy: boolean;
  action: (
    ref: string,
    path: string,
    body?: unknown,
    done?: string,
  ) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false),
    [value, setValue] = useState(r.pickup_address || "");
  useEffect(() => {
    setValue(r.pickup_address || "");
  }, [r.pickup_address]);
  const editable = ["pending_agency", "confirmed"].includes(r.status);
  if (!editing)
    return r.pickup_address || editable ? (
      <p className="row-note pickup-line">
        <MapPin size={14} aria-hidden="true" /> Alınış:{" "}
        {r.pickup_address || <em>belirtilmedi</em>}
        {editable && (
          <button
            type="button"
            className="text-link"
            onClick={() => setEditing(true)}
          >
            {r.pickup_address ? "Değiştir" : "Ekle"}
          </button>
        )}
      </p>
    ) : null;
  return (
    <form
      className="pickup-edit"
      onSubmit={async (e) => {
        e.preventDefault();
        if (
          await action(
            r.reference,
            "pickup",
            { pickupAddress: value.trim() },
            "Alınış yeri kaydedildi.",
          )
        )
          setEditing(false);
      }}
    >
      <label className="field">
        Alınış yeri (otel adı ya da adres)
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={200}
          autoFocus
        />
      </label>
      <div className="button-row">
        <button className="btn btn-small" disabled={busy}>
          Kaydet
        </button>
        <button
          type="button"
          className="text-link"
          onClick={() => {
            setValue(r.pickup_address || "");
            setEditing(false);
          }}
        >
          Vazgeç
        </button>
      </div>
    </form>
  );
}
function BookingControls({
  booking: r,
  tourName,
  busy,
  action,
  reload,
  close,
  paymentsOn = false,
  tour,
  catalog,
}: {
  booking: Reservation;
  tour?: Tour;
  catalog: Catalog;
  tourName: string;
  busy: boolean;
  action: (ref: string, path: string, body?: unknown, done?: string) => Promise<boolean>;
  reload: () => Promise<void>;
  close: () => void;
  paymentsOn?: boolean;
}) {
  const feedback = useFeedback();
  // Kartla (Vakıfbank) alınmış tahsilat varsa iade sekmesi önce karta iadeyi gösterir.
  const hasCard = Boolean(r.ledger?.some((p) => p.kind === "payment" && p.method.startsWith("online:")));
  const [mode, setMode] = useState<"payment" | "refund" | "move" | "passengers" | "history">(
      r.status === "cancelled" && Number(r.net_paid) > 0 ? "refund" : "payment",
    ),
    [refundKind, setRefundKind] = useState<"card" | "manual">(hasCard ? "card" : "manual"),
    [cancelOpen, setCancelOpen] = useState(false),
    [removeOpen, setRemoveOpen] = useState(false),
    [addOpen, setAddOpen] = useState(false),
    [extrasOpen, setExtrasOpen] = useState(false),
    [discountOpen, setDiscountOpen] = useState(false),
    [editJobOpen, setEditJobOpen] = useState(false),
    [departures, setDepartures] = useState<Departure[]>([]),
    [target, setTarget] = useState(""),
    [selected, setSelected] = useState<number[]>([]),
    [seatData, setSeatData] = useState<{
      seats: { number: number; status: "occupied" | "available" | "closed" }[];
      vehicle: NonNullable<Reservation["vehicle"]>;
    } | null>(null),
    [history, setHistory] = useState<AuditRow[] | null>(null),
    // Elle tahsilat/iade formunun tekrar koruması: başarılı kayıttan sonra yenilenir.
    [entryId, setEntryId] = useState(() => crypto.randomUUID()),
    // Yolcular sekmesi: kimlik taslakları (koltuk sırasıyla), kayıt yenilenince sıfırlanır.
    [idDrafts, setIdDrafts] = useState<IdDraft[]>(() => r.seats.map((_, i) => draftFrom(r.passenger_details?.[i])));
  useEffect(() => {
    setIdDrafts(r.seats.map((_, i) => draftFrom(r.passenger_details?.[i])));
  }, [r]);
  useEffect(() => {
    // Taşıma: acenta tarihin her aracını ayrı görür ve satışa kapalı koltuğa da taşıyabilir.
    if (mode === "move")
      api<Departure[]>("/admin/departures?tourId=" + encodeURIComponent(r.tourId))
        .then((rows) => setDepartures(rows.filter((d) => d.salesOpen && d.date >= today())))
        .catch(feedback.error);
    if (mode === "history")
      api<AuditRow[]>("/admin/reservations/" + r.reference + "/audit")
        .then(setHistory)
        .catch(feedback.error);
  }, [mode, r.tourId]);
  useEffect(() => {
    setSelected([]);
    setSeatData(null);
    if (target)
      api<NonNullable<typeof seatData>>("/admin/departures/" + encodeURIComponent(target) + "/seats")
        .then(setSeatData)
        .catch(feedback.error);
  }, [target]);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      f = new FormData(form);
    if (current === "move") {
      if (await action(r.reference, "move", { departureId: target, seats: selected }, "Rezervasyon yeni sefere taşındı."))
        setTarget("");
    } else if (current === "passengers") {
      const problem = idDrafts.map((d, i) => idProblem(d, `Koltuk ${r.seats[i]}`)).find(Boolean);
      if (problem) return feedback.error(new Error(problem));
      await action(
        r.reference,
        "passengers",
        { names: f.getAll("passenger"), details: idDrafts.map(detailFrom) },
        "Yolcu bilgileri kaydedildi.",
      );
    }
    else if (
      await action(
        r.reference,
        current === "payment" ? "payments" : "refunds",
        {
          amount: Math.round(Number(f.get("amount")) * 100),
          method: f.get("method"),
          note: f.get("externalReference"),
          recordedExternally: f.get("recordedExternally") === "on",
          // Yeniden denemede aynı kimlik gider; sunucu işlemi ikinci kez yazmaz.
          requestId: entryId,
        },
        current === "payment" ? "Tahsilat kaydedildi." : "İade kaydedildi.",
      )
    ) {
      form.reset();
      setEntryId(crypto.randomUUID());
    }
  }
  // Geri alınamayan durum değişiklikleri önce onay ister.
  async function guarded(path: string, title: string, body: string, label: string, done: string) {
    if (await feedback.confirm({ title, body, confirmLabel: label, danger: true }))
      await action(r.reference, path, {}, done);
  }
  // Tahsilat kaporanın altındaysa acente uyarıyı görür; "yine de onayla" derse onay
  // kapora altı istisna olarak verilir (sunucu bunu denetim kaydına yazar).
  async function confirmBooking() {
    const paid = Number(r.net_paid) || 0;
    if (paid >= r.deposit) return action(r.reference, "confirm", {}, "Acente onayı verildi.");
    const full = r.payment_mode === "full",
      rule = full ? "tam ödeme" : `%${Math.round((r.deposit / r.total) * 100)}`,
      label = full ? "tam ödeme" : `${rule} kapora`;
    const ok = await feedback.confirm({
      title: `Tahsilat ${label} tutarının altında`,
      body: `Kayıtlı tahsilat ${currency(paid)}, gereken ${label} ${currency(r.deposit)}. Girilen tutar ${rule} kuralının altında kalıyor; yine de ilerlemek istiyor musunuz? Kalan ${currency(r.total - paid)} borç olarak görünmeye devam eder.`,
      confirmLabel: "Evet, yine de onayla",
    });
    if (ok) await action(r.reference, "confirm", { belowDeposit: true }, "Acente onayı verildi (kapora altı).");
  }
  const wa = waNumber(r.phone),
    pastOrToday = r.date <= today(),
    activeBooking = ["pending_agency", "confirmed"].includes(r.status),
    modes = (
      [
        ["payment", "Tahsilat", activeBooking && Number(r.balance_due) > 0],
        // Kartla tahsilat varsa net tahsilat sıfırlansa da açık kalır: askıdaki iadeler burada sonuçlanır.
        ["refund", "İade", Number(r.net_paid) > 0 || hasCard],
        // Online transferde sefer, koltuk ve yolcu kimliği yoktur.
        ["move", "Tarih / koltuk", activeBooking && !r.kind],
        ["passengers", "Yolcular ve kimlik", activeBooking && !r.kind],
        ["history", "Geçmiş", true],
      ] as const
    ).filter((m) => m[2]),
    current = modes.some((m) => m[0] === mode) ? mode : modes[0][0];
  return (
    <Modal title={r.reference + " · " + tourName} onClose={close} wide>
      <section className="booking-desk-panel">
        <div className="booking-head">
          <div>
            <h2>
              {r.name} <span className={"status-tag status-" + r.status}>{statusLabels[r.status] || r.status}</span>
            </h2>
            {r.kind === "transfer" ? (
              <ul className="passenger-ids">
                {r.transfer_booking?.legs.map((l) => (
                  <li key={l.type}>
                    <span>{l.type === "arrival" ? "Geliş" : "Dönüş"}</span> {dateLabel(l.date)} · {l.time}
                    <small>
                      {l.type === "arrival"
                        ? `${r.transfer?.pointLabel} → ${r.transfer_booking?.address}`
                        : `${r.transfer_booking?.address} → ${r.transfer?.pointLabel}`}
                      {l.flight ? ` · uçuş/sefer ${l.flight}` : ""}
                    </small>
                  </li>
                ))}
                <li>
                  <span>Yolcu</span> {r.pax} kişi · {r.transfer_booking?.bags || 0} bagaj
                  <small>
                    {r.transfer?.destinationLabel} · {r.transfer?.tierLabel}
                  </small>
                </li>
              </ul>
            ) : r.kind === "custom" ? (
              <ul className="passenger-ids">
                <li>
                  <span>{r.custom_job?.title || r.tourName}</span> {dateLabel(r.date)} · {r.start_time}
                  {r.custom_job?.endDate || r.custom_job?.endTime
                    ? ` → ${r.custom_job.endDate ? dateLabel(r.custom_job.endDate) : ""} ${r.custom_job.endTime || ""}`.trimEnd()
                    : ""}
                  <small>
                    {r.custom_job?.pickup || r.pickup}
                    {r.custom_job?.destination ? ` → ${r.custom_job.destination}` : ""} · {r.pax} kişi
                    {r.custom_job?.vehicle ? ` · ${r.custom_job.vehicle}` : ""}
                  </small>
                </li>
                {Boolean(r.custom_job?.externalCost) && (
                  <li>
                    <span>Dış transfer</span> {currency(r.custom_job!.externalCost!)} verildi · ciroya kalan{" "}
                    {currency(Math.max(0, r.total - r.custom_job!.externalCost!))}
                  </li>
                )}
                {r.customer_note && (
                  <li>
                    <span>Müşteri notu</span> {r.customer_note}
                  </li>
                )}
              </ul>
            ) : (
              <p className="muted">
                {dateLabel(r.date)} · {r.start_time} ·{" "}
                {bookingVehicle(r) && <strong className="vehicle-tag">{bookingVehicle(r)} · </strong>}
                Koltuk {r.seats.join(", ")} · {r.passengers.length} kişi
              </p>
            )}
            {/* Tura sonradan eklenen ek hizmetler. */}
            {!r.kind && Boolean(r.extras?.length) && (
              <ul className="passenger-ids" aria-label="Ek hizmetler">
                {r.extras!.map((x, i) => (
                  <li key={x.id || i}>
                    <span>Ek hizmet</span> {x.label} · {currency(x.amount)}
                    <small>{x.nonRefundable ? "İade edilmez" : "İade edilebilir"}</small>
                  </li>
                ))}
              </ul>
            )}
            {/* Yolcu kimlikleri (U-ETDS bildirimi için); yalnız panelde tam görünür. */}
            {/* Kimliği alınmamış yolcu (telefon rezervasyonu) "kimlik eksik" ile işaretlenir. */}
            {!r.kind && (Boolean(r.passenger_details?.length) || activeBooking) && (
              <ul className="passenger-ids">
                {r.seats.map((seat, i) => {
                  const p = r.passenger_details?.[i];
                  return (
                    <li key={seat}>
                      <span>Koltuk {seat}</span> {r.passengers[i]}
                      {p?.idNumber ? (
                        <small>
                          {p.nationality === "TR" ? "T.C." : countryName(p.nationality)} {p.idNumber} ·{" "}
                          {p.gender === "E" ? "Erkek" : "Kadın"}
                        </small>
                      ) : (
                        activeBooking && (
                          <button type="button" className="id-missing" onClick={() => setMode("passengers")}>
                            Kimlik eksik · tamamla
                          </button>
                        )
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {r.notes && <p className="row-note">Not: {r.notes}</p>}
            {!r.kind && <PickupEditor booking={r} busy={busy} action={action} />}
            <TripInfoNotes booking={r} as="p" pickup={false} />
            {r.transfer && r.kind !== "transfer" && (
              <p className="row-note">
                Transfer: {r.transfer.pointLabel}
                {r.transfer.destinationLabel
                  ? ` ↔ ${r.transfer.destinationLabel}`
                  : ""}{" "}
                · {r.transfer.directionLabel} · {r.transfer.tierLabel}
                {r.transfer.info ? ` · ${r.transfer.info}` : ""} ·{" "}
                {currency(r.transfer.amount)}
              </p>
            )}
            {Boolean(r.cancellation_fee) && (
              <p className="row-note">Yolcu çıkarma kesintisi (toplama dahil): {currency(r.cancellation_fee || 0)}</p>
            )}
            {Boolean(r.cancellation_requested_at) && r.status !== "cancelled" && (
              <p className="error">
                Müşteri iptal talep etti ({stamp(r.cancellation_requested_at)}). Talep sonuçlanana kadar kartla
                ödeme alınmaz.{" "}
                {["pending_agency", "confirmed"].includes(r.status) && (
                  <button
                    type="button"
                    className="text-link"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        await feedback.confirm({
                          title: "İptal talebi geri alınsın mı?",
                          body: "Müşteri iptalden vazgeçtiyse talebi kaldırın. Rezervasyon olduğu gibi kalır; kalan ödeme Rezervasyonum'dan ve ödeme bağlantısıyla yeniden yapılabilir.",
                          confirmLabel: "Talebi geri al",
                        })
                      )
                        await action(r.reference, "cancellation-request/dismiss", {}, "İptal talebi geri alındı.");
                    }}
                  >
                    Talebi geri al
                  </button>
                )}
              </p>
            )}
          </div>
          <div className="booking-contact">
            <a className="btn btn-outline btn-small" href={telHref(r.phone)}>
              <Phone size={15} /> Ara
            </a>
            {wa && (
              <a
                className="btn btn-outline btn-small"
                href={whatsappLink(wa, `Merhaba ${r.name}, ${r.reference} numaralı ${tourName} rezervasyonunuz hakkında yazıyoruz.`)}
                target="_blank"
                rel="noreferrer"
              >
                <MessageCircle size={15} /> WhatsApp
              </a>
            )}
            {r.email && (
              <a className="btn btn-outline btn-small" href={"mailto:" + r.email}>
                <Mail size={15} /> E-posta
              </a>
            )}
          </div>
        </div>
        <div className="booking-money">
          <div>
            <span>Toplam</span>
            <strong>{currency(r.total)}</strong>
          </div>
          <div>
            <span>Net tahsilat</span>
            <strong>{currency(r.net_paid || 0)}</strong>
          </div>
          <div>
            <span>Kalan</span>
            <strong>{currency(r.balance_due || 0)}</strong>
          </div>
          <div>
            <span>
              {r.kind === "transfer"
                ? "Tam ödeme (online)"
                : r.kind === "custom" && !r.deposit
                  ? MODE_LABELS[r.payment_mode || "on_tour"]
                  : "Onay için kapora"}
            </span>
            <strong>{currency(r.deposit)}</strong>
          </div>
        </div>
        <PriceBreakdown r={r} />
        <DiscountList booking={r} busy={busy} onChange={reload} />
        <InvoiceCard reference={r.reference} info={r.invoice_info} onChange={reload} />
        <div className="desk-action-buttons">
          {r.status === "pending_agency" && (
            <button
              className="btn btn-small"
              disabled={busy}
              onClick={confirmBooking}
            >
              <Check size={15} /> Acente onayı ver
            </button>
          )}
          {r.status === "confirmed" && pastOrToday && (
            <button
              className="btn btn-small"
              disabled={busy}
              onClick={() =>
                guarded(
                  "complete",
                  r.kind === "custom" ? "İş tamamlandı olarak işaretlensin mi?" : "Tur tamamlandı olarak işaretlensin mi?",
                  "Bu işlem geri alınamaz. Müşteriye yorum daveti gönderilir.",
                  "Tamamlandı",
                  r.kind === "custom" ? "İş tamamlandı." : "Tur tamamlandı.",
                )
              }
            >
              {r.kind === "custom" ? "Tamamlandı işaretle" : "Turu tamamlandı işaretle"}
            </button>
          )}
          {r.status === "confirmed" && pastOrToday && !r.checked_in_at && (
            <button
              className="btn btn-outline btn-small"
              disabled={busy}
              onClick={() =>
                guarded("no-show", "Müşteri gelmedi olarak işaretlensin mi?", "Bilet okutulmamış kayıt 'Gelmedi' durumuna geçer. Bu işlem geri alınamaz.", "Gelmedi", "Gelmedi olarak işaretlendi.")
              }
            >
              <UserX size={15} /> Gelmedi
            </button>
          )}
          {activeBooking && !r.kind && (
            <button className="btn btn-outline btn-small" disabled={busy} onClick={() => setAddOpen(true)}>
              <UserPlus size={15} /> Yolcu ekle
            </button>
          )}
          {activeBooking && !r.kind && (
            <button className="btn btn-outline btn-small" disabled={busy} onClick={() => setExtrasOpen(true)}>
              <Plus size={15} /> Ekstra ekle
            </button>
          )}
          {activeBooking && r.kind === "custom" && (
            <button className="btn btn-outline btn-small" disabled={busy} onClick={() => setEditJobOpen(true)}>
              <Pencil size={15} /> Düzenle
            </button>
          )}
          {activeBooking && (
            <button className="btn btn-outline btn-small" disabled={busy} onClick={() => setDiscountOpen(true)}>
              <BadgePercent size={15} /> İndirim
            </button>
          )}
          {activeBooking && r.seats.length > 1 && (
            <button className="btn btn-outline btn-small" disabled={busy} onClick={() => setRemoveOpen(true)}>
              <UserMinus size={15} /> Yolcu çıkar
            </button>
          )}
          {["pending_agency", "confirmed"].includes(r.status) && (
            <button className="btn btn-outline btn-small danger-text" disabled={busy} onClick={() => setCancelOpen(true)}>
              İptal et
            </button>
          )}
          <a className="btn btn-outline btn-small" href={"/bilet/" + r.ticket_token} target="_blank" rel="noreferrer">
            <Ticket size={15} />
            QR belge
          </a>
        </div>
        <div className="desk-tabs">
          {modes.map(([key, label]) => (
            <button key={key} className={current === key ? "active" : ""} onClick={() => setMode(key)}>
              {label}
            </button>
          ))}
        </div>
        {current === "refund" && hasCard && (
          <div className="desk-tabs refund-kind" role="radiogroup" aria-label="İade yöntemi">
            <button className={refundKind === "card" ? "active" : ""} onClick={() => setRefundKind("card")}>
              Karta iade (bankaya gönderilir)
            </button>
            <button className={refundKind === "manual" ? "active" : ""} onClick={() => setRefundKind("manual")}>
              Havale / nakit / POS iadesini kaydet
            </button>
          </div>
        )}
        {current === "payment" &&
          paymentsOn &&
          ["pending_agency", "confirmed"].includes(r.status) &&
          Number(r.balance_due) > 0 &&
          // İptal talebi bekleyen kayda ödeme bağlantısı verilmez (sunucu da reddeder).
          !r.cancellation_requested_at && <PaymentLink booking={r} />}
        {current === "refund" && hasCard && refundKind === "card" ? (
          // Kayıtlar değişince (iptal penceresinden iade gibi) kart ödemeleri yeniden yüklenir.
          <CardRefunds key={r.ledger?.length || 0} reference={r.reference} onChange={reload} />
        ) : current === "history" ? (
          <div className="ledger-history">
            {!history && <p className="muted">Yükleniyor…</p>}
            {history && !history.length && <p className="muted">Kayıt yok.</p>}
            <ol className="audit-timeline">
              {history?.map((a) => {
                const low = belowDeposit(a.details);
                return (
                  <li key={a.id}>
                    <time>{stamp(a.created_at)}</time>
                    <span>
                      {AUDIT_LABELS[a.event] || a.event}
                      {typeof a.details?.amount === "number" && " · " + currency(a.details.amount)}
                      {Array.isArray(a.details?.names) && " · " + a.details.names.join(", ")}
                      {["checked_in", "boarding_updated", "check_in_undone"].includes(a.event) &&
                        Array.isArray(a.details?.seats) &&
                        a.details.seats.length > 0 &&
                        " · koltuk " + a.details.seats.join(", ")}
                      {typeof a.details?.fee === "number" && a.details.fee > 0 && ` · kesinti ${currency(a.details.fee)}`}
                      {a.event.startsWith("manual_discount") && typeof a.details?.reason === "string" && ` · ${a.details.reason}`}
                      {a.event.startsWith("manual_discount") &&
                        typeof (a.details?.by as { name?: string } | null)?.name === "string" &&
                        ` · yapan: ${(a.details.by as { name: string }).name}`}
                      {low && ` · kapora altı (tahsilat ${currency(low.paid)}, kapora ${currency(low.deposit)})`}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        ) : (
          <form onSubmit={submit} className="admin-editor">
            {current === "move" ? (
              <>
                <label className="field">
                  Yeni sefer
                  <select aria-label="Yeni sefer" value={target} onChange={(e) => setTarget(e.target.value)} required>
                    <option value="">Tarih seçin</option>
                    {departures.map((d) => (
                      <option key={d.id} value={d.id}>
                        {dateLabel(d.date)} · {d.start_time}
                        {vehicleTag(d, groupSizes(departures)) ? " · " + vehicleTag(d, groupSizes(departures)) : ""} ·{" "}
                        {currency(d.price)} · {d.vehicle?.passengerSeats}+1 · {d.available} boş
                      </option>
                    ))}
                  </select>
                </label>
                {seatData && (
                  <SeatMap
                    vehicle={seatData.vehicle}
                    seats={seatData.seats}
                    selected={selected}
                    onSelect={(n) =>
                      setSelected((current) =>
                        current.includes(n)
                          ? current.filter((x) => x !== n)
                          : current.length < r.passengers.length
                            ? [...current, n]
                            : current,
                      )
                    }
                  />
                )}
                <p>
                  {selected.length}/{r.passengers.length} koltuk seçildi. Fiyat yeni sefere göre tekrar hesaplanır.
                </p>
              </>
            ) : current === "passengers" ? (
              <>
                <p className="form-hint">
                  Kimlik bilgisi U-ETDS bildirimi için gerekir; bilmediğiniz numarayı boş bırakın, sonra tamamlayın.
                </p>
                {r.passengers.map((p, i) => (
                  <div className="passenger-entry" key={r.seats[i] ?? i}>
                    <label className="field">
                      Koltuk {r.seats[i]} · ad soyad
                      <input name="passenger" defaultValue={p} minLength={2} maxLength={100} required />
                    </label>
                    {idDrafts[i] && (
                      <PassengerIdFields
                        name={"desk-gender-" + r.reference + "-" + i}
                        value={idDrafts[i]}
                        onChange={(next) => setIdDrafts((cur) => cur.map((d, j) => (j === i ? next : d)))}
                      />
                    )}
                  </div>
                ))}
              </>
            ) : (
              <>
                <p className="form-hint">
                  Bu form ödeme veya iade yapmaz; havale, nakit veya ofisteki POS cihazıyla dışarıda gerçekleşen işlemi
                  kaydeder.
                </p>
                {current === "refund" && hasCard && (
                  <p className="error">
                    Bu kayıt bankaya iade göndermez. Kartla (online) alınan ödemeyi karta geri vermek için "Karta iade"yi
                    seçin.
                  </p>
                )}
                <div className="form-grid">
                  <label className="field">
                    {current === "payment" ? "Tahsil edilen" : "İade edilen"} tutar (TL)
                    <input
                      type="number"
                      name="amount"
                      min="0.01"
                      step="0.01"
                      max={(current === "payment" ? r.balance_due || 0 : r.net_paid || 0) / 100}
                      defaultValue={current === "payment" && r.balance_due ? r.balance_due / 100 : undefined}
                      required
                    />
                  </label>
                  <label className="field">
                    İşlem yöntemi
                    <select name="method">
                      <option value="bank_transfer">Havale / EFT</option>
                      <option value="cash">Nakit</option>
                      <option value="pos">Kredi kartı (ofis POS cihazı)</option>
                    </select>
                  </label>
                </div>
                <label className="field">
                  Dekont / makbuz no veya not (isteğe bağlı)
                  <input name="externalReference" maxLength={200} placeholder="Ör. dekont no, makbuz no, elden alındı" />
                </label>
                <label className="checkbox-label">
                  <input name="recordedExternally" type="checkbox" required />
                  <span>Bu işlemin dışarıda gerçekleştiğini doğruluyorum.</span>
                </label>
              </>
            )}
            <button className="btn btn-small" disabled={busy || (current === "move" && selected.length !== r.passengers.length)}>
              {busy ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}
              Kaydet
            </button>
          </form>
        )}
        {r.ledger?.length ? (
          <div className="ledger-history">
            <h3>Tahsilat / iade kayıtları</h3>
            {r.ledger.map((p) => (
              <p key={p.id}>
                {stamp(p.created_at)} · {p.kind === "refund" ? "İade" : "Tahsilat"} · {currency(p.amount)} ·{" "}
                {methodLabel(p.method)}
                {receiptText(p) && ` · ${receiptText(p)}`}
                {p.recorded_by?.name && ` · kaydeden: ${p.recorded_by.name}`}
              </p>
            ))}
          </div>
        ) : null}
        {cancelOpen && <CancelDialog booking={r} onClose={() => setCancelOpen(false)} onDone={reload} />}
        {removeOpen && <RemovePassengersDialog booking={r} onClose={() => setRemoveOpen(false)} onDone={reload} />}
        {addOpen && (
          <AddPassengersDialog booking={r} tour={tour} onClose={() => setAddOpen(false)} onDone={reload} />
        )}
        {extrasOpen && <ExtrasDialog booking={r} onClose={() => setExtrasOpen(false)} onDone={reload} />}
        {discountOpen && (
          <DiscountDialog
            booking={r}
            depositPercent={catalog.payment?.depositPercent ?? 30}
            onClose={() => setDiscountOpen(false)}
            onDone={reload}
          />
        )}
        {editJobOpen && <CustomJobDialog catalog={catalog} job={r} onClose={() => setEditJobOpen(false)} onDone={reload} />}
      </section>
    </Modal>
  );
}
export function CampaignManager({ catalog }: { catalog: Catalog }) {
  const feedback = useFeedback();
  const [data, setData] = useState<Campaign | null>(null),
    [sectors, setSectors] = useState<WheelSector[]>([]),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Campaign>("/campaigns")
      .then((c) => {
        setData(c);
        setSectors(toSectors(c.sectors));
      })
      .catch(feedback.error);
  }, []);
  const odds = sectorOdds(sectors),
    setSector = (i: number, patch: Partial<WheelSector>) =>
      setSectors(sectors.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!data) return;
    const f = new FormData(e.currentTarget);
    setBusy(true);
    try {
      const updated = await post<Campaign>("/admin/campaigns", {
        active: f.get("active") === "on",
        sectors,
        amountMinTotal: Math.round(Number(f.get("amountMinTotal")) * 100),
        validDays: Number(f.get("validDays")),
        minTotal: Math.round(Number(f.get("minTotal")) * 100),
        tourIds: f.getAll("tourIds"),
        referralTrigger: f.get("referralTrigger"),
        requireVerified: f.get("requireVerified") === "on",
      });
      setData(updated);
      setSectors(toSectors(updated.sectors));
      feedback.ok("Kampanya ayarları kaydedildi. Yeni kuponlar bu koşullarla oluşturulur.");
    } catch (e) {
      feedback.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {!data && <p className="admin-empty">Yükleniyor…</p>}
      {data && (
        <form className="admin-editor campaign-editor" onSubmit={save}>
          <label className="checkbox-label">
            <input type="checkbox" name="active" defaultChecked={data.active} />
            <span>Çark ve davet kampanyası aktif</span>
          </label>
          <h2>Çark dilimleri</h2>
          <p className="muted">
            Her satır çarkta bir dilimdir. "Pay" o dilimin ne sık çıkacağını belirler; şans, payın
            toplam paya oranıdır ve kendiliğinden hesaplanır. Çarkta dilimler eşit genişlikte görünür,
            şanslar sitede yazılı gösterilir. 4 ile 8 dilim arası.
          </p>
          <table className="campaign-table">
            <thead>
              <tr>
                <th>Dilim</th>
                <th>İndirim</th>
                <th>Tür</th>
                <th>Pay</th>
                <th>Şans</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sectors.map((sec, i) => (
                <tr key={i}>
                  <td data-label="Dilim">{i + 1}</td>
                  <td data-label="İndirim">
                    <input
                      type="number"
                      required
                      aria-label={`${i + 1}. dilim indirimi`}
                      min={sec.kind === "amount" ? 10 : 1}
                      max={sec.kind === "amount" ? 1000 : 50}
                      value={sec.kind === "amount" ? sec.value / 100 : sec.value}
                      onChange={(e) =>
                        setSector(i, {
                          value:
                            sec.kind === "amount"
                              ? Math.round(Number(e.target.value) * 100)
                              : Number(e.target.value),
                        })
                      }
                    />
                  </td>
                  <td data-label="Tür">
                    <select
                      aria-label={`${i + 1}. dilim türü`}
                      value={sec.kind}
                      onChange={(e) =>
                        setSector(i, {
                          kind: e.target.value as WheelSector["kind"],
                          value: e.target.value === "amount" ? 10000 : 5,
                        })
                      }
                    >
                      <option value="percent">% indirim</option>
                      <option value="amount">TL indirim</option>
                    </select>
                  </td>
                  <td data-label="Pay">
                    <input
                      type="number"
                      required
                      aria-label={`${i + 1}. dilim payı`}
                      min={1}
                      max={1000}
                      value={sec.weight}
                      onChange={(e) => setSector(i, { weight: Number(e.target.value) })}
                    />
                  </td>
                  <td data-label="Şans">
                    <strong>%{odds[i]}</strong>
                  </td>
                  <td>
                    {sectors.length > 4 && (
                      <button
                        type="button"
                        className="text-link danger-text"
                        onClick={() => setSectors(sectors.filter((_, k) => k !== i))}
                      >
                        Kaldır
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {sectors.length < 8 && (
            <button
              type="button"
              className="btn btn-outline btn-small"
              onClick={() =>
                setSectors([...sectors, { kind: "percent", value: 5, weight: 10 }])
              }
            >
              <Plus size={15} /> Dilim ekle
            </button>
          )}
          <div className="form-grid">
            <label className="field">
              Kupon süresi (gün)
              <input
                type="number"
                name="validDays"
                defaultValue={data.validDays}
                min={1}
                max={365}
                required
              />
            </label>
            <label className="field">
              Minimum tur bedeli (TL)
              <input
                type="number"
                name="minTotal"
                defaultValue={data.minTotal / 100}
                min={0}
                step="0.01"
                required
              />
            </label>
            <label className="field">
              TL indirimleri için en düşük tur bedeli (TL)
              <input
                type="number"
                name="amountMinTotal"
                defaultValue={data.amountMinTotal / 100}
                min={0}
                step="0.01"
                required
              />
            </label>
            <label className="field">
              Davet ödülü ne zaman verilsin?
              <select
                name="referralTrigger"
                defaultValue={data.referralTrigger}
              >
                <option value="completed">
                  Arkadaşın turu tamamlandığında
                </option>
                <option value="paid">
                  Arkadaşın tam ödemesi kaydedildiğinde
                </option>
              </select>
            </label>
          </div>
          <label className="checkbox-label">
            <input
              type="checkbox"
              name="requireVerified"
              defaultChecked={data.requireVerified}
            />
            <span>Çark ve kupon kullanımı için doğrulanmış e-posta iste</span>
          </label>
          <h3>Kuponun geçerli olduğu turlar</h3>
          <p className="muted">
            Seçim yapmazsanız bütün turlarda geçerli olur. Mevcut kuponların
            süre ve tur koşulları korunur.
          </p>
          <div className="review-map-options">
            {catalog.tours.map((t) => (
              <label key={t.id}>
                <input
                  type="checkbox"
                  name="tourIds"
                  value={t.id}
                  defaultChecked={data.tourIds.includes(t.id)}
                />
                {t.name}
              </label>
            ))}
          </div>
          <button className="btn" disabled={busy}>
            Kampanyayı kaydet
          </button>
        </form>
      )}
    </>
  );
}
export function DailyReport({
  catalog,
  guide = false,
  onReservation,
}: {
  catalog: Catalog;
  guide?: boolean;
  // Özel iş / transfer satırındaki referans rezervasyonu açar (rehberde yok).
  onReservation?: (reference: string) => void;
}) {
  const [date, setDate] = useState(today()),
    [data, setData] = useState<{
      departures: (Departure & {
        confirmedGuests: number;
        boardedGuests: number;
        reservations: number;
      })[];
      // Seferi olmayan işler: özel transfer, kiralık araç, online transfer.
      services: ServiceJob[];
      guests: number;
      reservations: number;
      // Rehbere gönderilmez.
      netCollected?: number;
      refunded?: number;
    } | null>(null),
    [error, setError] = useState(""),
    [passengers, setPassengers] = useState(""),
    // true: herhangi bir bilet; nesne: o sefere bağlı okutma (biniş kartından).
    [scanning, setScanning] = useState<boolean | { id: string; label: string }>(false);
  const reportSizes = groupSizes(data?.departures || []),
    isToday = date === today();
  const load = () => {
    setError("");
    return api<NonNullable<typeof data>>("/admin/reports?date=" + date)
      .then(setData)
      .catch((e) => setError(e.message));
  };
  useEffect(() => {
    load();
  }, [date]);
  return (
    <>
      <button
        className={"btn scan-button" + (isToday && data?.departures.length ? " btn-outline" : "")}
        onClick={() => setScanning(true)}
      >
        <QrCode size={17} /> {isToday && data?.departures.length ? "Herhangi bir bileti okut" : "Bilet okut"}
      </button>
      {scanning && (
        <TicketScanner
          departure={typeof scanning === "object" ? scanning : undefined}
          onClose={() => {
            setScanning(false);
            // Okutulan biletler kartlardaki biniş ilerlemesini günceller.
            load();
          }}
        />
      )}
      <label className="field report-date">
        Operasyon günü
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          required
        />
      </label>
      {error && <p className="error">{error}</p>}
      {passengers && (
        <PassengerList
          departureId={passengers}
          onClose={() => {
            setPassengers("");
            load();
          }}
        />
      )}
      {data && isToday && data.departures.length > 0 && (
        <BoardingBoard
          catalog={catalog}
          departures={data.departures}
          onScan={(d) => setScanning(d)}
          onPassengers={setPassengers}
        />
      )}
      {data && (
        <>
          <div className="admin-metrics">
            <div>
              <span>Sefer</span>
              <strong>{data.departures.length}</strong>
            </div>
            {data.services.length > 0 && (
              <div>
                <span>Transfer / özel iş</span>
                <strong>{data.services.length}</strong>
              </div>
            )}
            <div>
              <span>Rezervasyon / misafir</span>
              <strong>
                {data.reservations} / {data.guests}
              </strong>
            </div>
            {data.netCollected !== undefined && (
              <div>
                <span>Seçili seferlerin net tahsilatı</span>
                <strong>{currency(data.netCollected)}</strong>
              </div>
            )}
            {data.refunded !== undefined && (
              <div>
                <span>İade kaydı</span>
                <strong>{currency(data.refunded)}</strong>
              </div>
            )}
          </div>
          {/* Rehber bugün biniş kartlarıyla çalışır; aynı seferleri tekrar eden tablo gizlenir. */}
          {!(guide && isToday && data.departures.length > 0) && (
          <div className="desk-table-wrap">
            <table className="desk-table">
              <thead>
                <tr>
                  <th>Tur / saat</th>
                  <th>Buluşma / rehber</th>
                  <th>Kapasite / onaylı misafir</th>
                  <th>Liste</th>
                </tr>
              </thead>
              <tbody>
                {groupedOrder(data.departures).map((d) => {
                  const tag = vehicleTag(d, reportSizes),
                    group = data.departures.filter((x) => (x.group_id || x.id) === (d.group_id || d.id));
                  return (
                  <Fragment key={d.id}>
                  {tag && d.vehicle_no === Math.min(...group.map((x) => x.vehicle_no || 1)) && (
                    <tr className="report-group">
                      <td colSpan={4}>
                        <strong>
                          {catalog.tours.find((t) => t.id === d.tour_id)?.name} · {d.start_time} · {group.length} araç
                        </strong>{" "}
                        toplam {group.reduce((n, x) => n + x.confirmedGuests, 0)} onaylı misafir ·{" "}
                        {group.reduce((n, x) => n + x.available, 0)} boş koltuk
                      </td>
                    </tr>
                  )}
                  <tr>
                    <td>
                      {catalog.tours.find((t) => t.id === d.tour_id)?.name}
                      <small>
                        {d.start_time}
                        {tag && ` · ${tag}`}
                        {tag && d.vehicle?.unit ? ` · ${d.vehicle.unit.plate}` : ""}
                      </small>
                    </td>
                    <td>
                      {d.pickup}
                      <small>{d.guide_name || "Rehber atanmadı"}</small>
                    </td>
                    <td>
                      <SeatCourse sold={soldSeats(d)} total={d.vehicle?.sellableSeats || 0} size="sm" />
                      <small>
                        {d.confirmedGuests} onaylı misafir · {d.available} boş koltuk
                        {d.closed ? ` · ${d.closed} satışa kapalı` : ""}
                      </small>
                    </td>
                    <td>
                      <button className="text-link" onClick={() => setPassengers(d.id)}>
                        <Users size={15} />
                        Yolcu listesi
                      </button>
                      {!isNativeApp() && !guide && (
                        <a
                          className="text-link"
                          href={"/api/admin/departures/" + d.id + "/passengers.xlsx"}
                        >
                          <FileSpreadsheet size={15} />
                          Excel indir
                        </a>
                      )}
                      {!isNativeApp() && (
                        <a
                          className="text-link"
                          href={
                            "/api/admin/departures/" + d.id + "/passengers.csv"
                          }
                        >
                          <Download size={15} />
                          CSV indir
                        </a>
                      )}
                    </td>
                  </tr>
                  </Fragment>
                  );
                })}
              </tbody>
            </table>
            {!data.departures.length && (
              <p className="admin-empty">
                {data.services.length ? "Bu gün için tur seferi yok." : "Bu gün için sefer yok."}
              </p>
            )}
          </div>
          )}
          <ServiceJobs jobs={data.services} onOpen={onReservation} />
        </>
      )}
    </>
  );
}
export function NotificationManager() {
  const feedback = useFeedback();
  const [data, setData] = useState<{
      configured: boolean;
      preview: boolean;
      items: {
        id: string;
        recipient: string;
        subject: string;
        body: string;
        status: string;
        attempts: number;
        action_url: string | null;
        last_error: string | null;
      }[];
    } | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function load() {
    setData(await api<NonNullable<typeof data>>("/admin/notifications"));
  }
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);
  return (
    <>
      {error && <p className="error">{error}</p>}
      {data && (
        <>
          <div className="info-note">
            <Mail size={21} />
            <p>
              {data.configured
                ? "E-posta gönderimi tanımlı. Bekleyen mesajlar arka planda gönderilir."
                : "E-posta gönderimi tanımlı değil. Mesajlar kuyrukta tutulur; gönderilmiş sayılmaz."}
              {data.preview
                ? " Demo önizleme bağlantıları yalnız bu yönetim ekranında görünür."
                : ""}
            </p>
          </div>
          <div className="button-row">
            <button
              className="btn btn-small"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await post("/admin/notifications/process", {});
                  await load();
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy && <LoaderCircle size={15} className="spin" />}
              Bekleyenleri şimdi gönder
            </button>
          </div>
          {!data.items.length && <p className="admin-empty">Kuyrukta mesaj yok.</p>}
          <div className="notification-list">
            {data.items.map((item) => (
              <article key={item.id}>
                <div>
                  <strong>{item.subject}</strong>
                  <span>{item.recipient}</span>
                  <small>
                    {
                      (
                        {
                          queued: "Bekliyor",
                          sending: "Gönderiliyor",
                          sent: "Gönderildi",
                          failed: "Başarısız",
                          cancelled: "İptal edildi",
                        } as Record<string, string>
                      )[item.status]
                    }
                    {item.status === "sent"
                      ? item.attempts > 1
                        ? ` (${item.attempts}. denemede)`
                        : ""
                      : item.attempts
                        ? ` · ${item.attempts} kez denendi`
                        : ""}
                  </small>
                </div>
                <details>
                  <summary>Mesaj içeriği</summary>
                  <p>{item.body}</p>
                  {data.preview && item.action_url && (
                    <a
                      className="text-link"
                      href={item.action_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Demo bağlantısını aç
                    </a>
                  )}
                </details>
                {item.last_error && item.status !== "cancelled" && (
                  <p className="error">{item.last_error}</p>
                )}
                {(item.status === "queued" || item.status === "failed") && (
                  <div className="button-row">
                    {item.status === "failed" && (
                      <button
                        className="text-link"
                        onClick={async () => {
                          try {
                            await post(
                              "/admin/notifications/" + item.id + "/retry",
                              {},
                            );
                            await load();
                          } catch (e) {
                            setError((e as Error).message);
                          }
                        }}
                      >
                        Yeniden kuyruğa al
                      </button>
                    )}
                    <button
                      className="text-link"
                      onClick={async () => {
                        const ok = await feedback.confirm({
                          title: "Mesaj gönderilmesin mi?",
                          body: `"${item.subject}" · ${item.recipient}. Mesaj listede "İptal edildi" olarak kalır, bir daha gönderilmez.`,
                          confirmLabel: "Göndermeyi iptal et",
                          danger: true,
                        });
                        if (!ok) return;
                        setError("");
                        try {
                          await post(
                            "/admin/notifications/" + item.id + "/cancel",
                            {},
                          );
                          feedback.ok("Mesaj iptal edildi.");
                        } catch (e) {
                          setError((e as Error).message);
                        }
                        await load().catch(() => {});
                      }}
                    >
                      Göndermeyi iptal et
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        </>
      )}
    </>
  );
}

// Toplamın dökümü: tur bedeli, kupon indirimi, transfer, ek hizmetler, kesinti. Acente
// tahsilatta müşterinin hangi indirimden yararlandığını görür. Yalnız döküm toplamdan farklıysa çıkar.
function PriceBreakdown({ r }: { r: Reservation }) {
  const discount = Number(r.discount_amount) || 0,
    manual = Number(r.manual_discount_amount) || 0,
    transfer = Number(r.transfer_amount) || 0,
    extras = Number(r.extras_amount) || 0,
    fee = Number(r.cancellation_fee) || 0;
  // Oda/çocuk dökümü yalnız yolcu sayısı kayıttakiyle aynıysa güncel (yolcu çıkarmada eskir).
  const party = r.party && r.party.count === r.seats.length ? r.party : null;
  if (
    r.kind ||
    !r.subtotal ||
    (!discount && !manual && !transfer && !extras && !fee && !party)
  )
    return null;
  return (
    <dl className="price-breakdown" aria-label="Fiyat dökümü">
      {party ? (
        <>
          {party.lines.map((l) => (
            <div key={l.key} className={l.amount < 0 ? "discount" : ""}>
              <dt>{l.label}</dt>
              <dd>{l.amount < 0 ? "−" + currency(-l.amount) : currency(l.amount)}</dd>
            </div>
          ))}
          {party.rooms && (
            <div>
              <dt>Oda dağılımı</dt>
              <dd>{roomsLabel(party.rooms, (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => String(v?.[k] ?? "")))}</dd>
            </div>
          )}
          {party.lines.length > 1 && (
            <div>
              <dt>Tur bedeli</dt>
              <dd>{currency(r.subtotal)}</dd>
            </div>
          )}
        </>
      ) : (
        <div>
          <dt>Tur bedeli</dt>
          <dd>{currency(r.subtotal)}</dd>
        </div>
      )}
      {discount > 0 && (
        <div className="discount">
          <dt>Kupon indirimi{couponLabel(r) ? ` (${couponLabel(r)})` : ""}</dt>
          <dd>−{currency(discount)}</dd>
        </div>
      )}
      {transfer > 0 && (
        <div>
          <dt>Transfer</dt>
          <dd>+{currency(transfer)}</dd>
        </div>
      )}
      {extras > 0 && (
        <div>
          <dt>Ek hizmetler</dt>
          <dd>+{currency(extras)}</dd>
        </div>
      )}
      {fee > 0 && (
        <div>
          <dt>Yolcu çıkarma kesintisi</dt>
          <dd>+{currency(fee)}</dd>
        </div>
      )}
      {manual > 0 && (
        <div className="discount">
          <dt>Manuel indirim</dt>
          <dd>−{currency(manual)}</dd>
        </div>
      )}
      <div className="total">
        <dt>Toplam</dt>
        <dd>{currency(r.total)}</dd>
      </div>
    </dl>
  );
}
