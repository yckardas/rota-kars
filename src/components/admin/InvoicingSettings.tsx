import { useCallback, useEffect, useState, type FormEvent } from "react";
import { LoaderCircle } from "lucide-react";
import { api, post } from "../../lib/api";
import { useFeedback } from "./feedback";

type Mode = "off" | "draft" | "direct";
type VatEntry = {
  rate: number | null;
  exemption_code: string;
  exemption_reason: string;
};
type Series = { earsiv: string; efatura: string };
const NO_SERIES: Series = { earsiv: "", efatura: "" };
const SERIES_RE = /^([A-Z0-9]{3})?$/;
type Overview = {
  configured: boolean;
  env: "test" | "production";
  mode: Mode;
  settings: {
    mode: Mode;
    vat: Record<string, VatEntry>;
    series?: Series;
  };
  identity: { scheme: string; last4: string | null } | null;
  credits: { defined: number; used: number } | null;
  sellerMatches: boolean | null;
  error: string | null;
  hint?: string | null;
};

const VAT_ROWS: [string, string][] = [
  ["tour_domestic", "Yurt içi tur"],
  ["tour_abroad", "Yurt dışı tur"],
  ["transfer", "Transfer"],
  ["accommodation", "Konaklama"],
  ["vehicle_rental", "Araç kiralama"],
  ["other", "Diğer"],
  ["cancellation_fee", "İptal bedeli"],
];
const RATES = [0, 1, 10, 20];
const PAUSE_WARNING =
  "Kapalıyken alınan kart ödemelerinin faturası otomatik kesilmez, modu yeniden açtığınızda da kesilmez. Bu süredeki faturaları NES Portal'dan elle kesmeniz gerekir. Kapatmadan önce sırada olan faturalar yeniden açınca gönderilir.";
const MODE_LABEL: Record<Mode, string> = {
  off: "Kapalı",
  draft: "Taslak (NES'te onaylanır)",
  direct: "Direkt (kesilip gönderilir)",
};

// Otomatik fatura ayarları. Kaydı yalnız sahip yapar; diğer roller salt okunur görür.
export function InvoicingSettings({ owner }: { owner: boolean }) {
  const feedback = useFeedback();
  const [ov, setOv] = useState<Overview | null>(null),
    [failed, setFailed] = useState(false),
    [mode, setMode] = useState<Mode>("off"),
    [vat, setVat] = useState<Record<string, VatEntry>>({}),
    [series, setSeries] = useState<Series>(NO_SERIES),
    [busy, setBusy] = useState<"" | "load" | "save">("load");
  const apply = (o: Overview) => {
    setOv(o);
    setMode(o.settings.mode);
    setVat(o.settings.vat);
    setSeries(o.settings.series ?? NO_SERIES);
  };
  const load = useCallback(async () => {
    setBusy("load");
    try {
      apply(await api<Overview>("/admin/invoicing"));
      setFailed(false);
    } catch (e) {
      setFailed(true);
      feedback.error(e);
    } finally {
      setBusy("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const setRow = (key: string, patch: Partial<VatEntry>) =>
    setVat((v) => ({ ...v, [key]: { ...v[key], ...patch } }));

  // Kapalıdan başka bir mod için gereken koşullar; sunucu aynılarını yeniden denetler.
  const blockers: string[] = [];
  if (ov && mode !== "off") {
    if (ov.sellerMatches === false)
      blockers.push(
        "NES hesabındaki VKN işletmenin vergi numarasıyla eşleşmiyor; yanlış firmanın hesabına bağlanmış olabilir.",
      );
    const blank = VAT_ROWS.filter(([k]) => vat[k]?.rate == null).map(
      ([, l]) => l,
    );
    if (blank.length)
      blockers.push("KDV oranı girilmemiş: " + blank.join(", ") + ".");
  }
  const zeroBad = VAT_ROWS.filter(
    ([k]) =>
      vat[k]?.rate === 0 &&
      !(vat[k].exemption_code.trim() && vat[k].exemption_reason.trim()),
  ).map(([, l]) => l);
  if (zeroBad.length)
    blockers.push(
      "%0 KDV için istisna kodu ve açıklaması gerekli: " +
        zeroBad.join(", ") +
        ".",
    );
  for (const [key, label] of [
    ["earsiv", "e-Arşiv"],
    ["efatura", "e-Fatura"],
  ] as const)
    if (!SERIES_RE.test(series[key]) || series[key].startsWith("GIB"))
      blockers.push(
        `${label} serisi 3 büyük harf ya da rakam olmalı (ör. RKT) ya da boş bırakılmalı.`,
      );
  if (ov && mode === "direct" && ov.env !== "production")
    blockers.push(
      "Direkt mod yalnız canlı ortamda (NES_ENV=production) seçilebilir.",
    );

  async function save(e: FormEvent) {
    e.preventDefault();
    if (blockers.length) return;
    // Açık moddan Kapalı'ya geçiş: aradaki faturalar elle kesilecek.
    if (
      ov &&
      ov.mode !== "off" &&
      mode === "off" &&
      !(await feedback.confirm({
        title: "Otomatik fatura kapatılsın mı?",
        body: PAUSE_WARNING,
        confirmLabel: "Kapat",
        danger: true,
      }))
    )
      return;
    setBusy("save");
    try {
      await post("/admin/invoicing", { mode, vat, series });
      feedback.ok("Fatura ayarları kaydedildi.");
      await load();
    } catch (err) {
      feedback.error(err);
    } finally {
      setBusy((b) => (b === "save" ? "" : b));
    }
  }

  const tag = !ov ? (
    <span className="status-tag inactive">
      {failed ? "Durum okunamadı" : "Yükleniyor…"}
    </span>
  ) : ov.mode === "off" ? (
    <span className="status-tag inactive">Kapalı</span>
  ) : ov.configured && ov.env === "production" ? (
    <span className="status-tag status-confirmed">
      Canlı · {ov.mode === "direct" ? "direkt" : "taslak"}
    </span>
  ) : (
    <span className="status-tag">
      {ov.configured ? "Test ortamı" : "Kuru çalışma"} ·{" "}
      {ov.mode === "direct" ? "direkt" : "taslak"}
    </span>
  );
  const disabled = !owner || busy !== "";

  return (
    <article className="invoicing-settings">
      <h3>Otomatik fatura (NES)</h3>
      {tag}
      <p>
        Online kartla alınan her ödemenin (site ya da ödeme bağlantısı)
        faturası, ödeme tutarıyla NES e-Arşiv / e-Fatura olarak kesilir. Nakit,
        havale ve POS tahsilatları faturalanmaz. Taslak modda belge NES'te
        onayınızı bekler; direkt modda kesilip imzalanır.
      </p>
      {ov && !ov.configured && (
        <p className="row-note">
          NES anahtarı sunucuda tanımlı değil (NES_API_KEY). Faturalar yalnız
          hazırlanır, gönderilmez.
        </p>
      )}
      {ov?.hint && <p className="row-note">{ov.hint}</p>}
      {ov?.configured && (
        <p className="row-note">
          Ortam: {ov.env === "production" ? "canlı" : "test"}
          {ov.identity &&
            ` · NES hesabı: ${ov.identity.scheme}${ov.identity.last4 ? " ••••" + ov.identity.last4 : ""}`}
          {ov.credits &&
            ` · Kontör: ${Math.max(0, ov.credits.defined - ov.credits.used)} kaldı (${ov.credits.used} / ${ov.credits.defined} kullanıldı)`}
        </p>
      )}
      {ov?.error && (
        <p className="error" role="alert">
          {ov.error}
        </p>
      )}
      {ov && (
        <form onSubmit={save} className="invoicing-form">
          <label className="field">
            Fatura modu
            <select
              value={mode}
              disabled={disabled}
              onChange={(e) => setMode(e.target.value as Mode)}
            >
              {(Object.keys(MODE_LABEL) as Mode[]).map((m) => (
                <option
                  key={m}
                  value={m}
                  disabled={m === "direct" && ov.env !== "production"}
                >
                  {MODE_LABEL[m]}
                </option>
              ))}
            </select>
          </label>
          {(["earsiv", "efatura"] as const).map((key) => (
            <label className="field" key={key}>
              {key === "earsiv" ? "e-Arşiv serisi" : "e-Fatura serisi"}
              <input
                value={series[key]}
                disabled={disabled}
                maxLength={3}
                placeholder="NES varsayılanı"
                onChange={(e) =>
                  setSeries((v) => ({
                    ...v,
                    [key]: e.target.value.toUpperCase().trim(),
                  }))
                }
              />
            </label>
          ))}
          <p className="row-note">
            Boş bırakılırsa NES'te varsayılan olarak işaretli seri kullanılır;
            fatura numarasını NES bu seriden verir.
          </p>
          <table className="invoicing-vat">
            <thead>
              <tr>
                <th>Kalem</th>
                <th>KDV oranı</th>
              </tr>
            </thead>
            <tbody>
              {VAT_ROWS.map(([key, name]) => {
                const entry = vat[key];
                if (!entry) return null;
                return (
                  <tr key={key}>
                    <td>{name}</td>
                    <td>
                      <select
                        aria-label={name + " KDV oranı"}
                        value={entry.rate ?? ""}
                        disabled={disabled}
                        onChange={(e) =>
                          setRow(key, {
                            rate:
                              e.target.value === ""
                                ? null
                                : Number(e.target.value),
                          })
                        }
                      >
                        <option value="">Seçin</option>
                        {RATES.map((n) => (
                          <option key={n} value={n}>
                            %{n}
                          </option>
                        ))}
                      </select>
                      {entry.rate === 0 && (
                        <>
                          <input
                            aria-label={name + " istisna kodu"}
                            placeholder="İstisna kodu"
                            maxLength={10}
                            value={entry.exemption_code}
                            disabled={disabled}
                            onChange={(e) =>
                              setRow(key, { exemption_code: e.target.value })
                            }
                          />
                          <input
                            aria-label={name + " istisna açıklaması"}
                            placeholder="İstisna açıklaması"
                            maxLength={250}
                            value={entry.exemption_reason}
                            disabled={disabled}
                            onChange={(e) =>
                              setRow(key, { exemption_reason: e.target.value })
                            }
                          />
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {blockers.map((b) => (
            <p className="error" key={b}>
              {b}
            </p>
          ))}
          {!owner && (
            <p className="row-note">
              Fatura ayarlarını yalnız işletme sahibi değiştirebilir.
            </p>
          )}
          <div className="desk-action-buttons">
            {owner && (
              <button
                className="btn btn-small"
                disabled={busy !== "" || blockers.length > 0}
              >
                {busy === "save" && <LoaderCircle className="spin" size={14} />}{" "}
                Kaydet
              </button>
            )}
            <button
              className="btn btn-small"
              type="button"
              disabled={busy !== ""}
              onClick={load}
            >
              {busy === "load" && <LoaderCircle className="spin" size={14} />}{" "}
              NES bağlantısını test et
            </button>
          </div>
        </form>
      )}
    </article>
  );
}
