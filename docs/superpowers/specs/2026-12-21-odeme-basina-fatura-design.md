# Ödeme başına fatura ve Faturalar bölümü: tasarım eki

Tarih: 2026-12-21 · Durum: kullanıcı kararlarıyla onaylı (uygulanacak)
Önceki tasarım: `2026-12-13-otomatik-fatura-design.md`. Bu ek, oradaki "rezervasyon tam ödenince tek fatura" kuralının yerine geçer.

## Kullanıcının kararları (2026-12-21)

- **Yalnız online ödemeler faturalanır.** Siteden VakıfBank sanal POS ile alınan ödemeler faturalanır; tahsilat kaydında yöntemi `online:` ile başlar (ör. `online:vakifbank`). Panelden girilen nakit, havale/EFT ve ofis POS ödemelerine fatura kesilmez.
- **Karışık ödemede yalnız kart kısmı faturalanır.**
- **Her kart ödemesinde ayrı fatura.** Kart ödemesi geldiği anda, o ödemenin tutarı kadar fatura kesilir. Kapora kartla ödenirse kapora faturası hemen kesilir; kalan da kartla ödenirse ikinci bir fatura kesilir.
- **Bekleyen faturalar yeniden gönderilmez.** Kural canlıya çıkmadan önceki kart ödemeleri faturalanmaz; muhasebeci gerekiyorsa elle keser. Bugün sırada ya da `failed` durumundaki kayıtlar NES'e gönderilmez.
- **Panelde "Faturalar" bölümü.** Kesilen faturalar ve ayrıntıları panelde listelenir.
- **İptal ve iade (önceki karar sürer).** Faturası kesilmiş kart ödemesi iade edilirse panelde uyarı çıkar, ekibe bildirim gider. Düzeltme (e-Arşiv iptali ya da iade faturası) NES Portal'da elle yapılır.

## Tasarım

### Fatura kaydı

- Kayıt artık **ödeme başınadır**.
  - `_id` = `${env}:pay:${paymentId}`; `paymentId` tahsilat kaydının (`payment_ledger.id`) kimliğidir.
  - Yeni alanlar: `payment_id`, `payment_amount` (kuruş), `payment_at`.
  - `reservation_id` ve `reference` kalır ama artık benzersiz değildir.
- Benzersiz indeks `(payment_id, env)` üzerindedir. Eski `(reservation_id, env)` benzersiz indeksi kaldırılır (geçişte, aşağıda).
- `invoiceUuid(paymentId, env)`: ETTN ödemeden türetilir. Yeniden denemede ikinci belge yine kesilmez.

### Tetik

- `workflow.payment()` bir tahsilat yazdıktan sonra (commit sonrası kanca) şu koşulların hepsi sağlanırsa kayıt `queued` açılır:
  - kaydın türü `payment`,
  - yöntemi `online:` ile başlıyor,
  - `created_at >= startsAt[env]`,
  - mod `off` değil.
- Rezervasyonun tam ödenmiş olması, durumu ya da toplamı tetiği etkilemez; para alındıysa faturası kesilir.
- Kayıt `insertIfAbsent` ile açılır. Saatlik tarama, kaçan online ödemeleri bulur.

### Tutar ve kalemler

- Faturanın ödenecek tutarı (`PayableAmount`) ödemenin tutarına tam eşittir.
- Kalemler, rezervasyonun işleme anındaki kalemlerinden (`invoiceLines(r)`) oranla bölünür:
  - Her kalemin payı = ödeme × kalem tutarı / rezervasyon toplamı, aşağı yuvarlanır.
  - Kalan kuruşlar sondan başa, pozitif kalemlere birer birer eklenir (mevcut indirim dağıtımı gibi).
  - KDV kalem bazında ayrılır.
- Rezervasyon toplamı 0'sa ya da ödeme toplamı aşıyorsa kayıt `failed` olur, sebebi yazılır.

### İşleme

- Mevcut işleyici akışı aynen kullanılır: kira, geri çekilme, mükellef sorgusu, `find` ile sahiplenme, seri öneki, `SEND_TYPE`, internet satışı ve gönderim bilgisi.
- **İade:** İşlenmeden önce ödeme tamamen iade edildiyse kayıt silinir, belge kesilmez. Kısmi iadede ödemenin tamamı faturalanır, iade uyarısı çıkar.
- **İnternet satışı:** İnternet satışı bilgisi, rezervasyon siteden açılmışsa yazılır (önceki kural). Panelden açılıp ödeme bağlantısıyla kartla ödenen rezervasyona fatura kesilir, ama internet satışı bilgisi yazılmaz.

### İade uyarısı (düzeltme)

- Bir rezervasyonda faturası kesilmiş ya da taslakta olan online ödeme varken, o rezervasyona `online:` yöntemli bir iade yazılırsa iade uyarısı çıkar.
  - Uyarı metni: "Kartla ödenen X TL'nin faturası kesildi, Y TL iade edildi. NES Portal'da faturayı iptal edin ya da iade faturası düzenleyin."
  - Bildirim tekrarı iade başına engellenir.
- Panelde "Düzeltildi" ile iade onaylanır: rezervasyonda onaylanan iade toplamı tutulur, uyarı kalkar.
- Toplam değişikliği uyarısı kaldırılır: fatura ödeme tutarına bağlı olduğu için rezervasyon toplamı değişse de fatura doğru kalır. İptal uyarısı da kaldırılır; iptalde para iade edilmediyse düzeltilecek bir şey yoktur.
- "Faturasız tahsilat" uyarısı kaldırılır: nakit ve havale zaten faturalanmıyor, kart ödemeleri ödendiği anda faturalanıyor.

### Geçiş (tek seferlik, açılışta)

- **Eski kayıtlar** (rezervasyon başına, `_id` = `${env}:${reservationId}`):
  - `issued`, `draft` ve `manual_issued` dışındakiler `superseded` durumuna alınır. Not: "Kural değişikliği (2026-12-21) öncesi; NES'e gönderilmedi". Bunlar işlenmez, uyarı üretmez.
  - Canlıda bugün `issued` kayıt yok.
- **Başlangıç anı:** `startsAt` geçerli ortam için geçiş anına alınır. Böylece kural öncesi kart ödemeleri faturalanmaz.
- **İndeks:** `(reservation_id, env)` benzersiz indeksi kaldırılır, `(payment_id, env)` benzersiz indeksi kurulur. `payment_id` olmayan eski kayıtlar için kısmi (`partialFilterExpression`) ya da seyrek indeks kullanılır.
- Geçiş bir kez çalışır; ayarlara `migratedAt` yazılır.

### Arayüz

- **Rezervasyon kartındaki "Fatura" bölümü** bir liste olur: her kart ödemesi için tutar, tarih, durum, numara, PDF ve o kaydın işlemleri (Tekrar dene, Faturası elle kesildi, PDF). Varsa iade uyarısı ve "Düzeltildi" rezervasyon düzeyindedir. "Fatura bilgisini düzenle", kayıtlardan biri yüklenmişse kilitlenir.
- **Panel "Faturalar" bölümü** (yeni sekme, Satış grubunda):
  - Tüm fatura kayıtları, en yeni üstte.
  - Süzgeçler: tarih aralığı, durum (Kesildi / Taslak / Hata / Elle kesilmeli / Elle kesildi / Sırada / Kuru), belge türü, arama (referans, müşteri adı, fatura no).
  - Sütunlar: fatura tarihi, fatura no, rezervasyon referansı (tıklanınca rezervasyon açılır), alıcı (ad ya da unvan), belge türü, tutar (KDV dahil), durum.
  - Satır ayrıntısı: kalemler (matrah, KDV oranı, KDV), alıcı bilgisi (şirkette unvan ve vergi no; bireyselde ad), ödeme tarihi ve yöntemi, NES belge no ve ETTN, son hata, PDF bağlantısı.
  - Üstte seçili aralık için toplam: adet, KDV dahil toplam, KDV toplamı.
- **Müşteri sayfası:** Rezervasyonun kesilmiş her faturası için ayrı "Faturayı indir" bağlantısı görünür.
- **API:**
  - Fatura işlemleri ve PDF kayıt kimliğiyle çalışır.
  - Yeni uçlar: `GET /api/admin/invoices` (süzgeçli liste ve toplamlar) ve `GET /api/admin/invoices/:id`.

## Hedef olmayanlar

- İade faturasını ya da e-Arşiv iptalini otomatik yapmak.
- Nakit, havale ve POS ödemelerini faturalamak.
- Kural öncesi kart ödemelerini geriye dönük faturalamak.
- Faturalar bölümünden NES'e işlem yapmak; işlemler rezervasyon kartında kalır.
