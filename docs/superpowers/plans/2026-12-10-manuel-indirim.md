# Manuel indirim Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Yönetim panelinde açıklaması zorunlu, geri alınabilir, denetlenen manuel indirim: etkin rezervasyon kartından ve panelden yeni tur rezervasyonu formundan.

**Architecture:** İndirim rezervasyonda ayrı bir liste (`manual_discounts`) ve toplamı (`manual_discount_amount`) olarak tutulur; `total` her zaman indirim düşülmüş toplamdır, böylece kalan, online ödeme, iptal ve finans hesapları değişmeden doğru çalışır. Yeni `server/discounts.mjs` doğrulama ve ortak hesapları taşır; `server/workflow.mjs` ekle/geri al işlemlerini ve toplamı yeniden kuran her yerde indirimi korur.

**Tech Stack:** Node (Express, zod), bellek içi / Mongo store, React + TypeScript (Vite), `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-10-manuel-indirim-design.md`

## Global Constraints

- Kullanıcıya dönük her metin Türkçe; müşteri belgelerinde İngilizce karşılığı `src/lib/en/*.ts` sözlüğünden.
- Tutarlar kuruş (tamsayı). İndirim `1 ≤ amount ≤ total − net_paid` (kalan bakiye); yeni rezervasyonda `1 ≤ amount ≤ tur bedeli` ve tahsilat ≤ indirimli toplam.
- Yüzde: `0 < percent ≤ 100`, en çok iki ondalık; `amount = Math.round(base × percent / 100)`; etkin kayıtta taban o anki `total`, yeni rezervasyonda tur bedeli (`priceParty().subtotal`).
- Açıklama: kırpılmış, 5–300 karakter, en az bir harf (`/\p{L}/u`). Hata metni: "İndirim açıklaması en az 5 karakter olmalı."
- Yalnız `pending_agency` ve `confirmed` kayıtta; iptal talebi bekleyen kayıt dahil. Tur, transfer ve özel işte.
- Kapora (indirim ve geri almada): `payment_mode` `on_tour` → 0, `full` → total, `deposit` → `depositFor(total)`; türü yoksa `r.deposit === r.total ? total : depositFor(total)`.
- Müşteriye açıklama ve yapan kişi gitmez; yalnız `manual_discount_amount`.
- Geri alma sözleşme kurulmuş olsa da serbest (panel uyarır, sunucu engellemez).
- Sahip ve operasyon rolleri; rehber değil; ilk kurulum (`bootstrap`) hesabı 403.
- Her indirim ve geri alma: `audit` + `notifications.notifyAgency` (e-posta + push).
- Toplamı yeniden kuran işlem indirim yüzünden `total < 0` verecekse 409: "Bu değişiklikten sonra indirim toplamdan büyük kalıyor; önce indirimi geri alın."
- Commit mesajları Türkçe, sonunda `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Çift tıklama / yeniden deneme** iki indirim yazmamalı → istemci `requestId` (uuid) gönderir, sunucu bunu indirim `id`si yapar; aynı id varsa ikinci kez yazmaz (Task 1 testi).
2. **İndirimden önce açılmış ödeme oturumu** eski tutarla çekim yapmamalı → mevcut `due(r) === s.amount` koruması; test ile sabitlenir (Task 1 testi).
3. **İptal talebi bekleyen kayıt** indirim alabilmeli, kartla ödeme yine kapalı kalmalı (Task 1 testi).
4. **Yolcu çıkarma önizlemesi** (`removal-quote`) işlemin kendisiyle aynı yeni toplamı göstermeli (Task 3 testi).
5. **Panelde Türkçe ondalık** ("1.250,50", "%12,5") doğru okunmalı → `parseTl` ve yüzde için virgül→nokta; typecheck + tarayıcı denemesi (Task 7).

---

## File Structure

- Create `server/discounts.mjs` — şema, ortak hesaplar (tek sorumluluk: indirim kuralları).
- Modify `server/workflow.mjs` — `addDiscount`, `removeDiscount`, `noteDiscount`; recompute siteleri; bildirimler.
- Modify `server/extras.mjs` — `tourBase` yedek formülü.
- Modify `server/custom-job.mjs` — düzenlemede indirimi koru.
- Modify `server/store.mjs` — `reserve` / `adminReserve` indirim parametresi.
- Modify `server/app.mjs` — iki yeni uç.
- Modify `server/advanced-api.mjs` — yeni rezervasyon şeması; `receipt` müşteri ayıklaması.
- Modify `server/legal.mjs`, `server/payments.mjs`, `server/mail-template.mjs` — müşteri belgeleri.
- Modify `server/privacy.mjs` — KVKK.
- Create `src/components/admin/DiscountDialog.tsx`; modify `src/components/OperationsDesk.tsx`, `src/components/admin/NewReservation.tsx`, `src/components/admin/CustomJobDialog.tsx`, `src/components/ReservationTicket.tsx`, `src/components/TransferTicket.tsx`, `src/pages/Payment.tsx`, `src/lib/types.ts`, `src/lib/en/booking.ts`, `src/admin.css`.
- Create `tests/manuel-indirim.test.mjs` — fixture `tests/ekstra-kalem.test.mjs` satır 156–241'in kopyası; `env`e `AGENCY_EMAIL: "ekip@rotakars.test"` eklenir. `book([1,2])` toplamı 200000, kaporası `depositFor(200000)` = 60000. `dc(r) = "/admin/reservations/" + r.reference + "/discounts"`.

---

### Task 1: İndirim ekle / geri al (sunucu çekirdeği)

**Files:**
- Create: `server/discounts.mjs`
- Modify: `server/workflow.mjs` (api nesnesine yeni işlemler), `server/app.mjs` (cancellation-request/dismiss ucunun yanına), `server/advanced-api.mjs:33-60` (`receipt`)
- Test: `tests/manuel-indirim.test.mjs`

**Interfaces:**
- Produces (`server/discounts.mjs`):
  - `DISCOUNT_TOO_BIG` (string, Global Constraints'teki 409 metni)
  - `discountInputSchema(): ZodSchema<{ amount?: number, percent?: number, reason: string, requestId?: string }>` — `.strict()`; tam olarak biri (`amount` | `percent`) zorunlu, değilse 400 "İndirim için tutar ya da yüzde girin (ikisi birden değil)."
  - `discountsOf(r): Entry[]`, `manualDiscountOf(r): number`
  - `discountAmount(base: number, input): number`
  - `depositAfter(r, total: number): number`
  - `assertNonNegative(total: number): void` — `< 0` ise `AppError(409, DISCOUNT_TOO_BIG)`
  - `Entry = { id, amount, percent: number|null, reason, created_at, created_by: { id, name } }`
- Produces (`store.workflow`):
  - `addDiscount(reference, input, { by, notify = true }): Promise<Reservation>`
  - `removeDiscount(reference, id, { by, notify = true }): Promise<Reservation>`
  - `noteDiscount(r, entry, { totalBefore, totalAfter }): Promise<void>` — audit `manual_discount_added` + acente bildirimi (Task 4 kullanır)
- HTTP: `POST /api/admin/reservations/:reference/discounts` → `201 { reservation }`; `POST /api/admin/reservations/:reference/discounts/:id/remove` → `200 { reservation }`. Gövdede `notify: boolean` (varsayılan true).

- [ ] **Step 1: Write the failing tests** (`tests/manuel-indirim.test.mjs`)

```js
test("indirim: toplam, kapora, kalan, online ödeme ve denetim kaydı", async (t) => {
  // book([1,2]); POST dc(r) { amount: 50000, reason: "Sadık müşteri" } → 201
  // reservation: total 150000, deposit depositFor(150000), balance_due 150000,
  //   manual_discount_amount 50000, manual_discounts[0] ⊇ { amount: 50000, percent: null,
  //   reason: "Sadık müşteri" }, manual_discounts[0].created_by.name === "Sahip"
  // POST /payments/start { reference, email } → json.amount === depositFor(150000)
  // reservation_audit { event: "manual_discount_added" }.details ⊇
  //   { amount: 50000, reason: "Sadık müşteri", totalBefore: 200000, totalAfter: 150000 },
  //   details.by.name === "Sahip"
});
test("indirim doğrulaması: açıklama, tutar/yüzde, kalan bakiye, durum", async (t) => {
  // 400: reason yok; "    "; "abcd"; "12345" (harf yok); { amount, percent } birlikte; ikisi de yok
  // 409: amount 200001 (kalan 200000); iptal edilmiş kayıtta (store.workflow.cancel) geçerli istek
});
test("yüzde indirim TL'ye çevrilir ve yüzde saklanır", async (t) => {
  // { percent: 10, reason } → manual_discounts[0].amount 20000, percent 10, total 180000
});
test("birden fazla indirim; biri geri alınır", async (t) => {
  // 30000 ve 20000 → total 150000; remove ilkini → total 170000, deposit depositFor(170000),
  //   manual_discounts.length 1, manual_discount_amount 20000
  // audit "manual_discount_removed".details ⊇ { amount: 30000, reason } ; aynı id tekrar → 404
});
test("tamamı ödenmiş kayıtta indirim reddedilir; kısmi ödemede sınır kalan bakiye", async (t) => {
  // book([1,2], { pay: 200000, confirm: true }) → { amount: 1 } 409
  // book([3,4], { pay: 60000 }) → 140001 → 409; 140000 → 201, total 60000
});
test("aynı requestId ikinci kez indirim yazmaz", async (t) => {
  // iki kez { amount: 10000, reason, requestId: <aynı uuid> } → ikisi de 2xx,
  //   manual_discounts.length 1, total 190000
});
test("indirimden önce açılmış ödeme oturumu eski tutarla tamamlanamaz", async (t) => {
  // /payments/start → id; indirim 50000; /payments/test/:id/result { result: "paid" }
  // → store.workflow.get(ref).net_paid === 0
});
test("iptal talebi bekleyen kayda indirim yapılır, kartla ödeme kapalı kalır", async (t) => {
  // store.db.update cancellation_requested_at: now → indirim 201; /payments/start → 409
});
test("sözleşme kurulmuş onaylı kayıtta indirim geri alınabilir", async (t) => {
  // book([1,2], { pay: 60000 }); indirim 20000; store.workflow.confirm; remove → 200, total 200000
});
test("rol: operasyon indirim yapar, rehber yapamaz", async (t) => {
  // sahip çerezinden /admin/users ile ops ve guide oluştur, /admin/login { email, password }
  // ops → 201; guide → 403
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test --test-name-pattern="indirim|requestId|rol:" tests/manuel-indirim.test.mjs`
Expected: FAIL (404 / uç yok).

- [ ] **Step 3: Implement `server/discounts.mjs`** — zod şeması `extras.mjs`'teki `lazy` kalıbıyla; `requestId` `z.string().uuid().optional()`.

- [ ] **Step 4: Implement `addDiscount` / `removeDiscount` / `noteDiscount` in `server/workflow.mjs`**
  - `tx` + `cleanup` + `api.get`, `dismissCancellation` / `writeExtra` kalıbı.
  - `addDiscount`: durum 409 "Bu kayda indirim yapılamaz."; `input.requestId` listede varsa değişiklik yapmadan `api.get` döner; tutar sınırı 409 "İndirim en çok kalan bakiye kadar olabilir (X TL). Para geri verilecekse önce İade sekmesinden iadeyi kaydedin." (X = `tl(r.total − r.net_paid)`); `db.update` ile `manual_discounts`, `manual_discount_amount`, `total`, `deposit: depositAfter(r, total)`.
  - Bildirim: `notifications.notifyAgency({ kind: "manual_discount", subject: \`İndirim uygulandı: ${ref} · −${tl(amount)} TL\`, body: [başlık, ref · tur adı, "Tutar: −X TL", "Açıklama: …", "Yapan: …", "Toplam: önce → sonra TL", "Kalan: …"], actionUrl/pushUrl: agencyAlert'teki adres, dedupeKey: "manual-discount:" + id })`; geri almada `kind: "manual_discount_removed"`, konu "İndirim geri alındı: …", dedupeKey `"manual-discount-removed:" + id`.
  - Müşteri: `notify` ise `sendUpdated(updated, { lines: ["İndirim uygulandı: −X TL."], totalBefore: r.total })`; geri almada satır "Daha önce uygulanan X TL indirim kaldırıldı.". Açıklama yazılmaz.

- [ ] **Step 5: Add the two routes in `server/app.mjs`** — `requireAdmin`, `route`; `q.adminCtx?.bootstrap` → 403 "İndirim için kendi yönetici hesabınızla giriş yapın."; `by: q.admin`; yanıt `receipt(updated, q, env)`.

- [ ] **Step 6: `receipt(..., { customer: true })`** — `delete safe.manual_discounts`.

- [ ] **Step 7: Run tests**

Run: `node --test tests/manuel-indirim.test.mjs`
Expected: PASS

- [ ] **Step 8: Commit** — `git add server/discounts.mjs server/workflow.mjs server/app.mjs server/advanced-api.mjs tests/manuel-indirim.test.mjs && git commit -m "Manuel indirim: ekle / geri al ucu, doğrulama ve denetim kaydı"`

### Task 2: Bildirimler ve müşteri yanıtı

**Files:** Test: `tests/manuel-indirim.test.mjs` (kod Task 1'de; bu görev davranışı sabitler ve eksikleri tamamlar). Modify: `server/workflow.mjs` (`agencyAlert` satırı).

**Interfaces:** Consumes Task 1 uçları.

- [ ] **Step 1: Write the failing tests**

```js
test("müşteri e-postası indirim tutarını yazar, açıklamayı yazmaz; notify=false göndermez", async (t) => {
  // indirim 50000 "Şikâyet telafisi" → mails("reservation_updated")[0].body
  //   matches /İndirim uygulandı: −500,00 TL\./ ve /Güncel toplam: 1\.500,00 TL \(önceki 2\.000,00 TL\)\./
  //   ve !includes("Şikâyet telafisi")
  // ikinci kayıtta notify: false → reservation_updated sayısı artmaz
});
test("acente her indirim ve geri almada bildirim alır", async (t) => {
  // mails("agency_manual_discount")[0].body includes "Şikâyet telafisi", "Sahip", "−500,00 TL"
  // remove → mails("agency_manual_discount_removed").length === 1
});
test("müşteri yanıtında indirim tutarı var, açıklama ve yapan yok", async (t) => {
  // POST /reservations/lookup { reference, email } → manual_discount_amount 50000,
  //   manual_discounts === undefined, JSON.stringify(json) !includes "Şikâyet telafisi"
});
test("acente bildirimlerinde indirim satırı", async (t) => {
  // book([1,2]) indirim 50000; /payments/start + /payments/test/:id/result { result: "paid" }
  //   (kapora kartla ödenir, kayıt kendiliğinden onaylanır)
  // → mails("agency_tour_paid")[0].body matches /İndirim: −500,00 TL/
});
```

- [ ] **Step 2: Run** `node --test --test-name-pattern="e-postası|acente|müşteri yanıtında" tests/manuel-indirim.test.mjs` → ilk üçü Task 1 sonrası geçebilir; dördüncü FAIL.
- [ ] **Step 3: `agencyAlert`** — `extrasOf` satırının yanına `manualDiscountOf(r) > 0 && \`İndirim: −${tl(manualDiscountOf(r))} TL\``.
- [ ] **Step 4: Run** aynı komut → PASS.
- [ ] **Step 5: Commit** — "Manuel indirim: müşteri ve acente bildirimleri"

### Task 3: Toplamı yeniden kuran işlemler indirimi korur

**Files:**
- Modify: `server/workflow.mjs` — `additionPlan` (≈298–354), `removalPlan` (≈362–427), `move` (≈990–1050), `extraTotals` (≈431–442)
- Modify: `server/extras.mjs:51-57` (`tourBase`), `server/custom-job.mjs` (`editPlan` ≈270–287, `update` ≈395–415)
- Test: `tests/manuel-indirim.test.mjs`

**Interfaces:** Consumes `manualDiscountOf`, `assertNonNegative` (Task 1).

- [ ] **Step 1: Write the failing tests**

```js
test("indirim yolcu eklemede korunur", async (t) => {
  // book([1,2]) indirim 50000 → POST add-passengers { seats: [3], passengers: ["Yolcu 3"] }
  //   → total 250000
});
test("indirim yolcu çıkarmada korunur; önizleme ile işlem aynı", async (t) => {
  // book([1,2,3]) indirim 50000 (total 250000); GET removal-quote?seats=3 → customer.total 150000
  // POST remove-passengers { seats: [3] } → total 150000, manual_discount_amount 50000
});
test("indirim kalan bedelden büyükse yolcu çıkarma reddedilir", async (t) => {
  // book([1,2]) indirim 150000 → remove-passengers { seats: [2] } → 409
});
test("indirim başka sefere taşımada korunur", async (t) => {
  // aynı fiyatlı ikinci sefer; book([1,2]) indirim 50000; POST move { departureId, seats: [1,2] }
  //   → total 150000
});
test("ekstra ekle/sil indirimi korur; toplamı eksiye düşürecek silme reddedilir", async (t) => {
  // book([1]) (100000) + ekstra 300000 → 400000; indirim 350000 → 50000
  // ekstra sil → 409, total 50000 kalır
});
test("özel iş düzenlemesi indirimi korur", async (t) => {
  // /admin/custom-jobs ile amount 500000 iş (tests/ozel-is.test.mjs:127 gövdesi); indirim 100000
  // aynı gövdeyle /admin/custom-jobs/:ref → total 400000, subtotal 500000
  // amount 50000 ile → 409
});
test("tourBase yedek formülü manuel indirimi geri ekler", () => {
  // tourBase({ total: 150000, manual_discount_amount: 50000 }) === 200000
});
```

- [ ] **Step 2: Run** `node --test --test-name-pattern="korunur|reddedilir|tourBase yedek" tests/manuel-indirim.test.mjs` → FAIL.
- [ ] **Step 3: Implement** spec bölüm 3 tablosu: her yerde `D = manualDiscountOf(r)`; `additionPlan` ve `move` (başka sefer) toplamına `− D` + `assertNonNegative`; `removalPlan`'da `share = r.total + D − oldFee − ex − base`, `total = base + ex + oldFee + fee − D`, `assertNonNegative` (kesinti indirimsiz pay üzerinden); `extraTotals` yalnız `assertNonNegative`; `tourBase` `+ (r.manual_discount_amount || 0)`; özel işte `total = input.amount − D`, `input.amount < D` → 409 `DISCOUNT_TOO_BIG`, `subtotal: input.amount`. (PR incelemesinden sonra: bu işlemler de kaporayı `depositAfter` ile hesaplar.)
- [ ] **Step 4: Run** `node --test tests/manuel-indirim.test.mjs tests/ekstra-kalem.test.mjs tests/ozel-is.test.mjs` → PASS.
- [ ] **Step 5: Commit** — "Manuel indirim: yolcu ekle/çıkar, taşıma, ekstra ve özel iş indirimi korur"

### Task 4: Panelden yeni tur rezervasyonunda indirim (sunucu)

**Files:**
- Modify: `server/advanced-api.mjs:339-375` (şemaya `discount: discountInputSchema().optional()`; `requestId` burada yok sayılır)
- Modify: `server/store.mjs` — `reserve` (≈444–585) yeni parametre `manualDiscount = null`; `adminReserve` (≈589–)
- Test: `tests/manuel-indirim.test.mjs`

**Interfaces:**
- Consumes: `discountAmount`, `workflow.noteDiscount` (Task 1).
- Produces: `reserve({ ..., manualDiscount: { amount, percent, reason } | null })`.

- [ ] **Step 1: Write the failing tests**

```js
test("panelden yeni rezervasyon indirimle açılır", async (t) => {
  // POST /admin/reservations { departureId, seats: [1,2], name, phone: "05551112233",
  //   email: "tel@example.com", passengers: ["A Bir","B İki"], paymentMode: "deposit",
  //   discount: { amount: 50000, reason: "Telefonda pazarlık" } } → 201
  // total 150000, deposit depositFor(150000), manual_discounts[0].created_by.name "Sahip"
  // audit manual_discount_added (totalBefore 200000, totalAfter 150000)
  // mails("agency_manual_discount").length 1
});
test("yeni rezervasyon indirim doğrulaması", async (t) => {
  // reason yok → 400; payment { amount: 160000, method: "cash" } + indirim 50000 → 400
  // indirim 200001 → 409 "İndirim tur bedelinden büyük olamaz."; percent 10 → total 180000
  // başarısız denemeler koltuk kilidi ve kayıt bırakmaz (reservations sayısı)
});
```

- [ ] **Step 2: Run** `node --test --test-name-pattern="yeni rezervasyon" tests/manuel-indirim.test.mjs` → FAIL (400: bilinmeyen alan).
- [ ] **Step 3: Implement** — `adminReserve` `hold`'dan önce indirimi hesaplar ve sınırlar; `deposit` ve tahsilat / kapora altı kontrolleri indirimli toplamla; `reserve` toplamdan düşer, `manual_discounts` (`created_by: agent`) ve `manual_discount_amount` yazar; `adminReserve` `reserve`'den sonra `workflow.noteDiscount(...)` çağırır.
- [ ] **Step 4: Run** `node --test tests/manuel-indirim.test.mjs tests/admin-booking.test.mjs` → PASS.
- [ ] **Step 5: Commit** — "Manuel indirim: panelden yeni rezervasyonda indirim"

### Task 5: Müşteri belgeleri

**Files:**
- Modify: `server/legal.mjs` — `legalDataFromReservation` (≈420) `manualDiscount`; tur ön bilgilendirme / sözleşme fiyat satırları (≈236, ≈320) ve transfer karşılıkları (≈480–540): `İndirim: -${tl(data.manualDiscount)}`
- Modify: `server/payments.mjs` — `session().summary.manualDiscount`; ön bilgilendirme yeniden üretme koşuluna `|| manualDiscountOf(r) > 0`; `customDocuments` toplamı yazıyorsa indirim satırı
- Modify: `server/workflow.mjs` `notify` → `ticket.discount`; `server/mail-template.mjs` (≈99, ≈163, ≈196) "İndirim" satırı
- Modify: `src/lib/types.ts` (`Reservation`: `manual_discount_amount?: number; manual_discounts?: ManualDiscount[]; contract_at?: number`, `ManualDiscount` tipi), `src/components/ReservationTicket.tsx`, `src/components/TransferTicket.tsx`, `src/pages/Payment.tsx` (`summary.manualDiscount`), `src/lib/en/booking.ts` (`"İndirim: −{discount}": "Discount: −{discount}"`, `"İndirim": "Discount"`)
- Test: `tests/manuel-indirim.test.mjs`

- [ ] **Step 1: Write the failing tests**

```js
test("indirimli kaydın ödeme oturumu ve ön bilgilendirmesi indirimi yazar", async (t) => {
  // indirim 50000; /payments/start → GET /payments/sessions/:id
  //   → summary.manualDiscount 50000, documents.preInfo matches /İndirim: -500,00/
});
test("onayda kurulan sözleşme ve onay e-postası indirimi yazar", async (t) => {
  // book([1,2], { pay: 60000 }), indirim 20000, confirm → reservations.contract_text
  //   matches /İndirim: -200,00/; mails("reservation_confirmed")[0] html/body includes "İndirim"
});
test("indirimsiz kayıtta belgeler değişmez", async (t) => {
  // indirimsiz onay → contract_text !includes "İndirim:"
});
```

- [ ] **Step 2: Run** `node --test --test-name-pattern="belge|sözleşme|ön bilgilendirme" tests/manuel-indirim.test.mjs` → FAIL.
- [ ] **Step 3: Implement** sunucu satırları ve UI satırları (yalnız `manual_discount_amount > 0` iken).
- [ ] **Step 4: Run** `node --test tests/manuel-indirim.test.mjs tests/ekstra-kalem.test.mjs tests/legal.test.mjs tests/mail-template.test.mjs && npm run typecheck` → PASS.
- [ ] **Step 5: Commit** — "Manuel indirim: bilet, ödeme sayfası, sözleşme ve e-postada indirim satırı"

### Task 6: KVKK anonimleştirme

**Files:** Modify `server/privacy.mjs:67-115` (`anonymizeReservation` async olur); Test `tests/manuel-indirim.test.mjs`.

- [ ] **Step 1: Write the failing test**

```js
test("KVKK: anonimleştirmede indirim açıklaması rezervasyondan ve denetim kaydından silinir", async (t) => {
  // ödemesiz kayıt, indirim "Engelli yolcu, Ayşe'nin annesi"; store.workflow.cancel;
  // store.privacy.eraseByEmail("ayse@example.com")
  // → reservations.manual_discounts[0].reason === "Anonim", amount 50000 kalır
  // → reservation_audit manual_discount_added details.reason === "Anonim", details.amount 50000
});
```

- [ ] **Step 2: Run** `node --test --test-name-pattern="KVKK" tests/manuel-indirim.test.mjs` → FAIL.
- [ ] **Step 3: Implement** — rezervasyon güncellemesine `manual_discounts.map(e => ({ ...e, reason: ANON }))`; ardından `reservation_audit` içinde `reservation_id: r.id`, `event ∈ { manual_discount_added, manual_discount_removed }` kayıtlarının `details.reason`'ı `ANON`. Çağıranlar zaten `await` ediyor.
- [ ] **Step 4: Run** `node --test tests/manuel-indirim.test.mjs tests/privacy*.test.mjs` → PASS.
- [ ] **Step 5: Commit** — "Manuel indirim: KVKK anonimleştirmede açıklama silinir"

### Task 7: Panel — rezervasyon kartı

**Files:**
- Create: `src/components/admin/DiscountDialog.tsx`
- Modify: `src/components/OperationsDesk.tsx` (düğme ≈1719–1723 yanına; liste `booking-money` altına; `PriceBreakdown` ≈2498; liste hücresi ≈1186; `AUDIT_LABELS` ≈815; geçmiş satırı ≈1781; CSV not sütunu `extrasSummary` yanında)
- Modify: `src/components/admin/CustomJobDialog.tsx:80` — `job.subtotal ?? job.total`
- Modify: `src/admin.css`

**Interfaces:**
- `DiscountDialog({ booking: Reservation, depositPercent: number, onClose(): void, onDone(): Promise<void> })` — POST `"/admin/reservations/" + ref + "/discounts"` `{ amount | percent, reason, notify, requestId }`; `requestId` pencere açılınca `crypto.randomUUID()`.
- Liste satırı "Geri al": `useFeedback().confirm`; `r.status === "confirmed" && r.contract_at` ise gövdeye uyarı eklenir: "Sözleşme kuruldu. Geri alınca toplam {currency(r.total + amount)} olur ve sözleşme bedelini geçebilir; müşteriye fark için ödeme bağlantısı gidebilir." (sözleşme anındaki toplam ayrıca saklanmadığı için yeni toplam yazılır). Onaydan sonra POST `.../discounts/:id/remove` `{ notify }`.

- [ ] **Step 1: Implement `DiscountDialog`** — TL / % seçimi (`parseTl`; yüzde `Number(text.replace(",", "."))`), açıklama `minLength=5 maxLength=300 required` + "Bu açıklama müşteriye gösterilmez.", e-posta kutusu (yalnız `booking.email` varsa), önizleme "İndirim · Yeni toplam · Kalan · Onay için kapora" (kapora Global Constraints kuralıyla), "En çok: kalan bakiye" ve aşınca kaydet kapalı; kalan 0 ise açıklama metni; `busy` iken düğme kapalı.
- [ ] **Step 2: Wire into `BookingControls`** — `activeBooking` iken "İndirim" düğmesi (`BadgePercent`); indirim listesi (her tür); `PriceBreakdown` "Manuel indirim −X" ve dönüş koşuluna indirim; liste hücresi notu; `AUDIT_LABELS` `manual_discount_added: "İndirim uygulandı"`, `manual_discount_removed: "İndirim geri alındı"`; geçmişte `details.reason` ve `details.by.name`; CSV notu.
- [ ] **Step 3: Verify** `npm run typecheck && npm run build` → hatasız.
- [ ] **Step 4: Browser check** — `.claude/launch.json` (yoksa `npm run dev` ile) yerel sunucu; panelde bir rezervasyona "%12,5" ve "1.250,50" ile indirim, kısa açıklamada kaydet kapalı, geri alma uyarısı; ekran görüntüsü.
- [ ] **Step 5: Commit** — "Manuel indirim: rezervasyon kartında indirim düğmesi, listesi ve geçmiş"

### Task 8: Panel — yeni tur rezervasyonu formu

**Files:** Modify `src/components/admin/NewReservation.tsx`.

- [ ] **Step 1: Implement** — ödeme bölümünün üstünde "İndirim (isteğe bağlı)": TL / %, açıklama (tutar girilince `required`, `minLength=5`); `total` indirimli toplam olur (düğme, özet, kapora altı uyarısı, tahsilat ipucu); gövdeye `discount: { amount | percent, reason }` yalnız tutar > 0 iken.
- [ ] **Step 2: Verify** `npm run typecheck` ve tarayıcıda indirimli telefon rezervasyonu; kartta indirim satırı görünür.
- [ ] **Step 3: Commit** — "Manuel indirim: panelden yeni rezervasyonda indirim alanı"

### Task 9: Bütün doğrulama ve PR

- [ ] **Step 1:** `npm test` (replset + standalone, arka planda) → hepsi PASS; `npm run typecheck`; `npm run build`; `npm run format:check` (yalnız değişen dosyalar için `prettier --check`).
- [ ] **Step 2:** Dalı `origin`'e gönder, `gh pr create` (Türkçe açıklama, test sonuçları, ekran görüntüsü, sonunda Claude Code satırı). Birleştirme yok.
- [ ] **Step 3:** `ccd_pr` ile PR'ı bağla, CI durumunu oku.
