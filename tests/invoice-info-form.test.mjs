import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyCompanyInvoice,
  invoiceBody,
  invoiceErrors,
  invoiceFieldError,
  invoiceFromRecord,
  invoiceValid,
} from "../src/lib/invoice-info.ts";

const company = {
  ...emptyCompanyInvoice,
  title: "Örnek Turizm Ltd. Şti.",
  taxNo: "1234567890",
  taxOffice: "Kars",
  address: "Atatürk Cd. No:1",
  district: "Merkez",
  city: "Kars",
};

test("bireysel fatura gövdeye bir şey eklemez", () => {
  assert.deepEqual(invoiceBody({ type: "individual" }), {});
  assert.equal(invoiceValid({ type: "individual" }), true);
});

test("VKN sağlaması denetlenir, boşluk ve tire temizlenir", () => {
  // 1234567890 sağlamayı geçer; son hane değişince geçmez.
  assert.equal(invoiceFieldError("taxNo", "1234567890"), null);
  assert.equal(invoiceFieldError("taxNo", "1234567891"), "taxNo");
  assert.equal(invoiceFieldError("taxNo", "123"), "taxNo");
  assert.equal(invoiceFieldError("taxNo", ""), "required");
  assert.equal(invoiceFieldError("taxNo", "123 456-7890"), null);
  assert.equal(
    invoiceBody({ ...company, taxNo: "123 456-7890" }).invoiceInfo.taxNo,
    "1234567890",
  );
});

test("11 haneli numara TCKN olarak denetlenir", () => {
  assert.equal(invoiceFieldError("taxNo", "10000000146"), null);
  assert.equal(invoiceFieldError("taxNo", "10000000147"), "taxNo");
});

test("alan uzunlukları sunucuyla aynı", () => {
  assert.equal(invoiceFieldError("title", "A"), "length");
  assert.equal(invoiceFieldError("title", "A".repeat(201)), "length");
  assert.equal(invoiceFieldError("address", "abcd"), "length");
  assert.equal(invoiceFieldError("city", " "), "required");
  assert.deepEqual(Object.keys(invoiceErrors(emptyCompanyInvoice)).sort(), [
    "address",
    "city",
    "district",
    "taxNo",
    "taxOffice",
    "title",
  ]);
});

test("kayıttan forma çevirme", () => {
  assert.deepEqual(invoiceFromRecord(undefined), { type: "individual" });
  assert.deepEqual(invoiceFromRecord({ type: "individual" }), {
    type: "individual",
  });
  assert.equal(invoiceFromRecord({ ...company }).city, "Kars");
});
