// Yolcu listeleri: seçilen tarihlerdeki seferler altta listelenir; her sefer ya da
// seçilenler iki şablonla Excel olarak iner:
//   U-ETDS    – Uyruk/Ülke, Yolcu Adı, Yolcu Soyadı, TC/Pasaport No, Cinsiyet, Telefon, Koltuk No
//   Operasyon – ad, soyad, kimlik, doğum tarihi, telefon, alınma yeri ve saati, ödenen, kalan
import { useEffect, useState } from "react";
import { Download, FileSpreadsheet } from "lucide-react";
import { api } from "../../lib/api";
import { isNativeApp } from "../../lib/native";
import { currency, today, type Catalog } from "../../lib/types";
import { useFeedback } from "./feedback";

type ListRow = {
  id: string;
  date: string;
  startTime: string;
  tourId: string;
  tourName: string;
  vehicle: string;
  plate: string;
  guideName: string;
  capacity: number;
  reservations: number;
  passengers: number;
  confirmedPassengers: number;
  missingId: number;
  missingBirthDate: number;
  birthDateRequired: boolean;
  paid: number;
  balance: number;
};
const TEMPLATES = [
  ["uetds", "U-ETDS"],
  ["operasyon", "Operasyon"],
] as const;
const shift = (days: number) =>
  new Date(Date.parse(today() + "T12:00:00Z") + days * 86400000)
    .toISOString()
    .slice(0, 10);
const shortDate = (s: string) =>
  new Date(s + "T12:00:00").toLocaleDateString("tr-TR", {
    day: "numeric",
    month: "short",
    weekday: "short",
  });

export function PassengerLists({ catalog }: { catalog: Catalog }) {
  const feedback = useFeedback();
  const [from, setFrom] = useState(today()),
    [to, setTo] = useState(shift(6)),
    [tourId, setTourId] = useState(""),
    [showEmpty, setShowEmpty] = useState(false),
    [rows, setRows] = useState<ListRow[] | null>(null),
    [loading, setLoading] = useState(false),
    [picked, setPicked] = useState<string[]>([]);
  const query = new URLSearchParams({
    from,
    ...(to ? { to } : {}),
    ...(tourId ? { tourId } : {}),
  }).toString();
  async function load() {
    setLoading(true);
    try {
      setRows(await api<ListRow[]>("/admin/passenger-lists?" + query));
    } catch (e) {
      feedback.error(e);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    if (from && (!to || from <= to)) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);
  const shown = (rows || []).filter((r) => showEmpty || r.passengers > 0);
  useEffect(() => {
    // Listede artık görünmeyen seferler seçimden düşer.
    setPicked((p) => p.filter((id) => shown.some((r) => r.id === id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, showEmpty]);
  const allPicked =
    shown.length > 0 && shown.every((r) => picked.includes(r.id));
  const fileLink = (template: string, ids: string[]) =>
    ids.length === 1
      ? `/api/admin/departures/${encodeURIComponent(ids[0])}/passengers.xlsx?template=${template}`
      : `/api/admin/passengers.xlsx?template=${template}&ids=${ids.map(encodeURIComponent).join(",")}`;
  const presets = [
    ["Bugün", today(), today()],
    ["Yarın", shift(1), shift(1)],
    ["7 gün", today(), shift(6)],
    ["30 gün", today(), shift(29)],
    ["Bugün ve sonrası", today(), ""],
  ] as const;
  const native = isNativeApp();
  return (
    <section className="passenger-lists">
      <p className="muted">
        Tarihleri seçin; o günlerdeki seferler aşağıda listelenir.{" "}
        <strong>U-ETDS</strong> dosyası U-ETDS'e yüklemek içindir (yalnız onaylı
        rezervasyonlar). <strong>Operasyon</strong> dosyasında doğum tarihi,
        alınma yeri ve saati, ödenen ve kalan tutar da yer alır. Dosyalar
        kişisel veri içerir; her indirme denetim kaydına yazılır.
      </p>
      <div
        className="status-filters"
        role="group"
        aria-label="Hazır tarih aralıkları"
      >
        {presets.map(([label, f, t]) => (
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
          <input
            type="date"
            value={from}
            max={to || undefined}
            onChange={(e) => setFrom(e.target.value)}
            required
          />
        </label>
        <label className="field">
          Bitiş
          <input
            type="date"
            value={to}
            min={from || undefined}
            onChange={(e) => setTo(e.target.value)}
          />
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
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={showEmpty}
            onChange={(e) => setShowEmpty(e.target.checked)}
          />
          <span>Yolcusu olmayan seferleri de göster</span>
        </label>
      </div>
      {loading && !rows && <p className="muted">Seferler yükleniyor…</p>}
      {from && to && from > to && (
        <p className="admin-empty">Başlangıç tarihi bitişten sonra olamaz.</p>
      )}
      {native && (
        <p className="muted">
          Excel dosyaları telefondaki uygulamadan inmez; panelin web sürümünü
          kullanın.
        </p>
      )}
      {rows && shown.length > 0 && (
        <div className="passenger-lists-bulk">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={allPicked}
              onChange={(e) =>
                setPicked(e.target.checked ? shown.map((r) => r.id) : [])
              }
            />
            <span>Tümünü seç</span>
          </label>
          <span className="muted">
            {picked.length
              ? `${picked.length} sefer seçildi`
              : "İndirmek istediğiniz seferleri işaretleyin"}
          </span>
          {!native &&
            picked.length > 0 &&
            TEMPLATES.map(([id, label]) => (
              <a
                key={id}
                className="btn btn-outline"
                href={fileLink(id, picked)}
              >
                <Download size={15} />
                Seçilenler · {label}
              </a>
            ))}
        </div>
      )}
      {rows && (
        <div className="desk-table-wrap">
          <table className="desk-table passenger-lists-table">
            <thead>
              <tr>
                <th aria-label="Seç" />
                <th>Tarih / saat</th>
                <th>Tur / araç</th>
                <th>Yolcu</th>
                <th>Ödenen / kalan</th>
                <th>Excel indir</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr
                  key={r.id}
                  className={picked.includes(r.id) ? "is-picked" : ""}
                >
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${r.tourName} ${r.date} ${r.startTime} seç`}
                      checked={picked.includes(r.id)}
                      onChange={(e) =>
                        setPicked((p) =>
                          e.target.checked
                            ? [...p, r.id]
                            : p.filter((x) => x !== r.id),
                        )
                      }
                    />
                  </td>
                  <td>
                    <strong>{shortDate(r.date)}</strong>
                    <small>{r.startTime}</small>
                  </td>
                  <td>
                    {r.tourName}
                    <small>
                      {[
                        r.vehicle,
                        r.plate,
                        r.guideName ? "Rehber: " + r.guideName : "",
                      ]
                        .filter(Boolean)
                        .join(" · ") || "Araç / rehber atanmadı"}
                    </small>
                  </td>
                  <td>
                    <strong>{r.passengers}</strong> / {r.capacity}
                    <small>
                      {r.confirmedPassengers} onaylı · {r.reservations}{" "}
                      rezervasyon
                    </small>
                    {r.missingId > 0 && (
                      <span className="list-missing">
                        {r.missingId} kimlik eksik
                      </span>
                    )}
                    {r.birthDateRequired && r.missingBirthDate > 0 && (
                      <span className="list-missing">
                        {r.missingBirthDate} doğum tarihi eksik
                      </span>
                    )}
                    {!r.missingId &&
                      !(r.birthDateRequired && r.missingBirthDate) &&
                      r.passengers > 0 && <small>Kimlikler tamam</small>}
                  </td>
                  <td>
                    {currency(r.paid)}
                    <small>Kalan {currency(r.balance)}</small>
                  </td>
                  <td>
                    <div className="list-files">
                      {!native &&
                        TEMPLATES.map(([id, label]) => (
                          <a
                            key={id}
                            className="btn btn-outline btn-sm"
                            href={fileLink(id, [r.id])}
                          >
                            <FileSpreadsheet size={14} />
                            {label}
                          </a>
                        ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length && (
            <p className="admin-empty">
              {rows.length
                ? "Bu aralıktaki seferlerde henüz yolcu yok."
                : "Bu aralıkta sefer yok."}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
