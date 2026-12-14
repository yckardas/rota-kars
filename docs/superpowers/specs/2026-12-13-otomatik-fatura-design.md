# Otomatik fatura (NES e-Arşiv / e-Fatura): tasarım

Tarih: 2026-12-13 · Durum: onaylandı (2026-12-13)

## Amaç ve neden

Bugün faturalar NES Portal'dan elle kesiliyor. Rezervasyon tam ödendiği halde faturası unutulabiliyor, kesmek de her seferinde ayrı bir iş. Bu tasarımla rezervasyonun ödemesi tamamlanınca fatura site tarafından NES API üzerinden kesilecek ve müşteriye NES'in kendi e-postasıyla ulaşacak. Ekip faturanın durumunu panelden izleyecek. Şirket adına fatura isteyen müşteriye vergi numarasıyla doğru belge kesilecek. Bu belge, şirket e-Fatura mükellefiyse e-Fatura, değilse e-Arşiv olacak.

## Kullanıcının verdiği kararlar

- **Kesim anı (2026-12-01):** Fatura rezervasyon başına bir kez kesilir. Kesim, net tahsilatın rezervasyon toplamını karşıladığı anda olur. Online kartla ödeyen müşteride bu an son kart ödemesidir. Kalanı elden (nakit, havale ya da POS) ödeyen müşteride, panele son tahsilatın girildiği andır.
- **Şirket faturası (2026-12-13):** Şirket faturası da kapsama girer. Müşteri şirket adına fatura isteyebilir. Sistem şirketin e-Fatura mükellefi olup olmadığını NES'e sorar ve sonuca göre e-Fatura ya da e-Arşiv keser.
- **Faturadan sonra tutar değişirse (2026-12-13):** Sistem bu durumda yeni belge kesmez ve eskisini iptal etmez. Panel uyarı verir, ekibe bildirim gider. Düzeltmeyi muhasebeci NES Portal'da elle yapar, ardından panelde "düzeltildi" işaretlenir.
- **Kod Peynisar'dan uyarlanır.** Kullanıcı nasıl yapılacağını bize bıraktı. Peynisar'daki canlıda çalışan NES e-Arşiv kodu bu projeye taşınır. Fatura kuyruğa alınır ve arka planda kesilir. e-Fatura kesme kısmı burada yeni yazılır.

## Hedefler

- Tam ödenen her rezervasyonun (tur, online transfer, özel iş) faturası kimse hatırlamak zorunda kalmadan kesilir.
- Bireysel müşteriye e-Arşiv kesilir. Şirkete mükellefiyet durumuna göre e-Fatura ya da e-Arşiv kesilir.
- NES'e ulaşılamazsa iş kendiliğinden yeniden denenir. Kalıcı hatalar panelde anlaşılır bir mesajla görünür ve bildirim üretir.
- Panelde mod seçimi vardır: **Kapalı / Taslak / Direkt**. Taslak modda belge NES'e gönderilir ama muhasebeci NES Portal'da onaylayana kadar resmileşmez.
- Panelde, rezervasyon detayında faturanın durumu, numarası ve PDF'i görünür. "Tekrar dene" ve "Faturası elle kesildi" işlemleri de buradadır.
- Fatura kesildikten sonra rezervasyon tutarı değişirse ya da rezervasyon iptal edilirse panel uyarı gösterir ve bildirim gönderir.
- Müşteri faturayı NES'in e-postasıyla alır. Rezervasyon sayfasında da "Faturayı indir" bağlantısı olur.
- `NES_API_KEY` tanımlı değilse sistem kuru çalışır. Fatura hazırlanır ve panelde görünür ama NES'e gitmez. Bu, U-ETDS'deki kuru çalışma düzeninin aynısıdır.

## Hedef olmayanlar

- Kesilmiş faturayı otomatik düzeltmek: iptal, iade faturası ya da fark faturası kesmek. Bunlar elle yapılır (kullanıcı kararı).
- Kapora için ayrı fatura (avans faturası) kesmek.
- Özelliğin açılmasından önce tam ödenmiş rezervasyonlara geriye dönük fatura kesmek. O faturalar zaten elle kesildi.
- Bireysel müşteriden adres ya da T.C. kimlik numarası istemek.
- Online transfer, özel iş ve tur dışında yeni bir satış türü eklemek.

## Olmaması gerekenler (anti-hedefler)

- Aynı rezervasyona iki otomatik fatura kesilmesi. Çift tık, yeniden deneme, yanıtın kaybolması ya da iki sunucu örneği buna yol açmamalı.
- Faturanın ödenecek tutarı (`PayableAmount`) ile rezervasyon toplamı arasında 1 kuruşluk bile fark olması.
- e-Fatura mükellefi bir şirkete e-Arşiv kesilmesi. Bu cezalı bir durumdur. Mükellefiyet sorgusu belirsiz sonuç verirse hiçbir belge kesilmez ve kayıt "elle kesin" olarak işaretlenir.
- NES'teki bir sorun yüzünden ödeme kaydının, kart ödemesi dönüşünün ya da panel tahsilatının bozulması ya da yavaşlaması. Fatura işi tahsilattan tamamen bağımsızdır.
- NES anahtarının tarayıcıya, loglara ya da repoya düşmesi.
- Yolcuların T.C. kimlik numaralarının faturada kullanılması. Bu numaralar U-ETDS için alınıyor; faturada kullanmak KVKK açısından yeni bir amaç olur.

## Kısıtlar

- **NES API:**
  - Adresler: test için `https://apitest.nes.com.tr`, canlı için `https://api.nes.com.tr`. Kimlik doğrulama `Authorization: Bearer <anahtar>` başlığıyla yapılır.
  - e-Arşiv kesme: `POST /earchive/v1/uploads/document`, multipart olarak gönderilir.
    - `File` alanı UBL-TR 2.1 XML'dir, en çok 1 MB.
    - Diğer alanlar: `IsDirectSend`, `PreviewType`, `SourceApp`, `AutoSaveCompany`, `SourceAppRecordId`.
    - Yanıtta `uuid` ve `documentNumber` döner.
  - e-Arşiv durum, PDF ve iptal uçları: `GET /earchive/v1/invoices/{uuid}`, `.../pdf`, `POST /earchive/v1/invoices/email/send`.
  - e-Fatura: modülü `/einvoice/v1/...`. Mükellef sorgusu `GET /einvoice/v1/users/{VKN|TCKN}/Pk` ile yapılır: mükellefse 200 ve posta kutusu etiketi döner, değilse 404.
  - Kaynak: developer.nes.com.tr ve oradaki OpenAPI şemaları. Ayrıntılar Peynisar'daki `src/nes.ts` dosyasında da var.
- **Peynisar'daki hazır kod** (`/Users/yck/peynisar`):
  - Tasarım ve plan: `docs/superpowers/specs/2026-12-01-nes-e-arsiv-fatura-design.md`, `docs/superpowers/plans/2026-12-02-nes-e-arsiv-fatura.md`.
  - Kod: `src/nes.ts` (NES istemcisi), `src/e-archive-ubl.ts` (XML üretimi), `src/e-archive.ts` (kuyruk ve durumlar).
  - Testler: `tests/nes.test.ts`, `tests/e-archive-ubl.test.ts`, `tests/e-archive-admin.test.ts`.
  - O proje TypeScript, bu proje `.mjs` ve zod kullanıyor. Kod birebir kopyalanmaz, uyarlanır.
- **Tahsilat tek noktadan geçer.** Online VakıfBank ödemesi, panel tahsilatı ve paneldeki yeni rezervasyonla girilen ödeme hep `workflow.payment()` (`server/workflow.mjs`) üzerinden `payment_ledger` koleksiyonuna yazılır.
  - `parse()` bu koleksiyondan `net_paid`, `balance_due` ve `payment_state` değerlerini türetir.
  - "Tam ödendi" anı bugün de yakalanıyor: `updated.net_paid >= updated.total` olunca davet ödülü veriliyor.
- **Toplam tam ödemeden sonra da değişebilir.** Toplam şu formülle hesaplanır: tur bedeli − kupon indirimi + transfer + iptal bedeli + ekstralar − elle indirim (`workflow.mjs`, yaklaşık 354. ve 1162. satırlar). Değiştiren işlemler:
  - yolcu ekleme ve çıkarma,
  - ekstra ekleme ve silme,
  - elle indirim ekleme ve kaldırma,
  - tarih ya da sefer değişikliği,
  - kısmi ya da tam iptal.

  Toplam düşünce, yeni bir ödeme gelmeden de rezervasyon "tam ödendi" durumuna geçebilir.
- **Rezervasyon türleri:** sefere bağlı tur, online transfer (`kind: "transfer"`, `server/transfer-api.mjs`) ve panelden açılan özel iş (`kind: "custom"`, `server/custom-job.mjs`).
- **Ekstra kalem türleri** (`server/extras.mjs`): `private_transfer`, `accommodation`, `other`.
- **Satıcı bilgileri sabittir:** `server/catalog.mjs` içindeki `business` (unvan, vergi no 7351872966, Kars V.D., adres).
- Fiyatlar kuruş cinsinden tam sayı olarak tutulur ve KDV dahil kabul edilir. Bunu muhasebeci teyit etmeli.
- **İşletme ayarları** `site_content` koleksiyonunda anahtar/değer olarak tutulur (`server/content.mjs`). Arka plan işleri `server/index.mjs` içinde 30 saniyede bir dönen `jobs` döngüsündedir. Bildirim kuyruğu deneme, kiralama ve artan bekleme düzeniyle çalışır (`server/notifications.mjs`).
- **Kişisel veriler** `pii` yardımcısıyla şifrelenerek saklanır. Örnekler: `pickup_address`, `customer_note`, yolcu kimlikleri.
- Site Türkçe ve İngilizce. Müşteriye görünen yeni metinlerin İngilizcesi de yazılır.
- Yasal metinlerde (`server/legal.mjs`, ön bilgilendirme ve hizmet sözleşmesi) bugün "Fatura, ödeme kaydedildikten sonra rezervasyon sahibi adına düzenlenir." cümlesi var.

## Değerlendirilen yollar

| Yol | Ne | Artı | Eksi |
|---|---|---|---|
| **A. Peynisar kodunu uyarla, kuyrukla arka planda kes (seçildi)** | Tam ödemede fatura kaydı sıraya girer, `jobs` döngüsündeki işleyici NES'e gönderir | Canlıda denenmiş kod; NES kesintisi ödemeyi etkilemez; yeniden deneme ve çift fatura kilidi hazır | e-Fatura kısmı ve tutar değişikliği uyarısı yeni yazılır |
| B. Ödeme anında NES'i doğrudan çağır | `payment()` içinde senkron yükleme | Kuyruk yok | NES yavaşsa ödeme dönüşü takılır, yeniden deneme yok; anti-hedefe aykırı |
| C. İki proje için ortak NES paketi | Peynisar ve Rota Kars aynı paketi kullanır | Tek kod | Farklı diller (TS / mjs), sürüm ve yayın düzeni gerekir; şimdilik fazla iş |
| D. Hazır kütüphane (ör. `json2ubl-ts`) | XML'i üçüncü taraf paket üretir | Daha az kod | Doğrulanmamış bağımlılık; Peynisar'daki üretici zaten çalışıyor |

Seçilen yol A. Kullanıcı nasıl yapılacağını bize bıraktı. B, anti-hedefe aykırı olduğu için elendi. C ve D, mevcut kodun zaten çalışıyor olması nedeniyle gereksiz.

## Tasarım

### Fatura bilgisi (rezervasyonda)

- Rezervasyona `invoice_info` eklenir. Alanlar:
  - `type`: `individual` ya da `company`. Varsayılan `individual`.
  - Şirket için `title` (unvan), `tax_no` (10 haneli VKN ya da şahıs şirketinde 11 haneli TCKN), `tax_office` ve adres (`address`, `district`, `city`).
- Bireyselde ek alan yoktur. Alıcı rezervasyon sahibidir (`r.name`, `r.email`).
- **Doğrulama:** VKN için 10 hane ve sağlama algoritması, TCKN için mevcut `tcknValid` kullanılır. Unvan, vergi dairesi, il ve ilçe zorunludur.
- **Saklama:** `invoice_info` şirket bilgisi içerir; şahıs şirketinde TCKN ve adres de olabilir. Bu yüzden mevcut `pii` yardımcısıyla şifreli saklanır *(kurucu kararı)*.
- **Alanların bulunduğu yerler:**
  - online tur rezervasyon formu (`src/pages/Booking.tsx`, sunucuda `bookingSchema`),
  - online transfer formu (`transfer-api.mjs` şeması),
  - panelde yeni rezervasyon (`NewReservation.tsx`) ve özel iş (`CustomJobDialog.tsx`),
  - panelde mevcut rezervasyon için "Fatura bilgisini düzenle".
- **Formda görünüş:** "Şirket adına fatura istiyorum" kutusu işaretlenince alanlar açılır.
- **Düzenleme kuralı:** Fatura kesilene kadar panelden değiştirilebilir. Kesildikten sonra kilitlenir; değişiklik isteği elle yürür.

### Fatura kaydı

- `invoices` adında yeni bir koleksiyon açılır. `reservation_id` üzerinde benzersiz indeks olur; böylece rezervasyon başına tek otomatik fatura kesilebilir. Kayıt alanları:
  - `status`: `queued` | `sending` | `dry` | `draft` | `issued` | `manual` | `failed` | `manual_issued` | `pre_launch`
  - `doc_type`: `earsiv` | `efatura`
  - `env`: `test` | `production`
  - `mode`: `draft` | `direct`
  - `uuid` (ETTN): rezervasyon kimliğinden deterministik olarak türetilir
  - `number`
  - `total`: faturalanan tutar
  - `lines`: kalem dökümü; ne faturalandığının anlık görüntüsü
  - `buyer`: alıcı anlık görüntüsü
  - `attempts`, `next_attempt_at`, `lease_until`, `last_error`
  - `issued_at`, `created_at`
  - `correction`: `{ total, note, by, at }` ya da `null`
- Kuyruk ayrı bir koleksiyon olarak açılmaz; `invoices` kaydının kendisi kuyruktur. Bildirim kuyruğundaki kiralama ve artan bekleme düzeni aynen kullanılır *(kurucu kararı; Peynisar'daki gibi ayrı kuyruk da kabul)*.
- `invoices` üzerindeki benzersiz indeks `(reservation_id, env)` çiftindedir. Böylece test ortamında açılan kayıt, aynı rezervasyonun canlı faturasını engellemez. Test kayıtları panelde "Test ortamı" etiketiyle görünür. Hiçbir sayıma ve uyarıya girmezler.
- **Ayar:** `site_content` içinde `invoicing` anahtarı tutulur: `{ mode: 'off' | 'draft' | 'direct', startsAt: { test, production }, vat: { tour_domestic, tour_abroad, transfer, accommodation, vehicle_rental, other, cancellation_fee } }`.
  - `startsAt` ortam başına tutulur. O ortamda modun ilk kez kapalıdan açığa geçtiği andır. Mod kapatılıp yeniden açılırsa ileri alınır.
  - Her KDV kalemi `{ rate, exemption_code }` biçimindedir. Oran yüzde olarak tutulur. Oran 0 ise istisna kodu zorunludur ve XML'e `TaxExemptionReasonCode` olarak yazılır. Peynisar'daki üretici 0 oranı reddediyor; bu destek burada eklenir.
  - Yurt içi ve yurt dışı tur ayrı oran alır. Tur kataloğunda yurt dışı turlar `abroad: true` ile işaretli (Tiflis, Büyük Azerbaycan vb.).
  - Değerleri muhasebeci verir; başlangıçta boştur. Herhangi bir oran boşken mod açılmaz. Panel buna izin vermez.
- **Açılış işaretlemesi:** Bir ortamda mod ilk kez açılınca (`startsAt` yazılırken) o an tam ödenmiş, iptal edilmemiş her rezervasyon için `pre_launch` durumlu bir kayıt açılır. Bu kayıt o anki toplamı tutar. Bu rezervasyonlar sonradan fark ödense bile otomatik faturalanmaz, çünkü faturaları zaten elle kesildi. Toplamları değişirse "Faturadan sonra tutar değişirse" bölümündeki uyarı çıkar. *(Kurucu kararı. Bu olmadan, açılıştan önce tam ödenip sonradan farkı ödenen bir rezervasyona ikinci bir tam fatura kesilirdi.)*

### Ne zaman kuyruğa girer

- Bir rezervasyon şu koşulların hepsi sağlanınca kuyruğa girer:
  - durumu `cancelled` ya da `expired` değil (`no_show` dahildir: tam ödeyip gelmeyen müşteriye de fatura kesilir),
  - `total > 0`,
  - `net_paid >= total`,
  - geçerli ortamda henüz `invoices` kaydı yok (açılış işaretlemesindeki `pre_launch` kayıtları da sayılır),
  - "tam ödendi" anı geçerli ortamın `startsAt`'ından sonra,
  - mod `off` değil.
- **Kontrolün çağrıldığı yerler:**
  - `workflow.payment()` sonrası (online ve panel tahsilatı),
  - toplamı düşüren işlemlerin sonrası (indirim, yolcu çıkarma, ekstra silme, sefer değişikliği, özel iş tutarının düzenlenmesi).
- **Güvenlik ağı:** `jobs` döngüsünde arada bir tarama yapılır. Tarama, `startsAt` sonrası tam ödenmiş ama kaydı olmayan rezervasyonları bulur.
- "Tam ödendi anı" olarak toplamı karşılayan son ödeme kaydının zamanı alınır. Böyle bir ödeme yoksa, yani toplam düşerek karşılandıysa, kontrolün yapıldığı an alınır.
- Kuyruğa alma hatası tahsilat işlemini asla bozmaz. Yakalanır ve loglanır; tarama sonra yakalar.
- Kayıt `upsert` ile değil, `insertIfAbsent` ile açılır. Benzersiz indeks ikinci kaydı engeller.

### İşleyici

`jobs` döngüsüne `store.invoicing.processBatch()` eklenir. NES çağrılarında zaman aşımı kullanılır (ör. 20 sn) ki e-posta kuyruğu beklemesin. İşleyici sırası bir kaydı kiralar ve şu adımları izler:

1. `NES_API_KEY` yoksa XML ve kalemler hazırlanır, kayıt `dry` olur ve iş biter. Kuru kayıtlar anahtar gelince kendiliğinden gönderilmez. Panelden "Şimdi kes" ile tek tek kuyruğa alınabilir.
2. Alıcı şirketse NES'e e-Fatura mükellefi olup olmadığı sorulur:
   - mükellefse (200) belge türü `efatura` olur ve posta kutusu etiketi alınır,
   - mükellef değilse (404) belge türü `earsiv` olur,
   - yetki hatası, zaman aşımı ya da üst üste 3 başarısız sorgu olursa kayıt `manual` olur ve mesajı "Mükellefiyet doğrulanamadı; NES Portal'dan elle kesin" olur. Belirsizlikte belge kesilmez.
3. Bir KDV oranı eksikse kayıt `failed` olur. Bu kalıcı bir hatadır ve kendiliğinden yeniden denenmez. Oran düzeltilince panelden "Tekrar dene" ile devam edilir.
4. Kalemler ve tutarlar hesaplanır (aşağıda). `PayableAmount !== r.total` ise kayıt `failed` olur ve gönderim yapılmaz.
5. UBL-TR XML üretilir. Bu iş bağımlılığı olmayan saf bir fonksiyondur ve Peynisar'daki `e-archive-ubl.ts`'ten uyarlanır.
6. **Çift fatura kontrolü:** Aynı `SourceAppRecordId` ya da aynı `uuid` ile NES'te belge varsa kayıt o belgeyle eşleştirilir ve yeniden yüklenmez. Yükleme `422-15 RECORD_EXISTS` dönerse de aynısı yapılır.
7. Yükleme yapılır. Taslak modda `IsDirectSend=false` gönderilir. Başarıda `uuid`, `number` ve durum (`draft` ya da `issued`) yazılır.
8. Ağ hatası, 429 ya da 5xx gelirse artan beklemeyle yeniden denenir (1, 5, 15, 60 dk, sonra saatlik, en fazla yaklaşık 24 saat). Sonra kayıt `failed` olur. 4xx doğrulama hatasında NES'in mesajı `last_error`'a yazılır ve kayıt `failed` olur.
9. `failed` ve `manual` durumları ekibe bildirim üretir. Mevcut `notifications` kuyruğu ve push düzeni kullanılır; `dedupeKey` fatura başına tutulur.
10. **Taslak takibi:** Açık taslaklar ara ara `GET /invoices/{uuid}` ile yoklanır. Taslak gönderilmişse kayıt `issued` olur ve numara NES'ten okunur. NES'te silinmiş ya da iptal edilmişse kayıt `manual` olur ve kendiliğinden yeniden yüklenmez.
11. **Müşteriye e-posta:** e-Arşivde fatura `issued` olunca, rezervasyonda e-posta varsa NES'in e-posta gönderme ucu çağrılır. NES'te otomatik gönderim ayarı açıksa ikisinden yalnız biri kullanılır; hangisi olacağını kurucu NES ayarına bakarak belirler. e-Faturada belge alıcıya GİB üzerinden ulaşır.

### Kalemler ve tutarlar

- **Kalemler:**
  - **Tur hizmeti:** tur bedeli; turun `abroad` işaretine göre yurt içi ya da yurt dışı tur oranıyla yazılır. Konaklamalı paket turda oda dağılımı tur bedelinin içindedir ve tek kalem yazılır.
  - **Kupon indirimi:** tur kaleminden düşülür, çünkü tabanı tur bedelidir.
  - **Elle indirim:** bütün kalemlere tutarlarıyla orantılı dağıtılır; son kalem kalanı alır. Bunun nedeni, mevcut rezervasyona eklenen elle indirimin yüzde tabanının o anki toplam olması (`discounts.mjs`, `workflow.mjs` `addDiscount`). Transfer ve özel işte de uygulanabiliyor. *(Kurucu kararı; muhasebeci teyit eder.)*
  - **Transfer:** turla birlikte alınan havalimanı/otogar transferi ya da online transfer rezervasyonu tek kalemdir ve transfer oranıyla yazılır.
  - **Ekstralar:** her ekstra kendi kalemidir. `private_transfer` transfer oranıyla, `accommodation` konaklama oranıyla, `other` diğer oranıyla yazılır.
  - **İptal bedeli:** varsa `cancellation_fee` kalemi, iptal bedeli oranıyla yazılır.
  - **Özel iş:** işin açıklamasıyla tek kalem yazılır. Oran iş türüne göre seçilir: `private_transfer` için transfer, `vehicle_rental` için araç kiralama, `other` için diğer (`custom-job.mjs` `CUSTOM_JOB_TYPES`).
- **Tutar hesabı:** Her kalemde KDV dahil tutardan matrah ve KDV ayrılır: matrah = dahil / (1 + oran), KDV = dahil − matrah. Kuruş yuvarlaması satır bazında yapılır.
- **Tutar kilidi:** `PayableAmount` her zaman `r.total` ile birebir eşittir. Bu kural testle kilitlenir.
- **Fatura tarihi ve saati:** belgenin NES'e yüklendiği an kullanılır, kuyruğa girdiği an değil. Böylece geç yüklenen bir belge, yeniden deneme ya da kuru kayıttan sonra serideki numara sırasının gerisine düşmez. Kuyruğa giriş anı ayrıca saklanır. *(Kurucu kararı.)* Taslak modda NES Portal'da onaylanana kadar geçen süre muhasebecinin sorumluluğundadır. Panel 3 günden eski taslakları "uzun süredir onay bekliyor" diye gösterir.

### UBL-TR içeriği (özet)

- **e-Arşiv:** `ProfileID` `EARSIVFATURA`, `InvoiceTypeCode` `SATIS`, para birimi TRY. `SEND_TYPE` her zaman `ELEKTRONIK` *(kurucu kararı)*. E-postası olmayan müşteriye PDF panelden WhatsApp ile iletilir. Bunun yeterli olup olmadığı muhasebeciye sorulur (aşağıda).
- **e-Fatura:** `ProfileID` `TEMELFATURA` *(kurucu kararı: ticari faturadaki 8 günlük kabul/ret akışına girmemek için; muhasebeci aksini derse ayar olur)*. Alıcı posta kutusu etiketi mükellef sorgusundan gelir.
- **Satıcı:** `catalog.mjs` içindeki `business` (unvan, VKN, vergi dairesi, adres, telefon, e-posta). "NES bağlantısını test et" ekranı, NES hesabındaki VKN ile bu bilgiyi karşılaştırır. Uyuşmazsa mod açılmaz.
- **Alıcı:**
  - bireysel: `r.name`, kimlik `11111111111`, e-posta `r.email`;
  - şirket: `invoice_info` alanları.
- **İnternet satışı bilgileri:** Online oluşturulan rezervasyonlarda web adresi, ödeme şekli, ödeme aracısı (VakıfBank) ve ödeme tarihi yazılır. Ödeme şekli tahsilatlara göre seçilir: kart (`vakifbank`, `pos`) için KREDIKARTI/BANKAKARTI, havale için EFT/HAVALE, nakit için DIGER. Panelden açılan rezervasyonlarda bu alanlar yazılmaz. Hizmet satışında hangilerinin zorunlu olduğu NES'e teyit ettirilir (aşağıda).
- `SourceApp` = `RotaKars`, `SourceAppRecordId` = rezervasyon referansı.

### Faturadan sonra tutar değişirse

- `issued`, `draft` ya da `manual_issued` faturada iki durumdan biri oluşursa düzeltme gerekir:
  - `r.total`, faturalanan (ya da son düzeltmede yazılan) tutardan farklıdır,
  - rezervasyon `cancelled` olmuştur.
- Bu durum `parse()` içinde türetilir (`invoice_needs_correction`). Toplamı değiştiren ya da iptal eden işlemlerin sonunda bildirim kuyruğuna bir uyarı yazılır. `dedupeKey` rezervasyon ve yeni tutara göre tutulur.
- Panel uyarısı örneği: "Faturada 4.000,00 TL var, rezervasyon şimdi 3.200,00 TL. Düzeltmeyi NES Portal'da yapın." İptalde: "Rezervasyon iptal edildi. Faturayı NES Portal'da iptal edin ya da iade faturası kesin."
- Ekip "Düzeltildi" der ve not yazar (ör. iade faturası no). `correction = { total: r.total, note, by, at }` kaydedilir ve uyarı kalkar. Tutar yeniden değişirse uyarı yeniden çıkar.
- Fark sonradan ödense bile ek fatura kesilmez.

### Tam ödenmeden kapanan rezervasyondaki tahsilat

- Rezervasyon hiç tam ödenmeden kapanabilir. Örnekler: kaporası alıkonarak iptal edilmesi ya da yalnız kaporası ödenmişken müşterinin gelmemesi (`no_show`). Böyle bir rezervasyonda ortada faturası kesilmemiş bir tahsilat kalır.
- Bunun için otomatik fatura kesilmez. Kullanıcının elle düzeltme kararıyla aynı yol izlenir:
  - Panel, `startsAt` sonrasında `cancelled` ya da `no_show` olmuş, `net_paid > 0` ve `invoices` kaydı olmayan rezervasyonlarda "Faturasız tahsilat: X TL" uyarısı gösterir.
  - Ekibe bildirim gider. Uyarı "Fatura sorunlu" filtresinde de görünür.
  - Muhasebeci faturayı NES Portal'da keser, panelde "Faturası elle kesildi" işaretlenir.
- *(Kurucu kararı. Kullanıcı isterse alıkonan tutar için otomatik fatura sonraki adım olabilir.)*

### Arayüz

- **Müşteri formu:** "Şirket adına fatura istiyorum" kutusu ve şirket alanları. Türkçe ve İngilizce.
- **Panel, rezervasyon detayı, Fatura kartı:**
  - durum etiketi: Sırada / Kuru (anahtar yok) / Taslak, NES'te onay bekliyor / Kesildi / Hata / Elle kesilmeli / Elle kesildi / Açılıştan önce / Düzeltme gerekli / Faturasız tahsilat / Test ortamı,
  - belge türü (e-Arşiv / e-Fatura), numara, tutar,
  - "PDF": sunucu üzerinden çekilir, WhatsApp'tan paylaşmak için,
  - hata metni ve "Tekrar dene",
  - "Faturası elle kesildi": numara girilir, kayıt `manual_issued` olur ve bir daha kesilmez,
  - "Fatura bilgisini düzenle" (kesilmeden önce),
  - kuru kayıtta "Şimdi kes".
- **Panel, rezervasyon listesi:** "Fatura sorunlu" filtresi (`failed`, `manual`, düzeltme gerekli, faturasız tahsilat, uzun süredir onay bekleyen taslak).
- **Panel, ayarlar, Fatura kartı:**
  - mod (Kapalı / Taslak / Direkt),
  - KDV oranları,
  - "NES bağlantısını test et": anahtar geçerli mi, ortam, NES hesabının VKN'si, kontör bilgisi,
  - anahtar durumu ("NES anahtarı tanımlı değil").
- **Müşteri rezervasyon sayfası:** Fatura `issued` ise "Faturayı indir" bağlantısı görünür. `GET /api/reservations/:reference/invoice.pdf` mevcut rezervasyon sorgulama yetkisiyle (üye oturumu ya da sorgulama doğrulaması) çalışır. PDF NES'ten çekilip aktarılır; anahtar tarayıcıya gitmez.

### Ortam değişkenleri

- `NES_API_KEY`: sırdır. Yoksa sistem kuru çalışır.
- `NES_ENV`: `test` ya da `production`, varsayılan `test`.
- Railway'e kullanıcı girer. `.env.example`, README ve `docs/RAILWAY-AND-OPERATIONS.md` güncellenir. Bu sonuncudaki "mali e-fatura değildir" notu yeni duruma göre yazılır.

### Yasal metinler

Ön bilgilendirme formu ve hizmet sözleşmesindeki fatura cümlesi şöyle güncellenir: "Fatura, ödeme tamamlandığında rezervasyon sahibi adına ya da talep edilmişse belirtilen şirket adına elektronik olarak düzenlenir." KVKK aydınlatma metnine şirket fatura bilgileri eklenir. Metin değişiklikleri yayından önce kullanıcıya gösterilir.

## Açılış (geçiş)

1. `NES_API_KEY` olmadan yayına çıkılır. Mod kapalıdır; panel ve form hazırdır.
2. Test anahtarı ve `NES_ENV=test` ile mod Taslak'a alınır. Gerçek rezervasyonlar test ortamında denenir: bireysel, mükellef olmayan şirket, mükellef şirket. Bu aşamada muhasebeci gerçek faturaları NES Portal'dan elle kesmeye devam eder. Test kayıtları canlıyı etkilemez.
3. Canlı anahtar ve `NES_ENV=production` girilir, mod Taslak'ta bırakılır. Canlının `startsAt`'ı bu an yazılır ve açılış işaretlemesi çalışır. O ana kadar tam ödenmiş her şey `pre_launch` olur. İlk hafta muhasebeci her taslağı NES Portal'da onaylar. Kaporası açılıştan önce alınmış rezervasyonlar tamamlanınca otomatik faturalanır. Muhasebeci bunlardan birine önceden elle fatura kestiyse taslağı siler ve "Faturası elle kesildi" işaretler.
4. Sonra mod Direkt'e alınır. Açılış günü muhasebeciye şu söylenir: "Bu saatten sonra tam ödenenleri sistem kesiyor." Yanlışlıkla elle de kesilen olursa taslak silinir ve "Faturası elle kesildi" işaretlenir.

## Kurucuya bırakılanlar

- UBL-TR XML'in alan alan şablonu. GİB kılavuzu, NES'in örnek XML'i ve test ortamındaki önizleme ucuyla doğrulanır.
- e-Fatura yükleme ucunun tam yolu ve alanları (NES einvoice şeması).
- ETTN'nin rezervasyon kimliğinden türetilme yöntemi.
- Geri çekilme süreleri, taslak yoklama aralığı ve tarama sıklığı.
- `jobs` döngüsünde mi, ayrı bir zamanlayıcıda mı çalışacağı. NES yavaşlığı e-posta kuyruğunu bekletmemeli.
- **Testler:**
  - kalem dağıtımı ve yuvarlama, `PayableAmount = total` kilidi,
  - XML üretimi (anlık görüntü), e-Arşiv ve e-Fatura,
  - çift fatura kilitleri,
  - mükellefiyet belirsizliğinde `manual`,
  - kalıcı ve geçici hata ayrımı,
  - kuru çalışma, mod kapalı,
  - `startsAt` öncesini atlama,
  - toplam düşünce kuyruğa girme,
  - düzeltme uyarısı ve "düzeltildi".

  NES istemcisi testlerde sahte sunucuyla çalışır (`node:test`, mevcut `tests/*.test.mjs` düzeni).

## Açık bilgiler (muhasebeci / NES)

- **KDV oranları:** yurt içi tur, yurt dışı tur, transfer, konaklama, araç kiralama, diğer ve iptal bedeli. 0 olanların istisna kodları da gerekir. Fiyatların KDV dahil olduğu teyit edilmeli. Seyahat acentesi olarak tur bedelinde özel bir matrah uygulaması var mı? Yurt dışı turun Türkiye'de geçen kısmı ayrı kalemle mi yazılmalı? Öyleyse tur başına bölme ayarı eklenir ve bu belge güncellenir.
- **Elle indirim:** Kalemlere orantılı dağıtılması uygun mu?
- **NES fatura serileri:** e-Arşiv ve e-Fatura için tanımlı seriler (ör. "RKS").
- **Bireysel müşteride adres:** Adres sorulmuyor. UBL alıcı adresi için il/ilçe ne yazılsın? Öneri: "Türkiye", il ve ilçe zorunluysa hizmetin verildiği "Kars / Merkez".
- **Yabancı bireysel müşteride alıcı kimliği:** Öneri `11111111111`.
- **İnternet satışı alanları:** Tur gibi bir hizmet satışında hangileri zorunlu? Telefonla alınan rezervasyonda yazılmalı mı? (NES entegrasyon: entegrasyon@nesbilgi.com.tr)
- **NES otomatik e-posta ayarı:** açık mı? Konu ve başlık ne olsun?
- **e-Fatura senaryosu:** temel mi, ticari mi? Öneri: temel.
- **E-postası olmayan müşteri:** Panelden girilen bazı rezervasyonlarda e-posta yok. Elektronik gönderim tipiyle kesilip PDF'in WhatsApp'tan iletilmesi uygun mu, yoksa kâğıt gönderim mi seçilmeli?
- **İstisna faturası:** %0 KDV'li (istisna) kalemlerde fatura tipi SATIS mı ISTISNA mı olmalı; hizmet ihracatı için istisna kodu (ör. 302)?
