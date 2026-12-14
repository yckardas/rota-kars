// Yasal metinler: ön bilgilendirme formu ve tur hizmet sözleşmesi tek yerde üretilir.
// Aynı metin rezervasyonun 3. adımında gösterilir, onaylandığı anda rezervasyon
// kaydına yazılır ve müşteriye e-postayla gider. Kaynak taslaklar: docs/yasal/.
// Metin değişirse LEGAL_VERSION yükseltilir; kayıtta hangi sürümün onaylandığı kalır.
import { transferLine } from "./transfer.mjs";
import { roomsLabel } from "./stay.mjs";
import { extraLine, extrasOf, tourBase } from "./extras.mjs";
import { business, tours } from "./catalog.mjs";
import {
  TRANSFER_FREE_CANCEL_HOURS,
  legLine,
  transferTitle,
} from "./transfer-booking.mjs";

export const LEGAL_VERSION = "2026-11-16";
// Turdan bağımsız transfer metinlerinin sürümü (tur metinlerinden ayrı izlenir).
export const TRANSFER_LEGAL_VERSION = "2026-11-27";
export const DEFAULT_DEPOSIT_PERCENT = 30;
// İptal kesinleştikten sonra iadenin en geç yapılacağı süre (gün).
export const REFUND_DAYS = 14;

export const tl = (kurus) =>
  (Number(kurus || 0) / 100).toLocaleString("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }) + " TL";
const trDate = (ymd) => {
  const [y, m, d] = String(ymd || "").split("-");
  return y && m && d ? `${d}.${m}.${y}` : String(ymd || "");
};
const stamp = (ms) =>
  new Date(ms).toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" });

// Rezervasyonun hizmeti: katalogdaki tur ya da turdan bağımsız transfer. Transferde
// "tur" yerine bu nesne kullanılır; metin üreticileri kind: "transfer"e göre ayrılır.
export const isTransferService = (tour) => tour?.kind === "transfer";
// Özel işin (kind: "custom") tur sözleşmesi ve kuralı yoktur: hizmet nesnesi dönmez (panelden
// "custom" adresli bir tur kopyalanmış olsa da ona düşülmez).
export const serviceFor = (r) =>
  r?.kind === "transfer"
    ? { id: "transfer", kind: "transfer", name: transferTitle(r.transfer_booking) }
    : r?.kind === "custom"
      ? undefined
      : tours.find((t) => t.id === r?.tourId);
// Yurt dışı turlarda kesintisiz iptal süresi 5, yurt içinde 3 gündür.
export const isAbroad = (tour) => Boolean(tour?.abroad);
export const isOvernight = (tour) => /gece/i.test(String(tour?.duration || ""));
export const freeCancelDays = (tour) =>
  isTransferService(tour)
    ? TRANSFER_FREE_CANCEL_HOURS / 24
    : isAbroad(tour)
      ? 5
      : 3;
// Hareketten (transferde alınış saatinden) bu kadar saat öncesine kadar yapılan iptal kesintisizdir.
export const freeCancelHours = (tour) =>
  isTransferService(tour)
    ? TRANSFER_FREE_CANCEL_HOURS
    : freeCancelDays(tour) * 24;
// Rezervasyon anı kesintisiz iptal süresinin içine düşüyorsa (son dakika) true.
export function isLateBooking(tour, date, startTime, now = Date.now()) {
  const start = Date.parse(`${date}T${startTime || "00:00"}:00+03:00`);
  return (
    Number.isFinite(start) && start - now < freeCancelHours(tour) * 3600000
  );
}

// Asgari katılımcı şartı (panelde tur başına girilir). Sayı ve süre girilmemişse
// boş döner; metinler genel ifadeyle kalır.
export function minParticipantRule(tour) {
  const n = Number(tour?.minParticipants) || 0,
    h = Number(tour?.minNoticeHours) || 0;
  if (!n || !h) return "";
  const notice = h % 24 === 0 ? `${h / 24} gün (${h} saat)` : `${h} saat`;
  return `Asgari katılımcı sayısı: ${n} kişi. Bu sayıya ulaşılamazsa acente turu en geç hareketten ${notice} önce bildirerek iptal edebilir; bu durumda ödediğiniz tutarın tamamı kesintisiz iade edilir ya da dilerseniz başka bir tarihe geçersiniz.`;
}

// Asgari katılımcıya ulaşılamazsa turun en geç kaç saat önce bildirileceği: panelde girilen
// "İptal bildirim süresi"; girilmemişse paket tur mevzuatındaki asgari süreler (6 günden uzun
// turda 20 gün, 2–6 günlük turda 7 gün, daha kısa turda 48 saat). Talep tarihinde "karar en
// geç" tarihi buna göre hesaplanır (bkz. interest.mjs).
export function minNoticeHoursOf(tour) {
  const h = Number(tour?.minNoticeHours) || 0;
  if (h) return h;
  const days =
    Number(String(tour?.duration || "").match(/(\d+)\s*gün/i)?.[1]) || 1;
  return days > 6 ? 480 : days >= 2 ? 168 : 48;
}

// İptalde iade hesabı (iptal ve iade koşullarıyla aynı kural): süre, iptal talebinin
// acenteye ulaştığı an ile hareket saati arasında hesaplanır. Süre içinde ödenen
// tutarın tamamı, süre geçtiyse kapora (toplam bedelin %30'u) düşülerek iade edilir.
// Acentenin iptalinde (asgari katılımcı, hava, yol...) kesinti yoktur.
// nonRefundable: iade edilmez ekstra kalemlerin toplamı; süreden bağımsız kesilir, kapora
// kalan tutar üzerinden hesaplanır.
export function cancellationQuote({
  tour,
  date,
  startTime,
  total,
  netPaid,
  requestedAt = null,
  now = Date.now(),
  depositPercent = DEFAULT_DEPOSIT_PERCENT,
  nonRefundable = 0,
}) {
  const start = Date.parse(`${date}T${startTime || "00:00"}:00+03:00`),
    freeUntil = start - freeCancelHours(tour) * 3600000,
    at = requestedAt || now,
    late = Number.isFinite(start) && at > freeUntil,
    fixed = Math.max(0, Number(nonRefundable) || 0),
    deposit = Math.round(
      (Math.max(0, Number(total) - fixed) * depositPercent) / 100,
    ),
    paid = Math.max(0, Number(netPaid) || 0),
    retained = Math.min(paid, (late ? deposit : 0) + fixed);
  return {
    netPaid: paid,
    freeUntil,
    late,
    deposit,
    nonRefundable: Math.min(paid, fixed),
    customer: { retained, refund: paid - retained },
    agency: { retained: 0, refund: paid },
  };
}

export function legalEntity(b = business) {
  return [
    `Ticaret unvanı: ${b.legalName}`,
    `Acenta unvanı: ${b.name} · T.C. Kültür ve Turizm Bakanlığı ${b.licenseGroup} Grubu Seyahat Acentası, belge no ${b.tursabNo} · TÜRSAB üyesi`,
    `Adres: ${b.address}`,
    `MERSİS: ${b.mersis} · ${b.taxOffice} V.D. ${b.taxNo} · ${b.tradeRegistry} ${b.tradeRegistryNo}`,
    `Telefon: ${[b.phone, b.mobile, b.mobile2].filter(Boolean).join(" · ")} · E-posta: ${b.email} · KEP: ${b.kep}`,
  ];
}

// İptal ve iade koşulları (sitedeki /bilgilendirme#iptal metniyle aynı kurallar).
// extras: kayda eklenen ek hizmetler. İade edilmez olarak işaretlenen varsa kapora bunlar
// hariç tutar üzerinden yazılır ve iade edilmezlik cümlesi eklenir (cancellationQuote ile
// aynı hesap); yoksa metin ekstrasız kayıttakiyle bayt bayt aynıdır.
export function cancellationRules(
  tour,
  { depositPercent = DEFAULT_DEPOSIT_PERCENT, extras = [] } = {},
) {
  if (isTransferService(tour))
    return transferCancellationRules({ depositPercent });
  const days = freeCancelDays(tour),
    scope = isAbroad(tour) ? "yurt dışı" : "yurt içi",
    fixed = (extras || []).some((e) => e?.nonRefundable);
  return [
    "Ödeme yapılmamış ön rezervasyonu istediğiniz zaman ücretsiz iptal edebilirsiniz. 24 saat içinde ödeme kaydedilmeyen ön rezervasyon kendiliğinden düşer.",
    fixed
      ? `Bu tur ${scope} turdur. Onaylanmış rezervasyonu tur hareketinden ${days} gün (${days * 24} saat) öncesine kadar iptal ederseniz iade edilmez ek hizmetler dışında kapora dahil ödediğiniz tutarın tamamı iade edilir.`
      : `Bu tur ${scope} turdur. Onaylanmış rezervasyonu tur hareketinden ${days} gün (${days * 24} saat) öncesine kadar iptal ederseniz kapora dahil ödediğiniz tutarın tamamı iade edilir.`,
    fixed
      ? `Bu süreden sonra yapılan iptallerde kapora (iade edilmez ek hizmetler hariç toplam bedelin %${depositPercent}'u) iade edilmez; kaporayı ve iade edilmez ek hizmet bedelini aşan ödemeniz iade edilir.`
      : `Bu süreden sonra yapılan iptallerde kapora (toplam bedelin %${depositPercent}'u) iade edilmez; kaporayı aşan ödemeniz iade edilir.`,
    ...(fixed
      ? [
          "İade edilmez olarak belirtilen ek hizmetlerin bedeli, iptalin zamanından bağımsız olarak iade edilmez.",
        ]
      : []),
    "Haber vermeden tura katılmazsanız veya buluşma saatinde hazır bulunmazsanız (gelmeme) ödediğiniz tutar iade edilmez.",
    "Süre, iptal talebinizin bize ulaştığı an ile turun hareket saati arasında hesaplanır. İptal talebi Rezervasyonum sayfasından, e-postayla veya telefonla iletilebilir.",
    "Turu biz iptal edersek (asgari katılımcıya ulaşılamaması, hava, yol, sınır koşulları veya resmî karar) ödediğiniz tutarın tamamını kesintisiz geri alırsınız ya da dilerseniz başka bir tarihe geçersiniz.",
    `İadeler, iptal kesinleştikten sonra en geç ${REFUND_DAYS} gün içinde ödemenin yapıldığı yönteme uygun olarak yapılır: kartla ödendiyse aynı karta, havale ile ödendiyse bildirdiğiniz IBAN'a. Karta iadenin hesaba yansıma süresi bankanıza bağlıdır. Kesintisiz iade hâllerinde hiçbir kesinti yapılmaz.`,
  ];
}

const section = (title, lines) =>
  [
    title.toLocaleUpperCase("tr-TR"),
    ...lines.filter(Boolean).map((l) => (l.startsWith("  ") ? l : "- " + l)),
  ].join("\n");

// data: { tour, date, startTime, pickup, vehicleName, customer:{name,email,phone},
//   passengers:[{name, seat, nationality}], unitPrice, count, discount, total, deposit,
//   paymentMode, onlinePayment, reference, createdAt, depositPercent }
export function preInfoText(data, b = business) {
  if (isTransferService(data.tour)) return transferPreInfoText(data, b);
  const { tour } = data,
    pct = data.depositPercent || DEFAULT_DEPOSIT_PERCENT,
    full = data.paymentMode === "full",
    late = isLateBooking(
      tour,
      data.date,
      data.startTime,
      data.createdAt || Date.now(),
    );
  const parts = [
    `ÖN BİLGİLENDİRME FORMU · sürüm ${LEGAL_VERSION}`,
    data.reference
      ? `Ön rezervasyon no: ${data.reference} · Oluşturulma: ${stamp(data.createdAt || Date.now())}`
      : "",
    section("1. Hizmeti sunan (acente)", legalEntity(b)),
    section("2. Müşteri", [
      `Ad soyad: ${data.customer.name}`,
      `E-posta: ${data.customer.email}`,
      `Telefon: ${data.customer.phone}`,
    ]),
    section("3. Tur", [
      `Tur: ${tour.name} (${isOvernight(tour) ? "konaklamalı paket tur" : "günübirlik tur"}, ${tour.duration})`,
      `Güzergâh: ${tour.location}`,
      `Tarih: ${trDate(data.date)} · hareket ${data.startTime}${tour.end ? ` · dönüş yaklaşık ${tour.end}` : ""}`,
      data.pickup ? `Buluşma noktası: ${data.pickup}` : "",
      data.vehicleName
        ? `Araç: ${data.vehicleName}, şoförlü, D2/B2 belgeli`
        : "",
      "Rehberlik: profesyonel kokartlı rehber",
      tour.included?.length ? `Fiyata dahil: ${tour.included.join(", ")}` : "",
      tour.excluded?.length
        ? `Fiyata dahil değil: ${tour.excluded.join(", ")}`
        : "",
      minParticipantRule(tour),
      tour.documents?.length
        ? `Gerekli belgeler ve önemli notlar: ${tour.documents.join(" · ")}`
        : "",
      isAbroad(tour)
        ? "Yurt dışı tur: her yolcunun yanında sınır geçişine uygun geçerli kimlik belgesi (pasaport veya kabul edilen kimlik kartı) bulunmalıdır. Belge eksikliği nedeniyle tura katılamama gelmeme hükmündedir."
        : "",
      "Program hava, yol, sınır ve mevsim koşullarına göre sıra veya içerik bakımından değişebilir; mevsime bağlı deneyimler (buz, kar, atlı kızak vb.) garanti edilmez. Turun esaslı bir unsuru (tarih, ana duraklar, konaklama yeri, araç sınıfı) değişirse sözleşmeden ücretsiz dönebilirsiniz.",
    ]),
    section("4. Yolcular ve koltuklar", [
      ...data.passengers.map(
        (p, i) =>
          `${i + 1}. ${p.name}${p.nationality ? ` (${p.nationality})` : ""}${p.seat != null ? ` · koltuk ${p.seat}` : ""}`,
      ),
      "Bir rezervasyonda en çok 4 koltuk ayrılabilir.",
      "Yolcuların ad soyad, uyruk, T.C. kimlik / pasaport numarası ve cinsiyet bilgileri turizm taşımacılığı mevzuatı gereği sefer öncesinde Ulaştırma ve Altyapı Bakanlığı'nın U-ETDS sistemine bildirilir. Bilgiler kimlik belgesiyle aynı olmalıdır.",
      data.passengers.length > 1
        ? "Diğer yolcular adına bilgi girdiniz; bu kişileri bilgilendirdiğinizi ve bilgilerini paylaşmaya yetkili olduğunuzu beyan ettiniz."
        : "",
    ]),
    section("5. Fiyat ve ödeme", [
      ...priceLines(data),
      data.discount ? `Kupon indirimi: -${tl(data.discount)}` : "",
      data.manualDiscount ? `İndirim: -${tl(data.manualDiscount)}` : "",
      data.transfer ? `${transferLine(data.transfer)}: ${tl(data.transfer.amount)} (grup başına)` : "",
      ...extraPriceLines(data),
      `Toplam (KDV dahil): ${tl(data.total)}`,
      full
        ? `Ödeme tercihi: tam ödeme (${tl(data.total)})`
        : `Ödeme tercihi: %${pct} kapora (${tl(data.deposit)}) · kalan ${tl(data.total - data.deposit)} tur günü hareketten önce ödenir`,
      data.onlinePayment
        ? "Online ödeme: kart bilgileriniz sitemizdeki güvenli ödeme formunda girilir, şifreli bağlantıyla Vakıfbank sanal POS'una iletilir ve 3D Secure ile kartınızı veren bankada doğrulanır. Kart bilgileri veritabanımıza yazılmaz ve saklanmaz. Ödeme başarıyla tamamlandığında rezervasyonunuz otomatik onaylanır."
        : "",
      "Havale/EFT veya nakit: ödeme acente ofisinde nakit ya da acentenin bildireceği banka hesabına havale/EFT ile de yapılabilir. Bu durumda ödeme acente tarafından kaydedilip rezervasyon onaylanana kadar kaydınız bir ön rezervasyondur, kesin bilet değildir.",
      "Fiyatlar Türk lirasıdır. Sözleşme kurulduktan sonra toplam bedel artırılmaz. Fatura, ödeme tamamlandığında rezervasyon sahibi adına ya da talep edilmişse belirtilen şirket adına elektronik olarak düzenlenir.",
      "Acente telefonla, e-postayla veya mesajla kart bilgisi, parola ya da doğrulama kodu istemez.",
    ]),
    section("6. Sözleşmenin kurulması", [
      "Siteden gönderdiğiniz kayıt, ödeme yapılana kadar bir ön rezervasyon talebidir. Seçtiğiniz koltuklar 24 saat süreyle sizin için tutulur.",
      data.onlinePayment
        ? "Online ödemede kapora veya tam ödeme başarıyla tamamlandığı anda rezervasyonunuz otomatik onaylanır ve sözleşme bu anda kurulur."
        : "",
      "Havale/EFT veya nakit ödemede acente müsaitliği teyit edip ödemeyi kaydeder; sözleşme, acentenin onayı size e-postayla bildirildiği anda kurulur.",
      "Onay e-postası Tur Hizmet Sözleşmesi'nin ve bu formun bir kopyasını içerir.",
      "24 saat içinde ödeme kaydedilmezse ön rezervasyon kendiliğinden düşer, koltuklar serbest kalır; size bir yükümlülük doğmaz.",
    ]),
    section("7. Cayma hakkı", [
      isOvernight(tour)
        ? "Konaklamalı paket turlarda 6502 sayılı Kanun md. 51 ve Paket Tur Sözleşmeleri Yönetmeliği uygulanır; 14 günlük cayma hakkı yoktur."
        : "Belirli bir tarihte yapılması gereken ve boş zamanın değerlendirilmesine ilişkin hizmetlerde Mesafeli Sözleşmeler Yönetmeliği md. 15/1-(g) uyarınca 14 günlük cayma hakkı bulunmaz.",
      "Bunun yerine aşağıdaki iptal ve iade koşulları geçerlidir.",
    ]),
    section("8. İptal ve iade koşulları", [
      ...cancellationRules(tour, { depositPercent: pct, extras: data.extras }),
      late && data.onlinePayment
        ? `Son dakika rezervasyonu: tur hareketine ${freeCancelDays(tour)} günden az kaldı. Ödeme yaptıktan sonra iptal ederseniz kapora iade edilmez.`
        : "",
    ]),
    section("9. Turun devri ve yolcu değişikliği", [
      "Günübirlik turlarda yolcu adı değişikliği kalkıştan önce acenteye bildirilerek ücretsiz yapılır.",
      isOvernight(tour)
        ? "Konaklamalı paket turda, tura katılmanıza engel bir durum çıkarsa tur başlangıcından en az 7 gün önce bildirerek turu koşulları taşıyan başka birine devredebilirsiniz; devreden ve devralan kalan bedelden ve devrin yol açtığı makul ek masraflardan birlikte sorumludur."
        : "",
    ]),
    section("10. Şikâyet ve uyuşmazlık", [
      `Şikâyetlerinizi önce acenteye iletebilirsiniz: ${b.email} · ${b.phone}.`,
      "Ticaret Bakanlığı'nca her yıl belirlenen parasal sınırlar içinde tüketici hakem heyetlerine, bu sınırları aşan uyuşmazlıklarda tüketici mahkemelerine başvurabilirsiniz. Başvuru e-Devlet'teki TÜBİS üzerinden de yapılabilir. Kanunda öngörülen hâllerde dava açmadan önce arabulucuya başvurulması zorunludur.",
    ]),
    section("11. Kişisel veriler", [
      "Kişisel verileriniz rotakarsturizm.com/bilgilendirme#kvkk adresindeki Aydınlatma Metni'ne uygun olarak işlenir.",
    ]),
  ];
  return parts.filter(Boolean).join("\n\n");
}

// Onay anında kurulan sözleşme. data: preInfoText ile aynı alanlar + confirmedAt, via.
export function contractText(data, b = business) {
  if (isTransferService(data.tour)) return transferContractText(data, b);
  const { tour } = data,
    pct = data.depositPercent || DEFAULT_DEPOSIT_PERCENT;
  const parts = [
    `TUR HİZMET SÖZLEŞMESİ · sürüm ${LEGAL_VERSION}`,
    data.draft
      ? `Sözleşme no: ${data.reference} · Kuruluş: ${data.via === "online" ? "ödemeniz bankaca onaylandığı anda" : "rezervasyonunuz onaylandığı anda"}`
      : `Sözleşme no: ${data.reference} · Kuruluş: ${stamp(data.confirmedAt || Date.now())} (${data.via === "online" ? "online ödeme ile otomatik onay" : "acente onayı"})`,
    section("Madde 1. Taraflar", [
      ...legalEntity(b).map((l, i) => (i === 0 ? l + ' ("Acente")' : l)),
      `Müşteri: ${data.customer.name} · ${data.customer.email} · ${data.customer.phone} ("Müşteri")`,
      "Müşteri, kendisi dışındaki yolcular adına da işlem yapıyorsa bu kişilerin bilgisi ve onayıyla hareket ettiğini, onları bu sözleşme ve aydınlatma metni hakkında bilgilendireceğini ve verdiği kimlik bilgilerinin yolcuların kimlik belgeleriyle aynı olduğunu kabul eder.",
    ]),
    section("Madde 2. Konu", [
      "Bu sözleşmenin konusu, Müşteri'nin rotakarsturizm.com üzerinden ön rezervasyonunu yaptığı aşağıdaki tur hizmetinin aşağıdaki fiyat ve koşullarla sunulmasıdır. Müşteri'nin sözleşmeden önce onayladığı Ön Bilgilendirme Formu bu sözleşmenin ekidir.",
    ]),
    section("Madde 3. Tur bilgileri", [
      `Tur: ${tour.name} (${tour.duration}) · ${tour.location}`,
      `Tarih: ${trDate(data.date)} · hareket ${data.startTime}${tour.end ? ` · dönüş yaklaşık ${tour.end}` : ""}`,
      data.pickup ? `Buluşma noktası: ${data.pickup}` : "",
      data.vehicleName
        ? `Araç: ${data.vehicleName}, şoförlü, D2/B2 belgeli`
        : "",
      "Rehberlik: profesyonel kokartlı rehber",
      tour.included?.length ? `Dahil: ${tour.included.join(", ")}` : "",
      tour.excluded?.length ? `Dahil değil: ${tour.excluded.join(", ")}` : "",
      minParticipantRule(tour),
      `Yolcular ve koltuklar: ${data.passengers.map((p) => `${p.name}${p.seat != null ? " (" + p.seat + ")" : ""}`).join(", ")}`,
    ]),
    section("Madde 4. Fiyat ve ödeme", [
      `Toplam bedel ${tl(data.total)} (KDV dahil); ${priceSummary(data)}${data.discount ? `, kupon indirimi ${tl(data.discount)}` : ""}${data.manualDiscount ? `, indirim ${tl(data.manualDiscount)}` : ""}${data.transfer ? `, ek hizmet olarak ${transferLine(data.transfer).replace(/^Transfer: /, "transfer (")}) ${tl(data.transfer.amount)}` : ""}.`,
      ...extraPriceLines(data),
      `Onay için toplam bedelin %${pct}'u kapora olarak ödenir; kalan bedel en geç tur günü hareketten önce ödenir. Müşteri dilerse bedelin tamamını baştan ödeyebilir.`,
      "Ödemeler sitedeki güvenli ödeme formunda kartla (Vakıfbank sanal POS, 3D Secure), Acente'nin banka hesabına havale/EFT ile veya Acente ofisinde nakit yapılır. Kart bilgileri Acente'nin veritabanına yazılmaz ve saklanmaz.",
      "Sözleşme kurulduktan sonra toplam bedel artırılmaz.",
      "Kalan bedel hareketten önce ödenmezse Müşteri tura alınmayabilir; bu durum gelmeme hükmündedir (Madde 6).",
    ]),
    section("Madde 5. Tarafların yükümlülükleri", [
      "Acente, turu programa, sözleşmeye ve mevzuata uygun; belgeli araçlarla ve yetkili rehberle yürütür. Programın esaslı unsurlarında değişiklik zorunlu olursa Müşteri'yi gecikmeksizin bilgilendirir.",
      "Müşteri, buluşma noktasında belirtilen saatte hazır bulunur; yurt dışı turlarda geçerli giriş belgesini yanında bulundurur; rehberin güvenlik talimatlarına ve araç kurallarına uyar.",
      "Acente, programda dahil değil olarak belirtilen ve Müşteri'nin doğrudan üçüncü kişilerden satın aldığı hizmetlerden (yemek, giriş ücreti, atlı kızak, kayak ekipmanı vb.) sorumlu değildir. Bu, Acente'nin kanundan doğan sorumluluğunu sınırlamaz.",
      "Mevsime bağlı deneyimler (buz, kar, atlı kızak vb.) doğa koşullarına bağlıdır ve garanti edilmez; bunların gerçekleşmemesi tek başına esaslı değişiklik sayılmaz.",
    ]),
    section(
      "Madde 6. İptal ve iade",
      cancellationRules(tour, { depositPercent: pct, extras: data.extras }),
    ),
    section("Madde 7. Acente'nin turu iptal etmesi veya değiştirmesi", [
      tour.minParticipants && tour.minNoticeHours
        ? `Madde 3'te yazılı asgari katılımcı sayısına ulaşılamazsa Acente turu en geç hareketten ${tour.minNoticeHours} saat önce Müşteri'ye bildirerek iptal edebilir. Hava, yol, sınır kapısı, resmî makam kararı gibi Acente'nin kontrolü dışındaki sebeplerle tur yapılamazsa Acente Müşteri'yi derhâl bilgilendirir.`
        : "Asgari katılımcı sayısına ulaşılamaması veya hava, yol, sınır kapısı, resmî makam kararı gibi Acente'nin kontrolü dışındaki sebeplerle tur yapılamazsa Acente Müşteri'yi derhâl bilgilendirir.",
      "Bu hâllerde Müşteri dilerse başka bir tarihe aktarılır, dilerse ödediği tutarın tamamı Madde 6'daki sürede kesintisiz iade edilir.",
      "Tur başladıktan sonra programın bir bölümü yapılamazsa Acente mümkün olan eşdeğer alternatifi sunar; yapılamayan ve yerine konamayan hizmetin bedeli iade edilir.",
      "Turun esaslı unsurlarından biri değişirse Müşteri değişikliği kabul etmeyerek sözleşmeden ücretsiz dönebilir.",
    ]),
    isOvernight(tour)
      ? section("Madde 8. Paket tur ek hükümleri", [
          "Bu tur 6502 sayılı Kanun md. 51 ve Paket Tur Sözleşmeleri Yönetmeliği kapsamındadır; yönetmeliğin emredici hükümleri bu sözleşmeye aykırı olsa da geçerlidir.",
          "Devir: Müşteri, tur başlangıcından en az 7 gün önce bildirerek turu gerekli koşulları taşıyan bir başkasına devredebilir; devreden ve devralan kalan bedelden ve makul ek masraflardan müteselsilen sorumludur.",
          "Acente, tur başlangıcından makul süre önce otel adı ve iletişim bilgisi, buluşma noktası ve acil durum telefonunu yazılı olarak iletir.",
          "Belirtilen otel veya eşdeğer kategoride bir tesis kullanılır; daha düşük nitelikte tesise geçilmesi esaslı değişikliktir.",
          "Sözleşmeye uygun sunulmayan hizmetler için Müşteri; eksikliğin giderilmesi, bedelden indirim, sözleşmeden dönme ve şartları varsa tazminat haklarına sahiptir. Eksikliğin yerinde giderilebilmesi için rehbere veya Acente'ye gecikmeden bildirilmesi önerilir.",
        ])
      : "",
    section(`Madde ${isOvernight(tour) ? 9 : 8}. Kişisel veriler`, [
      "Kişisel veriler Acente'nin Aydınlatma Metni'ne (rotakarsturizm.com/bilgilendirme#kvkk) uygun işlenir. Yolcuların ad soyad, uyruk, T.C. kimlik / pasaport no ve cinsiyet bilgileri her sefer öncesinde U-ETDS sistemine bildirilir. Kimlik numaraları şifreli saklanır ve tur tarihinden 1 yıl sonra silinir.",
    ]),
    section(`Madde ${isOvernight(tour) ? 10 : 9}. Bildirimler ve uyuşmazlık`, [
      "Madde 1'deki e-posta ve telefonlar geçerli bildirim adresidir; Acente'ye resmî bildirimler KEP adresine de yapılabilir.",
      "Uyuşmazlıklarda Ticaret Bakanlığı'nca ilan edilen parasal sınırlar içinde tüketici hakem heyetleri, bu sınırları aşan hâllerde tüketici mahkemeleri yetkilidir. Kanunda öngörülen hâllerde dava açılmadan önce arabulucuya başvurulması zorunludur.",
    ]),
    data.preInfoAcceptedAt
      ? `Müşteri Ön Bilgilendirme Formu'nu ${stamp(data.preInfoAcceptedAt)} tarihinde elektronik ortamda onaylamıştır. Sözleşmenin bir örneği Müşteri'ye e-postayla gönderilmiş, bir örneği Acente kayıtlarında saklanmaktadır.`
      : "Sözleşmenin bir örneği Müşteri'ye e-postayla gönderilmiş, bir örneği Acente kayıtlarında saklanmaktadır.",
  ];
  return parts.filter(Boolean).join("\n\n");
}

// Tur bedelinin satırları: oda/çocuk dökümü varsa onun satırları, yoksa kişi başı × kişi.
function priceLines(data) {
  if (!data.party?.lines?.length)
    return [`Kişi başı fiyat: ${tl(data.unitPrice)} × ${data.count} kişi`];
  return [
    `Kişi başı fiyat (çift kişilik odada): ${tl(data.party.unit)}`,
    ...data.party.lines.map((l) => `${l.label}: ${l.amount < 0 ? "-" + tl(-l.amount) : tl(l.amount)}`),
    data.party.rooms ? `Oda dağılımı: ${roomsLabel(data.party.rooms)}` : "",
  ];
}
// Kayda sonradan eklenen ek hizmetler: başlık ve her kalem için girintili bir satır (tutar ve
// "(iptalde iade edilmez)" ibaresiyle). Ekstrasız kayıtta satır yoktur.
const extraPriceLines = (data) => {
  const list = extrasOf(data);
  return list.length
    ? ["Ek hizmetler:", ...list.map((e) => "  - " + extraLine(e))]
    : [];
};
const priceSummary = (data) =>
  data.party?.lines?.length
    ? data.party.lines
        .map((l) => `${l.label.toLocaleLowerCase("tr-TR")} ${l.amount < 0 ? "-" + tl(-l.amount) : tl(l.amount)}`)
        .join(", ")
    : `kişi başı ${tl(data.unitPrice)} × ${data.count} kişi`;
// Rezervasyon kaydından (workflow.get çıktısı) metin verisi.
export function legalDataFromReservation(
  r,
  tour,
  { depositPercent, onlinePayment = false } = {},
) {
  return {
    tour,
    date: r.date,
    startTime: r.start_time,
    pickup: r.pickup,
    vehicleName: r.vehicle?.name || "",
    customer: { name: r.name, email: r.email, phone: r.phone },
    passengers: r.passengers.map((name, i) => ({
      name,
      seat: r.seats[i],
      nationality: r.passenger_details?.[i]?.nationality || "",
    })),
    // Toplam ek hizmetleri de içerir: alt toplamı olmayan eski kayıtta tur bedeli ayrıştırılır.
    unitPrice: r.seats.length
      ? Math.round(
          (r.subtotal || (extrasOf(r).length ? tourBase(r) : r.total)) /
            r.seats.length,
        )
      : r.total,
    count: r.seats.length,
    // Yolcu çıkarmadan sonra döküm eskir; o zaman kişi başı satırı yazılır.
    party: r.party && r.party.count === r.seats.length ? r.party : null,
    discount: r.discount_amount || 0,
    // Panelden yapılan manuel indirimin toplamı (açıklama belgeye yazılmaz).
    manualDiscount: r.manual_discount_amount || 0,
    transfer: r.transfer || null,
    // Ek hizmetler fiyat satırlarında ve iptal koşullarında yazılır.
    extras: extrasOf(r),
    total: r.total,
    deposit: r.deposit,
    paymentMode: r.payment_mode,
    onlinePayment,
    reference: r.reference,
    createdAt: r.created_at,
    depositPercent,
    preInfoAcceptedAt: r.pre_info_accepted_at || null,
    // Turdan bağımsız transferde güzergâh, bacaklar, adres, kişi ve bagaj.
    transferBooking: r.transfer_booking || null,
    pax: r.pax || 0,
  };
}

// ---- Turdan bağımsız transfer (VIP transfer sayfasından online) ----
// Kaynak: tur metinleri (docs/yasal/01–03 ve yukarıdaki tur maddeleri) transfer hizmetine
// uyarlandı; yeni ticari koşul olarak yalnız 24 saatlik kesintisiz iptal süresi ve süre
// sonrası %30 kesinti (turdaki kapora oranı) eklendi. Avukat ve acente onayı bekler.
export function transferCancellationRules({ depositPercent = DEFAULT_DEPOSIT_PERCENT } = {}) {
  const hours = TRANSFER_FREE_CANCEL_HOURS;
  return [
    "Ödemesi tamamlanmamış transfer ön rezervasyonunu istediğiniz zaman ücretsiz iptal edebilirsiniz. Ödemesi tamamlanmayan ön rezervasyon en geç 24 saat sonra (alınış saati daha yakınsa alınış saatinde) kendiliğinden düşer.",
    `Onaylanmış transferi alınış saatinden ${hours} saat öncesine kadar iptal ederseniz ödediğiniz tutarın tamamı iade edilir.`,
    `Bu süreden sonra yapılan iptallerde transfer bedelinin %${depositPercent}'u iade edilmez; kalanı iade edilir.`,
    "Haber vermeden alınış noktasında bulunmazsanız (gelmeme) ödediğiniz tutar iade edilmez.",
    "Uçuşunuzun ya da seferinizin saati değişirse veya iptal edilirse bizi en kısa sürede arayın; transferi yeni saate göre birlikte planlarız.",
    "Gidiş-dönüş transferde süre ilk transferin alınış saatine göre hesaplanır. Yalnız bir yönü iptal etmek veya değiştirmek için acenteyle iletişime geçin.",
    "Süre, iptal talebinizin bize ulaştığı an ile alınış saati arasında hesaplanır. İptal talebi Rezervasyonum sayfasından, e-postayla veya telefonla iletilebilir.",
    "Transferi biz yapamazsak (araç arızası, hava, yol koşulları veya resmî karar) ödediğiniz tutarın tamamını kesintisiz geri alırsınız ya da dilerseniz başka bir saate geçersiniz.",
    "İadeler, iptal kesinleştikten sonra en geç 14 gün içinde ödemenin yapıldığı yönteme uygun olarak yapılır: kartla ödendiyse aynı karta. Karta iadenin hesaba yansıma süresi bankanıza bağlıdır. Kesintisiz iade hâllerinde hiçbir kesinti yapılmaz.",
  ];
}
const transferServiceLines = (data) => {
  const tb = data.transferBooking || {},
    legs = tb.legs || [];
  return [
    `Hizmet: şoförlü özel transfer (turdan bağımsız) · ${transferTitle(tb).replace(/^VIP transfer · /, "")}`,
    `Yön: ${data.transfer?.directionLabel || ""}`,
    ...legs.map((l) => legLine(tb, l)),
    `Kişi: ${data.pax} · bagaj: ${tb.bags ?? 0}`,
    "Araç: kişi ve bagaj sayısına uygun, şoförlü, D2/B2 belgeli araç",
    "Alınış ve bırakış bilgileri (uçuş veya sefer saati, adres) değişirse en kısa sürede acenteye bildirin.",
  ];
};
const transferLate = (data) => {
  const first = data.transferBooking?.legs?.[0];
  return first ? isLateBooking({ kind: "transfer" }, first.date, first.time, data.createdAt || Date.now()) : false;
};
export function transferPreInfoText(data, b = business) {
  const pct = data.depositPercent || DEFAULT_DEPOSIT_PERCENT;
  const parts = [
    `ÖN BİLGİLENDİRME FORMU · TRANSFER HİZMETİ · sürüm ${TRANSFER_LEGAL_VERSION}`,
    data.reference
      ? `Ön rezervasyon no: ${data.reference} · Oluşturulma: ${stamp(data.createdAt || Date.now())}`
      : "",
    section("1. Hizmeti sunan (acente)", legalEntity(b)),
    section("2. Müşteri", [
      `Ad soyad: ${data.customer.name}`,
      `E-posta: ${data.customer.email}`,
      `Telefon: ${data.customer.phone}`,
    ]),
    section("3. Transfer", transferServiceLines(data)),
    section("4. Fiyat ve ödeme", [
      data.transfer
        ? `Transfer bedeli (grup başına, ${data.transfer.tierLabel}): ${tl(data.total + (data.manualDiscount || 0))}`
        : "",
      data.manualDiscount ? `İndirim: -${tl(data.manualDiscount)}` : "",
      `Toplam (KDV dahil): ${tl(data.total)}`,
      `Ödeme tercihi: tam ödeme (${tl(data.total)})`,
      "Online ödeme: kart bilgileriniz sitemizdeki güvenli ödeme formunda girilir, şifreli bağlantıyla Vakıfbank sanal POS'una iletilir ve 3D Secure ile kartınızı veren bankada doğrulanır. Kart bilgileri veritabanımıza yazılmaz ve saklanmaz. Ödeme başarıyla tamamlandığında rezervasyonunuz otomatik onaylanır.",
      "Fiyatlar Türk lirasıdır. Sözleşme kurulduktan sonra toplam bedel artırılmaz. Fatura, ödeme tamamlandığında rezervasyon sahibi adına ya da talep edilmişse belirtilen şirket adına elektronik olarak düzenlenir.",
      "Acente telefonla, e-postayla veya mesajla kart bilgisi, parola ya da doğrulama kodu istemez.",
    ]),
    section("5. Sözleşmenin kurulması", [
      "Siteden gönderdiğiniz kayıt, ödeme tamamlanana kadar bir ön rezervasyon talebidir.",
      "Online ödeme başarıyla tamamlandığı anda rezervasyonunuz otomatik onaylanır ve sözleşme bu anda kurulur.",
      "Onay e-postası Transfer Hizmet Sözleşmesi'nin ve bu formun bir kopyasını içerir.",
      "Ödeme tamamlanmazsa ön rezervasyon en geç 24 saat sonra (alınış saati daha yakınsa alınış saatinde) kendiliğinden düşer; size bir yükümlülük doğmaz.",
    ]),
    section("6. Cayma hakkı", [
      "Belirli bir tarih ve saatte yapılması gereken taşıma hizmetlerinde Mesafeli Sözleşmeler Yönetmeliği md. 15/1-(g) uyarınca 14 günlük cayma hakkı bulunmaz.",
      "Bunun yerine aşağıdaki iptal ve iade koşulları geçerlidir.",
    ]),
    section("7. İptal ve iade koşulları", [
      ...transferCancellationRules({ depositPercent: pct }),
      transferLate(data)
        ? `Son dakika rezervasyonu: alınış saatine ${TRANSFER_FREE_CANCEL_HOURS} saatten az kaldı. Ödeme yaptıktan sonra iptal ederseniz bedelin %${pct}'u iade edilmez.`
        : "",
    ]),
    section("8. Şikâyet ve uyuşmazlık", [
      `Şikâyetlerinizi önce acenteye iletebilirsiniz: ${b.email} · ${b.phone}.`,
      "Ticaret Bakanlığı'nca her yıl belirlenen parasal sınırlar içinde tüketici hakem heyetlerine, bu sınırları aşan uyuşmazlıklarda tüketici mahkemelerine başvurabilirsiniz. Başvuru e-Devlet'teki TÜBİS üzerinden de yapılabilir. Kanunda öngörülen hâllerde dava açmadan önce arabulucuya başvurulması zorunludur.",
    ]),
    section("9. Kişisel veriler", [
      "Kişisel verileriniz rotakarsturizm.com/bilgilendirme#kvkk adresindeki Aydınlatma Metni'ne uygun olarak işlenir.",
    ]),
  ];
  return parts.filter(Boolean).join("\n\n");
}
export function transferContractText(data, b = business) {
  const pct = data.depositPercent || DEFAULT_DEPOSIT_PERCENT;
  const parts = [
    `TRANSFER HİZMET SÖZLEŞMESİ · sürüm ${TRANSFER_LEGAL_VERSION}`,
    data.draft
      ? `Sözleşme no: ${data.reference} · Kuruluş: ödemeniz bankaca onaylandığı anda`
      : `Sözleşme no: ${data.reference} · Kuruluş: ${stamp(data.confirmedAt || Date.now())} (${data.via === "online" ? "online ödeme ile otomatik onay" : "acente onayı"})`,
    section("Madde 1. Taraflar", [
      ...legalEntity(b).map((l, i) => (i === 0 ? l + ' ("Acente")' : l)),
      `Müşteri: ${data.customer.name} · ${data.customer.email} · ${data.customer.phone} ("Müşteri")`,
      "Müşteri, kendisi dışındaki yolcular adına da işlem yapıyorsa bu kişilerin bilgisi ve onayıyla hareket ettiğini ve onları bu sözleşme hakkında bilgilendireceğini kabul eder.",
    ]),
    section("Madde 2. Konu", [
      "Bu sözleşmenin konusu, Müşteri'nin rotakarsturizm.com üzerinden ön rezervasyonunu yaptığı aşağıdaki şoförlü transfer hizmetinin aşağıdaki fiyat ve koşullarla sunulmasıdır. Müşteri'nin sözleşmeden önce onayladığı Ön Bilgilendirme Formu bu sözleşmenin ekidir.",
    ]),
    section("Madde 3. Transfer bilgileri", transferServiceLines(data)),
    section("Madde 4. Fiyat ve ödeme", [
      `Toplam bedel ${tl(data.total)} (KDV dahil, grup başına${data.transfer ? ", " + data.transfer.tierLabel : ""}${data.manualDiscount ? `; indirim ${tl(data.manualDiscount)}` : ""}).`,
      "Bedelin tamamı sitedeki güvenli ödeme formunda kartla (Vakıfbank sanal POS, 3D Secure) ödenir. Kart bilgileri Acente'nin veritabanına yazılmaz ve saklanmaz.",
      "Sözleşme kurulduktan sonra toplam bedel artırılmaz.",
    ]),
    section("Madde 5. Tarafların yükümlülükleri", [
      "Acente, transferi sözleşmeye ve mevzuata uygun, belgeli araçla ve sürücüyle; Madde 3'teki tarih, saat ve adreslere göre yürütür. Bir değişiklik zorunlu olursa Müşteri'yi gecikmeksizin bilgilendirir.",
      "Müşteri, alınış noktasında belirtilen saatte hazır bulunur; uçuş veya sefer saatinde ya da adreste değişiklik olursa Acente'ye gecikmeden bildirir; sürücünün güvenlik talimatlarına ve araç kurallarına uyar.",
    ]),
    section("Madde 6. İptal ve iade", transferCancellationRules({ depositPercent: pct })),
    section("Madde 7. Acente'nin transferi yapamaması", [
      "Araç arızası, hava, yol koşulları veya resmî makam kararı gibi Acente'nin kontrolü dışındaki sebeplerle transfer yapılamazsa Acente Müşteri'yi derhâl bilgilendirir.",
      "Bu hâllerde Müşteri dilerse başka bir saate aktarılır, dilerse ödediği tutarın tamamı Madde 6'daki sürede kesintisiz iade edilir.",
    ]),
    section("Madde 8. Kişisel veriler", [
      "Kişisel veriler Acente'nin Aydınlatma Metni'ne (rotakarsturizm.com/bilgilendirme#kvkk) uygun işlenir.",
    ]),
    section("Madde 9. Bildirimler ve uyuşmazlık", [
      "Madde 1'deki e-posta ve telefonlar geçerli bildirim adresidir; Acente'ye resmî bildirimler KEP adresine de yapılabilir.",
      "Uyuşmazlıklarda Ticaret Bakanlığı'nca ilan edilen parasal sınırlar içinde tüketici hakem heyetleri, bu sınırları aşan hâllerde tüketici mahkemeleri yetkilidir. Kanunda öngörülen hâllerde dava açılmadan önce arabulucuya başvurulması zorunludur.",
    ]),
    data.preInfoAcceptedAt
      ? `Müşteri Ön Bilgilendirme Formu'nu ${stamp(data.preInfoAcceptedAt)} tarihinde elektronik ortamda onaylamıştır. Sözleşmenin bir örneği Müşteri'ye e-postayla gönderilmiş, bir örneği Acente kayıtlarında saklanmaktadır.`
      : "Sözleşmenin bir örneği Müşteri'ye e-postayla gönderilmiş, bir örneği Acente kayıtlarında saklanmaktadır.",
  ];
  return parts.filter(Boolean).join("\n\n");
}
