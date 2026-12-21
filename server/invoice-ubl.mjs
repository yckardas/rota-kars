// Saf UBL-TR 1.2 fatura XML üretici (e-Arşiv ve e-Fatura; G/Ç ve log yok). NES belgeyi imzalar ve
// numarayı verir; bu yüzden XML'de imza yoktur ve cbc:ID boştur. Eleman sırası UBL 2.1 Invoice
// şemasını izler. Tutarlar kuruş (Görev 2) gelir, TL olarak nokta ve 2 ondalıkla yazılır.
// Peynisar'daki e-archive-ubl.ts'ten uyarlanmıştır. Hatalar yalnız kod taşır, kişisel veri taşımaz.
import { createHash } from "node:crypto";

export class UblError extends Error {
  constructor(code) {
    super(code);
    this.name = "UblError";
    this.code = code;
  }
}

/** Muhasebeci teyidi bekleniyor (spec "Açık bilgiler"); bireysel alıcıda kullanılır. */
export const DEFAULT_BUYER_ADDRESS = {
  line: "-",
  district: "Merkez",
  city: "Kars",
};

/** GİB'in TCKN toplanmayan alıcılar için sabit kimliği. */
const ANONYMOUS_TCKN = "11111111111";
const CURRENCY = "TRY";
/** UN/ECE Rec. 21: C62 = adet. Her kalem tek adettir. */
const UNIT_CODE = "C62";
const PAYMENT_MEANS_CODE = { "KREDIKARTI/BANKAKARTI": "48" };
const PAYMENT_CHANNEL = "VakıfBank";
const PROFILES = ["EARSIVFATURA", "TEMELFATURA"];

/** Rezervasyon ve ortam başına sabit ETTN: sha256, RFC 4122 v5 biçiminde UUID. */
export function invoiceUuid(reservationId, env) {
  const hex = createHash("sha256")
    .update(`rota-kars-invoice:${env}:${reservationId}`)
    .digest("hex")
    .slice(0, 32)
    .split("");
  hex[12] = "5";
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// --- biçimlendirme ---------------------------------------------------------------------------

// XML 1.0'ın kaçışlı bile olsa yasakladığı karakterler belgeyi bozmasın diye atılır.
// eslint-disable-next-line no-control-regex
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

function esc(value) {
  return String(value)
    .replace(INVALID_XML_CHARS, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const el = (tag, value, attrs = "") => `<${tag}${attrs}>${esc(value)}</${tag}>`;

/** Kuruş tamsayısı, 2 ondalıklı TL. */
function tl(kurus) {
  if (!Number.isSafeInteger(kurus) || kurus < 0)
    throw new UblError("invalid_amount");
  return `${Math.floor(kurus / 100)}.${String(kurus % 100).padStart(2, "0")}`;
}

const amount = (tag, kurus) =>
  `<${tag} currencyID="${CURRENCY}">${tl(kurus)}</${tag}>`;

/** Kuruş toplamının adede bölümü: 2 ila 4 ondalıklı TL. */
function unitPrice(totalKurus, quantity) {
  const tenThousandths = Math.round((totalKurus * 100) / quantity);
  const whole = Math.floor(tenThousandths / 10000);
  const fraction = String(tenThousandths % 10000)
    .padStart(4, "0")
    .replace(/0{1,2}$/, "");
  return `${whole}.${fraction}`;
}

const ISTANBUL = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Istanbul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function istanbul(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime()))
    throw new UblError("invalid_date");
  const p = Object.fromEntries(
    ISTANBUL.formatToParts(date).map((x) => [x.type, x.value]),
  );
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}:${p.second}`,
  };
}

// --- taraflar --------------------------------------------------------------------------------

/** "Ayşe Nur Yılmaz" -> ad "Ayşe Nur", soyad "Yılmaz". Tek kelimede soyad "-" olur. */
function splitName(name) {
  const words = String(name ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length < 2) return { first: words[0] ?? "-", family: "-" };
  return {
    first: words.slice(0, -1).join(" "),
    family: words[words.length - 1],
  };
}

// UBL PartyType çocukları, UBL-TR sırasıyla: WebsiteURI, PartyIdentification, PartyName,
// PostalAddress, PartyTaxScheme, Contact, Person.
function partyContent(p) {
  const contact =
    (p.phone ? el("cbc:Telephone", p.phone) : "") +
    (p.email ? el("cbc:ElectronicMail", p.email) : "");
  return (
    (p.website ? el("cbc:WebsiteURI", p.website) : "") +
    `<cac:PartyIdentification>${el("cbc:ID", p.id, ` schemeID="${p.scheme}"`)}</cac:PartyIdentification>` +
    (p.partyName
      ? `<cac:PartyName>${el("cbc:Name", p.partyName)}</cac:PartyName>`
      : "") +
    "<cac:PostalAddress>" +
    el("cbc:StreetName", p.address.line) +
    el("cbc:CitySubdivisionName", p.address.district) +
    el("cbc:CityName", p.address.city) +
    `<cac:Country>${el("cbc:IdentificationCode", "TR")}${el("cbc:Name", "Türkiye")}</cac:Country>` +
    "</cac:PostalAddress>" +
    (p.taxOffice
      ? `<cac:PartyTaxScheme><cac:TaxScheme>${el("cbc:Name", p.taxOffice)}</cac:TaxScheme></cac:PartyTaxScheme>`
      : "") +
    (contact ? `<cac:Contact>${contact}</cac:Contact>` : "") +
    (p.person
      ? `<cac:Person>${el("cbc:FirstName", p.person.first)}${el("cbc:FamilyName", p.person.family)}</cac:Person>`
      : "")
  );
}

function sellerParty(s) {
  if (!(s.scheme === "VKN" ? /^\d{10}$/ : /^\d{11}$/).test(s.id ?? ""))
    throw new UblError("invalid_seller_id");
  const base = {
    website: s.website,
    id: s.id,
    scheme: s.scheme,
    address: s.address,
    taxOffice: s.taxOffice,
    phone: s.phone,
    email: s.email,
  };
  if (s.scheme === "VKN") return partyContent({ ...base, partyName: s.name });
  if (!s.firstName?.trim() || !s.familyName?.trim())
    throw new UblError("missing_seller_person_name");
  return partyContent({
    ...base,
    person: { first: s.firstName.trim(), family: s.familyName.trim() },
  });
}

/** İnternet satışında hizmeti veren (gönderiyi taşıyan): satıcının kimliği, unvanı ve adresi. */
function carrierParty(s) {
  const base = { id: s.id, scheme: s.scheme, address: s.address };
  return s.scheme === "VKN"
    ? partyContent({ ...base, partyName: s.name })
    : partyContent({
        ...base,
        person: { first: s.firstName.trim(), family: s.familyName.trim() },
      });
}

function buyerParty(b, profile) {
  if (b.type !== "company") {
    // e-Fatura (TEMELFATURA) alıcıda VKN/TCKN ister; bireysel alıcıda toplanmaz.
    if (profile === "TEMELFATURA")
      throw new UblError("missing_buyer_tax_number");
    return partyContent({
      id: ANONYMOUS_TCKN,
      scheme: "TCKN",
      address: b.address,
      email: b.email,
      person: splitName(b.name),
    });
  }
  const taxNumber = String(b.taxNumber ?? "").trim();
  if (!/^\d{10}$|^\d{11}$/.test(taxNumber))
    throw new UblError("invalid_buyer_tax_number");
  if (!b.taxOffice?.trim()) throw new UblError("missing_buyer_tax_office");
  const base = {
    id: taxNumber,
    address: b.address,
    taxOffice: b.taxOffice.trim(),
    email: b.email,
    partyName: b.name,
  };
  // 11 hane şahıs şirketinin TCKN'sidir: UBL-TR ticari unvanın yanında kişi ister.
  return taxNumber.length === 10
    ? partyContent({ ...base, scheme: "VKN" })
    : partyContent({ ...base, scheme: "TCKN", person: splitName(b.name) });
}

// --- vergi ve kalemler -----------------------------------------------------------------------

function taxSubtotal(net, vat, rate, exemption) {
  if (rate === 0 && !exemption?.code)
    throw new UblError("vat_exemption_missing");
  return (
    "<cac:TaxSubtotal>" +
    amount("cbc:TaxableAmount", net) +
    amount("cbc:TaxAmount", vat) +
    el("cbc:Percent", rate) +
    "<cac:TaxCategory>" +
    (rate === 0
      ? el("cbc:TaxExemptionReasonCode", exemption.code) +
        el("cbc:TaxExemptionReason", exemption.reason)
      : "") +
    `<cac:TaxScheme>${el("cbc:Name", "KDV")}${el("cbc:TaxTypeCode", "0015")}</cac:TaxScheme>` +
    "</cac:TaxCategory>" +
    "</cac:TaxSubtotal>"
  );
}

/** Kalemin indirimden önceki net değeri; brüt KDV dahildir. */
const netBeforeDiscount = (l) => Math.round((l.gross * 100) / (100 + l.rate));
const allowanceOf = (l) => netBeforeDiscount(l) - l.net;

// InvoiceLine sırası: ID, InvoicedQuantity, LineExtensionAmount, AllowanceCharge, TaxTotal, Item, Price.
function invoiceLine(l, n) {
  const before = netBeforeDiscount(l);
  const allowance = allowanceOf(l);
  return (
    "<cac:InvoiceLine>" +
    el("cbc:ID", n + 1) +
    el("cbc:InvoicedQuantity", 1, ` unitCode="${UNIT_CODE}"`) +
    amount("cbc:LineExtensionAmount", l.net) +
    (allowance > 0
      ? "<cac:AllowanceCharge>" +
        el("cbc:ChargeIndicator", "false") +
        el("cbc:AllowanceChargeReason", "İndirim") +
        amount("cbc:Amount", allowance) +
        amount("cbc:BaseAmount", before) +
        "</cac:AllowanceCharge>"
      : "") +
    `<cac:TaxTotal>${amount("cbc:TaxAmount", l.vat)}${taxSubtotal(l.net, l.vat, l.rate, l.exemption)}</cac:TaxTotal>` +
    `<cac:Item>${el("cbc:Name", l.name)}</cac:Item>` +
    `<cac:Price><cbc:PriceAmount currencyID="${CURRENCY}">${unitPrice(before, 1)}</cbc:PriceAmount></cac:Price>` +
    "</cac:InvoiceLine>"
  );
}

/** Belge düzeyi KDV özeti: yazılan kalemlerden, (oran, muafiyet kodu) çiftine göre. */
function taxGroups(lines) {
  const groups = new Map();
  for (const l of lines) {
    const key = `${l.rate}:${l.exemption?.code ?? ""}`;
    const g = groups.get(key) ?? {
      rate: l.rate,
      exemption: l.exemption,
      net: 0,
      vat: 0,
    };
    g.net += l.net;
    g.vat += l.vat;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => a.rate - b.rate);
}

// --- belge -----------------------------------------------------------------------------------

/** e-Arşiv işaretleri: gönderim tipi ve internet satışı bilgileri (NES'te canlı doğrulanmış kodlar). */
function eArchiveReference(id, issueDate, typeCode) {
  return `<cac:AdditionalDocumentReference>${el("cbc:ID", id)}${el("cbc:IssueDate", issueDate)}${el("cbc:DocumentTypeCode", typeCode)}</cac:AdditionalDocumentReference>`;
}

export function buildInvoiceUbl(input) {
  const { amounts, profile, online } = input;
  if (!PROFILES.includes(profile)) throw new UblError("invalid_profile");
  // NES numarayı seri önekinden verir (3 büyük harf/rakam); boş numarayı reddeder. Seri yalnız
  // kuru çalışmada (NES'e gitmeyen hazırlıkta) boş kalabilir.
  if (input.series != null && !/^[A-Z0-9]{3}$/.test(input.series))
    throw new UblError("invalid_series");
  // Ödenecek tutarı 0 olan kalemler XML'e yazılmaz; toplamlara katkıları zaten 0'dır.
  const lines = amounts.lines.filter((l) => l.gross - l.discount > 0);
  if (!lines.length) throw new UblError("empty_invoice");
  if (amounts.net + amounts.vat !== amounts.payable)
    throw new UblError("invoice_total_mismatch");
  const issued = istanbul(input.issueDate);
  const paid = online ? istanbul(online.paymentDate).date : issued.date;
  // UBL-TR: TaxExclusive = LineExtension (kalem indirimleri düşülmüş); AllowanceTotal bu
  // indirimlerin bilgi amaçlı toplamı; Payable = TaxInclusive.
  const allowanceTotal = lines.reduce((a, l) => a + allowanceOf(l), 0);
  const eArchiveRefs =
    profile === "EARSIVFATURA"
      ? eArchiveReference("ELEKTRONIK", issued.date, "EXT_SEND_METHOD") +
        (online
          ? eArchiveReference(".", issued.date, "EXT_IS_ONLINE_SALE") +
            eArchiveReference(
              online.website,
              issued.date,
              "EXT_ONLINE_STORE_URL",
            ) +
            eArchiveReference(
              online.paymentMethod,
              issued.date,
              "EXT_PAYMENT_METHOD",
            ) +
            eArchiveReference(paid, issued.date, "EXT_PAYMENT_DATE")
          : "")
      : "";
  // GİB internet satışı: gönderiyi taşıyanın unvanı/VKN'si ve hizmetin ifa edildiği tarih zorunlu
  // (e-Arşiv şemasında gonderiBilgileri minOccurs=1). Tur ve transfer hizmetini satıcının kendisi
  // verdiği için taşıyıcı satıcıdır; tarih hizmet (tur) tarihi, bilinmiyorsa fatura tarihi.
  const delivery =
    profile === "EARSIVFATURA" && online
      ? `<cac:Delivery><cac:CarrierParty>${carrierParty(input.seller)}</cac:CarrierParty>` +
        `<cac:Despatch>${el(
          "cbc:ActualDespatchDate",
          /^\d{4}-\d{2}-\d{2}$/.test(online.serviceDate ?? "")
            ? online.serviceDate
            : issued.date,
        )}</cac:Despatch></cac:Delivery>`
      : "";
  const paymentMeans =
    profile === "EARSIVFATURA" && online
      ? "<cac:PaymentMeans>" +
        el(
          "cbc:PaymentMeansCode",
          PAYMENT_MEANS_CODE[online.paymentMethod] ?? "ZZZ",
        ) +
        el("cbc:PaymentDueDate", paid) +
        el("cbc:PaymentChannelCode", PAYMENT_CHANNEL) +
        "</cac:PaymentMeans>"
      : "";

  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"' +
    ' xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"' +
    ' xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">' +
    el("cbc:UBLVersionID", "2.1") +
    el("cbc:CustomizationID", "TR1.2") +
    el("cbc:ProfileID", profile) +
    el("cbc:ID", input.series ?? "") +
    el("cbc:CopyIndicator", "false") +
    el("cbc:UUID", input.uuid) +
    el("cbc:IssueDate", issued.date) +
    el("cbc:IssueTime", issued.time) +
    el("cbc:InvoiceTypeCode", "SATIS") +
    el("cbc:DocumentCurrencyCode", CURRENCY) +
    el("cbc:LineCountNumeric", lines.length) +
    `<cac:OrderReference>${el("cbc:ID", input.reference)}${el("cbc:IssueDate", paid)}</cac:OrderReference>` +
    eArchiveRefs +
    `<cac:AccountingSupplierParty><cac:Party>${sellerParty(input.seller)}</cac:Party></cac:AccountingSupplierParty>` +
    `<cac:AccountingCustomerParty><cac:Party>${buyerParty(input.buyer, profile)}</cac:Party></cac:AccountingCustomerParty>` +
    delivery +
    paymentMeans +
    `<cac:TaxTotal>${amount("cbc:TaxAmount", amounts.vat)}${taxGroups(lines)
      .map((g) => taxSubtotal(g.net, g.vat, g.rate, g.exemption))
      .join("")}</cac:TaxTotal>` +
    "<cac:LegalMonetaryTotal>" +
    amount("cbc:LineExtensionAmount", amounts.net) +
    amount("cbc:TaxExclusiveAmount", amounts.net) +
    amount("cbc:TaxInclusiveAmount", amounts.payable) +
    amount("cbc:AllowanceTotalAmount", allowanceTotal) +
    amount("cbc:PayableAmount", amounts.payable) +
    "</cac:LegalMonetaryTotal>" +
    lines.map(invoiceLine).join("") +
    "</Invoice>"
  );
}
