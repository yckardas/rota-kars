import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, LoaderCircle, Save } from "lucide-react";
import { api, post } from "../../lib/api";
import {
  currency,
  dateLabel,
  REMINDER_DAY_OPTIONS,
  reminderLabel,
  type Catalog,
  type ExternalJob,
  type Reservation,
} from "../../lib/types";
import { companyNames } from "../../lib/external";
import { toKurus, parseTl, tlText } from "../../lib/money";
import { Modal } from "../Modal";
import { InvoiceFields } from "../InvoiceFields";
import {
  individualInvoice,
  invoiceBody,
  invoiceFromRecord,
  invoiceValid,
} from "../../lib/invoice-info";
import type { InvoiceInfo } from "../../lib/types";
import { useFeedback } from "./feedback";

// Özel iş: turdan bağımsız, serbest alanlı ve serbest fiyatlı kayıt (özel transfer, kiralık
// araç, diğer). `job` verilirse düzenleme; yoksa yeni iş (gelen talepten açılırsa `prefill`).
// Fiyat formda TL girilir, sunucuya kuruş gider. Düzenlemede tutar net tahsilatın altına
// inerse fazla tahsilat için iade önerilir (üst sınırı sunucu da uygular).
export type CustomJobPrefill = {
  name: string;
  phone: string;
  email: string;
  date?: string;
  notes?: string;
  requestId?: string;
};
type JobType = "private_transfer" | "vehicle_rental" | "other";
type Mode = "on_tour" | "deposit" | "full";
type PayMethod = "cash" | "bank_transfer" | "pos";
type RefundMethod = "card" | "bank_transfer" | "cash" | "pos" | "later";
type CardInfo = {
  netPaid: number;
  card: { paid: number; enabled: boolean; blocked: boolean };
  canRefundCard: boolean;
};
type EditResult = {
  reservation: Reservation;
  refund: { status: string; amount: number; message: string } | null;
  refundable: number;
};
const TYPES: [JobType, string][] = [
  ["private_transfer", "Özel transfer"],
  ["vehicle_rental", "Kiralık araç"],
  ["other", "Diğer"],
];
const MODES: [Mode, string][] = [
  ["on_tour", "Araçta / elden"],
  ["deposit", "Kapora"],
  ["full", "Tam ödeme"],
];
const MAX_KURUS = 100000000;

export function CustomJobDialog({
  catalog,
  job,
  prefill,
  onClose,
  onDone,
}: {
  catalog: Catalog;
  job?: Reservation;
  prefill?: CustomJobPrefill;
  onClose: () => void;
  onDone: (saved: Reservation) => Promise<void> | void;
}) {
  const feedback = useFeedback(),
    cj = job?.custom_job,
    editing = Boolean(job);
  // Elle iadenin tekrar koruması: pencere açıkken aynı kimlik gider.
  const [refundId] = useState(() => crypto.randomUUID());
  const [type, setType] = useState<JobType>(cj?.type || "private_transfer"),
    [title, setTitle] = useState(cj?.title || ""),
    [startDate, setStartDate] = useState(job?.date || prefill?.date || ""),
    [startTime, setStartTime] = useState(job?.start_time || ""),
    [endDate, setEndDate] = useState(cj?.endDate || ""),
    [endTime, setEndTime] = useState(cj?.endTime || ""),
    [pickup, setPickup] = useState(cj?.pickup || job?.pickup || ""),
    [destination, setDestination] = useState(cj?.destination || ""),
    [pax, setPax] = useState(String(job?.pax || 1)),
    [vehicle, setVehicle] = useState(cj?.vehicle || ""),
    // Ekip bildirimi (yönetim uygulamasına): işten kaç gün önce; varsayılan 3.
    [reminderDays, setReminderDays] = useState(cj?.reminderDays ?? 3),
    // Dış transfer: iş başka firmaya / şoföre verildiyse ona ödenen tutar (ciroya girmez).
    [external, setExternal] = useState(Boolean(cj?.externalCost)),
    [externalAmount, setExternalAmount] = useState(cj?.externalCost ? String(cj.externalCost / 100) : ""),
    [externalCompany, setExternalCompany] = useState(cj?.externalCompany || ""),
    // Daha önce iş verilen firmalar (yazarken öneri; aynı firma tek adla toplansın).
    [companies, setCompanies] = useState<string[]>([]),
    // Düzenlemede tutar indirimsiz bedeldir (subtotal); manuel indirim sunucuda düşülür.
    [amount, setAmount] = useState(
      job ? String((job.subtotal ?? job.total) / 100) : "",
    ),
    [paymentMode, setPaymentMode] = useState<Mode>(
      job?.payment_mode || "on_tour",
    ),
    [name, setName] = useState(job?.name || prefill?.name || ""),
    [phone, setPhone] = useState(job?.phone || prefill?.phone || ""),
    [email, setEmail] = useState(job?.email || prefill?.email || ""),
    [initialInvoice] = useState<InvoiceInfo>(() =>
      invoiceFromRecord(job?.invoice_info),
    ),
    [invoice, setInvoice] = useState<InvoiceInfo>(initialInvoice),
    [notes, setNotes] = useState(
      job?.notes || (prefill?.notes || "").slice(0, 500),
    ),
    [customerNote, setCustomerNote] = useState(job?.customer_note || ""),
    [lang, setLang] = useState<"tr" | "en">(job?.lang || "tr"),
    // Yeni işte isteğe bağlı tahsilat ve hemen onay.
    [paid, setPaid] = useState(false),
    [paidAmount, setPaidAmount] = useState(""),
    [payMethod, setPayMethod] = useState<PayMethod>("cash"),
    [confirm, setConfirm] = useState(true),
    // Düzenlemede müşteriye "Rezervasyonunuz güncellendi." e-postası ve iade.
    [notify, setNotify] = useState(true),
    [cardInfo, setCardInfo] = useState<CardInfo | null>(null),
    [refundMethod, setRefundMethod] = useState<RefundMethod>("later"),
    [refundAmount, setRefundAmount] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [result, setResult] = useState<Reservation | null>(null);
  // Düzenlemede girilen tutar indirimsiz bedeldir; manuel indirim sunucuda düşülür
  // (yeni toplam = tutar − indirim). Fazla tahsilat ve kalan borç yeni toplamla hesaplanır.
  const total = toKurus(amount),
    discount = editing ? Number(job?.manual_discount_amount) || 0 : 0,
    newTotal = total - discount,
    netPaid = Number(job?.net_paid) || 0,
    refundable =
      editing && total > 0 && newTotal >= 0
        ? Math.max(0, netPaid - newTotal)
        : 0;
  useEffect(() => {
    if (!external) return;
    api<ExternalJob[]>("/admin/external-jobs")
      .then((rows) => setCompanies(companyNames(rows)))
      .catch(() => setCompanies([]));
  }, [external]);
  // Kartla tahsilat varsa karta iade seçeneği için iptal hesabındaki kart bilgisi alınır.
  useEffect(() => {
    if (!job || refundable <= 0 || cardInfo) return;
    api<CardInfo>("/admin/reservations/" + job.reference + "/cancel-quote")
      .then(setCardInfo)
      .catch(() => setCardInfo(null));
  }, [refundable > 0]);
  const cardAvailable = Boolean(
    cardInfo &&
    cardInfo.card.paid > 0 &&
    cardInfo.card.enabled &&
    cardInfo.canRefundCard,
  );
  // Kullanıcı iade yöntemini kendisi seçtiyse ("sonra" dahil) sonradan değişmez.
  const refundTouched = useRef(false);
  useEffect(() => {
    if (refundable <= 0) return setRefundMethod("later");
    setRefundMethod((m) =>
      m === "card" && !cardAvailable
        ? "bank_transfer"
        : refundTouched.current
          ? m
          : cardAvailable
            ? "card"
            : "bank_transfer",
    );
  }, [refundable > 0, cardAvailable]);
  useEffect(() => {
    setRefundAmount(refundable > 0 ? String(refundable / 100) : "");
  }, [refundable]);
  const refundCents =
      Math.round(Number(String(refundAmount).replace(",", ".")) * 100) || 0,
    refunding = refundable > 0 && refundMethod !== "later" && refundCents > 0;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (total <= 0) return setError("Tutar sıfırdan büyük olmalı.");
    if (total > MAX_KURUS)
      return setError("Tutar en çok 1.000.000 ₺ olabilir.");
    if (newTotal < 0)
      return setError(
        `Tutar indirimden (${currency(discount)}) küçük olamaz; önce indirimi geri alın.`,
      );
    const externalCost = external ? toKurus(externalAmount) : 0;
    if (external && externalCost <= 0)
      return setError("Dış transfere verilen tutarı yazın.");
    if (externalCost > total)
      return setError("Dış transfere verilen tutar işin fiyatını aşamaz.");
    const people = Math.round(Number(pax));
    if (!Number.isFinite(people) || people < 1 || people > 60)
      return setError("Kişi sayısı 1 ile 60 arasında olmalı.");
    const paidKurus = paid ? toKurus(paidAmount) : 0;
    if (!editing && paid && paidKurus <= 0)
      return setError("Tahsil edilen tutar sıfırdan büyük olmalı.");
    if (refunding && (refundCents > refundable || refundCents <= 0))
      return setError(
        "İade tutarı en çok " + currency(refundable) + " olabilir.",
      );
    if (!invoiceValid(invoice))
      return setError("Fatura bilgilerini kontrol edin.");
    // Düzenlemede yalnız değiştiyse gönderilir (kilitli faturada aynı değer sorun çıkarmaz);
    // şirketten bireysele dönüş açıkça bireysel olarak gönderilir.
    const asBody = (v: InvoiceInfo) =>
      invoiceBody(v).invoiceInfo ?? individualInvoice;
    const invoicePart = job
      ? JSON.stringify(asBody(invoice)) !==
        JSON.stringify(asBody(initialInvoice))
        ? { invoiceInfo: asBody(invoice) }
        : {}
      : invoiceBody(invoice);
    const fields = {
      ...invoicePart,
      type,
      title: title.trim(),
      startDate,
      startTime,
      endDate,
      endTime,
      pickup: pickup.trim(),
      destination: destination.trim(),
      pax: people,
      vehicle: vehicle.trim(),
      reminderDays,
      externalCost,
      externalCompany: external ? externalCompany.trim() : "",
      amount: total,
      paymentMode,
      name: name.trim(),
      phone: phone.trim(),
      email: email.trim(),
      notes: notes.trim(),
      customerNote: customerNote.trim(),
      lang,
    };
    setError("");
    if (job) {
      const refund = refunding
        ? {
            amount: refundCents,
            method: refundMethod as Exclude<RefundMethod, "later">,
            ...(refundMethod === "card"
              ? {}
              : {
                  note: String(
                    new FormData(e.currentTarget).get("externalReference") ||
                      "",
                  ),
                  requestId: refundId,
                }),
          }
        : undefined;
      if (refund) {
        const ok = await feedback.confirm({
          title: "Tutar düşürülsün ve iade yapılsın mı?",
          body:
            refund.method === "card"
              ? `${currency(refund.amount)} karta iade edilir; bu gerçek para hareketidir ve geri alınamaz.`
              : `${currency(refund.amount)} iade kaydı yazılır.`,
          confirmLabel:
            refund.method === "card"
              ? "Kaydet ve karta iade et"
              : "Kaydet ve iadeyi yaz",
          danger: true,
        });
        if (!ok) return;
      }
      setBusy(true);
      try {
        const res = await post<EditResult>(
          "/admin/custom-jobs/" + job.reference,
          { ...fields, notify, ...(refund ? { refund } : {}) },
        );
        if (!res.refund || res.refund.status === "succeeded")
          feedback.ok(
            res.refund
              ? "Özel iş güncellendi. " + res.refund.message
              : "Özel iş güncellendi.",
          );
        else feedback.error("Özel iş güncellendi. " + res.refund.message);
        await onDone(res.reservation);
        onClose();
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
      return;
    }
    // Hemen onayda tahsilat kaporanın altındaysa acente uyarıyı görüp yine de ilerleyebilir.
    const pct = catalog.payment?.depositPercent ?? 30,
      required =
        paymentMode === "on_tour"
          ? 0
          : paymentMode === "full"
            ? total
            : Math.round((total * pct) / 100);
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
    setBusy(true);
    try {
      const created = await post<Reservation>("/admin/custom-jobs", {
        ...fields,
        ...(prefill?.requestId ? { requestId: prefill.requestId } : {}),
        ...(paidKurus
          ? { payment: { amount: paidKurus, method: payMethod } }
          : {}),
        confirm,
        belowDeposit,
      });
      setResult(created);
      await onDone(created);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (result)
    return (
      <Modal title="Özel iş eklendi" onClose={onClose}>
        <div className="request-success">
          <div className="success-icon">
            <Check />
          </div>
          <h2>
            {result.status === "confirmed"
              ? "Özel iş onaylandı."
              : "Özel iş kaydedildi."}
          </h2>
          <strong className="reference">{result.reference}</strong>
          <p>
            {result.tourName || title} · {dateLabel(result.date)}{" "}
            {result.start_time} · {currency(result.total)}
          </p>
          <p className="muted">
            Ödeme bağlantısını rezervasyon kartındaki Tahsilat sekmesinden
            gönderebilirsiniz.
          </p>
          <div className="push-actions">
            <button className="btn btn-outline" onClick={onClose}>
              Kapat
            </button>
          </div>
        </div>
      </Modal>
    );
  return (
    <Modal
      title={editing ? "Özel işi düzenle · " + job!.reference : "Yeni özel iş"}
      onClose={onClose}
      wide
    >
      <form className="admin-editor new-reservation" onSubmit={submit}>
        <p className="muted">
          Turdan bağımsız iş: özel transfer, kiralık araç ya da başka bir
          hizmet. Fiyatı siz belirlersiniz; müşteri ödeme bağlantısıyla kartla
          ödeyebilir.
        </p>
        <div className="form-grid">
          <label className="field">
            İş türü
            <select
              value={type}
              onChange={(e) => setType(e.target.value as JobType)}
            >
              {TYPES.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Başlık
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              minLength={3}
              maxLength={160}
              placeholder="Ör. Havalimanı → Ani Ören Yeri"
            />
          </label>
        </div>
        <div className="form-grid">
          <label className="field">
            Başlangıç tarihi
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              required
            />
          </label>
          <label className="field">
            Başlangıç saati
            <input
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              required
            />
          </label>
          <label className="field">
            Bitiş tarihi (isteğe bağlı)
            <input
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </label>
          <label className="field">
            Bitiş saati (isteğe bağlı)
            <input
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
            />
          </label>
        </div>
        <div className="form-grid">
          <label className="field">
            Alınış yeri
            <input
              value={pickup}
              onChange={(e) => setPickup(e.target.value)}
              required
              minLength={2}
              maxLength={200}
            />
          </label>
          <label className="field">
            Varış yeri (isteğe bağlı)
            <input
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              maxLength={200}
            />
          </label>
          <label className="field">
            Kişi sayısı
            <input
              type="number"
              min={1}
              max={60}
              step={1}
              value={pax}
              onChange={(e) => setPax(e.target.value)}
              required
            />
          </label>
          <label className="field">
            Araç (isteğe bağlı)
            <input
              value={vehicle}
              onChange={(e) => setVehicle(e.target.value)}
              maxLength={120}
              placeholder="Ör. 18 koltuklu VIP minibüs"
            />
          </label>
          <label className="field">
            Ekip bildirimi
            <select value={reminderDays} onChange={(e) => setReminderDays(Number(e.target.value))}>
              {REMINDER_DAY_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  {reminderLabel(d)}
                </option>
              ))}
            </select>
            <small className="muted">Yönetim uygulamasına, işin saatinden bu kadar önce ve iş günü sabahı.</small>
          </label>
        </div>
        <label className="field">
          Fiyat (TL)
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            required
            placeholder="Ör. 4500 veya 4.500,50"
          />
          {amount.trim() && (
            <small className={parseTl(amount) ? "muted" : "error"}>
              {parseTl(amount)
                ? "= " + tlText(parseTl(amount)!)
                : "Geçersiz tutar"}
            </small>
          )}
        </label>
        <div className="external-transfer">
          <label className="checkbox-label">
            <input type="checkbox" checked={external} onChange={(e) => setExternal(e.target.checked)} />
            <span>Dış transfer (iş başka firmaya / şoföre verildi)</span>
          </label>
          {external && (
            <label className="field">
              Kime verildi (firma / şoför)
              <input
                value={externalCompany}
                onChange={(e) => setExternalCompany(e.target.value)}
                list="external-companies"
                maxLength={120}
                autoComplete="off"
                placeholder="Firma veya şoför adı"
              />
              <datalist id="external-companies">
                {companies.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </label>
          )}
          {external && (
            <label className="field">
              Dış transfere verilen (TL)
              <input
                value={externalAmount}
                onChange={(e) => setExternalAmount(e.target.value)}
                inputMode="decimal"
                required
                placeholder="Ör. 2000"
              />
              <small className={parseTl(externalAmount) || !externalAmount.trim() ? "muted" : "error"}>
                {!externalAmount.trim()
                  ? "Müşterinin ödeyeceği fiyat değişmez; bu tutar cirodan düşülür."
                  : parseTl(externalAmount)
                    ? `= ${tlText(parseTl(externalAmount)!)}` +
                      (total > 0 ? ` · ciroya kalan ${currency(Math.max(0, total - toKurus(externalAmount)))}` : "")
                    : "Geçersiz tutar"}
              </small>
            </label>
          )}
        </div>
        <fieldset className="choice-row">
          <legend>Ödeme şekli</legend>
          {MODES.map(([id, label]) => (
            <label key={id} className="checkbox-label">
              <input
                type="radio"
                name="paymentMode"
                checked={paymentMode === id}
                onChange={() => setPaymentMode(id)}
              />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
        <div className="form-grid">
          <label className="field">
            Ad soyad (iletişim kişisi)
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              minLength={2}
              maxLength={100}
              autoComplete="off"
            />
          </label>
          <label className="field">
            Telefon
            <input
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
              minLength={10}
              maxLength={24}
              autoComplete="off"
            />
          </label>
          <label className="field">
            E-posta (isteğe bağlı)
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={254}
              autoComplete="off"
            />
          </label>
          <label className="field">
            Müşteri dili
            <select
              value={lang}
              onChange={(e) => setLang(e.target.value as "tr" | "en")}
            >
              <option value="tr">Türkçe</option>
              <option value="en">English</option>
            </select>
          </label>
        </div>
        <InvoiceFields
          value={invoice}
          onChange={setInvoice}
          idPrefix="custom-job"
          panel
        />
        <label className="field">
          Acente notu (müşteriye gösterilmez)
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={500}
            rows={2}
          />
        </label>
        <label className="field">
          Müşteri notu (bilette ve e-postada görünür)
          <textarea
            value={customerNote}
            onChange={(e) => setCustomerNote(e.target.value)}
            maxLength={500}
            rows={2}
          />
        </label>
        {!editing && (
          <>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={paid}
                onChange={(e) => setPaid(e.target.checked)}
              />
              <span>Ödeme alındı (tahsilat kaydı oluştur)</span>
            </label>
            {paid && (
              <div className="form-grid">
                <label className="field">
                  Tahsil edilen tutar (TL)
                  <input
                    value={paidAmount}
                    onChange={(e) => setPaidAmount(e.target.value)}
                    inputMode="decimal"
                    required
                    placeholder={total ? String(total / 100) : ""}
                  />
                </label>
                <label className="field">
                  Yöntem
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as PayMethod)}
                  >
                    <option value="cash">Nakit</option>
                    <option value="bank_transfer">Havale / EFT</option>
                    <option value="pos">Kredi kartı (POS)</option>
                  </select>
                </label>
              </div>
            )}
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={confirm}
                onChange={(e) => setConfirm(e.target.checked)}
              />
              <span>
                Hemen onayla (tahsilat kaporanın altındaysa önce uyarı
                gösterilir)
              </span>
            </label>
          </>
        )}
        {editing && (
          <>
            <p className="form-hint">
              Net tahsilat {currency(netPaid)}
              {total > 0 && (
                <>
                  {" "}
                  {discount
                    ? `· tutar ${currency(total)} · indirim −${currency(discount)} → yeni toplam ${currency(newTotal)}`
                    : `· yeni tutar ${currency(total)}`}
                  {newTotal < 0
                    ? " · tutar indirimden küçük olamaz; önce indirimi geri alın"
                    : refundable > 0
                      ? ` · fazla tahsilat ${currency(refundable)}`
                      : newTotal > netPaid
                        ? ` · kalan borç ${currency(newTotal - netPaid)}`
                        : ""}
                </>
              )}
              .
            </p>
            {email.trim() ? (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={notify}
                  onChange={(e) => setNotify(e.target.checked)}
                />
                <span>
                  Müşteriye e-posta gönder (tarih, saat, güzergâh, kişi/araç,
                  not veya tutar değişirse)
                </span>
              </label>
            ) : (
              <p className="form-hint">
                E-posta adresi yok; müşteriye güncelleme e-postası gitmez.
              </p>
            )}
          </>
        )}
        {refundable > 0 && (
          <>
            <div className="form-grid">
              <label className="field">
                İade yöntemi
                <select
                  value={refundMethod}
                  onChange={(e) => {
                    refundTouched.current = true;
                    setRefundMethod(e.target.value as RefundMethod);
                  }}
                >
                  {cardAvailable && (
                    <option value="card">
                      Karta iade (Vakıfbank'a gönderilir)
                    </option>
                  )}
                  <option value="bank_transfer">
                    Havale / EFT ile iade ettim (kayıt)
                  </option>
                  <option value="cash">Nakit iade ettim (kayıt)</option>
                  <option value="pos">POS cihazından iade ettim (kayıt)</option>
                  <option value="later">İadeyi sonra yapacağım</option>
                </select>
              </label>
              {refundMethod !== "later" && (
                <label className="field">
                  İade tutarı (TL) · en çok {currency(refundable)}
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    max={refundable / 100}
                    value={refundAmount}
                    onChange={(e) => setRefundAmount(e.target.value)}
                    required
                  />
                </label>
              )}
            </div>
            {cardInfo && cardInfo.card.paid > 0 && !cardAvailable && (
              <p className="muted">
                {!cardInfo.canRefundCard
                  ? "Karta iade yalnız sahip rolündeki yönetici tarafından yapılabilir."
                  : "Vakıfbank bağlantısı kapalı; karta iade banka panelinden yapılmalı."}
              </p>
            )}
            {refunding && refundMethod !== "card" && (
              <>
                {cardInfo && cardInfo.card.paid > 0 && (
                  <p className="error">
                    Bu seçenek bankaya iade göndermez; kartla alınan ödeme
                    kartta kalır.
                  </p>
                )}
                <label className="field">
                  Dekont / makbuz no veya not (isteğe bağlı)
                  <input
                    name="externalReference"
                    maxLength={200}
                    placeholder="Ör. dekont no, makbuz no, elden alındı"
                  />
                </label>
              </>
            )}
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn block" disabled={busy}>
          {busy ? (
            <LoaderCircle className="spin" size={17} />
          ) : (
            <Save size={17} />
          )}
          {editing ? "Değişiklikleri kaydet" : "Özel işi kaydet"}
          {total > 0 && newTotal >= 0 ? ` · ${currency(newTotal)}` : ""}
        </button>
      </form>
    </Modal>
  );
}
