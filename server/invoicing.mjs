// Otomatik fatura: fatura kaydı, ayarlar, kart ödemesi tetiği, iade uyarısı ve tek seferlik geçiş.
// `invoices` koleksiyonundaki kayıt aynı zamanda kuyruktur; NES'e gönderim ayrı bir işleyicinin
// işidir. Kayıt online (kart) ödeme başına ve ortam (NES_ENV) başına tektir:
// `_id` = `${env}:pay:${paymentId}`. Nakit, havale ve POS tahsilatı faturalanmaz.
// workflow her tahsilattan, toplam ve durum değişikliğinden sonra (işlem tamamlanınca) consider()
// çağırır: açılıştan (startsAt) sonraki her kart ödemesi kuyruğa girer. Faturası kesilmiş kart
// ödemesi kartla iade edilirse ekibe uyarı gider; "Düzeltildi" ile kalkar. Kuyruğu NES'e gönderen
// işleyici (processBatch, pollOpenDocuments, sweep) invoicing-worker.mjs'tedir. Panel ve müşteri
// uçlarının metotları (kart, aksiyonlar, sorunlu filtresi, PDF, bağlantı testi) da buradadır;
// rotalar invoicing-api.mjs'te.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AppError } from "./store.mjs";
import { VAT_KEYS } from "./invoice-amounts.mjs";
import { invoiceUuid } from "./invoice-ubl.mjs";
import { createNesClient, NesError, nesConfig } from "./nes.mjs";
import { business } from "./catalog.mjs";
import { tl } from "./legal.mjs";
import { createInvoicingWorker } from "./invoicing-worker.mjs";

const SETTINGS_ID = "invoicing";
const MODES = ["off", "draft", "direct"];
const RATES = [0, 1, 10, 20];
const DAY = 24 * 60 * 60 * 1000;
// Bu süreden uzun NES Portal onayı bekleyen taslak panelde "uzun süredir onay bekliyor" olur.
const DRAFT_STALE_MS = 3 * DAY;
// Faturası kesilmiş (taslakta, kesilmiş ya da elle kesilmiş) kayıtlar: kart iadesi düzeltme ister.
// Geçişte de yalnız bunlar korunur.
const BILLED = ["issued", "draft", "manual_issued"];
// Fatura bilgisinin panelden değişmediği durumlar (yükleme izi de kilitler; invoiceInfoLocked).
const INFO_LOCKED = ["draft", "issued", "manual_issued", "sending"];
// Fatura kartının aksiyonları, düğme sırasıyla (bkz. actionsFor).
const ACTIONS = ["retry", "queue", "manual", "corrected", "pdf", "edit_info"];
// Geçişte (migrateToPaymentInvoices) düşürülen eski benzersiz indeks: rezervasyon başına kayıt.
const LEGACY_INDEX = "reservation_id_1_env_1";
const SUPERSEDED_NOTE =
  "Kural değişikliği (2026-12-21) öncesi; NES'e gönderilmedi";
// Geçişte bırakılan ama NES'e yüklemesi başlamış (ya da gönderilmekte olan) eski kayıt: NES'te
// belgesi olabilir; "Fatura sorunlu" filtresinde kalır (nes_check).
const NES_CHECK_NOTE =
  "Kural değişikliği (2026-12-21) öncesi; NES'e yükleme başlamıştı — NES Portal'da kontrol edin";
const LAUNCH_HINT = {
  production:
    "Canlı ortama geçildi; faturalamayı başlatmak için ayarları kaydedin.",
  test: "Test ortamına geçildi; faturalamayı başlatmak için ayarları kaydedin.",
};
const MODE_OFF =
  "Fatura modu kapalı; faturayı NES Portal'dan kesin ya da önce modu açın.";
const NOT_STARTED =
  "Faturalama bu ortamda başlatılmadı; ayarları kaydedip yeniden deneyin.";
const ALREADY_BILLED =
  "Bu ödemenin faturası kesilmiş ya da elle kesildi olarak işaretlenmiş.";
const SENDING =
  "Fatura şu anda NES'e gönderiliyor; birkaç dakika sonra yeniden deneyin.";
const UPLOAD_PENDING =
  "Bu faturanın NES'e yüklemesi sürüyor; işleyici NES'teki belgeyi arıyor. Sonucu bekleyin.";
const CHECK_PORTAL =
  "Bu faturanın NES'e yüklemesi başlamıştı; NES'te belgesi olabilir. Önce NES Portal'da kontrol edin; belge varsa \"Tekrar dene\" ile eşleştirin.";
const DOCUMENT_EXISTS =
  "NES'te bu ödemenin belgesi var. Belge geçerliyse \"Tekrar dene\" ile eşleştirin; değilse NES Portal'da silip ya da iptal edip yeniden işaretleyin.";
const CHANGED =
  "Fatura kaydı bu sırada değişti; sayfayı yenileyip yeniden deneyin.";
const NO_RECORD = "Bu rezervasyonda faturalanacak kart ödemesi kaydı yok.";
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
// Belge serisi: NES'te tanımlı 3 haneli önek (büyük harf/rakam, GIB ile başlamaz). Boşsa NES'teki
// etkin varsayılan seri kullanılır.
const seriesValue = lazy(() =>
  z
    .string()
    .trim()
    .toUpperCase()
    .refine(
      (v) => v === "" || (/^[A-Z0-9]{3}$/.test(v) && !v.startsWith("GIB")),
      "Fatura serisi 3 büyük harf ya da rakam olmalı (ör. RKT).",
    ),
);
const stampSchema = lazy(() => z.number().int().nullable());
// Panelden gelen ayar: startsAt sunucuda yazılır (gövdede gelirse yok sayılır); verilmeyen
// KDV kalemleri olduğu gibi kalır.
const inputSchema = lazy(() =>
  z.object({
    mode: z.enum(MODES),
    series: z
      .object({
        earsiv: seriesValue().optional(),
        efatura: seriesValue().optional(),
      })
      .optional(),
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
  series: { earsiv: "", efatura: "" },
  vat: Object.fromEntries(
    VAT_KEYS.map((k) => [
      k,
      { rate: null, exemption_code: "", exemption_reason: "" },
    ]),
  ),
  // Ödeme başına faturaya geçiş anı (migrateToPaymentInvoices); yoksa geçiş açılışta çalışır.
  migratedAt: null,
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
    series: {
      earsiv: field(seriesValue(), body?.series?.earsiv ?? "", ""),
      efatura: field(seriesValue(), body?.series?.efatura ?? "", ""),
    },
    vat: Object.fromEntries(
      VAT_KEYS.map((k) => [
        k,
        field(vatEntry(), body?.vat?.[k], fallback.vat[k]),
      ]),
    ),
    migratedAt: field(stampSchema(), body?.migratedAt ?? null, null),
  };
  return { value, repaired };
};

/**
 * Faturalanan durumun anahtarı: tutar ve iptal. İşleyici kesilen belgenin anahtarını yazar
 * (ödeme başına kayıtta düzeltme kararı buna bağlı değildir).
 */
export const invoiceKey = (r) => `${r.total}:${r.status === "cancelled"}`;

/** Faturalanan tahsilat: online (kart) yöntemli ödeme. Nakit, havale ve POS faturalanmaz. */
const online = (method) => String(method || "").startsWith("online:");
const billable = (p) => p.kind === "payment" && online(p.method);

// İşleyicinin kuyruk koşulu (invoicing-worker.mjs): iptal ya da düşmüş değil, toplam > 0, tam
// ödendi.
const eligible = (r) =>
  !["cancelled", "expired"].includes(r.status) &&
  r.total > 0 &&
  r.net_paid >= r.total;

/**
 * Fatura bilgisi panelden değişmez: fatura NES'e yüklenmeye başlamış (taslak, kesilmiş, elle
 * kesilmiş, gönderiliyor ya da yükleme izi var). Yanıtı kaybolmuş bir yükleme eski alıcıyla
 * NES'te durabilir; düzeltme NES Portal'dan yapılır.
 */
export const invoiceInfoLocked = (rec) =>
  Boolean(rec && (INFO_LOCKED.includes(rec.status) || rec.uploaded_at));

/**
 * Rezervasyonun kart iadesi durumu (kayıtlar geçerli ortamın kayıtları):
 *   billedOnline    faturası kesilmiş (taslak, kesilmiş, elle kesilmiş) ödemelerin toplamı; ödeme
 *                   tutarı olmayan eski rezervasyon başı kayıtlar sayılmaz,
 *   refundedOnline  online yöntemli iadelerin toplamı,
 *   acknowledged    "Düzeltildi" ile onaylanan iade (rezervasyonun invoice_refund_ack alanı),
 *   pending         düzeltme bekleyen iade: min(iade, faturalanan) - onaylanan.
 */
const refundOf = (r, records) => {
  const billedOnline = records
      .filter(
        (x) =>
          BILLED.includes(x.status) && Number.isSafeInteger(x.payment_amount),
      )
      .reduce((n, x) => n + x.payment_amount, 0),
    refundedOnline = (r.ledger || [])
      .filter((p) => p.kind === "refund" && online(p.method))
      .reduce((n, p) => n + Number(p.amount), 0),
    acknowledged = Number.isSafeInteger(r.invoice_refund_ack)
      ? r.invoice_refund_ack
      : 0;
  return {
    billedOnline,
    refundedOnline,
    acknowledged,
    pending: Math.max(0, Math.min(refundedOnline, billedOnline) - acknowledged),
  };
};

// 3 günden uzun NES Portal onayı bekleyen taslak (tarih: yükleme anı).
const draftStale = (rec, now) =>
  rec?.status === "draft" &&
  now - (rec.issued_at ?? rec.uploaded_at ?? rec.created_at) > DRAFT_STALE_MS;

// "Tekrar dene": hata, elle kesilmeli ve takılı kayıt (hatayla yeniden denemeyi bekleyen queued,
// kirası dolmuş sending). Kirası yaşayan sending işleyicinindir.
const retryable = (rec, now) =>
  Boolean(rec) &&
  (["failed", "manual"].includes(rec.status) ||
    (rec.status === "queued" && Boolean(rec.last_error)) ||
    (rec.status === "sending" && rec.lease_until <= now));

// "Faturası elle kesildi" engeli: faturalanmış kayıt, gönderilmekte olan kayıt ya da yükleme izli
// kuyruk kaydı (işleyici NES'teki belgeyi arıyor). Diğer yükleme izli kayıtlar (failed, manual,
// dry) için ayrıca NES'e bakılır (markManualIssued).
const manualRefusal = (rec) => {
  if (!rec) return null;
  if (BILLED.includes(rec.status)) return ALREADY_BILLED;
  if (rec.status === "sending") return SENDING;
  if (rec.status === "queued" && rec.uploaded_at) return UPLOAD_PENDING;
  return null;
};

// Müşteri faturayı yalnız canlıda, kesilmiş ve imzalanmışken indirir.
const customerReady = (rec, nesEnv) =>
  nesEnv === "production" && rec?.status === "issued" && rec.signed === true;

// NES'te belgesi olan kayıt (taslak ya da kesilmiş): panel PDF'i alabilir.
const hasDocument = (rec) =>
  Boolean(rec?.uuid && ["draft", "issued"].includes(rec.status));

const byOf = (actor) =>
  actor
    ? { id: actor.id || null, name: actor.name || actor.email || "" }
    : null;

/** Bağlantı testindeki NES hatası: yalnız durum ve NES'in (anahtardan temizlenmiş) açıklaması. */
const nesErrorText = (e) =>
  e.code === "no_identity"
    ? "NES hesabında VKN/TCKN tanımlı değil."
    : !e.status
      ? "NES'e ulaşılamadı. Bağlantıyı birazdan yeniden test edin."
      : e.status === 401 || e.status === 403
        ? `NES anahtarı geçersiz veya yetkisiz (HTTP ${e.status}).`
        : `NES bağlantısı kurulamadı: ${e.message}`;

// MongoDB'nin "indeks yok" ve "koleksiyon yok" hataları (indeks düşürmede yutulur).
const missingIndex = (e) =>
  ["IndexNotFound", "NamespaceNotFound"].includes(e?.codeName) ||
  [26, 27].includes(e?.code);

export async function createInvoicing(
  db,
  { clock, tx, env = {}, pii, notifications, workflow, nesFetch },
) {
  const nesEnv = invoicingEnv(env);
  const config = nesConfig(env);
  const client = () => (config ? createNesClient(config, nesFetch) : null);
  const idOf = (paymentId) => `${nesEnv}:pay:${paymentId}`;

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

  // Ödeme başına kaydın benzersiz indeksi. Eski rezervasyon başı kayıtlarda payment_id yoktur:
  // indeks kısmidir.
  const paymentIndex = () =>
    db.index(
      "invoices",
      { payment_id: 1, env: 1 },
      {
        unique: true,
        partialFilterExpression: { payment_id: { $exists: true } },
      },
    );

  /**
   * Ödeme başına faturaya tek seferlik geçiş (kurulumda, ayarlarda migratedAt yoksa):
   *   - eski (reservation_id, env) benzersiz indeksi düşürülür, (payment_id, env) kurulur,
   *   - ödeme kimliği olmayan eski kayıtlardan kesilmemiş olanlar (issued, draft, manual_issued
   *     dışındakiler) superseded olur: işlenmez, uyarı üretmez. Yüklemesi başlamış ya da
   *     gönderilmekte olanlar NES'te belgesi olabileceği için nes_check ile işaretlenir ve
   *     "Fatura sorunlu" filtresinde kalır,
   *   - mod açıksa geçerli ortamın startsAt'ı geçiş anına alınır (kural öncesi kart ödemeleri
   *     faturalanmaz); mod kapalıysa açılış zaten startsAt'ı yazar,
   *   - migratedAt yazılır. İkinci çalışma hiçbir şeyi değiştirmez.
   */
  const migrateToPaymentInvoices = async (now) => {
    try {
      await db.col("invoices").dropIndex(LEGACY_INDEX);
    } catch (e) {
      if (!missingIndex(e)) throw e;
    }
    await paymentIndex();
    // Önce yüklemesi başlamış ya da gönderilmekte olanlar (NES'te belgesi olabilir), sonra
    // kalanlar; ikinci adım superseded olanlara dokunmaz.
    const supersede = (extra, note, nesCheck) =>
      db.col("invoices").updateMany(
        {
          payment_id: { $exists: false },
          status: { $nin: [...BILLED, "superseded"] },
          ...extra,
        },
        [
          {
            $set: {
              superseded_from: "$status",
              status: "superseded",
              note,
              nes_check: nesCheck,
              lease_until: 0,
              lease_token: null,
            },
          },
        ],
      );
    await supersede(
      { $or: [{ uploaded_at: { $ne: null } }, { status: "sending" }] },
      NES_CHECK_NOTE,
      true,
    );
    await supersede({}, SUPERSEDED_NOTE, false);
    const created = await db.insertIfAbsent(
      "integration_settings",
      SETTINGS_ID,
      {
        id: SETTINGS_ID,
        body: { ...defaultSettings(), migratedAt: now },
        updated_at: now,
        updated_by: null,
      },
    );
    if (created) return;
    const doc = await db.one("integration_settings", { _id: SETTINGS_ID }),
      { value } = readSettings(doc?.body);
    if (value.migratedAt !== null) return;
    const set = { "body.migratedAt": now };
    if (value.mode !== "off" && value.startsAt[nesEnv] !== null)
      set[`body.startsAt.${nesEnv}`] = now;
    await db.update(
      "integration_settings",
      { _id: SETTINGS_ID, "body.migratedAt": null },
      set,
    );
  };

  // Geçiş eski benzersiz indeksi düşürmeden rezervasyon başına sorgu indeksi kurulamaz.
  if ((await settings()).migratedAt === null)
    await migrateToPaymentInvoices(clock());
  else await paymentIndex();
  await Promise.all([
    db.index("invoices", { reservation_id: 1, env: 1 }),
    db.index("invoices", { status: 1, next_attempt_at: 1 }),
  ]);

  /** Rezervasyonun geçerli ortamdaki kayıtları, ödeme anına göre (eski kayıtlar önce). */
  const recordsFor = (reservationId) =>
    db
      .col("invoices")
      .find({ env: nesEnv, reservation_id: reservationId }, db.opts())
      .sort({ payment_at: 1, created_at: 1, _id: 1 })
      .toArray();

  const newRecord = (r, p, status, now, extra = {}) => ({
    reservation_id: r.id,
    reference: r.reference,
    env: nesEnv,
    payment_id: p.id,
    payment_amount: Number(p.amount),
    payment_at: p.created_at,
    uuid: invoiceUuid(p.id, nesEnv),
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
    created_at: now,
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

  /** Rezervasyonun kart iadesi durumu (bkz. refundOf). */
  const refundState = async (r) => refundOf(r, await recordsFor(r.id));

  /**
   * Faturası kesilmiş kart ödemesinin kartla iadesi: ekibe bildirim (iade toplamı başına bir kez).
   * Yalnız canlıda: test ortamının kayıtları uyarı üretmez (kart yine gösterir). Düzeltme NES
   * Portal'da elle yapılır.
   */
  const refundAlert = async (r, records = null) => {
    const list = records ?? (await recordsFor(r.id)),
      state = refundOf(r, list);
    if (!(state.pending > 0) || nesEnv === "test") return;
    const numbers = list
      .filter((x) => BILLED.includes(x.status) && x.number)
      .map((x) => x.number);
    await alert(r, {
      kind: "invoice_refund",
      dedupeKey: `invoice-refund:${nesEnv}:${r.reference}:${state.refundedOnline}`,
      title: "Faturalı kart ödemesi iade edildi",
      subject: `Faturalı kart ödemesi iade edildi: ${r.reference}`,
      lines: [
        `Kartla ödenen ${tl(state.billedOnline)}'nin faturası kesildi, ${tl(state.refundedOnline)} iade edildi. NES Portal'da faturayı iptal edin ya da iade faturası düzenleyin.`,
        numbers.length && `Fatura no: ${numbers.join(", ")}`,
        'Düzeltme yapılınca panelde "Düzeltildi" olarak işaretleyin.',
      ],
    });
  };

  // Kartın, aksiyonların ve PDF'in kaydı (ödeme başına uçlar gelene kadar): rezervasyonun son
  // geçerli (superseded olmayan) kaydı.
  const currentOf = (records) =>
    records.filter((x) => x.status !== "superseded").at(-1) ?? null;

  const api = {
    invoiceKey,
    recordsFor,
    settings,
    refundState,
    refundAlert,
    migrateToPaymentInvoices,
    async saveSettings(input, actor = null) {
      const value = inputSchema().parse(input);
      return tx(async () => {
        const current = await settings(),
          vat = { ...current.vat },
          series = { ...current.series, ...(value.series || {}) };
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
        // yazılır. Ondan önceki kart ödemeleri faturalanmaz (kapalıyken faturalar elle kesilir).
        // Açıkken yapılan kayıt (taslak ↔ direkt, KDV oranı) startsAt'ı değiştirmez.
        const now = clock(),
          launch =
            value.mode !== "off" &&
            (current.mode === "off" || current.startsAt[nesEnv] === null);
        await db.upsert("integration_settings", SETTINGS_ID, {
          id: SETTINGS_ID,
          body: {
            mode: value.mode,
            startsAt: launch
              ? { ...current.startsAt, [nesEnv]: now }
              : current.startsAt,
            series,
            vat,
            migratedAt: current.migratedAt,
          },
          updated_at: now,
          updated_by: byOf(actor),
        });
        return settings();
      });
    },
    /**
     * Tahsilat, toplam ya da durum değiştikten sonra (işlem tamamlanınca) ve işleyici kayıt
     * kestikten sonra çağrılır. Mod açıkken açılıştan (startsAt) sonraki her kart ödemesi için
     * kuyruk kaydı açılır ("yoksa ekle": aynı ödeme için tek kayıt). Ardından iade uyarısı
     * değerlendirilir (mod kapalıyken de).
     */
    async consider(reference) {
      const s = await settings(),
        startsAt = s.startsAt[nesEnv];
      const r = await workflow.get(reference, { fresh: false });
      if (s.mode !== "off" && startsAt !== null) {
        const now = clock();
        for (const p of r.ledger)
          if (billable(p) && p.created_at >= startsAt)
            await db.insertIfAbsent(
              "invoices",
              idOf(p.id),
              newRecord(r, p, "queued", now, { mode: s.mode }),
            );
      }
      await refundAlert(r);
    },

    /** Bağlantılar sayfası: anahtar tanımlı mı, ortam ve mod (NES'e gidilmez). */
    async status() {
      return {
        configured: Boolean(config),
        env: nesEnv,
        mode: (await settings()).mode,
      };
    },

    /**
     * Ayarlar kartı ve "NES bağlantısını test et": kayıtlı ayar, anahtar durumu ve anahtar varsa
     * NES hesabının kontörü ve kimliği. VKN'nin yalnız son 4 hanesi gösterilir, TCKN hiç
     * gösterilmez; satıcı eşleşmesi katalogdaki işletme VKN'siyle karşılaştırılır. NES hatası
     * metin olarak döner (form kullanılabilir kalır). Bu ortamda faturalama başlatılmamışken mod
     * açıksa (ör. NES_ENV=production'a geçildi) ayarı kaydetmek gerektiği söylenir: açılış
     * (startsAt) sonraki kayıtta yapılır.
     */
    async overview() {
      const s = await settings(),
        nes = client();
      const out = {
        configured: Boolean(nes),
        env: nesEnv,
        mode: s.mode,
        settings: s,
        identity: null,
        credits: null,
        sellerMatches: null,
        error: null,
        hint:
          s.mode !== "off" && s.startsAt[nesEnv] === null
            ? LAUNCH_HINT[nesEnv]
            : null,
      };
      if (!nes) return out;
      const [credits, identity] = await Promise.allSettled([
        nes.credits(),
        nes.identity(),
      ]);
      for (const outcome of [credits, identity])
        if (
          outcome.status === "rejected" &&
          !(outcome.reason instanceof NesError)
        )
          throw outcome.reason;
      if (credits.status === "fulfilled") out.credits = credits.value;
      else out.error = nesErrorText(credits.reason);
      if (identity.status === "fulfilled") {
        const { id, scheme } = identity.value;
        out.identity = {
          scheme,
          last4: scheme === "VKN" ? id.slice(-4) : null,
        };
        out.sellerMatches = id === business.taxNo;
      } else out.error ??= nesErrorText(identity.reason);
      return out;
    },

    /** Rezervasyon detayındaki fatura kartı (geçerli ortamın son kaydı ve iade durumu). */
    async cardFor(reference) {
      const { s, r, rec, records } = await load(reference),
        now = clock(),
        startsAt = s.startsAt[nesEnv],
        refund = refundOf(r, records);
      return {
        status: rec?.status ?? null,
        doc_type: rec?.doc_type ?? null,
        env: nesEnv,
        number: rec?.number ?? null,
        billed_total: rec?.billed_total ?? null,
        total: r.total,
        net_paid: r.net_paid,
        last_error: rec?.last_error ?? null,
        needs_correction: refund.pending > 0,
        refund,
        draft_stale: draftStale(rec, now),
        lines: rec?.lines ?? null,
        issued_at: rec?.issued_at ?? null,
        actions: actionsFor(rec, records, refund, {
          mode: s.mode,
          startsAt,
          now,
        }),
      };
    },

    /**
     * "Tekrar dene": kayıt yeniden kuyruğa girer, hemen alınır. Deneme sayısı (geri çekilme ve
     * bildirim tekilliği ona bağlı) korunur; 24 saatlik pencere ve mükellef sorgusu sayacı yeniden
     * başlar. Yükleme izi (uploaded_at, belge türü, alıcı etiketi, UUID) korunur: yanıtı kaybolmuş
     * yükleme işleyicinin NES aramasıyla bulunur, yeniden yüklenmez. Kirası yaşayan kayda dokunulmaz.
     */
    async retry(reference, actor = null) {
      await tx(async () => {
        const { s, rec } = await load(reference),
          now = clock();
        if (s.mode === "off") throw new AppError(409, MODE_OFF);
        if (rec?.status === "sending" && rec.lease_until > now)
          throw new AppError(409, SENDING);
        if (!retryable(rec, now))
          throw new AppError(409, "Bu fatura kaydı yeniden denenemez.");
        const changed = await db.update(
          "invoices",
          {
            _id: rec._id,
            status: rec.status,
            lease_token: rec.lease_token ?? null,
            ...(rec.status === "sending" ? { lease_until: { $lte: now } } : {}),
          },
          {
            status: "queued",
            next_attempt_at: now,
            first_at: now,
            lookup_failures: 0,
            last_error: null,
            lease_until: 0,
            lease_token: null,
            last_action: { kind: "retry", by: byOf(actor), at: now },
          },
        );
        if (!changed) throw new AppError(409, CHANGED);
      });
    },

    /** "Şimdi kes": kuru kayıt (anahtar yokken hazırlanmış) kuyruğa girer; yükleme izi korunur. */
    async queueNow(reference, actor = null) {
      await tx(async () => {
        const { s, rec } = await load(reference),
          now = clock();
        if (s.mode === "off") throw new AppError(409, MODE_OFF);
        if (s.startsAt[nesEnv] === null) throw new AppError(409, NOT_STARTED);
        if (!rec) throw new AppError(409, NO_RECORD);
        if (BILLED.includes(rec.status))
          throw new AppError(409, ALREADY_BILLED);
        if (rec.status !== "dry")
          throw new AppError(
            409,
            ["queued", "sending"].includes(rec.status)
              ? "Fatura zaten sırada."
              : 'Bu fatura kaydı için "Tekrar dene"yi kullanın.',
          );
        const changed = await db.update(
          "invoices",
          { _id: rec._id, status: rec.status },
          {
            status: "queued",
            next_attempt_at: now,
            first_at: now,
            lookup_failures: 0,
            last_error: null,
            lease_until: 0,
            lease_token: null,
            last_action: { kind: "queue", by: byOf(actor), at: now },
          },
        );
        if (!changed) throw new AppError(409, CHANGED);
      });
    },

    /**
     * "Faturası elle kesildi": muhasebecinin NES Portal'da kestiği faturanın numarası yazılır;
     * kayıt manual_issued olur ve bir daha otomatik kesilmez. Faturalanmış kayıtta ve
     * gönderilmekte olan kayıtta yapılamaz. Yüklemesi başlamış kayıtta NES'te bu kaydın belgesi
     * olabilir (yanıtı kaybolmuş yükleme): işaret yalnız NES belgenin olmadığını, iptal edildiğini
     * ya da imzalanamadığını söylerse konur; NES'e sorulamazsa önce NES Portal'da kontrol edilmesi
     * istenir.
     */
    async markManualIssued(reference, { number, note = "" }, actor = null) {
      const checked = await load(reference);
      if (!checked.rec) throw new AppError(409, NO_RECORD);
      const refusal = manualRefusal(checked.rec);
      if (refusal) throw new AppError(409, refusal);
      if (checked.rec.uploaded_at) await assertNoLiveDocument(checked.rec);
      await tx(async () => {
        const rec = await db
            .col("invoices")
            .findOne({ _id: checked.rec._id }, db.opts()),
          now = clock();
        if (!rec) throw new AppError(409, CHANGED);
        const again = manualRefusal(rec);
        if (again) throw new AppError(409, again);
        // NES'te doğrulanan yükleme izi değiştiyse yeniden bakılmalı.
        if (rec.uploaded_at && rec.uploaded_at !== checked.rec.uploaded_at)
          throw new AppError(409, CHANGED);
        const changed = await db.update(
          "invoices",
          {
            _id: rec._id,
            status: rec.status,
            uploaded_at: rec.uploaded_at ?? null,
          },
          {
            status: "manual_issued",
            number,
            note: note || null,
            billed_total: rec.payment_amount ?? null,
            issued_at: now,
            last_error: null,
            lease_until: 0,
            lease_token: null,
            manual_by: byOf(actor),
          },
        );
        if (!changed) throw new AppError(409, CHANGED);
      });
    },

    /**
     * "Düzeltildi": faturalanmış kart ödemesinin iadesi NES Portal'da düzeltildi (e-Arşiv iptali
     * ya da iade faturası). Onaylanan iade (min(iade, faturalanan)) rezervasyonda tutulur, denetim
     * kaydı yazılır; uyarı kalkar. Yeni kart iadesinde uyarı yeniden çıkar.
     */
    async markCorrected(reference, { note }, actor = null) {
      await tx(async () => {
        const r = await workflow.get(reference, { fresh: false }),
          state = await refundState(r);
        if (!(state.pending > 0))
          throw new AppError(
            409,
            "Bu rezervasyonun faturasında düzeltme beklenmiyor.",
          );
        const acknowledged = Math.min(state.refundedOnline, state.billedOnline),
          now = clock();
        const changed = await db.update(
          "reservations",
          { _id: r.id, invoice_refund_ack: r.invoice_refund_ack ?? null },
          { invoice_refund_ack: acknowledged },
        );
        if (!changed) throw new AppError(409, CHANGED);
        const id = randomUUID();
        await db.insert("reservation_audit", id, {
          id,
          reservation_id: r.id,
          event: "invoice_refund_corrected",
          details: {
            note,
            acknowledged,
            previous: state.acknowledged,
            refundedOnline: state.refundedOnline,
            billedOnline: state.billedOnline,
            by: byOf(actor),
          },
          created_at: now,
        });
      });
    },

    /**
     * "Fatura sorunlu" filtresi: verilen rezervasyonlardan geçerli ortamda hata (failed), elle
     * kesilmeli (manual), 3 günden eski taslak ya da geçişte NES kontrolü bekleyen (nes_check)
     * kaydı olanlar ve kart iadesi düzeltme bekleyenler.
     */
    async problemIds(reservations) {
      if (!reservations.length) return new Set();
      const records = await db.find("invoices", {
        env: nesEnv,
        reservation_id: { $in: reservations.map((r) => r.id) },
      });
      const byReservation = new Map(),
        now = clock();
      for (const x of records)
        byReservation.set(x.reservation_id, [
          ...(byReservation.get(x.reservation_id) || []),
          x,
        ]);
      return new Set(
        reservations
          .filter((r) => {
            const list = byReservation.get(r.id) || [];
            return (
              list.some(
                (x) =>
                  ["failed", "manual"].includes(x.status) ||
                  draftStale(x, now) ||
                  (x.status === "superseded" && x.nes_check === true),
              ) || refundOf(r, list).pending > 0
            );
          })
          .map((r) => r.id),
      );
    },

    /**
     * Fatura PDF'i NES'ten çekilir (saklanmaz, anahtar tarayıcıya gitmez). Panel NES'teki son
     * belgeyi (taslak ya da kesilmiş) alır; müşteri yalnız canlıda kesilip imzalanmış son faturayı.
     */
    async pdf(reference, { customer = false } = {}) {
      const r = await workflow.get(reference, { fresh: false }),
        records = await recordsFor(r.id);
      // Anahtar yokken müşteri yapılandırma hatası görmez: fatura hazır değil sayılır.
      const rec = customer
        ? config
          ? records.filter((x) => customerReady(x, nesEnv)).at(-1)
          : null
        : records.filter(hasDocument).at(-1);
      if (!rec)
        throw new AppError(
          404,
          customer
            ? "Bu rezervasyonun faturası henüz hazır değil."
            : "Bu rezervasyonun NES'te faturası yok.",
        );
      const nes = client();
      if (!nes)
        throw new AppError(
          503,
          "NES anahtarı tanımlı değil; fatura PDF'i alınamıyor.",
        );
      try {
        return await nes.pdf(rec.uuid, rec.doc_type || "earsiv");
      } catch (e) {
        if (!(e instanceof NesError)) throw e;
        console.error(
          JSON.stringify({
            level: "error",
            job: "invoicing",
            reference: r.reference,
            step: "pdf",
            error: e.name,
            message: String(e.message || "").slice(0, 300),
          }),
        );
        throw new AppError(
          502,
          "Fatura PDF'i NES'ten alınamadı. Birazdan yeniden deneyin.",
        );
      }
    },

    /**
     * Müşteri belgesindeki fatura özeti: indirilebilir mi (NES anahtarı tanımlı, canlıda kesilmiş
     * ve imzalanmış) ve son faturanın numarası. Okunamazsa indirilemez sayılır ve loglanır;
     * rezervasyon belgesi yine döner.
     */
    async customerSummary(r) {
      try {
        const rec = config
          ? (await recordsFor(r.id))
              .filter((x) => customerReady(x, nesEnv))
              .at(-1)
          : null;
        return rec
          ? { available: true, number: rec.number ?? null }
          : { available: false, number: null };
      } catch (e) {
        console.error(
          JSON.stringify({
            level: "error",
            job: "invoicing",
            reference: r?.reference,
            step: "summary",
            error: e?.name,
            message: String(e?.message || "").slice(0, 300),
          }),
        );
        return { available: false, number: null };
      }
    },
  };

  const load = async (reference) => {
    const [s, r] = await Promise.all([
      settings(),
      workflow.get(reference, { fresh: false }),
    ]);
    const records = await recordsFor(r.id);
    return { s, r, records, rec: currentOf(records) };
  };

  // Yüklemesi başlamış kaydın NES'te yaşayan belgesi (taslak, imza bekleyen ya da kesilmiş) var mı.
  const assertNoLiveDocument = async (rec) => {
    const nes = client();
    if (!nes) throw new AppError(409, CHECK_PORTAL);
    let found;
    try {
      found = await nes.find(rec.uuid, rec.doc_type || "earsiv");
    } catch (e) {
      if (!(e instanceof NesError)) throw e;
      throw new AppError(409, CHECK_PORTAL);
    }
    if (!["missing", "canceled", "rejected"].includes(found.state))
      throw new AppError(409, DOCUMENT_EXISTS);
  };

  // Kartın aksiyonları (panelde yalnız bunların düğmesi görünür):
  //   retry      "Tekrar dene": failed, manual ve takılı kayıt (bkz. retryable); mod açıkken.
  //   queue      "Şimdi kes": dry kayıt; mod açık ve bu ortamda faturalama başlatılmışken.
  //   manual     "Faturası elle kesildi": faturalanmamış kayıt varken (bkz. manualRefusal).
  //              Yükleme izli kayıtta sunucu önce NES'e bakar.
  //   corrected  "Düzeltildi": kart iadesi düzeltme beklerken.
  //   pdf        NES'te belge varken (taslak ya da kesilmiş) ve anahtar tanımlıyken.
  //   edit_info  "Fatura bilgisini düzenle": hiçbir kaydın fatura bilgisi kilitli değilken
  //              (invoiceInfoLocked).
  const actionsFor = (rec, records, refund, { mode, startsAt, now }) => {
    const on = mode !== "off",
      offered = new Set();
    if (on && retryable(rec, now)) offered.add("retry");
    if (on && startsAt !== null && rec?.status === "dry") offered.add("queue");
    if (rec && !manualRefusal(rec)) offered.add("manual");
    if (refund.pending > 0) offered.add("corrected");
    if (config && hasDocument(rec)) offered.add("pdf");
    if (!records.some(invoiceInfoLocked)) offered.add("edit_info");
    return ACTIONS.filter((a) => offered.has(a));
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
