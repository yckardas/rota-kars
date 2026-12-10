import { useState, type FormEvent } from "react";
import { BadgePercent, LoaderCircle, Undo2 } from "lucide-react";
import { post } from "../../lib/api";
import { currency, type Reservation } from "../../lib/types";
import { Modal } from "../Modal";
import { useFeedback } from "./feedback";
import {
  DiscountFields,
  discountBody,
  discountFromDraft,
  emptyDiscount,
  reasonOk,
  type DiscountDraft,
} from "./DiscountFields";

// Manuel indirim (etkin rezervasyon): açıklama zorunlu, en çok kalan bakiye (toplam − net
// tahsilat). Para geri verilecekse önce İade sekmesinden iade kaydedilir. Sunucu toplamı ve
// kaporayı yeniden yazar; her indirim geçmişe ve acenteye bildirilir.
const stamp = (ms?: number) =>
  ms
    ? new Date(ms).toLocaleString("tr-TR", {
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

// Sunucudaki kapora kuralının önizlemesi (kesin tutar sunucudan döner).
function depositPreview(r: Reservation, total: number, pct: number) {
  const part = Math.round((total * pct) / 100);
  if (r.payment_mode === "on_tour") return 0;
  if (r.payment_mode === "full") return total;
  if (r.payment_mode === "deposit") return part;
  return r.deposit === r.total ? total : part;
}

export function DiscountDialog({
  booking: r,
  depositPercent,
  onClose,
  onDone,
}: {
  booking: Reservation;
  depositPercent: number;
  onClose: () => void;
  onDone: () => Promise<void> | void;
}) {
  const feedback = useFeedback();
  // Yeniden denemede aynı kimlik gider; sunucu ikinci indirimi yazmaz.
  const [requestId] = useState(() => crypto.randomUUID()),
    [draft, setDraft] = useState<DiscountDraft>(emptyDiscount),
    [notify, setNotify] = useState(Boolean(r.email)),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const room = Math.max(0, r.total - (r.net_paid || 0)),
    computed = discountFromDraft(draft, r.total),
    amount = computed?.amount || 0,
    total = r.total - amount,
    ok =
      Boolean(computed) &&
      amount >= 1 &&
      amount <= room &&
      reasonOk(draft.reason);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = discountBody(draft, r.total);
    if (!ok || !body)
      return setError(
        "Geçerli bir tutar ya da yüzde ve en az 5 karakterlik açıklama girin.",
      );
    setBusy(true);
    setError("");
    try {
      const res = await post<{ reservation: Reservation }>(
        `/admin/reservations/${r.reference}/discounts`,
        { ...body, notify, requestId },
      );
      // Bildirim sunucunun yazdığı tutarı gösterir (yüzde yuvarlaması ya da yeniden deneme).
      const saved = res.reservation.manual_discounts?.find(
        (x) => x.id === requestId,
      );
      feedback.ok(`İndirim uygulandı: −${currency(saved?.amount ?? amount)}.`);
      await onDone();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={"İndirim · " + r.reference} onClose={onClose}>
      <form className="admin-editor discount-dialog" onSubmit={submit}>
        {room <= 0 ? (
          <p className="error">
            Kalan bakiye yok; indirim yapılamaz. Müşteriye para geri verilecekse
            önce İade sekmesinden iadeyi kaydedin, sonra indirim yapın.
          </p>
        ) : (
          <>
            <p className="muted">
              İndirim en çok kalan bakiye kadar olabilir: {currency(room)}.
              Toplam ve onay için kapora yeniden hesaplanır.
            </p>
            <DiscountFields
              value={draft}
              onChange={setDraft}
              base={r.total}
              max={room}
              name={"discount-" + r.reference}
            />
            {computed && amount >= 1 && amount <= room && (
              <dl
                className="price-breakdown discount-preview"
                aria-label="İndirim sonrası"
              >
                <div className="discount">
                  <dt>İndirim</dt>
                  <dd>−{currency(amount)}</dd>
                </div>
                <div>
                  <dt>Yeni toplam</dt>
                  <dd>{currency(total)}</dd>
                </div>
                <div>
                  <dt>Kalan</dt>
                  <dd>{currency(Math.max(0, total - (r.net_paid || 0)))}</dd>
                </div>
                {r.status === "pending_agency" && (
                  <div>
                    <dt>Onay için kapora</dt>
                    <dd>
                      {currency(depositPreview(r, total, depositPercent))}
                    </dd>
                  </div>
                )}
              </dl>
            )}
            {r.email ? (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={notify}
                  onChange={(e) => setNotify(e.target.checked)}
                />
                <span>
                  Müşteriye "Rezervasyonunuz güncellendi" e-postası gönder
                  (açıklama yazılmaz)
                </span>
              </label>
            ) : null}
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="desk-action-buttons">
          {room > 0 && (
            <button className="btn btn-small" disabled={busy || !ok}>
              {busy ? (
                <LoaderCircle size={15} className="spin" />
              ) : (
                <BadgePercent size={15} />
              )}
              İndirimi uygula
              {amount >= 1 && amount <= room ? ` · −${currency(amount)}` : ""}
            </button>
          )}
          <button
            type="button"
            className="btn btn-outline btn-small"
            onClick={onClose}
          >
            Vazgeç
          </button>
        </div>
      </form>
    </Modal>
  );
}

// Karttaki indirim satırları: tutar, açıklama, yapan ve zaman. Etkin kayıtta her satır geri
// alınabilir (sözleşme kurulmuşsa uyarı gösterilir ama engellenmez).
export function DiscountList({
  booking: r,
  busy,
  onChange,
}: {
  booking: Reservation;
  busy: boolean;
  onChange: () => Promise<void> | void;
}) {
  const feedback = useFeedback();
  const [undoing, setUndoing] = useState(""),
    [notify, setNotify] = useState(Boolean(r.email)),
    [working, setWorking] = useState(false);
  const list = r.manual_discounts || [],
    active = ["pending_agency", "confirmed"].includes(r.status);
  if (!list.length) return null;
  async function undo(id: string) {
    setWorking(true);
    try {
      await post(
        `/admin/reservations/${r.reference}/discounts/${encodeURIComponent(id)}/remove`,
        { notify },
      );
      feedback.ok("İndirim geri alındı.");
      setUndoing("");
      await onChange();
    } catch (err) {
      feedback.error(err);
    } finally {
      setWorking(false);
    }
  }
  return (
    <ul className="passenger-ids discount-list" aria-label="Manuel indirimler">
      {list.map((x) => (
        <li key={x.id}>
          <span>İndirim</span> −{currency(x.amount)}
          {x.percent ? ` (%${String(x.percent).replace(".", ",")})` : ""} ·{" "}
          {x.reason}
          <small>
            {[x.created_by?.name, stamp(x.created_at)]
              .filter(Boolean)
              .join(" · ")}
            {active && undoing !== x.id && (
              <>
                {" · "}
                <button
                  type="button"
                  className="text-link"
                  disabled={busy || working}
                  onClick={() => setUndoing(x.id)}
                >
                  Geri al
                </button>
              </>
            )}
          </small>
          {undoing === x.id && (
            <div
              className="discount-undo"
              role="group"
              aria-label="İndirimi geri al"
            >
              <p>
                {currency(x.amount)} indirim kaldırılır; toplam{" "}
                {currency(r.total + x.amount)} olur.
                {r.status === "confirmed" && r.contract_at
                  ? " Sözleşme kuruldu; yeni toplam sözleşme bedelini geçebilir ve müşteriye fark için ödeme bağlantısı gidebilir."
                  : ""}
              </p>
              {r.email ? (
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={notify}
                    onChange={(e) => setNotify(e.target.checked)}
                  />
                  <span>Müşteriye e-posta gönder</span>
                </label>
              ) : null}
              <div className="desk-action-buttons">
                <button
                  type="button"
                  className="btn btn-small danger-text"
                  disabled={working}
                  onClick={() => undo(x.id)}
                >
                  {working ? (
                    <LoaderCircle size={15} className="spin" />
                  ) : (
                    <Undo2 size={15} />
                  )}{" "}
                  Geri al
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-small"
                  disabled={working}
                  onClick={() => setUndoing("")}
                >
                  Vazgeç
                </button>
              </div>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
