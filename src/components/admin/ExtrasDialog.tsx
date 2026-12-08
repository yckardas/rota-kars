import { useEffect, useRef, useState, type FormEvent } from "react";
import { LoaderCircle, Pencil, Plus, Trash2 } from "lucide-react";
import { post } from "../../lib/api";
import { currency, dateLabel, type Reservation } from "../../lib/types";
import { Modal } from "../Modal";
import { toKurus, parseTl, tlText } from "../../lib/money";
import { useFeedback } from "./feedback";

// Tur rezervasyonuna serbest fiyatlı ekstra kalemler (özel transfer, konaklama, diğer):
// ekle, düzenle, sil. Tutar düşer ya da kalem silinirse fazla tahsilat için isteğe bağlı iade
// önerilir; hesap sunucudaki "extras/quote" ile yapılır (karta iade yalnız sahipte).
type ExtraType = "private_transfer" | "accommodation" | "other";
type Extra = NonNullable<Reservation["extras"]>[number];
type Quote = {
  totalBefore: number;
  total: number;
  deposit: number;
  netPaid: number;
  refundable: number;
  card: { paid: number; enabled: boolean; blocked: boolean; refund?: string };
  canRefundCard: boolean;
};
type Method = "card" | "bank_transfer" | "cash" | "pos" | "later";
type Result = {
  reservation: Reservation;
  refund?: { status: string; amount: number; message: string } | null;
  refundable?: number;
};
type Action =
  | { kind: "add" }
  | { kind: "edit"; id: string }
  | { kind: "remove"; id: string }
  | null;
const TYPES: [ExtraType, string][] = [
  ["private_transfer", "Özel transfer"],
  ["accommodation", "Konaklama"],
  ["other", "Diğer"],
];
const typeLabel = (t: string) => TYPES.find(([id]) => id === t)?.[1] || t;

export function ExtrasDialog({
  booking: r,
  onClose,
  onDone,
}: {
  booking: Reservation;
  onClose: () => void;
  onDone: () => Promise<void> | void;
}) {
  const feedback = useFeedback();
  const [refundId, setRefundId] = useState(() => crypto.randomUUID());
  // Kullanıcı iade yöntemini kendisi seçtiyse yeniden hesapta değişmez.
  const methodTouched = useRef(false);
  const [action, setAction] = useState<Action>(null),
    [type, setType] = useState<ExtraType>("private_transfer"),
    [label, setLabel] = useState(""),
    [amount, setAmount] = useState(""),
    [nonRefundable, setNonRefundable] = useState(false),
    [date, setDate] = useState(""),
    [notify, setNotify] = useState(true),
    [quote, setQuote] = useState<Quote | null>(null),
    [method, setMethod] = useState<Method>("later"),
    [refundAmount, setRefundAmount] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const extras = r.extras || [],
    current =
      action && action.kind !== "add"
        ? extras.find((e) => e.id === action.id)
        : undefined,
    cents = toKurus(amount);
  function open(next: Action, e?: Extra) {
    setAction(next);
    setError("");
    setQuote(null);
    setMethod("later");
    methodTouched.current = false;
    setRefundId(crypto.randomUUID());
    setType(e?.type || "private_transfer");
    setLabel(e?.label || "");
    setAmount(e ? String(e.amount / 100) : "");
    setNonRefundable(Boolean(e?.nonRefundable));
    setDate(e?.date || "");
    setNotify(true);
  }
  const extraBody = () => ({
    type,
    label: label.trim(),
    amount: cents,
    nonRefundable,
    ...(date ? { date } : {}),
  });
  // Hesap: ekleme/düzenlemede girilen tutarla, silmede kalem düşerek.
  const quoteKey = action
    ? `${action.kind}|${"id" in action ? action.id : ""}|${cents}|${type}|${label.trim().length >= 2}`
    : "";
  useEffect(() => {
    if (!action) return;
    const usable =
      action.kind === "remove" || (cents > 0 && label.trim().length >= 2);
    if (!usable) return setQuote(null);
    let live = true;
    const t = setTimeout(() => {
      post<Quote>(
        `/admin/reservations/${r.reference}/extras/quote`,
        action.kind === "remove"
          ? { id: action.id, remove: true }
          : action.kind === "edit"
            ? { id: action.id, extra: extraBody() }
            : { extra: extraBody() },
      )
        .then((q) => {
          if (!live) return;
          setQuote(q);
          const cardOk = q.card.paid > 0 && q.card.enabled && q.canRefundCard;
          // Kullanıcının seçtiği yöntem korunur; yalnız seçilemeyecekse varsayılana döner.
          setMethod((m) => {
            if (q.refundable <= 0) return "later";
            if (m === "card" && !cardOk) return "bank_transfer";
            if (methodTouched.current) return m;
            return cardOk ? "card" : "bank_transfer";
          });
          setRefundAmount((cur) => {
            const n = Math.round(Number(String(cur).replace(",", ".")) * 100);
            if (q.refundable <= 0) return "";
            return String(
              (cur && n > 0 && n <= q.refundable ? n : q.refundable) / 100,
            );
          });
        })
        .catch((e) => live && (setQuote(null), setError((e as Error).message)));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [quoteKey, r.reference]);
  // Ekleme isteği iade almaz; iade yalnız düzenleme ve silmede.
  const refundable =
      action && action.kind !== "add" ? quote?.refundable || 0 : 0,
    refundCents =
      Math.round(Number(String(refundAmount).replace(",", ".")) * 100) || 0,
    refunding = refundable > 0 && method !== "later" && refundCents > 0,
    cardAvailable = Boolean(
      quote && quote.card.paid > 0 && quote.card.enabled && quote.canRefundCard,
    );
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!action) return;
    if (action.kind !== "remove") {
      if (label.trim().length < 2)
        return setError("Açıklama en az 2 karakter olmalı.");
      if (cents <= 0) return setError("Tutar sıfırdan büyük olmalı.");
      if (cents > 100000000)
        return setError("Tutar en çok 1.000.000 ₺ olabilir.");
    }
    if (refunding && refundCents > refundable)
      return setError(
        "İade tutarı en çok " + currency(refundable) + " olabilir.",
      );
    const refund = refunding
      ? {
          amount: refundCents,
          method: method as Exclude<Method, "later">,
          ...(method === "card"
            ? {}
            : {
                note: String(
                  new FormData(e.currentTarget).get("externalReference") || "",
                ),
                requestId: refundId,
              }),
        }
      : undefined;
    if (action.kind === "remove" || refund) {
      const ok = await feedback.confirm({
        title:
          action.kind === "remove"
            ? "Ekstra kalem silinsin mi?"
            : "Tutar düşürülsün ve iade yapılsın mı?",
        body: refund
          ? refund.method === "card"
            ? `${currency(refund.amount)} karta iade edilir; bu gerçek para hareketidir ve geri alınamaz.`
            : `${currency(refund.amount)} iade kaydı yazılır.`
          : action.kind === "remove"
            ? `${current?.label || "Kalem"} rezervasyondan çıkarılır, toplam güncellenir.`
            : "",
        confirmLabel: action.kind === "remove" ? "Sil" : "Kaydet",
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    setError("");
    const base = `/admin/reservations/${r.reference}/extras`;
    try {
      const res =
        action.kind === "add"
          ? await post<Result>(base, { extra: extraBody(), notify })
          : action.kind === "edit"
            ? await post<Result>(`${base}/${action.id}`, {
                extra: extraBody(),
                notify,
                ...(refund ? { refund } : {}),
              })
            : await post<Result>(`${base}/${action.id}/remove`, {
                notify,
                ...(refund ? { refund } : {}),
              });
      const done =
        action.kind === "add"
          ? "Ekstra eklendi."
          : action.kind === "edit"
            ? "Ekstra güncellendi."
            : "Ekstra silindi.";
      if (!res.refund || res.refund.status === "succeeded")
        feedback.ok(res.refund ? done + " " + res.refund.message : done);
      else feedback.error(done + " " + res.refund.message);
      setAction(null);
      await onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const submitLabel =
    action?.kind === "add"
      ? "Ekstra ekle"
      : action?.kind === "edit"
        ? "Değişikliği kaydet"
        : "Ekstrayı sil";
  return (
    <Modal title={"Ek hizmetler · " + r.reference} onClose={onClose} wide>
      <div className="admin-editor cancel-dialog">
        {extras.length ? (
          <ul className="passenger-ids">
            {extras.map((x, i) => (
              <li key={x.id || i}>
                <span>{typeLabel(x.type)}</span> {x.label} ·{" "}
                {currency(x.amount)}
                <small>
                  {x.date ? dateLabel(x.date) + " · " : ""}
                  {x.nonRefundable ? "İade edilmez" : "İade edilebilir"}
                  {x.created_by?.name ? " · ekleyen: " + x.created_by.name : ""}
                </small>
                {x.id && (
                  <span className="desk-action-buttons">
                    <button
                      type="button"
                      className="btn btn-outline btn-small"
                      disabled={busy}
                      onClick={() => open({ kind: "edit", id: x.id! }, x)}
                    >
                      <Pencil size={14} /> Düzenle
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline btn-small danger-text"
                      disabled={busy}
                      onClick={() => open({ kind: "remove", id: x.id! }, x)}
                    >
                      <Trash2 size={14} /> Sil
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Bu rezervasyonda ek hizmet yok.</p>
        )}
        {!action && (
          <div className="desk-action-buttons">
            <button
              type="button"
              className="btn btn-small"
              onClick={() => open({ kind: "add" })}
            >
              <Plus size={15} /> Ekstra ekle
            </button>
            <button
              type="button"
              className="btn btn-outline btn-small"
              onClick={onClose}
            >
              Kapat
            </button>
          </div>
        )}
        {action && (
          <form className="admin-editor" onSubmit={submit}>
            <h3>
              {action.kind === "add"
                ? "Ekstra ekle"
                : action.kind === "edit"
                  ? "Ekstrayı düzenle"
                  : "Ekstrayı sil"}
            </h3>
            {action.kind !== "remove" ? (
              <>
                <div className="form-grid">
                  <label className="field">
                    Tür
                    <select
                      value={type}
                      onChange={(e) => setType(e.target.value as ExtraType)}
                    >
                      {TYPES.map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    Açıklama
                    <input
                      value={label}
                      onChange={(e) => setLabel(e.target.value)}
                      required
                      minLength={2}
                      maxLength={200}
                      placeholder="Ör. Otelde ek gece"
                    />
                  </label>
                  <label className="field">
                    Tutar (TL)
                    <input
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      inputMode="decimal"
                      required
                    />
                    {amount.trim() && (
                      <small className={parseTl(amount) ? "muted" : "error"}>
                        {parseTl(amount)
                          ? "= " + tlText(parseTl(amount)!)
                          : "Geçersiz tutar"}
                      </small>
                    )}
                  </label>
                  <label className="field">
                    Tarih (isteğe bağlı)
                    <input
                      type="date"
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                    />
                  </label>
                </div>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={nonRefundable}
                    onChange={(e) => setNonRefundable(e.target.checked)}
                  />
                  <span>İade edilmez</span>
                </label>
              </>
            ) : (
              <p>
                {current?.label} · {currency(current?.amount || 0)} kalemi
                silinecek.
              </p>
            )}
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={notify}
                onChange={(e) => setNotify(e.target.checked)}
              />
              <span>Müşteriye e-posta gönder</span>
            </label>
            {quote && (
              <p className="form-hint">
                Toplam {currency(quote.totalBefore)} →{" "}
                <strong>{currency(quote.total)}</strong>. Net tahsilat{" "}
                {currency(quote.netPaid)}
                {quote.total > quote.netPaid
                  ? ` · kalan borç ${currency(quote.total - quote.netPaid)}`
                  : ""}
                .
              </p>
            )}
            {refundable > 0 && (
              <>
                <div className="form-grid">
                  <label className="field">
                    İade yöntemi
                    <select
                      value={method}
                      onChange={(e) => {
                        methodTouched.current = true;
                        setMethod(e.target.value as Method);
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
                      <option value="pos">
                        POS cihazından iade ettim (kayıt)
                      </option>
                      <option value="later">İadeyi sonra yapacağım</option>
                    </select>
                  </label>
                  {method !== "later" && (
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
                {quote && quote.card.paid > 0 && !cardAvailable && (
                  <p className="muted">
                    {!quote.canRefundCard
                      ? "Karta iade yalnız sahip rolündeki yönetici tarafından yapılabilir."
                      : "Vakıfbank bağlantısı kapalı; karta iade banka panelinden yapılmalı."}
                  </p>
                )}
                {refunding && method !== "card" && (
                  <>
                    {quote && quote.card.paid > 0 && (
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
            <div className="desk-action-buttons">
              <button
                className={
                  "btn btn-small" +
                  (action.kind === "remove" ? " danger-text" : "")
                }
                disabled={busy}
              >
                {busy ? <LoaderCircle size={15} className="spin" /> : null}
                {refunding && method === "card"
                  ? submitLabel + " ve karta iade et"
                  : submitLabel}
              </button>
              <button
                type="button"
                className="btn btn-outline btn-small"
                disabled={busy}
                onClick={() => setAction(null)}
              >
                Vazgeç
              </button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
