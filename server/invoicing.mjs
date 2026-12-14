// Otomatik fatura: fatura kaydı, ayarlar ve tam ödeme tetiği. `invoices` koleksiyonundaki
// kayıt aynı zamanda kuyruktur; NES'e gönderim ayrı bir işleyicinin işidir. Rezervasyon başına
// ve ortam (NES_ENV) başına tek kayıt: `_id` = `${env}:${reservationId}`.
// workflow her tahsilat, toplam ve durum değişikliğinden sonra (işlem tamamlanınca) consider()
// çağırır. Tam ödenen rezervasyon kuyruğa girer; faturalanmış rezervasyonun tutarı değişirse ya
// da fatura kesilmeden kapanan rezervasyonda tahsilat kalırsa ekibe uyarı gider. Kuyruğu NES'e
// gönderen işleyici (processBatch, pollOpenDocuments, sweep) invoicing-worker.mjs'tedir.
import { z } from "zod";
import { AppError } from "./store.mjs";
import { VAT_KEYS } from "./invoice-amounts.mjs";
import { invoiceUuid } from "./invoice-ubl.mjs";
import { nesConfig } from "./nes.mjs";
import { tl } from "./legal.mjs";
import { createInvoicingWorker } from "./invoicing-worker.mjs";

const SETTINGS_ID = "invoicing";
const MODES = ["off", "draft", "direct"];
const RATES = [0, 1, 10, 20];
// Faturası kesilmiş (ya da elle kesildiği bilinen) kayıtlar: tutar değişince düzeltme gerekir.
const BILLED = ["issued", "draft", "manual_issued", "pre_launch"];
const VAT_LABELS = {
  tour_domestic: "Yurt içi tur",
  tour_abroad: "Yurt dışı tur",
  transfer: "Transfer",
  accommodation: "Konaklama",
  vehicle_rental: "Araç kiralama",
  other: "Diğer",
  cancellation_fee: "İptal bedeli",
};

/** Geçerli NES ortamı (`test` | `production`); geçersiz NES_ENV açılışta hata verir. */
export function invoicingEnv(env = {}) {
  nesConfig(env);
  return (env.NES_ENV || "test").trim();
}

const lazy = (build) => {
  let value;
  return () => (value ??= build());
};
const rate = () =>
  z
    .number()
    .int()
    .refine((n) => RATES.includes(n), "KDV oranı 0, 1, 10 ya da 20 olabilir.")
    .nullable();
const vatEntry = lazy(() =>
  z.object({
    rate: rate(),
    exemption_code: z.string().trim().max(10).default(""),
    exemption_reason: z.string().trim().max(250).default(""),
  }),
);
const modeSchema = lazy(() => z.enum(MODES));
const stampSchema = lazy(() => z.number().int().nullable());
// Panelden gelen ayar: startsAt sunucuda yazılır (gövdede gelirse yok sayılır); verilmeyen
// KDV kalemleri olduğu gibi kalır.
const inputSchema = lazy(() =>
  z.object({
    mode: z.enum(MODES),
    vat: z
      .object(
        Object.fromEntries(VAT_KEYS.map((k) => [k, vatEntry().optional()])),
      )
      .optional(),
  }),
);
const defaultSettings = () => ({
  mode: "off",
  startsAt: { test: null, production: null },
  vat: Object.fromEntries(
    VAT_KEYS.map((k) => [
      k,
      { rate: null, exemption_code: "", exemption_reason: "" },
    ]),
  ),
});
// Kayıtlı ayar alan alan okunur: okunamayan alan (sonradan eklenen KDV anahtarı, elle
// düzenlenmiş belge) varsayılanına döner, geçerli alanlar (özellikle mod ve startsAt) korunur.
const readSettings = (body) => {
  const fallback = defaultSettings();
  let repaired = false;
  const field = (schema, value, otherwise) => {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    repaired = true;
    return otherwise;
  };
  const value = {
    mode: field(modeSchema(), body?.mode, fallback.mode),
    startsAt: {
      test: field(stampSchema(), body?.startsAt?.test, null),
      production: field(stampSchema(), body?.startsAt?.production, null),
    },
    vat: Object.fromEntries(
      VAT_KEYS.map((k) => [
        k,
        field(vatEntry(), body?.vat?.[k], fallback.vat[k]),
      ]),
    ),
  };
  return { value, repaired };
};

/** Faturalanan durumun anahtarı: tutar ve iptal. Değişirse düzeltme gerekir. */
export const invoiceKey = (r) => `${r.total}:${r.status === "cancelled"}`;

// Kuyruğa girme koşulları (tarih ve mod dışında): iptal ya da düşmüş değil, toplam > 0, tam ödendi.
const eligible = (r) =>
  !["cancelled", "expired"].includes(r.status) &&
  r.total > 0 &&
  r.net_paid >= r.total;

export async function createInvoicing(
  db,
  { clock, tx, env = {}, pii, notifications, workflow, nesFetch },
) {
  const nesEnv = invoicingEnv(env);
  const idOf = (reservationId) => `${nesEnv}:${reservationId}`;
  await Promise.all([
    db.index("invoices", { reservation_id: 1, env: 1 }, { unique: true }),
    db.index("invoices", { status: 1, next_attempt_at: 1 }),
  ]);

  // Onarılan ayar kayıt sürümü başına bir kez loglanır (her kontrolde değil).
  let reportedRepair = null;
  const settings = async () => {
    const doc = await db.one("integration_settings", { _id: SETTINGS_ID });
    if (!doc) return defaultSettings();
    const { value, repaired } = readSettings(doc.body);
    if (repaired && reportedRepair !== doc.updated_at) {
      reportedRepair = doc.updated_at;
      console.error(
        JSON.stringify({
          level: "error",
          job: "invoicing",
          error: "settings_repaired",
          message:
            "Fatura ayarında okunamayan alanlar varsayılana döndü; ayarı panelden kontrol edip yeniden kaydedin.",
        }),
      );
    }
    return value;
  };

  const recordFor = async (reservationId) =>
    db.col("invoices").findOne({ _id: idOf(reservationId) }, db.opts());

  const newRecord = (r, status, now, extra = {}) => ({
    reservation_id: r.id,
    reference: r.reference,
    env: nesEnv,
    uuid: invoiceUuid(r.id, nesEnv),
    status,
    doc_type: null,
    mode: null,
    number: null,
    signed: null,
    billed_total: null,
    billed_key: null,
    lines: null,
    buyer: null,
    attempts: 0,
    first_at: now,
    next_attempt_at: now,
    lease_until: 0,
    last_error: null,
    issued_at: null,
    paid_at: null,
    created_at: now,
    correction: null,
    note: null,
    // İşleyicinin alanları (invoicing-worker.mjs): kira sahibi, yükleme öncesi yazılan tür ve
    // alıcı etiketi, üst üste başarısız mükellef sorgusu, imza/yoklama ve müşteri e-postası.
    lease_token: null,
    receiver_alias: null,
    uploaded_at: null,
    lookup_failures: 0,
    sent_at: null,
    checked_at: null,
    emailed_at: null,
    email_error: null,
    ...extra,
  });

  // Açılış işaretlemesi: o an tam ödenmiş, iptal edilmemiş her rezervasyon pre_launch kaydı
  // alır. Faturaları elle kesildi; sonradan fark ödense de otomatik faturalanmazlar.
  const markPreLaunch = async (now) => {
    const net = new Map();
    for (const p of await db.find(
      "payment_ledger",
      { kind: { $in: ["payment", "refund"] } },
      { projection: { reservation_id: 1, kind: 1, amount: 1 } },
    ))
      net.set(
        p.reservation_id,
        (net.get(p.reservation_id) || 0) +
          (p.kind === "refund" ? -1 : 1) * Number(p.amount),
      );
    const ids = [...net].filter(([, n]) => n > 0).map(([id]) => id);
    const rows = await db.find(
      "reservations",
      { _id: { $in: ids }, status: { $nin: ["cancelled", "expired"] } },
      { projection: { id: 1, reference: 1, total: 1, status: 1 } },
    );
    for (const r of rows)
      if (eligible({ ...r, net_paid: net.get(r.id) }))
        await db.insertIfAbsent(
          "invoices",
          idOf(r.id),
          newRecord(r, "pre_launch", now, {
            billed_total: r.total,
            billed_key: invoiceKey(r),
          }),
        );
  };

  // Duraklamadan dönüş: kuyrukta bekleyen ve yüklemesi hiç başlamamış (uploaded_at yok) kayıtların
  // duraklama sırasında elle faturalandığı varsayılır; o anki toplamla pre_launch olurlar, ikinci
  // fatura kesilmez. Yalnız hâlâ tam ödenmiş, iptal edilmemiş rezervasyonlar: duraklamada iptal
  // edilen ya da toplamı artan kayıt kuyrukta kalır, işleyici siler ve consider uyarısını verir.
  // Yüklemesi başlamış kaydı işleyici NES'te arayıp sahiplenir; sending, failed, manual ve dry
  // kayıtlara dokunulmaz.
  const markPaused = async () => {
    const queued = await db.find(
      "invoices",
      { env: nesEnv, status: "queued", uploaded_at: null },
      { projection: { reservation_id: 1 } },
    );
    if (!queued.length) return;
    const ids = queued.map((q) => q.reservation_id),
      net = new Map();
    for (const p of await db.find(
      "payment_ledger",
      { reservation_id: { $in: ids }, kind: { $in: ["payment", "refund"] } },
      { projection: { reservation_id: 1, kind: 1, amount: 1 } },
    ))
      net.set(
        p.reservation_id,
        (net.get(p.reservation_id) || 0) +
          (p.kind === "refund" ? -1 : 1) * Number(p.amount),
      );
    const rows = await db.find(
      "reservations",
      { _id: { $in: ids } },
      { projection: { id: 1, total: 1, status: 1 } },
    );
    for (const r of rows)
      if (eligible({ ...r, net_paid: net.get(r.id) || 0 }))
        await db.update(
          "invoices",
          { _id: idOf(r.id), status: "queued", uploaded_at: null },
          {
            status: "pre_launch",
            billed_total: r.total,
            billed_key: invoiceKey(r),
            last_error: null,
            note: "Duraklama sırasında elle faturalandığı varsayıldı",
          },
        );
  };

  // Tam ödendi anı: net tahsilatın (iadeler düşülerek) bugünkü toplama yetiştiği son ödeme.
  // O ödemeden sonra toplam değiştiyse (indirim, yolcu, ekstra, sefer, özel iş tutarı)
  // rezervasyon toplam düşerek tam ödenmiş olabilir: kontrol anı alınır.
  const paidMoment = async (r) => {
    let net = 0,
      at = null;
    for (const p of r.ledger) {
      const before = net;
      if (p.kind === "payment") net += Number(p.amount);
      else if (p.kind === "refund") net -= Number(p.amount);
      if (p.kind === "payment" && before < r.total && net >= r.total)
        at = p.created_at;
    }
    if (at === null) return clock();
    const changed = await db.one("reservation_audit", {
      reservation_id: r.id,
      created_at: { $gt: at },
      $or: [{ "details.totalAfter": { $exists: true } }, { event: "moved" }],
    });
    return changed ? clock() : at;
  };

  // Ekip bildirimi: test ortamındaki kayıtlar konu satırında ayrıca belirtilir.
  const alert = (r, { kind, dedupeKey, title, subject, lines }) =>
    notifications.notifyAgency({
      subject: (nesEnv === "test" ? "(Test ortamı) " : "") + subject,
      body: [title, `${r.reference} · ${r.name}`, ...lines]
        .filter(Boolean)
        .join("\n"),
      actionUrl:
        (env.PUBLIC_BASE_URL || "") +
        "/yonetim?sekme=reservations&ref=" +
        r.reference,
      pushUrl: "/yonetim?sekme=reservations&ref=" + r.reference,
      kind,
      dedupeKey,
    });

  const correctionAlert = (r, rec) => {
    const billed = rec.correction?.total ?? rec.billed_total;
    return alert(r, {
      kind: "invoice_correction",
      dedupeKey: `invoice-correction:${nesEnv}:${r.reference}:${invoiceKey(r)}`,
      title: "Fatura düzeltmesi gerekli",
      subject: `Fatura düzeltmesi gerekli: ${r.reference}`,
      lines: [
        r.status === "cancelled"
          ? "Rezervasyon iptal edildi. Faturayı NES Portal'da iptal edin ya da iade faturası kesin."
          : `Faturada ${tl(billed)} var, rezervasyon şimdi ${tl(r.total)}. Düzeltmeyi NES Portal'da yapın.`,
        rec.number && `Fatura no: ${rec.number}`,
        'Düzeltme yapılınca panelde "Düzeltildi" olarak işaretleyin.',
      ],
    });
  };

  const unbilledAlert = (r) =>
    alert(r, {
      kind: "invoice_unbilled",
      dedupeKey: `invoice-unbilled:${nesEnv}:${r.reference}:${r.net_paid}`,
      title: "Faturasız tahsilat",
      subject: `Faturasız tahsilat: ${r.reference} · ${tl(r.net_paid)}`,
      lines: [
        r.status === "cancelled"
          ? "Rezervasyon iptal edildi."
          : "Müşteri gelmedi.",
        `Faturasız tahsilat: ${tl(r.net_paid)}`,
        `Faturayı NES Portal'da kesin, ardından panelde "Faturası elle kesildi" olarak işaretleyin.`,
      ],
    });

  const api = {
    invoiceKey,
    recordFor,
    settings,
    async saveSettings(input, actor = null) {
      const value = inputSchema().parse(input);
      return tx(async () => {
        const current = await settings(),
          vat = { ...current.vat };
        for (const [key, entry] of Object.entries(value.vat || {}))
          if (entry) vat[key] = entry;
        if (value.mode === "direct" && nesEnv !== "production")
          throw new AppError(
            409,
            "Direkt mod yalnız canlı ortamda (NES_ENV=production) seçilebilir. Test ortamında faturalar taslak olarak yüklenir.",
          );
        for (const key of VAT_KEYS) {
          const entry = vat[key];
          if (
            entry.rate === 0 &&
            !(entry.exemption_code && entry.exemption_reason)
          )
            throw new AppError(
              409,
              `%0 KDV oranında istisna kodu ve açıklaması zorunludur: ${VAT_LABELS[key]}.`,
            );
          if (value.mode !== "off" && entry.rate === null)
            throw new AppError(
              409,
              `Bütün KDV oranları girilmeden fatura modu açılamaz. Eksik: ${VAT_LABELS[key]}.`,
            );
        }
        // Açılış: mod kapalıdan açığa geçerken (ya da bu ortamda hiç açılmamışsa) başlangıç anı
        // yazılır, o an tam ödenmişler pre_launch işaretlenir. Kapalıyken faturalar elle kesilir;
        // yeniden açılışta aradaki tam ödenmişler de işaretlenir, ikinci fatura kesilmez. Açıkken
        // yapılan kayıt (taslak ↔ direkt, KDV oranı) startsAt'ı değiştirmez. İşaretleme ayardan
        // önce yapılır; yarıda kalırsa startsAt yazılmaz, sonraki kayıt işaretlemeyi tekrarlar
        // (kayıtlar "yoksa ekle" ile açılır). Duraklamadan dönüşte kuyrukta yüklenmemiş bekleyenler
        // de pre_launch olur (markPaused).
        const now = clock(),
          launch =
            value.mode !== "off" &&
            (current.mode === "off" || current.startsAt[nesEnv] === null);
        if (launch) {
          await markPaused();
          await markPreLaunch(now);
        }
        await db.upsert("integration_settings", SETTINGS_ID, {
          id: SETTINGS_ID,
          body: {
            mode: value.mode,
            startsAt: launch
              ? { ...current.startsAt, [nesEnv]: now }
              : current.startsAt,
            vat,
          },
          updated_at: now,
          updated_by: actor
            ? { id: actor.id || null, name: actor.name || actor.email || "" }
            : null,
        });
        return settings();
      });
    },
    // Tahsilat, toplam ya da durum değiştikten sonra (işlem tamamlanınca) çağrılır.
    // dequeued: işleyici uygun olmayan kuyruk kaydını sildikten sonra çağırır. Kuyrukta olmuş
    // kayıt rezervasyonun otomatik fatura kapsamında olduğunu gösterir; yeniden açılışta startsAt
    // ileri alınmış olsa da kalan tahsilat faturasız sayılır.
    async consider(reference, { dequeued = false } = {}) {
      const s = await settings(),
        startsAt = s.startsAt[nesEnv];
      if (startsAt === null) return;
      const r = await workflow.get(reference, { fresh: false }),
        rec = await recordFor(r.id);
      if (rec) {
        if (BILLED.includes(rec.status) && rec.billed_key !== invoiceKey(r))
          await correctionAlert(r, rec);
        return;
      }
      // Mod kapalıyken yalnız kuyruğa alma durur; uyarılar sürer.
      if (s.mode !== "off" && eligible(r)) {
        const paidAt = await paidMoment(r);
        if (paidAt >= startsAt) {
          const now = clock();
          await db.insertIfAbsent(
            "invoices",
            idOf(r.id),
            newRecord(r, "queued", now, { mode: s.mode, paid_at: paidAt }),
          );
          return;
        }
      }
      // Fatura kesilmeden kapanan rezervasyonda kalan tahsilat. Tam ödenip gelmeyen müşterinin
      // faturası kuyruktan kesilir; o "faturasız tahsilat" sayılmaz.
      const last = r.ledger.at(-1)?.created_at ?? 0;
      if (
        ["cancelled", "no_show"].includes(r.status) &&
        r.net_paid > 0 &&
        (r.status === "cancelled" || r.net_paid < r.total) &&
        (dequeued || last >= startsAt)
      )
        await unbilledAlert(r);
    },
  };
  // consider her çağrıda api'den okunur (testler yerine sahte koyabilir).
  return Object.assign(
    api,
    createInvoicingWorker(db, {
      clock,
      env,
      pii,
      workflow,
      nesFetch,
      nesEnv,
      settings,
      consider: (reference, options) => api.consider(reference, options),
      alert,
      eligible,
      invoiceKey,
      vatLabels: VAT_LABELS,
    }),
  );
}
