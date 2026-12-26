import test from "node:test";
import assert from "node:assert/strict";
import { companyKey, companyNames } from "../src/lib/external.ts";

test("dış transfer firması: harf, boşluk ve ı/i farkı aynı firma sayılır", () => {
  assert.equal(companyKey("Doğu VIP Transfer"), companyKey(" doğu vip  transfer "));
  assert.equal(companyKey("KARS IŞIK"), companyKey("Kars Işık"));
  assert.notEqual(companyKey("Kars VIP"), companyKey("Ani VIP"));
  assert.deepEqual(
    companyNames([{ company: "Doğu VIP" }, { company: "" }, { company: "doğu vip" }, { company: "Ani Tur" }]),
    ["Ani Tur", "Doğu VIP"],
  );
});
