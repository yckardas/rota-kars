// Fatura işleyicisi: kuyruktaki (queued) fatura kaydını kiralar, NES'e yükler, geçici hatada
// artan beklemeyle yeniden dener, NES'te zaten olan belgeyi sahiplenir, açık belgeleri (taslak,
// imzasız) yoklar ve kaydı kaçan tam ödenmiş rezervasyonları tarar. invoicing.mjs kurar; kayıt,
// ayar ve uyarı yardımcıları oradan gelir. Peynisar'daki src/e-archive.ts'ten (invoiceOrder,
// adopt, failure, settle, pollOpenDocuments) uyarlanmıştır.
//
// Çift fatura üç yoldan önlenir: rezervasyon ve ortam başına tek kayıt, her yüklemeden önce
// deterministik UUID'nin NES'te aranması (yanıtı kaybolmuş yükleme sahiplenilir) ve NES'in aynı
// UUID'yi reddetmesi (kalıcı hatadan sonra bir kez daha aranır). Belirsizlikte belge kesilmez:
// şirketin mükellefiyeti doğrulanamazsa kayıt elle kesilmeye (manual) bırakılır.
import { randomUUID } from "node:crypto";
import { business } from "./catalog.mjs";
import { isAbroad, serviceFor } from "./legal.mjs";
import { AmountError, invoiceLines } from "./invoice-amounts.mjs";
import {
  buildInvoiceUbl,
  DEFAULT_BUYER_ADDRESS,
  UblError,
} from "./invoice-ubl.mjs";
import { invoiceInfoSchema, openInvoiceInfo } from "./invoice-info.mjs";
import { createNesClient, NesError, nesConfig } from "./nes.mjs";

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const LEASE_MS = 5 * MINUTE;
const BACKOFF_MINUTES = [1, 5, 15, 60];
const GIVE_UP_MS = DAY;
const JOBS_PER_RUN = 10;
const CHECK_EVERY_MS = 10 * MINUTE;
const CHECKS_PER_RUN = 20;
const SIGN_WAIT_MS = 7 * DAY;
const LOOKUP_TRIES = 3;
// PUBLIC_BASE_URL yoksa resmi alan adı (seo.mjs DEFAULT_SITE_URL ile aynı).
const SITE_URL = "https://rotakarsturizm.com";

const LOOKUP_FAILED = "Mükellefiyet doğrulanamadı; NES Portal'dan elle kesin";
const NO_SENDER_ALIAS =
  "Rota Kars'ın e-Fatura gönderici etiketi (GB) NES'ten alınamadı; faturayı NES Portal'dan elle kesin";
const SIGN_TIMEOUT =
  "NES imza durumu 7 gün içinde kesinleşmedi; NES Portal'da kontrol edin";
// Sorun bildiriminin yönergesi. Elle kesilmeli kayıtta NES'e yükleme yapılmışsa (uploaded_at)
// belge NES'te olabilir: "elle kesin" denmez, önce belgeye bakılır (ikinci fatura riski).
const CUT_BY_HAND =
  'Faturayı NES Portal\'da kesin, ardından panelde "Faturası elle kesildi" olarak işaretleyin.';
const CHECK_DOCUMENT =
  'NES Portal\'da belgenin durumunu kontrol edin; belge yoksa "Tekrar dene" ya da "Faturası elle kesildi" kullanın.';
const RETRY_AFTER_FIX = 'Sorunu giderip panelde "Tekrar dene"ye basın.';
const UBL_MESSAGES = {
  invalid_buyer_tax_number: "Alıcı vergi numarası geçersiz",
  missing_buyer_tax_office: "Alıcı vergi dairesi eksik",
  missing_buyer_tax_number: "e-Fatura için alıcı vergi numarası gerekli",
  invalid_seller_id: "Satıcı vergi numarası geçersiz",
  missing_seller_person_name: "Satıcı bilgileri eksik: ad, soyad",
  vat_exemption_missing: "%0 KDV oranlı kalemde istisna kodu eksik",
  empty_invoice: "Faturalanacak kalem yok",
  invoice_total_mismatch: "Fatura toplamı rezervasyon tutarıyla eşleşmiyor",
  invalid_series: "Fatura serisi geçersiz; panelde 3 haneli seriyi düzeltin",
};

const log = (fields) =>
  console.error(
    JSON.stringify({ level: "error", job: "invoicing", ...fields }),
  );
const errorFields = (e) => ({
  error: e?.name,
  message: String(e?.message || "").slice(0, 300),
});

/** "Sokak…, İlçe / İl" biçimindeki işletme adresi; tanınmazsa tamamı sokak satırı olur. */
export function sellerAddress(text) {
  const value = String(text || "")
    .replace(/\s*[\r\n]+\s*/g, ", ")
    .trim();
  const slash = value.lastIndexOf("/"),
    city = value.slice(slash + 1).trim();
  if (slash <= 0 || !/^[^\d,]+$/.test(city))
    return { line: value || "-", district: "Merkez", city: "Kars" };
  const street = value.slice(0, slash).replace(/[\s,]+$/, ""),
    comma = street.lastIndexOf(","),
    district = street.slice(comma + 1).trim(),
    line = street.slice(0, Math.max(comma, 0)).trim();
  if (comma <= 0 || !line || !district || /\d/.test(district))
    return { line: street || "-", district: "Merkez", city };
  return { line, district, city };
}

/** Son tahsilatın yöntemi: kart (online, POS), havale ya da diğer (nakit). */
const paymentMethodOf = (method) =>
  method === "pos" || String(method).startsWith("online:")
    ? "KREDIKARTI/BANKAKARTI"
    : method === "bank_transfer"
      ? "EFT/HAVALE"
      : "DIGER";

const NO_SERIES = {
  earsiv:
    "NES'te etkin varsayılan e-Arşiv serisi yok; NES Portal'da seri tanımlayın ya da panelde fatura serisini girin",
  efatura:
    "NES'te etkin varsayılan e-Fatura serisi yok; NES Portal'da seri tanımlayın ya da panelde fatura serisini girin",
};

/** NES'in kendi açıklaması, "NES HTTP 422:" öneki olmadan. */
function nesText(err) {
  const text = err.message.replace(/^NES HTTP \d+:?\s*/, "").trim();
  return text && !/^NES /.test(text) ? text : `HTTP ${err.status}`;
}

const rejectedReason = (found) =>
  `NES faturayı imzalayamadı (${found.reason || "Error"}); NES Portal'da kontrol edin`.slice(
    0,
    300,
  );

const failed = (error, extra = {}) => ({ kind: "failed", error, ...extra });
const manual = (reason) => ({ kind: "manual", reason });

export function createInvoicingWorker(
  db,
  {
    clock,
    env = {},
    pii,
    workflow,
    nesFetch,
    nesEnv,
    settings,
    consider,
    alert,
    eligible,
    invoiceKey,
    vatLabels,
  },
) {
  const config = nesConfig(env);
  const client = () => (config ? createNesClient(config, nesFetch) : null);
  const website = /^https?:\/\/[^/\s]+/.test(env.PUBLIC_BASE_URL || "")
    ? env.PUBLIC_BASE_URL.replace(/\/+$/, "")
    : SITE_URL;

  const amountMessage = (code) => {
    const [kind, key] = String(code).split(":");
    const label = vatLabels[key] || key;
    if (kind === "vat_missing") return `KDV oranı eksik: ${label}`;
    if (kind === "vat_exemption_missing")
      return `%0 KDV oranında istisna kodu ve açıklaması eksik: ${label}`;
    if (kind === "empty_invoice") return "Faturalanacak kalem yok";
    return "Fatura kalemlerinin toplamı rezervasyon tutarıyla eşleşmiyor";
  };

  // Satıcı: katalogdaki işletme bilgisi; iletişim alanlarını panel (content) yerinde günceller.
  const seller = () => ({
    id: business.taxNo,
    scheme: "VKN",
    name: business.legalName,
    taxOffice: business.taxOffice,
    address: sellerAddress(business.address),
    email: business.email,
    phone: business.phone,
    website,
  });

  // Alıcı: rezervasyonun fatura bilgisi (şifreli; parse açmış da olabilir), yoksa sahibi.
  const buyerOf = (r) => {
    let info;
    try {
      info =
        r.invoice_info && typeof r.invoice_info === "object"
          ? r.invoice_info
          : openInvoiceInfo(r.invoice_info, pii);
    } catch {
      return "Fatura bilgisi okunamadı; panelden yeniden girin";
    }
    const parsed = invoiceInfoSchema().safeParse(info);
    if (!parsed.success) return "Fatura bilgisi geçersiz; panelden düzeltin";
    const email = String(r.email || "").trim();
    if (parsed.data.type !== "company")
      return {
        type: "individual",
        name: r.name,
        email,
        address: DEFAULT_BUYER_ADDRESS,
      };
    const c = parsed.data;
    return {
      type: "company",
      name: c.title,
      taxNumber: c.taxNo,
      taxOffice: c.taxOffice,
      address: { line: c.address, district: c.district, city: c.city },
      email,
    };
  };

  // İnternet satışı: yalnız siteden açılan (panelden değil) tur ve transfer rezervasyonu.
  const onlineOf = (r) => {
    if (r.created_by || r.kind === "custom") return null;
    const last = r.ledger.filter((p) => p.kind === "payment").at(-1);
    if (!last) return null;
    return {
      website,
      paymentMethod: paymentMethodOf(last.method),
      paymentDate: new Date(last.created_at),
      // Hizmetin ifa tarihi: turda sefer, online transferde hizmet günü (parse r.date'e yazar).
      serviceDate: r.date,
    };
  };

  // Kaydın sahibi bu işleyici mi: kira başka bir işleyiciye geçtiyse sonuç yazılmaz.
  const owner = (rec) => ({
    _id: rec._id,
    status: "sending",
    lease_token: rec.lease_token,
  });

  // Geçici hata: artan bekleme, ilk denemeden 24 saat sonra failed.
  const transient = (e, rec, extra = {}) => {
    const detail =
      e instanceof NesError && e.status ? ` (HTTP ${e.status})` : "";
    const now = clock();
    if (now - rec.first_at >= GIVE_UP_MS)
      return failed(
        `NES'e 24 saat boyunca ulaşılamadı${detail}. Elle kesmeden önce NES Portal'da bu rezervasyonu kontrol edin, sonra Tekrar dene'ye basın.`,
      );
    const minutes = BACKOFF_MINUTES[rec.attempts - 1] ?? 60;
    return {
      kind: "retry",
      error: `NES'e ulaşılamadı, yeniden denenecek${detail}`,
      nextAt: now + minutes * MINUTE,
      ...extra,
    };
  };

  // Mükellef sorgusu yanıt vermedi: yetki hatası, ağ/zaman aşımı ya da kalıcı hata hemen elle
  // kesilmeye kalır; geçici hata (5xx, 429, okunamayan yanıt) üst üste 3 kez olunca.
  const lookupFailure = (e, rec) => {
    if (!(e instanceof NesError) || e.status === 0 || e.permanent)
      return manual(LOOKUP_FAILED);
    const failures = (rec.lookup_failures || 0) + 1;
    if (failures >= LOOKUP_TRIES) return manual(LOOKUP_FAILED);
    return transient(e, rec, { lookupFailures: failures });
  };

  /** NES'te bu kaydın belgesi zaten var: ikinci kez yüklenmez, kayıt o belgeyle eşleşir. */
  function adopt(found, r, docType, snapshot) {
    if (found.state === "canceled")
      return manual(
        "Bu rezervasyonun faturası NES'te iptal edilmiş; NES Portal'da kontrol edin",
      );
    if (found.state === "rejected") return manual(rejectedReason(found));
    // Faturalanan tutar NES'teki belgeninkidir; belge iptal edilmemiş bir satışı faturalar
    // (anahtar ":false"). Rezervasyon bu arada değiştiyse ya da iptal edildiyse consider
    // düzeltme uyarısı verir.
    const billed = found.payable ?? r.total;
    return {
      kind: found.state === "draft" ? "draft" : "issued",
      signed: found.state === "draft" ? null : found.state === "issued",
      number: found.number,
      docType,
      billedTotal: billed,
      billedKey: invoiceKey({ total: billed }),
      warning:
        billed !== r.total
          ? "NES'teki fatura tutarı rezervasyon tutarından farklı; NES Portal'da kontrol edin"
          : null,
      ...snapshot,
    };
  }

  async function attempt(run, rec) {
    let r;
    try {
      r = await workflow.get(rec.reference, { fresh: false });
    } catch (e) {
      // Rezervasyon silinmiş (ör. test kaydı temizliği): değerlendirilecek bir şey kalmadı.
      if (e?.status === 404) return { kind: "gone", reconsider: false };
      throw e;
    }
    // (1) Kuyruğa girdikten sonra iptal edildi ya da toplam artıp tam ödenmiş sayılmıyor. Yüklemesi
    // başlamış kaydın belgesi NES'te olabilir: önce aranır, bulunursa sahiplenilir (consider iptal
    // ya da tutar farkı için düzeltme uyarısı verir); yalnız NES'te yoksa kayıt silinir. Arama
    // geçici hata verirse kayıt kalır ve yeniden denenir.
    if (!eligible(r)) {
      if (!rec.uploaded_at) return { kind: "gone" };
      if (!run.nes)
        return manual(
          "Yüklemesi başlamış faturanın NES'teki durumu anahtar olmadan kontrol edilemedi; NES Portal'da kontrol edin",
        );
      const docType = rec.doc_type || "earsiv",
        found = await run.nes.find(rec.uuid, docType);
      return found.state === "missing"
        ? { kind: "gone" }
        : adopt(found, r, docType, {});
    }
    let amounts;
    try {
      amounts = invoiceLines(r, {
        vat: run.settings.vat,
        abroad: isAbroad(serviceFor(r)),
      });
    } catch (e) {
      if (e instanceof AmountError) return failed(amountMessage(e.code));
      throw e;
    }
    const buyer = buyerOf(r);
    if (typeof buyer === "string") return failed(buyer);
    const snapshot = {
      lines: amounts.lines,
      buyer: { type: buyer.type, name: buyer.name },
    };
    const online = onlineOf(r);
    const build = (docType, issuedAt, series = null) =>
      buildInvoiceUbl({
        series,
        profile: docType === "efatura" ? "TEMELFATURA" : "EARSIVFATURA",
        uuid: rec.uuid,
        issueDate: new Date(issuedAt),
        reference: r.reference,
        seller: seller(),
        buyer,
        amounts,
        online: docType === "efatura" ? null : online,
      });

    // (2) Anahtar yok: belge hazırlanır (yalnız hata yakalamak için), gönderilmez.
    if (!run.nes) {
      try {
        build("earsiv", clock());
      } catch (e) {
        if (e instanceof UblError)
          return failed(
            UBL_MESSAGES[e.code] ?? `Fatura belgesi oluşturulamadı (${e.code})`,
            snapshot,
          );
        throw e;
      }
      return {
        kind: "dry",
        docType: buyer.type === "company" ? null : "earsiv",
        ...snapshot,
      };
    }

    // (3) Belge türü: bireysel e-Arşiv; şirket mükellefiyet sorgusuna göre. Önceki deneme
    // yüklemeye kadar geldiyse (uploaded_at) aynı türle sürülür: belge NES'te o türle aranır.
    let docType = null,
      receiverAlias = null;
    if (buyer.type !== "company") docType = "earsiv";
    else if (rec.uploaded_at && rec.doc_type) {
      docType = rec.doc_type;
      receiverAlias = rec.receiver_alias ?? null;
    } else {
      try {
        receiverAlias = await run.nes.eInvoiceAlias(buyer.taxNumber);
      } catch (e) {
        return lookupFailure(e, rec);
      }
      docType = receiverAlias ? "efatura" : "earsiv";
    }

    // (5) Yanıtı kaybolmuş önceki yükleme: belge NES'teyse sahiplenilir.
    const existing = await run.nes.find(rec.uuid, docType);
    if (existing.state !== "missing")
      return adopt(existing, r, docType, snapshot);

    // (6) NES hesabı bu satıcının mı? Hesap yalnız ek kimlik (MERSİS) listeliyorsa
    // karşılaştırılamaz; NES belgeyi kendi hesabının kimliğiyle imzalar.
    run.identity ??= run.nes.identity().catch((e) => {
      if (e instanceof NesError && e.code === "no_identity") return null;
      throw e;
    });
    const identity = await run.identity;
    if (identity && identity.id !== business.taxNo)
      return failed(
        `NES hesabının vergi numarası (…${identity.id.slice(-4)}) satıcının vergi numarasıyla (${business.taxNo}) uyuşmuyor; NES anahtarını kontrol edin`,
      );

    // e-Fatura kendi gönderici (GB) etiketimizle gider; geçiş başına bir kez sorulur.
    let senderAlias;
    if (docType === "efatura") {
      run.senderAlias ??= run.nes
        .eInvoiceAlias(business.taxNo, "Gb")
        .catch(() => null);
      senderAlias = await run.senderAlias;
      if (!senderAlias) return manual(NO_SENDER_ALIAS);
    }

    // Belge serisi: panelde girilmişse o, yoksa NES'teki etkin varsayılan seri (geçiş başına bir
    // kez sorulur). NES boş belge numarasını "DOKUMAN NUMARASI GECERSIZ" diye reddeder; seri öneki
    // gidince sıradaki numarayı kendisi verir.
    let series = run.settings.series?.[docType] || null;
    if (!series) {
      run.series ??= {};
      run.series[docType] ??= run.nes.defaultSeries(docType);
      try {
        series = await run.series[docType];
      } catch (e) {
        if (e instanceof NesError && e.permanent)
          return failed(
            `NES belge serileri okunamadı (${nesText(e)}); panelde fatura serisini girin`.slice(
              0,
              300,
            ),
            snapshot,
          );
        throw e;
      }
      if (!series) return failed(NO_SERIES[docType], snapshot);
    }

    // (7) Fatura tarihi yükleme anıdır. Direkt gönderim yalnız canlıda ve o anki ayarla.
    const issuedAt = clock();
    let xml;
    try {
      xml = build(docType, issuedAt, series);
    } catch (e) {
      if (e instanceof UblError)
        return failed(
          UBL_MESSAGES[e.code] ?? `Fatura belgesi oluşturulamadı (${e.code})`,
          snapshot,
        );
      throw e;
    }
    const direct = run.settings.mode === "direct" && nesEnv === "production",
      mode = direct ? "direct" : "draft";
    // Tür, etiket ve kip yüklemeden önce yazılır: yanıt kaybolursa yeniden deneme belgeyi bu
    // türle arar ve kaydın kipi gerçekte kullanılanı gösterir.
    const marked = await db.update("invoices", owner(rec), {
      doc_type: docType,
      receiver_alias: receiverAlias,
      mode,
      uploaded_at: issuedAt,
    });
    if (!marked) return { kind: "lost" };
    try {
      const sent = await run.nes.upload(xml, {
        docType,
        recordId: r.reference,
        direct,
        ...(receiverAlias ? { receiverAlias } : {}),
        ...(senderAlias ? { senderAlias } : {}),
      });
      // Direkt belgeyi NES sonradan imzalar; yoklama imzayı görünce kesinleşir.
      return {
        kind: direct ? "issued" : "draft",
        signed: direct ? false : null,
        number: sent.number,
        uuid: sent.uuid,
        docType,
        issuedAt,
        billedTotal: r.total,
        billedKey: invoiceKey(r),
        warning: null,
        ...snapshot,
      };
    } catch (e) {
      // Ret, UUID'nin zaten NES'te olduğu anlamına gelebilir (paralel ya da kaybolmuş yükleme).
      // Arama yanıt vermezse ret kesinleşmemiştir: hata yukarı çıkar, kayıt yeniden denenir.
      if (e instanceof NesError && e.permanent) {
        const again = await run.nes.find(rec.uuid, docType);
        if (again.state !== "missing")
          return adopt(again, r, docType, snapshot);
        return failed(
          `NES faturayı reddetti: ${nesText(e)}`.slice(0, 300),
          snapshot,
        );
      }
      throw e;
    }
  }

  // Bildirim ve e-posta için rezervasyon; okunamazsa null (kayıt yine de yazılmıştır).
  const reservationOf = (reference) =>
    workflow.get(reference, { fresh: false }).catch(() => null);

  // Sorunlu kayıt ekibe bildirilir; dedupeKey durum ve deneme sayısına göre (ortam dahil). Yönerge
  // nedene göre: yükleme izi olan (bu denemede yazılmış olabilir; kayıttan yeniden okunur) elle
  // kesilmeli kayıtta belge NES'te olabilir.
  const problemAlert = async (rec, status, message) => {
    const r = await reservationOf(rec.reference);
    const stored = await db.one("invoices", { _id: rec._id }).catch(() => null);
    const uploaded = Boolean(stored?.uploaded_at ?? rec.uploaded_at);
    const title =
      status === "manual" ? "Fatura elle kesilmeli" : "Fatura kesilemedi";
    await alert(r || { reference: rec.reference, name: "" }, {
      kind: "invoice_problem",
      dedupeKey: `invoice:${nesEnv}:${rec.reference}:${status}:${rec.attempts}`,
      title,
      subject: `${title}: ${rec.reference}`,
      lines: [
        message,
        status !== "manual"
          ? RETRY_AFTER_FIX
          : uploaded
            ? CHECK_DOCUMENT
            : CUT_BY_HAND,
      ],
    });
  };

  // e-Arşiv imzalanınca müşteriye NES'ten e-posta (rezervasyonda e-posta varsa, bir kez). Yalnız
  // canlıda: test ortamının belgesi gerçek müşteriye gitmez.
  const emailInvoice = async (nes, rec, r) => {
    if (nesEnv !== "production") return;
    const to = String(r?.email || "").trim();
    if (rec.doc_type !== "earsiv" || !to) return;
    const claimed = await db.update(
      "invoices",
      { _id: rec._id, emailed_at: null },
      { emailed_at: clock() },
    );
    if (!claimed) return;
    try {
      await nes.sendEmail(rec.uuid, [to]);
    } catch (e) {
      await db.update(
        "invoices",
        { _id: rec._id },
        { email_error: String(e?.message || "").slice(0, 300) },
      );
      log({ reference: rec.reference, step: "email", ...errorFields(e) });
    }
  };

  const reconsider = async (reference, options) => {
    try {
      await consider(reference, options);
    } catch (e) {
      log({ reference, step: "consider", ...errorFields(e) });
    }
  };

  async function settle(run, rec, outcome) {
    if (outcome.kind === "lost") return;
    if (outcome.kind === "gone") {
      // Uygun olmayan kayıt beklemeye döner; consider faturasız tahsilat uyarısını değerlendirir.
      // Kuyrukta olmuş kayıt rezervasyonun otomatik fatura kapsamında olduğunu gösterir
      // (dequeued: startsAt yeniden açılışta ileri alınmış olsa da uyarı verilir).
      const removed = await db.col("invoices").deleteOne(owner(rec));
      if (removed.deletedCount && outcome.reconsider !== false)
        await reconsider(rec.reference, { dequeued: true });
      return;
    }
    const now = clock();
    const release = { lease_until: 0, lease_token: null };
    const snapshot = outcome.lines
      ? { lines: outcome.lines, buyer: outcome.buyer }
      : {};
    let set;
    if (outcome.kind === "retry")
      set = {
        status: "queued",
        next_attempt_at: outcome.nextAt,
        last_error: outcome.error,
        lookup_failures: outcome.lookupFailures ?? 0,
      };
    else if (outcome.kind === "failed")
      set = { status: "failed", last_error: outcome.error, ...snapshot };
    else if (outcome.kind === "manual")
      set = { status: "manual", last_error: outcome.reason };
    else if (outcome.kind === "dry")
      set = {
        status: "dry",
        doc_type: outcome.docType,
        last_error: null,
        ...snapshot,
      };
    else
      set = {
        status: outcome.kind,
        doc_type: outcome.docType,
        uuid: outcome.uuid || rec.uuid,
        number: outcome.number ?? null,
        signed: outcome.signed,
        billed_total: outcome.billedTotal,
        billed_key: outcome.billedKey,
        issued_at: outcome.issuedAt ?? rec.uploaded_at ?? now,
        sent_at: outcome.kind === "issued" ? now : null,
        checked_at: now,
        last_error: outcome.warning,
        lookup_failures: 0,
        ...snapshot,
      };
    if (!(await db.update("invoices", owner(rec), { ...set, ...release })))
      return;
    if (outcome.kind === "failed" || outcome.kind === "manual")
      await problemAlert(rec, outcome.kind, set.last_error);
    if (outcome.kind === "issued" || outcome.kind === "draft") {
      if (outcome.signed === true)
        await emailInvoice(
          run.nes,
          { ...rec, ...set },
          await reservationOf(rec.reference),
        );
      // Yükleme sürerken toplam değiştiyse düzeltme uyarısı burada çıkar.
      await reconsider(rec.reference);
    }
  }

  return {
    /** Sıradaki en çok 10 kaydı işler; geçici bir hata geçişi bitirir. */
    async processBatch() {
      const current = await settings();
      // Mod kapalıyken kuyruk durur: kapalıyken faturalar elle kesilir.
      if (current.mode === "off") return { processed: 0 };
      const run = { settings: current, nes: client() };
      let processed = 0;
      for (let i = 0; i < JOBS_PER_RUN; i++) {
        const now = clock();
        const rec = await db.col("invoices").findOneAndUpdate(
          {
            env: nesEnv,
            $or: [
              { status: "queued", next_attempt_at: { $lte: now } },
              { status: "sending", lease_until: { $lte: now } },
            ],
          },
          {
            $set: {
              status: "sending",
              lease_until: now + LEASE_MS,
              lease_token: randomUUID(),
            },
            $inc: { attempts: 1 },
          },
          { sort: { next_attempt_at: 1 }, returnDocument: "after" },
        );
        if (!rec) break;
        processed++;
        let outcome;
        try {
          outcome = await attempt(run, rec);
        } catch (e) {
          if (!(e instanceof NesError))
            log({
              reference: rec.reference,
              step: "process",
              ...errorFields(e),
            });
          outcome = transient(e, rec);
        }
        await settle(run, rec, outcome);
        // NES kesintisinde geçiş başına tek zaman aşımı yeter.
        if (outcome.kind === "retry") break;
      }
      return { processed };
    },

    /**
     * Geçerli ortamın açık belgeleri (taslak; numarası ya da imzası eksik fatura) kayıt başına
     * en çok 10 dakikada bir yoklanır. Hiçbir durumda yeniden yükleme yapılmaz.
     */
    async pollOpenDocuments() {
      const nes = client();
      if (!nes) return;
      const now = clock();
      const open = await db
        .col("invoices")
        .find({
          env: nesEnv,
          $or: [
            { status: "draft" },
            { status: "issued", number: null },
            { status: "issued", signed: false },
          ],
          checked_at: { $not: { $gt: now - CHECK_EVERY_MS } },
        })
        .sort({ checked_at: 1 })
        .limit(CHECKS_PER_RUN)
        .toArray();
      for (const rec of open) {
        const draft = rec.status === "draft";
        // Yalnız okunduğu durumdaysa yazılır (panel ya da işleyici bu arada değiştirmiş olabilir).
        const unchanged = {
          _id: rec._id,
          status: rec.status,
          number: rec.number ?? null,
          signed: rec.signed ?? null,
        };
        const touch = () =>
          db.update("invoices", unchanged, { checked_at: now });
        const handOver = async (reason) => {
          const n = await db.update("invoices", unchanged, {
            status: "manual",
            last_error: reason,
            checked_at: now,
          });
          if (n) await problemAlert(rec, "manual", reason);
        };
        let found;
        try {
          found = await nes.find(rec.uuid, rec.doc_type || "earsiv");
        } catch (e) {
          if (!(e instanceof NesError))
            log({ reference: rec.reference, step: "poll", ...errorFields(e) });
          await touch();
          // NES'e ulaşılamıyor: kalanlar sonraki geçişi bekler.
          if (!(e instanceof NesError && e.permanent)) return;
          continue;
        }
        if (found.state === "issued" || found.state === "pending") {
          const signed = found.state === "issued",
            since = draft ? now : (rec.sent_at ?? rec.issued_at ?? now);
          if (!(signed && found.number) && now - since > SIGN_WAIT_MS) {
            await handOver(SIGN_TIMEOUT);
            continue;
          }
          const set = {
            status: "issued",
            number: found.number ?? rec.number ?? null,
            signed,
            sent_at: draft ? now : (rec.sent_at ?? now),
            checked_at: now,
          };
          if (!(await db.update("invoices", unchanged, set))) continue;
          if (signed)
            await emailInvoice(
              nes,
              { ...rec, ...set },
              await reservationOf(rec.reference),
            );
        } else if (found.state === "draft") await touch();
        else if (found.state === "rejected")
          await handOver(rejectedReason(found));
        // NES'te silinmiş ya da iptal edilmiş: kendiliğinden yeniden yüklenmez.
        else
          await handOver(
            draft
              ? "Taslak NES'te silindi ya da iptal edildi; NES Portal'da kontrol edin"
              : "Fatura NES'te bulunamadı ya da iptal edildi; NES Portal'da kontrol edin",
          );
      }
    },

    /**
     * Güvenlik ağı: startsAt'tan sonra tam ödenmiş (tahsilat ya da toplam değişikliğiyle) ama bu
     * ortamda kaydı olmayan rezervasyonlar için consider çağrılır.
     */
    async sweep() {
      const current = await settings(),
        startsAt = current.startsAt[nesEnv];
      if (startsAt === null || current.mode === "off") return;
      const ids = new Set();
      for (const p of await db.find(
        "payment_ledger",
        { kind: "payment", created_at: { $gte: startsAt } },
        { projection: { reservation_id: 1 } },
      ))
        ids.add(p.reservation_id);
      for (const a of await db.find(
        "reservation_audit",
        {
          created_at: { $gte: startsAt },
          $or: [
            { "details.totalAfter": { $exists: true } },
            { event: "moved" },
          ],
        },
        { projection: { reservation_id: 1 } },
      ))
        ids.add(a.reservation_id);
      if (!ids.size) return;
      for (const rec of await db.find(
        "invoices",
        { env: nesEnv, reservation_id: { $in: [...ids] } },
        { projection: { reservation_id: 1 } },
      ))
        ids.delete(rec.reservation_id);
      if (!ids.size) return;
      const net = new Map();
      for (const p of await db.find(
        "payment_ledger",
        {
          reservation_id: { $in: [...ids] },
          kind: { $in: ["payment", "refund"] },
        },
        { projection: { reservation_id: 1, kind: 1, amount: 1 } },
      ))
        net.set(
          p.reservation_id,
          (net.get(p.reservation_id) || 0) +
            (p.kind === "refund" ? -1 : 1) * Number(p.amount),
        );
      const rows = await db.find(
        "reservations",
        { _id: { $in: [...ids] }, status: { $nin: ["cancelled", "expired"] } },
        { projection: { id: 1, reference: 1, total: 1, status: 1 } },
      );
      for (const r of rows)
        if (eligible({ ...r, net_paid: net.get(r.id) || 0 }))
          await reconsider(r.reference);
    },
  };
}
