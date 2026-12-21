import test from "node:test";
import assert from "node:assert/strict";
import { invoiceLines } from "../server/invoice-amounts.mjs";
import {
  buildInvoiceUbl,
  invoiceUuid,
  UblError,
  DEFAULT_BUYER_ADDRESS,
} from "../server/invoice-ubl.mjs";

const v = (rate, code = null, reason = null) => ({
  rate,
  exemption_code: code,
  exemption_reason: reason,
});
const VAT = {
  tour_domestic: v(20),
  tour_abroad: v(0, "301", "Yurt dışı hizmet"),
  transfer: v(20),
  accommodation: v(10),
  vehicle_rental: v(20),
  other: v(20),
  cancellation_fee: v(20),
};
const amountsOf = (r, abroad = false) => invoiceLines(r, { vat: VAT, abroad });

const address = {
  line: "Atatürk Cad. No: 1",
  district: "Merkez",
  city: "Kars",
};
const ONLINE = {
  website: "https://rotakars.example",
  paymentMethod: "KREDIKARTI/BANKAKARTI",
  paymentDate: new Date("2026-11-30T21:15:00Z"),
};

function input(overrides = {}) {
  return {
    profile: "EARSIVFATURA",
    uuid: invoiceUuid("res-1", "test"),
    // 2026-12-02 09:30:00 UTC = 12:30:00 İstanbul
    issueDate: new Date("2026-12-02T09:30:00Z"),
    reference: "RK-1001",
    seller: {
      id: "1234567890",
      scheme: "VKN",
      name: "Rota Kars Turizm Ltd. Şti.",
      taxOffice: "Kars",
      address,
      email: "info@rotakars.example",
      phone: "+90 474 000 00 00",
      website: "https://rotakars.example",
    },
    buyer: {
      type: "individual",
      name: "Ayşe Nur Yılmaz",
      address: DEFAULT_BUYER_ADDRESS,
      email: "ayse@example.com",
    },
    amounts: amountsOf({ kind: "tour", total: 468000 }),
    online: ONLINE,
    ...overrides,
  };
}

const block = (xml, tag) => {
  const start = xml.indexOf(`<${tag}>`);
  const end = xml.indexOf(`</${tag}>`, start);
  assert.ok(start >= 0 && end > start, `${tag} missing`);
  return xml.slice(start, end);
};
const codeOf = (c) => (e) => e instanceof UblError && e.code === c;

test("invoiceUuid aynı girdiyle aynı, env değişince farklı ve uuid biçimli", () => {
  const a = invoiceUuid("res-1", "test");
  assert.equal(a, invoiceUuid("res-1", "test"));
  assert.notEqual(a, invoiceUuid("res-1", "production"));
  assert.notEqual(a, invoiceUuid("res-2", "test"));
  assert.match(
    a,
    /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});

test("bireysel e-Arşiv: 11111111111, varsayılan adres, EXT_IS_ONLINE_SALE online iken var, null iken yok", () => {
  const xml = buildInvoiceUbl(input());
  assert.match(xml, /<cbc:ProfileID>EARSIVFATURA<\/cbc:ProfileID>/);
  assert.match(xml, /<cbc:ID><\/cbc:ID>/);
  assert.match(xml, /<cbc:CustomizationID>TR1\.2<\/cbc:CustomizationID>/);
  assert.match(
    xml,
    /<cbc:IssueDate>2026-12-02<\/cbc:IssueDate><cbc:IssueTime>12:30:00</,
  );
  const buyer = block(xml, "cac:AccountingCustomerParty");
  assert.match(buyer, /schemeID="TCKN">11111111111</);
  assert.match(buyer, /<cbc:StreetName>-<\/cbc:StreetName>/);
  assert.match(buyer, /<cbc:CityName>Kars<\/cbc:CityName>/);
  assert.match(
    buyer,
    /<cbc:FirstName>Ayşe Nur<\/cbc:FirstName><cbc:FamilyName>Yılmaz</,
  );
  assert.match(xml, /<cbc:DocumentTypeCode>EXT_IS_ONLINE_SALE</);
  assert.match(xml, /<cbc:ID>ELEKTRONIK<\/cbc:ID>/);
  assert.match(xml, /<cbc:DocumentTypeCode>EXT_ONLINE_STORE_URL</);
  assert.match(xml, /<cbc:ID>KREDIKARTI\/BANKAKARTI<\/cbc:ID>/);
  assert.match(xml, /<cbc:ID>2026-12-01<\/cbc:ID>.*EXT_PAYMENT_DATE/);
  assert.match(xml, /<cbc:PaymentMeansCode>48</);
  assert.match(xml, /<cbc:UnitCode|unitCode="C62"/);
  // İnternet satışında GİB gönderim bilgisini (taşıyan + tarih) zorunlu tutar.
  assert.match(xml, /<cac:Delivery><cac:CarrierParty>/);

  const none = buildInvoiceUbl(input({ online: null }));
  assert.doesNotMatch(none, /Delivery|Despatch|Carrier/);
  assert.match(none, /<cbc:DocumentTypeCode>EXT_SEND_METHOD</);
  assert.doesNotMatch(
    none,
    /EXT_IS_ONLINE_SALE|EXT_ONLINE_STORE_URL|EXT_PAYMENT_METHOD|EXT_PAYMENT_DATE/,
  );
  assert.doesNotMatch(none, /PaymentMeans/);
  assert.match(none, /<cac:OrderReference><cbc:ID>RK-1001<\/cbc:ID>/);
});

test("şirket 10 hane VKN PartyName + TaxScheme, 11 hane TCKN Person", () => {
  const company = (taxNumber) => ({
    type: "company",
    name: "Kuzey Turizm A.Ş.",
    taxNumber,
    taxOffice: "Kars",
    address,
    email: "muhasebe@kuzey.example",
  });
  const vkn = block(
    buildInvoiceUbl(input({ buyer: company("9876543210") })),
    "cac:AccountingCustomerParty",
  );
  assert.match(vkn, /schemeID="VKN">9876543210</);
  assert.match(vkn, /<cac:PartyName><cbc:Name>Kuzey Turizm A\.Ş\.</);
  assert.match(vkn, /<cac:PartyTaxScheme><cac:TaxScheme><cbc:Name>Kars</);
  assert.doesNotMatch(vkn, /cac:Person/);
  const tckn = block(
    buildInvoiceUbl(input({ buyer: company("12345678901") })),
    "cac:AccountingCustomerParty",
  );
  assert.match(tckn, /schemeID="TCKN">12345678901</);
  assert.match(tckn, /<cac:Person><cbc:FirstName>Kuzey Turizm</);
  assert.throws(
    () => buildInvoiceUbl(input({ buyer: company("123") })),
    codeOf("invalid_buyer_tax_number"),
  );
});

test("TEMELFATURA ProfileID'si, EXT_* referansları yok, alıcıda VKN/TCKN zorunlu", () => {
  const buyer = {
    type: "company",
    name: "Kuzey Turizm A.Ş.",
    taxNumber: "9876543210",
    taxOffice: "Kars",
    address,
    email: "m@kuzey.example",
  };
  const xml = buildInvoiceUbl(
    input({ profile: "TEMELFATURA", buyer, online: null }),
  );
  assert.match(xml, /<cbc:ProfileID>TEMELFATURA<\/cbc:ProfileID>/);
  assert.doesNotMatch(xml, /EXT_/);
  const withOnline = buildInvoiceUbl(input({ profile: "TEMELFATURA", buyer }));
  assert.doesNotMatch(withOnline, /EXT_/);
  assert.throws(
    () => buildInvoiceUbl(input({ profile: "TEMELFATURA" })),
    codeOf("missing_buyer_tax_number"),
  );
  assert.throws(
    () => buildInvoiceUbl(input({ profile: "X" })),
    codeOf("invalid_profile"),
  );
});

test("0 oranlı kalem TaxExemptionReasonCode yazar", () => {
  const xml = buildInvoiceUbl(
    input({ amounts: amountsOf({ kind: "tour", total: 100000 }, true) }),
  );
  assert.match(
    xml,
    /<cac:TaxCategory><cbc:TaxExemptionReasonCode>301<\/cbc:TaxExemptionReasonCode><cbc:TaxExemptionReason>Yurt dışı hizmet<\/cbc:TaxExemptionReason><cac:TaxScheme>/,
  );
  assert.match(xml, /<cbc:Percent>0<\/cbc:Percent>/);
  assert.match(xml, /<cbc:TaxAmount currencyID="TRY">0\.00</);
});

test("ad ve adreste & < > kaçışlanır", () => {
  const xml = buildInvoiceUbl(
    input({
      buyer: {
        type: "individual",
        name: "A & B <Yılmaz>",
        address: { line: "Sok. <1> & 2", district: "Merkez", city: "Kars" },
        email: "a@b.example",
      },
    }),
  );
  assert.match(xml, /Sok\. &lt;1&gt; &amp; 2/);
  assert.match(xml, /<cbc:FirstName>A &amp; B<\/cbc:FirstName>/);
  assert.doesNotMatch(xml, /<1>|<Yılmaz>/);
});

test("PayableAmount amounts.payable ile aynı (TL biçimi 4680.00)", () => {
  const xml = buildInvoiceUbl(input());
  const total = block(xml, "cac:LegalMonetaryTotal");
  assert.match(total, /<cbc:PayableAmount currencyID="TRY">4680\.00</);
  assert.match(total, /<cbc:TaxInclusiveAmount currencyID="TRY">4680\.00</);
  assert.match(total, /<cbc:TaxExclusiveAmount currencyID="TRY">3900\.00</);
  assert.throws(
    () =>
      buildInvoiceUbl(input({ amounts: { ...input().amounts, payable: 1 } })),
    codeOf("invoice_total_mismatch"),
  );
});

test("indirim AllowanceCharge ve PriceAmount yazar", () => {
  const xml = buildInvoiceUbl(
    input({
      amounts: amountsOf({
        kind: "tour",
        total: 108000,
        manual_discount_amount: 12000,
      }),
    }),
  );
  assert.match(xml, /<cac:AllowanceCharge>/);
  assert.match(xml, /<cbc:PriceAmount currencyID="TRY">1000\.00</);
  assert.match(xml, /<cbc:AllowanceTotalAmount currencyID="TRY">100\.00</);
});

test("ödenecek tutarı 0 olan kalem XML'e yazılmaz, toplamlar değişmez", () => {
  const base = amountsOf({ kind: "tour", total: 100000 });
  const free = {
    name: "Hediye kalem",
    category: "other",
    rate: 20,
    exemption: null,
    gross: 5000,
    discount: 5000,
    net: 0,
    vat: 0,
  };
  const amounts = { ...base, lines: [...base.lines, free] };
  const xml = buildInvoiceUbl(input({ amounts }));
  assert.doesNotMatch(xml, /Hediye kalem/);
  assert.match(xml, /<cbc:LineCountNumeric>1</);
  assert.equal(xml.match(/<cac:InvoiceLine>/g).length, 1);
  const total = block(xml, "cac:LegalMonetaryTotal");
  assert.match(total, /<cbc:PayableAmount currencyID="TRY">1000\.00</);
  assert.match(total, /<cbc:AllowanceTotalAmount currencyID="TRY">0\.00</);
  assert.throws(
    () => buildInvoiceUbl(input({ amounts: { ...base, lines: [free] } })),
    codeOf("empty_invoice"),
  );
});

const line = (o) => ({
  name: "K",
  category: "other",
  rate: 0,
  exemption: { code: "301", reason: "A" },
  gross: 1000,
  discount: 0,
  net: 1000,
  vat: 0,
  ...o,
});
const docTotals = (xml) => {
  const start = xml.indexOf("</cac:AccountingCustomerParty>");
  return xml.slice(start, xml.indexOf("<cac:LegalMonetaryTotal>"));
};

test("aynı oranda farklı muafiyet kodları ayrı TaxSubtotal olur", () => {
  const lines = [
    line({ gross: 1000, net: 1000 }),
    line({ exemption: { code: "351", reason: "B" }, gross: 500, net: 500 }),
  ];
  const amounts = {
    lines,
    net: 1500,
    vat: 0,
    payable: 1500,
    byRate: [{ rate: 0, net: 1500, vat: 0 }],
  };
  const doc = docTotals(buildInvoiceUbl(input({ amounts })));
  const subs = doc.match(/<cac:TaxSubtotal>.*?<\/cac:TaxSubtotal>/g);
  assert.equal(subs.length, 2);
  assert.match(subs[0], /TaxableAmount currencyID="TRY">10\.00<.*>301</);
  assert.match(subs[1], /TaxableAmount currencyID="TRY">5\.00<.*>351</);
});

test("tek kalemi atılan oran grubu için TaxSubtotal yazılmaz ve hata atılmaz", () => {
  const base = amountsOf({ kind: "tour", total: 100000 });
  const dropped = line({ gross: 5000, discount: 5000, net: 0 });
  const amounts = {
    ...base,
    lines: [...base.lines, dropped],
    byRate: [{ rate: 0, net: 0, vat: 0 }, ...base.byRate],
  };
  const doc = docTotals(buildInvoiceUbl(input({ amounts })));
  assert.equal(doc.match(/<cac:TaxSubtotal>/g).length, 1);
  assert.doesNotMatch(doc, /TaxExemption/);
});

test("internet satışında hizmeti veren satıcı taşıyıcı, hizmet tarihi gönderim tarihi olarak yazılır (GİB internet satışı zorunlu alanları)", () => {
  const xml = buildInvoiceUbl(
    input({ online: { ...ONLINE, serviceDate: "2026-12-20" } }),
  );
  const delivery = block(xml, "cac:Delivery");
  assert.match(
    delivery,
    /<cac:CarrierParty><cac:PartyIdentification><cbc:ID schemeID="VKN">1234567890<\/cbc:ID><\/cac:PartyIdentification><cac:PartyName><cbc:Name>Rota Kars Turizm Ltd\. Şti\.<\/cbc:Name><\/cac:PartyName><cac:PostalAddress>/,
  );
  assert.match(
    delivery,
    /<cac:Despatch><cbc:ActualDespatchDate>2026-12-20<\/cbc:ActualDespatchDate><\/cac:Despatch>/,
  );
  // UBL sırası: AccountingCustomerParty → Delivery → PaymentMeans
  assert.ok(
    xml.indexOf("</cac:AccountingCustomerParty>") <
      xml.indexOf("<cac:Delivery>") &&
      xml.indexOf("</cac:Delivery>") < xml.indexOf("<cac:PaymentMeans>"),
  );
});

test("hizmet tarihi bilinmiyorsa gönderim tarihi fatura tarihi olur; internet satışı değilse ve e-Faturada Delivery yazılmaz", () => {
  const xml = buildInvoiceUbl(input());
  assert.match(
    block(xml, "cac:Despatch"),
    /<cbc:ActualDespatchDate>2026-12-02<\/cbc:ActualDespatchDate>/,
  );
  assert.ok(
    !buildInvoiceUbl(input({ online: null })).includes("<cac:Delivery>"),
  );
  const efatura = buildInvoiceUbl(
    input({
      profile: "TEMELFATURA",
      online: null,
      buyer: {
        type: "company",
        name: "Örnek Ltd",
        taxNumber: "1234567890",
        taxOffice: "Kars",
        address,
        email: "a@b.c",
      },
    }),
  );
  assert.ok(!efatura.includes("<cac:Delivery>"));
});

test("seri verilince cbc:ID seri öneki olur (numarayı NES verir); geçersiz seri reddedilir; verilmezse boş", () => {
  assert.match(
    buildInvoiceUbl(input({ series: "RKT" })),
    /<cbc:ProfileID>EARSIVFATURA<\/cbc:ProfileID><cbc:ID>RKT<\/cbc:ID>/,
  );
  assert.throws(
    () => buildInvoiceUbl(input({ series: "rk" })),
    (e) => e instanceof UblError && e.code === "invalid_series",
  );
  assert.match(buildInvoiceUbl(input()), /<cbc:ID><\/cbc:ID>/);
});
