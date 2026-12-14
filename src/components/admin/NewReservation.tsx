import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Check, LoaderCircle, MessageCircle, Ticket } from "lucide-react";
import { api, post } from "../../lib/api";
import {
  currency,
  dateLabel,
  today,
  type Catalog,
  type Departure,
  type Reservation,
  type Seat,
  type Vehicle,
} from "../../lib/types";
import { Modal } from "../Modal";
import { InvoiceFields } from "../InvoiceFields";
import { individualInvoice, invoiceBody, invoiceValid } from "../../lib/invoice-info";
import type { InvoiceInfo } from "../../lib/types";
import { SeatMap } from "../SeatMap";
import { groupSizes, vehicleTag } from "./vehicleGroup";
import { PassengerIdFields, detailFrom, emptyId, idProblem, type IdDraft } from "./PassengerIdFields";
import { useFeedback } from "./feedback";
import { DiscountFields, discountBody, discountFromDraft, emptyDiscount, reasonOk, type DiscountDraft } from "./DiscountFields";

const waNumber = (phone: string) => {
  const digits = phone.replace(/\D/g, "");
  const intl = digits.startsWith("90") ? digits : digits.replace(/^0/, "90");
  return intl.length >= 11 ? intl : "";
};

// Telefon/WhatsApp ile gelen müşteri için panelden rezervasyon: seçilen koltuklar
// sitede satıştan düşer (koltuk kapatma). Seferler listesinden açılınca sefer seçili gelir.
// Gelen talepten açılınca müşteri bilgisi dolu gelir; turu ve tarihi tutan sefer seçilir.
export type ReservationPrefill = {
  name: string;
  phone: string;
  email: string;
  tourId?: string;
  date?: string;
  guests?: number;
  notes?: string;
};
export function NewReservation({
  catalog,
  initialDepartureId = "",
  prefill,
  onClose,
  onCreated,
}: {
  catalog: Catalog;
  initialDepartureId?: string;
  prefill?: ReservationPrefill;
  onClose: () => void;
  onCreated: (created: Reservation) => void;
}) {
  const feedback = useFeedback();
  const [departures, setDepartures] = useState<Departure[]>([]),
    [departureId, setDepartureId] = useState(initialDepartureId),
    // Koltuk numarasına göre kimlik taslağı; koltuk kaldırılıp yeniden seçilince korunur.
    [ids, setIds] = useState<Record<number, IdDraft>>({}),
    [seatData, setSeatData] = useState<{ seats: Seat[]; vehicle: Vehicle } | null>(null),
    [selected, setSelected] = useState<number[]>([]),
    [name, setName] = useState(prefill?.name || ""),
    [invoice, setInvoice] = useState<InvoiceInfo>(individualInvoice),
    [passengers, setPassengers] = useState<string[]>([]),
    [paymentMode, setPaymentMode] = useState<"on_tour" | "deposit" | "full">("on_tour"),
    [paid, setPaid] = useState(false),
    [amount, setAmount] = useState(""),
    [method, setMethod] = useState<"cash" | "bank_transfer" | "pos">("cash"),
    [confirm, setConfirm] = useState(true),
    // Manuel indirim (isteğe bağlı): tutar girilirse açıklama zorunlu.
    [discount, setDiscount] = useState<DiscountDraft>(emptyDiscount),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [result, setResult] = useState<Reservation | null>(null);
  useEffect(() => {
    api<Departure[]>("/admin/departures")
      // Talep toplayan tarihe rezervasyon yazılmaz; önce "Satışa aç".
      .then((rows) => {
        const open = rows.filter((d) => d.date >= today() && !d.demand);
        setDepartures(open);
        // Talepteki tur ve tarihte açık sefer varsa o seçilir.
        if (!initialDepartureId && prefill?.tourId && prefill.date) {
          // Aynı tarihte birden çok araç varsa boş koltuğu olan ilk araç seçilir.
          const same = open.filter((d) => d.tour_id === prefill.tourId && d.date === prefill.date),
            match = same.find((d) => (d.available ?? 1) > 0) || same[0];
          if (match) setDepartureId(match.id);
        }
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    setSelected([]);
    setSeatData(null);
    if (!departureId) return;
    api<{ seats: Seat[]; vehicle: Vehicle }>(`/admin/departures/${encodeURIComponent(departureId)}/seats`)
      .then(setSeatData)
      .catch((e) => setError(e.message));
  }, [departureId]);
  const sizes = groupSizes(departures);
  const departure = departures.find((d) => d.id === departureId),
    // Tur bedeli (indirim öncesi) ve indirimli toplam: kapora, tahsilat ve düğme indirimli toplamla.
    subtotal = (departure?.price || 0) * selected.length,
    discountCalc = discountFromDraft(discount, subtotal),
    discountAmount = discountCalc && discountCalc.amount >= 1 && discountCalc.amount <= subtotal ? discountCalc.amount : 0,
    total = subtotal - discountAmount,
    tourName = (id: string) => catalog.tours.find((t) => t.id === id)?.name || id;
  // Yolcu adı alanları koltuk sayısını izler; ilki iletişim kişisiyle dolar.
  const names = useMemo(
    () => selected.map((_, i) => passengers[i] ?? (i === 0 ? name : "")),
    [selected, passengers, name],
  );
  const toggleSeat = (n: number) =>
    setSelected((cur) => (cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n].sort((a, b) => a - b)));
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const drafts = selected.map((seat) => ids[seat] || emptyId),
      problem = drafts.map((d, i) => idProblem(d, `Koltuk ${selected[i]}`)).find(Boolean);
    if (problem) return setError(problem);
    const discountPayload = discount.value.trim() ? discountBody(discount, subtotal) : null;
    if (discount.value.trim()) {
      if (!discountPayload || !discountAmount)
        return setError(`Geçerli bir indirim girin (en çok tur bedeli ${currency(subtotal)}).`);
      if (!reasonOk(discount.reason)) return setError("İndirim açıklaması en az 5 karakter olmalı.");
    }
    const amountKurus = Math.round(Number(String(amount).replace(",", ".")) * 100),
      paidKurus = paid && amountKurus > 0 ? amountKurus : 0,
      pct = catalog.payment?.depositPercent ?? 30,
      required = paymentMode === "on_tour" ? 0 : paymentMode === "full" ? total : Math.round((total * pct) / 100);
    // Hemen onayda tahsilat kaporanın altındaysa acente uyarıyı görüp yine de ilerleyebilir.
    let belowDeposit = false;
    if (confirm && paidKurus < required) {
      const rule = paymentMode === "full" ? "tam ödeme" : `%${pct}`,
        label = paymentMode === "full" ? "tam ödeme" : `${rule} kapora`;
      belowDeposit = await feedback.confirm({
        title: `Tahsilat ${label} tutarının altında`,
        body: `Girilen tahsilat ${currency(paidKurus)}, gereken ${label} ${currency(required)}. Girilen tutar ${rule} kuralının altında kalıyor; yine de ilerlemek istiyor musunuz? Kalan ${currency(total - paidKurus)} borç olarak görünür.`,
        confirmLabel: "Evet, kaydet ve onayla",
      });
      if (!belowDeposit) return;
    }
    if (!invoiceValid(invoice)) return setError("Fatura bilgilerini kontrol edin.");
    setBusy(true);
    setError("");
    try {
      const r = await post<Reservation>("/admin/reservations", {
        departureId,
        seats: selected,
        name: name.trim(),
        phone: String(f.get("phone") || "").trim(),
        email: String(f.get("email") || "").trim(),
        ...invoiceBody(invoice),
        passengers: names.map((n) => n.trim()),
        passengerDetails: drafts.map(detailFrom),
        paymentMode,
        notes: String(f.get("notes") || "").trim(),
        ...(paidKurus ? { payment: { amount: paidKurus, method } } : {}),
        ...(discountPayload ? { discount: discountPayload } : {}),
        confirm,
        belowDeposit,
      });
      setResult(r);
      onCreated(r);
    } catch (e) {
      setError((e as Error).message);
      if (departureId)
        api<{ seats: Seat[]; vehicle: Vehicle }>(`/admin/departures/${encodeURIComponent(departureId)}/seats`)
          .then(setSeatData)
          .catch(() => {});
    } finally {
      setBusy(false);
    }
  }
  if (result) {
    const wa = waNumber(result.phone);
    const text = `Merhaba ${result.name}, Rota Kars rezervasyonunuz: ${result.reference} · ${tourName(result.tourId)} · ${dateLabel(result.date)} ${result.start_time || ""}. Koltuk: ${result.seats.join(", ")}. Biletiniz: ${result.ticketUrl}`;
    return (
      <Modal title="Rezervasyon eklendi" onClose={onClose}>
        <div className="request-success">
          <div className="success-icon">
            <Check />
          </div>
          <h2>{result.status === "confirmed" ? "Rezervasyon onaylandı." : "Ön rezervasyon kaydedildi."}</h2>
          <strong className="reference">{result.reference}</strong>
          <p>
            {tourName(result.tourId)} · {dateLabel(result.date)} · Koltuk {result.seats.join(", ")}
          </p>
          {result.qrDataUrl && <img src={result.qrDataUrl} alt="Bilet QR kodu" width={160} height={160} />}
          <div className="push-actions">
            {wa && (
              <a
                className="btn"
                href={`https://wa.me/${wa}?text=${encodeURIComponent(text)}`}
                target="_blank"
                rel="noreferrer"
              >
                <MessageCircle size={16} /> Bileti WhatsApp'tan gönder
              </a>
            )}
            <button className="btn btn-outline" onClick={onClose}>
              Kapat
            </button>
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="Yeni rezervasyon · telefon / WhatsApp" onClose={onClose} wide>
      <form className="admin-editor new-reservation" onSubmit={submit}>
        <p className="muted">
          Telefon veya WhatsApp ile satılan koltukları kapatın: seçtiğiniz koltuklar sitede satıştan düşer. Yolcu,
          kimlik ve ödeme bilgisini girin. Online satışı kapanmış seferlere ve satışa kapalı (çizgili) koltuklara da
          yazabilirsiniz.
        </p>
        <label className="field">
          Sefer
          <select value={departureId} onChange={(e) => setDepartureId(e.target.value)} required>
            <option value="">Sefer seçin</option>
            {departures.map((d) => (
              <option key={d.id} value={d.id}>
                {tourName(d.tour_id)} · {dateLabel(d.date)} {d.start_time}
                {vehicleTag(d, sizes) ? " · " + vehicleTag(d, sizes) : ""} · {d.available} boş
                {d.closed ? ` · ${d.closed} satışa kapalı` : ""}
                {d.active ? "" : " · satış kapalı"}
              </option>
            ))}
          </select>
        </label>
        {seatData && (
          <div className="new-reservation-seats">
            <SeatMap vehicle={seatData.vehicle} seats={seatData.seats} selected={selected} onSelect={toggleSeat} />
            <p className="muted">
              {selected.length
                ? `Seçilen koltuk: ${selected.join(", ")} · Tutar ${currency(subtotal)}` +
                  (discountAmount ? ` · İndirimli ${currency(total)}` : "")
                : "Koltuk seçin."}
              {prefill?.guests ? ` Talepte ${prefill.guests} kişi.` : ""}
            </p>
          </div>
        )}
        <div className="form-grid">
          <label className="field">
            Ad soyad (iletişim kişisi)
            <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={100} autoComplete="off" />
          </label>
          <label className="field">
            Telefon
            <input name="phone" type="tel" inputMode="tel" required minLength={10} maxLength={24} autoComplete="off" defaultValue={prefill?.phone} />
          </label>
          <label className="field">
            E-posta (isteğe bağlı)
            <input name="email" type="email" maxLength={254} autoComplete="off" defaultValue={prefill?.email} />
          </label>
        </div>
        <InvoiceFields value={invoice} onChange={setInvoice} idPrefix="new-reservation" panel />
        {selected.length > 0 && (
          <fieldset className="passenger-fields">
            <legend>Yolcular</legend>
            <p className="muted">
              Kimlik bilgisi U-ETDS bildirimi için gerekir. Telefonda alınamadıysa boş bırakın; rezervasyon kartından
              sefere kadar tamamlayabilirsiniz.
            </p>
            {selected.map((seat, i) => (
              <div className="passenger-entry" key={seat}>
                <label className="field">
                  Koltuk {seat} · ad soyad
                  <input
                    value={names[i]}
                    onChange={(e) => {
                      const next = [...names];
                      next[i] = e.target.value;
                      setPassengers(next);
                    }}
                    required
                    minLength={2}
                    maxLength={100}
                  />
                </label>
                <PassengerIdFields
                  name={"new-gender-" + seat}
                  value={ids[seat] || emptyId}
                  onChange={(next) => setIds((cur) => ({ ...cur, [seat]: next }))}
                />
              </div>
            ))}
          </fieldset>
        )}
        {selected.length > 0 && (
          <fieldset className="passenger-fields">
            <legend>İndirim (isteğe bağlı)</legend>
            <DiscountFields value={discount} onChange={setDiscount} base={subtotal} max={subtotal} name="new-reservation-discount" />
          </fieldset>
        )}
        <fieldset className="choice-row">
          <legend>Ödeme</legend>
          {(
            [
              ["on_tour", "Turda ödenecek"],
              ["deposit", "Kapora"],
              ["full", "Tam ödeme"],
            ] as const
          ).map(([id, label]) => (
            <label key={id} className="checkbox-label">
              <input type="radio" name="paymentMode" checked={paymentMode === id} onChange={() => setPaymentMode(id)} />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
        <label className="checkbox-label">
          <input type="checkbox" checked={paid} onChange={(e) => setPaid(e.target.checked)} />
          <span>Ödeme alındı (tahsilat kaydı oluştur)</span>
        </label>
        {paid && (
          <div className="form-grid">
            <label className="field">
              Tahsil edilen tutar (TL)
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required placeholder={total ? String(total / 100) : ""} />
            </label>
            <label className="field">
              Yöntem
              <select value={method} onChange={(e) => setMethod(e.target.value as "cash" | "bank_transfer" | "pos")}>
                <option value="cash">Nakit</option>
                <option value="bank_transfer">Havale / EFT</option>
                <option value="pos">Kredi kartı (POS)</option>
              </select>
            </label>
          </div>
        )}
        <label className="checkbox-label">
          <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
          <span>Hemen onayla (tahsilat kaporanın altındaysa önce uyarı gösterilir)</span>
        </label>
        <label className="field">
          Not (isteğe bağlı)
          <textarea name="notes" maxLength={500} rows={2} placeholder="Ör. otelden alınacak, çocuk koltuğu" defaultValue={prefill?.notes} />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn block" disabled={busy || !departureId || !selected.length}>
          {busy ? <LoaderCircle className="spin" size={17} /> : <Ticket size={17} />}
          Koltukları kapat ve kaydet{total ? ` · ${currency(total)}` : ""}
        </button>
      </form>
    </Modal>
  );
}
