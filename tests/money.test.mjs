import test from "node:test";
import assert from "node:assert/strict";
import { parseTl } from "../src/lib/money.ts";

test("TL tutarı kuruşa doğru çevrilir", () => {
  const ok = {
    4500: 450000,
    "4.500": 450000,
    "1.250.000": 125000000,
    4500.5: 450050,
    "4500,5": 450050,
    "1.500,50": 150050,
    "4,500.50": 450050,
    "4.500,50": 450050,
    " 4.500 TL ": 450000,
    "₺4500": 450000,
    "0,5": 50,
  };
  for (const [text, kurus] of Object.entries(ok))
    assert.equal(parseTl(text), kurus, text);
});
test("geçersiz tutarlar null döner", () => {
  for (const text of [
    "",
    "abc",
    "1,234",
    "4500.555",
    "1.2.3,4,5",
    "-5",
    "12e3",
    "4.50.0",
  ])
    assert.equal(parseTl(text), null, text);
});
