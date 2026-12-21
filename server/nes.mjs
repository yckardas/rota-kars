// NES Bilgi entegratör API istemcisi (e-Arşiv ve e-Fatura: yükleme, sorgu, PDF, mükellef etiketi).
// API anahtarı yalnız Authorization başlığında gider; hata mesajına, loga ya da dönüş değerine
// girmez, NES açıklamaları ayrıca scrub() ile temizlenir. NES tutarları TL'dir, kuruşa çevrilir.
// Peynisar'daki src/nes.ts'ten (7021774 ve 154693a düzeltmeleri dahil) uyarlanmıştır.

// Yollar NES OpenAPI belirtimlerinden alındı: https://api.nes.com.tr/earchive/v1.swagger.taged.json
// ve https://api.nes.com.tr/einvoice/v1.swagger.taged.json (sunucu öneki /earchive ve /einvoice).
// `alias`: mükellef sorgusu (GET /einvoice/v1/users/{vkn|tckn}/{Pk|Gb}), 200 gövdesinde
// `aliases[].alias`. Pk alıcının posta kutusu, Gb gönderici kutusudur (e-Fatura yüklemesinde
// kendi Gb etiketimiz SenderAlias olur).
// e-Fatura giden liste öğesinde `isCanceled`/`archiveDocumentStatus` yoktur; durum `outgoingStatus`tur.
export const PATHS = {
  earsiv: {
    upload: "/earchive/v1/uploads/document",
    list: "/earchive/v1/invoices",
    drafts: "/earchive/v1/invoices/drafts",
    detail: (uuid) => `/earchive/v1/invoices/${uuid}`,
    pdf: (uuid) => `/earchive/v1/invoices/${uuid}/pdf`,
    email: "/earchive/v1/invoices/email/send",
    series: "/earchive/v1/definitions/series?status=Active",
  },
  efatura: {
    upload: "/einvoice/v1/uploads/document",
    list: "/einvoice/v1/outgoing/invoices",
    drafts: "/einvoice/v1/outgoing/invoices/drafts",
    detail: null,
    pdf: (uuid) => `/einvoice/v1/outgoing/invoices/${uuid}/pdf`,
    email: "/einvoice/v1/outgoing/invoices/email/send",
    series: "/einvoice/v1/definitions/series?status=Active",
    alias: (taxNo, aliasType = "Pk") =>
      `/einvoice/v1/users/${taxNo}/${aliasType}`,
  },
};

const TIMEOUT_MS = 20000;
const TRANSIENT_STATUSES = new Set([408, 409, 429]);
/** NES'in kabul edip imzalayamadığı e-Arşiv belgeleri (`archiveDocumentStatus`). */
const SIGNING_FAILURES = new Set([
  "Error",
  "XmlParseError",
  "XmlFileDoesNotExist",
]);
/** e-Fatura zarfı GİB ya da alıcıda kesin hataya düşmüş (`outgoingStatus`). */
const EFATURA_FAILURES = new Set([
  "ErrorHasBeenDetectedInEnvelopeByGib",
  "ErrorHasBeenDetectedInEnvelopeByReceiver",
  "XmlParseError",
  "FileNotFound",
]);
const EFATURA_DELIVERED = "EnvelopeHasBeenTransferredToReceiverSuccessfully";
/**
 * Yalnız listede (Kontrol) kesin hata sayılan e-Fatura durumu: GİB zarfı alıcıya iletemedi. Böyle
 * bir belge elle kesilmiş fatura sayılmaz; find() (işleyicinin yoklaması) bunu değiştirmez.
 */
const EFATURA_LIST_FAILURES = new Set([
  ...EFATURA_FAILURES,
  "EnvelopeCouldNotTransferredToReceiverByGib",
]);

/**
 * Liste öğesinin durumu, find() ile aynı kurallarla: iptal edilmiş `canceled`; e-Arşiv imzalıysa
 * `issued`, imzalanamadıysa `failed`, değilse `pending`; e-Fatura alıcıya iletildiyse `issued`
 * (alıcı ticari faturayı reddettiyse `rejected`), GİB/alıcı hatası ya da kayıt hatası `failed`,
 * değilse `pending`. Tek fark: GİB'in alıcıya iletemediği e-Fatura listede `failed`tır.
 */
function listState(d, docType) {
  if (d.isCanceled === true) return "canceled";
  if (docType === "efatura") {
    const status = str(d.outgoingStatus);
    if (status === EFATURA_DELIVERED)
      return str(d.documentAnswer) === "Rejected" ? "rejected" : "issued";
    if (EFATURA_LIST_FAILURES.has(status) || str(d.recordStatus) === "Error")
      return "failed";
    return "pending";
  }
  const status = str(d.archiveDocumentStatus);
  if (status === "Signed") return "issued";
  return SIGNING_FAILURES.has(status) ? "failed" : "pending";
}

/**
 * Elle kesilmiş fatura sayılabilecek liste öğesi: kesilmiş ya da süreçte (imza/iletim bekleyen),
 * iptal edilmemiş, iade türünde olmayan (IADE, TEVKIFATIADE, YTBIADE…) ve TL belge. Hatalı,
 * reddedilmiş ve iptal belgeler hiçbir zaman sayılmaz.
 */
export const saleInvoice = (x) =>
  Boolean(x) &&
  (x.state === "issued" || x.state === "pending") &&
  x.canceled !== true &&
  !/IADE$/.test(x.typeCode || "") &&
  (!x.currency || x.currency === "TRY");

export class NesError extends Error {
  constructor(message, status, code, permanent) {
    super(message);
    this.name = "NesError";
    this.status = status;
    this.code = code;
    this.permanent = permanent;
  }
}

/** Ortamdan NES ayarı; anahtar yoksa null (kuru çalışma). Geçersiz NES_ENV açılışta hata verir. */
export function nesConfig(env) {
  const apiKey = (env.NES_API_KEY || "").trim();
  const nesEnv = (env.NES_ENV || "test").trim();
  if (nesEnv !== "test" && nesEnv !== "production")
    throw new Error("NES_ENV must be test or production.");
  if (!apiKey) return null;
  return {
    apiKey,
    baseUrl:
      nesEnv === "production"
        ? "https://api.nes.com.tr"
        : "https://apitest.nes.com.tr",
    env: nesEnv,
  };
}

/** Anahtarı siler, en çok 300 karakter bırakır. */
export function scrub(text, apiKey) {
  const clean = apiKey ? text.split(apiKey).join("[redacted]") : text;
  return clean.slice(0, 300);
}

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v : "");

function errorDetails(body) {
  if (!isObj(body)) return { code: "", text: "" };
  const texts = [];
  let code = "";
  for (const list of [body.invalidFields, body.errors, body.Errors]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!isObj(item)) continue;
      const description = str(item.description) || str(item.Description);
      // NES asıl sebebi detail ve data'da verir (ör. şematron kuralının metni).
      const detail = str(item.detail) || str(item.Detail);
      const data = item.data ?? item.Data;
      const extra =
        data == null
          ? ""
          : typeof data === "string"
            ? data
            : JSON.stringify(data);
      const text = [description, detail, extra].filter(Boolean).join(" — ");
      if (text) texts.push(text);
      code ||= str(item.code) || str(item.Code);
    }
  }
  if (!texts.length) {
    const message =
      str(body.message) || str(body.Message) || str(body.description);
    if (message) texts.push(message);
  }
  code ||= str(body.code) || str(body.Code);
  return { code, text: texts.join("; ") };
}

const pathsFor = (docType) => {
  const paths = PATHS[docType];
  if (!paths) throw new TypeError(`Unknown NES document type: ${docType}`);
  return paths;
};

export function createNesClient(config, send = globalThis.fetch) {
  const { apiKey, baseUrl } = config;
  const clean = (text) => scrub(text, apiKey);

  // `signal`: çağıranın ek kesme sinyali (ör. isteğin toplam süre sınırı).
  async function request(method, path, { body, headers, signal } = {}) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      return await send(`${baseUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${apiKey}`, ...headers },
        body,
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
    } catch {
      // Asıl hata metni bilerek atılır: istek başlıklarını yansıtmış olabilir.
      throw new NesError(
        "NES request failed (network or timeout)",
        0,
        "network",
        false,
      );
    }
  }

  async function fail(res) {
    let parsed = null;
    try {
      parsed = JSON.parse(await res.text());
    } catch {
      parsed = null;
    }
    const { code, text } = errorDetails(parsed);
    const permanent = !(
      res.status >= 500 || TRANSIENT_STATUSES.has(res.status)
    );
    const base = `NES HTTP ${res.status}`;
    throw new NesError(
      clean(text ? `${base}: ${text}` : base),
      res.status,
      code || `http_${res.status}`,
      permanent,
    );
  }

  async function getJson(path) {
    const res = await request("GET", path);
    if (!res.ok) return fail(res);
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { status: res.status, data };
  }

  async function lookup(path, uuid) {
    const res = await request("GET", path);
    if (!res.ok) return fail(res);
    const bad = () =>
      new NesError(
        "NES lookup response was not understood",
        res.status,
        "bad_response",
        false,
      );
    let data;
    try {
      data = JSON.parse(await res.text());
    } catch {
      throw bad();
    }
    // Yalnız açık boş liste "bulunamadı" demektir; başka her şey missing olmamalı.
    if (!isObj(data) || !Array.isArray(data.data)) throw bad();
    if (data.data.length === 0) return null;
    const first = data.data[0];
    if (!isObj(first) || str(first.id).toLowerCase() !== uuid.toLowerCase())
      throw bad();
    return first;
  }

  return {
    async upload(xml, opts) {
      const form = new FormData();
      form.set(
        "File",
        new Blob([xml], { type: "application/xml" }),
        "invoice.xml",
      );
      form.set("IsDirectSend", opts.direct ? "true" : "false");
      form.set("SourceApp", "RotaKars");
      form.set("SourceAppRecordId", opts.recordId);
      if (opts.receiverAlias) form.set("ReceiverAlias", opts.receiverAlias);
      if (opts.senderAlias) form.set("SenderAlias", opts.senderAlias);
      const res = await request("POST", pathsFor(opts.docType).upload, {
        body: form,
      });
      if (!res.ok) return fail(res);
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      const uuid = isObj(data) ? str(data.uuid) : "";
      if (!uuid)
        throw new NesError(
          "NES upload response had no uuid",
          res.status,
          "bad_response",
          false,
        );
      const number = isObj(data) ? str(data.documentNumber) : "";
      return { uuid, number: number || null };
    },

    /**
     * NES'te bu UUID'li belgenin durumu. e-Arşiv yalnız imzalanınca `issued` olur; e-Fatura yalnız
     * alıcıya iletilince. Bekleyenler `pending`, imzalanamayanlar NES gerekçesiyle `rejected`.
     */
    async find(uuid, docType) {
      const paths = pathsFor(docType);
      const q = `?uuid=${encodeURIComponent(uuid)}&pageSize=1`;
      const issued = await lookup(`${paths.list}${q}`, uuid);
      const found = issued ?? (await lookup(`${paths.drafts}${q}`, uuid));
      if (!found) return { state: "missing", number: null, payable: null };
      const amount =
        typeof found.payableAmount === "number"
          ? Math.round(found.payableAmount * 100)
          : null;
      const base = {
        number: str(found.documentNumber) || null,
        payable: amount,
      };
      if (!issued) return { state: "draft", ...base };
      if (found.isCanceled === true) return { state: "canceled", ...base };
      if (docType === "efatura") {
        const status = str(found.outgoingStatus);
        if (status === EFATURA_DELIVERED) return { state: "issued", ...base };
        if (
          !EFATURA_FAILURES.has(status) &&
          str(found.recordStatus) !== "Error"
        )
          return { state: "pending", ...base };
        const label = status || "Error";
        const reason = str(found.errorDescription);
        return {
          state: "rejected",
          ...base,
          reason: clean(reason ? `${label}: ${reason}` : label),
        };
      }
      const status = str(found.archiveDocumentStatus);
      if (status === "Signed") return { state: "issued", ...base };
      if (!SIGNING_FAILURES.has(status)) return { state: "pending", ...base };
      let reason = str(found.errorDescription);
      if (!reason && paths.detail) {
        try {
          const { data } = await getJson(
            paths.detail(encodeURIComponent(uuid)),
          );
          if (isObj(data)) reason = str(data.errorDescription);
        } catch (err) {
          if (!(err instanceof NesError)) throw err;
        }
      }
      return {
        state: "rejected",
        ...base,
        reason: clean(reason ? `${status}: ${reason}` : status),
      };
    },

    /**
     * Kesilmiş faturaların bir sayfası (NES Portal'dan elle kesilenler dahil). Parametre adları
     * NES şemasındaki gibidir; `sort` NES'te zorunludur. İptaller yalnız e-Arşivde süzülür
     * (e-Fatura giden listesinde `includeCanceledDocuments` yoktur); `includeCanceled` ile
     * (ör. ETTN aramasında) iptaller de gelir. Zarf `{ page, pageSize, totalCount, data }`;
     * okunamayan yanıt geçici bad_response. Döner: `{ items: [{ uuid, number, issueDate,
     * createdAt, payable (kuruş), buyerName, buyerId, canceled, state, typeCode, currency }],
     * page, pages }`. `buyerName` firma adı, yoksa ad + soyad; `state` için bkz. listState.
     */
    async listInvoices(
      docType,
      {
        startDate,
        endDate,
        page = 1,
        pageSize = 100,
        query,
        uuid,
        includeCanceled = false,
        signal,
      } = {},
    ) {
      const params = new URLSearchParams({
        sort: "CreatedAt desc",
        page: String(page),
        pageSize: String(pageSize),
      });
      if (startDate) params.set("startDate", startDate);
      if (endDate) params.set("endDate", endDate);
      if (query) params.set("query", query);
      if (uuid) params.set("uuid", uuid);
      if (docType === "earsiv")
        params.set("includeCanceledDocuments", String(includeCanceled));
      const res = await request("GET", `${pathsFor(docType).list}?${params}`, {
        signal,
      });
      if (!res.ok) return fail(res);
      let data;
      try {
        data = JSON.parse(await res.text());
      } catch {
        data = null;
      }
      if (!isObj(data) || !Array.isArray(data.data))
        throw new NesError(
          "NES invoice list response was not understood",
          res.status,
          "bad_response",
          false,
        );
      const items = data.data.filter(isObj).map((d) => {
        const party = isObj(d.accountingCustomerParty)
          ? d.accountingCustomerParty
          : {};
        const person = [str(party.firstName), str(party.familyName)]
          .map((s) => s.trim())
          .filter(Boolean)
          .join(" ");
        return {
          uuid: str(d.id),
          number: str(d.documentNumber) || null,
          issueDate: str(d.issueDate) || null,
          createdAt: str(d.createdAt) || null,
          payable:
            typeof d.payableAmount === "number"
              ? Math.round(d.payableAmount * 100)
              : null,
          buyerName: str(party.partyName).trim() || person,
          buyerId: str(party.partyIdentification) || null,
          canceled: d.isCanceled === true,
          state: listState(d, docType),
          typeCode: str(d.invoiceTypeCode) || null,
          currency: str(d.documentCurrencyCode) || null,
        };
      });
      const size = Number(data.pageSize) || pageSize,
        total = Number(data.totalCount) || 0;
      return {
        items: items.filter((x) => x.uuid),
        page: Number(data.page) || page,
        pages: Math.max(1, Math.ceil(total / size)),
      };
    },

    async pdf(uuid, docType) {
      const res = await request(
        "GET",
        pathsFor(docType).pdf(encodeURIComponent(uuid)),
      );
      if (!res.ok) return fail(res);
      return Buffer.from(await res.arrayBuffer());
    },

    /**
     * Mükellefin ilk etiketi: varsayılan Pk (posta kutusu), "Gb" ile gönderici kutusu. e-Fatura
     * mükellefi değilse (404) null.
     */
    /**
     * NES'te etkin varsayılan belge serisi (3 harf). Boş cbc:ID'yi NES "DOKUMAN NUMARASI
     * GECERSIZ" diye reddeder; seri öneki gidince sıradaki numarayı NES verir. Yoksa null.
     */
    async defaultSeries(docType) {
      const { status, data } = await getJson(pathsFor(docType).series);
      if (!Array.isArray(data))
        throw new NesError(
          "NES series response was not understood",
          status,
          "bad_response",
          false,
        );
      const found = data.find(
        (s) =>
          isObj(s) &&
          s.isDefault === true &&
          s.activeStatus === "Active" &&
          /^[A-Z0-9]{3}$/.test(str(s.serie)),
      );
      return found ? found.serie : null;
    },

    async eInvoiceAlias(taxNo, aliasType = "Pk") {
      const res = await request(
        "GET",
        PATHS.efatura.alias(encodeURIComponent(taxNo), aliasType),
      );
      if (res.status === 404) return null;
      if (!res.ok) return fail(res);
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      const first =
        isObj(data) && Array.isArray(data.aliases) ? data.aliases[0] : null;
      const alias = isObj(first) ? str(first.alias) : "";
      if (!alias)
        throw new NesError(
          "NES alias response was not understood",
          res.status,
          "bad_response",
          false,
        );
      return alias;
    },

    async identity() {
      const { status, data } = await getJson(
        "/general/v1/management/identifications",
      );
      // Okunamayan yanıt NES aksaklığıdır; hesabın kimliği olmadığının kanıtı değildir.
      if (!Array.isArray(data))
        throw new NesError(
          "NES identity response was not understood",
          status,
          "bad_response",
          false,
        );
      for (const item of data) {
        if (!isObj(item)) continue;
        const id = str(item.value);
        if (/^\d{11}$/.test(id)) return { id, scheme: "TCKN" };
        if (/^\d{10}$/.test(id)) return { id, scheme: "VKN" };
      }
      throw new NesError(
        "NES account has no VKN or TCKN identification",
        200,
        "no_identity",
        true,
      );
    },

    async credits() {
      const { data } = await getJson("/general/v1/management/creditsummary");
      const o = isObj(data) ? data : {};
      return {
        defined: Number(o.totalDefinedCount) || 0,
        used: Number(o.totalUsedCount) || 0,
      };
    },

    /** e-Arşiv faturasını alıcıya e-postayla gönderir (NES gövde alan adı `emailAdresses`). */
    async sendEmail(uuid, emails) {
      const res = await request("POST", PATHS.earsiv.email, {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uuids: [uuid], emailAdresses: emails }),
      });
      if (!res.ok) return fail(res);
    },
  };
}
