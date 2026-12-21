# Railway hazırlığı ve acente operasyonları

Veritabanı **MongoDB**'dir ve Railway'in varsayılan, **tek düğümlü** Mongo servisiyle çalışır; `--replSet` veya ek başlatma komutu gerekmez.

- **Tek düğüm (Railway varsayılanı):** Rezervasyon, koltuk kilidi, kupon ve ödeme işlemleri uygulama içinde sıraya alınır; aynı anda tek işlem çalışır. Her işlem yazmadan önce tüm kontrolleri yapar, böylece hata durumunda yarım kayıt kalmaz. Bu güvence **uygulamanın tek kopya çalışmasına** dayanır: `railway.toml` içinde `numReplicas = 1` kalmalı, Railway'de uygulama servisini yatay ölçeklemeyin.
- **Replica set:** Mongo ileride replica set olarak çalıştırılırsa uygulama bunu kendisi algılar ve gerçek Mongo transaction'ı kullanır.

`/api/health` yanıtındaki `mode` alanı hangi modda çalışıldığını gösterir (`serialized` = tek düğüm, `transactions` = replica set).

## Railway'de MongoDB

1. Railway projesine **MongoDB** servisini ekleyin (varsayılan ayarlarla; başlatma komutunu değiştirmeyin).
2. Uygulama servisinin **Variables** alanına Mongo servisinin bağlantı değişkenini referansla verin:

   ```dotenv
   MONGO_URL="${{MongoDB.MONGO_URL}}"
   MONGODB_DB=rota-kars
   ```

   Referanstaki servis adı (`MongoDB`) Railway'deki Mongo servisinizin adıyla aynı olmalıdır. Uygulama adrese `authSource=admin` ekler. Çözülmemiş `${{...}}` ifadesi açık hata verir. Bağlantı adresini loglara yazmayın.
3. **Yedek:** Railway'in kendi Mongo yedeği ücretli planda. Uygulama bunun yerine her gece kendi yedeğini alır (aşağıda "Gece yedeği"). İlk kurulumda bir kez de elle alın: `mongodump --uri "$MONGO_PUBLIC_URL" --archive=rota-kars-$(date +%F).gz --gzip`.

İndeksler (benzersiz e-posta, rezervasyon referansı, ödeme işlem referansı vb.) uygulama açılışında otomatik oluşturulur; ayrıca migration komutu yoktur.

Ek değişkenler: güçlü benzersiz `ADMIN_PASSWORD`, `SITE_URL` ve `PUBLIC_BASE_URL=https://firmanin-domaini`, `TRUST_PROXY=1` (tek güvenilir reverse proxy), `PAYMENT_PROVIDER=disabled`. `PORT` Railway tarafından verilir, sunucu `0.0.0.0` dinler. Gerçek üretimde `DEMO_MODE` ve `SEED_DEMO` kapalı kalmalıdır; örnek seferler otomatik eklenmez.

## Gece yedeği (Cloudflare R2)

Uygulama her gece 03:00'ten (Türkiye saati) sonra veritabanının tamamını dışa aktarır, gzip ile sıkıştırır, AES-256-GCM ile şifreler ve ayrı bir S3 uyumlu depoya yazar. Yazdığı dosyayı geri okuyup açarak doğrular. Deploy ya da yeniden başlatma günü kaçırtmaz: 10 dakikada bir bakılır, bugünün yedeği yoksa alınır. Hata olursa saatte bir yeniden dener ve yöneticilere günde bir bildirim (uygulama + acente e-postası) gönderir.

- **Saklama:** son 7 gün, son 4 haftanın her birinden en yenisi, son 12 ayın her birinden en yenisi (en fazla ~23 dosya). Bugünkü boyutlarla bir dosya birkaç yüz KB; 10 GB ücretsiz R2 kotası yıllarca yeter.
- **Değişkenler (uygulama servisi):** `BACKUP_ENDPOINT` (`https://<hesap-id>.r2.cloudflarestorage.com`), `BACKUP_ACCESS_KEY_ID`, `BACKUP_SECRET_ACCESS_KEY` (R2 → Manage API tokens, yalnız bu bucket'a "Object Read & Write"), `BACKUP_BUCKET`, `BACKUP_ENCRYPTION_KEY` (`openssl rand -base64 32`). İsteğe bağlı: `BACKUP_REGION` (varsayılan `auto`), `BACKUP_PREFIX` (varsayılan `rota-kars/`). Hepsi boşsa yedek kapalıdır; bir kısmı girilmişse panelde eksikler yazar. Hatalı bir değer siteyi düşürmez, yedeği kapatır.
- **Anahtar:** `BACKUP_ENCRYPTION_KEY` ve `PII_ENCRYPTION_KEY` parola yöneticisinde de saklanmalı. Railway hesabına erişim kaybolursa yedeği açmanın tek yolu bunlardır; yolcu kimlik numaraları ayrıca PII anahtarıyla şifrelidir.
- **Panel:** Yönetim → Bağlantılar → "Gece yedeği" son yedeğin zamanını, kayıt sayısını ve boyutunu gösterir. Sahip "Şimdi yedekle" ile elle yedek alabilir (ilk kurulumda deneme için).
- **Geri yükleme:** değişkenleri yerelde bir dosyaya (ör. `.env.yedek`, depoya eklemeyin) yazıp:

  ```bash
  node --env-file=.env.yedek scripts/restore-backup.mjs --list
  node --env-file=.env.yedek scripts/restore-backup.mjs --from rota-kars/2026-11-12.rkb --check
  node --env-file=.env.yedek scripts/restore-backup.mjs --from rota-kars/2026-11-12.rkb --to-db rota-kars-geri-yukleme
  ```

  `--check` yalnız açıp sayar. `--to-db` önce ayrı bir veritabanına yükler; dolu koleksiyonların üzerine `--replace` olmadan, canlı veritabanına (`MONGODB_DB`) `--overwrite-live` olmadan yazmaz. Ayda bir `--check` ile son yedeğin açıldığını denemek iyi bir alışkanlıktır.

## Dosya depolama (Railway Storage Bucket)

Yönetim panelinden yüklenen görseller ve videolar (Instagram kapakları/videoları vb.) S3 uyumlu Railway bucket'ında saklanır. Bucket özeldir; dosyalar sitede `/media/<id>.<uzantı>` adresiyle görünür ve bu adres 1 saatlik imzalı bağlantıya yönlendirir. Dosya türü uzantıya değil içeriğe bakılarak belirlenir (JPG, PNG, WebP, AVIF ≤ 8 MB; MP4, WebM ≤ 150 MB); SVG/HTML kabul edilmez.

Uygulama servisinin Variables alanına bucket servisinin değişkenlerini referansla verin (servis adı sizin bucket'ınızın adı, örn. `buffered-basket`):

```dotenv
ENDPOINT="${{buffered-basket.ENDPOINT}}"
REGION="${{buffered-basket.REGION}}"
ACCESS_KEY_ID="${{buffered-basket.ACCESS_KEY_ID}}"
SECRET_ACCESS_KEY="${{buffered-basket.SECRET_ACCESS_KEY}}"
BUCKET="${{buffered-basket.BUCKET}}"
```

`RAILWAY_BUCKET_NAME` S3 API'de kullanılmaz; `BUCKET` kullanılır. Bucket'ın Credentials sekmesi path-style URL istiyorsa `S3_FORCE_PATH_STYLE=true` ekleyin. Bucket tanımlı değilse yükleme düğmesi eksik değişkenleri söyleyen bir hata gösterir; site çalışmaya devam eder.

## Yönetici hesapları ve güvenlik

- **İlk kurulum:** `/yonetim` sayfasında "İlk kurulum" bölümünden `ADMIN_PASSWORD` ile girip **ilk sahip hesabını** (ad, e-posta, en az 12 karakter parola) oluşturun. Hesap oluşturulduğu anda paylaşılan parolayla giriş kapanır.
- **Roller:** *Sahip* (her şey; kullanıcılar, kampanya ayarları, KVKK araçları, denetim kaydı), *Operasyon* (rezervasyon, sefer, tahsilat, talepler, içerik, yolcu listesi), *Rehber* (günlük rapor, sefer listesi, bilet check-in). Son etkin sahip hesabı düşürülemez/kapatılamaz.
- **İki adımlı doğrulama:** Canlıda (`NODE_ENV=production`) zorunludur; her yönetici ilk girişte Google/Microsoft Authenticator vb. ile QR kodu taratır. Kapatmak için `ADMIN_REQUIRE_2FA=0` (önerilmez). Kodunu kaybeden kullanıcının 2FA'sını sahip sıfırlar.
- **Kilitleme:** 5 hatalı giriş hesabı 15 dakika kilitler; IP başına giriş limiti ayrıca uygulanır.
- **Denetim kaydı:** Yönetimdeki her değişiklik ve yolcu listesi (CSV) indirmeleri kim/ne zaman bilgisiyle kaydedilir. IP adresi açık saklanmaz (özet). Kayıtlar 2 yıl tutulur.

## KVKK

- **Rıza kayıtları:** Rezervasyon ve üyelikte aydınlatma onayı; isteğe bağlı ticari ileti izni (varsayılan kapalı) ayrı kaydedilir. Kayıtta e-posta yerine özeti, metin sürümü ve tarih tutulur.
- **Yurt dışı aktarım:** Chatbot, yerelde yanıtlayamadığı soruyu Anthropic'e (ABD) yalnız ziyaretçi onay verirse gönderir; onay yoksa yerel yanıt ve WhatsApp yönlendirmesi kullanılır. Chatbot mesajları saklanmaz.
- **İlgili kişi başvuruları (md. 11):** Üyeler `/hesabim` sayfasından verilerini JSON olarak indirip hesaplarını silebilir. Üye olmayanların başvuruları için yönetimdeki **KVKK** sekmesinden (yalnız sahip) e-postaya göre döküm alınır veya silme yapılır. Yaklaşan turu olan kayıt silinmez; tahsilatı olan rezervasyonlar yasal saklama süresince tutulur, diğerleri anonimleştirilir.
- **Saklama süreleri (günlük otomatik iş):** Ödemesiz iptal/süresi dolmuş ön rezervasyonlar 1 yıl, tahsilatlı kayıtlar 10 yıl sonra anonimleşir; talepler 2 yıl, gönderilmiş bildirimler 90 gün, denetim kaydı 2 yıl sonra silinir. Yolcu T.C. kimlik / pasaport numaraları veritabanında şifreli (AES-256-GCM) tutulur ve tur tarihinden 1 yıl sonra silinir (`RETENTION_PASSENGER_ID_DAYS`). Süreler `RETENTION_*` değişkenleriyle değiştirilebilir.
- **Hukuki not:** Aydınlatma metni ve süreler uygulamayı yansıtır; yayından önce bir KVKK danışmanıyla teyit edilmeli, gerekiyorsa VERBİS kaydı ve ticari ileti için İYS kaydı değerlendirilmelidir.

## Yönetim paneli özellikleri

- **Özet:** Bugün kalkan seferler, onay bekleyenler (süresi yaklaşan önce), iptal talepleri, yeni talepler, 7 günlük doluluk. "Yeni rezervasyon", "Sefer aç", "Bilet okut" kısayolları.
- **Panelden rezervasyon:** Telefon/WhatsApp müşterisi için sefer + koltuk seçimi; ödeme "turda / kapora / tam"; isteğe bağlı tahsilat kaydı ve anında onay. Satışı kapanmış (tarihi geçmemiş) sefere de eklenebilir. Bilet WhatsApp'tan tek tıkla gönderilir. Tek düğümlü Mongo'da işlem geri alınamadığı için önce doğrulanır, hata olursa yazılanlar telafi edilerek silinir.
- **Arama/filtre:** Referans, ad, yolcu adı, e-posta, telefon (farklı yazımlar dahil) ve durum.
- **Toplu sefer:** Tarih aralığı + hafta günleri (en fazla 6 ay / 200 sefer); aynı tur, gün ve saatte sefer varsa atlanır. Sefer planında takvim görünümü.
- **Talepler:** Durum (Yeni / Arandı / Teklif verildi / Rezervasyona döndü / Kapandı) ve kim-ne zaman bilgili not geçmişi.
- **Site içerikleri:** Tur adı, özet, program, dahil/hariç, fotoğraflar, başlayan fiyat (sahip + operasyon); iletişim bilgileri ve WhatsApp numarası (yalnız sahip). Düzenlemeler `site_content` koleksiyonunda tutulur; "Varsayılana dön" ile geri alınır.
- **Aylık rapor:** Tur tarihine göre doluluk/ciro, işlem tarihine göre net tahsilat (nakit/havale); Excel'e aktarma (noktalı virgüllü UTF-8 CSV, formül enjeksiyonu engelli).
- **Bilet okut:** Kamerayla bilet QR'ı okunur, bugünkü onaylı turda "Bindi" işaretlenir (rehber de kullanabilir). Kamera izni yalnız `/yonetim` sayfalarında açıktır.
- **Bu cihazı hatırla:** İki adımlı doğrulaması açık hesaplarda oturum `ADMIN_REMEMBER_DAYS` (varsayılan 14, en fazla 30) gün sürer; aksi halde 8 saat. Hesabım → "Açık oturumlar" ile cihazlar görülür, "Diğer tüm oturumları kapat" ile kaybolan telefonun oturumu kesilir.

## Güvenlik kontrol listesi (yayın öncesi)

- **`TRUST_PROXY=1` zorunlu.** Limitler için istemci IP'si Railway uç sunucusunun her istekte yeniden yazdığı `X-Real-IP` başlığından okunur (`CLIENT_IP_HEADER`, varsayılan `x-real-ip`). Yalnız `req.ip` kullanıldığında Railway'in iç katmanı yüzünden uç sunucunun adresi görünüyordu: aynı uçtan geçen herkes tek kovayı paylaşıyor, yeni bağlantı açan limiti aşıyordu.
- **Form e-postaları:** Talep ve ön kayıt formlarının müşteriye otomatik yanıtı formdaki serbest metni (ad, not) içermez ve bir adrese günde en fazla `FORM_MAIL_PER_DAY` (varsayılan 3) kez gider. Turnstile anahtarları yoksa yayında açılışta uyarı yazılır.
- **Giriş denemeleri:** IP başına (IPv6'da /64 blok), hesap başına (8 hatalı deneme) ve IP'den bağımsız toplam (`LOGIN_GLOBAL_LIMIT`, varsayılan 200 / 15 dk) sınır vardır. Yönetici hesapları yanlış parola veya yanlış 2FA koduyla 5 denemede 15 dk kilitlenir; kilitli ve olmayan hesaplar aynı mesajı alır.
- **Yetki:** Rol kontrolü yolları normalize ederek yapılır ve Express birebir eşleşir (büyük/küçük harf ve sondaki `/` ile sahibe özel uçlara erişilemez).
- **KVKK:** Üye, e-postası doğrulanmadıkça yalnız kendi üyeliğine bağlı kayıtları indirip silebilir; aynı e-postayla yapılmış misafir kayıtları ona verilmez.
- **Koltuk blokajı:** Bir e-postanın onay bekleyen toplam koltuğu `PENDING_SEATS_PER_EMAIL` (12) ile, bekleme süresi `PENDING_HOLD_HOURS` (24) ile sınırlıdır. Kötüye kullanım görülürse bu süreyi kısaltın.
- **Bot koruması (Cloudflare Turnstile):** Cloudflare panelinde Turnstile → Add widget (alan adı: `rotakarsturizm.com`, mod: Managed) oluşturun; `TURNSTILE_SITE_KEY` ve `TURNSTILE_SECRET_KEY` değişkenlerini Railway'e ekleyin. Ön rezervasyon, üyelik ve talep formları token'ı sunucuda Cloudflare'e doğrulatır; Cloudflare'e ulaşılamazsa form kabul edilmez (503). İki değişken boşsa koruma kapalıdır.
- **Meta Pikseli (reklam dönüşü):** Meta Etkinlik Yöneticisi'nde (Events Manager) piksel oluşturun, kimliğini (yalnız rakamlar) Railway'e `META_PIXEL_ID` olarak ekleyin. Boşsa piksel ve çerez bandı hiç görünmez, CSP de değişmez. Tanımlıysa ziyaretçiye çerez bandı çıkar; piksel yalnız "Kabul et"ten sonra yüklenir (KVKK açık rıza). Gönderilen olaylar: PageView, ViewContent (tur sayfası), InitiateCheckout (koltuk ayrıldı / transfer fiyatı), AddPaymentInfo (kart ekranına geçiş), Lead (ödemesiz ön rezervasyon, talep ve ön kayıt formları), Contact (WhatsApp ve telefon tıklaması), Purchase (ödeme sonucu; kalan ödeme sayılmaz). Tutarlar TL. Bilet, ödeme, parola, Rezervasyonum, Hesabım ve yönetim sayfalarında olay gönderilmez; ödeme sonucu sayfası satın alma ölçülmeden önce adresten oturum kimliğini çıkarır (`/odeme/sonuc`). Otomatik olay toplama (autoConfig) kodda kapalı; Etkinlik Yöneticisi'nde "Otomatik gelişmiş eşleştirme" de kapalı tutulmalı (formlardaki e-posta/telefonu Meta'ya gönderir; çerez metninde yok). Çerez politikası ve aydınlatma metnindeki piksel bölümleri yalnız kimlik tanımlıyken görünür.
- **Google Ads dönüşüm etiketi:** Google Ads → Hedefler → Dönüşümler'de "Kodla manuel olarak" oluşturulan dönüşümlerin etkinlik snippet'indeki `send_to: 'AW-…/etiket'` değerinden alınır. Railway'e `GOOGLE_ADS_ID` (ör. `AW-18392742521`) ve `GOOGLE_ADS_LABELS` (`purchase:<etiket>,lead:<etiket>,contact:<etiket>`; en az biri) eklenir. İkisinden biri eksik ya da bozuksa etiket hiç yüklenmez, CSP değişmez. Meta Pikseliyle aynı çerez bandını ve onayı kullanır; bant yalnız biri tanımlıyken de çıkar. Gönderilenler yalnız dönüşümler: `purchase` = Meta'daki Purchase (ödeme sonucu, tutar TL, rezervasyon numarasının özeti `transaction_id`), `lead` = Lead (ön rezervasyon, talep ve ön kayıt formları), `contact` = Contact (WhatsApp / telefon tıklaması). Sayfa görüntüleme ve yeniden pazarlama gönderilmez; Google Ads'te gelişmiş dönüşümler (e-posta/telefon) kapalı tutulmalı. Reklam tıklama kimliği (gclid/gbraid) açılışta yalnız bellekte tutulur, onay gelince `_gcl_aw`/`_gcl_gb` çerezine yazılır; onay geri alınınca `_gcl_*` çerezleri silinir.
- **Bağlantı adresleri:** E-postadaki parola sıfırlama, doğrulama ve bilet bağlantıları yalnız `PUBLIC_BASE_URL`/`SITE_URL`'den kurulur; üretimde Host başlığına güvenilmez (ayarlı değilse `https://rotakarsturizm.com`).
- **Sosyal giriş:** OAuth durumu sunucu belleğinde değil, imzalı ve 10 dk geçerli httpOnly çerezde tutulur; her durum bir kez kullanılabilir (`oauth_used`). İsteğe bağlı `OAUTH_STATE_SECRET` ile imza anahtarı ayrıca verilebilir.
- **Üyelik e-postası:** Kayıt formu, e-posta zaten kayıtlıysa bunu açıkça söyler (kullanıcının giriş yapmaya yönlendirilmesi için bilinçli tercih). Toplu sorgulamayı giriş hız sınırı (IP başına 10 / 15 dk) ve Turnstile engeller; parola sıfırlama her durumda aynı yanıtı verir.
- **CSP:** Üçüncü taraf betik yalnız Turnstile (`challenges.cloudflare.com`); Instagram gönderileri betiksiz iframe ile gömülür. Katalog verisi HTML'e `application/json` olarak, `<`/`>`/`&` kaçışlı gömülür.
- **Herkese açık veride** rehber adı/telefonu yer almaz; çok uzun adresler (>512 karakter) 414 ile reddedilir.
- **Bağımlılıklar:** `npm audit` temiz tutulmalı; derleme araçları yalnız geliştirme bağımlılığıdır.

## Docker ve Railway

- **Yerelde üretim benzeri çalıştırma:** `docker compose up -d --build` → http://localhost:8080. Mongo, Railway'deki gibi tek düğüm olarak `mongo-data` volume'ünde çalışır. Geliştirme sunucusu (`npm run dev`) için `.env` içinde `MONGODB_URI=mongodb://127.0.0.1:27017/` kullanın.
- **İmaj:** Node 24, `node` kullanıcısı, durumsuz (veri Mongo'da). `HEALTHCHECK` `/api/health` uç noktasını çağırır; bu uç nokta Mongo'ya `ping` gönderir, erişilemezse 503 döner.
- **Railway:** `railway.toml` Dockerfile ile derler, tek replika çalıştırır (arka plan bildirim işi ve bellek içi limitler tek süreç varsayar). Uygulama servisine volume gerekmez.
- **Zorunlu değişkenler:** `PII_ENCRYPTION_KEY` (yolcu kimlik numaralarını şifreler; `openssl rand -base64 32`, mutlaka yedekleyin), `ADMIN_PASSWORD`, `SITE_URL` ve `PUBLIC_BASE_URL` (ikisi de `https://alan-adi`), `TRUST_PROXY=1`, `AGENCY_EMAIL` (yeni rezervasyon, iptal ve talep bildirimleri), SMTP alanları. Otomatik fatura için `NES_API_KEY` (gizli; yoksa kuru çalışma) ve `NES_ENV` (`test` veya `production`, varsayılan `test`; başka değer sunucuyu `NES_ENV must be test or production.` hatasıyla durdurur).
- **Kötüye kullanım limitleri:** `SALES_CUTOFF_MINUTES` (varsayılan 60; kalkıştan bu kadar önce online satış kapanır), `GUEST_MAX_SEATS` (4; üyeler dahil tek rezervasyonda en fazla koltuk), `IP_MAX_HELD_SEATS` (20), `HOLD_LIMIT_PER_15MIN` (20), `BOOKING_LIMIT_PER_15MIN` (6). Limitler süreç belleğindedir; bu yüzden tek replika önerilir.
- **Güvenlik başlıkları:** Tüm yanıtlarda `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `X-Request-Id`; yayında ayrıca `Content-Security-Policy` ve HTTPS üzerinde `Strict-Transport-Security`. Hata kayıtları JSON satırı olarak istek kimliğiyle yazılır; Railway log ekranında `requestId` ile aranabilir.
- **Kampanya:** Çark kuponu varsayılan olarak doğrulanmış e-posta ister (`requireVerified: true`). Var olan bir veritabanında ayar yönetim panelinden kontrol edilmelidir.

## Yönetim akışı

- **Sefer planı:** Tur başına gün, saat, fiyat, buluşma, rehber ve araç/kapasite. Kapasite rehber dahil yolcu sayısıdır: 9+1 araçta 1 şoför, 1 rehber ve 8 satılabilir misafir koltuğu vardır. Dolu seferde fiyat/tarih/araç değişikliği engellenir; ayrı sefer oluşturup rezervasyon taşınır. Turun genel satış anahtarı bütün seferlerin üzerinde geçerlidir.
- **Rezervasyonlar:** Dışarıda gerçekleşmiş havale/nakit tahsilatı dekont referansıyla kaydedilir. Acente onayı için seçilen kapora veya tam ödeme tutarı gerekir. Tarih ve koltuk değişimi çakışmada eski kaydı korur; yeni fiyat arşivlenen indirim oranıyla hesaplanır. Yolcu adları ve işlem geçmişi korunur. İptal tahsilat iadesi yapmaz; dışarıda gerçekleşen iade ayrıca kaydedilir. Aynı dekont referansı tekrar tahsilat yazmaz.
- **Günlük operasyon:** Seferler, kapasite, onaylı misafirler, net tahsilat ve iadeler. Yolcu listesi CSV yalnız yönetici oturumuyla indirilir. QR doğrulama sayfası kişisel iletişim verisi yayımlamaz; bugünkü onaylı tura katılım yönetici tarafından kaydedilir. Belgeler tarayıcıdan yazdırılabilir/PDF kaydedilebilir. Bu belgeler mali fatura değildir; mali fatura ayrıca NES üzerinden kesilir (aşağıdaki "Otomatik fatura (NES)" bölümü).
- **Kampanyalar:** Altı eşit olasılıklı çark dilimi, kupon süresi, minimum tutar, tur kapsamı ve e-posta doğrulama koşulu. Yeni kuponlar oluşturuldukları tarihteki süre/kapsamı taşır. Varsayılan davet ödülü arkadaşın tam ödemeli turu tamamlanınca verilir; yönetici tam ödeme olayını seçebilir. Aynı arkadaş için bir kez. Gerçekleşmiş ödüller sonraki iptal/iade işleminde otomatik geri alınmaz; gerektiğinde kampanya politikası ayrıca genişletilmelidir.

## Otomatik fatura (NES)

Her online kart ödemesi için, ödeme alındığı anda rezervasyon sahibi adına (talep edilmişse şirket adına) NES e-Arşiv, e-Fatura mükellefi şirketlerde e-Fatura düzenlenir. Panelde Bağlantılar > "Otomatik fatura (NES)" kartı: mod (Kapalı/Taslak/Direkt) ve kategori başına KDV oranları (yurt içi tur, yurt dışı tur, transfer, konaklama, araç kiralama, diğer, iptal bedeli). Direkt mod yalnız `NES_ENV=production` iken seçilebilir. Rezervasyon kartında "Fatura" bölümü (kart ödemesi başına bir satır) ve "Fatura sorunlu" filtresi vardır; fatura kesilip imzalanınca müşteri "Rezervasyonum" sayfasından her fatura için ayrı "Faturayı indir · {fatura no}" düğmesiyle alır. NES anahtarının e-Arşiv yükleme, iptal ve e-posta yetkileri olmalı (e-Fatura mükellefi şirketler için e-Fatura yükleme de); anahtar doğrudan Railway Variables'a girilir, sohbette paylaşılmaz.

**Kurallar (2026-12-21 kararı; önceki "tam ödenince tek fatura" kuralının yerine geçer)**
- Yalnız siteden VakıfBank sanal POS ile alınan online kart ödemeleri faturalanır. Her kart ödemesine, o ödemenin tutarı kadar ayrı bir fatura kesilir. Kapora kartla ödenirse kapora faturası hemen kesilir; kalan da kartla ödenirse ikinci bir fatura kesilir.
- Nakit, havale/EFT ve ofis POS ödemelerine hiçbir zaman fatura kesilmez. Karışık ödemede yalnız kart kısmı faturalanır.
- 2026-12-21 öncesindeki kart ödemeleri ile o tarihte sırada ya da hatalı (`failed`) olan kayıtlar yeniden gönderilmez; gerekirse muhasebeci elle keser. Bu eski kayıtlar "Kural öncesi" olarak kapatılır, uyarı üretmez.
- Otomatik iptal ya da iade faturası yoktur. Faturası kesilmiş bir kart ödemesi iade edilirse panelde uyarı çıkar ve ekibe bildirim gider. Düzeltme (e-Arşiv iptali ya da iade faturası) NES Portal'da elle yapılır, sonra rezervasyon kartında "Düzeltildi"ye basılır. Uyarı yalnız iade panelde kart iadesi (online) olarak kaydedilirse çalışır: VakıfBank panelinden yapılıp panele nakit ya da havale olarak girilen iade uyarıyı tetiklemez; bu durumda fatura düzeltmesini ekibin kendisi hatırlamalıdır.
- NES'e yüklemesi başlamış eski (rezervasyon başına) kayıtlar "NES Portal'da kontrol edin" olarak işaretlenir. Portalda belge olup olmadığına bakıldıktan sonra "Kontrol edildi" ile kapatılır.
- Mod Kapalı iken alınan kart ödemeleri faturalanmaz ve mod yeniden açılınca da geriye dönük kesilmez; bu faturaları muhasebeci NES Portal'dan elle keser.

**Faturalar bölümü** (panel, Satış grubu): tüm fatura kayıtlarını en yeni üstte listeler. Süzgeçler: tarih aralığı, durum (Kesildi, Taslak, Hata, Elle kesilmeli, Elle kesildi, Sırada, Kuru), belge türü ve arama (referans, müşteri adı, fatura no). Üstte seçili aralığın toplamı görünür: adet, KDV dahil toplam ve KDV toplamı; ayrıca yalnız kesilmiş ve elle kesilmiş faturaların toplamı ("Kesilen faturaların toplamı"; NES Portal onayı bekleyen taslaklar sayılmaz). Bir satıra tıklayınca ayrıntı açılır: kalemler (matrah, KDV oranı, KDV), alıcı bilgisi, ödeme tarihi ve yöntemi, NES belge no ve ETTN, son hata ve PDF. Referansa tıklanınca rezervasyon açılır. "Kural öncesi" kayıtlar varsayılan olarak gizlidir, yalnız bu durum süzgeçte seçilince görünür. Bölümden NES'e işlem yapılmaz; Tekrar dene, "Faturası elle kesildi" gibi işlemler rezervasyon kartında kalır. Faturalar bölümünü yalnız yönetici ve operasyon hesapları görür; rehber hesapları göremez.

**Açılış adımları**
1. `NES_API_KEY` olmadan yayına alın; mod Kapalı kalır.
2. Test anahtarı ve `NES_ENV=test` ile modu Taslak yapın; NES test portalında bireysel, e-Fatura mükellefi olmayan şirket ve e-Fatura mükellefi şirket senaryolarını deneyin. Bu sürede muhasebeci faturaları elle kesmeye devam eder.
3. Canlı anahtar ve `NES_ENV=production` tanımlayın, ardından panelde modu Taslak'ta bırakarak ayarları bir kez kaydedin: Kapalı dışında bir modla kaydetmek üretim başlangıç anını belirler; bu andan önce alınmış kart ödemelerine hiçbir zaman fatura kesilmez, gerekirse muhasebeci elle keser. İlk hafta Taslak'ta kalın; muhasebeci taslakları NES Portal'da onaylar.
4. Sorun görülmezse modu Direkt'e alın.

Modu Kapalı'ya almak otomatik faturayı duraklatır; kapalıyken alınan kart ödemeleri sonradan kesilmez (yukarıdaki kurala bakın). Kapatmadan önce sırada olan kayıtlar mod yeniden açılınca gönderilir.

**Bu değişikliğin canlıya alınması (önemli):** Ödeme başına fatura değişikliğini canlıya alırken önce modu "Kapalı"ya çekin (ya da eski ve yeni konteynerin aynı anda çalışmadığından emin olun), dağıtım bittikten sonra modu önceki değerine geri alın. Aksi hâlde eski konteyner yeni ödeme başına kayıtları alıp rezervasyonun tam toplamı üzerinden fatura kesebilir.

- **Kapalıyken alınan kart ödemeleri otomatik faturalanmaz.** Mod "Kapalı"dan yeniden açılınca başlangıç anı (`startsAt`) o ana alınır; dağıtım sırasında (mod kapalıyken) alınan kart ödemeleri hiçbir zaman otomatik kesilmez. Dağıtımdan sonra Faturalar → Kontrol'de bu aralığa bakın: "Bekliyor"daki ödemelerin faturasını NES Portal'dan elle kesin, sonra Kontrol'de "Yeniden karşılaştır" ile "Kesildi"ye geçtiklerini doğrulayın; "Emin değilim"e düşenleri "Bu fatura" ile onaylayın.
- **Geri dönüş tek yönlüdür.** Yeni sürüm eski benzersiz `reservation_id_1_env_1` indeksini düşürür ve aynı adla benzersiz olmayan bir indeks kurar; eski kod açılışta bu adla benzersiz indeks kurmaya çalışıp hata verir. Sorun çıkarsa eski sürüme dönmeyin, düzeltmeyi ileri alın (roll forward). Eski sürüme dönmek zorunluysa önce modu "Kapalı"ya alın ve `invoices` koleksiyonundaki `reservation_id_1_env_1` indeksini elle düşürün; bir rezervasyonun iki ödeme kaydı oluştuktan sonra benzersiz indeks yeniden kurulamaz.

## E-posta, hesap güvenliği ve bildirimler

`MAIL_FROM`, mutlak `PUBLIC_BASE_URL` ve `RESEND_API_KEY` tanımlanır. Railway bu projede dışarı giden SMTP bağlantılarını zaman aşımına düşürdüğü için (Ekim–Kasım 2026'da tüm denemeler `ETIMEDOUT`) canlıda e-posta Resend'in HTTPS API'siyle gider; `MAIL_FROM` alan adı Resend'de SPF/DKIM kayıtlarıyla doğrulanmalıdır. `RESEND_API_KEY` boşsa yedek olarak `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` kullanılır. Başarısız mesajlarda yönetim panelinde hata kodu (ör. `ETIMEDOUT`, `HTTP_403`) görünür. Gönderim hizmeti tanımlı değilse e-postalar kuyrukta bekler, gönderilmiş sayılmaz. SMTP sağlayıcısında gönderici adresini ve domainin SPF/DKIM kayıtlarını doğrulayın. SMS hizmeti henüz bağlı değildir.

Kayıt sonrası e-posta doğrulaması (24 saat), parola yenileme (1 saat), ön rezervasyon, acente onayı, tarih/buluşma güncellemesi, hareketten önce hatırlatma ve tamamlanan tur sonrası Google yorum isteği kuyruğa yazılır. Arka plan işi 30 saniyede bir kuyruğu işler; geçici hatalarda artan aralıklarla en fazla 5 deneme yapar. Yönetici başarısız mesajı yeniden kuyruğa alabilir. SMTP teslimatı alıcının gelen kutusuna düşme garantisi değildir; ağ kopmasıyla belirsiz teslimat durumunda tekrar mesaj ihtimali vardır.

Güvenlik tokenları tek kullanımlı, süreli ve doğrulama tablosunda özetlenmiş saklanır. Parola değişimi tüm üye oturumlarını kapatır. Üretim yönetim ekranı hesap güvenliği bağlantılarını gizler. Yerel/demoda yalnız yönetici bildirim kuyruğundan bağlantıları önizleyebilir. Yönetici oturumları veritabanında özetlenmiş tokenlarla 8 saat saklanır.

Google yorum isteği `GOOGLE_REVIEW_URL` tanımlıysa o adrese, yoksa mevcut işletme Haritalar bağlantısına gider. Canlı Google yorum senkronizasyonu ve sosyal girişler için ilgili OAuth bilgileri hâlâ gerekir; `GOOGLE-BUSINESS-SETUP.md` ve `INTEGRATIONS.md` dosyalarına bakın.

## Sanal POS sınırı

Banka anlaşması henüz yoktur. Kart bilgisi alınmaz, checkout 503 döner, müşteri yönlendirmesi ödeme onayı sayılmaz. Şimdiki tahsilat/iade defteri dışarıda gerçekleşmiş işlemler içindir. Banka seçilince imzalı sunucu bildirimi, tutar/TRY doğrulaması, idempotent işlem kimliği, başarısız ödeme ve gerçek sağlayıcı iade adaptörü o bankanın sözleşmesine göre eklenmelidir. Bu bağlantı olmadan otomatik kart tahsilatı/iadesi yapılmaz.

## Doğrulama

`npm test`, `npm run build`. Testler her test için ayrı bir veritabanıyla bellek içi Mongo üzerinde **iki kez** koşar: tek düğüm (Railway gibi, `npm run test:standalone`) ve replica set (`npm run test:replset`). `mongodb-memory-server` ilk çalıştırmada mongod indirir; testler üretim veritabanına bağlanmaz. E-posta testlerinde gerçek gönderim yerine kontrollü sahte taşıyıcı kullanılır.
