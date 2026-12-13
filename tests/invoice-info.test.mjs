import test from "node:test";
import assert from "node:assert/strict";
import {
  vknValid,
  invoiceInfoSchema,
  sealInvoiceInfo,
  openInvoiceInfo,
} from "../server/invoice-info.mjs";
import { vknValid as vknValidClient } from "../src/lib/vkn.ts";
import { piiCipher } from "../server/pii.mjs";

const company = {
  type: "company",
  title: "Örnek Ltd",
  taxNo: "735 187-2966",
  taxOffice: "Kars",
  address: "Faikbey Cd. 1",
  district: "Merkez",
  city: "Kars",
};

test("vknValid gerçek VKN'yi kabul eder, tek hanesi bozulanı reddeder", () => {
  assert.equal(vknValid("7351872966"), true);
  assert.equal(vknValid("7351872967"), false);
  assert.equal(vknValid("735187296"), false);
});
test("şirket vergi no boşluk ve tire temizlenir; 10 hane VKN, 11 hane TCKN olur", () => {
  const p = invoiceInfoSchema().parse(company);
  assert.equal(p.taxNo, "7351872966");
  assert.throws(() => invoiceInfoSchema().parse({ ...p, taxNo: "7351872967" }));
  assert.throws(() =>
    invoiceInfoSchema().parse({ type: "company", title: "X" }),
  );
  // 11 haneli şahıs şirketi: geçerli T.C. kimlik numarası kabul, bozuk ret
  assert.equal(
    invoiceInfoSchema().parse({ ...p, taxNo: "10000000146" }).taxNo,
    "10000000146",
  );
  assert.throws(() =>
    invoiceInfoSchema().parse({ ...p, taxNo: "10000000147" }),
  );
});
test("şirket alanları kırpılır ve sınırlanır", () => {
  const p = invoiceInfoSchema().parse({ ...company, title: "  Örnek Ltd  " });
  assert.equal(p.title, "Örnek Ltd");
  assert.throws(() =>
    invoiceInfoSchema().parse({ ...company, address: "abc" }),
  );
  assert.throws(() => invoiceInfoSchema().parse({ ...company, extra: 1 }));
});
test("bireysel ek alan kabul etmez", () => {
  assert.deepEqual(invoiceInfoSchema().parse({ type: "individual" }), {
    type: "individual",
  });
  assert.throws(() =>
    invoiceInfoSchema().parse({ type: "individual", taxNo: "1" }),
  );
});
test("seal/open gidiş-dönüş; bireysel null saklanır", () => {
  const pii = piiCipher({});
  const info = invoiceInfoSchema().parse(company);
  const stored = sealInvoiceInfo(info, pii);
  assert.match(stored, /^enc:v1:/);
  assert.ok(!stored.includes("Örnek"));
  assert.deepEqual(openInvoiceInfo(stored, pii), info);
  assert.equal(sealInvoiceInfo({ type: "individual" }, pii), null);
  assert.deepEqual(openInvoiceInfo(null, pii), { type: "individual" });
});
test("src/lib/vkn.ts sunucuyla aynı sonucu verir", () => {
  for (const v of [
    "7351872966",
    "7351872967",
    "735187296",
    "abc",
    "1234567890",
  ])
    assert.equal(vknValidClient(v), vknValid(v), v);
});
