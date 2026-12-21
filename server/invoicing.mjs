// Otomatik fatura: fatura kaydı, ayarlar ve tam ödeme tetiği. `invoices` koleksiyonundaki
// kayıt aynı zamanda kuyruktur; NES'e gönderim ayrı bir işleyicinin işidir. Rezervasyon başına
// ve ortam (NES_ENV) başına tek kayıt: `_id` = `${env}:${reservationId}`.
// workflow her tahsilat, toplam ve durum değişikliğinden sonra (işlem tamamlanınca) consider()
// çağırır. Tam ödenen rezervasyon kuyruğa girer; faturalanmış rezervasyonun tutarı değişirse ya
// da fatura kesilmeden kapanan rezervasyonda tahsilat kalırsa ekibe uyarı gider. Kuyruğu NES'e
// gönderen işleyici (processBatch, pollOpenDocuments, sweep) invoicing-worker.mjs'tedir.
// Panel ve müşteri uçlarının metotları (kart, aksiyonlar, sorunlu filtresi, PDF, bağlantı testi)
// da buradadır; rotalar invoicing-api.mjs'te.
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
// Faturası kesilmiş (ya da elle kesildiği bilinen) kayıtlar: tutar değişince düzeltme gerekir.
const BILLED = ["issued", "draft", "manual_issued", "pre_launch"];
// Fatura bilgisinin panelden değişmediği durumlar (yükleme izi de kilitler; invoiceInfoLocked).
const INFO_LOCKED = [
  "draft",
  "issued",
  "manual_issued",
  "pre_launch",
  "sending",
];
// Fatura kartının aksiyonları, düğme sırasıyla (bkz. actionsFor).
const ACTIONS = ["retry", "queue", "manual", "corrected", "pdf", "edit_info"];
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
  "Bu rezervasyonun faturası kesilmiş ya da elle kesildi olarak işaretlenmiş.";
const SENDING =
  "Fatura şu anda NES'e gönderiliyor; birkaç dakika sonra yeniden deneyin.";
const UPLOAD_PENDING =
  "Bu faturanın NES'e yüklemesi sürüyor; işleyici NES'teki belgeyi arıyor. Sonucu bekleyin.";
const CHECK_PORTAL =
  "Bu faturanın NES'e yüklemesi başlamıştı; NES'te belgesi olabilir. Önce NES Portal'da kontrol edin; belge varsa \"Tekrar dene\" ile eşleştirin.";
const DOCUMENT_EXISTS =
  "NES'te bu rezervasyonun belgesi var. Belge geçerliyse \"Tekrar dene\" ile eşleştirin; değilse NES Portal'da silip ya da iptal edip yeniden işaretleyin.";
const CHANGED =
  "Fatura kaydı bu sırada değişti; sayfayı yenileyip yeniden deneyin.";
const NOT_ELIGIBLE =
  "Tam ödenmemiş ya da iptal edilmiş rezervasyonun faturası kesilemez.";
// Açılıştan önce ödemesi olan, o anlardaki toplamı çıkarılamayan rezervasyon: elle kesilmiş fatura
// olabilir; belirsizlikte kesilmez.
const PRE_LAUNCH_PAID =
  "Açılıştan önce ödeme alınmıştı; NES Portal'da elle kesilmiş fatura olup olmadığını kontrol edin.";
// pre_launch kayıtlarının notları (açılışta ya da tam ödeme anında yazılır).
const HELD_NOTE =
  "Açılıştan önce tam ödenmişti; faturasının elle kesildiği varsayıldı";
const PAUSE_QUEUED_NOTE = "Duraklama sırasında elle faturalandığı varsayıldı";
const PAUSE_PAID_NOTE =
  "Fatura modu kapalıyken tam ödendi; elle faturalandığı varsayıldı";
// Açılış bildiriminde listelenen en çok referans (grup başına).
const NOTICE_LIST = 50;
// Toplamı değiştiren denetim olayları. Tutarları (details.totalBefore/totalAfter) yazılmamışsa o
// andaki toplam değişikliği bilinmez (ör. eski sefer taşıma kayıtları).
const TOTAL_EVENTS = [
  "extra_added",
  "extra_updated",
  "extra_removed",
  "manual_discount_added",
  "manual_discount_removed",
  "passengers_added",
  "passengers_removed",
  "custom_job_updated",
  "moved",
];
const TOTAL_AUDITS = {
  $or: [
    { "details.totalAfter": { $exists: true } },
    { event: { $in: TOTAL_EVENTS } },
  ],
};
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
  };
  return { value, repaired };
};

/** Faturalanan durumun anahtarı: tutar ve iptal. Değişirse düzeltme gerekir. */
export const invoiceKey = (r) => `${r.total}:${r.status === "cancelled"}`;

// Aynı andaki toplam değişikliklerinin başlangıç ve bitiş toplamı (sıraları bilinmez; zincirden,
// yani birinin sonucunun ötekinin başlangıcı olmasından bulunur). Tutarı yazılmamış değişiklik
// varsa ya da zincir kurulamıyorsa bilinmez (null).
const edges = (list) => {
  if (list.includes(null)) return { start: null, end: null };
  const starts = list.filter(
      (c) => !list.some((o) => o !== c && o.after === c.before),
    ),
    ends = list.filter(
      (c) => !list.some((o) => o !== c && o.before === c.after),
    );
  return {
    start: starts.length === 1 ? starts[0].before : null,
    end: ends.length === 1 ? ends[0].after : null,
  };
};

/**
 * Açılıştan (startsAt) önce net tahsilat rezervasyonun o anki toplamını karşıladı mı? Açılıştan
 * önceki tahsilat ve iadeler, denetim kayıtlarındaki tutarlardan (totalBefore/totalAfter) çıkarılan
 * toplam geçmişine karşı sırayla oynatılır; aynı andaki kayıtlar birlikte uygulanır. Bir andaki
 * toplam, o andan önceki son değişikliğin sonucu ve sonraki ilk değişikliğin başlangıcıdır (sonra
 * değişiklik yoksa bugünkü toplam); ikisi çelişirse ya da ikisi de bilinmiyorsa (tutarı yazılmamış
 * değişiklik) o andaki toplam bilinmez.
 *   none     açılıştan önce ödeme yok ya da toplam hiç karşılanmadı,
 *   held     karşılandı (faturası elle kesildi); total en son karşılandığı andaki toplam,
 *   unknown  karşılanmadı ama tahsilat varken toplamı bilinmeyen bir an var.
 */
export function paidBeforeLaunch({ total, ledger, audits }, startsAt) {
  const money = ledger.filter(
    (p) =>
      p.created_at < startsAt && (p.kind === "payment" || p.kind === "refund"),
  );
  if (!money.some((p) => p.kind === "payment")) return { state: "none" };
  const byTime = new Map();
  for (const a of audits) {
    const d = a.details || {},
      known = Number.isFinite(d.totalBefore) && Number.isFinite(d.totalAfter);
    // Aynı seferde koltuk değişikliği toplamı değiştirmez.
    if (
      !known &&
      (!TOTAL_EVENTS.includes(a.event) ||
        (a.event === "moved" && d.from === d.to))
    )
      continue;
    const list = byTime.get(a.created_at) || [];
    list.push(known ? { before: d.totalBefore, after: d.totalAfter } : null);
    byTime.set(a.created_at, list);
  }
  const groups = [...byTime]
    .sort(([a], [b]) => a - b)
    .map(([at, list]) => ({ at, ...edges(list) }));
  // t anındaki kayıtlar uygulandıktan sonraki toplam; bilinmiyorsa null.
  const totalAt = (t) => {
    const i = groups.findLastIndex((g) => g.at <= t),
      after = i + 1 < groups.length ? groups[i + 1].start : total,
      before = i < 0 ? null : groups[i].end;
    if (before === null || after === null) return before ?? after;
    return before === after ? before : null;
  };
  const times = [
    ...new Set([
      ...money.map((p) => p.created_at),
      ...groups.filter((g) => g.at < startsAt).map((g) => g.at),
    ]),
  ].sort((a, b) => a - b);
  let held = null,
    unknown = false;
  for (const t of times) {
    const net = money
        .filter((p) => p.created_at <= t)
        .reduce(
          (n, p) => n + (p.kind === "refund" ? -1 : 1) * Number(p.amount),
          0,
        ),
      at = totalAt(t);
    if (at === null) unknown ||= net > 0;
    else if (at > 0 && net >= at) held = at;
  }
  if (held !== null) return { state: "held", total: held };
  return { state: unknown ? "unknown" : "none" };
}

// Kuyruğa girme koşulları (tarih ve mod dışında): iptal ya da düşmüş değil, toplam > 0, tam ödendi.
const eligible = (r) =>
  !["cancelled", "expired"].includes(r.status) &&
  r.total > 0 &&
  r.net_paid >= r.total;

/**
 * Fatura bilgisi panelden değişmez: fatura NES'e yüklenmeye başlamış (taslak, kesilmiş, elle
 * kesilmiş, açılıştan önce, gönderiliyor ya da yükleme izi var). Yanıtı kaybolmuş bir yükleme eski
 * alıcıyla NES'te durabilir; düzeltme NES Portal'dan yapılır.
 */
export const invoiceInfoLocked = (rec) =>
  Boolean(rec && (INFO_LOCKED.includes(rec.status) || rec.uploaded_at));

// Faturalanmış kaydın tutarı ya da iptal durumu faturalanandan (ya da son düzeltmeden) farklı.
const needsCorrection = (r, rec) =>
  Boolean(
    rec && BILLED.includes(rec.status) && rec.billed_key !== invoiceKey(r),
  );

// Fatura kesilmeden kapanan rezervasyonda kalan tahsilat (kaydı olmayan rezervasyon için): iptal
// ya da gelmedi, tahsilat var ve tahsilat açılıştan sonra (dequeued: kayıt kuyruktan düşürüldü).
// Tam ödenip gelmeyen müşterinin faturası kuyruktan kesilir; o "faturasız tahsilat" sayılmaz.
const unbilled = (r, startsAt, dequeued = false) =>
  startsAt !== null &&
  ["cancelled", "no_show"].includes(r.status) &&
  r.net_paid > 0 &&
  (r.status === "cancelled" || r.net_paid < r.total) &&
  (dequeued || (r.ledger.at(-1)?.created_at ?? 0) >= startsAt);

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

// Duraklamadan dönüşte "Açılıştan önce" sayılan kayıt (kuyrukta bekliyordu ya da mod kapalıyken
// tam ödendi): faturası elle kesilmemiş olabilir; NES'te belgesi yoktur. "Şimdi kes" ve "Faturası
// elle kesildi" bu kayıtlarda açıktır.
const pausedRecord = (rec) =>
  rec?.status === "pre_launch" && rec.paused === true;

// "Faturası elle kesildi" engeli: faturalanmış kayıt (duraklama kaydı hariç), gönderilmekte olan
// kayıt ya da yükleme izli kuyruk kaydı (işleyici NES'teki belgeyi arıyor). Diğer yükleme izli
// kayıtlar (failed, manual, dry) için ayrıca NES'e bakılır (markManualIssued).
const manualRefusal = (rec) => {
  if (!rec) return null;
  if (BILLED.includes(rec.status) && !pausedRecord(rec)) return ALREADY_BILLED;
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

export async function createInvoicing(
  db,
  { clock, tx, env = {}, pii, notifications, workflow, nesFetch },
) {
  const nesEnv = invoicingEnv(env);
  const config = nesConfig(env);
  const client = () => (config ? createNesClient(config, nesFetch) : null);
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
    // Duraklamadan dönüşte pre_launch olan kayıt (bkz. pausedRecord).
    paused: false,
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

  // Rezervasyonların toplam değiştiren denetim kayıtları (paidBeforeLaunch için).
  const totalAudits = async (ids) => {
    const byReservation = new Map();
    if (!ids.length) return byReservation;
    for (const a of await db.find(
      "reservation_audit",
      { reservation_id: { $in: ids }, ...TOTAL_AUDITS },
      {
        projection: { reservation_id: 1, event: 1, details: 1, created_at: 1 },
      },
    ))
      byReservation.set(a.reservation_id, [
        ...(byReservation.get(a.reservation_id) || []),
        a,
      ]);
    return byReservation;
  };

  // Açılış işaretlemesi: o an tam ödenmiş, iptal edilmemiş her rezervasyon pre_launch kaydı
  // alır. Faturaları elle kesildi; sonradan fark ödense de otomatik faturalanmazlar. O an tam
  // ödenmemiş ama açılıştan önce bir an tam ödenmiş rezervasyon da (ör. tam ödendikten sonra
  // ekstra eklendi) o anki toplamla işaretlenir; fark ödenince ikinci fatura kesilmez, düzeltme
  // uyarısı çıkar. Toplam geçmişi çıkarılamayanlar burada işaretlenmez: tam ödenince consider elle
  // kontrole bırakır. paused: duraklamadan dönüş (kayıtlar "Şimdi kes"e açıktır). İşaretlenen
  // rezervasyonların referansları döner.
  const markPreLaunch = async (now, { paused = false } = {}) => {
    const ledger = new Map();
    for (const p of await db.find(
      "payment_ledger",
      { kind: { $in: ["payment", "refund"] } },
      {
        projection: { reservation_id: 1, kind: 1, amount: 1, created_at: 1 },
      },
    ))
      ledger.set(p.reservation_id, [
        ...(ledger.get(p.reservation_id) || []),
        p,
      ]);
    const netOf = (id) =>
      (ledger.get(id) || []).reduce(
        (n, p) => n + (p.kind === "refund" ? -1 : 1) * Number(p.amount),
        0,
      );
    const ids = [...ledger.keys()].filter((id) => netOf(id) > 0);
    if (!ids.length) return [];
    const rows = await db.find(
      "reservations",
      { _id: { $in: ids }, status: { $nin: ["cancelled", "expired"] } },
      { projection: { id: 1, reference: 1, total: 1, status: 1 } },
    );
    const recorded = new Set(
      (
        await db.find(
          "invoices",
          { env: nesEnv, reservation_id: { $in: rows.map((r) => r.id) } },
          { projection: { reservation_id: 1 } },
        )
      ).map((x) => x.reservation_id),
    );
    const fresh = rows.filter((r) => !recorded.has(r.id)),
      paidNow = (r) => eligible({ ...r, net_paid: netOf(r.id) });
    const audits = await totalAudits(
      fresh.filter((r) => !paidNow(r) && r.total > 0).map((r) => r.id),
    );
    const marked = [];
    for (const r of fresh) {
      let billed = r.total,
        note = null;
      if (!paidNow(r)) {
        if (!(r.total > 0)) continue;
        const past = paidBeforeLaunch(
          {
            total: r.total,
            ledger: ledger.get(r.id),
            audits: audits.get(r.id) || [],
          },
          now,
        );
        if (past.state !== "held") continue;
        billed = past.total;
        note = HELD_NOTE;
      }
      const created = await db.insertIfAbsent(
        "invoices",
        idOf(r.id),
        newRecord(r, "pre_launch", now, {
          billed_total: billed,
          billed_key: invoiceKey({ total: billed }),
          note: paused ? PAUSE_PAID_NOTE : note,
          paused,
        }),
      );
      if (created) marked.push(r.reference);
    }
    return marked;
  };

  // Duraklamadan dönüş: kuyrukta bekleyen ve yüklemesi hiç başlamamış (uploaded_at yok) kayıtların
  // duraklama sırasında elle faturalandığı varsayılır; o anki toplamla pre_launch olurlar, ikinci
  // fatura kesilmez (açılış bildirimi bunları listeler; faturası kesilmemişse "Şimdi kes" açıktır).
  // Yalnız hâlâ tam ödenmiş, iptal edilmemiş rezervasyonlar: duraklamada iptal edilen ya da toplamı
  // artan kayıt kuyrukta kalır, işleyici siler ve consider uyarısını verir. Yüklemesi başlamış
  // kaydı işleyici NES'te arayıp sahiplenir; sending, failed, manual ve dry kayıtlara dokunulmaz.
  // İşaretlenen rezervasyonların referansları döner.
  const markPaused = async () => {
    const queued = await db.find(
      "invoices",
      { env: nesEnv, status: "queued", uploaded_at: null },
      { projection: { reservation_id: 1 } },
    );
    if (!queued.length) return [];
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
      { projection: { id: 1, reference: 1, total: 1, status: 1 } },
    );
    const marked = [];
    for (const r of rows)
      if (
        eligible({ ...r, net_paid: net.get(r.id) || 0 }) &&
        (await db.update(
          "invoices",
          { _id: idOf(r.id), status: "queued", uploaded_at: null },
          {
            status: "pre_launch",
            billed_total: r.total,
            billed_key: invoiceKey(r),
            last_error: null,
            note: PAUSE_QUEUED_NOTE,
            paused: true,
          },
        ))
      )
        marked.push(r.reference);
    return marked;
  };

  // Açılışta (ya da duraklamadan dönüşte) "Açılıştan önce" sayılan rezervasyonlar ekibe tek
  // bildirimle bildirilir: sayı ve referanslar (kişisel veri yok). Tekillik ortam ve açılış anına
  // göre.
  const launchNotice = ({ at, paused, dequeued, marked }) => {
    const list = (refs) =>
      refs.slice(0, NOTICE_LIST).join(", ") +
      (refs.length > NOTICE_LIST
        ? ` … ve ${refs.length - NOTICE_LIST} rezervasyon daha`
        : "");
    const title = paused
      ? "Otomatik fatura yeniden açıldı"
      : "Otomatik fatura açıldı";
    const count = dequeued.length + marked.length;
    return notifications.notifyAgency({
      subject:
        (nesEnv === "test" ? "(Test ortamı) " : "") +
        `${title}: ${count} rezervasyon otomatik faturalanmayacak`,
      body: [
        title,
        dequeued.length &&
          `Sırada bekleyen ${dequeued.length} fatura kesilmedi; mod kapalıyken elle kesildiği varsayıldı: ${list(dequeued)}`,
        marked.length &&
          (paused
            ? `Mod kapalıyken tam ödenen ${marked.length} rezervasyonun faturasının elle kesildiği varsayıldı: ${list(marked)}`
            : `Açılıştan önce tam ödenmiş ${marked.length} rezervasyonun faturasının elle kesildiği varsayıldı: ${list(marked)}`),
        paused
          ? 'Bunlardan NES Portal\'da elle kesilmeyen fatura varsa rezervasyonun Fatura kartından "Şimdi kes" ile kesin.'
          : 'Bu rezervasyonlar panelde "Açılıştan önce" olarak görünür ve otomatik faturalanmaz.',
      ]
        .filter(Boolean)
        .join("\n"),
      actionUrl: (env.PUBLIC_BASE_URL || "") + "/yonetim?sekme=reservations",
      pushUrl: "/yonetim?sekme=reservations",
      kind: "invoice_launch",
      dedupeKey: `invoice-launch:${nesEnv}:${at}`,
    });
  };

  // Tam ödeme kuyruğa girmeden önce: açılıştan önceki tahsilat toplamı hiç karşıladıysa faturası
  // elle kesildi (bkz. paidBeforeLaunch). Ödemeleri açılıştan sonra olan rezervasyonda denetim
  // kaydı okunmaz.
  const launchHistory = async (r, startsAt) => {
    if (!r.ledger.some((p) => p.kind === "payment" && p.created_at < startsAt))
      return { state: "none" };
    const audits = await totalAudits([r.id]);
    return paidBeforeLaunch(
      { total: r.total, ledger: r.ledger, audits: audits.get(r.id) || [] },
      startsAt,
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

  // Düzeltme ve faturasız tahsilat uyarıları yalnız canlıda: test ortamının kayıtları hiçbir
  // sayıma ve uyarıya girmez (kart ve "Fatura sorunlu" filtresi yine gösterir). İşleyicinin hata
  // ve elle kesilmeli bildirimleri test ortamında da gider (açılış adım 2).
  const correctionAlert = async (r, rec) => {
    if (nesEnv === "test") return;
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

  const unbilledAlert = async (r) => {
    if (nesEnv === "test") return;
    await alert(r, {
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
  };

  // Açılıştan önce ödemesi olan, toplam geçmişi çıkarılamayan rezervasyon elle kontrole kaldı.
  const preLaunchAlert = (r) =>
    alert(r, {
      kind: "invoice_problem",
      dedupeKey: `invoice:${nesEnv}:${r.reference}:manual:0`,
      title: "Fatura elle kesilmeli",
      subject: `Fatura elle kesilmeli: ${r.reference}`,
      lines: [
        PRE_LAUNCH_PAID,
        'Elle kesilmiş fatura varsa panelde "Faturası elle kesildi" olarak işaretleyin; yoksa "Tekrar dene" ile otomatik kesin.',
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
        // yazılır, o an tam ödenmişler pre_launch işaretlenir. Kapalıyken faturalar elle kesilir;
        // yeniden açılışta aradaki tam ödenmişler de işaretlenir, ikinci fatura kesilmez. Açıkken
        // yapılan kayıt (taslak ↔ direkt, KDV oranı) startsAt'ı değiştirmez. İşaretleme ayardan
        // önce yapılır; yarıda kalırsa startsAt yazılmaz, sonraki kayıt işaretlemeyi tekrarlar
        // (kayıtlar "yoksa ekle" ile açılır). Duraklamadan dönüşte kuyrukta yüklenmemiş bekleyenler
        // de pre_launch olur (markPaused). İşaretlenenler ekibe tek bildirimle listelenir; bildirim
        // işlem tamamlanınca kuyruğa yazılır.
        const now = clock(),
          launch =
            value.mode !== "off" &&
            (current.mode === "off" || current.startsAt[nesEnv] === null);
        if (launch) {
          // Bu ortamda daha önce açılmışsa duraklamadan dönüştür.
          const paused = current.startsAt[nesEnv] !== null;
          const dequeued = await markPaused(),
            marked = await markPreLaunch(now, { paused });
          if (dequeued.length || marked.length)
            await launchNotice({ at: now, paused, dequeued, marked });
        }
        await db.upsert("integration_settings", SETTINGS_ID, {
          id: SETTINGS_ID,
          body: {
            mode: value.mode,
            startsAt: launch
              ? { ...current.startsAt, [nesEnv]: now }
              : current.startsAt,
            series,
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
        if (needsCorrection(r, rec)) await correctionAlert(r, rec);
        return;
      }
      // Mod kapalıyken yalnız kuyruğa alma durur; uyarılar sürer.
      if (s.mode !== "off" && eligible(r)) {
        const paidAt = await paidMoment(r);
        if (paidAt >= startsAt) {
          const now = clock(),
            past = await launchHistory(r, startsAt);
          // Açılıştan önce bir an tam ödenmişti (faturası elle kesildi): o anki toplamla
          // pre_launch; tutar farklıysa düzeltme uyarısı gider.
          if (past.state === "held") {
            const rec = newRecord(r, "pre_launch", now, {
              billed_total: past.total,
              billed_key: invoiceKey({ total: past.total }),
              note: HELD_NOTE,
            });
            if (
              (await db.insertIfAbsent("invoices", idOf(r.id), rec)) &&
              needsCorrection(r, rec)
            )
              await correctionAlert(r, rec);
            return;
          }
          // Açılıştan önce ödemesi var ama tam ödenip ödenmediği çıkarılamıyor: kesilmez.
          if (past.state === "unknown") {
            if (
              await db.insertIfAbsent(
                "invoices",
                idOf(r.id),
                newRecord(r, "manual", now, {
                  mode: s.mode,
                  paid_at: paidAt,
                  last_error: PRE_LAUNCH_PAID,
                }),
              )
            )
              await preLaunchAlert(r);
            return;
          }
          await db.insertIfAbsent(
            "invoices",
            idOf(r.id),
            newRecord(r, "queued", now, { mode: s.mode, paid_at: paidAt }),
          );
          return;
        }
      }
      // Fatura kesilmeden kapanan rezervasyonda kalan tahsilat.
      if (unbilled(r, startsAt, dequeued)) await unbilledAlert(r);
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
     * (startsAt ve açılış işaretlemesi) sonraki kayıtta yapılır.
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

    /** Rezervasyon detayındaki fatura kartı (geçerli ortamın kaydı). */
    async cardFor(reference) {
      const { s, r, rec } = await load(reference),
        now = clock(),
        startsAt = s.startsAt[nesEnv];
      return {
        status: rec?.status ?? null,
        doc_type: rec?.doc_type ?? null,
        env: nesEnv,
        number: rec?.number ?? null,
        // Faturalanan (ya da son düzeltmede yazılan) tutar; düzeltme uyarısıyla aynı.
        billed_total: rec?.correction?.total ?? rec?.billed_total ?? null,
        total: r.total,
        net_paid: r.net_paid,
        last_error: rec?.last_error ?? null,
        needs_correction: needsCorrection(r, rec),
        unbilled: !rec && unbilled(r, startsAt),
        draft_stale: draftStale(rec, now),
        paused: pausedRecord(rec),
        lines: rec?.lines ?? null,
        correction: rec?.correction ?? null,
        issued_at: rec?.issued_at ?? null,
        actions: actionsFor(r, rec, { mode: s.mode, startsAt, now }),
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

    /**
     * "Şimdi kes": kuru kayıt (anahtar yokken hazırlanmış) kuyruğa girer; yükleme izi varsa
     * korunur. Duraklamadan dönüşte "Açılıştan önce" sayılan kayıt (pausedRecord; NES'te belgesi
     * yok) hâlâ tam ödenmişse kuyruğa girer: personel duraklamada elle kesilmediğini teyit eder.
     * Kaydı olmayan tam ödenmiş rezervasyon için kayıt açılır (aynı deterministik _id, "yoksa
     * ekle"); personel istediği için tam ödendi anı startsAt'la karşılaştırılmaz.
     */
    async queueNow(reference, actor = null) {
      await tx(async () => {
        const { s, r, rec } = await load(reference),
          now = clock(),
          lastAction = { kind: "queue", by: byOf(actor), at: now };
        if (s.mode === "off") throw new AppError(409, MODE_OFF);
        if (s.startsAt[nesEnv] === null) throw new AppError(409, NOT_STARTED);
        if (rec) {
          const paused = pausedRecord(rec);
          if (BILLED.includes(rec.status) && !paused)
            throw new AppError(409, ALREADY_BILLED);
          if (rec.status !== "dry" && !paused)
            throw new AppError(
              409,
              ["queued", "sending"].includes(rec.status)
                ? "Fatura zaten sırada."
                : 'Bu fatura kaydı için "Tekrar dene"yi kullanın.',
            );
          if (paused && !eligible(r)) throw new AppError(409, NOT_ELIGIBLE);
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
              last_action: lastAction,
              // Açılıştan önce sayılan kayıt: faturalanan tutar işleyicinin yüklemesiyle yazılır.
              ...(paused
                ? {
                    mode: s.mode,
                    billed_total: null,
                    billed_key: null,
                    note: null,
                  }
                : {}),
            },
          );
          if (!changed) throw new AppError(409, CHANGED);
          return;
        }
        if (!eligible(r)) throw new AppError(409, NOT_ELIGIBLE);
        const created = await db.insertIfAbsent(
          "invoices",
          idOf(r.id),
          newRecord(r, "queued", now, {
            mode: s.mode,
            paid_at: await paidMoment(r),
            last_action: lastAction,
          }),
        );
        if (!created) throw new AppError(409, CHANGED);
      });
    },

    /**
     * "Faturası elle kesildi": muhasebecinin NES Portal'da kestiği faturanın numarası yazılır;
     * kayıt manual_issued olur ve bir daha otomatik kesilmez (kayıt yoksa deterministik _id ile
     * açılır). Faturalanmış kayıtta ve gönderilmekte olan kayıtta yapılamaz. Yüklemesi başlamış
     * kayıtta NES'te bu kaydın belgesi olabilir (yanıtı kaybolmuş yükleme): işaret yalnız NES belgenin
     * olmadığını, iptal edildiğini ya da imzalanamadığını söylerse konur; NES'e sorulamazsa önce
     * NES Portal'da kontrol edilmesi istenir.
     */
    async markManualIssued(reference, { number, note = "" }, actor = null) {
      const checked = await load(reference);
      const refusal = manualRefusal(checked.rec);
      if (refusal) throw new AppError(409, refusal);
      if (checked.rec?.uploaded_at) await assertNoLiveDocument(checked.rec);
      await tx(async () => {
        const { r, rec } = await load(reference),
          now = clock();
        const set = {
          status: "manual_issued",
          number,
          note: note || null,
          billed_total: r.total,
          billed_key: invoiceKey(r),
          issued_at: now,
          last_error: null,
          lease_until: 0,
          lease_token: null,
          manual_by: byOf(actor),
        };
        if (!rec) {
          const created = await db.insertIfAbsent(
            "invoices",
            idOf(r.id),
            newRecord(r, "manual_issued", now, set),
          );
          if (!created) throw new AppError(409, CHANGED);
          return;
        }
        const again = manualRefusal(rec);
        if (again) throw new AppError(409, again);
        // NES'te doğrulanan yükleme izi değiştiyse yeniden bakılmalı.
        if (rec.uploaded_at && rec.uploaded_at !== checked.rec?.uploaded_at)
          throw new AppError(409, CHANGED);
        const changed = await db.update(
          "invoices",
          {
            _id: rec._id,
            status: rec.status,
            uploaded_at: rec.uploaded_at ?? null,
          },
          set,
        );
        if (!changed) throw new AppError(409, CHANGED);
      });
    },

    /**
     * "Düzeltildi": faturadan sonraki tutar değişikliği ya da iptal NES Portal'da düzeltildi (ör.
     * iade faturası). Faturalanan anahtar bugünküne çekilir, düzeltme notu yazılır; uyarı kalkar.
     * Tutar yeniden değişirse uyarı yeniden çıkar.
     */
    async markCorrected(reference, { note }, actor = null) {
      await tx(async () => {
        const { r, rec } = await load(reference);
        if (!needsCorrection(r, rec))
          throw new AppError(
            409,
            "Bu rezervasyonun faturasında düzeltme beklenmiyor.",
          );
        const changed = await db.update(
          "invoices",
          { _id: rec._id, status: rec.status, billed_key: rec.billed_key },
          {
            billed_key: invoiceKey(r),
            correction: {
              total: r.total,
              note,
              by: byOf(actor),
              at: clock(),
            },
          },
        );
        if (!changed) throw new AppError(409, CHANGED);
      });
    },

    /**
     * "Fatura sorunlu" filtresi: verilen rezervasyonlardan geçerli ortamda hata (failed), elle
     * kesilmeli (manual), düzeltme gerekli, faturasız tahsilat ya da 3 günden eski taslak olanlar.
     */
    async problemIds(reservations) {
      if (!reservations.length) return new Set();
      const [s, records] = await Promise.all([
        settings(),
        db.find("invoices", {
          env: nesEnv,
          reservation_id: { $in: reservations.map((r) => r.id) },
        }),
      ]);
      const byReservation = new Map(records.map((x) => [x.reservation_id, x])),
        startsAt = s.startsAt[nesEnv],
        now = clock();
      return new Set(
        reservations
          .filter((r) => {
            const rec = byReservation.get(r.id) ?? null;
            return (
              ["failed", "manual"].includes(rec?.status) ||
              needsCorrection(r, rec) ||
              (!rec && unbilled(r, startsAt)) ||
              draftStale(rec, now)
            );
          })
          .map((r) => r.id),
      );
    },

    /**
     * Fatura PDF'i NES'ten çekilir (saklanmaz, anahtar tarayıcıya gitmez). Panel NES'teki her
     * belgeyi (taslak ya da kesilmiş) alır; müşteri yalnız canlıda kesilip imzalanmış faturayı.
     */
    async pdf(reference, { customer = false } = {}) {
      const r = await workflow.get(reference, { fresh: false }),
        rec = await recordFor(r.id);
      // Anahtar yokken müşteri yapılandırma hatası görmez: fatura hazır değil sayılır.
      if (
        customer ? !(config && customerReady(rec, nesEnv)) : !hasDocument(rec)
      )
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
     * ve imzalanmış) ve numarası. Okunamazsa indirilemez sayılır ve loglanır; rezervasyon belgesi
     * yine döner.
     */
    async customerSummary(r) {
      try {
        const rec = await recordFor(r.id),
          available = Boolean(config) && customerReady(rec, nesEnv);
        return { available, number: available ? (rec.number ?? null) : null };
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
    return { s, r, rec: await recordFor(r.id) };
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
  //   queue      "Şimdi kes": dry, duraklama kaydı (pausedRecord; hâlâ tam ödenmişken) ya da
  //              kaydı olmayan tam ödenmiş rezervasyon; mod açık ve bu ortamda faturalama
  //              başlatılmışken.
  //   manual     "Faturası elle kesildi": faturalanmış kayıt yokken (kayıt yok, yüklemesi
  //              başlamamış queued, dry, failed, manual, duraklama kaydı). Kayıt yoksa tahsilatı
  //              olan ya da tutarı olan etkin rezervasyonda. Yükleme izli kayıtta sunucu önce
  //              NES'e bakar.
  //   corrected  "Düzeltildi": düzeltme gerekliyken.
  //   pdf        NES'te belge varken (taslak ya da kesilmiş) ve anahtar tanımlıyken.
  //   edit_info  "Fatura bilgisini düzenle": fatura bilgisi kilitli değilken (invoiceInfoLocked).
  const actionsFor = (r, rec, { mode, startsAt, now }) => {
    const on = mode !== "off",
      offered = new Set();
    if (on && retryable(rec, now)) offered.add("retry");
    if (
      on &&
      startsAt !== null &&
      (rec
        ? rec.status === "dry" || (pausedRecord(rec) && eligible(r))
        : eligible(r))
    )
      offered.add("queue");
    if (
      rec
        ? !manualRefusal(rec)
        : r.net_paid > 0 ||
          (r.total > 0 && !["cancelled", "expired"].includes(r.status))
    )
      offered.add("manual");
    if (needsCorrection(r, rec)) offered.add("corrected");
    if (config && hasDocument(rec)) offered.add("pdf");
    if (!invoiceInfoLocked(rec)) offered.add("edit_info");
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
