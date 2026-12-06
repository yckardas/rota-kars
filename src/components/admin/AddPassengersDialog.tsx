import { useEffect, useState, type FormEvent } from "react";
import { LoaderCircle, UserPlus } from "lucide-react";
import { api, post } from "../../lib/api";
import { currency, type Reservation, type Tour } from "../../lib/types";
import {
  defaultRooms,
  roomCapacity,
  roomsLabel,
  type Party,
  type RoomPlan,
} from "../../lib/stay";
import { Modal } from "../Modal";
import { SeatMap } from "../SeatMap";
import { useFeedback } from "./feedback";

// Alınmış rezervasyona yolcu ekleme (yolcu çıkarmanın tersi). Aynı seferde boş koltuk
// seçilir, yolcu adları yazılır; bedel seferin güncel fiyatıyla artar. Konaklamalı
// turda oda dağılımı ve çocuk sayısı bütün kayıt için yeniden seçilir. Kimlik
// bilgileri sonradan Yolcular sekmesinden tamamlanır (U-ETDS).
type Quote = {
  seats: number[];
  count: number;
  price: number;
  extra: number;
  subtotal: number;
  party: Party | null;
  transfer: { amount: number; tierLabel: string } | null;
  total: number;
  deposit: number;
  totalBefore: number;
  netPaid: number;
  balance: number;
};
type SeatData = {
  seats: { number: number; status: "occupied" | "available" | "closed" }[];
  vehicle: NonNullable<Reservation["vehicle"]>;
};
const t = (s: string, v?: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (_, k) => String(v?.[k] ?? ""));

export function AddPassengersDialog({
  booking: r,
  tour,
  onClose,
  onDone,
}: {
  booking: Reservation;
  tour?: Tour;
  onClose: () => void;
  onDone: () => Promise<void> | void;
}) {
  const feedback = useFeedback(),
    [seatData, setSeatData] = useState<SeatData | null>(null),
    [seats, setSeats] = useState<number[]>([]),
    [names, setNames] = useState<string[]>([]),
    [rooms, setRooms] = useState<RoomPlan | null>(null),
    [childCount, setChildCount] = useState(r.party?.childCount || 0),
    [quote, setQuote] = useState<Quote | null>(null),
    [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const roomsOn = Boolean(tour?.rooms?.enabled),
    childOn = Boolean(tour?.childPrice?.enabled),
    count = r.seats.length + seats.length;
  useEffect(() => {
    api<SeatData>(
      "/admin/departures/" + encodeURIComponent(r.departure_id) + "/seats",
    )
      .then(setSeatData)
      .catch((e) => setError((e as Error).message));
  }, [r.departure_id]);
  // Koltuk sayısı değişince ad alanları ve varsayılan oda dağılımı güncellenir.
  useEffect(() => {
    setNames((cur) => seats.map((_, i) => cur[i] || ""));
    setRooms(roomsOn && seats.length ? defaultRooms(count) : null);
    setChildCount((c) => Math.min(c, Math.max(0, count - 1)));
  }, [seats.length]);
  const party =
    roomsOn || childOn
      ? {
          ...(rooms && roomCapacity(rooms) === count ? { rooms } : {}),
          ...(childOn ? { childCount } : {}),
        }
      : undefined;
  const partyKey = JSON.stringify(party || null);
  useEffect(() => {
    setError("");
    if (!seats.length) return setQuote(null);
    let live = true;
    setLoading(true);
    post<Quote>(`/admin/reservations/${r.reference}/addition-quote`, {
      seats,
      ...(party ? { party } : {}),
    })
      .then((q) => live && setQuote(q))
      .catch((e) => {
        if (!live) return;
        setQuote(null);
        setError((e as Error).message);
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [r.reference, seats.join(","), partyKey]);
  const toggle = (n: number) =>
    setSeats((cur) =>
      cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n],
    );
  // Bu rezervasyonun koltukları planda seçili gibi değil, dolu görünür.
  const mapSeats = seatData?.seats || [];
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!quote) return;
    if (names.some((n) => n.trim().length < 2))
      return setError("Her eklenen yolcu için ad soyad yazın.");
    if (rooms && roomCapacity(rooms) !== count)
      return setError(`Oda dağılımı ${count} yolcuya göre olmalı.`);
    const ok = await feedback.confirm({
      title: `${seats.length} yolcu eklensin mi?`,
      body: `Koltuk ${seats.join(", ")} bu rezervasyona eklenir, toplam ${currency(quote.totalBefore)} → ${currency(quote.total)} olur ve müşteriye e-posta gider.`,
      confirmLabel: "Yolcu ekle",
    });
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      await post(`/admin/reservations/${r.reference}/add-passengers`, {
        seats,
        passengers: names.map((n) => n.trim()),
        ...(party ? { party } : {}),
      });
      feedback.ok(
        `${names.map((n) => n.trim()).join(", ")} rezervasyona eklendi.`,
      );
      await onDone();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={"Yolcu ekle · " + r.reference} onClose={onClose}>
      <form
        className="admin-editor cancel-dialog add-passengers"
        onSubmit={submit}
      >
        <p className="form-hint">
          Aynı seferde boş koltuk seçin. Yeni yolcular seferin güncel fiyatıyla
          eklenir; kimlik bilgilerini sonra Yolcular sekmesinden
          tamamlayabilirsiniz.
        </p>
        {!seatData && !error && (
          <p className="muted">
            <LoaderCircle className="spin" size={15} /> Koltuklar yükleniyor…
          </p>
        )}
        {seatData && (
          <SeatMap
            vehicle={seatData.vehicle}
            seats={mapSeats}
            selected={seats}
            onSelect={(n) => !r.seats.includes(n) && toggle(n)}
          />
        )}
        {seats.length > 0 && (
          <fieldset>
            <legend>Eklenen yolcular</legend>
            {[...seats].map((seat, i) => (
              <label className="field" key={seat}>
                Koltuk {seat} · ad soyad
                <input
                  value={names[i] || ""}
                  maxLength={120}
                  required
                  autoComplete="off"
                  onChange={(e) =>
                    setNames((cur) =>
                      cur.map((n, j) => (j === i ? e.target.value : n)),
                    )
                  }
                />
              </label>
            ))}
          </fieldset>
        )}
        {seats.length > 0 && (roomsOn || childOn) && (
          <fieldset className="form-grid">
            <legend>Konaklama ve çocuk ({count} yolcu, bütün kayıt)</legend>
            {childOn && (
              <label className="field">
                Koltuklu çocuk sayısı
                <input
                  type="number"
                  min={0}
                  max={Math.max(0, count - 1)}
                  value={childCount}
                  onChange={(e) =>
                    setChildCount(
                      Math.max(
                        0,
                        Math.min(
                          count - 1,
                          Math.round(Number(e.target.value) || 0),
                        ),
                      ),
                    )
                  }
                />
              </label>
            )}
            {rooms &&
              (["double", "triple", "single"] as const).map((k) => (
                <label className="field" key={k}>
                  {k === "double"
                    ? "Çift kişilik oda"
                    : k === "triple"
                      ? "Üç kişilik oda"
                      : "Tek kişilik oda"}
                  <input
                    type="number"
                    min={0}
                    max={count}
                    value={rooms[k]}
                    onChange={(e) =>
                      setRooms({
                        ...rooms,
                        [k]: Math.max(
                          0,
                          Math.min(
                            count,
                            Math.round(Number(e.target.value) || 0),
                          ),
                        ),
                      })
                    }
                  />
                </label>
              ))}
            {rooms && roomCapacity(rooms) !== count && (
              <small className="error">
                Odalar {roomCapacity(rooms)} kişilik; {count} yolcuya göre
                düzenleyin.
              </small>
            )}
          </fieldset>
        )}
        {loading && !quote && (
          <p className="muted">
            <LoaderCircle className="spin" size={15} /> Hesaplanıyor…
          </p>
        )}
        {quote && (
          <p className="form-hint">
            Eklenen bedel <strong>{currency(quote.extra)}</strong>
            {quote.party?.rooms && <> ({roomsLabel(quote.party.rooms, t)})</>}.
            Toplam {currency(quote.totalBefore)} →{" "}
            <strong>{currency(quote.total)}</strong>. Net tahsilat{" "}
            {currency(quote.netPaid)}, kalan{" "}
            <strong>{currency(quote.balance)}</strong>. Kalan tutar için
            Tahsilat sekmesini ya da ödeme bağlantısını kullanın.
          </p>
        )}
        <div className="flow-error" role="alert">
          {error}
        </div>
        <div className="flow-actions">
          <button type="button" className="text-link" onClick={onClose}>
            Vazgeç
          </button>
          <button
            className="btn btn-small"
            disabled={busy || !quote || loading}
          >
            {busy ? (
              <LoaderCircle className="spin" size={15} />
            ) : (
              <UserPlus size={15} />
            )}{" "}
            {seats.length > 1 ? `${seats.length} yolcu ekle` : "Yolcu ekle"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
