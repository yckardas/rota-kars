// Faturalar bölümünün "Kontrol" görünümü: NES'teki kesilmiş faturalar (NES Portal'dan elle
// kesilenler dahil) online kart ödemeleriyle eşleştirilir. Her ödemenin durumu:
//   auto     ödemenin kendi otomatik faturası var (issued, manual_issued) ya da kural
//            değişikliğinden önceki rezervasyon başı kesilmiş kayıt onu kapsıyor,
//   matched  NES'te elle kesilmiş tek fatura bulundu: referans aramasıyla (reference), ad + tutar
//            + tarihle (heuristic) ya da panelde onaylandı (confirmed),
//   pending  aday yok; ya da kendi taslağımız NES Portal onayı bekliyor (draft: true; taslak
//            Kesildi sayılmaz),
//   unsure   emin olunamayan aday var; nedeni `reason`: amount_mismatch (referansla bulunan tek
//            belgenin tutarı ne ödemeyi ne rezervasyon toplamını tutuyor), multiple_candidates,
//            shared_document (belge başka ödemeyle de eşleşiyor), other_payment_same_amount (aynı
//            kişinin aynı tutarda nakit/havale ödemesi var: belge onun faturası olabilir).
// Nakit, havale ve POS listelenmez; faturalanmadan iade edilen (refunded) ve ödemesi bulunamayan
// (void) kayıtların ödemeleri de. Aday ya da eşleşme olamayanlar: kendi otomatik faturalarımızın
// ETTN'leri, hatalı, reddedilmiş, iptal, iade türündeki ve dövizli belgeler (nes.saleInvoice) ve
// başka ödemeye onaylanmış belgeler. Bir belge birden çok ödemeyle eşleşirse o ödemelerin hepsi
// "Emin değilim"e düşer. NES listeleri belge türü ve aralık başına 10 dakika bellekte tutulur,
// aynı anda istenen liste tek NES çağrısıyla paylaşılır; istek tümüyle ~45 saniyeyle sınırlı.
// Rotalar invoicing-api.mjs'te; bu modül invoicing.mjs'teki nesneye eklenir.
import { randomUUID } from "node:crypto";
import { AppError } from "./store.mjs";
import { openInvoiceInfo } from "./invoice-info.mjs";
import { NesError, saleInvoice } from "./nes.mjs";
import { tl } from "./legal.mjs";

const DAY = 24 * 60 * 60 * 1000;
const TR_OFFSET = 3 * 60 * 60 * 1000;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 92;
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
// NES liste uçları tek istekte en fazla 31 günlük aralık kabul eder ("Maksimum tarih aralığı
// aşıldı", canlıda 2026-12-22). Pencere en çok 30 gün farklı parçalarla istenir (31 günü hem
// "fark" hem "gün sayısı" yorumunda aşmaz); parça sınırındaki belge iki kez gelirse tek sayılır.
const NES_SPAN_DAYS = 30;
const CACHE_MS = 10 * 60 * 1000;
const MAX_SEARCHES = 50;
const SEARCH_PARALLEL = 5;
// Sezgisel eşleşmede fatura tarihi ödeme gününden en çok 3 gün önce, 45 gün sonra olabilir.
const BEFORE_DAYS = 3;
const AFTER_DAYS = 45;
// Kendi kaydımız: issued ve manual_issued Kesildi; draft NES Portal onayı bekler (Bekliyor).
const AUTO = ["issued", "draft", "manual_issued"];
const EXCLUDED = ["refunded", "void"];
const DOC_TYPES = ["earsiv", "efatura"];
// Kontrol isteğinin toplam süre sınırı ve "Yeniden karşılaştır"ın (refresh) en sık aralığı.
const DEADLINE_MS = 45 * 1000;
const REFRESH_MS = 30 * 1000;

const NO_KEY = "NES anahtarı tanımlı değil";
const BAD_DATE = "Tarih geçerli bir gün olmalı (YYYY-AA-GG).";
const REVERSED = "Başlangıç tarihi bitişten sonra olamaz.";
const TOO_WIDE = `Tarih aralığı en çok ${MAX_DAYS} gün olabilir.`;
const NES_FAILED =
  "NES'ten fatura listesi alınamadı. Birazdan yeniden deneyin.";
const NES_LOOKUP_FAILED =
  "Fatura NES'te sorgulanamadı. Birazdan yeniden deneyin.";
const PDF_FAILED = "Fatura PDF'i NES'ten alınamadı. Birazdan yeniden deneyin.";
const TOO_SLOW =
  "NES yanıtı çok uzun sürdü; daha kısa bir tarih aralığıyla tekrar deneyin.";
const TAKEN = "Bu fatura başka bir ödemeyle eşleştirilmiş.";
const NOT_SALE =
  "Bu fatura NES'te geçerli bir satış faturası değil (iptal, hatalı, reddedilmiş, iade ya da dövizli).";

// İsteğin süre sınırı doldu.
class DeadlineError extends Error {}
// Söz, sinyal kesilince DeadlineError ile reddedilir (söz kendi işini sürdürür).
const within = (promise, signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DeadlineError());
    const onAbort = () => reject(new DeadlineError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
const duplicateKey = (e) =>
  e?.code === 11000 || /E11000/.test(String(e?.message || ""));

const online = (method) => String(method || "").startsWith("online:");
// Türkiye saatiyle gün (YYYY-AA-GG) ve gün başı.
const ymdOf = (ms) => new Date(ms + TR_OFFSET).toISOString().slice(0, 10);
const dayStart = (ymd) => Date.parse(`${ymd}T00:00:00+03:00`);
const dayNo = (ymd) => Date.parse(`${ymd}T00:00:00Z`) / DAY;
const addDays = (ymd, n) =>
  new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const byOf = (actor) =>
  actor
    ? { id: actor.id || null, name: actor.name || actor.email || "" }
    : null;

/**
 * NES liste penceresini (startDate, endDate) en çok NES_SPAN_DAYS gün farklı ardışık parçalara
 * böler; bir parçanın endDate'i sonrakinin startDate'idir. Tarihsiz pencere tek parçadır.
 */
export function spans(startDate, endDate) {
  if (!startDate || !endDate) return [{ startDate, endDate }];
  const out = [];
  for (let from = startDate; from < endDate;) {
    const next = addDays(from, NES_SPAN_DAYS),
      to = next < endDate ? next : endDate;
    out.push({ startDate: from, endDate: to });
    from = to;
  }
  return out.length ? out : [{ startDate, endDate }];
}

/** Takvimde var olan gün (2026-02-31 değil). */
export const realDate = (s) => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const ms = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === s;
};

// Türkçe harflerin ASCII karşılığı (NES'te "AYSE" yazılmış olabilir).
const FOLD = { Ş: "S", Ğ: "G", Ü: "U", Ö: "O", Ç: "C", İ: "I" };

/**
 * Alıcı adının karşılaştırma biçimi: Türkçe büyük harf, Türkçe harfler ASCII'ye katlanır,
 * noktalama ve simgeler boşluk, boşluklar teke indirilir ("Kuzey Turizm A.Ş." → "KUZEY TURIZM
 * A S"). Şirket ekleri silinmez.
 */
export const normalizeName = (s) =>
  String(s || "")
    .toLocaleUpperCase("tr")
    .replace(/[ŞĞÜÖÇİ]/g, (c) => FOLD[c])
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Kontrol aralığı: varsayılan son 30 gün (bitiş bugün, Türkiye saatiyle). Günler gerçek takvim
 * günü olmalı; bitiş başlangıçtan önce olamaz, aralarında en çok 92 gün olabilir.
 */
export function reconcileRange({ from, to } = {}, now = Date.now()) {
  const end = to || ymdOf(now);
  const start = from || (realDate(end) ? addDays(end, -DEFAULT_DAYS) : end);
  if (!realDate(start) || !realDate(end)) throw new AppError(400, BAD_DATE);
  if (start > end) throw new AppError(400, REVERSED);
  if (dayNo(end) - dayNo(start) > MAX_DAYS) throw new AppError(400, TOO_WIDE);
  return { from: start, to: end };
}

const logNes = (step, e) =>
  console.error(
    JSON.stringify({
      level: "error",
      job: "invoicing",
      step,
      error: e?.name,
      status: e?.status ?? null,
      // NES istemcisinin mesajı anahtardan temizlenmiştir.
      message: String(e?.message || "").slice(0, 300),
    }),
  );

export async function createInvoiceReconcile(
  db,
  {
    clock,
    tx,
    pii,
    nesEnv,
    client,
    config,
    settings,
    deadlineMs = DEADLINE_MS,
  },
) {
  // Ödeme başına tek onaylı eşleşme; bir NES belgesi de tek ödemeye onaylanır.
  await Promise.all([
    db.index("invoice_matches", { payment_id: 1 }, { unique: true }),
    db.index("invoice_matches", { env: 1, nes_uuid: 1 }, { unique: true }),
  ]);

  // (belge türü, aralık, arama) → { at, value }; 10 dakika geçerli. Süren çekimler anahtar başına
  // paylaşılır (iki yönetici aynı anda açınca NES'e tek çağrı gider); çekimin kendi süre sınırı
  // vardır, bekleyen her istek ayrıca kendi sınırıyla bekler.
  const cache = new Map(),
    inflight = new Map();
  let lastRefresh = -Infinity;
  const fetchList = async (nes, docType, { startDate, endDate, query }) => {
    const signal = AbortSignal.timeout(deadlineMs),
      items = [],
      seen = new Set(),
      maxPages = query ? 1 : MAX_PAGES;
    let truncated = false;
    for (const part of spans(startDate, endDate))
      for (let page = 1; ; page++) {
        const res = await nes.listInvoices(docType, {
          ...part,
          page,
          pageSize: PAGE_SIZE,
          query,
          signal,
        });
        for (const x of res.items) {
          if (x.uuid && seen.has(x.uuid)) continue;
          if (x.uuid) seen.add(x.uuid);
          items.push({ ...x, docType });
        }
        if (page >= res.pages || !res.items.length) break;
        if (page >= maxPages) {
          truncated ||= !query;
          break;
        }
      }
    return { items, truncated };
  };
  const listAll = (nes, docType, window, { fresh, signal }) => {
    const key = [
        docType,
        window.startDate,
        window.endDate,
        window.query || "",
      ].join("|"),
      now = clock(),
      hit = cache.get(key);
    if (!fresh && hit && now - hit.at < CACHE_MS)
      return Promise.resolve(hit.value);
    let running = inflight.get(key);
    if (!running) {
      running = fetchList(nes, docType, window);
      inflight.set(key, running);
      running.then(
        (value) => {
          inflight.delete(key);
          const at = clock();
          for (const [k, v] of cache)
            if (at - v.at >= CACHE_MS) cache.delete(k);
          cache.set(key, { at, value });
        },
        () => inflight.delete(key),
      );
    }
    return within(running, signal);
  };

  // Rezervasyonun fatura alıcısı: şirkette unvan, değilse rezervasyon sahibi. Eşleşmede ikisi de
  // denenir.
  const buyerOf = (r) => {
    if (!r) return { buyer: null, names: [] };
    let info = r.invoice_info;
    try {
      if (info && typeof info !== "object") info = openInvoiceInfo(info, pii);
    } catch {
      info = null;
    }
    const title = info?.type === "company" ? String(info.title || "") : "";
    return {
      buyer: title
        ? { type: "company", name: title }
        : { type: "individual", name: r.name ?? "" },
      names: [normalizeName(r.name), normalizeName(title)].filter(Boolean),
    };
  };

  const matchOf = (doc, confidence) => ({
    uuid: doc.uuid,
    number: doc.number ?? null,
    doc_type: doc.docType,
    issue_date: doc.issueDate ? doc.issueDate.slice(0, 10) : null,
    payable: doc.payable ?? null,
    buyer_name: doc.buyerName || null,
    confidence,
  });

  const invoiceOf = (rec) => ({
    id: rec._id,
    number: rec.number ?? null,
    doc_type: rec.doc_type ?? null,
    status: rec.status,
    pdf: Boolean(
      config && rec.uuid && ["draft", "issued"].includes(rec.status),
    ),
  });

  return {
    /**
     * Aralıktaki online kart ödemelerinin fatura durumu. Döner: `{ from, to, truncated,
     * search_limited, counts: { issued, pending, unsure }, groups: { issued, pending, unsure } }`;
     * "issued" grubu auto + matched'tir. Satır: `{ payment_id, reference, amount, payment_at,
     * buyer, state, reason, draft, refunded, reservation_total, invoice, matches }`; refunded
     * rezervasyonun kartla iade edilen toplamıdır (faturası bekleyen ödemenin parası dönmüş
     * olabilir).
     */
    async reconcile({ from, to, refresh = false } = {}) {
      const range = reconcileRange({ from, to }, clock());
      const nes = client();
      if (!nes) throw new AppError(409, NO_KEY);
      const signal = AbortSignal.timeout(deadlineMs);
      // "Yeniden karşılaştır": önbellek atlanır, süreç başına 30 saniyede bir.
      const fresh = Boolean(refresh) && clock() - lastRefresh >= REFRESH_MS;
      if (fresh) lastRefresh = clock();
      const payments = await db.find(
        "payment_ledger",
        {
          kind: "payment",
          method: { $regex: "^online:" },
          created_at: {
            $gte: dayStart(range.from),
            $lt: dayStart(range.to) + DAY,
          },
        },
        { sort: { created_at: -1 } },
      );
      const resIds = [...new Set(payments.map((p) => p.reservation_id))];
      const [reservations, records, own, confirmed, current, refunds] =
        await Promise.all([
          resIds.length
            ? db
                .col("reservations")
                .find(
                  { _id: { $in: resIds } },
                  db.opts({
                    projection: {
                      reference: 1,
                      name: 1,
                      total: 1,
                      invoice_info: 1,
                    },
                  }),
                )
                .toArray()
            : [],
          resIds.length
            ? db
                .col("invoices")
                .find(
                  { env: nesEnv, reservation_id: { $in: resIds } },
                  db.opts(),
                )
                .toArray()
            : [],
          db.find("invoices", { env: nesEnv }, { projection: { uuid: 1 } }),
          db.find("invoice_matches", { env: nesEnv }),
          settings(),
          resIds.length
            ? db.find("payment_ledger", {
                kind: "refund",
                reservation_id: { $in: resIds },
              })
            : [],
        ]);
      const refundedBy = new Map();
      for (const x of refunds)
        if (online(x.method))
          refundedBy.set(
            x.reservation_id,
            (refundedBy.get(x.reservation_id) || 0) + Number(x.amount),
          );
      const resById = new Map(reservations.map((r) => [r._id, r])),
        recByPayment = new Map(
          records.filter((x) => x.payment_id).map((x) => [x.payment_id, x]),
        ),
        legacyByRes = new Map();
      for (const x of records)
        if (!x.payment_id && AUTO.includes(x.status))
          legacyByRes.set(x.reservation_id, [
            ...(legacyByRes.get(x.reservation_id) || []),
            x,
          ]);
      const matchByPayment = new Map(confirmed.map((m) => [m.payment_id, m]));
      // Elle kesilmiş aday olamayanlar: kendi faturalarımız ve başka ödemeye onaylanmış belgeler.
      const ownUuids = new Set(
        own.map((x) => String(x.uuid || "").toLowerCase()).filter(Boolean),
      );
      const takenBy = new Map(
        confirmed.map((m) => [String(m.nes_uuid).toLowerCase(), m.payment_id]),
      );
      const usable = (doc, paymentId) => {
        const id = doc.uuid.toLowerCase();
        return (
          saleInvoice(doc) &&
          !ownUuids.has(id) &&
          (!takenBy.has(id) || takenBy.get(id) === paymentId)
        );
      };

      const rows = [],
        open = [];
      for (const p of payments) {
        const rec = recByPayment.get(p.id);
        if (rec && EXCLUDED.includes(rec.status)) continue;
        const r = resById.get(p.reservation_id) ?? null,
          { buyer, names } = buyerOf(r);
        const row = {
          payment_id: p.id,
          reference: r?.reference ?? rec?.reference ?? null,
          amount: Number(p.amount),
          payment_at: p.created_at,
          buyer,
          state: "pending",
          reason: null,
          draft: false,
          refunded: refundedBy.get(p.reservation_id) || 0,
          reservation_total: Number.isSafeInteger(r?.total) ? r.total : null,
          invoice: null,
          matches: [],
        };
        rows.push(row);
        // Kural değişikliğinden önceki rezervasyon başı kesilmiş kayıt, geçişten (yoksa kaydın
        // kendi anından) önceki kart ödemelerini kapsar.
        const legacy = (legacyByRes.get(p.reservation_id) || []).find(
          (x) =>
            p.created_at <
            (current.migratedAt ?? x.issued_at ?? x.created_at ?? 0),
        );
        const auto = rec && AUTO.includes(rec.status) ? rec : legacy;
        const match = matchByPayment.get(p.id);
        if (auto?.status === "draft") {
          // Taslak NES Portal'da onaylanmadan kesilmiş sayılmaz: Bekliyor'da kalır, NES'te elle
          // kesilmiş aday aranmaz (taslağın kendisi bizim belgemizdir).
          row.draft = true;
          row.invoice = invoiceOf(auto);
        } else if (auto) {
          row.state = "auto";
          row.invoice = invoiceOf(auto);
        } else if (match) {
          row.state = "matched";
          row.matches = [
            {
              uuid: match.nes_uuid,
              number: match.number ?? null,
              doc_type: match.doc_type,
              issue_date: null,
              payable: match.payable ?? null,
              buyer_name: null,
              confidence: "confirmed",
            },
          ];
        } else
          open.push({
            row,
            p,
            names,
            amounts: new Set(
              [Number(p.amount), Number(r?.total)].filter(Number.isFinite),
            ),
            candidates: [],
            found: [],
          });
      }

      let truncated = false,
        searchLimited = false;
      if (open.length) {
        // Elle kesilen fatura ödemeden 3 gün önce ile 45 gün sonra arasında olabilir: NES
        // aralığı buna göre genişletilir (bugünden ileri gitmez). NES şeması endDate'in günü
        // kapsayıp kapsamadığını söylemez; yalın gün 00:00 sayılırsa son gün düşer, bu yüzden
        // son günün ertesi gönderilir.
        const today = ymdOf(clock()),
          late = addDays(range.to, AFTER_DAYS),
          window = {
            startDate: addDays(range.from, -BEFORE_DAYS),
            endDate: addDays(late < today ? late : today, 1),
          };
        const options = { fresh, signal };
        // Aynı kişinin nakit, havale ya da POS ödemeleri: aynı tutardaki belge onların faturası
        // olabilir. Rezervasyonların hepsi ve NES penceresine düşebilecek (belge tarihinden 45 gün
        // önce ile 3 gün sonra arası) başka rezervasyonların ödemeleri.
        const span = (BEFORE_DAYS + AFTER_DAYS) * DAY;
        const others = (
          await db.find("payment_ledger", {
            kind: "payment",
            $or: [
              { reservation_id: { $in: resIds } },
              {
                created_at: {
                  $gte: dayStart(range.from) - span,
                  $lt: dayStart(range.to) + DAY + span,
                },
              },
            ],
          })
        ).filter((q) => !online(q.method));
        const missing = [
          ...new Set(others.map((q) => q.reservation_id)),
        ].filter((id) => !resById.has(id));
        const namesByRes = new Map(
          reservations.map((r) => [r._id, buyerOf(r).names]),
        );
        if (missing.length)
          for (const r of await db
            .col("reservations")
            .find(
              { _id: { $in: missing } },
              db.opts({ projection: { name: 1, invoice_info: 1 } }),
            )
            .toArray())
            namesByRes.set(r._id, buyerOf(r).names);
        // Belge, ödemenin rezervasyonundaki (ya da sezgiselde aynı adlı başka rezervasyondaki,
        // tarih penceresinde) aynı tutarlı kart dışı ödemenin faturası olabilir mi.
        const otherPaid = (d, p, { sameReservationOnly = false } = {}) =>
          others.some((q) => {
            if (Number(q.amount) !== d.payable) return false;
            if (q.reservation_id === p.reservation_id) return true;
            if (sameReservationOnly || !d.issueDate) return false;
            const names = namesByRes.get(q.reservation_id) || [];
            if (!names.includes(normalizeName(d.buyerName))) return false;
            const gap =
              dayNo(d.issueDate.slice(0, 10)) - dayNo(ymdOf(q.created_at));
            return gap >= -BEFORE_DAYS && gap <= AFTER_DAYS;
          });
        try {
          const lists = await Promise.all(
            DOC_TYPES.map((t) => listAll(nes, t, window, options)),
          );
          truncated = lists.some((x) => x.truncated);
          const docs = [
            ...new Map(
              lists.flatMap((x) => x.items).map((d) => [d.uuid, d]),
            ).values(),
          ];
          const searches = [];
          for (const item of open) {
            const { row, p, names, amounts } = item;
            const payDay = dayNo(ymdOf(p.created_at));
            item.candidates = docs.filter((d) => {
              if (!usable(d, p.id) || !d.issueDate) return false;
              const gap = dayNo(d.issueDate.slice(0, 10)) - payDay;
              return (
                amounts.has(d.payable) &&
                names.includes(normalizeName(d.buyerName)) &&
                gap >= -BEFORE_DAYS &&
                gap <= AFTER_DAYS
              );
            });
            item.otherSame =
              item.candidates.length === 1 && otherPaid(item.candidates[0], p);
            if (item.candidates.length === 1 && !item.otherSame) {
              row.state = "matched";
              row.matches = [matchOf(item.candidates[0], "heuristic")];
            } else if (row.reference) searches.push(item);
          }
          // Kesin eşleşme: rezervasyon referansıyla aranınca tek belge. Yalnız adaysız ya da çok
          // adaylı ödemeler, istek başına en çok 50 ödeme.
          searchLimited = searches.length > MAX_SEARCHES;
          const batch = searches.slice(0, MAX_SEARCHES);
          for (let i = 0; i < batch.length; i += SEARCH_PARALLEL) {
            if (signal.aborted) throw new DeadlineError();
            await Promise.all(
              batch.slice(i, i + SEARCH_PARALLEL).map(async (item) => {
                const found = await Promise.all(
                  DOC_TYPES.map((t) =>
                    listAll(
                      nes,
                      t,
                      { ...window, query: item.row.reference },
                      options,
                    ),
                  ),
                );
                item.found = [
                  ...new Map(
                    found
                      .flatMap((x) => x.items)
                      .filter((d) => usable(d, item.p.id))
                      .map((d) => [d.uuid, d]),
                  ).values(),
                ];
              }),
            );
          }
        } catch (e) {
          if (e instanceof DeadlineError || signal.aborted) {
            logNes("reconcile_deadline", e);
            throw new AppError(502, TOO_SLOW);
          }
          if (!(e instanceof NesError)) throw e;
          logNes("reconcile", e);
          throw new AppError(502, NES_FAILED);
        }
        // Ödemenin bütün adayları (önce sezgisel, sonra referans), belge başına bir kez.
        const allOf = (item, first = []) => {
          const seen = new Set();
          return [
            ...first,
            ...item.candidates.map((d) => matchOf(d, "heuristic")),
            ...item.found.map((d) => matchOf(d, "reference")),
          ].filter((m) => !seen.has(m.uuid) && seen.add(m.uuid));
        };
        for (const item of open) {
          const { row, found, amounts } = item;
          if (row.state === "matched") continue;
          // Referansla bulunan tek belge yalnız tutarı ödemeyi ya da rezervasyon toplamını
          // tutuyorsa ve aynı rezervasyonun aynı tutarda kart dışı ödemesi yoksa eşleşmedir (ör.
          // kaporaya kesilen fatura bakiyeyi kapsamaz; nakit ödemenin faturası kart ödemesini).
          const exact = found.length === 1 && amounts.has(found[0].payable),
            refOther =
              exact &&
              otherPaid(found[0], item.p, { sameReservationOnly: true });
          if (exact && !refOther) {
            row.state = "matched";
            row.matches = [matchOf(found[0], "reference")];
          } else if (item.candidates.length + found.length > 0) {
            row.state = "unsure";
            row.matches = allOf(item);
            row.reason =
              row.matches.length > 1
                ? "multiple_candidates"
                : item.otherSame || refOther
                  ? "other_payment_same_amount"
                  : "amount_mismatch";
          }
        }
        // Bir belge birden çok ödemeyi "Kesildi" yapamaz: o ödemelerin hepsi "Emin değilim"e
        // düşer (onaylanmış eşleşmeler zaten öbür ödemelerden çıkarılmıştır).
        const claims = new Map();
        for (const item of open)
          if (item.row.state === "matched") {
            const id = item.row.matches[0].uuid;
            claims.set(id, [...(claims.get(id) || []), item]);
          }
        for (const items of claims.values())
          if (items.length > 1)
            for (const item of items) {
              item.row.state = "unsure";
              item.row.reason = "shared_document";
              item.row.matches = allOf(item, item.row.matches);
            }
      }

      const groups = {
        issued: rows.filter((x) => ["auto", "matched"].includes(x.state)),
        pending: rows.filter((x) => x.state === "pending"),
        unsure: rows.filter((x) => x.state === "unsure"),
      };
      return {
        from: range.from,
        to: range.to,
        refreshed: fresh,
        truncated,
        search_limited: searchLimited,
        counts: {
          issued: groups.issued.length,
          pending: groups.pending.length,
          unsure: groups.unsure.length,
        },
        groups,
      };
    },

    /**
     * "Bu fatura": online kart ödemesinin NES'te elle kesilmiş faturası onaylanır. Ödeme online
     * kart ödemesi olmalı; belge NES'te kesilmiş (iptal, taslak ya da hatalı değil), kendi
     * otomatik faturalarımızdan biri değil ve başka ödemeye onaylanmamış olmalı. Belgenin tutarı
     * ne ödemeyi ne rezervasyon toplamını tutuyorsa yalnız acceptMismatch ile (panelde ayrıca
     * onaylanınca) eşleştirilir; eşleşmeye ve denetim kaydına amount_mismatch yazılır. Ödeme
     * başına tek eşleşme yazılır (yeniden onay üzerine yazar) ve rezervasyonun denetim kaydına
     * invoice_match_confirmed düşer.
     */
    async confirmMatch(
      paymentId,
      nesUuid,
      actor = null,
      { acceptMismatch = false } = {},
    ) {
      const nes = client();
      if (!nes) throw new AppError(409, NO_KEY);
      const p = await db.one("payment_ledger", { id: String(paymentId) });
      if (!p || p.kind !== "payment" || !online(p.method))
        throw new AppError(404, "Online kart ödemesi bulunamadı.");
      const uuid = String(nesUuid).toLowerCase();
      const ours = await db.one("invoices", {
        env: nesEnv,
        uuid: { $in: [uuid, String(nesUuid), uuid.toUpperCase()] },
      });
      if (ours)
        throw new AppError(
          409,
          "Bu fatura otomatik faturalarımızdan biri; elle kesilmiş fatura olarak eşleştirilemez.",
        );
      const taken = (await db.find("invoice_matches", { env: nesEnv })).find(
        (m) =>
          String(m.nes_uuid).toLowerCase() === uuid && m.payment_id !== p.id,
      );
      if (taken) throw new AppError(409, TAKEN);
      // Belge Kontrol listesiyle aynı yoldan (ETTN süzgeçli liste, iptaller dahil) bulunur ve
      // aynı kuralla (saleInvoice) değerlendirilir. Taslaklar listede yoktur: bulunamadı.
      let found = null;
      try {
        for (const t of DOC_TYPES) {
          const { items } = await nes.listInvoices(t, {
            uuid,
            includeCanceled: true,
            page: 1,
            pageSize: 1,
            signal: AbortSignal.timeout(deadlineMs),
          });
          found = items.find((x) => x.uuid.toLowerCase() === uuid);
          if (found) {
            found = { ...found, docType: t };
            break;
          }
        }
      } catch (e) {
        if (!(e instanceof NesError)) throw e;
        logNes("reconcile_confirm", e);
        throw new AppError(502, NES_LOOKUP_FAILED);
      }
      if (!found) throw new AppError(404, "Bu fatura NES'te bulunamadı.");
      if (!saleInvoice(found)) throw new AppError(409, NOT_SALE);
      const r = await db.one("reservations", { _id: p.reservation_id });
      const amounts = new Set(
        [Number(p.amount), Number(r?.total)].filter(Number.isFinite),
      );
      const mismatch = !amounts.has(found.payable);
      if (mismatch && !acceptMismatch)
        throw new AppError(
          409,
          `Faturanın tutarı (${found.payable == null ? "bilinmiyor" : tl(found.payable)}) ödemeden (${tl(p.amount)}) farklı. Yine de eşleştirmek için onaylayın.`,
        );
      const docType = found.docType;
      const match = {
        payment_id: p.id,
        env: nesEnv,
        reservation_id: p.reservation_id,
        nes_uuid: uuid,
        doc_type: docType,
        number: found.number ?? null,
        payable: found.payable ?? null,
        amount_mismatch: mismatch,
        confidence: "confirmed",
        by: byOf(actor),
        at: clock(),
      };
      try {
        await tx(async () => {
          await db.upsert("invoice_matches", p.id, match);
          const id = randomUUID();
          await db.insert("reservation_audit", id, {
            id,
            reservation_id: p.reservation_id,
            event: "invoice_match_confirmed",
            details: {
              payment_id: p.id,
              nes_uuid: uuid,
              number: match.number,
              doc_type: docType,
              amount_mismatch: mismatch,
              by: match.by,
            },
            created_at: match.at,
          });
        });
      } catch (e) {
        // Aynı belge eşzamanlı olarak başka ödemeye onaylandı ((env, nes_uuid) benzersiz).
        if (duplicateKey(e)) throw new AppError(409, TAKEN);
        throw e;
      }
      return {
        payment_id: p.id,
        nes_uuid: uuid,
        number: match.number,
        doc_type: docType,
        confidence: "confirmed",
      };
    },

    /** NES'teki herhangi bir faturanın PDF'i (elle kesilmiş eşleşme için); saklanmaz. */
    async nesPdf(docType, uuid) {
      const nes = client();
      if (!nes) throw new AppError(409, NO_KEY);
      try {
        return { pdf: await nes.pdf(uuid, docType), name: uuid };
      } catch (e) {
        if (!(e instanceof NesError)) throw e;
        logNes("nes_pdf", e);
        throw new AppError(502, PDF_FAILED);
      }
    },
  };
}
