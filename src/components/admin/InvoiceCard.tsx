import { useCallback, useEffect, useState, type FormEvent } from "react";
import { FileText, LoaderCircle, TriangleAlert } from "lucide-react";
import { api, post } from "../../lib/api";
import { tlText } from "../../lib/money";
import {
  INVOICE_CLOSED,
  INVOICE_DOC,
  invoicePath,
  invoiceStamp,
  invoiceStatusLabel,
  invoiceStatusTone,
  type InvoiceCardData,
  type InvoiceRow,
  type InvoiceRowAction,
  type Reservation,
} from "../../lib/types";
import {
  invoiceBody,
  invoiceFromRecord,
  invoiceValid,
} from "../../lib/invoice-info";
import { InvoiceFields } from "../InvoiceFields";
import { Modal } from "../Modal";
import { useFeedback } from "./feedback";

const RETRY_WARNING =
  "Bu işlem NES'e yeni bir fatura gönderebilir. NES Portal'da belgenin durumunu kontrol ettiniz mi?";
const CHECKED_WARNING =
  "Bu kayıt kural değişikliğinden önce NES'e yüklenmeye başlamıştı. NES Portal'da belgeyi arayıp durumunu kontrol ettiniz mi? Belge kesildiyse bunun yerine \"Faturası elle kesildi\" ile numarasını girin.";

// Rezervasyonun fatura kartı: her online kart ödemesi bir satırdır (tutar, ödeme tarihi, durum,
// numara, son hata ve o kaydın işlemleri). Sunucu hangi işlemlerin geçerli olduğunu satırın ve
// kartın `actions` listesiyle söyler. İade uyarısı ve "Fatura bilgisini düzenle" rezervasyon
// düzeyindedir. Dry-run notu UetdsPanel ile aynı düzendedir.
export function InvoiceCard({
  reference,
  info,
  onChange,
}: {
  reference: string;
  info?: Reservation["invoice_info"];
  onChange?: () => Promise<void> | void;
}) {
  const feedback = useFeedback();
  const [card, setCard] = useState<InvoiceCardData | null>(null),
    [mode, setMode] = useState<string | null>(null),
    // Bilinmiyorsa (bağlantı okunamadı) null: anahtar yok varsayılmaz.
    [configured, setConfigured] = useState<boolean | null>(null),
    // İşlemdeki satır ve işlem: "<kayıt>:<işlem>".
    [busy, setBusy] = useState(""),
    [dialog, setDialog] = useState<
      | { kind: "manual"; row: InvoiceRow }
      | { kind: "corrected" }
      | { kind: "info" }
      | null
    >(null),
    base = "/admin/reservations/" + encodeURIComponent(reference);
  const load = useCallback(
    () =>
      api<InvoiceCardData>(base + "/invoice").then(setCard, () =>
        setCard(null),
      ),
    [base],
  );
  useEffect(() => {
    load();
    api<{ invoicing?: { mode: string; configured: boolean } }>(
      "/admin/integrations",
    )
      .then((i) => {
        setMode(i.invoicing?.mode ?? null);
        setConfigured(i.invoicing?.configured ?? null);
      })
      .catch(() => {});
  }, [load]);

  async function run(row: InvoiceRow, action: "retry" | "queue" | "checked") {
    setBusy(row.id + ":" + action);
    try {
      setCard(
        await post<InvoiceCardData>(`${invoicePath(row.id)}/${action}`, {}),
      );
      if (action === "checked")
        feedback.ok("Kayıt NES Portal'da kontrol edildi olarak işaretlendi.");
      await onChange?.();
    } catch (e) {
      feedback.error(e);
      load();
    } finally {
      setBusy("");
    }
  }
  // Taslak modda belge NES'te onay bekler; diğer modlarda (ya da mod okunamadıysa) sorulur.
  async function retry(row: InvoiceRow) {
    if (
      mode !== "draft" &&
      !(await feedback.confirm({
        title: "Tekrar denensin mi?",
        body: RETRY_WARNING,
        confirmLabel: "Tekrar dene",
        danger: true,
      }))
    )
      return;
    await run(row, "retry");
  }
  async function checked(row: InvoiceRow) {
    if (
      !(await feedback.confirm({
        title: "NES Portal'da kontrol edildi mi?",
        body: CHECKED_WARNING,
        confirmLabel: "Kontrol edildi",
      }))
    )
      return;
    await run(row, "checked");
  }

  if (!card) return null;
  const rows = card.invoices,
    refund = card.refund,
    canCorrect = card.actions.includes("corrected"),
    canEditInfo = card.actions.includes("edit_info");
  // Kartta gösterecek bir şey yoksa (ör. henüz kart ödemesi yok) hiç görünmez.
  if (!rows.length && !(refund.pending > 0)) return null;
  const dry = configured === false && rows.some((x) => x.status === "dry");
  const test = rows.some((x) => x.env === "test");

  return (
    <section className="invoice-card" aria-label="Fatura">
      <h3>
        <FileText size={16} aria-hidden="true" /> Fatura{" "}
        {test && <span className="status-tag">Test ortamı</span>}
      </h3>
      {refund.pending > 0 && (
        <div className="admin-banner invoice-refund" role="alert">
          <TriangleAlert size={18} aria-hidden="true" />
          <div>
            <p>
              Faturası kesilmiş kart ödemesinden {tlText(refund.pending)} iade
              edildi. İade/iptal faturasını NES Portal'da düzenleyin, sonra
              Düzeltildi'ye basın.
            </p>
            {canCorrect && (
              <button
                className="btn btn-small"
                type="button"
                onClick={() => setDialog({ kind: "corrected" })}
              >
                Düzeltildi
              </button>
            )}
          </div>
        </div>
      )}
      {dry && (
        <p className="row-note">
          NES anahtarı sunucuda tanımlı değil (NES_API_KEY). Fatura yalnız
          hazırlandı, gönderilmedi.
        </p>
      )}
      {rows.length > 0 && (
        <ul className="invoice-rows">
          {rows.map((row) => (
            <InvoiceRowItem
              key={row.id}
              row={row}
              busy={busy}
              dry={configured === false}
              onRetry={() => retry(row)}
              onQueue={() => run(row, "queue")}
              onChecked={() => checked(row)}
              onManual={() => setDialog({ kind: "manual", row })}
            />
          ))}
        </ul>
      )}
      {canEditInfo && (
        <div className="desk-action-buttons">
          <button
            className="btn btn-small btn-outline"
            type="button"
            onClick={() => setDialog({ kind: "info" })}
          >
            Fatura bilgisini düzenle
          </button>
        </div>
      )}
      {dialog?.kind === "manual" || dialog?.kind === "corrected" ? (
        <NoteDialog
          target={
            dialog.kind === "manual"
              ? { kind: "manual", id: dialog.row.id }
              : { kind: "corrected", reference }
          }
          reference={reference}
          onClose={() => setDialog(null)}
          onDone={async (next) => {
            setCard(next);
            await onChange?.();
          }}
        />
      ) : dialog?.kind === "info" ? (
        <InfoDialog
          reference={reference}
          info={info}
          onClose={() => setDialog(null)}
          onDone={async () => {
            await load();
            await onChange?.();
          }}
        />
      ) : null}
    </section>
  );
}

// Bir kart ödemesinin fatura satırı ve o kaydın işlemleri.
function InvoiceRowItem({
  row,
  busy,
  dry,
  onRetry,
  onQueue,
  onChecked,
  onManual,
}: {
  row: InvoiceRow;
  busy: string;
  dry: boolean;
  onRetry: () => void;
  onQueue: () => void;
  onChecked: () => void;
  onManual: () => void;
}) {
  const has = (a: InvoiceRowAction) => row.actions.includes(a),
    closed = INVOICE_CLOSED.includes(row.status),
    spinning = (a: string) =>
      busy === row.id + ":" + a && <LoaderCircle className="spin" size={14} />;
  const manualButton = has("manual") && (
    <button className="btn btn-small" type="button" onClick={onManual}>
      Faturası elle kesildi
    </button>
  );
  return (
    <li>
      <p>
        <strong>
          {row.amount !== null ? tlText(row.amount) : "Tutar yok"}
        </strong>{" "}
        <span className={"status-tag " + invoiceStatusTone(row)}>
          {invoiceStatusLabel(row)}
        </span>
      </p>
      <p className="muted">
        {[
          row.payment_at
            ? "Ödeme: " + invoiceStamp(row.payment_at)
            : "Eski kayıt (rezervasyon başına)",
          row.issued_at ? "Kesim: " + invoiceStamp(row.issued_at) : "",
          row.doc_type ? INVOICE_DOC[row.doc_type] : "",
          row.number ? "No: " + row.number : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {row.draft_stale && (
        <p className="row-note">NES'te uzun süredir onay bekliyor.</p>
      )}
      {row.note && row.status !== "superseded" && (
        <p className="muted">Not: {row.note}</p>
      )}
      {row.last_error &&
        (closed ? (
          <p className="muted">{row.last_error}</p>
        ) : (
          <p className="error" role="alert">
            {row.last_error}
          </p>
        ))}
      {row.actions.length > 0 && (
        <div className="desk-action-buttons">
          {row.status === "manual" && manualButton}
          {has("retry") && (
            <button
              className="btn btn-small"
              type="button"
              disabled={Boolean(busy)}
              onClick={onRetry}
            >
              {spinning("retry")} Tekrar dene
            </button>
          )}
          {has("queue") && !dry && (
            <button
              className="btn btn-small"
              type="button"
              disabled={Boolean(busy)}
              onClick={onQueue}
            >
              {spinning("queue")} Şimdi kes
            </button>
          )}
          {has("checked") && (
            <button
              className="btn btn-small"
              type="button"
              disabled={Boolean(busy)}
              onClick={onChecked}
            >
              {spinning("checked")} Kontrol edildi
            </button>
          )}
          {row.status !== "manual" && manualButton}
          {has("pdf") && (
            <a
              className="btn btn-small btn-outline"
              href={"/api" + invoicePath(row.id) + "/pdf"}
              target="_blank"
              rel="noreferrer"
            >
              PDF
            </a>
          )}
        </div>
      )}
    </li>
  );
}

// "Faturası elle kesildi" (kayıt başına; numara zorunlu) ve "Düzeltildi" (rezervasyon
// düzeyinde kart iadesi; not zorunlu).
function NoteDialog({
  target,
  reference,
  onClose,
  onDone,
}: {
  target:
    { kind: "manual"; id: string } | { kind: "corrected"; reference: string };
  reference: string;
  onClose: () => void;
  onDone: (card: InvoiceCardData) => Promise<void>;
}) {
  const feedback = useFeedback();
  const [number, setNumber] = useState(""),
    [note, setNote] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const manual = target.kind === "manual";
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const card =
        target.kind === "manual"
          ? await post<InvoiceCardData>(`${invoicePath(target.id)}/manual`, {
              number: number.trim(),
              note: note.trim(),
            })
          : await post<InvoiceCardData>(
              `/admin/reservations/${encodeURIComponent(target.reference)}/invoice/corrected`,
              { note: note.trim() },
            );
      feedback.ok(
        manual
          ? "Fatura elle kesildi olarak işaretlendi."
          : "Fatura düzeltildi olarak işaretlendi.",
      );
      await onDone(card);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        (manual ? "Faturası elle kesildi" : "Fatura düzeltildi") +
        " · " +
        reference
      }
      onClose={onClose}
    >
      <form className="admin-editor" onSubmit={submit}>
        <p className="muted">
          {manual
            ? "Bu ödemenin faturasını NES Portal'dan ya da başka yoldan kestiyseniz numarasını yazın; bu ödeme için otomatik fatura durur."
            : "İade/iptal faturasını NES Portal'da düzenlediyseniz kısaca ne yaptığınızı yazın."}
        </p>
        {manual && (
          <label className="field">
            Fatura numarası
            <input
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              maxLength={60}
              required
              autoFocus
            />
          </label>
        )}
        <label className="field">
          {manual ? "Not (isteğe bağlı)" : "Not"}
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            rows={3}
            required={!manual}
          />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn" disabled={busy}>
          {busy && <LoaderCircle className="spin" size={14} />} Kaydet
        </button>
      </form>
    </Modal>
  );
}

// Fatura bilgisi (bireysel / şirket) düzeltmesi; NES'e yüklenmişse sunucu 409 verir.
function InfoDialog({
  reference,
  info,
  onClose,
  onDone,
}: {
  reference: string;
  info: Reservation["invoice_info"];
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const feedback = useFeedback();
  const [value, setValue] = useState(() => invoiceFromRecord(info)),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!invoiceValid(value))
      return setError("Fatura alanlarını kontrol edin.");
    setBusy(true);
    setError("");
    try {
      await post(
        `/admin/reservations/${encodeURIComponent(reference)}/invoice-info`,
        value.type === "company"
          ? invoiceBody(value).invoiceInfo
          : { type: "individual" },
      );
      feedback.ok("Fatura bilgisi güncellendi.");
      await onDone();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={"Fatura bilgisi · " + reference} onClose={onClose}>
      <form className="admin-editor" onSubmit={submit}>
        <InvoiceFields
          value={value}
          onChange={setValue}
          idPrefix={"inv-" + reference}
          panel
        />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn" disabled={busy}>
          {busy && <LoaderCircle className="spin" size={14} />} Kaydet
        </button>
      </form>
    </Modal>
  );
}
