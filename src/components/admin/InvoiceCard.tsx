import { useCallback, useEffect, useState, type FormEvent } from "react";
import { FileText, LoaderCircle } from "lucide-react";
import { api, post } from "../../lib/api";
import { currency, type Reservation } from "../../lib/types";
import {
  invoiceBody,
  invoiceFromRecord,
  invoiceValid,
} from "../../lib/invoice-info";
import { InvoiceFields } from "../InvoiceFields";
import { Modal } from "../Modal";
import { useFeedback } from "./feedback";

type Action = "retry" | "queue" | "manual" | "corrected" | "pdf" | "edit_info";
export type InvoiceCardData = {
  status: string | null;
  doc_type: string | null;
  env: "test" | "production";
  number: string | null;
  billed_total: number | null;
  total: number;
  net_paid: number;
  last_error: string | null;
  needs_correction: boolean;
  unbilled: boolean;
  draft_stale: boolean;
  // Duraklamadan dönüşte "Açılıştan önce" sayıldı ("Şimdi kes" ile kesilebilir).
  paused: boolean;
  lines: { name?: string; total?: number }[] | null;
  correction: { total?: number } | null;
  issued_at: number | null;
  actions: Action[];
};

const STATUS: Record<string, string> = {
  queued: "Sırada",
  sending: "Sırada",
  dry: "Kuru (anahtar yok)",
  draft: "Taslak, NES'te onay bekliyor",
  issued: "Kesildi",
  failed: "Hata",
  manual: "Elle kesilmeli",
  manual_issued: "Elle kesildi",
  pre_launch: "Açılıştan önce",
};
// Sunucunun belge türleri (invoices.doc_type).
const DOC: Record<string, string> = { efatura: "e-Fatura", earsiv: "e-Arşiv" };
const RETRY_WARNING =
  "Bu işlem NES'e yeni bir fatura gönderebilir. NES Portal'da belgenin durumunu kontrol ettiniz mi?";
const PAUSED_WARNING =
  "Bu rezervasyonun faturası duraklama sırasında elle kesilmediyse devam edin.";

// Rezervasyonun otomatik fatura durumu ve aksiyonları (sunucu `actions` ile hangilerinin
// geçerli olduğunu söyler). Dry-run notu UetdsPanel ile aynı düzendedir.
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
    [busy, setBusy] = useState<Action | "">(""),
    [dialog, setDialog] = useState<"manual" | "corrected" | "info" | null>(
      null,
    ),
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

  async function run(action: "retry" | "queue", body: object = {}) {
    setBusy(action);
    try {
      setCard(await post<InvoiceCardData>(`${base}/invoice/${action}`, body));
      await onChange?.();
    } catch (e) {
      feedback.error(e);
      load();
    } finally {
      setBusy("");
    }
  }
  // Taslak modda belge NES'te onay bekler; diğer modlarda (ya da mod okunamadıysa) sorulur.
  async function retry() {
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
    await run("retry");
  }
  // Duraklama kaydı: faturası elle kesilmiş olabilir; personel teyit eder.
  async function queue() {
    if (
      card?.status === "pre_launch" &&
      !(await feedback.confirm({
        title: "Fatura kesilsin mi?",
        body: PAUSED_WARNING,
        confirmLabel: "Şimdi kes",
        danger: true,
      }))
    )
      return;
    await run("queue");
  }

  if (!card) return null;
  const has = (a: Action) => card.actions.includes(a);
  const dry = card.status === "dry" && configured === false;
  const label = card.needs_correction
    ? "Düzeltme gerekli"
    : card.status
      ? STATUS[card.status] || card.status
      : card.unbilled
        ? "Faturasız tahsilat"
        : null;
  // Kartta gösterecek bir şey ve yapılacak bir iş yoksa (ör. henüz ödeme yok) hiç görünmez.
  if (!label && !card.actions.some((a) => a !== "edit_info")) return null;
  const tag =
    card.status === "issued" || card.status === "manual_issued"
      ? "status-confirmed"
      : card.status === "failed" ||
          card.status === "manual" ||
          card.needs_correction ||
          card.unbilled
        ? "status-cancelled"
        : "";
  const billed = card.billed_total;

  return (
    <section className="invoice-card" aria-label="Fatura">
      <h3>
        <FileText size={16} aria-hidden="true" /> Fatura
      </h3>
      <p>
        {label && <span className={"status-tag " + tag}>{label}</span>}{" "}
        {card.env === "test" && <span className="status-tag">Test ortamı</span>}{" "}
        {card.doc_type && DOC[card.doc_type] && (
          <span className="muted">{DOC[card.doc_type]}</span>
        )}
        {card.number && <span className="muted"> · No: {card.number}</span>}
      </p>
      {card.draft_stale && (
        <p className="row-note">NES'te uzun süredir onay bekliyor.</p>
      )}
      {billed !== null && (
        <p className="row-note">
          Faturalanan: {currency(billed)} · Rezervasyon toplamı:{" "}
          {currency(card.total)}
          {card.needs_correction &&
            " · Tutar faturadan farklı; fatura düzeltilmeli."}
        </p>
      )}
      {card.paused && (
        <p className="row-note">
          Fatura modu kapalıyken tam ödendi ya da sırada bekliyordu; faturasının
          elle kesildiği varsayıldı. Kesilmediyse "Şimdi kes"i kullanın.
        </p>
      )}
      {card.unbilled && !card.status && (
        <p className="row-note">
          Bu rezervasyonda tahsilat var ama fatura kesilmedi.
        </p>
      )}
      {dry && (
        <p className="row-note">
          NES anahtarı sunucuda tanımlı değil (NES_API_KEY). Fatura yalnız
          hazırlandı, gönderilmedi.
        </p>
      )}
      <div className="desk-action-buttons">
        {card.status === "manual" && has("manual") && (
          <button
            className="btn btn-small"
            type="button"
            onClick={() => setDialog("manual")}
          >
            Faturası elle kesildi
          </button>
        )}
        {has("retry") && (
          <button
            className="btn btn-small"
            type="button"
            disabled={Boolean(busy)}
            onClick={retry}
          >
            {busy === "retry" && <LoaderCircle className="spin" size={14} />}{" "}
            Tekrar dene
          </button>
        )}
        {has("queue") && !dry && (
          <button
            className="btn btn-small"
            type="button"
            disabled={Boolean(busy)}
            onClick={queue}
          >
            {busy === "queue" && <LoaderCircle className="spin" size={14} />}{" "}
            Şimdi kes
          </button>
        )}
        {card.status !== "manual" && has("manual") && (
          <button
            className="btn btn-small"
            type="button"
            onClick={() => setDialog("manual")}
          >
            Faturası elle kesildi
          </button>
        )}
        {has("corrected") && (
          <button
            className="btn btn-small"
            type="button"
            onClick={() => setDialog("corrected")}
          >
            Düzeltildi
          </button>
        )}
        {has("pdf") && (
          <a
            className="btn btn-small"
            href={`/api${base}/invoice.pdf`}
            target="_blank"
            rel="noreferrer"
          >
            PDF
          </a>
        )}
        {has("edit_info") && (
          <button
            className="btn btn-small"
            type="button"
            onClick={() => setDialog("info")}
          >
            Fatura bilgisini düzenle
          </button>
        )}
      </div>
      {card.last_error && (
        <p className="error" role="alert">
          {card.last_error}
        </p>
      )}
      {dialog === "manual" || dialog === "corrected" ? (
        <NoteDialog
          kind={dialog}
          reference={reference}
          onClose={() => setDialog(null)}
          onDone={async (next) => {
            setCard(next);
            await onChange?.();
          }}
        />
      ) : dialog === "info" ? (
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

// "Faturası elle kesildi" (numara zorunlu) ve "Düzeltildi" (not zorunlu).
function NoteDialog({
  kind,
  reference,
  onClose,
  onDone,
}: {
  kind: "manual" | "corrected";
  reference: string;
  onClose: () => void;
  onDone: (card: InvoiceCardData) => Promise<void>;
}) {
  const feedback = useFeedback();
  const [number, setNumber] = useState(""),
    [note, setNote] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const manual = kind === "manual";
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const card = await post<InvoiceCardData>(
        `/admin/reservations/${encodeURIComponent(reference)}/invoice/${kind}`,
        manual
          ? { number: number.trim(), note: note.trim() }
          : { note: note.trim() },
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
            ? "Faturayı NES Portal'dan ya da başka yoldan kestiyseniz numarasını yazın; otomatik fatura bu rezervasyon için durur."
            : "Faturayı NES Portal'da düzelttiyseniz (iade faturası ya da yeni belge) kısaca ne yaptığınızı yazın."}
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
