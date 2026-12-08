# Özel iş ve ekstra kalem — uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Panelden serbest fiyatlı "özel iş" (özel transfer / kiralık araç / diğer) kaydı açmak ve mevcut tur rezervasyonuna serbest fiyatlı ekstra kalem (özel transfer / konaklama / diğer, "iade edilmez" işaretli olabilir) eklemek; ikisi de mevcut bilet, ödeme bağlantısı, tahsilat, iptal/iade akışlarını kullanır.

**Architecture:** Ekstralar tur rezervasyonu kaydında `extras[]` + `extras_amount` olarak durur ve toplam formülüne (`subtotal − discount + transfer_amount + extras_amount + cancellation_fee`) girer; para hesapları saf yardımcılarda (`server/extras.mjs`). Özel iş, online transfer gibi seferi olmayan bir `reservations` kaydıdır (`kind: "custom"`); seferi olmayan kayıt ayrımı tek yardımcıya (`isService`) toplanır. Ödeme sayfasındaki zorunlu onay kutusu özel işte tur metinleri yerine kısa bir hizmet özeti + tek iptal cümlesine bağlanır.

**Tech Stack:** Node 22 ESM (Express 5, zod, MongoDB / bellek içi test deposu), React + TypeScript (Vite), `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-08-ozel-is-ve-ekstra-kalem-design.md`

## Global Constraints

- Tutarlar kuruş cinsinden tamsayı; zod sınırı `z.number().int().min(1).max(100000000)` (mevcut tahsilat sınırıyla aynı).
- Kullanıcıya dönük her metin Türkçe; müşteri yüzündeki yeni metinlerin İngilizcesi de eklenir (`lang === "en"` kayıtlar ve `src/lib/en/*`).
- Kupon ekstraya uygulanmaz. Yolcu ekleme/çıkarma ve sefer değiştirmede ekstra tutarı aynen kalır.
- Kapora kuralı: `payment_mode === "on_tour"` → 0; `r.deposit === r.total` (tam ödeme) → yeni toplam; aksi halde `depositFor(yeni toplam)`.
- Ekstra yalnız `pending_agency` / `confirmed` tur kaydına (kind yok) eklenir/düzenlenir/silinir.
- Özel iş türleri: `private_transfer` "Özel transfer", `vehicle_rental` "Kiralık araç", `other` "Diğer". Ekstra türleri: `private_transfer` "Özel transfer", `accommodation` "Konaklama", `other` "Diğer".
- Müşteriye görünen ibare: `(iptalde iade edilmez)` / EN `(non-refundable on cancellation)`.
- Özel iş ödeme onay metni yayına çıkmadan kullanıcıya gösterilir (PR açıklamasına tam metin yazılır).
- Yetki: yeni uçlar `requireAdmin` (owner + operations); `OWNER_ONLY` listesine ekleme yok; karta iade yine yalnız sahip (mevcut `checkRefund`).
- Mevcut testlerin hepsi geçmeye devam eder: `npm test` (replset + standalone), `npm run typecheck`, `npm run format:check`.
- Worktree: `/Users/yck/rota-kars-ozel-is`, dal `feature/ozel-is` (origin/main'den). Başka dala dokunulmaz.

## Review Focus

1. **Eski kayıtlarda `extras` alanı yok** — `extrasOf(r)` boş dizi döner; `tourBase(r)` fallback'i ekstra yokken bugünkü sonucu verir (Task 1 testi: ekstrasız kayıt değişmez).
2. **Ekstra silindikten/indirildikten sonra net tahsilat yeni toplamı aşıyor** — işlem engellenmez, yanıtta iade edilebilir tutar döner ve istenirse aynı çağrıda iade kaydedilir; iade tutarı aşanı geçemez (Task 2 testi).
3. **Ekstra eklenmiş kayıtta yolcu çıkarma/sefer değiştirme** — ekstra tutarı toplamda aynen kalır, yolcu çıkarma kesintisi ekstrayı paya katmaz (Task 2 testi).
4. **"İade edilmez" ekstra ve kısmi ödeme** — kesinti net tahsilatı aşmaz; ödeme iade edilmez tutarın altındaysa iade 0 olur (Task 1 testi).
5. **E-postasız özel iş** (telefonla gelen müşteri) — kayıt açılır, e-posta kuyruğa girmez, ödeme bağlantısı panelden kopyalanabilir (Task 4 testi).

---

### Task 1: Ekstra para yardımcıları ve iade edilmez kesinti

**Files:**

- Create: `server/extras.mjs`
- Modify: `server/legal.mjs` (`cancellationQuote`, ~satır 88)
- Test: `tests/ekstra-kalem.test.mjs` (yeni; bu görevde yalnız birim testleri)

**Interfaces:**

- Produces (`server/extras.mjs`):
  - `EXTRA_TYPES: Record<"private_transfer"|"accommodation"|"other", string>` (TR etiketler), `EXTRA_TYPES_EN` (`"Private transfer" | "Accommodation" | "Other"`)
  - `extraInputSchema()` — tembel zod (transfer-booking'deki `lazy` deseni): `{ type: enum, label: string.trim().min(2).max(200), amount: int 1..100000000, nonRefundable: boolean.default(false), date: "YYYY-MM-DD".optional() }.strict()`
  - `extrasOf(r) => Extra[]` — `Array.isArray(r?.extras) ? r.extras : []`
  - `extrasAmount(r) => number`, `nonRefundableAmount(r) => number`
  - `tourBase(r) => number` — `r.subtotal ?? r.total − (r.transfer_amount||0) − extrasAmount(r) + (r.discount_amount||0) − (r.cancellation_fee||0)`
  - `extraLine(e, lang = "tr") => string` — `"Konaklama — Kars Otel X, 2 gece · 3.000,00 TL (iptalde iade edilmez)"`; EN `"Accommodation — … · 3,000.00 TL (non-refundable on cancellation)"`; işaretsizde parantez yok.
  - `Extra = { id: string, type, label, amount, nonRefundable: boolean, date: string|null, created_at: number, created_by: {id,name}|null }`
- Produces (`server/legal.mjs`): `cancellationQuote({ ..., nonRefundable = 0 })` dönüşüne `nonRefundable` (gerçekte tutulan iade edilmez kısım) eklenir.

- [ ] **Step 1: Failing birim testleri yaz** — `tests/ekstra-kalem.test.mjs`:

```js
test("tourBase: ekstrasız eski kayıt bugünkü gibi", () => {
  assert.equal(
    tourBase({
      total: 500000,
      transfer_amount: 100000,
      discount_amount: 50000,
      cancellation_fee: 0,
    }),
    450000,
  );
});
test("tourBase: ekstra toplamdan düşülür", () => {
  const r = {
    total: 800000,
    transfer_amount: 0,
    discount_amount: 0,
    extras: [{ amount: 300000 }],
  };
  assert.equal(tourBase(r), 500000);
});
test("extraLine: iade edilmez ibaresi", () => {
  const e = {
    type: "accommodation",
    label: "Kars Otel X, 2 gece",
    amount: 300000,
    nonRefundable: true,
  };
  assert.equal(
    extraLine(e),
    "Konaklama — Kars Otel X, 2 gece · 3.000,00 TL (iptalde iade edilmez)",
  );
  assert.match(
    extraLine(e, "en"),
    /^Accommodation — .*\(non-refundable on cancellation\)$/,
  );
  assert.doesNotMatch(
    extraLine({ ...e, nonRefundable: false }),
    /iade edilmez/,
  );
});
// cancellationQuote: tour = { id: "x", freeCancelDays: 3 } gibi var olan bir katalog turu kullan.
test("iade edilmez ekstra erken iptalde de kesilir", () => {
  const q = cancellationQuote({
    tour,
    date,
    startTime,
    total: 1000000,
    netPaid: 1000000,
    nonRefundable: 300000,
    now: early,
  });
  assert.equal(q.late, false);
  assert.deepEqual(q.customer, { retained: 300000, refund: 700000 });
  assert.equal(q.nonRefundable, 300000);
  assert.deepEqual(q.agency, { retained: 0, refund: 1000000 });
});
test("geç iptal: kapora iade edilebilir kısmın %30'u + iade edilmez", () => {
  const q = cancellationQuote({ ...same, now: late });
  assert.deepEqual(q.customer, { retained: 510000, refund: 490000 }); // 0.3*700000 + 300000
});
test("kesinti net tahsilatı aşmaz", () => {
  const q = cancellationQuote({ ...same, netPaid: 200000, now: early });
  assert.deepEqual(q.customer, { retained: 200000, refund: 0 });
  assert.equal(q.nonRefundable, 200000);
});
test("nonRefundable verilmezse sonuç değişmez", () => {
  /* mevcut bir tur için eski beklenen değerle karşılaştır */
});
```

- [ ] **Step 2: Çalıştır, kırıldığını gör** — `node --test tests/ekstra-kalem.test.mjs` → FAIL (modül yok).
- [ ] **Step 3: `server/extras.mjs` yaz; `cancellationQuote`'a `nonRefundable` ekle** — `deposit = round(max(0, total − nonRefundable) * pct / 100)`, `retained = min(paid, (late ? deposit : 0) + nonRefundable)`, `nonRefundable: min(paid, nonRefundable)`. TL biçimi: `tl()` ile aynı (`toLocaleString("tr-TR", { minimumFractionDigits: 2 })`), EN için `"en-GB"`.
- [ ] **Step 4: Çalıştır** — `node --test tests/ekstra-kalem.test.mjs tests/legal.test.mjs` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "Ekstra kalem para yardımcıları ve iade edilmez kesinti"`

---

### Task 2: Tur rezervasyonuna ekstra ekle / düzenle / sil (sunucu)

**Files:**

- Modify: `server/workflow.mjs` — `additionPlan` (~282), `removalPlan` (~332, 350), `move` (~795–808): `oldSubtotal`/`subtotal` fallback'leri `tourBase(r)` olur, toplamlara `+ extrasAmount(r)` eklenir. Yeni `api.addExtra / updateExtra / removeExtra`.
- Modify: `server/app.mjs` — üç uç (remove-passengers ucunun yanında; `refundInput`, `checkRefund`, `settleRefund`, `refundNote` yeniden kullanılır).
- Test: `tests/ekstra-kalem.test.mjs` (HTTP testleri eklenir; fixture `tests/konaklama-yolcu-ekle.test.mjs` / `passengers.test.mjs` desenindeki gibi panelden tur kaydı açar)

**Interfaces:**

- Consumes: Task 1 yardımcıları.
- Produces (workflow):
  - `addExtra(reference, input, { by, notify = true }) => Reservation`
  - `updateExtra(reference, id, input, { by, notify = true }) => Reservation`
  - `removeExtra(reference, id, { by, notify = true, refundNote = "" }) => Reservation`
  - Kayda yazılan: `extras`, `extras_amount`, `total`, `deposit`. Denetim olayları: `extra_added`, `extra_updated`, `extra_removed` (`{ id, type, amount, totalBefore, totalAfter }`).
  - Bildirim: `notify(updated, "reservation_updated", "Rezervasyonunuz güncellendi.", "reservation_updated:" + ref + ":" + randomUUID(), { extra })`; `extra` = değişen kalem satırı (`extraLine`), `Güncel toplam: X TL (önceki Y TL).`, varsa `Kalan ödeme: Z TL.` ve `balanceLink` varsa ödeme bağlantısı (bkz. workflow ~1292 deseni). `notify === false` ise gönderilmez.
- Produces (HTTP):
  - `POST /api/admin/reservations/:reference/extras` body `{ extra, notify? }` → `201 { reservation }`
  - `POST /api/admin/reservations/:reference/extras/:id` body `{ extra, notify?, refund? }` → `{ reservation, refund }`
  - `POST /api/admin/reservations/:reference/extras/:id/remove` body `{ notify?, refund? }` → `{ reservation, refund }`
  - `refund` en çok `max(0, net_paid − yeni toplam)` (işlemden önce hesaplanır; aşarsa 409 "İade tutarı iade edilebilir tutarı aşamaz.").

- [ ] **Step 1: Failing HTTP testleri** (her biri ayrı `test`):
  - ekstra ekle → `total` += tutar, `extras_amount`, `deposit` kuralı (kaporalı kayıtta `depositFor`), `balance_due` artar; müşteriye `reservation_updated` e-postası kuyrukta ve gövdede `"Konaklama — "` ve `"Güncel toplam"` geçer.
  - `notify: false` → e-posta yok.
  - düzenle (3.000 → 2.000 TL) → toplam 1.000 TL düşer; sil → toplam ekstrasız hâline döner.
  - online transfer ve iptal edilmiş kayıtta ekle → 409.
  - **Review Focus 2:** 10.000 TL tahsil edilmiş, 3.000 TL ekstralı kayıtta ekstrayı sil → `balance_due` 0; aynı çağrıda `refund: { amount: 300000, method: "cash" }` kabul edilir, `300001` → 409.
  - **Review Focus 3:** ekstralı kayıtta yolcu çıkar → yeni toplam `tur payı + ekstra`; `removalQuote` `share` ekstrayı içermez. Aynı seferde koltuk değiştir → toplam aynı. Başka sefere taşı → toplam = yeni tur bedeli + transfer + ekstra.
  - yolcu ekle (ekstralı kayıt) → toplam = eski + fark, ekstra korunur.
- [ ] **Step 2: Çalıştır** → FAIL.
- [ ] **Step 3: Workflow formüllerini güncelle ve üç metodu yaz** — `id` için `randomUUID()`; `created_by` = `by ? { id: by.id, name: by.name } : null`; `updated_at` kalemde tutulur. Ortak hesap tek iç işlevde: `extraTotals(r, nextExtras) => { extras_amount, total, deposit, refundable }`.
- [ ] **Step 4: Uçları yaz** (`q.admin` → `by`).
- [ ] **Step 5: Çalıştır** — `node --test tests/ekstra-kalem.test.mjs tests/passengers.test.mjs tests/konaklama-yolcu-ekle.test.mjs tests/booking.test.mjs` → PASS.
- [ ] **Step 6: Commit** — `"Tur rezervasyonuna ekstra kalem: ekle, düzenle, sil"`

---

### Task 3: İade edilmez ekstralarda iptal hesabı (müşteri ve panel)

**Files:**

- Modify: `server/payments.mjs` `cancelQuote` (~654) — `nonRefundable: nonRefundableAmount(r)`.
- Modify: `server/app.mjs` `customerReceipt` (~1310) — aynı parametre; `cancellation_quote`'a `non_refundable` alanı.
- Modify: `src/lib/types.ts` — `cancellation_quote.non_refundable?: number`, `cancellation_quote.agency_decides?: boolean` (Task 4 kullanır).
- Modify: Rezervasyonum iptal penceresi (`src/pages/OtherPages.tsx` içindeki iptal bölümü; `cancellation_quote` kullanan yer) — `non_refundable > 0` ise ayrı satır: `İade edilmez ek hizmetler: X TL`.
- Test: `tests/ekstra-kalem.test.mjs`

**Interfaces:** Consumes Task 1 (`nonRefundableAmount`, `cancellationQuote({ nonRefundable })`).

- [ ] **Step 1: Failing test** — 3.000 TL iade edilmez + 1.000 TL normal ekstralı, tamamı ödenmiş kayıtta ücretsiz iptal süresi içinde: müşteri `GET` rezervasyon yanıtında `cancellation_quote.retained === 300000`, `non_refundable === 300000`; panel `cancel-quote` `customer.retained === 300000`, `agency.refund === net_paid`.
- [ ] **Step 2: Çalıştır** → FAIL.
- [ ] **Step 3: Parametreyi iki çağrıya geçir; arayüz satırını ekle.**
- [ ] **Step 4: Çalıştır** — test + `npm run typecheck` → PASS.
- [ ] **Step 5: Commit** — `"İade edilmez ekstralar iptal hesabında"`

---

### Task 4: Özel iş kaydı (sunucu)

**Files:**

- Create: `server/custom-job.mjs`
- Modify: `server/store.mjs` (modülü kur, `customJobs` olarak dışa ver — `transferBookings` gibi ~256/276)
- Modify: `server/workflow.mjs` — `isService(r)` ayrımı: `parse` (~59: sefer okunmaz; `customInfo(r)` ile tarih/saat/alınış/ad), `list` tarih filtresi (~409: `{ kind: { $in: ["transfer","custom"] }, service_date }`) ve `flag === "custom"`, `notify` gövdesi, `agencyAlert`, `additionPlan`/`removalPlan`/`move`/`passengers` engelleri (özel işte 409, mesajlar transferdekinin özel iş karşılığı), `changePaymentMode` (özel işte kapora↔tam serbest; transferdeki engel yalnız `kind === "transfer"`).
- Modify: `server/advanced-api.mjs` — liste `flag` enum'una `"custom"`.
- Modify: `server/app.mjs` — uçlar; `customerReceipt` özel işte `cancellation_quote = { net_paid, refund: net_paid, retained: 0, late: false, free_until: null, refund_days, agency_decides: true }`.
- Modify: `server/payments.mjs` `cancelQuote` — özel işte `customer` = `agency` (tam iade önerisi; acente değiştirir).
- Modify: `server/finance.mjs` (~95) — `id === "custom" ? "Özel iş"`.
- Test: `tests/ozel-is.test.mjs` (yeni; fixture `online-transfer.test.mjs`'den)

**Interfaces:**

- Produces (`server/custom-job.mjs`):
  - `CUSTOM_JOB_TYPES = { private_transfer: "Özel transfer", vehicle_rental: "Kiralık araç", other: "Diğer" }`, `CUSTOM_JOB_TYPES_EN`
  - `customJobSchema()` (tembel zod): `{ type, title: 3..160, startDate: ymd, startTime: hm, endDate?: ymd, endTime?: hm, pickup: 2..200, destination?: ≤200, pax: int 1..60, vehicle?: ≤120, amount: int 1..100000000, paymentMode: "on_tour"|"deposit"|"full", name: clean, phone, email?: ""|email, notes?: ≤500, customerNote?: ≤500, lang?: "tr"|"en", requestId?: uuid, payment?: (adminReserve'deki şekil), confirm: bool=false, belowDeposit: bool=false }`; bitiş varsa başlangıçtan sonra olmalı ("Bitiş, başlangıçtan sonra olmalı.").
  - `customJobTitle(r, lang = "tr") => string` — `"Özel transfer · {title}"`
  - `customJobDetailLines(r, lang = "tr") => string[]` — tarih-saat(–bitiş), `Alınış → Varış`, `{pax} kişi · {vehicle}`, müşteri notu.
  - `customInfo(r)` — `{ vehicle: null, date: r.service_date, tourId: "custom", tourName: customJobTitle(r), start_time: r.service_time, pickup: r.custom_job.pickup, guide_name: null, guide_phone: null }`
  - `isService(r) => r?.kind === "transfer" || r?.kind === "custom"`
  - `createCustomJobs(db, { clock, tx, cleanup, workflow }) => { create(input, agent), update(reference, input, agent) }`
- Kayıt şekli (`create`): `kind: "custom"`, `departure_id: null`, `seats: []`, `passengers: [name]`, `pax`, `subtotal = total = amount`, `transfer_amount: 0`, `discount_amount: 0`, `deposit` (kapora kuralı), `payment_mode`, `custom_job: { type, title, pickup, destination, vehicle, endDate, endTime }`, `service_date`, `service_time`, `customer_note` (pii.seal), `source: "agency"`, `created_by`, `ticket_token`, **`expires_at` = başlangıç anı (İstanbul, `Date.parse(date+"T"+time+":00+03:00")`)**; geçmiş başlangıç → 400 "Geçmiş bir tarih veya saat seçilemez.". `workflow.created(reference, { byAgency: true, legal: null, notifyCustomer: !confirm })`; ardından isteğe bağlı tahsilat ve onay `adminReserve` deseniyle (hata olursa telafi silmesi). `requestId` verilirse talep `store.updateRequest(requestId, { status: "won", note: "Özel iş açıldı: RK-…" }, agent)` ile "Rezervasyona döndü" olur.
  - `update`: yalnız `pending_agency`/`confirmed`; alanlar + `amount`; `total = amount + extras yok`, kapora kuralı, `expires_at` (onaysız ve ödenmemişse) yeni başlangıç; net tahsilat yeni toplamı aşarsa 409 "Yeni tutarı aşan tahsilat var. Önce fark iadesini kaydedin."; denetim `custom_job_updated`.
- Produces (HTTP): `POST /api/admin/custom-jobs` → `201` receipt; `POST /api/admin/custom-jobs/:reference` → receipt. `q.adminCtx?.bootstrap` → 403 (panel rezervasyonu gibi).

- [ ] **Step 1: Failing testler:**
  - açma: tam ödemeli, 3.500 TL özel transfer → `kind "custom"`, `total 350000`, `deposit 350000`, `tourName` `"Özel transfer · …"`, `date`/`start_time` başlangıç; liste `flag=custom` ve tarih filtresinde görünür.
  - araçta ödeme → `deposit 0`; `confirm: true` ile hemen onay.
  - **Review Focus 5:** e-postasız açma → 201, bildirim kuyruğunda müşteri e-postası yok; `payment-link` ucu bağlantı döner.
  - 24 saat sonra (`tick(25*HOUR)`) onaysız kayıt hâlâ `pending_agency`; başlangıç geçince `expired`.
  - geçmiş başlangıç → 400; bitiş < başlangıç → 400.
  - düzenleme: tutar 3.500 → 4.000 → `total`, `deposit`; tahsilat 3.500 varken 3.000'e indir → 409.
  - yolcu ekle / sefer taşı / ekstra ekle → 409.
  - müşteri yanıtında `cancellation_quote.agency_decides === true`; panel `cancel-quote` `customer.refund === agency.refund`.
  - talepten açma (`requestId`) → talebe not düşer.
  - finans çıktısında satır adı "Özel iş".
- [ ] **Step 2: Çalıştır** → FAIL.
- [ ] **Step 3: `server/custom-job.mjs` + store kurulumu.**
- [ ] **Step 4: Workflow'da `isService` genellemesi** — `kind === "transfer"` ayrımları üç gruba ayrılır: (a) _seferi olmayan kayıt_ (parse, list, koltuk/yolcu engelleri) → `isService(r)`; (b) _online transfere özgü_ (transfer metinleri, `TRANSFER_LEGAL_VERSION`, transfer İngilizcesi, "tam ödemelidir") → `kind === "transfer"` kalır; (c) _özel işe özgü_ → `kind === "custom"` dalı `customJobDetailLines` ile. Hangi gruba girdiği her yerde açık olmalı.
- [ ] **Step 5: Uçlar, finans, iptal önerileri.**
- [ ] **Step 6: Çalıştır** — `node --test tests/ozel-is.test.mjs tests/online-transfer.test.mjs tests/finance.test.mjs tests/odeme-baglantisi.test.mjs` → PASS.
- [ ] **Step 7: Commit** — `"Panelden özel iş kaydı (özel transfer, kiralık araç)"`

---

### Task 5: Ödeme sayfası onay kutusu — özel iş

**Files:**

- Modify: `server/custom-job.mjs` — `CUSTOM_LEGAL_VERSION = "custom-2026-12-08"`, `customDocuments(r) => { kind: "custom", version, summary: string[], cancellation: string[] }`, `CUSTOM_CANCELLATION` (sabit dizi, tek cümle).
- Modify: `server/payments.mjs` — `session()` (~560): özel işte `documents = open ? customDocuments(r) : null`; `summary.kind` `"custom"`; `consent()` (~636) özel işte `version: CUSTOM_LEGAL_VERSION`, `service_contract` alanı yazılmaz; `card()` onaysız hata mesajı özel işte `"Ödemeden önce hizmet özeti ve iptal koşulu onay kutusunu işaretleyin."`.
- Modify: `src/components/LegalConsents.tsx` (`PaymentTerms` ve onay kutusu metni), `src/pages/Payment.tsx` (özet `kind === "custom"`: koltuk yok, "Alınış").
- Modify: `src/lib/types.ts` / ödeme oturumu tipi — `documents.kind?: "custom"`, `summary?: string[]`.
- Modify: `src/lib/en/*` — yeni metinlerin İngilizcesi.
- Test: `tests/ozel-is.test.mjs`

**Interfaces:** Consumes Task 4 (`customJobTitle`, `customJobDetailLines`).

Sabit metin (spec 4; PR açıklamasında kullanıcıya aynen gösterilir):

```js
export const CUSTOM_CANCELLATION = [
  "Bu özel hizmetin iptal ve iadesi acenteyle birlikte belirlenir; iptal talebinizi Rezervasyonum sayfasından, telefonla veya e-postayla iletebilirsiniz.",
];
// Onay kutusu etiketi:
// "Hizmet özetini ve iptal koşulunu okudum, onaylıyorum. Kişisel verilerimin işlenmesine ilişkin aydınlatma metnini okudum."
```

`summary` satırları: tür + başlık, tarih-saat (–bitiş), `Alınış → Varış`, `{pax} kişi · {araç}`, `Toplam: X TL`, `Bu ödeme: Y TL`.

- [ ] **Step 1: Failing test** — özel iş için ödeme bağlantısı oturumu: `documents.kind === "custom"`, `documents.cancellation` = `CUSTOM_CANCELLATION`, `summary` içinde `"Toplam: 3.500,00 TL"`; onaysız kart adımı 409 ve yeni mesaj; onaydan sonra test sağlayıcısıyla ödeme → kayıt onaylanır, `consents.version === "custom-2026-12-08"`. Tur ödeme oturumu değişmez (mevcut `payments.test.mjs`).
- [ ] **Step 2: Çalıştır** → FAIL.
- [ ] **Step 3: Sunucu dalları.**
- [ ] **Step 4: Arayüz** — özel işte `/bilgilendirme` bağlantısı gösterilmez; özet + iptal cümlesi kutunun üstünde açık metin; KVKK bağlantısı mevcut haliyle.
- [ ] **Step 5: Çalıştır** — `node --test tests/ozel-is.test.mjs tests/payments.test.mjs` + `npm run typecheck` → PASS.
- [ ] **Step 6: Commit** — `"Özel işte ödeme onayı: hizmet özeti ve iptal koşulu"`

---

### Task 6: Müşterinin gördüğü — bilet, e-posta, PDF, Rezervasyonum

**Files:**

- Modify: `server/workflow.mjs` `notify` (~158–196) ve `agencyAlert` — tur gövdesine ekstra satırları (`extrasOf(r).map(extraLine)`) "Ek hizmetler:" başlığıyla; bilet nesnesine `extras: string[]`, özel işte `kind: "custom"` + `english`.
- Modify: `server/mail-template.mjs` (~77, 83, 148–152, 180–184) — `kind === "custom"` transfer gibi "Alınış", koltuk yok; `extras` varsa "Ek hizmetler" bölümü (HTML ve düz metin).
- Modify: `server/mail-pdf.mjs` — bilet PDF'inde aynı bölüm (dosyada bilet alanlarının işlendiği yer).
- Modify: `src/components/ReservationTicket.tsx`, `src/components/TransferTicket.tsx` (ya da `kind === "custom"` için TransferTicket'ı genelle) — özel iş ayrıntısı; tur biletinde "Ek hizmetler" listesi, `(iptalde iade edilmez)` ibaresi sunucudaki satırdan.
- Modify: `server/payments.mjs` `session()` `summary` — `extras: string[]` (`extraLine` satırları); `src/pages/Payment.tsx` özetinde "Ek hizmetler" listesi (tutarın neden sözleşmedekinden farklı olduğunu açıklar; donuk `contract_text` aynen kalır).
- Modify: `server/advanced-api.mjs` `receipt` — müşteri yanıtına `extras` (yalnız `type,label,amount,nonRefundable,date`; `created_by` çıkarılır) ve özel işte `custom_job`.
- Modify: `src/lib/types.ts` — `Reservation.kind?: "transfer" | "custom"`, `extras?`, `extras_amount?`, `custom_job?`.
- Modify: Rezervasyonum iptal penceresi — `agency_decides` ise tutar yerine `"İade tutarı acenteyle birlikte belirlenir."`
- Test: `tests/mail-template.test.mjs`, `tests/ekstra-kalem.test.mjs`, `tests/ozel-is.test.mjs`

- [ ] **Step 1: Failing testler** — mail şablonu: `extras` verilen bilet HTML'i "Ek hizmetler" ve `"(iptalde iade edilmez)"` içerir; `kind: "custom"` biletinde "Alınış" var, "Koltuk" yok. Onay e-postası (ekstralı tur) gövdesinde ekstra satırı; özel iş onay e-postasında `customJobDetailLines` ve `lang: "en"` kaydında İngilizce bölüm. Müşteri yanıtında `extras[0].created_by` yok. Ekstralı tur kaydının ödeme bağlantısı oturumunda `summary.extras[0]` `"Konaklama — "` ile başlar ve `documents.contract` onaydaki donuk metinle aynıdır.
- [ ] **Step 2: Çalıştır** → FAIL.
- [ ] **Step 3: Sunucu metinleri.**
- [ ] **Step 4: Bilet ve Rezervasyonum arayüzü.**
- [ ] **Step 5: Çalıştır** — ilgili testler + `npm run typecheck` → PASS.
- [ ] **Step 6: Commit** — `"Bilet, e-posta ve PDF'te ek hizmetler ve özel iş"`

---

### Task 7: Panel ekranları

**Files:**

- Create: `src/components/admin/CustomJobDialog.tsx` — açma ve düzenleme (aynı form; `job?: Reservation` verilirse düzenleme). Alanlar spec 1'deki sırayla; fiyat TL girilir, kuruşa çevrilir; ödeme şekli üç seçenek; isteğe bağlı tahsilat + "hemen onayla" (`NewReservation` deseni, kapora altı uyarısı dahil).
- Create: `src/components/admin/ExtrasDialog.tsx` — kalem listesi + ekle/düzenle/sil; tür, açıklama, tutar, "iade edilmez", tarih, "müşteriye e-posta gönder" (varsayılan açık); silme/indirmede aşan tahsilat varsa iade alanları (`RemovePassengersDialog` iade bölümü deseni; kart yalnız sahipte).
- Modify: `src/components/OperationsDesk.tsx` — "Yeni özel iş" düğmesi (Yeni rezervasyon'un yanında); filtre `["flag:custom", "Özel iş"]`; `serviceName` özel işte `r.tourName`; liste ve CSV satırı (`isService`-benzeri `r.kind === "transfer" || r.kind === "custom"`); detayda özel iş özeti ve "Düzenle"; tur kaydında "Ek hizmetler" bölümü + "Ekstra ekle" (yalnız `activeBooking && !r.kind`); yolcu ekle/çıkar düğmeleri özel işte gizli; denetim etiketleri `extra_added: "Ekstra eklendi"`, `extra_updated: "Ekstra güncellendi"`, `extra_removed: "Ekstra silindi"`, `custom_job_updated: "Özel iş güncellendi"`.
- Modify: `src/components/admin/RequestManager.tsx` — `vehicle` (ve `private-tour`, `message`) talep detayında "Özel iş oluştur" → `CustomJobDialog` müşteri bilgisi, tarih ve not dolu, `requestId` ile.
- Modify: `src/components/admin/MonthReport.tsx` / `FinancePanel.tsx` yalnız gerekiyorsa ("Özel iş" adı sunucudan gelir).

- [ ] **Step 1: Bileşenleri yaz.**
- [ ] **Step 2: `npm run typecheck` ve `npm run build`** → hatasız.
- [ ] **Step 3: Tarayıcıda doğrula** (`.claude/launch.json` dev sunucusu, bellek içi/demo veri): özel iş aç → listede "Özel iş" filtresinde; düzenle; ödeme bağlantısı kopyala → ödeme sayfasında özet + iptal cümlesi + onay kutusu; tur kaydına "iade edilmez" konaklama ekle → toplam/bakiye güncel, bilette "Ek hizmetler"; sil → iade önerisi. Ekran görüntüsü al.
- [ ] **Step 4: Commit** — `"Panel: özel iş ve ekstra kalem ekranları"`

---

### Task 8: Son kontrol ve PR

- [ ] **Step 1:** `npm test`, `npm run typecheck`, `npm run format:check` → hepsi geçer.
- [ ] **Step 2:** `git push -u origin feature/ozel-is`; PR açıklamasına: özet, kullanıcı kararları, kurucu kararları (düşme zamanı, sözleşme donuk, operasyon yetkisi), **özel iş ödeme onay metninin ve "(iptalde iade edilmez)" ibaresinin tam hâli — kullanıcı onayı bekliyor**, ekran görüntüleri. scs'ye push birleşmeden sonra (kullanıcı birleştirince).
