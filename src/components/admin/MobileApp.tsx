import { useEffect, useState } from "react";
import {
  BellRing,
  Check,
  Download,
  LoaderCircle,
  MapPin,
  MessageCircle,
  MonitorSmartphone,
  Phone,
  Printer,
  Share,
  Smartphone,
  UserCheck,
  Wallet,
  X,
} from "lucide-react";
import { api, post } from "../../lib/api";
import { currency, dateLabel, today as localToday } from "../../lib/types";
import {
  canInstallApp,
  checkAppUpdate,
  enablePush,
  installApp,
  isIos,
  isNativeApp,
  isStandalone,
  watchInstall,
  webPushSupported,
  type AppUpdate,
} from "../../lib/native";
import { Modal } from "../Modal";

type Device = {
  id: string;
  platform: string;
  label: string;
  createdAt: number;
  lastSeen: number;
};

const deviceName = (d: { platform?: string; label: string }) =>
  d.label || (d.platform === "web" ? "Tarayıcı" : "Android telefon");

// Tarayıcıda açılan paneli telefona/masaüstüne uygulama olarak ekleme.
function useInstall() {
  const [, render] = useState(0);
  useEffect(() => watchInstall(() => render((n) => n + 1)), []);
  const native = isNativeApp(),
    installed = !native && isStandalone();
  return {
    available: !native && !installed && (canInstallApp() || isIos()),
    canPrompt: canInstallApp(),
    ios: isIos(),
    installed,
  };
}
const INSTALL_DISMISS = "rota-install-dismissed";

// Panelin üstünde bir kez önerilir; "Şimdi değil" denince bir daha çıkmaz.
// Bilgisayarda gizlidir (admin.css); orada Hesabım sekmesinden yüklenir.
export function InstallBanner() {
  const install = useInstall();
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(INSTALL_DISMISS) === "1";
    } catch {
      return false;
    }
  });
  if (hidden || !install.available) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(INSTALL_DISMISS, "1");
    } catch {}
    setHidden(true);
  };
  return (
    <div className="app-update app-install" role="status">
      <MonitorSmartphone size={18} />
      <span>
        <strong>Paneli uygulama olarak ekleyin</strong>
        <small>
          {install.canPrompt
            ? "Ana ekrandan tek dokunuşla açılır, yeni rezervasyon bildirimleri gelir."
            : "Safari'de Paylaş düğmesine, sonra \"Ana Ekrana Ekle\"ye dokunun."}
        </small>
      </span>
      {install.canPrompt && (
        <button className="btn btn-small" onClick={() => installApp().then((ok) => ok && setHidden(true))}>
          <Download size={15} /> Yükle
        </button>
      )}
      <button className="icon-btn" onClick={dismiss} aria-label="Şimdi değil" title="Şimdi değil">
        <X size={16} />
      </button>
    </div>
  );
}

// Hesabım sekmesi: bu cihazın bildirim durumu ve kayıtlı cihazlar.
export function PushSettings({
  canReceive,
  onOpen,
}: {
  canReceive: boolean;
  onOpen: (path: string) => void;
}) {
  const [info, setInfo] = useState<{
      enabled: boolean;
      status?: string;
      statusReason?: string | null;
      devices: Device[];
    } | null>(null),
    [busy, setBusy] = useState(""),
    [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const native = isNativeApp();
  const load = () =>
    api<NonNullable<typeof info>>("/admin/devices")
      .then(setInfo)
      .catch((e) => setError(e.message));
  useEffect(() => {
    if (canReceive) load();
  }, [canReceive]);
  async function run(kind: "enable" | "test") {
    setBusy(kind);
    setError("");
    setMessage("");
    try {
      if (kind === "enable") {
        const state = await enablePush(onOpen);
        const text: Record<string, string> = {
          registered: native ? "Bu telefon bildirim alacak." : "Bu cihaz bildirim alacak.",
          unconfigured: "Bu uygulama sürümü bildirim servisine (Firebase) bağlı değil. Bildirimli yeni sürümü kurun.",
          denied: native
            ? "Bildirim izni verilmedi. Telefon ayarlarından Rota Kars Yönetim için bildirimlere izin verin."
            : "Bildirim izni engellendi. Adres çubuğundaki site ayarlarından (kilit simgesi) bildirimlere izin verin.",
          prompt: "Bildirim izni verilmedi. Yeniden deneyip \"İzin ver\"e dokunun.",
          "needs-install": "iPhone'da bildirim için önce paneli ana ekrana ekleyin (Paylaş → Ana Ekrana Ekle), sonra oradan açıp yeniden deneyin.",
          unsupported: "Bu tarayıcı bildirimleri desteklemiyor. Chrome, Edge, Firefox ya da Safari kullanın.",
        };
        (state === "registered" ? setMessage : setError)(text[state] || "Bildirim açılamadı.");
        await load();
      } else {
        const r = await post<{
          sent: number;
          removed?: number;
          devices?: number;
          errors?: { code: string; message: string; hint: string | null }[];
        }>("/admin/devices/test", {});
        if (r.errors?.length) {
          const e = r.errors[0];
          setError(`Gönderim başarısız (${e.code}). ${e.hint || e.message}`);
        } else if (r.removed && !r.sent)
          setError("Cihazın bildirim kaydı geçersizdi ve silindi. \"Bildirimleri aç\" ile yeniden kaydedin.");
        setMessage(
          r.sent
            ? `Test bildirimi ${r.sent} cihaza gönderildi. Birkaç saniye içinde düşmeli.`
            : r.devices
              ? ""
              : "Kayıtlı cihaz bulunamadı. Önce \"Bildirimleri aç\" düğmesine basın.",
        );
        await load();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  if (!canReceive)
    return (
      <section className="admin-section push-settings">
        <h2>
          <BellRing size={19} /> Bildirimler
        </h2>
        <p className="muted">
          Rezervasyon ve yorum bildirimleri yalnız sahip ve operasyon
          hesaplarına gönderilir.
        </p>
      </section>
    );
  return (
    <section className="admin-section push-settings">
      <h2>
        <BellRing size={19} /> Bildirimler
      </h2>
      <p className="muted">
        Yeni ön rezervasyon, iptal, gelen talep ve yeni Google yorumu anında
        telefonunuza ya da bilgisayarınıza düşer.
      </p>
      <InstallRow />
      {native && info && !info.enabled && (
        <p className="admin-banner" role="note">
          {info.status === "invalid"
            ? `Railway'deki FIREBASE_SERVICE_ACCOUNT okunamadı: ${info.statusReason}. Değeri yeniden girin (base64 önerilir).`
            : "Bildirim servisi sunucuda henüz ayarlı değil (Railway'de FIREBASE_SERVICE_ACCOUNT)."}
        </p>
      )}
      <div className="push-actions">
        {(native || webPushSupported() || isIos()) && (
          <button className="btn" onClick={() => run("enable")} disabled={Boolean(busy)}>
            {busy === "enable" ? <LoaderCircle className="spin" size={16} /> : <Smartphone size={16} />}
            {native ? "Bu telefonda bildirimleri aç" : "Bu cihazda bildirimleri aç"}
          </button>
        )}
        <button
          className="btn btn-outline"
          onClick={() => run("test")}
          disabled={Boolean(busy) || !info?.enabled || !info.devices.length}
        >
          {busy === "test" ? <LoaderCircle className="spin" size={16} /> : <BellRing size={16} />}
          Test bildirimi gönder
        </button>
      </div>
      {message && (
        <p className="notice-success" role="status">
          <Check size={16} /> {message}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {info && (
        <ul className="device-list">
          {info.devices.length === 0 && <li className="muted">Kayıtlı cihaz yok.</li>}
          {info.devices.map((d) => (
            <li key={d.id}>
              {d.platform === "web" ? <MonitorSmartphone size={16} /> : <Smartphone size={16} />}
              <span>
                <strong>{deviceName(d)}</strong>
                <small>Son görülme: {new Date(d.lastSeen).toLocaleString("tr-TR")}</small>
              </span>
            </li>
          ))}
        </ul>
      )}
      <TeamPush />
    </section>
  );
}

// Hesabım: uygulama olarak ekleme durumu (APK ve yüklü uygulamada gizlenir).
function InstallRow() {
  const install = useInstall();
  if (install.installed)
    return (
      <p className="notice-success" role="status">
        <Check size={16} /> Panel bu cihaza uygulama olarak yüklü.
      </p>
    );
  if (!install.available) return null;
  return (
    <div className="install-row">
      {install.canPrompt ? (
        <button className="btn btn-outline" onClick={() => installApp()}>
          <Download size={16} /> Uygulama olarak yükle
        </button>
      ) : (
        <p className="muted">
          <Share size={15} aria-hidden="true" /> iPhone'da Safari'nin Paylaş düğmesine, sonra "Ana Ekrana Ekle"ye
          dokunun. Bildirimler ana ekrandaki uygulamadan açılır.
        </p>
      )}
    </div>
  );
}

type TeamMember = {
  id: string;
  name: string;
  role: string;
  receives: boolean;
  devices: { id: string; platform?: string; label: string; lastSeen: number }[];
};
type TeamResult = { adminId: string; deviceId: string; label: string; outcome: string; code?: string; hint?: string | null };
const ROLE_NAMES: Record<string, string> = { owner: "Sahip", operations: "Operasyon", guide: "Rehber" };

// Yalnız sahip görür (sunucu diğer rollere 403 döner): kimin telefonu kayıtlı,
// herkese test gönderilince her telefon için sonuç.
function TeamPush() {
  const [team, setTeam] = useState<TeamMember[] | null>(null),
    [results, setResults] = useState<TeamResult[] | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const load = () =>
    api<{ team: TeamMember[] }>("/admin/devices/team")
      .then((d) => setTeam(d.team))
      .catch(() => setTeam(null));
  useEffect(() => {
    load();
  }, []);
  if (!team) return null;
  const outcome = (r?: TeamResult) =>
    !r
      ? null
      : r.outcome === "sent"
        ? "✓ Gönderildi"
        : r.outcome === "removed"
          ? "Kayıt geçersizdi, silindi: o cihazda bildirimleri yeniden açın"
          : `✗ ${r.code}${r.hint ? " · " + r.hint : ""}`;
  return (
    <div className="team-push" style={{ marginTop: 22, paddingTop: 16, borderTop: "1px solid var(--line)", display: "grid", gap: 10 }}>
      <h3 style={{ margin: 0, fontSize: 16 }}>Ekip bildirim durumu</h3>
      <p className="muted">
        Bildirimler sahip ve operasyon rolündekilerin kayıtlı cihazlarına gider. Cihazı listede yoksa o kişi kendi
        hesabıyla Hesabım → "Bildirimleri aç" demeli.
      </p>
      <ul className="device-list">
        {team.map((m) => (
          <li key={m.id} className="team-member">
            <span>
              <strong>
                {m.name} · {ROLE_NAMES[m.role] || m.role}
              </strong>
              {!m.receives && <small>Rehber rolü bildirim almaz.</small>}
              {m.receives && m.devices.length === 0 && <small className="error">Kayıtlı cihaz yok</small>}
              {m.devices.map((d) => {
                const r = results?.find((x) => x.deviceId === d.id);
                return (
                  <small key={d.id}>
                    {deviceName(d)} · son görülme {new Date(d.lastSeen).toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" })}
                    {r && <b style={{ color: r.outcome === "sent" ? "#2f6b3d" : "#b5462f" }}> · {outcome(r)}</b>}
                  </small>
                );
              })}
            </span>
          </li>
        ))}
      </ul>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button
        className="btn btn-outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            const r = await post<{ results: TeamResult[] }>("/admin/devices/test-team", {});
            setResults(r.results);
            await load();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <LoaderCircle className="spin" size={16} /> : <BellRing size={16} />}
        Tüm ekibe test gönder
      </button>
    </div>
  );
}

// Uygulamanın yeni sürümü varsa üstte uyarı (APK tek dokunuşla indirilir).
export function AppUpdateBanner() {
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  useEffect(() => {
    checkAppUpdate().then(setUpdate).catch(() => {});
  }, []);
  if (!update) return null;
  return (
    <div className={"app-update" + (update.required ? " required" : "")} role="status">
      <Download size={18} />
      <span>
        <strong>
          Uygulamanın yeni sürümü hazır ({update.version})
          {update.required ? " — güncelleme gerekli" : ""}
        </strong>
        {update.notes && <small>{update.notes}</small>}
      </span>
      <a className="btn btn-small" href={update.apkUrl} target="_blank" rel="noreferrer">
        Güncelle
      </a>
    </div>
  );
}

type PassengerData = {
  departure: {
    id: string;
    tourName: string;
    date: string;
    startTime: string;
    pickup: string;
    guideName: string | null;
  };
  bookings: {
    reference: string;
    status: string;
    name: string;
    phone: string;
    whatsapp: string | null;
    seats: number[];
    passengers: string[];
    passengerDetails?: { nationality: string; idNumber: string; gender: "K" | "E" }[];
    notes: string;
    transfer?: string;
    // Tura sonradan eklenen hizmetler (ör. havalimanı transferi), günüyle.
    extras?: string[];
    // Müşterinin yazdığı alınış yeri, çocuk bilgisi ve not (boş olabilir).
    pickupAddress?: string;
    children?: string;
    customerNote?: string;
    checkedIn: boolean;
    // Binen koltuklar (QR okutunca biletten gelir; listede koltuğa dokunarak düzeltilir).
    boardedSeats: number[];
    // Kapıda tahsil edilecek kalan tutar (kuruş).
    balanceDue?: number;
    ticketToken: string | null;
  }[];
};
const STATUS: Record<string, string> = {
  confirmed: "Onaylı",
  pending_agency: "Onay bekliyor",
  completed: "Tamamlandı",
  no_show: "Gelmedi",
};

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
// Rehbere/şoföre verilecek kâğıt liste: koltuk sırasıyla, imza sütunlu.
function printManifest(data: PassengerData) {
  const w = window.open("", "_blank", "width=900,height=700");
  if (!w) return;
  const d = data.departure,
    rows = data.bookings
      .flatMap((b) =>
        b.seats.map((seat, i) => ({
          seat,
          passenger: b.passengers[i] || b.name,
          identity: b.passengerDetails?.[i]?.idNumber
            ? `${b.passengerDetails[i].nationality === "TR" ? "T.C." : b.passengerDetails[i].nationality} ${b.passengerDetails[i].idNumber}`
            : "",
          contact: i === 0 ? `${b.name} · ${b.phone}` : "",
          reference: b.reference,
          status: STATUS[b.status] || b.status,
          pickup: i === 0 ? b.pickupAddress || "" : "",
          notes:
            i === 0
              ? [
                  b.notes,
                  b.transfer,
                  ...(b.extras || []),
                  b.children && "Çocuk: " + b.children,
                  b.customerNote && "Müşteri notu: " + b.customerNote,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "",
        })),
      )
      .sort((a, b) => a.seat - b.seat);
  w.document.write(`<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Yolcu listesi · ${esc(d.tourName)} · ${esc(d.date)}</title>
<style>body{font:13px/1.4 Arial,sans-serif;margin:24px;color:#111}h1{font-size:18px;margin:0 0 4px}p{margin:0 0 12px}
table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#eee}td.sign{width:110px}@media print{body{margin:10mm}}</style></head><body>
<h1>${esc(d.tourName)}</h1><p>${esc(dateLabel(d.date))} · ${esc(d.startTime)} · ${esc(d.pickup)} · Rehber: ${esc(d.guideName || "-")} · ${rows.length} yolcu</p>
<table><thead><tr><th>Koltuk</th><th>Yolcu</th><th>Kimlik</th><th>İrtibat</th><th>Alınış yeri</th><th>Referans</th><th>Durum</th><th>Not</th><th>İmza</th></tr></thead><tbody>
${rows.map((r) => `<tr><td>${r.seat}</td><td>${esc(r.passenger)}</td><td>${esc(r.identity)}</td><td>${esc(r.contact)}</td><td>${esc(r.pickup)}</td><td>${esc(r.reference)}</td><td>${esc(r.status)}</td><td>${esc(r.notes)}</td><td class="sign"></td></tr>`).join("")}
</tbody></table></body></html>`);
  w.document.close();
  // Satır içi betik CSP'ye takılır: yazdırma bu pencereden başlatılır.
  w.focus();
  setTimeout(() => w.print(), 150);
}

// Telefonda yolcu listesi: arama, WhatsApp ve biniş işaretleme.
export function PassengerList({ departureId, onClose }: { departureId: string; onClose: () => void }) {
  const [data, setData] = useState<PassengerData | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState("");
  const load = () =>
    api<PassengerData>(`/admin/departures/${encodeURIComponent(departureId)}/passengers`)
      .then(setData)
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, [departureId]);
  // seats verilmezse rezervasyondaki tüm koltuklar biner.
  async function checkIn(token: string, reference: string, seats?: number[]) {
    setBusy(reference);
    setError("");
    try {
      await post(`/admin/tickets/${encodeURIComponent(token)}/check-in`, seats ? { seats } : {});
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  const seatsTotal = data?.bookings.reduce((n, b) => n + b.seats.length, 0) || 0,
    boarded = data?.bookings.reduce((n, b) => n + (b.boardedSeats?.length ?? (b.checkedIn ? b.seats.length : 0)), 0) || 0,
    boardingDay = data?.departure.date === localToday();
  return (
    <Modal title="Yolcu listesi" onClose={onClose} wide>
      {!data && !error && (
        <p className="muted">
          <LoaderCircle className="spin" size={16} /> Liste yükleniyor…
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {data && (
        <div className="passenger-list">
          <header>
            <h2>{data.departure.tourName}</h2>
            <p>
              {dateLabel(data.departure.date)} · {data.departure.startTime} · {data.departure.pickup}
            </p>
            <p className="muted">
              {seatsTotal} yolcu · {boarded} bindi · Rehber: {data.departure.guideName || "atanmadı"}
            </p>
            {!isNativeApp() && data.bookings.length > 0 && (
              <button className="btn btn-outline btn-small" onClick={() => printManifest(data)}>
                <Printer size={15} /> Yazdır
              </button>
            )}
          </header>
          {data.bookings.length === 0 && <p className="muted">Bu seferde rezervasyon yok.</p>}
          {/* Şoför/rehber için: sefer bazında alınış yerleri tek listede. */}
          {data.bookings.some((b) => b.pickupAddress) && (
            <details className="pickup-summary">
              <summary>
                <MapPin size={15} aria-hidden="true" /> Alınış yerleri (
                {data.bookings.filter((b) => b.pickupAddress).length} /{" "}
                {data.bookings.length} rezervasyon)
              </summary>
              <ol>
                {data.bookings
                  .filter((b) => b.pickupAddress)
                  .map((b) => (
                    <li key={b.reference}>
                      <strong>{b.pickupAddress}</strong>
                      <small>
                        Koltuk {b.seats.join(", ")} · {b.name} · {b.phone}
                      </small>
                    </li>
                  ))}
              </ol>
              {data.bookings.some((b) => !b.pickupAddress) && (
                <p className="muted">
                  Alınış yeri yazmayan:{" "}
                  {data.bookings
                    .filter((b) => !b.pickupAddress)
                    .map((b) => b.name)
                    .join(", ")}
                </p>
              )}
            </details>
          )}
          <ul>
            {data.bookings.map((b) => (
              <li key={b.reference} className={b.checkedIn ? "boarded" : ""}>
                <div className="passenger-head">
                  <strong>
                    Koltuk {b.seats.join(", ")} · {b.name}
                  </strong>
                  <span className={"status-tag status-" + b.status}>{STATUS[b.status] || b.status}</span>
                </div>
                {/* Binişte kimlik eşleştirme: her koltuk, yolcu, kimliğin son haneleri ve biniş durumu.
                    Bugünün onaylı kaydında koltuğa dokunmak o yolcunun binişini açar/kapatır. */}
                <ul className="passenger-id-rows">
                  {b.seats.map((seat, i) => {
                    const p = b.passengerDetails?.[i],
                      on = (b.boardedSeats ?? (b.checkedIn ? b.seats : [])).includes(seat),
                      cells = (
                        <>
                          <span>{seat}</span>
                          <strong>{b.passengers[i] || b.name}</strong>
                          {p?.idNumber ? (
                            <small>
                              {p.nationality === "TR" ? "T.C." : p.nationality} …{p.idNumber.slice(-4)}
                            </small>
                          ) : (
                            <small />
                          )}
                          {b.checkedIn && (
                            <em className={on ? "is-on" : ""}>{on ? <Check size={14} aria-label="Bindi" /> : "—"}</em>
                          )}
                        </>
                      );
                    if (!(b.ticketToken && boardingDay))
                      return (
                        <li key={seat} className={on ? "is-on" : ""}>
                          {cells}
                        </li>
                      );
                    const current = b.boardedSeats ?? (b.checkedIn ? b.seats : []),
                      next = !b.checkedIn ? [seat] : on ? current.filter((n) => n !== seat) : [...current, seat];
                    return (
                      <li key={seat} className={on ? "is-on" : ""}>
                        <button
                          type="button"
                          aria-pressed={on}
                          aria-label={`Koltuk ${seat}, ${b.passengers[i] || b.name}: ${on ? "bindi, geri almak için dokunun" : "binmedi, bindirmek için dokunun"}`}
                          disabled={busy === b.reference}
                          onClick={() => checkIn(b.ticketToken!, b.reference, next)}
                        >
                          {cells}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {(b.balanceDue ?? 0) > 0 && (
                  <p className="passenger-due">
                    <Wallet size={14} aria-hidden="true" /> Tahsil edilecek: <strong>{currency(b.balanceDue!)}</strong>
                  </p>
                )}
                {b.pickupAddress && (
                  <p className="passenger-pickup">
                    <MapPin size={14} aria-hidden="true" /> {b.pickupAddress}
                  </p>
                )}
                {b.notes && <p className="passenger-notes">Not: {b.notes}</p>}
                {b.transfer && <p className="passenger-notes">{b.transfer}</p>}
                {b.extras?.map((x, i) => (
                  <p key={i} className="passenger-notes">
                    Ekstra: {x}
                  </p>
                ))}
                {b.children && (
                  <p className="passenger-notes">Çocuk: {b.children}</p>
                )}
                {b.customerNote && (
                  <p className="passenger-notes">
                    Müşteri notu: {b.customerNote}
                  </p>
                )}
                <small>{b.reference}</small>
                <div className="passenger-actions">
                  <a className="btn btn-outline btn-small" href={"tel:" + b.phone.replace(/[^\d+]/g, "")}>
                    <Phone size={15} /> Ara
                  </a>
                  {b.whatsapp && (
                    <a className="btn btn-outline btn-small" href={b.whatsapp} target="_blank" rel="noreferrer">
                      <MessageCircle size={15} /> WhatsApp
                    </a>
                  )}
                  {b.ticketToken && !b.checkedIn && (
                    <button
                      className="btn btn-small"
                      onClick={() => checkIn(b.ticketToken!, b.reference, b.seats)}
                      disabled={busy === b.reference}
                    >
                      {busy === b.reference ? <LoaderCircle className="spin" size={15} /> : <UserCheck size={15} />}
                      Bindi
                    </button>
                  )}
                  {b.checkedIn && (
                    <span className="boarded-tag">
                      <Check size={15} /> Bindi
                      {b.boardedSeats && b.boardedSeats.length < b.seats.length
                        ? ` · ${b.boardedSeats.length}/${b.seats.length}`
                        : ""}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}

type SessionRow = { current: boolean; createdAt: number; expiresAt: number; remember: boolean; device: string };
// Hesabım: açık oturumlar; telefon kaybolursa diğer tüm oturumlar tek dokunuşla kapatılır.
export function SessionList() {
  const [rows, setRows] = useState<SessionRow[] | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const load = () =>
    api<SessionRow[]>("/admin/me/sessions")
      .then(setRows)
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);
  const when = (t: number) => new Date(t).toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" });
  return (
    <section className="admin-section push-settings">
      <h2>
        <Smartphone size={19} /> Açık oturumlar
      </h2>
      <p className="muted">Bu hesapla giriş yapılmış cihazlar. Tanımadığınız bir oturum varsa hepsini kapatıp parolanızı değiştirin.</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <ul className="device-list">
        {rows?.map((s, i) => (
          <li key={i}>
            <Smartphone size={16} />
            <span>
              <strong>
                {s.device || "Cihaz"}
                {s.current ? " · bu cihaz" : ""}
              </strong>
              <small>
                Giriş {when(s.createdAt)} · {s.remember ? "hatırlanıyor, " : ""}bitiş {when(s.expiresAt)}
              </small>
            </span>
          </li>
        ))}
      </ul>
      {rows && rows.length > 1 && (
        <button
          className="btn btn-outline"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              const r = await post<{ removed: number }>("/admin/me/sessions/revoke-others", {});
              setMessage(`${r.removed} oturum kapatıldı.`);
              await load();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          Diğer tüm oturumları kapat
        </button>
      )}
      {message && (
        <p className="notice-success" role="status">
          <Check size={16} /> {message}
        </p>
      )}
    </section>
  );
}
