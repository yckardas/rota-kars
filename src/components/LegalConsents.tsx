import { useState } from "react";
import { FileText } from "lucide-react";
import { Link, useLang } from "../lib/i18n";
import { Modal } from "./Modal";
// Rezervasyonun son adımındaki zorunlu onay kutuları. Her metin
// ayrı kutuyla onaylanır; metinler açılır pencerede (bu rezervasyonun verisiyle)
// okunur, metin yoksa /bilgilendirme sayfasındaki genel hâli yeni sekmede açılır.
export type ConsentKey = "preInfo" | "contract" | "cancellation" | "privacy";
export type Consents = Record<ConsentKey, boolean>;
export const noConsents: Consents = {
  preInfo: false,
  contract: false,
  cancellation: false,
  privacy: false,
};
export const allConsents: Consents = {
  preInfo: true,
  contract: true,
  cancellation: true,
  privacy: true,
};
export const consentsComplete = (c: Consents) =>
  c.preInfo && c.contract && c.cancellation && c.privacy;
export type LegalDocuments = {
  preInfo?: string;
  contract?: string;
  cancellation?: string[];
  // Özel iş: tur sözleşmesi yerine hizmet özeti ve acentenin iptal cümlesi.
  kind?: "custom";
  summary?: string[];
};
const ORDER: ConsentKey[] = ["preInfo", "contract", "cancellation", "privacy"];
// Cümle {link} yerine metni açan bağlantıyla yazılır (sıra dile göre değişebilir).
const ITEMS: Record<
  ConsentKey,
  { sentence: string; link: string; title: string; anchor: string }
> = {
  preInfo: {
    sentence: "{link} okudum, onaylıyorum.",
    link: "Ön Bilgilendirme Formu'nu",
    title: "Ön Bilgilendirme Formu",
    anchor: "sozlesme",
  },
  contract: {
    sentence: "{link} okudum, kabul ediyorum.",
    link: "Tur Hizmet Sözleşmesi'ni (Mesafeli Satış Sözleşmesi)",
    title: "Tur Hizmet Sözleşmesi",
    anchor: "sozlesme",
  },
  cancellation: {
    sentence: "{link} okudum, kabul ediyorum.",
    link: "İptal ve İade Koşulları'nı",
    title: "İptal ve İade Koşulları",
    anchor: "iptal",
  },
  privacy: {
    sentence:
      "Kişisel verilerimin işlenmesine ilişkin {link} okudum, bilgilendirildim.",
    link: "KVKK Aydınlatma Metni'ni",
    title: "KVKK Aydınlatma Metni",
    anchor: "kvkk",
  },
};
// Turdan bağımsız online transferde sözleşmenin adı farklıdır.
export type LegalService = "tour" | "transfer" | "custom";
const itemFor = (key: ConsentKey, service: LegalService = "tour") =>
  service === "transfer" && key === "contract"
    ? {
        ...ITEMS.contract,
        link: "Transfer Hizmet Sözleşmesi'ni (Mesafeli Satış Sözleşmesi)",
        title: "Transfer Hizmet Sözleşmesi",
      }
    : ITEMS[key];
export function LegalConsents({
  value,
  onChange,
  documents,
  error,
  disabled = false,
  service = "tour",
}: {
  service?: LegalService;
  value: Consents;
  onChange: (next: Consents) => void;
  documents?: LegalDocuments | null;
  // Ödemeye geçilmek istendiğinde eksik kutu varsa gösterilen uyarı.
  error?: string;
  disabled?: boolean;
}) {
  const { t } = useLang();
  const [open, setOpen] = useState<ConsentKey | null>(null);
  const text = (key: ConsentKey) =>
    key === "cancellation"
      ? documents?.cancellation?.map((l) => "- " + l).join("\n\n")
      : key === "privacy"
        ? undefined
        : documents?.[key];
  return (
    <fieldset className="legal-consents" disabled={disabled}>
      <legend>
        <FileText size={16} aria-hidden="true" />
        {t("Sözleşmeler ve onaylar")}
      </legend>
      <p className="legal-consents-hint">
        {t(
          "Devam etmek için her birini okuyup ayrı ayrı onaylayın. Onaylarınız tarih ve saatiyle kaydedilir; metinler e-postanıza da gönderilir.",
        )}
      </p>
      {ORDER.map((key) => {
        const item = itemFor(key, service),
          body = text(key),
          missing = Boolean(error) && !value[key];
        return (
          <label
            key={key}
            className={
              "checkbox-label consent-item" + (missing ? " is-missing" : "")
            }
          >
            <input
              type="checkbox"
              name={"consent-" + key}
              checked={value[key]}
              onChange={(e) => onChange({ ...value, [key]: e.target.checked })}
              aria-invalid={missing ? true : undefined}
            />
            <span>
              {t(item.sentence)
                .split(/(\{link\})/)
                .map((part, k) =>
                  part !== "{link}" ? (
                    part
                  ) : body ? (
                    <button
                      key={k}
                      type="button"
                      className="consent-doc-link"
                      onClick={(e) => {
                        e.preventDefault();
                        setOpen(key);
                      }}
                    >
                      {t(item.link)}
                    </button>
                  ) : (
                    <Link
                      key={k}
                      to={"/bilgilendirme#" + item.anchor}
                      target="_blank"
                    >
                      {t(item.link)}
                    </Link>
                  ),
                )}
            </span>
          </label>
        );
      })}
      {error && (
        <p className="field-error consent-error" role="alert">
          {t(error)}
        </p>
      )}
      {open && (
        <Modal
          title={t(itemFor(open, service).title)}
          onClose={() => setOpen(null)}
          wide
        >
          <div className="legal-doc" tabIndex={0} lang="tr">
            {text(open)}
          </div>
          <div className="legal-doc-actions">
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setOpen(null)}
            >
              {t("Kapat")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                onChange({ ...value, [open]: true });
                setOpen(null);
              }}
            >
              {t("Okudum, onaylıyorum")}
            </button>
          </div>
        </Modal>
      )}
    </fieldset>
  );
}
// Kartla ödeme ekranı: ayrıntılı dört onay rezervasyonda alındığı için burada
// tek birleşik kutu (bankanın öde düğmesi yanında aradığı onay) ve KVKK bilgi
// satırı yer alır. Metinler yine açılır pencerede okunur.
const PAYMENT_DOCS: { key: Exclude<ConsentKey, "privacy">; token: string }[] = [
  { key: "preInfo", token: "{preInfo}" },
  { key: "contract", token: "{contract}" },
  { key: "cancellation", token: "{cancel}" },
];
// Özel işte tek kutunun metni (aydınlatma bağlantısı altındaki satırda durur).
const CUSTOM_CONSENT_LABEL =
  "Hizmet özetini ve iptal koşulunu okudum, onaylıyorum. Kişisel verilerimin işlenmesine ilişkin aydınlatma metnini okudum.";
export function PaymentTerms({
  checked,
  onChange,
  documents,
  acceptedAt,
  error,
  disabled = false,
  service = "tour",
}: {
  service?: LegalService;
  checked: boolean;
  onChange: (next: boolean) => void;
  documents?: LegalDocuments | null;
  // Rezervasyonda ayrıntılı onayların verildiği an (varsa not olarak gösterilir).
  acceptedAt?: number | null;
  error?: string;
  disabled?: boolean;
}) {
  const { t, locale } = useLang();
  const [open, setOpen] = useState<ConsentKey | null>(null);
  const text = (key: ConsentKey) =>
    key === "cancellation"
      ? documents?.cancellation?.map((l) => "- " + l).join("\n\n")
      : key === "privacy"
        ? undefined
        : documents?.[key];
  const when = acceptedAt
    ? new Intl.DateTimeFormat(locale, {
        dateStyle: "long",
        timeStyle: "short",
        timeZone: "Europe/Istanbul",
      }).format(new Date(acceptedAt))
    : "";
  // Özel iş: tur metinleri (sözleşme, /bilgilendirme bağlantıları) uygulanmaz; hizmet özeti ve
  // iptal cümlesi kutunun üstünde açık metin olarak okunur.
  const custom = service === "custom" || documents?.kind === "custom";
  const doc = (key: ConsentKey, k: number) =>
    text(key) ? (
      <button
        key={k}
        type="button"
        className="consent-doc-link"
        onClick={(e) => {
          e.preventDefault();
          setOpen(key);
        }}
      >
        {t(itemFor(key, service).title)}
      </button>
    ) : (
      <Link key={k} to={"/bilgilendirme#" + ITEMS[key].anchor} target="_blank">
        {t(itemFor(key, service).title)}
      </Link>
    );
  return (
    <fieldset className="legal-consents payment-terms" disabled={disabled}>
      <legend>
        <FileText size={16} aria-hidden="true" />
        {t("Sözleşme onayı")}
      </legend>
      {when && (
        <p className="legal-consents-hint">
          {t(
            "Bu koşulları {when} tarihinde rezervasyonunuzda onayladınız. Ödeme için bir kez daha onaylayın.",
            { when },
          )}
        </p>
      )}
      {custom && (
        <div className="custom-terms" lang="tr">
          <h3>{t("Hizmet özeti")}</h3>
          <ul>
            {documents?.summary?.map((line, k) => (
              <li key={k}>{line}</li>
            ))}
          </ul>
          <h3>{t("İptal koşulu")}</h3>
          {documents?.cancellation?.map((line, k) => (
            <p key={k}>{line}</p>
          ))}
        </div>
      )}
      <label
        className={
          "checkbox-label consent-item" +
          (error && !checked ? " is-missing" : "")
        }
      >
        <input
          type="checkbox"
          name="consent-terms"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-invalid={error && !checked ? true : undefined}
        />
        <span>
          {custom
            ? t(CUSTOM_CONSENT_LABEL)
            : t("{preInfo}, {contract} ve {cancel} okudum, onaylıyorum.")
                .split(/(\{preInfo\}|\{contract\}|\{cancel\})/)
                .map((part, k) => {
                  const d = PAYMENT_DOCS.find((x) => x.token === part);
                  return d ? doc(d.key, k) : part;
                })}
        </span>
      </label>
      {error && (
        <p className="field-error consent-error" role="alert">
          {t(error)}
        </p>
      )}
      <p className="consent-privacy-line">
        {t("Kişisel verileriniz {notice} kapsamında işlenir.")
          .split(/(\{notice\})/)
          .map((part, k) =>
            part === "{notice}" ? (
              <Link key={k} to="/bilgilendirme#kvkk" target="_blank">
                {t("KVKK Aydınlatma Metni")}
              </Link>
            ) : (
              part
            ),
          )}
      </p>
      {open && (
        <Modal
          title={t(itemFor(open, service).title)}
          onClose={() => setOpen(null)}
          wide
        >
          <div className="legal-doc" tabIndex={0} lang="tr">
            {text(open)}
          </div>
          <div className="legal-doc-actions">
            <button type="button" className="btn" onClick={() => setOpen(null)}>
              {t("Kapat")}
            </button>
          </div>
        </Modal>
      )}
    </fieldset>
  );
}
export const PAYMENT_TERMS_MISSING =
  "Ödemeye geçmeden önce sözleşme onay kutusunu işaretleyin.";
