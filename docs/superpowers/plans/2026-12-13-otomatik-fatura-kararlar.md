# Otomatik fatura: uygulama sırasında verilen kararlar ve ertelenenler

Bu belge, `2026-12-13-otomatik-fatura.md` planı uygulanırken plan ya da tasarım belgesinin cevap vermediği yerlerde verilen kararları listeler. Her kararın yanında, yanlışsa neye mal olacağı yazar. Kararları kullanıcı değil, uygulamayı yürüten Claude verdi; kontrol edip yanlış bulduklarınızı düzeltin.

## 2026-12-21: Ödeme başına fatura

Bu karar, aşağıdaki "tam ödenince tek fatura" kararlarının (özellikle 6, 8, 9 ve 11) yerine geçer. Ayrıntı: `docs/superpowers/specs/2026-12-21-odeme-basina-fatura-design.md`.

- **Yalnız online kart ödemeleri faturalanır** (siteden VakıfBank sanal POS; yöntem `online:` ile başlar). Her kart ödemesine, o ödemenin tutarı kadar ayrı fatura kesilir. Nakit, havale/EFT ve ofis POS asla faturalanmaz; karışık ödemede yalnız kart kısmı faturalanır.
- **Eski ödemeler yeniden gönderilmez.** 2026-12-21 öncesi kart ödemeleri ile o gün sırada ya da hatalı olan kayıtlar NES'e gönderilmez; muhasebeci gerekirse elle keser. Eski kayıtlar tek seferlik geçişle "Kural öncesi" kapatılır.
- **Otomatik iptal ya da iade faturası yok.** Faturalanmış kart ödemesi iade edilirse panelde uyarı çıkar, ekibe bildirim gider; düzeltme NES Portal'da elle yapılır, sonra "Düzeltildi"ye basılır. *Sınır:* uyarı yalnız iade panelde kart (online) iadesi olarak girilirse çalışır; VakıfBank panelinden yapılıp nakit ya da havale girilen iade uyarıyı tetiklemez.
- **Kaldırılanlar:** rezervasyon düzeyinde tam ödeme koşulu, "Açılıştan önce" işaretlemesi, toplam değişikliği, iptal ve faturasız tahsilat uyarıları. Fatura ödeme tutarına bağlı olduğu için rezervasyon toplamı değişse de doğru kalır.
- **NES'e yüklemesi başlamış eski kayıtlar** "NES Portal'da kontrol edin" olarak işaretlenir ve "Kontrol edildi" ile kapatılır.
- **Faturalar bölümü** eklendi (filtreler, toplamlar, ayrıntı, PDF); rehber hesapları göremez. Müşteri her fatura için ayrı "Faturayı indir · {no}" düğmesi görür.
- **Dağıtım:** Canlıya alırken mod "Kapalı"ya çekilir (ya da eski ve yeni konteyner çakışmaz), sonra önceki moda dönülür; yoksa eski konteyner yeni kayıtları rezervasyon toplamı üzerinden faturalayabilir. *Yanlışsa:* yanlış tutarlı fatura kesilir; e-Arşiv iptali NES Portal'da elle yapılır.

## Verilen kararlar

### Kapsam ve veri

1. **Kayıt yolu:** Transfer ek ücreti rezervasyonda `transfer.amount` olarak değil, `transfer_amount` olarak tutuluyor. Online transfer ve özel işte bu tutar zaten ana kalemdir, ayrı satır yazılmaz. *Yanlışsa:* transfer kalemi yanlış yerde görünür.
2. **Boş kalemler:** İndirim sonrası tutarı 0'a inen kalem faturaya yazılmaz. Toplamlar değişmez. *Yanlışsa:* faturada boş bir satır eksik kalır.
3. **Vergi no kontrolü:** VKN kontrol algoritması hem sunucuda hem ön yüzde ayrı ayrı yazıldı. Projede T.C. kimlik kontrolü de böyle iki yerde duruyor; iki kopyanın aynı sonucu verdiği testle güvenceye alındı. *Yanlışsa:* algoritma değişirse iki yeri birden düzeltmek gerekir.
4. **Şirket bilgisinin kilidi:** Fatura NES'e bir kez gönderilmeye başladıktan sonra, sonucu belirsiz olsa bile, şirket bilgisi değiştirilemez. Kural özel iş düzenlemesinde de geçerli. *Yanlışsa:* gönderim belirsiz kalmış bir kayıtta bilgi düzeltmek için önce NES Portal'a bakmak gerekir.
5. **Satıcı vergi no uyuşmazlığı:** NES hesabının vergi numarası sitedekiyle uyuşmazsa sunucu ayarın kaydedilmesini engellemiyor. Panel bu durumda modun açılmasına izin vermiyor, işleyici de böyle bir faturayı göndermiyor. *Yanlışsa:* API'ye doğrudan istek atan biri modu açabilir; faturalar yine de kesilmez, hata verir.

### Ne zaman kesilir, ne zaman kesilmez

6. **Tam ödenme anı:** Tam ödemeyi sağlayan ödemeden sonra tutar değiştiyse, "tam ödendi" anı o değişikliğin anı sayılır. Bu sayede açılıştan önce kapora alıp açılıştan sonra indirim yapılan rezervasyon da faturalanır. *Yanlışsa:* fatura tarihinde ya da uygunlukta küçük bir kayma olur.
7. **Kapalı mod ve uyarılar:** Mod "Kapalı" iken yeni fatura sıraya girmez. Kesilmiş faturalar için düzeltme ve faturasız tahsilat uyarıları ise çalışmaya devam eder. *Yanlışsa:* duraklatılmışken de uyarı gelir.
8. **Kapatıp yeniden açma:** Mod her kapatılıp açıldığında başlangıç anı ileri alınır. O ana kadar tam ödenmiş ve sırada bekleyip NES'e hiç gönderilmemiş kayıtlar "Açılıştan önce" sayılır, çünkü özellik kapalıyken faturaları muhasebeci elle keser. Panel bunu yapmadan önce onay ister ve ekibe işaretlenen referansların listesini bildirir. Bu kayıtlar için "Şimdi kes" ve "Faturası elle kesildi" açıktır. *Yanlışsa:* duraklama sırasında elle kesilmemiş faturalar için "Şimdi kes"e basmak gerekir.
9. **Açılıştan önce tam ödenmiş, sonra tutarı artmış rezervasyonlar:** Ödeme geçmişi tutar geçmişiyle karşılaştırılır. Rezervasyon açılıştan önce bir anda tam ödenmişse "Açılıştan önce" işaretlenir ve aradaki fark için düzeltme uyarısı gider. Tutar geçmişi çıkarılamıyorsa fatura otomatik kesilmez, kayıt "Elle kesilmeli" olur. *Yanlışsa:* açılıştan önce kapora alınmış bazı rezervasyonlarda otomatik fatura yerine bir tık gerekir.
10. **Gelmeyen müşteri:** Tam ödeyip gelmeyen (no-show) müşteriye de fatura kesilir.
11. **Faturasız tahsilat ölçütü:** Uyarı, son ödeme hareketi açılıştan sonraysa çıkar. İşleyicinin sıradan çıkardığı kayıtlarda bu tarih koşulu aranmaz. *Yanlışsa:* açılıştan önce alınıp açılıştan sonra alıkonan bir kapora uyarı vermeyebilir.
12. **İadeli iptal:** Panelden iadeyle iptal edilen rezervasyonda kontrol iade kaydedildikten sonra yapılır, yanlış "faturasız tahsilat" uyarısı çıkmaz.

### NES ile çalışma

13. **Mükellef sorgusu hataları:** Yetki hatası, ağ hatası ya da zaman aşımı olursa kayıt hemen "Elle kesilmeli" olur. Diğer hatalarda sorgu tekrar denenir; üç kez üst üste başarısız olursa kayıt yine "Elle kesilmeli" olur. Belirsizlikte hiçbir zaman e-Arşiv kesilmez.
14. **e-Fatura gönderici etiketi:** Rota Kars'ın e-Fatura gönderici etiketi, sitedeki vergi numarasıyla NES'e sorularak bulunur; bunun için ayrı bir ayar eklenmedi. *Yanlışsa:* etiket bulunamazsa e-Faturalar "Elle kesilmeli" olur.
15. **NES hesabında vergi no görünmüyorsa:** NES hesap bilgisinde vergi numarası yoksa, sitedeki vergi numarasıyla devam edilir. Yalnız açık bir uyuşmazlık faturayı durdurur. *Yanlışsa:* vergi numarası doğrulanamamış bir hesaptan fatura kesilir. Bunu açılışın 2. adımında kontrol edin.
16. **Test ortamı:** Test ortamında NES'e yükleme her zaman taslak olarak yapılır; direkt mod yalnız canlıda çalışır. Müşteriye e-posta da yalnız canlıda gider. Test kayıtları düzeltme ve faturasız tahsilat uyarısı üretmez; gönderim sorunu uyarıları ise test sırasında da gelir.
17. **Müşteri e-postası:** E-posta, fatura kesilip imzalandıktan sonra bir kez gönderilir. Gönderilemezse tekrar denenmez; müşteri faturayı "Rezervasyonum" sayfasından indirebilir.
18. **Uyarıların tekrarı:** Uyarıların tekrar engelleme anahtarlarında ortam adı da yer alır, böylece test uyarıları canlıdakileri yutmaz.
19. **Fatura tarihi:** Fatura tarihi, belgenin NES'e yüklendiği andır.

### Panel işlemleri

20. **"Tekrar dene":** Hata sayacı ve 24 saatlik deneme penceresi sıfırlanır. NES'e daha önce gönderilmiş belgenin izi korunur, yani kaybolan bir gönderim yeniden yüklenmez, NES'te bulunur. Her "Elle kesilmeli" kayıtta sunulur; direkt modda (ya da mod bilinmiyorsa) önce onay ister.
21. **"Faturası elle kesildi":** Kayıt daha önce NES'e gönderilmişse sistem önce NES'e bakar. İşaret yalnız belge orada yoksa, iptal edilmişse ya da reddedilmişse konabilir. *Yanlışsa:* her işaretlemede NES'e bir sorgu gider.
22. **"Şimdi kes":** Yalnız fatura özelliği bu ortamda bir kez açılmışsa kullanılabilir.
23. **Uyarı metni:** "Elle kesilmeli" uyarısı nedene göre yazılır. Faturanın NES'e gönderildiği biliniyorsa "önce NES Portal'da durumu kontrol edin" der, bilinmiyorsa "elle kesin" der.
24. **Tarayıcı kontrolü:** Ekran görevlerinin tarayıcı kontrolünü alt ajanlar değil, uygulamayı yürüten Claude yerel sunucuda yaptı.

## Bilinçli olarak bırakılan nadir durumlar

- **Duraklama sırasında tutar artışı:** Rezervasyonun kaydı sıradan çıkarılır, ardından sistem kapatılıp açılır ve fark ancak bundan sonra ödenirse rezervasyon elle faturalanmış sayılır.
- **"Şimdi kes"in geçersiz kalması:** Duraklama kaydına "Şimdi kes" basıldıktan sonraki yaklaşık 30 saniye içinde tutar artarsa ve fark sonradan ödenirse, kayıt yeniden "Açılıştan önce" olur.
- **Açılıştan önce tamamen iade edilip sonra yeniden ödenen rezervasyon:** "Açılıştan önce" sayılır ve faturası kesilmez.

## Ertelenen küçük konular

- **Testler:**
  - Yolcu ekleme/çıkarma, sefer değiştirme, indirim kaldırma, gelmedi işaretleme ve iptal talebi kancalarının ayrı testi yok. Canlıya çıkmadan önce en azından yolcu çıkarma ve sefer değiştirme için test eklenmeli.
  - Birkaç test gereğinden zayıf: transfer formu doğrulaması, tek VKN'li parite testi, üye PDF'inde başka üyenin referansı.
- **Panel:**
  - Bağlantı testi düğmesi kaydedilmemiş KDV değişikliklerini sıfırlıyor.
  - "Fatura sorunlu" filtresi kayıt sayısı arttıkça yavaşlar.
  - Kartta bazı durumlarda etiket görünmüyor.
  - Anahtar sonradan eklenirse kartın bunu görmesi için sayfanın yenilenmesi gerekiyor.
- **NES ve XML:**
  - Kartla ödenmemiş online satışlarda ödeme kanalı yine "VakıfBank" yazılıyor.
  - Bilinmeyen alıcı türü bireysel sayılıyor.
  - Bazı NES hata metinleri İngilizce geliyor.
  - Gönderici etiketi sorgusu tek bir hatada vazgeçiyor.
  - Taslak silindikten sonra "Faturası elle kesildi" en fazla 10 dakika gecikebiliyor.
- **Kod düzeni:**
  - İşleyici dosyası büyük ve üç ayrı işi birlikte yapıyor.
  - Bazı hata mesajı tabloları iki yerde tekrar ediyor.
  - Saatlik tarama, açılıştan beri bütün ödemeleri okuyor.
- **Önceden var olan:**
  - Üye sorgusu ile misafir sorgusu arasında bir yarış durumu var.
  - Bazı dosyalar ana dalda da biçim kontrolünden (prettier) geçmiyor.

## Canlıya çıkmadan önce netleştirilecekler

- **Muhasebeciden:**
  - KDV oranları ve istisna kodları.
  - %0 kalemlerde fatura tipi SATIS mı ISTISNA mı olacak (hizmet ihracatında ör. 302).
  - Fatura serisi.
  - Bireysel alıcı adresi ve yabancı müşteride kimlik numarası.
- **NES test ortamında (açılışın 2. adımı):**
  - e-Fatura uç noktaları ve durum eşlemesi.
  - Gönderici etiketi sorgusu.
  - Hesap bilgisinde vergi numarasının görünüp görünmediği.
  - NES'in otomatik e-posta gönderimi mi, bizim gönderimimiz mi kullanılacak (müşteriye iki e-posta gitmesin).
- **KVKK:** Kesilmiş faturaların alıcı bilgileri 10 yıl saklanıyor. 10 yıl sonunda bunları silen bir iş var mı, kontrol edilmeli.
