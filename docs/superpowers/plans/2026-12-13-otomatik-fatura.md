# Otomatik fatura (NES e-Arşiv / e-Fatura): uygulama planı

> **Ajanlar için:** Bu planı adım adım uygulamak için ZORUNLU alt beceri: superpowers:subagent-driven-development ya da superpowers:executing-plans. Adımlar `- [ ]` onay kutusuyla izlenir.

**Amaç:** Tam ödenen rezervasyonun faturası NES API ile otomatik kesilir: bireysele e-Arşiv, şirkete mükellefiyetine göre e-Fatura ya da e-Arşiv. Kesimden sonraki tutar değişikliği ve faturasız kalan tahsilat panelde uyarı olarak görünür.

**Mimari:**
- Saf modüller: kalem/KDV hesabı (`invoice-amounts.mjs`), UBL-TR XML (`invoice-ubl.mjs`), NES istemcisi (`nes.mjs`).
- Durum makinesi (`invoicing.mjs`). `invoices` koleksiyonundaki kayıt aynı zamanda kuyruktur.
- `workflow` her toplam/ödeme/durum değişikliğinden sonra, commit tamamlanınca `invoicing.consider(reference)` çağırır. Ayrı bir zamanlayıcı işleri NES'e gönderir.
- Peynisar'daki (`/Users/yck/peynisar`) canlıda çalışan TypeScript kodu `.mjs`'e uyarlanır.

**Teknoloji:** Node ≥22 ESM, Express, MongoDB (testte mongodb-memory-server), zod, React + Vite + TypeScript. `node --test`. Yeni npm bağımlılığı yok.

**Spec:** `docs/superpowers/specs/2026-12-13-otomatik-fatura-design.md`. Her görevden önce ilgili bölümünü okuyun.

## Genel kısıtlar

- Çalışma yeri `/Users/yck/rota-kars-fatura`, dal `feature/e-arsiv-fatura`. Push ve merge yok.
- Tutarlar kuruş cinsinden tam sayıdır. `PayableAmount === r.total` her zaman sağlanır; sağlanmıyorsa belge gönderilmez.
- KDV oranı yalnız 0, 1, 10 ya da 20 olabilir. 0 oranlı kalemde `exemption_code` ve `exemption_reason` zorunludur.
- KDV ayar anahtarları: `tour_domestic`, `tour_abroad`, `transfer`, `accommodation`, `vehicle_rental`, `other`, `cancellation_fee`.
- `invoices` kaydının `_id` değeri `${env}:${reservationId}`, `env` değeri `test` ya da `production` olur. Ayrıca `(reservation_id, env)` üzerinde benzersiz indeks bulunur.
- Durumlar: `queued`, `sending`, `dry`, `draft`, `issued`, `manual`, `failed`, `manual_issued`, `pre_launch`.
- Ortam değişkenleri:
  - `NES_API_KEY`: yoksa kuru çalışma.
  - `NES_ENV`: `test` ya da `production`, varsayılan `test`. Başka bir değer verilirse açılışta `NES_ENV must be test or production.` hatası fırlatılır.
- Direkt mod yalnız `production` ortamında kaydedilebilir. Test ortamında yükleme her zaman taslak olarak yapılır.
- `SourceApp` = `RotaKars`, `SourceAppRecordId` = rezervasyon referansı.
- NES anahtarı hiçbir yanıta, loga ya da hata mesajına girmez; mesajlar `scrub()` ile temizlenir.
- Fatura işi tahsilatı asla bozmaz. Kancalar `db.afterCommit` içinde çalışır; hatalar yakalanıp `{"level":"error","job":"invoicing",...}` biçiminde loglanır.
- Panel metinleri Türkçedir. Müşteriye görünen metinler `t()` ile yazılır, İngilizceleri `src/lib/en/booking.ts` içine eklenir.
- Commit mesajları Türkçe yazılır ve şu satırla biter: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Tek dosya testi: `node --test --test-timeout=60000 tests/<dosya>.test.mjs`. Tam doğrulama: `npm test && npm run typecheck && npm run format:check`.

## İnceleme odağı

1. Panelde tam ödemeyle açılan rezervasyon (`adminReserve` transaction'ı içinde `payment`) commit'ten sonra tek bir kez kuyruğa girmeli (Görev 5).
2. NES yüklemeyi yapmış ama yanıt kaybolmuş olabilir (zaman aşımı). Yeniden denemede belge `find(uuid)` ile bulunup sahiplenilmeli; ikinci yükleme yapılmamalı (Görev 6).
3. Şirket vergi numarası boşluk ya da tireyle yazılabilir, ya da 11 haneli şahıs şirketi numarası olabilir: numara temizlenip doğru şemayla yazılmalı. Mükellef sorgusu hata verirse kayıt `manual` olmalı; e-Arşiv asla kesilmemeli (Görev 1, Görev 6).
4. Kuyruğa girdikten sonra, işlenmeden önce toplam artarsa ve rezervasyon artık tam ödenmiş sayılmazsa kayıt silinip beklemeye dönmeli; eski tutarla fatura kesilmemeli (Görev 6).
5. Elle indirim toplamı 0'a indirirse fatura kesilmemeli, uyarı da çıkmamalı (Görev 5).

---

### Görev 1: Fatura bilgisi şeması ve VKN doğrulaması

**Dosyalar:**
- Oluştur: `server/invoice-info.mjs`, `src/lib/vkn.ts`
- Test: `tests/invoice-info.test.mjs`

**Arayüzler:**
- Kullanır: `tcknValid` (`server/passenger-id.mjs`), `pii.seal`, `pii.open` (`server/pii.mjs`)
- Üretir:
  - `vknValid(value: string): boolean`: hem sunucuda hem `src/lib/vkn.ts` içinde.
  - `invoiceInfoSchema(): ZodSchema`: tembel kurulur. `{ type: "individual" }` ya da `{ type: "company", title, taxNo, taxOffice, address, district, city }` kabul eder ve `.strict()` olur.
  - `sealInvoiceInfo(info, pii): string | null`: bireyselde `null` döner.
  - `openInvoiceInfo(stored, pii): InvoiceInfo`: `null` gelirse `{ type: "individual" }` döner.

- [ ] **Adım 1: Başarısız testleri yazın**

```js
test("vknValid gerçek VKN'yi kabul eder, tek hanesi bozulanı reddeder", () => {
  assert.equal(vknValid("7351872966"), true);
  assert.equal(vknValid("7351872967"), false);
  assert.equal(vknValid("735187296"), false);
});
test("şirket vergi no boşluk ve tire temizlenir; 10 hane VKN, 11 hane TCKN olur", () => {
  const p = invoiceInfoSchema().parse({ type: "company", title: "Örnek Ltd", taxNo: "735 187-2966",
    taxOffice: "Kars", address: "Faikbey Cd. 1", district: "Merkez", city: "Kars" });
  assert.equal(p.taxNo, "7351872966");
  assert.throws(() => invoiceInfoSchema().parse({ ...p, taxNo: "7351872967" }));
  assert.throws(() => invoiceInfoSchema().parse({ type: "company", title: "X" }));
});
test("bireysel ek alan kabul etmez", () => {
  assert.throws(() => invoiceInfoSchema().parse({ type: "individual", taxNo: "1" }));
});
test("seal/open gidiş-dönüş; bireysel null saklanır", () => { /* gerçek piiCipher(env) ile */ });
test("src/lib/vkn.ts sunucuyla aynı sonucu verir", () => { /* import from "../src/lib/vkn.ts" */ });
```

- [ ] **Adım 2:** `node --test --test-timeout=60000 tests/invoice-info.test.mjs` komutunu çalıştırın. Beklenen sonuç: modül bulunamadığı için FAIL.
- [ ] **Adım 3: Kodu yazın.**
  - VKN algoritması (GİB):
    ```js
    for (let i = 0; i < 9; i++) {
      const t = (d[i] + (9 - i)) % 10;
      let x = (t * 2 ** (9 - i)) % 9;
      if (t !== 0 && x === 0) x = 9;
      sum += x;
    }
    // geçerli: (10 - (sum % 10)) % 10 === d[9]
    ```
  - Şirket alanları: `title` 2-200, `taxOffice` 2-80, `address` 5-300, `district` 2-80, `city` 2-80 karakter; hepsi kırpılır.
  - Saklama: nesne `JSON.stringify` edilir, sonra `pii.seal` uygulanır.
- [ ] **Adım 4:** Aynı komut. Beklenen: PASS.
- [ ] **Adım 5:** Commit: "Fatura bilgisi şeması ve VKN doğrulaması".

### Görev 2: Kalemler ve KDV hesabı

**Dosyalar:**
- Oluştur: `server/invoice-amounts.mjs`. Peynisar'daki `src/e-archive-amounts.ts`'ten uyarlanır; 0f3333c düzeltmesi dahil.
- Test: `tests/invoice-amounts.test.mjs`

**Arayüzler:**
- Kullanır:
  - `extrasOf(r)` (`server/extras.mjs`), `manualDiscountOf(r)` (`server/discounts.mjs`)
  - rezervasyon alanları `kind`, `subtotal`, `discount_amount`, `transfer?.amount`, `cancellation_fee`, `total`, `custom_job.type`
- Üretir:
  - `VAT_KEYS`: Genel kısıtlardaki 7 anahtar.
  - `class AmountError extends Error { code }`: kodlar `vat_missing:<key>`, `invoice_total_mismatch`, `empty_invoice`, `vat_exemption_missing:<key>`.
  - `invoiceLines(r, { vat, abroad }): { lines: Line[], net, vat, payable, byRate }`
    - `Line = { name, category, rate, exemption: { code, reason } | null, gross, discount, net, vat }`
    - `vat` ayardaki `{ [key]: { rate, exemption_code, exemption_reason } }` nesnesidir.
    - `abroad` turun `isAbroad` sonucudur.

**Kalem kuralları (spec "Kalemler ve tutarlar"):**
- **Ana kalem tutarı:** `base = r.total + manualDiscountOf(r) − transfer − cancellation_fee − Σ ekstra`.
- **Ana kalemin kategorisi:**
  - tur: `tour_domestic` ya da `tour_abroad`, adı `Tur hizmeti`;
  - `kind: "transfer"`: `transfer`, adı `Transfer hizmeti`;
  - `kind: "custom"`: `custom_job.type` değerine göre; `private_transfer` → `transfer`, `vehicle_rental` → `vehicle_rental`, diğerleri → `other`. Adı işin başlığıdır.
- **Diğer kalemler:**
  - transfer > 0 ise `Transfer hizmeti` (`transfer`);
  - her ekstra kendi etiketiyle: `private_transfer` → `transfer`, `accommodation` → `accommodation`, `other` → `other`;
  - `cancellation_fee` > 0 ise `İptal bedeli` (`cancellation_fee`).
- **Elle indirim** bütün kalemlere brüt tutarlarıyla orantılı dağıtılır: `Math.floor`, kalan kuruşlar sondan başa, pozitif kalan kalemlere bir kuruş eklenerek.
- **KDV:** satır başına `net = Math.round(gross * 100 / (100 + rate))`, `vat = gross − net`.
- **Hatalar:** `base < 0` ya da toplamlar uyuşmazsa `invoice_total_mismatch`.

- [ ] **Adım 1: Başarısız testleri yazın**

```js
const VAT = { tour_domestic: v(20), tour_abroad: v(0, "301", "Yurt dışı hizmet"), transfer: v(20),
  accommodation: v(10), vehicle_rental: v(20), other: v(20), cancellation_fee: v(20) };
test("tur + transfer + konaklama + %10 elle indirim", () => {
  const r = { subtotal: 400000, discount_amount: 40000, transfer: { amount: 60000 },
    extras: [{ type: "accommodation", label: "Otel", amount: 100000 }],
    manual_discount_amount: 52000, total: 468000 };
  const x = invoiceLines(r, { vat: VAT, abroad: false });
  assert.deepEqual(x.lines.map((l) => [l.category, l.gross - l.discount, l.net, l.vat]), [
    ["tour_domestic", 324000, 270000, 54000], ["transfer", 54000, 45000, 9000],
    ["accommodation", 90000, 81818, 8182]]);
  assert.equal(x.payable, 468000);
});
test("indirim kalanı son kalemi eksiye düşürmez (3 kalem, 1 kuruşluk kalem)", ...);
test("boş KDV oranı vat_missing:<key> fırlatır", ...);
test("0 oranlı kalemde istisna kodu yoksa vat_exemption_missing", ...);
test("yurt dışı tur tour_abroad, özel iş vehicle_rental kategorisi alır", ...);
test("toplamı 0 olan rezervasyon empty_invoice fırlatır", ...);
```

- [ ] **Adım 2:** Çalıştırın. Beklenen: FAIL.
- [ ] **Adım 3:** `invoiceLines` fonksiyonunu yukarıdaki kurallarla yazın.
- [ ] **Adım 4:** Çalıştırın. Beklenen: PASS.
- [ ] **Adım 5:** Commit: "Fatura kalemleri ve KDV hesabı".

### Görev 3: UBL-TR XML üretici (e-Arşiv ve e-Fatura)

**Dosyalar:**
- Oluştur: `server/invoice-ubl.mjs`. Peynisar'daki `src/e-archive-ubl.ts`'ten uyarlanır.
- Test: `tests/invoice-ubl.test.mjs`

**Arayüzler:**
- Kullanır: Görev 2'deki `Line` ve toplamlar.
- Üretir:
  - `invoiceUuid(reservationId, env): string`: `rota-kars-invoice:${env}:${reservationId}` metninin sha256 özetinden, Peynisar'daki gibi v5 biçimli.
  - `buildInvoiceUbl(input): string`. `input` alanları:
    - `profile: "EARSIVFATURA" | "TEMELFATURA"`, `uuid`, `issueDate: Date`, `reference`
    - `seller { id, scheme, name, taxOffice, address: { line, district, city }, email, phone, website }`
    - `buyer { type: "individual" | "company", name, taxNumber?, taxOffice?, address, email }`
    - `amounts`: `invoiceLines` çıktısı
    - `online: { website, paymentMethod, paymentDate } | null`
  - `DEFAULT_BUYER_ADDRESS = { line: "-", district: "Merkez", city: "Kars" }`: bireysel alıcıda kullanılır. Muhasebeci teyidi bekleniyor (spec "Açık bilgiler"); yalnız bu sabit değişir.
  - `class UblError extends Error { code }`: Peynisar'daki kodlar.

**Peynisar'dan farklar:**
- `rate === 0` reddedilmez. `TaxCategory` içine `TaxExemptionReasonCode` ve `TaxExemptionReason` yazılır.
- `TEMELFATURA` için:
  - e-Arşive özel `AdditionalDocumentReference`'lar (`EXT_SEND_METHOD`, `EXT_IS_ONLINE_SALE`, `EXT_ONLINE_STORE_URL`, `EXT_PAYMENT_METHOD`, `EXT_PAYMENT_DATE`) yazılmaz;
  - alıcıda VKN/TCKN zorunludur.
- Kargo, `Delivery`/`Despatch` ve taşıyıcı alanları yoktur.
- `online === null` ise internet satışı referansları yazılmaz.
- Değişmeyenler: `ProfileID`, `InvoiceTypeCode` `SATIS`, TRY, `C62`, İstanbul saat dilimi, boş `cbc:ID` (NES numara verir), `esc()` ve Peynisar'daki eleman sırası.

- [ ] **Adım 1: Başarısız testleri yazın**
  - `invoiceUuid aynı girdiyle aynı, env değişince farklı ve uuid biçimli`
  - `bireysel e-Arşiv: 11111111111, varsayılan adres, EXT_IS_ONLINE_SALE online iken var, null iken yok`
  - `şirket 10 hane VKN PartyName + TaxScheme, 11 hane TCKN Person`
  - `TEMELFATURA ProfileID'si, EXT_* referansları yok`
  - `0 oranlı kalem TaxExemptionReasonCode yazar`
  - `ad ve adreste & < > kaçışlanır`
  - `PayableAmount amounts.payable ile aynı (TL biçimi 4680.00)`
- [ ] **Adım 2:** Çalıştırın. Beklenen: FAIL.
- [ ] **Adım 3:** `buildInvoiceUbl` ve `invoiceUuid` fonksiyonlarını yazın.
- [ ] **Adım 4:** Çalıştırın. Beklenen: PASS.
- [ ] **Adım 5:** Commit: "UBL-TR fatura XML üretici".

### Görev 4: NES istemcisi

**Dosyalar:**
- Oluştur: `server/nes.mjs`. Peynisar'daki `src/nes.ts` ve `src/config.ts` (NES kısmı) ile 7021774 ve 154693a düzeltmelerinden uyarlanır.
- Test: `tests/nes.test.mjs`

**Arayüzler:**
- Üretir:
  - `nesConfig(env): { apiKey, baseUrl, env } | null`
  - `class NesError extends Error { status, code, permanent }`
  - `createNesClient(config, send = fetch)`, şu metotlarla:
    - `upload(xml, { docType: "earsiv" | "efatura", recordId, direct, receiverAlias? }): Promise<{ uuid, number }>`
    - `find(uuid, docType): Promise<{ state, number, payable, reason? }>`: `state` değeri `issued`, `pending`, `rejected`, `draft`, `canceled` ya da `missing`.
    - `pdf(uuid, docType): Promise<Buffer>`
    - `eInvoiceAlias(taxNo): Promise<string | null>`: 404 gelirse `null`, 2xx gelirse ilk posta kutusu etiketi, diğer durumlarda `NesError`.
    - `identity(): Promise<{ id, scheme }>`, `credits(): Promise<{ defined, used }>`
    - `sendEmail(uuid, emails: string[]): Promise<void>`: `POST /earchive/v1/invoices/email/send`, gövde `{ uuids: [uuid], emailAdresses: emails }` (alan adı NES'teki yazımıyla).
  - `scrub(text, apiKey): string`

- [ ] **Adım 1: e-Fatura uçlarını sabitleyin.**
  - `https://api.nes.com.tr/einvoice/v1.swagger.taged.json` dosyasını okuyun. Şu uçların gerçek yollarını ve alan adlarını bulun:
    - e-Fatura yükleme; beklenen yol `/einvoice/v1/uploads/document`, alıcı etiketi alanıyla birlikte;
    - giden fatura arama ve durum; beklenen yol `/einvoice/v1/outgoing/invoices?uuid=`;
    - PDF;
    - `users/{id}/Pk` yanıtındaki etiket alanı.
  - Bulduklarınızı `nes.mjs` başında `PATHS = { earsiv: {...}, efatura: {...} }` sabitine yazın.
  - Spec beklenenden farklıysa spec'teki yol geçerlidir.
- [ ] **Adım 2: Başarısız testleri yazın.** Sahte `send` kullanın; Peynisar'daki `client(handler)` ve `json(status, body)` düzeni.
  - `bearer ve multipart alanları: File, IsDirectSend, SourceApp=RotaKars, SourceAppRecordId`
  - `efatura yüklemesi efatura yoluna ve alıcı etiketiyle gider`
  - `408/409/429/5xx geçici; 400/401/403/404/422 kalıcı`
  - `find yalnız {data: []} için missing der; bozuk yanıt ve uyuşmayan id geçici bad_response`
  - `find isCanceled'i her şeyin önünde canceled sayar; Signed issued, Error rejected`
  - `eInvoiceAlias 404'te null, 200'de etiket`
  - `sendEmail uuids ve emailAdresses gövdesiyle POST eder`
  - `ağ hatası status 0 geçici; hata mesajlarında anahtar geçmez`
  - `nesConfig: anahtar yoksa null, NES_ENV=prod hata, varsayılan test`
- [ ] **Adım 3:** Çalıştırın. Beklenen: FAIL.
- [ ] **Adım 4:** İstemciyi yazın. Zaman aşımı `AbortSignal.timeout(20000)`.
- [ ] **Adım 5:** Çalıştırın. Beklenen: PASS.
- [ ] **Adım 6:** Commit: "NES istemcisi (e-Arşiv ve e-Fatura)".

### Görev 5: Fatura kaydı, ayarlar ve tetik (NES'siz)

**Dosyalar:**
- Oluştur: `server/invoicing.mjs`
- Değiştir:
  - `server/workflow.mjs`: kanca.
  - `server/custom-job.mjs`: `update` sonrası kanca.
  - `server/store.mjs`: bağlama ve `nesFetch` seçeneği.
- Test: `tests/invoicing.test.mjs`. Store düzeyinde, `openStore(":memory:", { clock })` ile.

**Arayüzler:**
- Kullanır:
  - `invoiceLines` (Görev 2);
  - `workflow.get(reference)`;
  - `notifications.notifyAgency({ subject, body, actionUrl, kind, dedupeKey, pushUrl })`;
  - `integration_settings` düzeni (`server/transfer-booking.mjs` 234-238 ve 296-303);
  - `isAbroad` (`server/legal.mjs`);
  - tur kataloğu ve kopyalanmış turlar (`content`).
- Üretir:
  - `createInvoicing(db, { clock, tx, env, pii, notifications, workflow, content, nesFetch })`, şu metotlarla:
    - `settings(): Promise<Settings>`, `saveSettings(input, actor): Promise<Settings>`
    - `consider(reference): Promise<void>`
    - `invoiceKey(r): string`, değeri `` `${r.total}:${r.status === "cancelled"}` ``
    - `recordFor(reservationId): Promise<InvoiceRecord | null>`: geçerli env'de.
  - `workflow.useInvoicing(fn)` ve `workflow.touched(reference)`. `touched` çağrısı `db.afterCommit(() => fn(reference))` yapar ve hatayı yakalayıp loglar.
  - `store.invoicing`.
- `Settings` = `{ mode: "off" | "draft" | "direct", startsAt: { test: number | null, production: number | null }, vat: { [key]: { rate: number | null, exemption_code: string, exemption_reason: string } } }`.
- `InvoiceRecord` alanları:
  - kimlik: `_id`, `reservation_id`, `reference`, `env`, `uuid`
  - durum: `status`, `doc_type`, `mode`, `number`, `signed`
  - içerik: `billed_total`, `billed_key`, `lines`, `buyer`
  - kuyruk: `attempts`, `first_at`, `next_attempt_at`, `lease_until`, `last_error`
  - zaman ve not: `issued_at`, `paid_at`, `created_at`, `correction`, `note`

**Kurallar (spec "Ne zaman kuyruğa girer", "Açılış işaretlemesi", "Faturadan sonra tutar değişirse", "Tam ödenmeden kapanan rezervasyondaki tahsilat"):**
- **`saveSettings`:**
  - mod off'tan açığa geçerken `startsAt[env]` boşsa: `startsAt[env] = clock()` yazılır ve açılış işaretlemesi yapılır. Tam ödenmiş, iptal edilmemiş her rezervasyon `pre_launch` kaydı alır; kaydın `billed_key` değeri `invoiceKey(r)` olur.
  - bir KDV oranı boşsa ya da 0 oranlı kalemin istisna kodu eksikse 409 döner;
  - `direct` modu `env !== "production"` iken 409 döner.
- **`consider(reference)`:**
  1. `startsAt[env]` yoksa ya da mod `off` ise hiçbir şey yapılmaz.
  2. Kayıt yok, rezervasyon uygun (spec'teki 6 koşul) ve "tam ödendi anı ≥ `startsAt[env]`" ise `insertIfAbsent` ile `queued` kaydı açılır.
     - Tam ödendi anı: toplamı karşılayan son `payment` kaydının `created_at` değeri; böyle bir kayıt yoksa `clock()`.
  3. Kayıt `issued`, `draft`, `manual_issued` ya da `pre_launch` ise ve `billed_key !== invoiceKey(r)` ise düzeltme uyarısı gider. `kind` `invoice_correction`, `dedupeKey` `` `invoice-correction:${ref}:${invoiceKey(r)}` ``.
  4. Kayıt yoksa, rezervasyon `cancelled` ya da `no_show` ise, `net_paid > 0` ise ve son defter kaydı ≥ `startsAt[env]` ise faturasız tahsilat uyarısı gider. `kind` `invoice_unbilled`, `dedupeKey` `` `invoice-unbilled:${ref}:${net_paid}` ``.
- **Kanca çağrılan yerler:**
  - `payment` (her iki `kind`), `addDiscount`, `removeDiscount`, `cancel`, `move`, `removePassengers`, `addPassengers`;
  - `writeExtra` (bir kez), `noShow`, `requestCancellation` (iptale düşürdüğünde);
  - `custom-job.mjs` `update`.

- [ ] **Adım 1: Başarısız testleri yazın**
  - `mod kapalıyken tam ödeme kayıt açmaz`
  - `ilk açılış startsAt yazar ve o an tam ödenmişleri pre_launch işaretler; ikinci açılış startsAt'ı değiştirmez`
  - `kapora sonra kalan ödeme: son ödemede tek queued kayıt`
  - `adminReserve tam tahsilatla açılan rezervasyon commit sonrası tek kayıt alır` (İnceleme odağı 1)
  - `elle indirim toplamı ödenmiş tutara indirince queued olur`
  - `toplamı 0'a inen rezervasyon kayıt da uyarı da üretmez` (İnceleme odağı 5)
  - `pre_launch rezervasyona ekstra eklenince düzeltme uyarısı gider, fatura kesilmez`
  - `kaporası alıkonarak iptal edilen rezervasyon faturasız tahsilat uyarısı üretir`
  - `direct modu test ortamında 409, boş KDV oranıyla açma 409`
  - `consider hatası ödeme kaydını bozmaz` (NES'siz; `invoicing.consider` içine fırlatan bir sahte koyun)
- [ ] **Adım 2:** Çalıştırın. Beklenen: FAIL.
- [ ] **Adım 3:** `createInvoicing` içindeki ayar ve tetik kısmını, `workflow.useInvoicing`/`touched` metotlarını ve store bağlamasını yazın.
  - Bağlama: store'da `workflow.useInvoicing((ref) => invoicing.consider(ref))`.
  - `invoices` için iki indeks: `{ reservation_id: 1, env: 1 }` (benzersiz) ve `{ status: 1, next_attempt_at: 1 }`.
- [ ] **Adım 4:** Bu dosyayı ve `npm test` ile ilgili mevcut testleri (`workflow`, `admin-booking`, `manuel-indirim`) çalıştırın. Beklenen: PASS.
- [ ] **Adım 5:** Commit: "Fatura kaydı, ayarlar ve tam ödeme tetiği".

### Görev 6: İşleyici: NES'e gönderim, yeniden deneme, taslak takibi

**Dosyalar:**
- Değiştir: `server/invoicing.mjs`, `server/index.mjs`
- Test: `tests/invoicing-process.test.mjs`. `openStore(..., { nesFetch })` seçeneğine sahte NES yönlendiricisi verilir (Peynisar `tests/e-archive-admin.test.ts` içindeki `stubNes` düzeni).

**Arayüzler:**
- Kullanır: Görev 2, 3, 4 ve 5.
- Üretir: `invoicing.processBatch(): Promise<{ processed: number }>`, `invoicing.pollOpenDocuments(): Promise<void>`, `invoicing.sweep(): Promise<void>`.

**Kurallar (spec "İşleyici" 1-11; Peynisar `e-archive.ts` `invoiceOrder`, `adopt`, `failure`, `settle`, `pollOpenDocuments`):**
- **Kiralama ve geri çekilme:** Kiralama 5 dk. Geri çekilme 1, 5, 15, 60 dk, sonra 60 dk. `first_at`'tan 24 saat geçince kayıt `failed` olur. Geçişte en çok 10 iş alınır. Geçici bir hata o geçişi bitirir.
- **İşleme sırası:**
  1. Rezervasyon artık uygun değilse (tam ödenmemiş ya da iptal) `queued` kaydı silinir (İnceleme odağı 4).
  2. Anahtar yoksa kalemler ve alıcı hesaplanır, XML üretilir (yalnız hata yakalamak için), kayıt `dry` olur.
  3. Şirket alıcıda `eInvoiceAlias` çağrılır:
     - etiket dönerse belge `efatura` olur;
     - `null` dönerse `earsiv` olur;
     - hata ya da üst üste 3 başarısız deneme olursa kayıt `manual` olur, mesaj `Mükellefiyet doğrulanamadı; NES Portal'dan elle kesin`.
  4. `invoiceLines` → hata varsa kayıt `failed` olur, mesaj kodun Türkçesi (`vat_missing` → `KDV oranı eksik: <kalem>`).
  5. `find(uuid, docType)` `missing` dışında bir durum dönerse belge sahiplenilir (`adopt`).
  6. `identity()` ile NES hesabının VKN'si `business.taxNo` ile karşılaştırılır. Farklıysa kayıt `failed` olur.
  7. Yükleme yapılır. `direct = mode === "direct" && env === "production"`. Kalıcı hata alınırsa bir kez daha `find(uuid)` denenir: belge varsa sahiplenilir, yoksa kayıt `failed` olur.
  8. Başarılı yüklemede `number`, `issued_at`, `billed_total = r.total` ve `billed_key = invoiceKey(r)` yazılır. Belge e-Arşivse ve rezervasyonda e-posta varsa NES e-posta ucu çağrılır.
- **Fatura tarihi:** yükleme anındaki `clock()`.
- **Satıcı:** `server/catalog.mjs` içindeki `business` ile panelden değiştirilmiş iletişim alanları (`content`, `BUSINESS_FIELDS`). Değerler: unvan `legalName`, `taxNo`, `taxOffice`, adres, telefon, e-posta, site `PUBLIC_BASE_URL`.
- **Yurt dışı turu:** `abroad = isAbroad(tur)`. Tur, `r.tourId` ile katalogdan ya da kopyalanmış turlardan (`content`) bulunur.
- **İnternet satışı alanları:** yalnız `!r.created_by && r.kind !== "custom"` olan (siteden açılmış) rezervasyonda `online` doldurulur.
  - Ödeme şekli son `payment` kaydının yöntemine göre seçilir: `online:*` ve `pos` → `KREDIKARTI/BANKAKARTI`, `bank_transfer` → `EFT/HAVALE`, `cash` → `DIGER`.
- **`failed` ve `manual`:** `notifyAgency` ile bildirim gider. `kind` `invoice_problem`, `dedupeKey` `` `invoice:${ref}:${status}:${attempts}` ``.
- **`pollOpenDocuments`:**
  - 10 dakikada bir, geçişte en çok 20 kayıt, yalnız geçerli env;
  - `draft` kayıtlar ile numarası boş ya da imzasız (`signed: false`) `issued` kayıtlar yoklanır;
  - `rejected`, `canceled` ya da `missing` dönerse kayıt `manual` olur;
  - 7 gün imzasız kalırsa kayıt `manual` olur;
  - hiçbir durumda yeniden yükleme yapılmaz.
- **`sweep`:** Saatte bir `startsAt` sonrası `net_paid >= total` olan ve kaydı olmayan rezervasyonlar için `consider` çağrılır.
- **`index.mjs`:** `jobs` döngüsünden ayrı, kendi meşgul bayrağı olan 30 sn'lik `invoicingJobs` aralığı eklenir. İçinde `processBatch` ve `pollOpenDocuments` çalışır; `sweep` kendi zamanlamasıyla çalışır.

- [ ] **Adım 1: Başarısız testleri yazın**
  - `anahtar yokken dry olur, NES çağrılmaz`
  - `bireysel e-Arşiv test ortamında taslak yüklenir ve draft olur`
  - `yükleme zaman aşımı sonra yeniden deneme belgeyi find ile sahiplenir, ikinci yükleme yok` (İnceleme odağı 2)
  - `mükellef şirket efatura yoluna etiketle gider; mükellef olmayan earsiv`
  - `mükellef sorgusu 500 üç kez: manual, hiçbir belge yüklenmez` (İnceleme odağı 3)
  - `422 doğrulama hatası failed ve NES mesajı last_error'da, anahtar yok`
  - `geçici hatalar 24 saat sonra failed`
  - `kuyruktayken toplam artınca kayıt silinir, eski tutarla belge gitmez` (İnceleme odağı 4)
  - `taslak NES'te gönderilince issued ve numara okunur; silinince manual`
  - `NES hesabı VKN'si farklıysa failed`
  - `siteden ödenen kartlı rezervasyonda EXT_PAYMENT_METHOD KREDIKARTI/BANKAKARTI; panel rezervasyonunda EXT_* yok`
- [ ] **Adım 2:** Çalıştırın. Beklenen: FAIL.
- [ ] **Adım 3:** İşleyiciyi yazın ve `index.mjs`'e ekleyin.
- [ ] **Adım 4:** Çalıştırın. Beklenen: PASS.
- [ ] **Adım 5:** Commit: "Fatura işleyicisi: NES'e gönderim, yeniden deneme, taslak takibi".

### Görev 7: Rezervasyona fatura bilgisinin girilmesi

**Dosyalar:**
- Değiştir:
  - `server/app.mjs`: `bookingSchema` alanına `invoiceInfo: invoiceInfoSchema().optional()` eklenir.
  - `server/store.mjs`: `reserve` parametresi, belge alanı ve `adminReserve` alan listesi (637-652).
  - `server/advanced-api.mjs`: admin rezervasyon şeması (345-372).
  - `server/transfer-api.mjs` ve `server/transfer-booking.mjs`: şema ve 349-381'deki belge.
  - `server/custom-job.mjs`: `fields()` ve `recordFields()`.
  - `server/workflow.mjs`: `parse()`, `invoice_info` alanını `openInvoiceInfo` ile açar.
- Test: `tests/invoice-info-booking.test.mjs` (HTTP, `tests/manuel-indirim.test.mjs` düzeni).

**Arayüzler:**
- Kullanır: Görev 1, Görev 5'teki `recordFor`.
- Üretir:
  - Rezervasyon belgesinde `invoice_info` (mühürlü metin). `parse()` sonucunda `invoice_info: InvoiceInfo`.
  - `POST /api/admin/reservations/:reference/invoice-info`, gövdesi `InvoiceInfo`. Fatura kaydı `draft`, `issued`, `manual_issued` ya da `pre_launch` ise 409 döner, mesajı `Fatura kesildi; bilgi değişikliği NES Portal'dan elle yapılır.`.

- [ ] **Adım 1: Başarısız testleri yazın**
  - `site rezervasyonu şirket bilgisiyle açılır, veritabanında şifreli, panelde açık okunur`
  - `invoiceInfo gönderilmezse bireysel`
  - `geçersiz VKN 400 ve alan adı`
  - `panel rezervasyonu, online transfer ve özel iş invoiceInfo saklar`
  - `fatura kesildikten sonra invoice-info 409`
- [ ] **Adım 2:** Çalıştırın. Beklenen: FAIL.
- [ ] **Adım 3:** Alanları ve uç noktayı ekleyin. Şifreli değer `sealInvoiceInfo` ile yazılır. Müşteriye dönen yanıtlarda (`customerReceipt`) `invoice_info` yalnız `type` ve `title` alanlarıyla döner.
- [ ] **Adım 4:** Çalıştırın. Beklenen: PASS. Ardından `npm test`.
- [ ] **Adım 5:** Commit: "Rezervasyonlarda şirket fatura bilgisi".

### Görev 8: Panel ve müşteri API'si

**Dosyalar:**
- Oluştur: `server/invoicing-api.mjs`. `attachInvoicingApi(app, { store, env, route, requireAdmin, requireMember })` imzası, `attachTransferApi` düzeninde.
- Değiştir:
  - `server/app.mjs`: bağlama; `GET /api/admin/integrations` yanıtına `invoicing: { configured, env, mode }`; `customerReceipt` içine `invoice`.
  - `server/advanced-api.mjs`: liste rotasında (317) `flag=invoice`.
  - `server/admin-auth.mjs`: `OWNER_ONLY` listesine `[/^(POST)$/, /^\/api\/admin\/invoicing$/]`.
  - `server/invoicing.mjs`: aşağıdaki metotlar.
- Test: `tests/invoicing-api.test.mjs`

**Arayüzler:**
- Üretir (`invoicing` metotları):
  - `cardFor(reference)`: `{ status, doc_type, env, number, billed_total, total, last_error, needs_correction, unbilled, draft_stale, lines, actions: string[] }`. `draft_stale` 3 günden eski taslakta `true` olur.
  - `retry(ref, actor)`, `queueNow(ref, actor)`, `markManualIssued(ref, { number, note }, actor)`, `markCorrected(ref, { note }, actor)`. `markCorrected`, `billed_key = invoiceKey(r)` ve `correction = { total, note, by, at }` yazar.
  - `problemIds(reservations): Promise<Set<string>>`: `failed`, `manual`, düzeltme gerekli, faturasız tahsilat ve eski taslak.
  - `pdf(ref, { customer }): Promise<Buffer>`. Müşteri yalnız `env === "production"`, durum `issued` ve `signed` iken alabilir; diğer durumlarda 404.
  - `customerSummary(r)`: `{ available: boolean, number: string | null }`.
  - `overview()`: `{ configured, env, mode, settings, identity: { scheme, last4 } | null, credits, sellerMatches, error }`. Hata eşlemesi Peynisar `admin.ts` 60-91'deki gibi.
- Rotalar:
  - `GET /api/admin/invoicing`: `overview()`.
  - `POST /api/admin/invoicing`: `saveSettings`, yalnız owner.
  - `GET /api/admin/reservations/:reference/invoice`: `cardFor`.
  - `POST /api/admin/reservations/:reference/invoice/{retry|queue|manual|corrected}`.
  - `GET /api/admin/reservations/:reference/invoice.pdf`
  - `POST /api/reservations/invoice.pdf`: gövde `{ reference, email }`, doğrulaması `store.lookup` ile aynı.
  - `POST /api/member/reservations/invoice.pdf`: gövde `{ reference }`, `requireMember` ve `lookupForMember`.
  - PDF yanıtı: `Cache-Control: private, no-store`, `attachment` ile `Fatura-<ref>.pdf`.

- [ ] **Adım 1: Başarısız testleri yazın**
  - `ayar kaydı yalnız owner; operations 403`
  - `fatura kartı durum ve aksiyonları döner; guide erişemez`
  - `manual numarası girilince manual_issued ve bir daha kuyruğa girmez`
  - `düzeltildi uyarıyı kaldırır; tutar yeniden değişince needs_correction döner`
  - `flag=invoice yalnız sorunlu rezervasyonları listeler`
  - `müşteri PDF'i test ortamında 404, canlıda doğru e-postayla akar, yanlış e-postayla 404`
  - `integrations yanıtında anahtar yokken configured false`
- [ ] **Adım 2:** Çalıştırın. Beklenen: FAIL.
- [ ] **Adım 3:** Rotaları ve metotları yazın.
- [ ] **Adım 4:** Çalıştırın. Beklenen: PASS. Ardından `npm test`.
- [ ] **Adım 5:** Commit: "Fatura panel ve müşteri API'si".

### Görev 9: Müşteri ve panel formlarında fatura alanları

**Dosyalar:**
- Oluştur: `src/components/InvoiceFields.tsx`
  - props: `{ value: InvoiceInfo, onChange(v), idPrefix }`
  - "Şirket adına fatura istiyorum" kutusu ve 6 alan. Metinler `t()` ile yazılır, VKN/TCKN istemcide `vknValid`/`tcknValid` ile denetlenir.
- Değiştir:
  - `src/lib/types.ts`: `InvoiceInfo` tipi ve `Reservation.invoice_info?`.
  - `src/pages/Booking.tsx`: telefon alanından sonra, ~1585. satır. Gövdeye `...(invoice.type === "company" ? { invoiceInfo: invoice } : {})`.
  - `src/components/TransferBooking.tsx`: notlardan sonra; `pay()` gövdesi.
  - `src/components/admin/NewReservation.tsx`: iletişim ızgarası 246-260; gövde 141-158.
  - `src/components/admin/CustomJobDialog.tsx`: `fields` 169-189 ve iletişim ızgarası 457-500.
  - `src/lib/en/booking.ts`: yeni metinlerin İngilizcesi.

- [ ] **Adım 1:** Bileşeni ve dört formu bağlayın.
- [ ] **Adım 2:** `npm run typecheck` ve `npm run build`. Beklenen: hatasız.
- [ ] **Adım 3:** Tarayıcıda (`.claude/launch.json` dev sunucusu) doğrulayın:
  - tur rezervasyon formunda kutu alanları açıyor;
  - geçersiz VKN alan altında hata gösteriyor;
  - İngilizce sayfada metinler İngilizce;
  - panelde yeni rezervasyon ve özel iş diyaloğunda alanlar var.
- [ ] **Adım 4:** Commit: "Formlara şirket fatura alanları".

### Görev 10: Panelde fatura kartı, filtre ve ayarlar

**Dosyalar:**
- Oluştur:
  - `src/components/admin/InvoiceCard.tsx`: `GET .../invoice` sonucunu gösterir.
    - Durum etiketleri spec "Arayüz" listesindeki Türkçe adlardır.
    - Aksiyon düğmeleri yalnız `actions` içindekilerdir.
    - "Faturası elle kesildi" numara ister, "Düzeltildi" not ister.
    - PDF bağlantısı ve "Fatura bilgisini düzenle" (`InvoiceFields` ile diyalog) vardır.
  - `src/components/admin/InvoicingSettings.tsx`:
    - mod seçimi ve 7 KDV satırı (oran; 0 seçilince istisna kodu ve açıklaması);
    - "NES bağlantısını test et";
    - anahtar yoksa `NES anahtarı sunucuda tanımlı değil (NES_API_KEY). Faturalar yalnız hazırlanır, gönderilmez.` notu.
    - Kuru çalışma notu `UetdsPanel.tsx` 143-148 düzenindedir.
- Değiştir:
  - `src/components/OperationsDesk.tsx`: `<DiscountList>`'ten (1691) sonra `<InvoiceCard reference={r.reference} onChange={reload} />`; `STATUS_FILTERS` içine `["flag:invoice", "Fatura sorunlu"]`.
  - `src/pages/Admin.tsx`: `Integrations` içine `<InvoicingSettings />` kartı.

- [ ] **Adım 1:** Bileşenleri yazın ve bağlayın.
- [ ] **Adım 2:** `npm run typecheck` ve `npm run build`. Beklenen: hatasız.
- [ ] **Adım 3:** Tarayıcıda doğrulayın:
  - anahtar yokken ayar kartı kuru çalışma notunu gösteriyor;
  - KDV oranları girilmeden mod açılamıyor;
  - mod Taslak'ta tam ödemeli bir rezervasyonun kartı "Kuru (anahtar yok)" gösteriyor;
  - "Fatura sorunlu" filtresi çalışıyor.
- [ ] **Adım 4:** Commit: "Panelde fatura kartı, filtre ve ayarlar".

### Görev 11: Müşteri sayfasında "Faturayı indir"

**Dosyalar:**
- Değiştir: `src/pages/OtherPages.tsx`.
  - `ReservationDocuments` (761-786) içinde, `reservation.invoice?.available` ise `t("Faturayı indir")` düğmesi görünür.
  - Düğme `POST /api/reservations/invoice.pdf` (üyede `/api/member/reservations/invoice.pdf`) çağırır, yanıtı blob olarak alır ve indirir.
  - Lookup state'teki e-posta kullanılır.
- Değiştir: `src/lib/types.ts` (`Reservation.invoice?`), `src/lib/en/booking.ts`.

- [ ] **Adım 1:** Düğmeyi ekleyin.
- [ ] **Adım 2:** `npm run typecheck` ve `npm run build`.
- [ ] **Adım 3:** Tarayıcıda doğrulayın: test ortamında düğme görünmüyor, `available` true dönen bir kayıtta görünüyor ve PDF iniyor. Sahte NES ile dev sunucusunda denenir.
- [ ] **Adım 4:** Commit: "Müşteri sayfasında fatura indirme".

### Görev 12: Yasal metinler ve belgeler

**Dosyalar:**
- Değiştir:
  - `server/legal.mjs`, 248 ve 497. satırlar. Yeni cümle: "Fatura, ödeme tamamlandığında rezervasyon sahibi adına ya da talep edilmişse belirtilen şirket adına elektronik olarak düzenlenir." Varsa İngilizce karşılığı da güncellenir.
  - `src/pages/OtherPages.tsx` KVKK aydınlatma metni (944 ve 1068 çevresi): fatura kayıtlarına "şirket adına fatura istenmişse unvan, vergi numarası, vergi dairesi ve fatura adresi" eklenir.
  - `.env.example`: U-ETDS bölümünden (136-146) sonra NES bölümü; `NES_API_KEY=` ve `NES_ENV=test`, açıklamalarıyla.
  - `docs/RAILWAY-AND-OPERATIONS.md`: 110. satırdaki değişkenler ve 119. satırdaki "mali e-fatura değildir" notunun yeni hâli; spec "Açılış" adımları.
  - `README.md`: "Henüz bağlanmayan servisler" (58) içinde NES satırı.
- Test: Mevcut yasal metin testleri (`grep -l "rezervasyon sahibi adına" tests/` ile bulunur) yeni cümleye göre güncellenir.

- [ ] **Adım 1:** Metinleri ve belgeleri güncelleyin, testleri uyarlayın.
- [ ] **Adım 2:** `npm test && npm run typecheck && npm run format:check`. Beklenen: hepsi geçer.
- [ ] **Adım 3:** Commit: "Yasal metinler ve işletme belgelerinde otomatik fatura".
- [ ] **Adım 4:** Yasal metin farkını (`git diff` çıktısının ilgili kısmı) yayından önce kullanıcıya gösterin; spec bunu şart koşuyor.
