# Özel iş ve ekstra kalem — tasarım

Tarih: 2026-12-08 · Durum: onay bekliyor (gözden geçirme sonrası güncellendi)

## Amaç ve neden

Rota Kars'ta standart dışı işler sistemin dışında yürüyor:

- **Transfer** yalnız sabit tablodan fiyatlanıyor (3 nokta × 2 varış yeri × 4 kişi kademesi,
  `server/transfer.mjs`). Tek kişilik özel bir transfer, başka bir adres, bekleme, ara durak ya da
  farklı araç sisteme girilemiyor.
- **Araç kiralama** yalnız bir talep formu (`RequestForm` kind `vehicle`); panele düşüyor, sonrası
  telefonda/WhatsApp'ta yürüyor; fiyatı, tahsilatı, bileti olan bir kayda dönüşmüyor.
- **Mevcut tur rezervasyonuna** sonradan istenen özel transfer, konaklama gibi kalemler
  eklenemiyor; tutar ve tahsilat dışarıda takip ediliyor.

Acente bu işlere **serbest fiyat** biçip sistemin içinde yürütmek istiyor: kayıt, bilet, ödeme
bağlantısı, tahsilat, iptal/iade ve muhasebe tek yerde.

## Hedefler

1. **Özel iş**: panelden, turdan bağımsız, serbest alanlı ve serbest fiyatlı bir kayıt
   (özel transfer, kiralık araç, diğer). Mevcut rezervasyon altyapısında yaşar.
2. **Ekstra kalem**: mevcut bir tur rezervasyonuna (ve özel işe değil, bkz. kapsam dışı) serbest
   fiyatlı kalem ekleme / düzenleme / silme (özel transfer, konaklama, diğer). Toplam, kapora ve
   bakiye kendiliğinden güncellenir.
3. Her iki durumda müşteri bilette ve e-postada kalemleri görür, farkı mevcut ödeme
   bağlantısıyla kartla öder.

## Kapsam dışı (non-goals)

- Müşterinin sitede kendi kendine özel iş satın alması veya fiyat görmesi. Özel iş yalnız
  panelden açılır.
- Müşteriye "teklif kabul" sayfası (yaklaşım C). İleride A'nın üstüne eklenebilir.
- Tam bir özel iş sözleşmesi / ön bilgilendirme metni. Yalnız ödeme sayfasındaki onay kutusu
  için kısa bir metin yazılır (bkz. 4); o da yayına çıkmadan kullanıcıya gösterilir.
- Online transfer satışını açmak (canlıda bilerek kapalı; ayrı onay bekliyor).
- U-ETDS bildirimi otomasyonu (online transferde olduğu gibi elle).
- Özel işe ekstra kalem eklemek: özel işin fiyatı zaten serbesttir, düzenlenebilir.
- Mobil (Capacitor) yönetim uygulamasına özel ekran; uygulama paneli web'den kullandığı ölçüde
  kendiliğinden gelir.

## Kaçınılacaklar (anti-goals)

- Mevcut rezervasyonun tutar hesabını bozmak: yolcu ekleme/çıkarma, sefer değiştirme, kupon,
  iptal kesintisi ve transfer hesapları ekstra eklenince yanlış toplam üretirse iş başarısızdır.
- Online transferin ~70 `kind === "transfer"` ayrımını özel iş için kopyalayıp ikinci bir paralel
  dal açmak.
- Müşteriye kullanıcının görmediği/onaylamadığı hukuki metin göstermek. Özel işin ödeme onay
  metni ve "iptalde iade edilmez" ibaresi PR'da kullanıcıya ayrıca gösterilir.

## Kısıtlar

- Tutarlar kuruş cinsinden tamsayı (mevcut düzen: `total`, `deposit`, `transfer_amount`).
- Kayıtlar `reservations` koleksiyonunda; tahsilat `payment_ledger`; denetim
  `reservation_audit`. Tek düğümlü Mongo'da işlem geri alınamayabilir (bkz.
  `adminReserve` yorumu) — mevcut `tx` + telafi düzeni izlenir.
- Toplam formülü bugün birkaç yerde açıkça yazılıdır:
  `total = subtotal − discount + transfer_amount + cancellation_fee`
  (`server/workflow.mjs`: yolcu ekleme planı, `removalPlan`, sefer değiştirme; ayrıca
  `oldSubtotal = r.subtotal ?? r.total − transfer + kept − fee` geri düşüşü). Ekstra tutarı her
  birine aynı biçimde girmelidir.
- Canlıda gerçek tahsilat var (VakıfBank). Kart ödemesi yalnız acentenin gönderdiği ödeme
  bağlantısıyla olur (`/api/admin/reservations/:reference/payment-link`), bugün panelden açılan
  tur rezervasyonlarında olduğu gibi. Ödeme sayfasında (`/odeme/bakiye/:token`) müşterinin
  işaretlemesi zorunlu bir onay kutusu vardır; sunucu kart adımını onaysız açmaz
  (`payments.mjs` `card()` → `consents_at`). Bu kutu bankanın ödeme düğmesi yanında aradığı
  onaydır ve korunur. Kutunun bağlandığı belgeler bugün turdan gelir (`serviceFor()`); seferi
  olmayan kayıtta tur yoktur ve sayfa genel tur koşullarına (`/bilgilendirme`) düşer.
- Kullanıcıya dönük her metin Türkçe; site İngilizce de sunuyor (`src/lib/en/*`, `lang`), müşteri
  yüzündeki yeni metinlerin İngilizcesi de eklenir.
- Testler `node --test tests/*.test.mjs` (replset + standalone).

## Yaklaşımlar

|                 | Yaklaşım                                                                                           | Artısı                                                                                           | Eksisi                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| **A (seçildi)** | Panelde "Özel iş" kaydı + rezervasyona ekstra kalem; ikisi mevcut rezervasyon altyapısını kullanır | Her standart dışı işi karşılar; bilet, ödeme bağlantısı, tahsilat, iptal/iade yeniden kullanılır | Müşteri sitede kendi fiyat göremez; her iş panelden açılır                                                |
| B               | Mevcut transfer rezervasyonuna "fiyatı elle değiştir"                                              | En küçük iş                                                                                      | Tablodaki 3 nokta/2 varışa sınırlı; kiralık aracı karşılamaz                                              |
| C               | A + müşteriye teklif kabul sayfası                                                                 | Daha profesyonel                                                                                 | İş iki katı (kabul ekranı, geçerlilik süresi, hatırlatma); ödeme bağlantısı aynı işi büyük ölçüde görüyor |

Kullanıcı **A**'yı seçti; ardından mevcut rezervasyona ekstra kalem eklemeyi de istedi.

## Kararlaştırılanlar

### 1. Özel iş

- Panelde **"Yeni özel iş"**. Tür: `private_transfer` (Özel transfer), `vehicle_rental`
  (Kiralık araç), `other` (Diğer).
- Alanlar (hepsi serbest metin/sayı, tablo yok):
  - başlık (zorunlu, ör. "Havalimanı → Ani Ören Yeri, bekleme dahil")
  - başlangıç tarihi + saati (zorunlu); bitiş tarihi/saati (isteğe bağlı — kiralık araçta gün
    sayısı için)
  - alınış yeri (zorunlu), varış/güzergâh (isteğe bağlı)
  - kişi sayısı (zorunlu, ≥1), araç (serbest metin, ör. "VIP Vito, şoförlü")
  - fiyat (zorunlu, serbest, kuruş)
  - ödeme şekli: araçta/elden (`on_tour` karşılığı), kapora, tam — panel tur kaydındaki üç seçenek
  - müşteri: ad (zorunlu), telefon (zorunlu), e-posta (isteğe bağlı), acente notu, müşteriye
    görünen not
  - oluştururken isteğe bağlı tahsilat kaydı ve "hemen onayla" — `adminReserve` gibi
- **Gelen talepten aç**: araç kiralama (ve diğer) talep kaydının detayında "Özel iş oluştur";
  müşteri bilgileri, tarih ve not dolu gelir. Talep durumu ilerletilebilir (mevcut talep durumları).
- Kayıt `reservations` koleksiyonuna seferi ve koltuğu olmadan yazılır (online transfer gibi:
  `departure_id: null`, `seats: []`), kendi `kind` değeriyle. Referans `RK-…`, `ticket_token`,
  `pay_token` aynı düzende.
- Fiyat ve alanlar kayıt açıkken panelden düzenlenebilir; tutar değişirse kapora ve bakiye
  yeniden hesaplanır (ekstra kalemdeki kurallarla aynı: bkz. 2).
- **Kendiliğinden düşme** _(kurucu kararı, kullanıcıya bildirildi)_: özel iş koltuk tutmadığı
  için 24 saatlik `PENDING_HOLD_HOURS` kuralına girmez. Onaylanmamış/ödenmemiş özel iş, hizmet
  başlangıç saatine kadar açık kalır; o saat geçince `expired` olur. Acente istediği an iptal
  edebilir.

### 2. Ekstra kalem (tur rezervasyonu)

- Rezervasyon detayında **"Ekstra ekle"**. Kalem: tür (`private_transfer` Özel transfer,
  `accommodation` Konaklama, `other` Diğer), açıklama (zorunlu, ör. "Kars Otel X, 2 gece, 1 oda"),
  tutar (serbest, kuruş, ≥1), **"iade edilmez"** işareti (varsayılan kapalı), isteğe bağlı tarih.
- Kalem sonradan düzenlenir ya da silinir. Her ekleme/düzenleme/silme denetim kaydına yazılır.
- Yalnız `pending_agency` ve `confirmed` durumundaki kayıtlara eklenir (yolcu ekleme kuralı gibi).
- **Toplam**: `total = subtotal − discount + transfer_amount + extras_amount + cancellation_fee`.
  `extras_amount` kayıtta saklanan kalem toplamıdır; formülün geçtiği her yer (yolcu ekleme,
  çıkarma, sefer değiştirme, `oldSubtotal` geri düşüşü) buna göre güncellenir.
- **Kupon** ekstraya uygulanmaz (transfer gibi).
- **Yolcu ekleme/çıkarma ve sefer değiştirme**: ekstra tutarları aynen kalır.
- **Kapora**: mevcut kural — `on_tour` ise 0, tam ödemeyse yeni toplam, kaporadaysa
  `depositFor(yeni toplam)`.
- **Tutar düşerse** (silme/indirme) ve net tahsilat yeni toplamı aşarsa: işlem engellenmez,
  aşan kısım iade edilebilir tutar olarak gösterilir (yolcu çıkarmadaki `refund` gibi) ve panel
  iadeyi kaydetmeye yönlendirir.
- **Sözleşme** _(kurucu kararı, kullanıcıya bildirildi)_: onayda dondurulan tur sözleşmesi
  (`contract_text`) yolcu eklemede olduğu gibi aynen kalır, yeniden üretilmez. Ekstralar
  müşterinin sonradan istediği ek hizmetlerdir: bilet, e-posta ve ödeme sayfasında sözleşmeden
  ayrı bir "Ek hizmetler" bölümünde kalem kalem gösterilir; ödeme sayfasındaki tutar bu bölümle
  açıklanır.
- Müşteriye **"Rezervasyonunuz güncellendi"** e-postası: kalem, yeni toplam, kalan bakiye ve
  (online ödeme açıksa ve bakiye varsa) ödeme bağlantısı. Panelde e-posta göndermeden kaydetme
  seçeneği olur (telefonla zaten konuşulmuşsa).

### 3. İptal ve iade (kullanıcı kararı: seçenek a)

- **Tur rezervasyonu tam iptal, müşteri isteğiyle**: iade edilebilir kısım (toplam − iade
  edilmez ekstralar) turun mevcut kuralına tabidir (geç iptalde kapora kesintisi bu kısmın
  kaporasıdır). **İade edilmez** işaretli ekstraların tutarı ek kesinti olarak kalır. Toplam
  kesinti net tahsilatı aşamaz.
- **Acente kararıyla (waive) iptal**: bugünkü gibi tam iade önerilir; acente iade tutarını
  değiştirebilir (mevcut ekran).
- **Yolcu çıkarma**: ekstralar etkilenmez, kesinti hesabına girmez.
- **Özel iş iptali**: yalnız acente iptal eder; iade tutarını o an kendisi belirler (mevcut
  admin iptal ekranı). Müşteri Rezervasyonum sayfasından iptal **talebi** gönderebilir, otomatik
  iade hesabı yapılmaz; acente karar verir.

### 4. Müşterinin gördüğü

- **Bilet / Rezervasyonum**: özel iş için tür, başlık, tarih-saat (ve bitiş), alınış, varış,
  kişi, araç, not, tutar, ödenen, kalan. Tur biletinde ekstralar "Ek hizmetler" bölümünde kalem
  kalem ("Konaklama — Kars Otel X, 2 gece · 3.000 TL").
- **"İade edilmez" görünür** _(kullanıcı kararı)_: işaretli kalemin yanında bilette, güncelleme
  e-postasında, PDF'te, ödeme sayfasında ve Rezervasyonum'da "(iptalde iade edilmez)" yazar.
  Rezervasyonum'daki iptal/iade tahmini bu kesintiyi ayrı satırda açıklar ("İade edilmez ek
  hizmetler: X TL").
- **E-postalar**: oluşturma/onay e-postası özel işe uygun içerikle; tur e-postalarında ve PDF'te
  ekstralar kalem olarak.
- **Ödeme sayfası onay kutusu — özel iş** _(kullanıcı kararı: kısa metin)_: kutu ve sunucu
  denetimi (`consents_at`) korunur. Seferi olmayan özel işte genel tur koşullarına düşülmez;
  müşteri şunları onaylar: (1) hizmet özeti — tür, başlık, tarih-saat, alınış/varış, kişi, araç,
  toplam tutar, bu ödemenin tutarı; (2) "Bu özel hizmetin iptal ve iadesi acenteyle birlikte
  belirlenir; iptal talebinizi Rezervasyonum sayfasından, telefonla veya e-postayla
  iletebilirsiniz." gibi tek bir iptal cümlesi; (3) mevcut KVKK aydınlatma bağlantısı. Kesin
  metin PR açıklamasında kullanıcıya gösterilir, onaysız birleşmez. Online transfer (`kind:
"transfer"`) bugünkü transfer metinlerini kullanmaya devam eder.
- **Hukuki metin — tur**: tur rezervasyonunda mevcut sözleşme metni aynen (bkz. 2, sözleşme).

### 5. Panel ve operasyon

- Rezervasyon listesi / operasyon masasında özel işler online transfer gibi tarih-saate göre
  listelenir; ayrı bir filtre ("Özel iş") olur.
- CSV dışa aktarmada özel iş satırı ve tur satırında ekstra özeti.
- Muhasebe/aylık rapor: özel işler "Özel iş" başlığında (türüne göre ayrılabilir); ekstralar
  rezervasyonun toplamında.
- **Yetki** _(kurucu kararı, kullanıcıya bildirildi)_: özel iş açma/düzenleme ve ekstra
  ekleme/düzenleme/silme `operations` rolüne de açıktır (bugün rezervasyonda tahsilat, yolcu
  ekleme/çıkarma ve iptal yetkileri gibi). Karta iade yine yalnız sahip (`OWNER_ONLY` aynen).
  Rehber (`guide`) rolü göremez/değiştiremez.

## Kurucuya bırakılanlar

- Kod düzeni: seferi olmayan kayıtları (`transfer` ve yeni özel iş) tek bir yardımcıyla ayırmak
  (ör. `isService(r)`) ve bugünkü `kind === "transfer"` ayrımlarını gerektiği yerde buna
  genellemek. Yeni `kind` adı (öneri: `custom`).
- Ekstraların kayıttaki biçimi (öneri: `extras: [{ id, type, label, amount, nonRefundable, date,
created_at, created_by }]` + `extras_amount`).
- Uç adları ve şemaları (mevcut `/api/admin/reservations/...` düzeninde).
- Panel bileşenlerinin yerleşimi (mevcut `NewReservation`, `AddPassengersDialog` desenleri).
- İngilizce metinler.
- Test kapsamı: en az tutar formülü (ekle/düzenle/sil, yolcu ekle/çıkar ve sefer değiştirme
  sonrası toplam), iptal kesintisi (iade edilmez ekstra, geç/erken iptal, net tahsilat sınırı),
  özel iş oluşturma/düzenleme/iptal, ödeme bağlantısıyla tahsilat.
