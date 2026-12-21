// Faturalar bölümünün "Kontrol" görünümü: NES'teki kesilmiş faturalar (NES Portal'dan elle
// kesilenler dahil) online kart ödemeleriyle eşleştirilir. Her ödemenin durumu:
//   auto     ödemenin kendi otomatik faturası var (issued, draft, manual_issued) ya da kural
//            değişikliğinden önceki rezervasyon başı kesilmiş kayıt onu kapsıyor,
//   matched  NES'te elle kesilmiş tek fatura bulundu: referans aramasıyla (reference), ad + tutar
//            + tarihle (heuristic) ya da panelde onaylandı (confirmed),
//   pending  aday yok,
//   unsure   birden çok aday var.
// Nakit, havale ve POS listelenmez; faturalanmadan iade edilen (refunded) ve ödemesi bulunamayan
// (void) kayıtların ödemeleri de. Kendi otomatik faturalarımızın ETTN'leri hiçbir zaman elle
// kesilmiş aday sayılmaz. NES listeleri belge türü ve aralık başına 10 dakika bellekte tutulur.
// Rotalar invoicing-api.mjs'te; bu modül invoicing.mjs'teki nesneye eklenir.
import { randomUUID } from "node:crypto";
import { AppError } from "./store.mjs";
import { openInvoiceInfo } from "./invoice-info.mjs";
import { NesError } from "./nes.mjs";

const DAY = 24 * 60 * 60 * 1000;
const TR_OFFSET = 3 * 60 * 60 * 1000;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 92;
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const CACHE_MS = 10 * 60 * 1000;
const MAX_SEARCHES = 50;
const SEARCH_PARALLEL = 5;
// Sezgisel eşleşmede fatura tarihi ödeme gününden en çok 3 gün önce, 45 gün sonra olabilir.
const BEFORE_DAYS = 3;
const AFTER_DAYS = 45;
const AUTO = ["issued", "draft", "manual_issued"];
const EXCLUDED = ["refunded", "void"];
const DOC_TYPES = ["earsiv", "efatura"];

const NO_KEY = "NES anahtarı tanımlı değil";
const BAD_DATE = "Tarih geçerli bir gün olmalı (YYYY-AA-GG).";
const REVERSED = "Başlangıç tarihi bitişten sonra olamaz.";
const TOO_WIDE = `Tarih aralığı en çok ${MAX_DAYS} gün olabilir.`;
const NES_FAILED =
  "NES'ten fatura listesi alınamadı. Birazdan yeniden deneyin.";
const NES_LOOKUP_FAILED =
  "Fatura NES'te sorgulanamadı. Birazdan yeniden deneyin.";
const PDF_FAILED = "Fatura PDF'i NES'ten alınamadı. Birazdan yeniden deneyin.";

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

/** Takvimde var olan gün (2026-02-31 değil). */
export const realDate = (s) => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const ms = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === s;
};

/**
 * Alıcı adının karşılaştırma biçimi: Türkçe büyük harf, noktalama ve simgeler boşluk, boşluklar
 * teke indirilir ("Kuzey Turizm A.Ş." → "KUZEY TURİZM A Ş"). Şirket ekleri silinmez.
 */
export const normalizeName = (s) =>
  String(s || "")
    .toLocaleUpperCase("tr")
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
  { clock, tx, pii, nesEnv, client, config, settings },
) {
  // Ödeme başına tek onaylı eşleşme.
  await db.index("invoice_matches", { payment_id: 1 }, { unique: true });

  // (belge türü, aralık, arama) → { at, value }; 10 dakika geçerli.
  const cache = new Map();
  const listAll = async (nes, docType, { startDate, endDate, query }) => {
    const key = [docType, startDate, endDate, query || ""].join("|"),
      now = clock(),
      hit = cache.get(key);
    if (hit && now - hit.at < CACHE_MS) return hit.value;
    const items = [],
      maxPages = query ? 1 : MAX_PAGES;
    let truncated = false;
    for (let page = 1; ; page++) {
      const res = await nes.listInvoices(docType, {
        startDate,
        endDate,
        page,
        pageSize: PAGE_SIZE,
        query,
      });
      items.push(...res.items.map((x) => ({ ...x, docType })));
      if (page >= res.pages || !res.items.length) break;
      if (page >= maxPages) {
        truncated = !query;
        break;
      }
    }
    for (const [k, v] of cache) if (now - v.at >= CACHE_MS) cache.delete(k);
    const value = { items, truncated };
    cache.set(key, { at: now, value });
    return value;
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
     * buyer, state, invoice, matches }`.
     */
    async reconcile({ from, to } = {}) {
      const range = reconcileRange({ from, to }, clock());
      const nes = client();
      if (!nes) throw new AppError(409, NO_KEY);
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
      const [reservations, records, own, confirmed, current] =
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
        ]);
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
          !doc.canceled &&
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
        if (auto) {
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
        } else open.push({ row, p, r, names });
      }

      let truncated = false,
        searchLimited = false;
      if (open.length) {
        // Elle kesilen fatura ödemeden 3 gün önce ile 45 gün sonra arasında olabilir: NES
        // aralığı buna göre genişletilir (bugünden ileri gitmez).
        const today = ymdOf(clock()),
          late = addDays(range.to, AFTER_DAYS),
          window = {
            startDate: addDays(range.from, -BEFORE_DAYS),
            endDate: late < today ? late : today,
          };
        try {
          const lists = await Promise.all(
            DOC_TYPES.map((t) => listAll(nes, t, window)),
          );
          truncated = lists.some((x) => x.truncated);
          const docs = [
            ...new Map(
              lists.flatMap((x) => x.items).map((d) => [d.uuid, d]),
            ).values(),
          ];
          const searches = [];
          for (const item of open) {
            const { row, p, r, names } = item;
            const amounts = new Set(
              [Number(p.amount), Number(r?.total)].filter(Number.isFinite),
            );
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
            if (item.candidates.length === 1) {
              row.state = "matched";
              row.matches = [matchOf(item.candidates[0], "heuristic")];
            } else if (row.reference) searches.push(item);
          }
          // Kesin eşleşme: rezervasyon referansıyla aranınca tek belge. Yalnız adaysız ya da çok
          // adaylı ödemeler, istek başına en çok 50 ödeme.
          searchLimited = searches.length > MAX_SEARCHES;
          const batch = searches.slice(0, MAX_SEARCHES);
          for (let i = 0; i < batch.length; i += SEARCH_PARALLEL)
            await Promise.all(
              batch.slice(i, i + SEARCH_PARALLEL).map(async (item) => {
                const found = await Promise.all(
                  DOC_TYPES.map((t) =>
                    listAll(nes, t, { ...window, query: item.row.reference }),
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
        } catch (e) {
          if (!(e instanceof NesError)) throw e;
          logNes("reconcile", e);
          throw new AppError(502, NES_FAILED);
        }
        for (const { row, candidates, found = [] } of open) {
          if (row.state === "matched") continue;
          if (found.length === 1) {
            row.state = "matched";
            row.matches = [matchOf(found[0], "reference")];
          } else if (candidates.length > 1) {
            row.state = "unsure";
            row.matches = candidates.map((d) => matchOf(d, "heuristic"));
          } else if (found.length > 1) {
            row.state = "unsure";
            row.matches = found.map((d) => matchOf(d, "reference"));
          }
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
     * otomatik faturalarımızdan biri değil ve başka ödemeye onaylanmamış olmalı. Ödeme başına tek
     * eşleşme yazılır (yeniden onay üzerine yazar) ve rezervasyonun denetim kaydına
     * invoice_match_confirmed düşer.
     */
    async confirmMatch(paymentId, nesUuid, actor = null) {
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
      if (taken)
        throw new AppError(409, "Bu fatura başka bir ödemeyle eşleştirilmiş.");
      let found = null,
        docType = null;
      try {
        for (const t of DOC_TYPES) {
          const res = await nes.find(uuid, t);
          if (res.state !== "missing") {
            found = res;
            docType = t;
            break;
          }
        }
      } catch (e) {
        if (!(e instanceof NesError)) throw e;
        logNes("reconcile_confirm", e);
        throw new AppError(502, NES_LOOKUP_FAILED);
      }
      if (!found) throw new AppError(404, "Bu fatura NES'te bulunamadı.");
      if (!["issued", "pending"].includes(found.state))
        throw new AppError(
          409,
          "Bu fatura NES'te kesilmiş görünmüyor (iptal, taslak ya da hatalı).",
        );
      const match = {
        payment_id: p.id,
        env: nesEnv,
        reservation_id: p.reservation_id,
        nes_uuid: uuid,
        doc_type: docType,
        number: found.number ?? null,
        payable: found.payable ?? null,
        confidence: "confirmed",
        by: byOf(actor),
        at: clock(),
      };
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
            by: match.by,
          },
          created_at: match.at,
        });
      });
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
