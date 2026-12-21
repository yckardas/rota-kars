# Ödeme başına fatura ve Faturalar bölümü: uygulama planı

> **Ajanlar için:** Bu planı uygulamak için ZORUNLU alt beceri: superpowers:subagent-driven-development ya da superpowers:executing-plans. Adımlar `- [ ]` onay kutusuyla izlenir.

**Amaç:** Yalnız online kart ödemelerine, her ödeme için ayrı e-Arşiv/e-Fatura kesmek. Panelde fatura listesi (Faturalar) ve rezervasyon kartında ödeme başına fatura satırları göstermek.

**Mimari:**
- `invoices` kaydı ödeme başına olur (`_id` = `${env}:pay:${paymentId}`).
- Tetik, işleyici, NES istemcisi ve UBL üretici aynen kalır. Yalnız tutar ödemenin tutarıdır ve kalemler orana bölünür.
- Rezervasyon düzeyindeki tam ödeme, açılış işaretlemesi, duraklama, toplam değişikliği ve faturasız tahsilat mantığı kaldırılır.
- Yerine iade uyarısı ve tek seferlik bir geçiş gelir.

**Teknoloji:** Node ESM, Express, MongoDB, zod, React/Vite/TS, `node --test`.

**Spec:**
- `docs/superpowers/specs/2026-12-21-odeme-basina-fatura-design.md` (bu ek bağlayıcıdır)
- `docs/superpowers/specs/2026-12-13-otomatik-fatura-design.md` (arka plan)

## Genel kısıtlar

- Çalışma yeri `/Users/yck/rota-kars-fatura-sendtype`, dal `fix/fatura-send-type`. Push ve merge yok.
- **Faturalanan:** Yalnız `payment_ledger` kaydında `kind === "payment"` ve `method` `online:` ile başlayan ödemeler. Nakit, havale ve POS (`cash`, `bank_transfer`, `pos`) asla faturalanmaz.
- **Tutar:** `PayableAmount` = ödemenin `amount` değeri (kuruş, tam sayı).
- **Kayıt kimlikleri:** `_id` = `${env}:pay:${paymentId}`; benzersiz indeks `(payment_id, env)`; ETTN = `invoiceUuid(paymentId, env)`.
- **Durumlar** (mevcutlar korunur): `queued`, `sending`, `dry`, `draft`, `issued`, `manual`, `failed`, `manual_issued`; yeni durum `superseded`. `pre_launch` yalnız eski kayıtlarda görünür.
- **Geçiş:** Eski rezervasyon başı kayıtlardan `issued`, `draft` ve `manual_issued` dışındakiler `superseded` olur. Not: `Kural değişikliği (2026-12-21) öncesi; NES'e gönderilmedi`. `startsAt[env]` geçiş anına alınır, ayarlara `migratedAt` yazılır, bir kez çalışır.
- **Mevcut kurallar sürer:** NES seri öneki, `SEND_TYPE`, internet satışında Delivery, mükellef sorgusu kuralları, kira ve geri çekilme, anahtarın hiçbir yere sızmaması.
- **Biçim ve dil:** Panel metinleri Türkçe, müşteri metinleri `t()` ile ve İngilizcesiyle. Commit mesajları Türkçe, son satır `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Test:** `node --test --test-timeout=60000 tests/<dosya>.test.mjs`; tam doğrulama `npm test && npm run typecheck && npm run build`. `app.mjs`, `workflow.mjs`, `store.mjs`, `advanced-api.mjs`, `OtherPages.tsx` ve `OperationsDesk.tsx` main'de de prettier'dan geçmiyor; yalnız değişen parçalar biçimlenir.

## İnceleme odağı

1. Aynı ödeme için çift kayıt ya da çift belge oluşmamalı: kanca ile tarama yarışırsa, yeniden deneme olursa.
2. Nakit, havale ya da POS tahsilatı asla kayıt açmamalı; panelden ödeme bağlantısıyla gelen kart ödemesi açmalı.
3. Kalem paylarının toplamı ödeme tutarına kuruşu kuruşuna eşit olmalı; ödeme toplamı aşarsa ya da toplam 0'sa kayıt `failed` olmalı.
4. Geçiş iki kez çalışırsa ikinci seferde hiçbir şey değişmemeli. Eski benzersiz indeks varken yeni kayıt açmak E11000 vermemeli.
5. İşlenmeden önce tamamen iade edilen ödeme belge üretmemeli. Faturalanmış ödemenin iadesi uyarı vermeli, "Düzeltildi" ile kalkmalı.

---

### Task 1: Ödeme tutarına orantılı kalemler

**Dosyalar:** `server/invoice-amounts.mjs`, `tests/invoice-amounts.test.mjs`

**Arayüzler:**
- `paymentLines(r, amount, { vat, abroad }): { lines, net, vat, payable, byRate }`, `invoiceLines` ile aynı biçimde.
- Önce `invoiceLines(r, { vat, abroad })` çağrılır, sonra her kalemin ödenecek tutarı (`gross - discount`) ödeme payına göre yeniden hesaplanır. Pay `Math.floor(amount * linePayable / r.total)`; kalan kuruşlar sondan başa, pozitif kalan kalemlere eklenir. KDV yeniden ayrılır.
- Döndürülen kalemlerde `discount` 0 olur; `gross` kalemin bu ödemedeki payıdır.
- Hatalar: `amount` tam sayı değil ya da ≤ 0 → `AmountError("invalid_amount")`; `amount > r.total` → `AmountError("payment_exceeds_total")`. `invoiceLines` hataları (ör. `vat_missing:*`) aynen geçer.

- [ ] **Adım 1:** Başarısız testleri yazın.
  - 468000 toplamlı örnekte (`tests/invoice-amounts.test.mjs` içindeki tur + transfer + konaklama) 140400'lük ödeme payları 97200 / 16200 / 27000 olur. Toplamlar: `payable` 140400 ve `net + vat` 140400.
  - Kalan kuruş, pozitif kalan kalemlere dağıtılır.
  - Hatalar: `payment_exceeds_total` ve `invalid_amount`.
  - Ödeme toplama eşitse sonuç `invoiceLines` ile aynı tutarları verir.
- [ ] **Adım 2:** Testlerin kırmızı olduğunu görün.
- [ ] **Adım 3:** `paymentLines` fonksiyonunu yazın.
- [ ] **Adım 4:** Testlerin yeşil olduğunu görün.
- [ ] **Adım 5:** Commit: "Fatura: ödeme tutarına orantılı kalemler".

### Task 2: Ödeme başına kayıt, tetik, iade uyarısı ve geçiş

**Dosyalar:** `server/invoicing.mjs`, `server/workflow.mjs` (gerekirse kanca), `tests/invoicing.test.mjs`

**Arayüzler** (`createInvoicing` döner):
- `consider(reference)`: Rezervasyonun `online:` yöntemli, `created_at >= startsAt[env]` olan her ödemesi için, mod `off` değilse, `insertIfAbsent` ile `queued` kayıt açar. Kayıt alanları: `payment_id`, `payment_amount`, `payment_at`, `reservation_id`, `reference`, `env`, `uuid` = `invoiceUuid(paymentId, env)`. Ardından iade uyarısını değerlendirir.
- `recordsFor(reservationId)`: geçerli ortamın kayıtları, `payment_at`'e göre sıralı. `recordFor` kaldırılır; kullananlar güncellenir.
- `refundState(r)`: `{ billedOnline, refundedOnline, acknowledged, pending }`.
  - `billedOnline`: `issued`, `draft` ve `manual_issued` kayıtların `payment_amount` toplamı.
  - `refundedOnline`: `online:` yöntemli `refund` toplamı.
  - `acknowledged`: ayarlarda değil, rezervasyonun kendi alanında `invoice_refund_ack` (kuruş).
  - `pending = min(refundedOnline, billedOnline) - acknowledged`. `pending > 0` ise uyarı gerekir.
- `refundAlert(r)`: `notifyAgency` ile bildirim. `kind: "invoice_refund"`, dedupe anahtarı `invoice-refund:${env}:${ref}:${refundedOnline}`. Metin spec'teki gibi.
- `markCorrected(reference, { note }, actor)`: `invoice_refund_ack = min(refundedOnline, billedOnline)` yazar, audit tutar.
- **Kaldırılanlar:** `markPreLaunch`, `markPaused`, `paidBeforeLaunch` ve ilgili toplam geçmişi, `paidMoment`, `unbilledAlert`, toplam ya da iptal düzeltme uyarısı. `saveSettings` içindeki açılış işaretlemesi ve duraklama bildirimi de kalkar. Açılış artık yalnız `startsAt[env]` yazar (mod kapalıdan açığa geçerken ya da boşken).
- **Geçiş** `migrateToPaymentInvoices(now)`:
  - `createInvoicing` kurulumunda, `settings().migratedAt` yoksa çalışır.
  - Eski benzersiz indeksi (`reservation_id_1_env_1`) varsa düşürür; yeni benzersiz indeks `{ payment_id: 1, env: 1 }` kısmi olarak kurulur (`partialFilterExpression: { payment_id: { $exists: true } }`).
  - `payment_id` olmayan ve durumu `issued`, `draft` ya da `manual_issued` olmayan kayıtları `superseded` yapar, notunu yazar.
  - `startsAt` mod açıksa ve bu ortamda değer varsa geçiş anına alınır.
  - `migratedAt` yazılır. İkinci çalışmada hiçbir şey değişmez.
  - `server/database.mjs` içinde indeks düşürmek için bir yardımcı yoksa `db.col(name).dropIndex(...)` kullanılır, "yok" hatası yutulur.

- [ ] **Adım 1:** Başarısız testleri yazın.
  - Online ödeme kayıt açar; `cash`, `bank_transfer` ve `pos` açmaz.
  - Kapora online + kalan online iki ayrı kayıt açar; kapora online + kalan nakit tek kayıt açar.
  - Panelden açılmış rezervasyona ödeme bağlantısıyla gelen kart ödemesi (`online:vakifbank`) kayıt açar.
  - `startsAt` öncesi ödeme ve mod kapalı kayıt açmaz.
  - Kanca ile `consider` iki kez çağrılırsa tek kayıt açılır.
  - Kesilmiş kayıt varken online iade uyarı verir; "Düzeltildi" uyarıyı kaldırır; ikinci iade yeniden uyarır.
  - Geçiş: eski `failed`, `queued` ve `pre_launch` kayıtlar `superseded` olur, `issued` olan kalır. `startsAt` ilerler. İkinci çalışma değişiklik yapmaz. Eski benzersiz indeks varken aynı rezervasyonun iki ödemesi kayıt açabilir.
- [ ] **Adım 2:** Testlerin kırmızı olduğunu görün.
- [ ] **Adım 3:** Kodu yazın. Kaldırılan mantığın testleri silinir; silinen testler commit mesajında belirtilir.
- [ ] **Adım 4:** `tests/invoicing.test.mjs`, `tests/workflow.test.mjs`, `tests/admin-booking.test.mjs` ve `tests/manuel-indirim.test.mjs` yeşil olmalı.
- [ ] **Adım 5:** Commit: "Fatura: ödeme başına kayıt, iade uyarısı ve geçiş".

### Task 3: İşleyicinin ödeme başına çalışması

**Dosyalar:** `server/invoicing-worker.mjs`, `tests/invoicing-process.test.mjs`

**Arayüzler:**
- **Uygunluk:**
  - Ödemenin tahsilat kaydı yoksa kayıt silinir.
  - Ödemeye denk tutarda online iade varsa da kayıt silinir: rezervasyonun `online:` iade toplamı, ondan önceki faturalanmamış ödemelerden sonra ödemeyi tamamen karşılıyorsa. Basit kural: kayıt işlenmeden önce `refundedOnline >= payment_amount` ve rezervasyonun başka kesilmiş kaydı yoksa silinir.
  - Rezervasyonun tam ödenmiş olması, durumu ya da toplamı artık uygunluğu etkilemez.
- **Tutar:** `paymentLines(r, rec.payment_amount, { vat, abroad })`. `AmountError` olursa kayıt `failed` olur ve Türkçe mesaj yazılır. Mesajlar: `payment_exceeds_total` → "Ödeme rezervasyon toplamını aşıyor"; `invalid_amount` → "Ödeme tutarı geçersiz".
- **UBL:**
  - `uuid` = `rec.uuid`.
  - `reference` = rezervasyon referansı.
  - `online.paymentDate` = `rec.payment_at`, `online.paymentMethod` = `KREDIKARTI/BANKAKARTI`.
  - İnternet satışı bilgisi ve gönderim bölümü, rezervasyon siteden açılmışsa yazılır (mevcut `onlineOf` kuralı).
- **Sonuç:** Başarıda `billed_total` = ödeme tutarı yazılır. `billed_key` kaldırılır ya da kullanılmaz.
- **Tarama** (`sweep`): `startsAt` sonrası ve kaydı olmayan online ödemeler için `consider` çağrılır.

- [ ] **Adım 1:** Mevcut testleri yeni modele göre güncelleyin, yeni testler ekleyin.
  - İki online ödemeli rezervasyon iki belge üretir; tutarları ödemelerdir, UUID'ler farklıdır.
  - Nakit tahsilat hiç yükleme yapmaz.
  - İşlenmeden önce tamamen iade edilen ödemenin kaydı silinir, yükleme yapılmaz.
  - Kalem payları XML'de ödemeye eşittir.
  - Yanıtı kaybolan yükleme `find` ile sahiplenilir.
- [ ] **Adım 2:** Testlerin kırmızı olduğunu görün.
- [ ] **Adım 3:** Kodu yazın.
- [ ] **Adım 4:** `tests/invoicing-process.test.mjs`, `tests/invoicing.test.mjs` ve `tests/nes.test.mjs` yeşil olmalı.
- [ ] **Adım 5:** Commit: "Fatura işleyicisi ödeme başına".

### Task 4: API — kayıt kimliğiyle işlemler, Faturalar listesi, müşteri listesi

**Dosyalar:** `server/invoicing-api.mjs`, `server/invoicing.mjs`, `server/app.mjs` (müşteri yanıtı), `server/admin-auth.mjs` (gerekirse), `tests/invoicing-api.test.mjs`

**Arayüzler:**
- `cardFor(reference)` → `{ invoices: InvoiceRow[], refund: { billedOnline, refundedOnline, pending } , actions: ["corrected","edit_info"] ⊆ }`.
  - `InvoiceRow` = `{ id, status, doc_type, env, number, amount, payment_at, issued_at, last_error, draft_stale, lines, actions }`. Satır işlemleri `["retry","queue","manual","pdf"]` alt kümesidir; kurallar Task 8'deki gibi kalır, kayıt başına değerlendirilir.
- **Rotalar** (kayıt kimliğiyle):
  - `POST /api/admin/invoices/:id/{retry|queue|manual}`, `GET /api/admin/invoices/:id/pdf`.
  - `POST /api/admin/reservations/:reference/invoice/corrected`.
  - `POST /api/admin/reservations/:reference/invoice-info` (kilit: rezervasyonun herhangi bir kaydında `uploaded_at` varsa ya da kayıt kesilmişse).
- **Faturalar listesi** `GET /api/admin/invoices?from&to&status&doc_type&q&page`:
  - Varsayılan son 30 gün, sayfa 50.
  - Döner: `{ rows: [{ id, issued_at, payment_at, number, reference, buyer: { type, name }, doc_type, amount, vat, status, env }], total: { count, amount, vat }, page, pages }`.
  - `q`; referans, fatura no ya da alıcı adı/unvanı içinde arar.
  - Yalnız geçerli ortam; `superseded` varsayılan olarak gizli, `status=superseded` ile görünür.
- `GET /api/admin/invoices/:id`: `{ ...row, lines, buyer (şirkette unvan + vergi no), payment: { method, at, amount }, uuid, last_error, note, correction }`.
- **Müşteri:**
  - `customerSummary(r)` → `{ invoices: [{ id, number, amount, issued_at }] }`: yalnız canlı, `issued` ve imzalı kayıtlar.
  - Müşteri PDF uçları kayıt kimliği alır: `POST /api/reservations/invoice.pdf` gövdesi `{ reference, email, invoiceId }`, üye ucu `{ reference, invoiceId }`. Kayıt o rezervasyona ait değilse 404.
- **Yetki:** Faturalar listesi ve ayrıntısı owner ve operations içindir; rehber erişemez.

- [ ] **Adım 1:** Testleri yazın ya da güncelleyin: liste süzgeçleri ve toplamlar, ayrıntı, kayıt kimliğiyle işlemler, müşteri listesi ve PDF, rehberin 403 alması.
- [ ] **Adım 2:** Testlerin kırmızı olduğunu görün.
- [ ] **Adım 3:** Kodu yazın.
- [ ] **Adım 4:** Testlerin yeşil olduğunu görün; sonra `npm test`.
- [ ] **Adım 5:** Commit: "Fatura API: ödeme başına işlemler ve Faturalar listesi".

### Task 5: Panel — rezervasyon kartında fatura listesi ve Faturalar sekmesi

**Dosyalar:**
- `src/components/admin/InvoiceCard.tsx`
- yeni `src/components/admin/InvoiceList.tsx` (Faturalar sekmesi)
- `src/pages/Admin.tsx` (sekme kaydı: `["invoices", "Faturalar", <ikon>, "Satış"]`, rehber hariç)
- `src/lib/types.ts`

**Davranış:**
- **InvoiceCard:**
  - Her kayıt bir satırdır: tutar, ödeme tarihi, durum etiketi, numara, son hata, satır işlemleri.
  - Rezervasyon düzeyinde iade uyarısı, "Düzeltildi" ve "Fatura bilgisini düzenle" bulunur.
  - Mevcut onay kuralları sürer: direkt modda "Tekrar dene" onay ister, "Faturası elle kesildi" numara ister.
- **InvoiceList:**
  - Süzgeçler, sayfalama ve üstte toplamlar (adet, KDV dahil, KDV).
  - Satıra tıklanınca ayrıntı açılır: kalemler tablosu, alıcı, ödeme, ETTN, hata, PDF bağlantısı ve "Rezervasyonu aç" bağlantısı (`/yonetim?sekme=reservations&ref=…`).
  - Mevcut panel bileşenleri ve sınıfları kullanılır.
- Durum etiketleri mevcut eşlemeye eklenir: `superseded` → "Kural öncesi (gönderilmedi)".

- [ ] **Adım 1:** Bileşenleri yazın.
- [ ] **Adım 2:** `npm run typecheck` ve `npm run build` temiz olmalı. Tarayıcı kontrolünü yürütücü yapar.
- [ ] **Adım 3:** Commit: "Panelde Faturalar bölümü ve ödeme başına fatura satırları".

### Task 6: Müşteri sayfası ve belgeler

**Dosyalar:**
- `src/pages/OtherPages.tsx` (`ReservationDocuments`: kesilmiş her fatura için "Faturayı indir · {no}")
- `src/lib/en/booking.ts`
- `docs/RAILWAY-AND-OPERATIONS.md`: kural "yalnız online kart ödemeleri, ödeme başına"; iade süreci; Faturalar bölümü
- `docs/superpowers/plans/2026-12-13-otomatik-fatura-kararlar.md`: başa 2026-12-21 kararı eklenir

- [ ] **Adım 1:** Değişiklikleri yapın.
- [ ] **Adım 2:** `npm run typecheck`, `npm run build` ve `npm test` temiz olmalı.
- [ ] **Adım 3:** Commit: "Müşteri sayfasında ödeme başına fatura ve belgeler".

### Task 7: Elle kesilen faturalarla eşleştirme ("Kontrol")

Kullanıcı isteği (2026-12-21, yan sohbette onaylı): Faturalar bölümünde elle kesilen faturalar da görünür ve hangi online ödemenin faturalandığı, hangisinin beklediği kontrol edilir. Bunun için NES'teki tüm faturalar (portaldan elle kesilenler dahil) çekilir ve kart ödemeleriyle eşleştirilir.

**Dosyalar:**
- `server/nes.mjs`
- yeni `server/invoice-reconcile.mjs`
- `server/invoicing-api.mjs`
- `src/components/admin/InvoiceList.tsx`
- testler: `tests/nes.test.mjs` ve yeni `tests/invoice-reconcile.test.mjs`

**Arayüzler:**
- `nes.listInvoices(docType, { startDate, endDate, page, pageSize, query })`:
  - Uçlar: e-Arşivde `GET /earchive/v1/invoices`, e-Faturada `GET /einvoice/v1/outgoing/invoices`.
  - Parametre adları NES şemasındaki gibidir: `startDate`, `endDate`, `page`, `pageSize`, `query`, `includeCanceledDocuments=false`.
  - Döner: `{ items: [{ uuid, number, issueDate, payable (kuruş), buyerName, buyerId, canceled }], page, pages }`.
  - `buyerName` = `partyName`, yoksa `firstName + " " + familyName`.
  - Okunamayan yanıt geçici `bad_response` hatasıdır.
- `reconcile({ from, to })`:
  - Aralıktaki online ödemeleri tarar (`online:` yöntemli; varsayılan aralık NES canlı açılışından, yani `startsAt.production` ya da geçiş öncesi değeri ile bugün arası).
  - Her ödeme için sonuç `{ payment_id, reference, amount, payment_at, buyer, state, matches }`. `state` şu değerlerden biridir:
    - `auto`: ödemenin kendi otomatik faturası var (`issued`, `draft` ya da `manual_issued`).
    - `matched`: NES'te elle kesilmiş bir fatura bulundu (`matches[0]`, `confidence: "reference" | "heuristic"`).
    - `pending`: aday yok.
    - `unsure`: birden çok aday var.
  - **Kesin eşleşme:** NES'te `query` = rezervasyon referansı (RK-…) ile arandığında, referansı içeren tek belge.
  - **Sezgisel eşleşme:** Bir belge sezgisel aday olması için, kendi otomatik faturalarımızın UUID'leri dışarıda kalarak şu koşulların hepsini sağlamalı:
    - `payable` = ödeme tutarı ya da rezervasyon toplamı,
    - Türkçe büyük/küçük harf ve boşluk normalleştirilmiş alıcı adı rezervasyon sahibinin adıyla ya da şirket unvanıyla aynı,
    - `issueDate`, ödeme tarihinden 3 gün önce ile 45 gün sonrası arasında.
    - Tek aday → `matched` (heuristic); birden çok aday → `unsure`.
  - NES listesi çağrı başına sayfalanır (`pageSize` 100), aralık başına bir kez çekilir ve önbelleğe alınır. Ödeme başına `query` araması yalnız sezgisel aday yoksa ya da birden çoksa yapılır, en çok 50 ödeme.
- `confirmMatch(paymentId, nesUuid, actor)`: `invoice_matches` koleksiyonuna `{ payment_id, nes_uuid, number, confidence: "confirmed", by, at }` yazar. Onaylanmış eşleşme her zaman `matched` sayılır.
- Mevcut "Faturası elle kesildi" işareti (`manual_issued`) `auto` grubunda sayılır.
- **API:**
  - `GET /api/admin/invoices/reconcile?from&to`: üç grup ve sayıları döner (`auto` + `matched` → "Kesildi"; `pending` → "Bekliyor"; `unsure` → "Emin değilim").
  - `POST /api/admin/invoices/reconcile/confirm` gövdesi `{ paymentId, nesUuid }`.
  - NES PDF'i eşleşen elle kesilmiş fatura için `GET /api/admin/invoices/nes/:docType/:uuid/pdf` ile alınır.
  - Owner ve operations erişebilir.
- **UI** (Faturalar bölümü, ikinci sekme "Kontrol"):
  - Tarih aralığı seçilir.
  - Üç liste gösterilir:
    - "Kesildi": rezervasyon, tutar, fatura no, otomatik ya da elle etiketi, PDF.
    - "Bekliyor": rezervasyon, ödeme tarihi, tutar, müşteri; rezervasyonu açma bağlantısı.
    - "Emin değilim": adaylar listelenir, her aday için "Bu fatura" onay düğmesi.
  - Eşleşmenin sezgisel olduğu satırda "ad + tutar + tarih eşleşmesi" notu görünür.

- [ ] **Adım 1:** Başarısız testleri yazın (sahte NES listesiyle).
  - Referansla kesin eşleşme.
  - Ad + tutar + tarihle tek aday → `matched`; iki aday → `unsure`; aday yok → `pending`.
  - Kendi otomatik faturamız elle kesilmiş sayılmaz.
  - `manual_issued` ve otomatik fatura `auto` sayılır.
  - Onaylanan eşleşme `matched` olur.
  - Nakit ödemeler listede yer almaz.
- [ ] **Adım 2:** Testlerin kırmızı olduğunu görün.
- [ ] **Adım 3:** Kodu ve UI'ı yazın.
- [ ] **Adım 4:** `npm test`, `npm run typecheck` ve `npm run build` temiz olmalı.
- [ ] **Adım 5:** Commit: "Faturalar: elle kesilen faturalarla eşleştirme".
