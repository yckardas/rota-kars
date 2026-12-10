# Manuel indirim — tasarım

Tarih: 2026-12-10 · Durum: onay bekliyor (gözden geçirme sonrası güncellendi)

## Amaç ve neden

Acente bir müşteriye elle indirim yapmak istediğinde bunu bugün sistemin içinde yapamıyor.
Bunun için ya tahsilatı eksik kaydediyor ya da indirimi dışarıda takip ediyor. Sitede tek
indirim türü **üyelik kuponu** (`discount_amount`, `discount_percent`, `coupon_id`). Kupon
müşteri biletinde "Üyelik indirimi", sözleşmede "Kupon indirimi" diye yazar ve yolcu
çıkarmada / tarih taşımada kupon kuralıyla yeniden hesaplanır.

İstenen: yönetim panelinde, **açıklaması zorunlu** bir manuel indirim. İki giriş noktası
olacak: etkin rezervasyonun detay kartı ve panelden yeni tur rezervasyonu formu. Her indirim
denetim kaydına (kim, ne zaman, ne kadar, açıklama) yazılır. Bütün tutarlar (toplam, kapora,
kalan, online ödeme tutarı, iade ve kesinti hesapları, müşteri belgeleri) indirime göre doğru
hesaplanır.

## Kullanıcının verdiği kararlar

1. **Tür:** kayıt her zaman sabit TL (kuruş) olarak tutulur. Panelde yüzde yazılırsa o anki
   toplama göre TL'ye çevrilir. Yolcu eklenince ya da çıkarılınca tutar kendiliğinden değişmez.
2. **Görünürlük:** müşteri indirim satırını ("İndirim −X TL") bilette, Rezervasyonum'da, ödeme
   sayfasında ve sözleşme / ön bilgilendirmede görür. **Açıklama iç nottur.** Yalnız panelde ve
   geçmişte görünür. Etkin rezervasyonda müşteriye "Rezervasyonunuz güncellendi." e-postası
   gider; panelde kapatılabilir.
3. **Çoklu / geri alma:** aynı rezervasyona birden fazla indirim yapılabilir. Her biri ayrı
   satırdır ve tek tek geri alınabilir. Geri alma da denetim kaydına yazılır.
4. **Kapora:** yeni toplama göre yeniden hesaplanır. Kural yolcu ekle/çıkar ve ekstra kalemle
   aynıdır: turda ödemede 0, tam ödemede toplamın tamamı, kapora modunda %30.
5. **Tahsil edilenin altı:** indirim, toplamı net tahsilatın (`net_paid`) altına indiremez.
   İndirim en çok **kalan bakiye** (toplam − net tahsilat) kadar olabilir. Para geri verilecekse
   önce İade sekmesinden iade yapılır, sonra indirim.
6. **Geri alma her zaman serbest:** sözleşme kurulduktan sonra da her indirim geri alınabilir
   (yanlış girileni düzeltmek için). Onaylı ve sözleşmesi kurulmuş kayıtta panel, geri alma
   onayında uyarı gösterir ama engellemez: "Sözleşme X TL ile kuruldu; geri alınca toplam
   sözleşme bedelinin üstüne çıkar ve müşteriye fark için ödeme bağlantısı gidebilir."
7. **Yetki ve denetim:** sahip ve operasyon rolleri indirim yapıp geri alabilir. **Her indirim ve
   geri alma acenteye bildirilir** (acente e-postası + yönetici uygulaması anlık bildirimi):
   tutar, açıklama, yapan kişi, yeni toplam.

## Hedefler

- Sunucu ucu ve doğrulaması: açıklama zorunlu, tutar sınırları.
- Panelde iki giriş noktası: rezervasyon kartındaki "İndirim" düğmesi ve yeni tur rezervasyonu
  formundaki indirim alanı.
- Kartta indirim satırları (tutar, açıklama, kim, ne zaman, geri al).
- Her indirim ve geri alma için `audit` kaydı.
- Toplamı yeniden hesaplayan her işlem indirimi korur.
- Yeni testler; bütün testler geçer.

## Kapsam dışı

- Özel iş formuna indirim alanı. Özel işin fiyatı zaten elle yazılır; oluşturulduktan sonra
  karttaki "İndirim" düğmesi özel işte de çalışır.
- Müşterinin sitede kendi kendine indirim alması, indirim kodu.
- Tahsilatın altına inen indirimle birlikte aynı pencerede iade (karar 5).
- İndirimi yolcu sayısına göre orantılı dağıtmak (karar 1: tutar sabit kalır).
- Finans panelinde ayrı "verilen indirimler" raporu. Gelir zaten `total` üzerinden hesaplandığı
  için indirim gelire kendiliğinden yansır.
- Önceden kurulmuş (saklanan) sözleşme metnini değiştirmek. Ekstra kalemde olduğu gibi,
  kurulmuş sözleşme kabul edilen metnin kaydı olarak kalır.

## Yaklaşımlar

| Yaklaşım | Artı | Neden seçilmedi / seçildi |
|---|---|---|
| **A. Ayrı indirim listesi** (`manual_discounts` + `manual_discount_amount`) | Kupondan bağımsız; tur, transfer ve özel işte çalışır; açıklama iç kalır | **Seçildi** |
| B. Eksi tutarlı ekstra kalem | Ekle/sil, e-posta, geçmiş hazır | Ekstra yalnız turda var; kalem adı müşteriye yazılıyor (açıklama iç kalmaz); "iade edilmez" iptal hesabına ve dökümdeki "Ek hizmetler +X" satırına eksi tutar karışır |
| C. Kupon alanına yazmak (`discount_amount`) | Hiç yeni alan yok | Müşteri "Üyelik indirimi" görür; yolcu çıkarma ve taşımada kupon kuralıyla yeniden hesaplanır |

Kullanıcı A'yı onayladı.

## Tasarım

### 1. Veri

`reservations` kaydına iki alan eklenir:

```js
manual_discounts: [
  {
    id,                 // randomUUID
    amount,             // kuruş, tamsayı, ≥ 1
    percent,            // panelde yüzde girildiyse o yüzde (bilgi amaçlı), yoksa null
    reason,             // açıklama (iç not)
    created_at,         // clock()
    created_by: { id, name },
  },
],
manual_discount_amount, // listedeki tutarların toplamı (kuruş)
```

`total` her zaman indirim düşülmüş toplamdır. Bu sayede `balance_due`, `due()`, `payable()`,
`cancellationQuote`, finans ve ödeme oturumu ek bir değişiklik olmadan doğru tutarla çalışır.

Geri alınan indirim listeden çıkarılır. İzi `audit` kaydında kalır (`manual_discount_removed`:
tutar, açıklama, kim).

### 2. İş kuralları (`server/workflow.mjs`)

Ortak yardımcılar:

- `manualDiscount(r)` → `r.manual_discount_amount || 0`.
- `discountReason`: zod şeması. Metin baştan ve sondan kırpılır; **en az 5, en çok 300
  karakter** olmalı ve en az bir harf içermeli. Boş ya da kısa açıklama 400 ile reddedilir:
  "İndirim açıklaması en az 5 karakter olmalı."
- Kapora (indirim ve geri almada; PR incelemesinden sonra yolcu ekle/çıkar, taşıma ve ekstra
  kalemde de): önce ödeme türüne bakılır — `on_tour` → 0, `full` →
  toplam, `deposit` → `depositFor(total)`; türü olmayan eski kayıtta mevcut kural
  (`r.deposit === r.total ? total : depositFor(total)`) kullanılır. Eski kural, toplam 0'a
  inip indirim geri alınınca kapora modunu yanlışlıkla tam ödemeye çevirirdi. Transfer
  (`payment_mode: "full"`) ve özel işin üç modu buna uyar.

**`addDiscount(reference, { amount | percent, reason }, { by, notify })`** — `tx` içinde:

1. Durum `pending_agency` ya da `confirmed` değilse 409: "Bu kayda indirim yapılamaz."
2. `amount` ile `percent`ten yalnız biri verilmeli. `percent` 1–100 arasıdır (en çok iki
   ondalık); tutar `round(r.total × percent / 100)` olarak hesaplanır. Yüzdenin tabanı o anki
   toplamdır: transfer, ekstra ve önceki indirimler dahil.
3. `amount ≥ 1` olmalı ve `amount ≤ r.total − r.net_paid` (kalan bakiye). Aşarsa 409:
   "İndirim en çok kalan bakiye kadar olabilir (X TL). Para geri verilecekse önce İade
   sekmesinden iadeyi kaydedin."
4. Yeni `total = r.total − amount`; kapora yukarıdaki kurala göre yeniden hesaplanır.
5. `manual_discounts`, `manual_discount_amount`, `total` ve `deposit` yazılır.
6. `audit(r, "manual_discount_added", { id, amount, percent, reason, by: { id, name },
   totalBefore, totalAfter })` yazılır.
7. Acente bildirimi (karar 7): `notifications.notifyAgency({ kind: "manual_discount",
   subject: "İndirim uygulandı: RK-… · −X TL", body: tutar, açıklama, yapan, toplam öncesi /
   sonrası, kalan; pushUrl: kart adresi, dedupeKey: "manual-discount:" + id })`. Geri almada
   `kind: "manual_discount_removed"`, konu "İndirim geri alındı: …".
8. `notify` açıksa `sendUpdated` çağrılır. Satır: "İndirim uygulandı: −X TL." Güncel toplam,
   kalan ve ödeme bağlantısı mevcut yardımcıdan gelir. **Açıklama e-postaya yazılmaz.**

**`removeDiscount(reference, id, { by, notify })`**: durum kontrolü aynıdır; indirim yoksa 404.
`total += amount` olur, kapora yeniden hesaplanır, kayıt listeden çıkar. Ardından
`audit("manual_discount_removed", { id, amount, reason, by, totalBefore, totalAfter })`
yazılır ve acenteye bildirilir. Sözleşme kurulmuş olsa da geri alma reddedilmez (karar 6);
uyarı paneldedir. E-posta satırı: "Daha önce uygulanan X TL indirim kaldırıldı."

Yeni rezervasyon akışında `pending_agency` kayıt indirimle `net_paid ≥ deposit` hale gelse de
otomatik onay verilmez; onayı acente verir. Bugün de panelden yapılan elle tahsilat otomatik
onaylamıyor.

İptal talebi bekleyen kayda indirim yapılabilir. Acente müşteriyi tutmak için indirim
önerebilir. Kartla ödeme talep sonuçlanana kadar zaten kapalıdır.

### 3. İndirimi koruması gereken hesaplar

Toplamı parçalarından yeniden kuran her yerde `− manualDiscount(r)` eklenir. Sonuç 0'ın
altına inecekse işlem 409 ile reddedilir: "Bu değişiklikten sonra indirim toplamdan büyük
kalıyor; önce indirimi geri alın."

| Yer | Bugün | Değişiklik |
|---|---|---|
| `additionPlan` (yolcu ekle) | `subtotal − kupon + transfer + kesinti + ekstra` | `− D` |
| `removalPlan` (yolcu çıkar) | `share = r.total − oldFee − ex − base`; `total = base + ex + oldFee + fee` | `share = r.total + D − oldFee − ex − base` (indirim çıkan yolcuların payına yazılmaz, kesinti indirimsiz pay üzerinden hesaplanır); `total = base + ex + oldFee + fee − D` |
| `move` (başka sefere taşıma) | `tourTotal + transfer + fee + ekstra` | `− D` (aynı seferde `r.total` zaten korunuyor) |
| `extraTotals` (ekstra ekle/düzenle/sil) | `r.total − eskiEkstra + yeniEkstra` (fark) | Değişmez; yalnız `total < 0` koruması eklenir |
| `customJobs.quote/update` (özel iş düzenleme) | `total = input.amount` | `total = input.amount − D`. `amount < D` ise reddedilir. `subtotal` ise `input.amount` olarak kalır |
| `tourBase(r)` yedek formülü (`subtotal` yoksa) | `… + discount_amount − fee` | `+ manual_discount_amount` eklenir |

Yolcu çıkarmada indirim yeni tutardan büyük kalıyorsa (ör. 2 kişiden 1'i çıkıyor ve indirim
kalan bedelden fazla) işlem reddedilir. Yukarıdaki genel koruma bunu kapsar.

### 4. Sunucu uçları (`server/app.mjs`; yeni rezervasyon ucu `server/advanced-api.mjs`)

Hepsi `requireAdmin` arkasındadır. Sahip ve operasyon rolleri kullanabilir. Rehberin
izinli uç listesinde olmadıkları için rehber kullanamaz. `OWNER_ONLY`'e eklenmez. Para
hareketi yoktur ve her işlem denetim kaydına yazılır. İlk kurulum hesabı (`bootstrap`),
özel işteki gibi reddedilir, çünkü "kim" kaydı kişisel hesap ister.

- `POST /api/admin/reservations/:reference/discounts`
  - Gövde: `{ amount?: int, percent?: number, reason: string, notify?: boolean = true }`
  - Yanıt: `201 { reservation: receipt(...) }`
- `POST /api/admin/reservations/:reference/discounts/:id/remove`
  - Gövde: `{ notify?: boolean = true }`
  - Yanıt: `200 { reservation }`
- `POST /api/admin/reservations` (panelden yeni tur rezervasyonu, `server/advanced-api.mjs`)
  - Gövdeye isteğe bağlı alan: `discount: { amount?: int, percent?: number, reason: string }`.

**`store.adminReserve` / `reserve`**:

- Tur bedeli (`priceParty`) hesaplanır. Yüzde, bu bedel üzerinden TL'ye çevrilir.
- İndirim `1 ≤ amount ≤ total` olmalı.
- Ardından `deposit` indirimli toplamdan hesaplanır. Tahsilat kontrolü
  (`paid ≤ total`) ve kapora altı kontrolü indirimli toplamla yapılır.
- `reserve()` yeni `manualDiscount` parametresini alır. Kayda `manual_discounts`,
  `manual_discount_amount` ve indirimli `total` yazılır. Sonra `manual_discount_added`
  denetim kaydı (`by` = acente) eklenir.
- Kupon panel kaydında yoktur; ikisi aynı kayıtta karşılaşmaz. Karşılaşsa da toplamda
  ayrı ayrı düşülürler.

**Müşteriye giden yanıt** (`receipt(..., { customer: true })`): `manual_discounts` çıkarılır.
Açıklama ve yönetici adları müşteriye gitmez. Yalnız `manual_discount_amount` kalır. Herkese açık
bilet sayfası (`/bilet/:token`) zaten tutar göstermez; değişmez.

### 5. Müşteriye görünen yerler

Hepsi yalnız `manual_discount_amount > 0` iken bir satır ekler:

- `ReservationTicket.tsx` (onay sayfası, Rezervasyonum, ödeme sonucu): kupon satırının
  yanında "İndirim: −X". İngilizcesi "Discount: −X" (`src/lib/en/booking.ts`).
- `TransferTicket.tsx` (transfer ve özel iş belgesi): aynı satır.
- Ödeme sayfası özeti (`payments.session().summary`): `manualDiscount` alanı eklenir;
  `Payment.tsx` toplamın üstüne "İndirim −X" satırı yazar.
- Sözleşme ve ön bilgilendirme (`legalDataFromReservation` → `manualDiscount`; `priceLines`
  bölümü): "İndirim: −X". Ödeme sayfası, ekstra kalemde olduğu gibi, sözleşme henüz
  kurulmadıysa ve indirim varsa ön bilgilendirmeyi güncel veriyle yeniden üretir.
- E-postadaki bilet kartı (`notify` → `ticket`, `mail-template.mjs`): ek hizmet satırı gibi
  "İndirim" satırı eklenir. Böylece indirimle açılan yeni rezervasyonun ilk e-postası da
  doğru görünür.

### 6. Panel

**Rezervasyon kartı (`OperationsDesk.tsx` → `BookingControls`):**

- Etkin kayıtta (`pending_agency` / `confirmed`, her tür) "Ekstra ekle"nin yanında bir
  **"İndirim"** düğmesi bulunur (lucide `BadgePercent`).
- **`DiscountDialog`** (yeni bileşen, `src/components/admin/DiscountDialog.tsx`):
  - TL / % seçimi; tutar `parseTl` ile okunur.
  - Açıklama alanı zorunludur: `minLength=5`, `maxLength=300`, "Bu açıklama müşteriye
    gösterilmez." notuyla.
  - "Müşteriye e-posta gönder" kutusu varsayılan açıktır; e-postası olmayan kayıtta gizlenir.
  - Canlı önizleme: "İndirim X · Yeni toplam Y · Kalan Z · Onay için kapora K". Kapora
    önizlemesi sunucudaki kuralı `catalog.payment.depositPercent` ile taklit eder; kesin
    tutar sunucudan döner.
  - "En çok: kalan bakiye B" ipucu gösterilir. Aşan tutarda kaydet düğmesi kapalıdır.
    Kalan bakiye 0 ise düğme yerine "Kalan bakiye yok; önce iade kaydedin" açıklaması çıkar.
- Kartta "Toplam" kutularının altında **indirim listesi** bulunur. Her satırda −tutar
  (girildiyse "%10"), açıklama ve "kim · ne zaman" yazar. Etkin kayıtta her satırda
  "Geri al" bağlantısı vardır; tıklanınca onay sorulur ve e-posta tercihi orada da verilir.
  Liste her türde (tur, transfer, özel iş) görünür. Onaylı ve `contract_at` olan kayıtta geri
  alma onayı sözleşme uyarısını gösterir (karar 6).
- `PriceBreakdown` (tur dökümü): "Manuel indirim −X" satırı eklenir; indirim varsa döküm de
  görünür.
- Rezervasyon listesindeki tutar hücresi: kupon notu gibi "İndirim −X" notu.
- Geçmiş sekmesi: `AUDIT_LABELS` içine "İndirim uygulandı" ve "İndirim geri alındı" eklenir.
  Satırda tutar, açıklama ve yapan kişinin adı yazar.
- CSV dışa aktarımı: Not sütununa "İndirim −X (açıklama)" eklenir. Bu acentenin iç dosyası.
- Acenteye giden mevcut bildirimler (`agencyAlert`: yeni rezervasyon, onay vb.): "İndirim: −X
  TL" satırı. Bundan ayrı olarak her indirim / geri alma kendi bildirimini gönderir (bkz. 2).

- Özel iş düzenleme penceresi (`CustomJobDialog`) tutarı `job.subtotal ?? job.total` ile
  doldurur; sunucu indirimi bunun üstünden düşer (aksi halde indirim iki kez düşerdi).

**Yeni tur rezervasyonu (`src/components/admin/NewReservation.tsx`):**

- Ödeme bölümünün üstünde "İndirim (isteğe bağlı)" alanı bulunur. TL / % seçimi ve açıklama
  alanı vardır. Tutar girilince açıklama zorunlu olur.
- Düğme ve özet indirimli toplamı gösterir. Kapora altı uyarısı indirimli toplamla
  hesaplanır. Tahsilat alanının ipucu da indirimli toplamdır.

### 7. KVKK

`server/privacy.mjs` → `anonymizeReservation`: `manual_discounts[].reason` anonim metinle
değiştirilir (ekstra kalem adı gibi). Aynı rezervasyonun `reservation_audit` kayıtlarında
`manual_discount_added` / `manual_discount_removed` ayrıntılarındaki `reason` da silinir.
Tutar, yapan kişi ve tarih kalır. Açıklamada sağlık durumu ya da yakın adı gibi kişisel veri
olabilir.

### 8. Testler (`tests/manuel-indirim.test.mjs`)

`iptal-odeme-sonrasi.test.mjs` kalıbıyla (bellek içi store + HTTP):

1. Etkin turda TL indirim: `total`, `deposit`, `balance_due` doğru. Online ödeme başlatınca
   tutar yeni kapora. `audit` kaydında tutar, açıklama, `by` ve öncesi/sonrası var.
2. Doğrulama: açıklama yok / boşluk / 4 karakter → 400. `amount` ile `percent` birlikte →
   400. Tutar kalan bakiyeden büyük → 409. İptal edilmiş kayıt → 409.
3. Yüzde: `%10` → `round(total × 0.10)`; kayıtta `percent: 10`.
4. Birden fazla indirim, birini geri alma: toplam ve kapora geri gelir; `manual_discount_removed`
   denetim kaydı yazılır.
5. Tamamı kartla ödenmiş kayıtta indirim → 409 (kalan bakiye 0).
6. Korunma: indirimden sonra yolcu ekle, yolcu çıkar (kesinti indirimsiz pay üzerinden),
   başka sefere taşıma, ekstra ekle/sil sonrasında indirim toplamda kalır. Toplamı eksiye
   düşürecek ekstra silme → 409.
7. Özel iş düzenleme: indirim korunur; `amount < D` → 409.
8. Müşteri yanıtı (`/api/reservations/lookup` ve ödeme sonrası bilet): `manual_discounts` ve
   açıklama yok, `manual_discount_amount` var.
9. Panelden yeni rezervasyon: indirimli `total` / `deposit`, denetim kaydı. Açıklamasız → 400.
   Tahsilat indirimli toplamı aşarsa → 400. İndirim tur bedelinden büyükse → 409.
10. E-posta: indirim sonrası müşteriye giden "güncellendi" e-postasında indirim tutarı var,
    açıklama yok. `notify: false` iken e-posta gitmez.
11. Rol: rehber rolü uca erişemez (403); operasyon rolü erişir.
12. Acente bildirimi: indirim ve geri almada acente e-postası kuyruğa girer (tutar, açıklama,
    yapan kişi).
13. Sözleşme kurulmuş onaylı kayıtta indirimin geri alınması kabul edilir.
14. KVKK anonimleştirmede açıklama rezervasyondan ve denetim kaydından silinir; tutar kalır.

Ardından `npm test` (replset ve standalone), `npm run typecheck` ve `npm run build`
çalıştırılır. Panel tarayıcıda yerel sunucuyla denenir.

## Kurucuya bırakılanlar

- Dialog ve listenin görsel ayrıntıları; mevcut `admin.css` ve ekstra kalem penceresinin
  kalıbı izlenir.
- Kod içindeki yardımcıların adı ve yeri.
- İngilizce çeviri metinleri.

## Benim verdiğim kararlar (kontrol için)

- Açıklama en az 5, en çok 300 karakter olmalı ve en az bir harf içermeli.
- KVKK anonimleştirmede açıklama her iki yerden silinir (bkz. 7).
- Kapora indirim/geri almada ödeme türüne göre hesaplanır (eski kural yalnız yedek). Toplam
  0'a inmiş kayıtta kapora modu tam ödemeye dönmesin diye yolcu ekle/çıkar, taşıma ve ekstra
  kalem de aynı kuralı kullanır.
- Yüzdenin tabanı o anki toplamın tamamıdır (transfer ve ekstra dahil). Yeni rezervasyonda
  taban tur bedelidir.
- İndirim, toplamı 0'a kadar indirebilir (ücretsiz). Tek sınır kalan bakiyedir.
- İptal talebi bekleyen kayda indirim yapılabilir.
- İndirim otomatik onay vermez.
- Yolcu çıkarmada indirim, çıkan yolcuların payına yazılmaz; tamamı kalanlarda kalır. Bu
  yüzden kesinti indirimsiz pay üzerinden hesaplanır.
- Özel iş formuna alan eklenmez; özel işte indirim karttan yapılır.
