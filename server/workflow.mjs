import { normalizeTransfer, priceTransfer, tierFor, transferLine } from "./transfer.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import { AppError } from "./store.mjs";
import { fromJson } from "./database.mjs";
import { DEPOSIT_PERCENT, depositFor } from "./payments.mjs";
import { localDate } from "./departures.mjs";
import { tours, business } from "./catalog.mjs";
import {
  LEGAL_VERSION,
  TRANSFER_LEGAL_VERSION,
  cancellationQuote,
  contractText,
  legalDataFromReservation,
  preInfoText,
  serviceFor,
} from "./legal.mjs";
import { pickupOf, pointLabel, transferDetailLines, transferEnglish, transferTitle } from "./transfer-booking.mjs";
import {
  CUSTOM_JOB_TYPES,
  DEFAULT_REMINDER_DAYS,
  EXTERNAL_STATUSES,
  customInfo,
  customJobDetailLines,
  customJobEnglish,
  externalCostOf,
  externalDueOf,
  externalPaidOf,
  isService,
} from "./custom-job.mjs";
import { cancellationRows } from "./cancellations.mjs";
import { birthDateRequired, countryName } from "./passenger-id.mjs";
import { splitName } from "./uetds.mjs";
import { buildXlsx } from "./xlsx.mjs";
import { openInvoiceInfo } from "./invoice-info.mjs";
import { buildFinance, tourRows } from "./finance.mjs";
import { childrenDetail, tripInfoLines } from "./trip-info.mjs";
import { choiceOf, priceParty } from "./stay.mjs";
import { EXTRA_TYPES, extraInputSchema, extraLine, extraOpsLine, extrasAmount, extrasOf, tourBase } from "./extras.mjs";
import {
  assertNonNegative,
  depositAfter,
  discountAmount,
  discountInputSchema,
  discountsOf,
  manualDiscountOf,
} from "./discounts.mjs";
const longExpiry = (now) => now + 365 * 86400000;
const MANUAL_METHODS = ["cash", "bank_transfer", "pos"];
// Binen koltuklar: eski kayıtlarda (koltuk listesi yokken) okutulan biletin tüm
// koltukları; çıkarılan/taşınan koltuklar düşer.
const boardedSeats = (r) => {
  if (!r.checked_in_at) return [];
  const list = fromJson(r.boarded_seats, null);
  return Array.isArray(list) ? r.seats.filter((n) => list.includes(n)) : [...r.seats];
};
const tl = (kurus) => (kurus / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2 });
export async function createWorkflow(
  db,
  { clock, tx, departures, members, notifications, env, cleanup, pii, operations },
) {
  await Promise.all([
    db.index(
      "payment_ledger",
      { method: 1, external_reference: 1, kind: 1 },
      { unique: true },
    ),
    db.index("payment_ledger", { reservation_id: 1, created_at: 1 }),
    db.index("reservation_audit", { reservation_id: 1, created_at: 1 }),
  ]);
  // Turdan bağımsız transferde sefer yoktur: tarih, saat ve alınış yeri kaydın kendisinden.
  const transferInfo = (r) => ({
    vehicle: null,
    date: r.service_date,
    tourId: "transfer",
    tourName: transferTitle(r.transfer_booking),
    start_time: r.service_time,
    pickup: pickupOf(r.transfer_booking),
    guide_name: null,
    guide_phone: null,
  });
  // Seferi olmayan kayıtlar (isService: online transfer ve özel iş) sefer okumaz.
  const parse = async (r) => {
    if (!r) throw new AppError(404, "Rezervasyon bulunamadı.");
    const d =
        isService(r)
          ? null
          : await departures.get(r.departure_id, {
              allowClosed: true,
              allowPast: true,
            }),
      ledger = await db.find(
        "payment_ledger",
        { reservation_id: r.id },
        { sort: { created_at: 1, id: 1 } },
      ),
      paid = ledger
        .filter((p) => p.kind === "payment")
        .reduce((n, p) => n + Number(p.amount), 0),
      refunded = ledger
        .filter((p) => p.kind === "refund")
        .reduce((n, p) => n + Number(p.amount), 0),
      net = paid - refunded,
      // Panelde tahsilat dökümünde kuponun türü ve kaynağı gösterilir.
      couponRow = r.coupon_id
        ? await db.one("member_coupons", { _id: r.coupon_id })
        : null;
    return {
      ...r,
      coupon: couponRow
        ? {
            kind: couponRow.kind === "amount" ? "amount" : "percent",
            percent: couponRow.percent || 0,
            amount: couponRow.amount || 0,
            source: couponRow.source,
          }
        : null,
      seats: fromJson(r.seats, []),
      passengers: fromJson(r.passengers, []),
      passenger_details: pii
        ? pii.openDetails(fromJson(r.passenger_details, []))
        : fromJson(r.passenger_details, []),
      // Müşterinin yazdığı alınış yeri ve not şifreli saklanır.
      pickup_address: pii ? pii.open(r.pickup_address) : r.pickup_address || "",
      customer_note: pii ? pii.open(r.customer_note) : r.customer_note || "",
      children: r.children || null,
      // Fatura bilgisi şifreli saklanır; yoksa bireysel.
      invoice_info: openInvoiceInfo(r.invoice_info, pii),
      ...(d
        ? {
            vehicle: fromJson(r.vehicle_json, null) || d.vehicle,
            date: d.date,
            tourId: d.tour_id,
            start_time: d.start_time,
            pickup: d.pickup,
            guide_name: d.guide_name,
            guide_phone: d.guide_phone,
            // Aynı tarihte birden çok araç varsa panel koltuğu "2. araç · koltuk 5" diye yazar.
            vehicle_no: d.vehicle_no,
            vehicle_count: Math.max(1, await db.count("departures", { group_id: d.group_id })),
            vehicle_plate: d.vehicle?.unit?.plate || "",
          }
        : r.kind === "custom"
          ? customInfo(r)
          : transferInfo(r)),
      paid_total: paid,
      refunded_total: refunded,
      net_paid: net,
      balance_due: ["cancelled", "expired"].includes(r.status)
        ? 0
        : Math.max(0, r.total - net),
      payment_state:
        refunded && net === 0
          ? "refunded"
          : net >= r.total
            ? "paid"
            : net > 0
              ? "partial"
              : "unpaid",
      ledger,
    };
  };
  const audit = async (r, event, details) => {
    const id = randomUUID();
    await db.insert("reservation_audit", id, {
      id,
      reservation_id: r.id,
      event,
      details,
      created_at: clock(),
    });
  };
  // Telefonla alınan kayıtlarda e-posta olmayabilir: o zaman müşteriye e-posta gitmez.
  // ticket: true → mail kısa bilet kartı olarak gider (onay/ön rezervasyon);
  // documents: [{ title, filename, text }] PDF eki olur, gövdeye yazılmaz.
  // extra: konu satırına girmeyen ayrıntı; gövdede başlığın altına yazılır.
  const ticketUrl = (r) => (env.PUBLIC_BASE_URL || "") + "/bilet/" + r.ticket_token;
  // Kalan bakiye için kartla ödeme bağlantısı üreten işlev (online ödeme açıksa
  // uygulama kurulurken bağlanır; ödenecek tutar yoksa null döner).
  let balanceLink = null;
  // Fatura kancası (server/invoicing.mjs, store bağlar): tahsilat, toplam ya da durum değişince
  // işlem tamamlandıktan sonra çağrılır. Fatura işindeki hata tahsilatı bozmaz; loglanır.
  let invoicingHook = null;
  const touched = (reference) =>
    db.afterCommit(async () => {
      try {
        await invoicingHook?.(reference);
      } catch (e) {
        console.error(
          JSON.stringify({
            level: "error",
            job: "invoicing",
            reference,
            error: e?.name,
            message: String(e?.message || "").slice(0, 300),
          }),
        );
      }
    });
  const extrasText = (r) =>
    extrasOf(r).length ? "\nEk hizmetler:\n" + extrasOf(r).map((e) => "- " + extraLine(e)).join("\n") : "";
  const notify = async (
    r,
    event,
    text,
    dedupeKey = event + ":" + r.reference,
    { ticket = false, documents = null, extra = "", actionUrl = null } = {},
  ) =>
    r.email &&
    notifications.enqueue({
      email: r.email,
      subject: "Rota Kars · " + text,
      body:
        (r.kind === "transfer"
          ? `Merhaba ${r.name},\n${r.reference} · ${tourName(r)}\n${transferDetailLines(r).join("\n")}\n${text}\n${extra ? extra + "\n" : ""}` +
            `\n— English —\n${transferEnglish(r, TRANSFER_EN[event] || "").filter(Boolean).join("\n")}`
          : // Özel iş: koltuk ve buluşma yok; ayrıntı satırları, İngilizce yalnız İngilizce müşteriye.
            r.kind === "custom"
            ? `Merhaba ${r.name},\n${r.reference} · ${tourName(r)}\n${customJobDetailLines(r).join("\n")}\n${text}\n${extra ? extra + "\n" : ""}` +
              (r.lang === "en" ? `\n— English —\n${customJobEnglish(r, CUSTOM_EN[event] || "").filter(Boolean).join("\n")}` : "")
          : `Merhaba ${r.name},\n${r.reference} · ${tourName(r)}\nTarih: ${r.date} · Saat: ${r.start_time}\nBuluşma: ${r.pickup}\n${text}\n${extra ? extra + "\n" : ""}Koltuklar: ${r.seats.join(", ")}.` +
            (r.transfer ? `\n${transferLine(r.transfer)}.` : "") +
            tripInfoLines(r, { customer: true })
              .map((line) => "\n" + line)
              .join("") +
            extrasText(r)) +
        (documents?.length ? `\nEkler: ${documents.map((d) => d.title).join(", ")} (PDF).` : ""),
      actionUrl: actionUrl || ticketUrl(r),
      kind: event,
      dedupeKey,
      ticket: ticket
        ? {
            headline: text,
            name: r.name,
            tour: tourName(r),
            date: r.date,
            time: r.start_time,
            pickup: r.pickup,
            seats: r.seats,
            reference: r.reference,
            transfer: r.kind === "transfer" ? transferDetailLines(r).join("\n") : r.transfer ? transferLine(r.transfer) : null,
            pickupAddress: r.pickup_address || null,
            children: childrenDetail(r.children) || null,
            note: r.customer_note || null,
            total: r.total,
            // Manuel indirim toplamı (bilet kartında "İndirim" satırı).
            discount: manualDiscountOf(r) || null,
            paid: r.net_paid || 0,
            balance: r.balance_due ?? r.total,
            status: r.status === "confirmed" ? "confirmed" : "pending",
            // QR kod her zaman bileti açar (düğme ödeme bağlantısı olsa da).
            ticketUrl: ticketUrl(r),
            // Kalan ödeme gibi ek bilgi bilet kartının altına yazılır.
            extra: extra || null,
            // Tur: ek hizmet satırları (bilet kartı, PDF ve düz metin).
            ...(extrasOf(r).length ? { extras: extrasOf(r).map((e) => extraLine(e)) } : {}),
            // Transfer: koltuk yok, "Buluşma" yerine "Alınış"; altında İngilizce özet.
            ...(r.kind === "transfer"
              ? { kind: "transfer", english: transferEnglish(r, TRANSFER_EN[event] || "").filter(Boolean) }
              : {}),
            // Özel iş: ayrıntı satırları (not, bilet kartında ayrıca "note" olarak yazılır).
            ...(r.kind === "custom"
              ? {
                  kind: "custom",
                  customLines: customJobDetailLines(r, "tr", { note: false }),
                  ...(r.lang === "en"
                    ? { english: customJobEnglish(r, CUSTOM_EN[event] || "").filter(Boolean) }
                    : {}),
                }
              : {}),
          }
        : null,
      documents: documents?.length ? documents : null,
    });
  const legalDoc = (kind, r, text) => {
    const transfer = r.kind === "transfer";
    return (
      text && {
        title: kind === "contract" ? (transfer ? "Transfer Hizmet Sözleşmesi" : "Tur Hizmet Sözleşmesi") : "Ön Bilgilendirme Formu",
        filename: `${kind === "contract" ? (transfer ? "Transfer-Hizmet-Sozlesmesi" : "Tur-Hizmet-Sozlesmesi") : "On-Bilgilendirme-Formu"}-${r.reference}.pdf`,
        text,
      }
    );
  };
  const tourName = (r) => r.tourName || tours.find((t) => t.id === r.tourId)?.name || r.tourId;
  // Transfer e-postalarının İngilizce başlığı (Türkçe metnin altında).
  const TRANSFER_EN = {
    reservation_created: "Your transfer pre-booking has been received.",
    reservation_confirmed: "Payment received, your transfer is confirmed.",
    reservation_cancelled: "Your transfer booking has been cancelled.",
    departure_reminder: "Your transfer is coming up. Please check the pickup details.",
  };
  // Özel iş e-postalarının İngilizce başlığı (yalnız İngilizce müşteride).
  const CUSTOM_EN = {
    reservation_created: "Your booking has been created; it is not confirmed yet.",
    reservation_confirmed: "Your booking is confirmed.",
    reservation_cancelled: "Your booking has been cancelled.",
    reservation_updated: "Your booking has been updated.",
    departure_reminder: "Your booking is coming up. Please check the date, time and pickup details.",
  };
  const waLink = (phone) => {
    const digits = String(phone || "").replace(/\D/g, "");
    const intl = digits.startsWith("90") ? digits : digits.replace(/^0/, "90");
    return intl.length >= 11 ? `https://wa.me/${intl}` : "";
  };
  // lines: tutar satırının altına yazılan ek satırlar (ör. kartla ödemede tahsilat ve kalan).
  const agencyAlert = (r, kind, title, lines = []) =>
    notifications.notifyAgency({
      subject: `${title}: ${r.reference} · ${tourName(r)} · ${r.date}`,
      body: [
        `${title}`,
        `${r.reference} · ${tourName(r)}`,
        ...(r.kind === "transfer"
          ? [...transferDetailLines(r), `Adres: ${r.transfer_booking?.address || ""}`]
          : r.kind === "custom"
            ? // Müşteriye görünen not aşağıda (tripInfoLines) "Müşteri notu" olarak yazılır.
              customJobDetailLines(r, "tr", { note: false })
            : [`Tarih: ${r.date} ${r.start_time} · Koltuk: ${r.seats.join(", ")}`]),
        `Müşteri: ${r.name} · ${r.phone} · ${r.email}`,
        `Tutar: ${(r.total / 100).toFixed(2)} TL · Durum: ${r.status}`,
        manualDiscountOf(r) > 0 && `İndirim: −${tl(manualDiscountOf(r))} TL`,
        ...lines,
        r.transfer && r.kind !== "transfer" && `${transferLine(r.transfer)} · ${(r.transfer.amount / 100).toFixed(2)} TL`,
        extrasOf(r).length > 0 && extrasText(r).trim(),
        r.notes && `Not: ${r.notes}`,
        waLink(r.phone) && `WhatsApp: ${waLink(r.phone)}`,
        ...tripInfoLines(r),
      ]
        .filter(Boolean)
        .join("\n"),
      actionUrl: (env.PUBLIC_BASE_URL || "") + "/yonetim?sekme=reservations&ref=" + r.reference,
      pushUrl: "/yonetim?sekme=reservations&ref=" + r.reference,
      kind,
      dedupeKey: kind + ":" + r.reference,
    });
  // Kayıttaki oda/çocuk seçimi; yolcu sayısı değiştiyse (yolcu çıkarma) oda dağılımı
  // geçersizdir, varsayılan dağılım kullanılır.
  const partyChoice = (r, count = r.seats.length) => {
    const choice = choiceOf(r.party);
    if (r.party && r.party.count !== count)
      return { childCount: Math.min(choice.childCount || 0, Math.max(0, count - 1)) };
    return choice;
  };
  // Yolcu ekleme hesabı (yolcu çıkarmanın tersi; yalnız panel). Yeni yolcular aynı
  // sefere, seferin güncel fiyatıyla eklenir. Oda/çocuk fiyatı açık turda bütün kayıt
  // yeni dağılımla hesaplanır, fark eklenir (tek kişilik odada kalan yolcuya eş
  // eklenince tek kişilik farkı düşer). Kupon indirimi aynen kalır (yeni yolculara
  // ek indirim yapılmaz). Transfer grup fiyatı yeni kişi kademesine göre güncellenir;
  // tabloda fiyat yoksa aynen kalır.
  const additionPlan = async (r, { seats, party = null }) => {
    if (isService(r))
      throw new AppError(
        409,
        r.kind === "custom"
          ? "Özel işe yolcu eklenemez; kişi sayısı değişecekse özel işi düzenleyin."
          : "Transfer rezervasyonuna yolcu eklenemez; kişi sayısı değişecekse iptal edip yeniden oluşturun.",
      );
    if (!["pending_agency", "confirmed"].includes(r.status))
      throw new AppError(409, "Bu kayda yolcu eklenemez.");
    const added = [...new Set(seats)];
    if (!added.length || added.length !== seats.length)
      throw new AppError(400, "Eklenecek her yolcu için ayrı bir koltuk seçin.");
    const d = await departures.get(r.departure_id, { allowClosed: true, allowPast: true }),
      sellable = (fromJson(r.vehicle_json, null) || d.vehicle)?.sellableSeats || d.vehicle.sellableSeats;
    if (added.some((n) => n < 1 || n > sellable))
      throw new AppError(400, `Yalnızca 1–${sellable} numaralı yolcu koltukları seçilebilir.`);
    if (added.some((n) => r.seats.includes(n)))
      throw new AppError(400, "Seçilen koltuk zaten bu rezervasyonda.");
    const taken = await db.one("seat_locks", {
      _id: { $in: added.map((n) => `${r.departure_id}:${n}`) },
      expires_at: { $gt: clock() },
    });
    if (taken) throw new AppError(409, `Koltuk ${taken.seat} dolu. Boş bir koltuk seçin.`);
    const tour = tours.find((t) => t.id === r.tourId),
      oldCount = r.seats.length,
      count = oldCount + added.length,
      kept = r.discount_amount || 0,
      fee = r.cancellation_fee || 0,
      oldSubtotal = tourBase(r),
      // Önceki yolcular sözleşmedeki fiyatla kalır; fark seferin güncel fiyatıyla eklenir.
      before = priceParty(tour, d.price, oldCount, partyChoice(r)),
      after = priceParty(tour, d.price, count, party || partyChoice(r, count)),
      extra = Math.max(0, after.subtotal - before.subtotal),
      subtotal = oldSubtotal + extra;
    let transfer = r.transfer || null;
    if (transfer) {
      const config = normalizeTransfer((await operations?.get(r.tourId))?.transfer);
      try {
        transfer = priceTransfer(config, transfer, count) || transfer;
      } catch {
        // Yeni kişi sayısı için tabloda fiyat yok: eski transfer tutarı korunur.
      }
    }
    // Manuel indirim tutarıyla aynen kalır (yeni yolculara oranlanmaz).
    const total = subtotal - kept + (transfer?.amount || 0) + fee + extrasAmount(r) - manualDiscountOf(r);
    assertNonNegative(total);
    return {
      seats: added,
      count,
      price: d.price,
      extra,
      subtotal,
      party: after.party,
      transfer,
      total,
      deposit: depositAfter(r, total),
    };
  };
  // Yolcu çıkarma (kısmi iptal) hesabı. Kişi başı bedel kayıttaki sözleşme fiyatıdır (tur
  // fiyatı sonradan değişmiş olsa da). Yüzde kuponu kalan yolculara yeniden uygulanır, TL
  // kuponu kalan bedeli aşmayacak şekilde korunur. Transfer grup fiyatıdır: kişi kademesi
  // değişirse turun güncel tablosundan yeniden fiyatlanır ama eski tutarı aşmaz; fiyat
  // yoksa aynen kalır. Müşteri isteğinde kesintisiz iptal süresi geçtiyse çıkan yolcuların
  // payının kaporası (tam iptaldeki gibi en çok net tahsilat kadar) kesinti olarak toplamda
  // kalır; acente kararıyla (waive) kesinti yapılmaz.
  const removalPlan = async (r, seats, { waive = false } = {}) => {
    if (isService(r))
      throw new AppError(
        409,
        r.kind === "custom"
          ? "Özel işte yolcu çıkarılamaz; kişi sayısı değişecekse özel işi düzenleyin."
          : "Transfer rezervasyonunda yolcu çıkarılamaz; kişi sayısı değişecekse iptal edip yeniden oluşturun.",
      );
    if (!["pending_agency", "confirmed"].includes(r.status))
      throw new AppError(409, "Bu kayıttan yolcu çıkarılamaz.");
    const removed = [...new Set(seats)];
    if (!removed.length || removed.length !== seats.length || removed.some((n) => !r.seats.includes(n)))
      throw new AppError(400, "Çıkarılacak yolcuları rezervasyondaki koltuklardan seçin.");
    if (removed.length >= r.seats.length)
      throw new AppError(400, "Bütün yolcular çıkarılamaz; rezervasyonun tamamı için İptal'i kullanın.");
    const keep = r.seats.map((_, i) => i).filter((i) => !removed.includes(r.seats[i])),
      count = r.seats.length,
      kept = r.discount_amount || 0,
      oldFee = r.cancellation_fee || 0,
      oldSubtotal = tourBase(r),
      subtotal = Math.round((oldSubtotal * keep.length) / count),
      discount = r.discount_percent
        ? Math.min(kept, Math.round((subtotal * r.discount_percent) / 100))
        : Math.min(kept, subtotal);
    let transfer = r.transfer || null;
    const tier = transfer && tierFor(keep.length);
    if (tier && tier.id !== transfer.tier) {
      const config = normalizeTransfer((await operations?.get(r.tourId))?.transfer),
        table = transfer.direction === "both" ? "roundTrip" : "oneWay",
        price = config.enabled ? config[table]?.[transfer.destination || "kars"]?.[transfer.point]?.[tier.id] : null;
      if (price)
        transfer = { ...transfer, tier: tier.id, tierLabel: tier.label, amount: Math.min(price, transfer.amount) };
    }
    // Ekstra kalemler yolcu çıkarmadan etkilenmez: payın dışında kalır, toplamda aynen durur.
    // Manuel indirim (D) sabit tutardır ve kalan yolcularda kalır: çıkan yolcuların payı
    // indirimsiz hesaplanır (kesinti de bu paydan), yeni toplamdan D yine düşülür.
    const ex = extrasAmount(r),
      D = manualDiscountOf(r),
      base = subtotal - discount + (transfer?.amount || 0),
      share = r.total + D - oldFee - ex - base,
      q = cancellationQuote({
        tour: tours.find((t) => t.id === r.tourId),
        date: r.date,
        startTime: r.start_time,
        total: share,
        netPaid: r.net_paid,
        now: clock(),
        depositPercent: DEPOSIT_PERCENT,
      }),
      fee = waive ? 0 : q.customer.retained,
      total = base + ex + oldFee + fee - D;
    assertNonNegative(total);
    return {
      seats: removed,
      names: removed.map((n) => r.passengers[r.seats.indexOf(n)]),
      keep,
      subtotal,
      discount,
      transfer,
      share,
      late: q.late,
      freeUntil: q.freeUntil,
      fee,
      total,
      // Turda ödenecek kayıt kapora istemez; tam ödeme tam, kapora %30 kalır.
      deposit: depositAfter(r, total),
      // Yeni bedeli aşan tahsilat iade edilebilir.
      refund: Math.max(0, r.net_paid - total),
    };
  };
  // Ekstra kalem toplamları: ekle / düzenle / sil aynı hesabı kullanır. Tur, transfer ve
  // kesinti kısımları dokunulmaz; yalnız ekstra tutarının farkı toplama yansır. Kapora
  // kuralı yolcu eklemedekiyle aynıdır (turda ödemede 0, tam ödemede toplam, aksi %30).
  const extraTotals = (r, nextExtras) => {
    if (r.kind || !["pending_agency", "confirmed"].includes(r.status))
      throw new AppError(409, r.kind ? "Ekstra kalem yalnız tur rezervasyonuna eklenebilir." : "Bu kayda ekstra eklenemez.");
    const extras_amount = nextExtras.reduce((n, e) => n + e.amount, 0),
      total = r.total - extrasAmount(r) + extras_amount;
    // Manuel indirim toplamın içinde kalır; ekstra düşünce toplam eksiye inemez.
    assertNonNegative(total);
    return {
      extras_amount,
      total,
      deposit: depositAfter(r, total),
      refundable: Math.max(0, r.net_paid - total),
    };
  };
  const findExtra = (r, id) => {
    const found = extrasOf(r).find((e) => e.id === id);
    if (!found) throw new AppError(404, "Ekstra kalem bulunamadı.");
    return found;
  };
  // id yok → ekle; id + input → düzenle; id + input yok → sil.
  const extraPlan = (r, id, input, by) => {
    const list = extrasOf(r),
      now = clock();
    let entry, next;
    if (!id) {
      entry = {
        id: randomUUID(),
        type: input.type,
        label: input.label,
        amount: input.amount,
        nonRefundable: Boolean(input.nonRefundable),
        ...(input.date ? { date: input.date } : {}),
        created_at: now,
        created_by: by ? { id: by.id, name: by.name } : null,
        updated_at: now,
      };
      next = [...list, entry];
    } else {
      const old = findExtra(r, id);
      entry = input
        ? {
            ...old,
            type: input.type,
            label: input.label,
            amount: input.amount,
            nonRefundable: Boolean(input.nonRefundable),
            date: input.date,
            updated_at: now,
          }
        : old;
      if (input && !input.date) delete entry.date;
      next = input ? list.map((e) => (e.id === id ? entry : e)) : list.filter((e) => e.id !== id);
    }
    return { entry, next, totals: extraTotals(r, next) };
  };
  const writeExtra = async (reference, id, input, { by, send, refundNote = "", event, heading }) => {
    if (input) input = extraInputSchema().parse(input);
    return tx(async () => {
      await cleanup();
      const r = await api.get(reference),
        { entry, next, totals } = extraPlan(r, id, input, by);
      await db.update(
        "reservations",
        { _id: r.id },
        { extras: next, extras_amount: totals.extras_amount, total: totals.total, deposit: totals.deposit },
      );
      await audit(r, event, {
        id: entry.id,
        type: entry.type,
        amount: entry.amount,
        totalBefore: r.total,
        totalAfter: totals.total,
      });
      await touched(reference);
      const updated = await api.get(reference);
      if (send) await sendUpdated(updated, { lines: [`${heading}: ${extraLine(entry)}`], totalBefore: r.total, refundNote });
      return updated;
    });
  };
  // Müşteriye "Rezervasyonunuz güncellendi." e-postası (ekstra kalem, özel iş düzenlemesi):
  // değişiklik satırları, totalBefore verilirse güncel toplam, kalan ödeme, varsa iade notu ve
  // online ödeme açıksa güvenli ödeme bağlantısı (e-postanın düğmesi olur).
  const sendUpdated = async (updated, { lines = [], totalBefore = null, refundNote = "" } = {}) => {
    const payUrl = updated.balance_due > 0 && updated.email && balanceLink ? await balanceLink(updated).catch(() => null) : null;
    await notify(
      updated,
      "reservation_updated",
      "Rezervasyonunuz güncellendi.",
      "reservation_updated:" + updated.reference + ":" + randomUUID(),
      {
        extra: [
          ...lines,
          totalBefore !== null && `Güncel toplam: ${tl(updated.total)} TL (önceki ${tl(totalBefore)} TL).`,
          updated.balance_due > 0 && `Kalan ödeme: ${tl(updated.balance_due)} TL.`,
          refundNote,
          payUrl && `Güvenli ödeme bağlantısı: ${payUrl}`,
        ]
          .filter(Boolean)
          .join("\n"),
        actionUrl: payUrl,
      },
    );
  };
  // Hatırlatmadaki kalan ödeme: tutar ve online ödeme açıksa güvenli ödeme bağlantısı (e-postanın
  // düğmesi olur, bilet bağlantısı gövdede kalır). before: bağlantı cümlesinin başı; fallback:
  // bağlantı yoksa yazılan cümle.
  const reminderBalance = async (r, { before, fallback }) => {
    const balance = Math.max(0, Number(r.balance_due) || 0),
      payUrl = balance > 0 && r.email && balanceLink ? await balanceLink(r).catch(() => null) : null;
    return {
      payUrl,
      extra:
        balance > 0
          ? `Kalan ödemeniz ${tl(balance)} TL. ` +
            (payUrl
              ? `${before} aşağıdaki güvenli ödeme bağlantısından kartla (3D Secure) ödeyebilirsiniz. Acentemiz telefonla, e-postayla veya mesajla kart bilgisi istemez.`
              : fallback) +
            (payUrl ? `\nBiletiniz: ${ticketUrl(r)}` : "")
          : "",
    };
  };
  // Manuel indirimi yapan / geri alan yönetici (denetim kaydı ve indirim satırı).
  const byOf = (by) => (by ? { id: by.id || null, name: by.name || by.email || "" } : null);
  // Her manuel indirim ve geri alma acenteye bildirilir (e-posta + yönetici uygulaması):
  // tutar, açıklama, yapan kişi, toplamın öncesi / sonrası. Açıklama yalnız ekibe gider.
  const discountAlert = (r, entry, { removed = false, totalBefore, totalAfter, by }) => {
    const title = removed ? "İndirim geri alındı" : "İndirim uygulandı",
      sign = removed ? "+" : "−";
    return notifications.notifyAgency({
      subject: `${title}: ${r.reference} · ${sign}${tl(entry.amount)} TL`,
      body: [
        title,
        `${r.reference} · ${tourName(r)} · ${r.name}`,
        `Tutar: ${sign}${tl(entry.amount)} TL${entry.percent ? ` (%${entry.percent})` : ""}`,
        `Açıklama: ${entry.reason}`,
        `Yapan: ${by?.name || "-"}`,
        `Toplam: ${tl(totalBefore)} TL → ${tl(totalAfter)} TL · Kalan: ${tl(r.balance_due || 0)} TL`,
      ].join("\n"),
      actionUrl: (env.PUBLIC_BASE_URL || "") + "/yonetim?sekme=reservations&ref=" + r.reference,
      pushUrl: "/yonetim?sekme=reservations&ref=" + r.reference,
      kind: removed ? "manual_discount_removed" : "manual_discount",
      dedupeKey: (removed ? "manual-discount-removed:" : "manual-discount:") + r.reference + ":" + entry.id,
    });
  };
  const api = {
    // Hatırlatma e-postasına eklenecek ödeme bağlantısının üreticisi (server/app.mjs).
    useBalanceLink(fn) {
      balanceLink = fn;
    },
    // Fatura kontrolü (server/store.mjs: invoicing.consider) ve kancanın kendisi (özel iş
    // düzenlemesi de çağırır).
    useInvoicing(fn) {
      invoicingHook = fn;
    },
    touched,
    // Özel iş düzenlemesi (server/custom-job.mjs): "Rezervasyonunuz güncellendi." e-postası.
    async notifyUpdated(reference, { lines = [], totalBefore = null, refundNote = "" } = {}) {
      await sendUpdated(await api.get(reference, { fresh: false }), { lines, totalBefore, refundNote });
    },
    async get(reference, { fresh = true } = {}) {
      if (fresh) await cleanup();
      return parse(
        await db.one("reservations", { reference: reference.toUpperCase() }),
      );
    },
    // Panel listesi: tur günü, durum ve serbest arama (referans, ad, telefon, e-posta).
    // from/to: tur tarihi aralığı (iki uç dahil); date tek gün içindir.
    async list({ date, from, to, all = false, status, q, flag } = {}) {
      await cleanup();
      const dateFilter = date ? { date } : from || to ? { date: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } } : null;
      // Seferi olmayan kayıtların (online transfer, özel iş) kendi tarihi (service_date) vardır.
      const filter = dateFilter
        ? {
            $and: [
              {
                $or: [
                  {
                    departure_id: {
                      $in: (
                        await db.find("departures", dateFilter, { projection: { id: 1 } })
                      ).map((d) => d.id),
                    },
                  },
                  { kind: { $in: ["transfer", "custom"] }, service_date: dateFilter.date },
                ],
              },
            ],
          }
        : {};
      if (flag === "transfer") filter.kind = "transfer";
      if (flag === "custom") filter.kind = "custom";
      if (status) filter.status = status;
      // Hızlı filtreler: iptal talebi bekleyenler ve bakiyesi kalan aktif kayıtlar.
      if (flag === "cancel_request")
        Object.assign(filter, {
          cancellation_requested_at: { $exists: true, $ne: null },
          status: { $in: ["pending_agency", "confirmed"] },
        });
      if (flag === "balance") filter.status = { $in: ["pending_agency", "confirmed"] };
      const text = String(q || "").trim().slice(0, 80);
      if (text) {
        const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const digits = text.replace(/\D/g, "");
        const or = [
          { reference: { $regex: escaped, $options: "i" } },
          { name: { $regex: escaped, $options: "i" } },
          { email: { $regex: escaped, $options: "i" } },
          { passengers: { $regex: escaped, $options: "i" } },
        ];
        // Telefon farklı yazılmış olabilir (0555 111 22 33 / 5551112233): son hanelerle eşleşir.
        if (digits.length >= 4)
          or.push({ phone: { $regex: digits.slice(-10).split("").join("\\D*"), $options: "i" } });
        filter.$or = or;
      }
      const rows = await db.find("reservations", filter, {
        sort: { created_at: -1 },
        ...(all ? {} : { limit: 500 }),
        projection: { reference: 1 },
      });
      const list = await Promise.all(
        rows.map((r) => api.get(r.reference, { fresh: false })),
      );
      return flag === "balance" ? list.filter((r) => r.balance_due > 0) : list;
    },
    // legal: siteden gelen kayıtta müşterinin onayladığı ön bilgilendirme formu
    // ({ onlinePayment, depositPercent, othersDeclared }). Metin onay anındaki
    // hâliyle kayda yazılır ve e-postaya eklenir.
    async created(reference, { byAgency = false, legal = null, notifyCustomer = true } = {}) {
      let r = await api.get(reference);
      let extra = "";
      if (legal) {
        const tour = serviceFor(r);
        extra = preInfoText(legalDataFromReservation(r, tour, legal));
        await db.update(
          "reservations",
          { _id: r.id },
          {
            legal_version: r.kind === "transfer" ? TRANSFER_LEGAL_VERSION : LEGAL_VERSION,
            pre_info_accepted_at: r.created_at,
            pre_info_text: extra,
            // Rezervasyon adımında ayrı ayrı işaretlenen onay kutuları.
            booking_consents: {
              pre_info: r.created_at,
              service_contract: r.created_at,
              cancellation_terms: r.created_at,
              kvkk_notice: r.created_at,
            },
            others_declared: Boolean(legal.othersDeclared),
          },
        );
        r = await api.get(reference, { fresh: false });
      }
      if (notifyCustomer) await notify(
        r,
        "reservation_created",
        "Ön rezervasyon talebiniz alındı; henüz kesin bilet veya ödeme değildir.",
        undefined,
        { ticket: true, documents: [legalDoc("pre_info", r, extra)].filter(Boolean) },
      );
      // Acentenin kendi eklediği kayıt için ekibe "yeni rezervasyon" bildirimi gitmez.
      // Online transferde ekip, ödeme tamamlanınca (onayda) haberdar edilir.
      if (!byAgency && r.kind !== "transfer") await agencyAlert(r, "reservation_created", "Yeni ön rezervasyon");
      return r;
    },
    // via: "online" (kartla ödeme sonrası otomatik) | "agency" (panelden onay).
    // belowDeposit: acente, tahsilat kaporanın altındayken uyarıyı görüp yine de onaylar.
    // Yalnız panel onayında geçerlidir; istisna denetim kaydına tutarlarıyla yazılır.
    async confirm(reference, { via = "agency", depositPercent, belowDeposit = false } = {}) {
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference);
        if (r.status === "confirmed") return r;
        if (r.status !== "pending_agency")
          throw new AppError(
            409,
            "Yalnız bekleyen ön rezervasyon onaylanabilir.",
          );
        const short = r.net_paid < r.deposit;
        if (short && !(belowDeposit && via === "agency"))
          throw new AppError(
            409,
            `Onay için en az seçilen kapora/tam ödeme tutarının tahsilatı kaydedilmeli (kayıtlı ${tl(r.net_paid)} TL, gereken ${tl(r.deposit)} TL).`,
          );
        await db.update(
          "reservations",
          { _id: r.id },
          {
            status: "confirmed",
            confirmed_at: clock(),
            expires_at: longExpiry(clock()),
          },
        );
        await db.updateMany(
          "seat_locks",
          { owner: r.reference },
          { expires_at: longExpiry(clock()) },
        );
        await audit(r, "confirmed", short ? { via, belowDeposit: { paid: r.net_paid, deposit: r.deposit } } : { via });
        let updated = await api.get(reference);
        // Sözleşme onay anında kurulur; metni kayda yazılır ve onay e-postasıyla gider.
        const tour = serviceFor(updated);
        const contract = tour
          ? contractText({
              ...legalDataFromReservation(updated, tour, { depositPercent, onlinePayment: via === "online" }),
              confirmedAt: updated.confirmed_at,
              via,
            })
          : "";
        if (contract) {
          await db.update(
            "reservations",
            { _id: r.id },
            {
              contract_text: contract,
              contract_version:
                updated.kind === "transfer"
                  ? TRANSFER_LEGAL_VERSION
                  : LEGAL_VERSION,
              contract_at: updated.confirmed_at,
            },
          );
          updated = await api.get(reference, { fresh: false });
        }
        // Rezervasyondan sonra ek hizmet eklendiyse e-postadaki ön bilgilendirme güncel toplamı gösterir;
        // kayıtlı metin kabul edilenin kaydı olarak değişmez.
        const preInfo =
          tour && updated.pre_info_text && extrasOf(updated).length > 0
            ? preInfoText(
                legalDataFromReservation(updated, tour, { depositPercent, onlinePayment: via === "online" }),
              )
            : updated.pre_info_text;
        const documents = [legalDoc("contract", updated, contract), legalDoc("pre_info", updated, preInfo)].filter(Boolean);
        await notify(
          updated,
          "reservation_confirmed",
          via === "online"
            ? "Ödemeniz alındı, rezervasyonunuz onaylandı."
            : "Rezervasyonunuz acente tarafından onaylandı.",
          undefined,
          { ticket: true, documents },
        );
        // Online transfer: ekip ödeme tamamlanınca haberdar edilir (araç ve şoför planı için).
        if (updated.kind === "transfer")
          await agencyAlert(
            updated,
            "transfer_confirmed",
            "Yeni transfer (ödendi)",
          );
        // Kartla ödenip kendiliğinden onaylanan tur ve özel iş: acente ödemeyi öğrenir. Panelden
        // açılıp ödeme bağlantısıyla ödenen kayıtta acentenin başka haberi olmaz; sitedeki turda
        // "Yeni ön rezervasyon" bildiriminden sonra ödeme de bildirilir. Kalan bakiyenin kartla
        // ödenmesi ayrıca bildirilir (payments.mjs).
        else if (via === "online") {
          const custom = updated.kind === "custom";
          await agencyAlert(
            updated,
            custom ? "custom_paid" : "tour_paid",
            custom ? "Özel iş kartla ödendi" : "Tur rezervasyonu kartla ödendi",
            [`Net tahsilat: ${tl(updated.net_paid)} TL · Kalan: ${tl(updated.balance_due)} TL`],
          );
        }
        return updated;
      });
    },
    // Panelden elle girilen tahsilat/iadede externalReference verilmez: kayda tekil bir
    // iç referans yazılır, acentenin yazdığı serbest metin (dekont/makbuz no, not) note olur.
    // Böylece kısa, boş ya da tekrar eden not bir tahsilatı engellemez.
    async payment(
      reference,
      { amount, method, externalReference, note = "", kind = "payment", by = null },
    ) {
      if (!externalReference) {
        // Online ödemenin referansı bankanın işlem numarasıdır; eksikse çift tahsilat koruması
        // sessizce kaybolmasın diye işlem durdurulur.
        if (!MANUAL_METHODS.includes(method)) throw new AppError(500, "Ödeme referansı eksik; işlem kaydedilmedi.");
        externalReference = "PANEL-" + randomUUID();
      }
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference),
          previous = await db.one("payment_ledger", {
            method,
            external_reference: externalReference,
            kind,
          });
        if (previous) {
          if (
            previous.reservation_id !== r.id ||
            Number(previous.amount) !== amount
          )
            throw new AppError(
              409,
              "İşlem referansı başka bir kayıtta kullanılmış.",
            );
          return r;
        }
        if (!Number.isSafeInteger(amount) || amount <= 0)
          throw new AppError(400, "Geçerli bir tutar girin.");
        if (
          kind === "payment" &&
          (["cancelled", "expired", "completed"].includes(r.status) ||
            amount > r.total - r.net_paid)
        )
          throw new AppError(
            409,
            "Tahsilat tutarı kalan borcu aşıyor veya kayıt tahsilata kapalı.",
          );
        if (kind === "refund" && amount > r.net_paid)
          throw new AppError(409, "İade tutarı net tahsilatı aşamaz.");
        const ledgerId = randomUUID();
        await db.insert("payment_ledger", ledgerId, {
          id: ledgerId,
          reservation_id: r.id,
          kind,
          amount,
          method,
          external_reference: externalReference,
          note,
          // Panelden elle girilen kayıtta kaydeden yönetici (online ödemede yok).
          recorded_by: by ? { id: by.id || null, name: by.name || by.email || "" } : null,
          created_at: clock(),
        });
        if (kind === "payment") {
          await db.update(
            "reservations",
            { _id: r.id },
            { expires_at: longExpiry(clock()) },
          );
          await db.updateMany(
            "seat_locks",
            { owner: r.reference },
            { expires_at: longExpiry(clock()) },
          );
        }
        await audit(r, kind, { amount, method, externalReference, note });
        await touched(reference);
        const updated = await api.get(reference);
        if (kind === "payment" && updated.net_paid >= updated.total)
          await members.rewardReferral(r.member_id, "paid");
        return updated;
      });
    },
    // Acentenin müşteriye gönderdiği kartla ödeme bağlantısı (kalan bakiye / kapora).
    async sendPaymentLink(reference, url) {
      const r = await api.get(reference);
      if (!r.email) throw new AppError(409, "Bu rezervasyonda e-posta adresi yok; bağlantıyı WhatsApp'tan gönderin.");
      const amount = r.status === "confirmed" ? r.balance_due : Math.max(0, r.deposit - r.net_paid);
      if (!["pending_agency", "confirmed"].includes(r.status) || !(amount > 0))
        throw new AppError(409, "Bu rezervasyonda ödenecek tutar yok.");
      await notifications.enqueue({
        email: r.email,
        subject: "Rota Kars · Kartla ödeme bağlantınız",
        body:
          `Merhaba ${r.name},\n${r.reference} · ${tourName(r)}\nTarih: ${r.date} · Saat: ${r.start_time}\n` +
          `${r.status === "confirmed" ? "Kalan" : "Kapora"} tutarı ${(amount / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2 })} TL'yi aşağıdaki bağlantıdan Vakıfbank güvenli ödeme sayfasında kartla (3D Secure) ödeyebilirsiniz.\n` +
          "Acentemiz telefonla, e-postayla veya mesajla kart bilgisi istemez.",
        actionUrl: url,
        kind: "payment_link",
        // Aynı gün aynı tutar için tek e-posta; tutar değişirse yeniden gönderilebilir.
        dedupeKey: `payment-link:${r.reference}:${amount}:${new Date(clock()).toISOString().slice(0, 10)}`,
      });
      await audit(r, "payment_link_sent", { amount });
      return { sent: true, amount };
    },
    async requestCancellation(reference, email) {
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference);
        if (r.email !== email.toLowerCase())
          throw new AppError(404, "Rezervasyon bulunamadı.");
        if (["cancelled", "expired"].includes(r.status)) return r;
        if (r.status === "completed")
          throw new AppError(
            409,
            "Tamamlanan tur için acenteyle iletişime geçin.",
          );
        // Özel işi yalnız acente iptal eder: ödenmemiş olsa da müşteri yalnız talep gönderir.
        if (r.status === "pending_agency" && r.net_paid === 0 && r.kind !== "custom") {
          await db.update(
            "reservations",
            { _id: r.id },
            {
              status: "cancelled",
              cancellation: { reason: "customer_site", note: "", at: clock(), by: null },
            },
          );
          await db.remove("seat_locks", { owner: r.reference });
          await members.releaseCoupons();
          await touched(reference);
        } else
          await db.update(
            "reservations",
            { _id: r.id },
            { cancellation_requested_at: clock() },
          );
        await audit(r, "cancellation_requested", {});
        const updated = await api.get(reference);
        await agencyAlert(
          updated,
          "cancellation_requested",
          updated.status === "cancelled"
            ? "Müşteri ön rezervasyonu iptal etti"
            : "Müşteri iptal talep etti",
        );
        return updated;
      });
    },
    // Acente, müşterinin iptalden vazgeçtiğini teyit edince talebi kaldırır; kalan ödeme
    // (Rezervasyonum, ödeme bağlantısı) yeniden açılır.
    async dismissCancellation(reference) {
      return tx(async () => {
        const r = await api.get(reference);
        if (
          !r.cancellation_requested_at ||
          !["pending_agency", "confirmed"].includes(r.status)
        )
          throw new AppError(409, "Bu kayıtta bekleyen bir iptal talebi yok.");
        await db.update(
          "reservations",
          { _id: r.id },
          { cancellation_requested_at: null },
        );
        await audit(r, "cancellation_dismissed", {
          requestedAt: r.cancellation_requested_at,
        });
        return api.get(reference);
      });
    },
    // Manuel indirim (panel): açıklama zorunlu, tutar en çok kalan bakiye (toplam − net
    // tahsilat). Toplam ve kapora yeniden yazılır; denetim kaydı ve acente bildirimi her
    // indirimde, müşteriye "güncellendi" e-postası notify ile (açıklama müşteriye yazılmaz).
    // Aynı requestId ile gelen ikinci istek (çift tıklama) yeni indirim yazmaz.
    async addDiscount(reference, raw, { by = null, notify: send = true } = {}) {
      const input = discountInputSchema().parse(raw);
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference);
        if (!["pending_agency", "confirmed"].includes(r.status))
          throw new AppError(409, "Bu kayda indirim yapılamaz.");
        // Aynı istek yeniden gelirse (çift tıklama, ağ hatası) ikinci indirim yazılmaz; aynı kimlikle
        // farklı tutar ya da açıklama gelirse ilk kayıt korunur ve istek reddedilir.
        const repeat = input.requestId && discountsOf(r).find((e) => e.id === input.requestId);
        if (repeat) {
          if (repeat.amount === discountAmount(r.total + repeat.amount, input) && repeat.reason === input.reason) return r;
          throw new AppError(
            409,
            `Bu indirim isteği daha önce farklı bir tutarla kaydedildi (−${tl(repeat.amount)} TL). Listeyi kontrol edin; yeni indirim için pencereyi yeniden açın.`,
          );
        }
        // Kart satışı bankada işlenirken (ödeme kilidi açık) indirim yapılmaz: ödeme kalan
        // borcu aşacağı için kayda işlenemez, kart çekilmiş ama işlenmemiş kalırdı.
        if (await db.one("payment_locks", { _id: r.reference, expires_at: { $gt: clock() } }))
          throw new AppError(
            409,
            "Bu rezervasyonda kartla ödeme şu anda bankada işleniyor. Birkaç dakika sonra yeniden deneyin.",
          );
        const amount = discountAmount(r.total, input),
          room = Math.max(0, r.total - r.net_paid);
        if (amount < 1) throw new AppError(400, "İndirim tutarı en az 0,01 TL olmalı.");
        if (amount > room)
          throw new AppError(
            409,
            `İndirim en çok kalan bakiye kadar olabilir (${tl(room)} TL). Para geri verilecekse önce İade sekmesinden iadeyi kaydedin.`,
          );
        const entry = {
            id: input.requestId || randomUUID(),
            amount,
            percent: input.percent ?? null,
            reason: input.reason,
            created_at: clock(),
            created_by: byOf(by),
          },
          total = r.total - amount;
        await db.update(
          "reservations",
          { _id: r.id },
          {
            manual_discounts: [...discountsOf(r), entry],
            manual_discount_amount: manualDiscountOf(r) + amount,
            total,
            deposit: depositAfter(r, total),
          },
        );
        await touched(reference);
        const updated = await api.get(reference);
        await api.noteDiscount(updated, entry, { totalBefore: r.total, totalAfter: total });
        if (send)
          await sendUpdated(updated, { lines: [`İndirim uygulandı: −${tl(amount)} TL.`], totalBefore: r.total });
        return updated;
      });
    },
    // İndirimin denetim kaydı ve acente bildirimi (yeni rezervasyonda store.adminReserve de çağırır).
    async noteDiscount(r, entry, { totalBefore, totalAfter }) {
      await audit(r, "manual_discount_added", {
        id: entry.id,
        amount: entry.amount,
        percent: entry.percent,
        reason: entry.reason,
        by: entry.created_by,
        totalBefore,
        totalAfter,
      });
      await discountAlert(r, entry, { totalBefore, totalAfter, by: entry.created_by });
    },
    // Geri alma sözleşme kurulmuş olsa da serbesttir (yanlış girişi düzeltmek için); panel uyarır.
    async removeDiscount(reference, id, { by = null, notify: send = true } = {}) {
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference);
        if (!["pending_agency", "confirmed"].includes(r.status))
          throw new AppError(409, "Bu kayıtta indirim geri alınamaz.");
        const entry = discountsOf(r).find((e) => e.id === id);
        if (!entry) throw new AppError(404, "İndirim bulunamadı.");
        const total = r.total + entry.amount;
        await db.update(
          "reservations",
          { _id: r.id },
          {
            manual_discounts: discountsOf(r).filter((e) => e.id !== id),
            manual_discount_amount: Math.max(0, manualDiscountOf(r) - entry.amount),
            total,
            deposit: depositAfter(r, total),
          },
        );
        await audit(r, "manual_discount_removed", {
          id,
          amount: entry.amount,
          reason: entry.reason,
          by: byOf(by),
          totalBefore: r.total,
          totalAfter: total,
        });
        await touched(reference);
        const updated = await api.get(reference);
        await discountAlert(updated, entry, { removed: true, totalBefore: r.total, totalAfter: total, by: byOf(by) });
        if (send)
          await sendUpdated(updated, {
            lines: [`Daha önce uygulanan ${tl(entry.amount)} TL indirim kaldırıldı.`],
            totalBefore: r.total,
          });
        return updated;
      });
    },
    // refundNote: panelde iptalle birlikte iade de yapılıyorsa müşteriye giden e-postada
    // "iade ayrıca yürütülür" yerine yazılır. invoicing: false → fatura kontrolü burada yapılmaz;
    // iadeli iptalde panel ucu iadeden sonra çağırır (kapora henüz kayıttayken "faturasız
    // tahsilat" uyarısı yanlış çıkmasın).
    // reason, note, by: iptalin nedeni, açıklaması ve iptal eden (server/cancellations.mjs); panel
    // ucunda zorunludur. Açıklama serbest metindir: denetim satırına yalnız neden yazılır.
    async cancel(reference, { refundNote = "", invoicing = true, reason = null, note = "", by = null } = {}) {
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference);
        if (r.status === "completed")
          throw new AppError(409, "Tamamlanmış tur iptal edilemez.");
        if (r.status === "cancelled") return r;
        const actor = by ? { id: by.id || null, name: by.name || "" } : null;
        await db.update(
          "reservations",
          { _id: r.id },
          { status: "cancelled", cancellation: { reason, note, at: clock(), by: actor } },
        );
        await db.remove("seat_locks", { owner: r.reference });
        await members.releaseCoupons();
        await audit(r, "cancelled", { refundDue: r.net_paid, ...(reason ? { cancelReason: reason, by: actor } : {}) });
        if (invoicing) await touched(reference);
        const updated = await api.get(reference);
        await notify(
          updated,
          "reservation_cancelled",
          "Rezervasyonunuz iptal edildi. " +
            (refundNote || "Tahsilat varsa iade ayrıca acente tarafından yürütülür."),
        );
        return updated;
      });
    },
    async move(reference, { departureId, seats }) {
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference);
        if (isService(r))
          throw new AppError(
            409,
            r.kind === "custom"
              ? "Özel iş sefere taşınamaz; tarih veya saat değişikliği için özel işi düzenleyin."
              : "Transfer rezervasyonu sefere taşınamaz; tarih veya saat değişikliği için müşteriyle görüşüp iptal edin ve yeniden oluşturun.",
          );
        if (!["pending_agency", "confirmed"].includes(r.status))
          throw new AppError(409, "Bu kayıt başka sefere taşınamaz.");
        const d = await departures.get(departureId);
        if (d.tour_id !== r.tourId)
          throw new AppError(
            400,
            "Yalnız aynı turun başka seferine taşıyabilirsiniz.",
          );
        if (
          seats.length !== r.passengers.length ||
          new Set(seats).size !== seats.length ||
          seats.some(
            (n) => !Number.isInteger(n) || n < 1 || n > d.vehicle.sellableSeats,
          )
        )
          throw new AppError(
            400,
            "Her yolcu için geçerli ve farklı bir koltuk seçin.",
          );
        if (
          r.departure_id === departureId &&
          JSON.stringify(r.seats) === JSON.stringify(seats)
        )
          return r;
        for (const n of seats) {
          const lock = await db.one("seat_locks", {
            _id: `${d.id}:${n}`,
            expires_at: { $gt: clock() },
          });
          if (lock && lock.owner !== r.reference)
            throw new AppError(
              409,
              "Hedef koltuk dolu. Eski rezervasyon korunuyor.",
            );
        }
        // Aynı seferde yalnız koltuk değişir: sözleşmedeki bedel, turun fiyatı sonradan
        // değişmiş olsa da aynen kalır. Başka sefere taşımada bedel yeni seferin fiyatıyla
        // hesaplanır; yüzde kuponu yeniden uygulanır, TL kuponu tutarıyla korunur.
        // Transfer bedeli taşımada aynen kalır (kupon yalnız tur bedeline uygulanır).
        // Yolcu çıkarmadan kalan iptal kesintisi (cancellation_fee) taşımada da toplamda kalır.
        const sameDeparture = r.departure_id === departureId,
          transfer = r.transfer_amount || 0,
          kept = r.discount_amount || 0,
          fee = r.cancellation_fee || 0,
          repriced = sameDeparture
            ? null
            : priceParty(tours.find((t) => t.id === d.tour_id), d.price, seats.length, partyChoice(r)),
          subtotal = sameDeparture ? tourBase(r) : repriced.subtotal,
          discount = sameDeparture
            ? kept
            : r.discount_percent
              ? Math.round((subtotal * r.discount_percent) / 100)
              : Math.min(kept, subtotal),
          tourTotal = subtotal - discount,
          // Manuel indirim taşımada tutarıyla aynen kalır.
          total = sameDeparture ? r.total : tourTotal + transfer + fee + extrasAmount(r) - manualDiscountOf(r);
        assertNonNegative(total);
        if (r.net_paid > total)
          throw new AppError(
            409,
            "Yeni bedeli aşan tahsilat var. Önce fark iadesini kaydedin.",
          );
        const expires =
          r.net_paid > 0 || r.status === "confirmed"
            ? longExpiry(clock())
            : clock() + 86400000;
        await db.remove("seat_locks", { owner: r.reference });
        // Süresi dolmuş başka bir kilit kalmışsa yerine yazılır.
        for (const seat of seats)
          await db.upsert("seat_locks", `${d.id}:${seat}`, {
            departure_id: d.id,
            seat,
            owner: r.reference,
            expires_at: expires,
          });
        await db.update(
          "reservations",
          { _id: r.id },
          {
            departure_id: d.id,
            seats,
            // Binmiş yolcu yeni koltuğunda da binmiş sayılır.
            ...(r.checked_in_at
              ? { boarded_seats: seats.filter((_, i) => boardedSeats(r).includes(r.seats[i])) }
              : {}),
            vehicle_json: d.vehicle,
            subtotal,
            ...(repriced ? { party: repriced.party } : {}),
            discount_amount: subtotal - tourTotal,
            total,
            // Turda ödenecek kayıt kapora istemez; tam ödeme tam, kapora %30 kalır.
            deposit: sameDeparture ? r.deposit : depositAfter(r, total),
            expires_at: expires,
          },
        );
        const id = randomUUID();
        // Toplam tutarları fatura kontrolü içindir (açılıştan önceki toplam geçmişi; invoicing.mjs).
        await audit(r, "moved", {
          from: r.departure_id,
          to: d.id,
          seats,
          totalBefore: r.total,
          totalAfter: total,
        });
        await touched(reference);
        const updated = await api.get(reference);
        await notifications.enqueue({
          email: r.email,
          subject: "Rota Kars · Yolculuk bilgileriniz güncellendi",
          body: `${r.reference}\nYeni tarih: ${d.date} ${d.start_time}\nBuluşma: ${d.pickup}\nKoltuk: ${seats.join(", ")}\nGüncel tur bedeli: ${(total / 100).toFixed(2)} TL.`,
          kind: "reservation_moved",
          dedupeKey: "move:" + id,
        });
        return updated;
      });
    },
    // Müşteri ödeme ekranında kapora / tam ödeme arasında geçiş yapar. Yalnız
    // henüz hiç ödeme alınmamış ön rezervasyonda; kayıttaki ön bilgilendirme
    // formu yeni ödeme planıyla yeniden yazılır.
    async changePaymentMode(reference, mode, { depositPercent, onlinePayment = false } = {}) {
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference, { fresh: false });
        if (r.payment_mode === mode) return r;
        // Yalnız online transfer tam ödemelidir (b). Özel işte kapora ↔ tam ödeme turdaki
        // kurallarla serbesttir; ön bilgilendirme metni olmadığı için yeniden yazılmaz.
        if (r.kind === "transfer")
          throw new AppError(
            409,
            "Online transfer tam ödemelidir; kapora seçilemez.",
          );
        if (r.status !== "pending_agency" || r.net_paid > 0 || !["deposit", "full"].includes(r.payment_mode))
          throw new AppError(409, "Bu rezervasyonun ödeme planı artık değiştirilemez.");
        await db.update(
          "reservations",
          { _id: r.id },
          { payment_mode: mode, deposit: mode === "full" ? r.total : depositFor(r.total) },
        );
        let updated = await api.get(reference, { fresh: false });
        const tour = serviceFor(updated);
        if (updated.pre_info_text && tour) {
          await db.update(
            "reservations",
            { _id: r.id },
            {
              pre_info_text: preInfoText(
                legalDataFromReservation(updated, tour, { depositPercent, onlinePayment }),
              ),
            },
          );
          updated = await api.get(reference, { fresh: false });
        }
        await audit(r, "payment_mode_changed", { from: r.payment_mode, to: mode });
        return updated;
      });
    },
    // Yolcu adları ve (verilirse) kimlikleri; details verilmezse kimlikler korunur.
    async passengers(reference, names, details) {
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference);
        if (isService(r))
          throw new AppError(
            409,
            r.kind === "custom"
              ? "Özel işte yolcu listesi tutulmaz; müşteri adı ve kişi sayısı özel iş düzenlemesinden değişir."
              : "Transfer rezervasyonunda yolcu listesi tutulmaz.",
          );
        if (names.length !== r.seats.length || (details && details.length !== r.seats.length))
          throw new AppError(400, "Yolcu ve koltuk sayıları eşleşmeli.");
        if (!["pending_agency", "confirmed"].includes(r.status))
          throw new AppError(409, "Bu kaydın yolcuları değiştirilemez.");
        await db.update(
          "reservations",
          { _id: r.id },
          details
            ? { passengers: names, passenger_details: pii ? pii.sealDetails(details) : details }
            : { passengers: names },
        );
        await audit(r, "passengers_updated", {});
        return api.get(reference);
      });
    },
    // Müşteri alınış yerini sonradan (WhatsApp/telefon) iletirse panelden yazılır.
    async setPickup(reference, pickupAddress) {
      return tx(async () => {
        const r = await api.get(reference);
        if (!["pending_agency", "confirmed"].includes(r.status))
          throw new AppError(409, "Bu kaydın alınış yeri değiştirilemez.");
        await db.update(
          "reservations",
          { _id: r.id },
          { pickup_address: pii ? pii.seal(pickupAddress) : pickupAddress },
        );
        // Adres denetim kaydına yazılmaz; yalnız değiştiği bilinir.
        await audit(r, "pickup_updated", { filled: Boolean(pickupAddress) });
        return api.get(reference);
      });
    },
    // Yolcu çıkarma (kısmi iptal) önizlemesi: panel penceresi ve işlemin kendisi aynı
    // hesabı kullanır. Müşteri isteği (kurallara göre) ve acente kararı (kesintisiz) ayrı döner.
    async removalQuote(reference, seats) {
      const r = await api.get(reference),
        customer = await removalPlan(r, seats),
        agency = await removalPlan(r, seats, { waive: true });
      return {
        reference: r.reference,
        seats: customer.seats,
        names: customer.names,
        netPaid: r.net_paid,
        totalBefore: r.total,
        share: customer.share,
        late: customer.late,
        freeUntil: customer.freeUntil,
        transferBefore: r.transfer?.amount || 0,
        transfer: customer.transfer
          ? { amount: customer.transfer.amount, tierLabel: customer.transfer.tierLabel }
          : null,
        customer: { fee: customer.fee, total: customer.total, refund: customer.refund },
        agency: { fee: agency.fee, total: agency.total, refund: agency.refund },
      };
    },
    // Seçilen koltuklardaki yolcular rezervasyondan çıkar: koltukları boşalır (bekleme
    // listesine sıradaki taramada haber gider), bedel kalan yolculara göre yeniden yazılır,
    // müşteriye e-posta gider. İade burada yapılmaz (app.mjs'de, iptaldeki gibi).
    async removePassengers(reference, seats, { waive = false, refundNote = "" } = {}) {
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference),
          plan = await removalPlan(r, seats, { waive }),
          details = plan.keep.map((i) => r.passenger_details?.[i] ?? null);
        await db.update(
          "reservations",
          { _id: r.id },
          {
            seats: plan.keep.map((i) => r.seats[i]),
            passengers: plan.keep.map((i) => r.passengers[i]),
            passenger_details: pii ? pii.sealDetails(details) : details,
            subtotal: plan.subtotal,
            discount_amount: plan.discount,
            transfer: plan.transfer,
            transfer_amount: plan.transfer?.amount || 0,
            total: plan.total,
            deposit: plan.deposit,
            cancellation_fee: (r.cancellation_fee || 0) + plan.fee,
          },
        );
        await db.remove("seat_locks", {
          _id: { $in: plan.seats.map((n) => `${r.departure_id}:${n}`) },
          owner: r.reference,
        });
        await audit(r, "passengers_removed", {
          seats: plan.seats,
          names: plan.names,
          totalBefore: r.total,
          totalAfter: plan.total,
          fee: plan.fee,
          waived: Boolean(waive),
        });
        await touched(reference);
        const updated = await api.get(reference);
        await notify(
          updated,
          "passengers_removed",
          "Rezervasyonunuz güncellendi.",
          "passengers_removed:" + r.reference + ":" + randomUUID(),
          {
            extra:
              `Rezervasyondan çıkarılan yolcu: ${plan.names.join(", ")} (koltuk ${plan.seats.join(", ")}).\n` +
              `Güncel tur bedeli: ${tl(plan.total)} TL (önceki ${tl(r.total)} TL).` +
              (plan.fee
                ? `\nKesintisiz iptal süresi geçtiği için çıkarılan yolcuların kapora payı ${tl(plan.fee)} TL iade edilmez.`
                : "") +
              (refundNote ? "\n" + refundNote : ""),
          },
        );
        return updated;
      });
    },
    // Panelden yolcu ekleme önizlemesi.
    async additionQuote(reference, input) {
      const r = await api.get(reference),
        plan = await additionPlan(r, input);
      return { ...plan, totalBefore: r.total, netPaid: r.net_paid, balance: Math.max(0, plan.total - r.net_paid) };
    },
    // Yeni yolcular aynı sefere eklenir: koltukları kayda kilitlenir, bedel ve kapora
    // yeniden yazılır, müşteriye e-posta gider. passengerDetails isteğe bağlıdır
    // (U-ETDS için sonradan Yolcular sekmesinden tamamlanabilir).
    async addPassengers(reference, { seats, passengers, passengerDetails = [], party = null }) {
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference);
        if (passengers.length !== seats.length)
          throw new AppError(400, "Her eklenen koltuk için bir yolcu adı girin.");
        const plan = await additionPlan(r, { seats, party }),
          details = [
            ...r.seats.map((_, i) => r.passenger_details?.[i] ?? null),
            ...seats.map((_, i) => passengerDetails[i] ?? null),
          ],
          lock = await db.one("seat_locks", { owner: r.reference }),
          expires = lock?.expires_at || (r.status === "confirmed" || r.net_paid > 0 ? longExpiry(clock()) : r.expires_at);
        for (const seat of seats)
          await db.upsert("seat_locks", `${r.departure_id}:${seat}`, {
            departure_id: r.departure_id,
            seat,
            owner: r.reference,
            expires_at: expires,
          });
        await db.update(
          "reservations",
          { _id: r.id },
          {
            seats: [...r.seats, ...seats],
            passengers: [...r.passengers, ...passengers],
            passenger_details: pii ? pii.sealDetails(details) : details,
            subtotal: plan.subtotal,
            party: plan.party,
            transfer: plan.transfer,
            transfer_amount: plan.transfer?.amount || 0,
            total: plan.total,
            deposit: plan.deposit,
          },
        );
        await audit(r, "passengers_added", {
          seats,
          names: passengers,
          amount: plan.total - r.total,
          totalBefore: r.total,
          totalAfter: plan.total,
        });
        await touched(reference);
        const updated = await api.get(reference);
        await notify(
          updated,
          "passengers_added",
          "Rezervasyonunuza yolcu eklendi.",
          "passengers_added:" + r.reference + ":" + randomUUID(),
          {
            extra:
              `Eklenen yolcu: ${passengers.join(", ")} (koltuk ${seats.join(", ")}).\n` +
              `Güncel tur bedeli: ${tl(plan.total)} TL (önceki ${tl(r.total)} TL).` +
              (updated.balance_due > 0 ? `\nKalan ödeme: ${tl(updated.balance_due)} TL.` : ""),
          },
        );
        return updated;
      });
    },
    // Ekstra kalem işlemi: yeni liste, değişen kalem ve toplamlar. Yazmadan önceki iade sınırı
    // (panel uçları iadeyi bununla sınırlar) ile işlemin kendisi aynı hesabı kullanır.
    async extraQuote(reference, id = null, input = null) {
      if (input) input = extraInputSchema().parse(input);
      else if (!id) throw new AppError(400, "Ekstra kalem bilgisi gerekli.");
      const r = await api.get(reference),
        plan = extraPlan(r, id, input, null);
      return {
        totalBefore: r.total,
        total: plan.totals.total,
        deposit: plan.totals.deposit,
        netPaid: r.net_paid,
        refundable: plan.totals.refundable,
      };
    },
    async addExtra(reference, input, { by = null, notify: send = true } = {}) {
      return writeExtra(reference, null, input, { by, send, event: "extra_added", heading: "Eklenen ekstra" });
    },
    async updateExtra(reference, id, input, { by = null, notify: send = true, refundNote = "" } = {}) {
      return writeExtra(reference, id, input, { by, send, refundNote, event: "extra_updated", heading: "Güncellenen ekstra" });
    },
    async removeExtra(reference, id, { by = null, notify: send = true, refundNote = "" } = {}) {
      return writeExtra(reference, id, null, { by, send, refundNote, event: "extra_removed", heading: "Kaldırılan ekstra" });
    },
    async complete(reference) {
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference);
        if (r.status === "completed") return r;
        if (
          r.status !== "confirmed" ||
          r.date > localDate(clock()) ||
          r.net_paid < r.total
        )
          throw new AppError(
            409,
            "Tamamlama için onaylı kayıt, geçmiş/bugünkü tur tarihi ve tam tahsilat gerekir.",
          );
        await db.update(
          "reservations",
          { _id: r.id },
          { status: "completed", completed_at: clock() },
        );
        await members.rewardReferral(r.member_id, "completed");
        await audit(r, "completed", {});
        await notifications.enqueue({
          email: r.email,
          subject: "Rota Kars · Birlikte yolculuk etmek güzeldi",
          body: `Merhaba ${r.name}, ${r.reference} yolculuğunuzdaki deneyiminizi Google'da paylaşabilirsiniz.`,
          actionUrl: env.GOOGLE_REVIEW_URL || business.mapsUrl,
          kind: "review_request",
          dedupeKey: "review:" + r.id,
        });
        return api.get(reference);
      });
    },
    // Gelmedi: onaylı, tarihi gelmiş ve bilet okutulmamış kayıt için.
    async noShow(reference) {
      return tx(async () => {
        await cleanup();
        const r = await api.get(reference);
        if (r.status === "no_show") return r;
        if (r.status !== "confirmed" || r.date > localDate(clock()) || r.checked_in_at)
          throw new AppError(409, "Yalnız tarihi gelmiş, katılımı okutulmamış onaylı kayıt 'gelmedi' olarak işaretlenebilir.");
        await db.update("reservations", { _id: r.id }, { status: "no_show" });
        await audit(r, "no_show", {});
        await touched(reference);
        return api.get(reference);
      });
    },
    async ticket(token) {
      await cleanup();
      if (!/^[a-f0-9]{48}$/.test(token))
        throw new AppError(404, "Bilet bulunamadı.");
      const row = await db.one("reservations", { ticket_token: token });
      if (!row) throw new AppError(404, "Bilet bulunamadı.");
      const r = await api.get(row.reference);
      return {
        reference: r.reference,
        tourName: tourName(r),
        kind: r.kind === "transfer" ? "transfer" : r.kind === "custom" ? "custom" : "tour",
        // Transferde bacaklar (geliş / dönüş), kişi ve bagaj.
        ...(r.kind === "transfer"
          ? { transferLines: transferDetailLines(r), pax: r.pax }
          : {}),
        // Özel işte ayrıntı satırları ve kişi; bilet herkese açık olduğundan not yazılmaz.
        ...(r.kind === "custom"
          ? {
              customLines: customJobDetailLines(r, "tr", { note: false }),
              customLinesEn: customJobDetailLines(r, "en", { note: false }),
              pax: r.pax,
            }
          : {}),
        // Tura eklenen ek hizmetler: bilet herkese açık olduğundan tutarsız satırlar (tür, ad ve
        // iade edilmez ibaresi; kimlik ve ekleyen yok). Tutarlar müşteri belgesinde ve e-postada.
        ...(extrasOf(r).length
          ? {
              extra_lines: extrasOf(r).map((e) =>
                extraLine(e, "tr", { price: false }),
              ),
              extra_lines_en: extrasOf(r).map((e) =>
                extraLine(e, "en", { price: false }),
              ),
            }
          : {}),
        date: r.date,
        startTime: r.start_time,
        pickup: r.pickup,
        seats: r.seats,
        status: r.status,
        valid: ["confirmed", "completed"].includes(r.status),
        checkedIn: Boolean(r.checked_in_at),
        boardedSeats: boardedSeats(r),
      };
    },
    // Rehber/operasyon bileti okutunca: yolcular, irtibat, ödeme ve notlar.
    // Kimlik numarası okutma ekranında yalnız son 4 haneyle görünür.
    async ticketDetail(token) {
      const info = await api.ticket(token),
        r = await api.get(info.reference);
      return {
        ...info,
        // Sefere bağlı okutmada başka seferin bileti ayırt edilir.
        departureId: r.departure_id || null,
        // İki araçlı seferde biletin hangi araca ait olduğu.
        vehicleNo: r.vehicle_no || null,
        vehicleCount: r.vehicle_count || null,
        vehiclePlate: r.vehicle_plate || "",
        contactName: r.name,
        phone: r.phone,
        whatsapp: waLink(r.phone) || null,
        passengers: r.seats.map((seat, i) => {
          const p = r.passenger_details?.[i];
          return {
            seat,
            name: r.passengers[i] || (i === 0 ? r.name : ""),
            nationality: p?.nationality || "",
            idLast4: p?.idNumber ? String(p.idNumber).slice(-4) : "",
            boarded: info.boardedSeats.includes(seat),
          };
        }),
        notes: r.notes || "",
        transfer:
          r.kind === "transfer"
            ? transferDetailLines(r).join(" · ")
            : r.transfer
              ? transferLine(r.transfer)
              : "",
        guideName: r.guide_name || null,
        total: r.total,
        paid: r.net_paid,
        balanceDue: r.balance_due,
        paymentState: r.payment_state,
        checkedInAt: r.checked_in_at || null,
      };
    },
    // Biniş koltuk bazında kaydedilir: koltuk verilmezse biletteki tüm koltuklar,
    // verilirse yalnız onlar biner; boş liste yanlış okutmayı geri alır.
    async checkIn(token, seats) {
      return tx(async () => {
        await cleanup();
        const info = await api.ticket(token);
        if (
          !info.valid ||
          info.status !== "confirmed" ||
          info.date !== localDate(clock())
        )
          throw new AppError(
            409,
            "Katılım yalnız bugünkü onaylı tur için kaydedilebilir.",
          );
        const r = await api.get(info.reference),
          wanted = seats === undefined ? r.seats : [...new Set(seats)];
        if (wanted.some((n) => !r.seats.includes(n)))
          throw new AppError(400, "Bu koltuk bu bilette yok.");
        const next = r.seats.filter((n) => wanted.includes(n)),
          before = boardedSeats(r),
          // Koltuksuz kayıt (transfer) bütün olarak biner; boş liste geri alır.
          board = seats === undefined || next.length > 0;
        if (!board) {
          if (r.checked_in_at) {
            await db.update(
              "reservations",
              { _id: r.id },
              { checked_in_at: null, boarded_seats: [] },
            );
            await audit(r, "check_in_undone", { seats: before });
          }
        } else if (!r.checked_in_at) {
          await db.update(
            "reservations",
            { _id: r.id },
            { checked_in_at: clock(), boarded_seats: next },
          );
          await audit(r, "checked_in", { seats: next });
        } else if (next.join() !== before.join()) {
          await db.update("reservations", { _id: r.id }, { boarded_seats: next });
          await audit(r, "boarding_updated", { seats: next, before });
        }
        return api.ticket(token);
      });
    },
    async reminders() {
      const now = clock(),
        hours = Math.max(1, Math.min(72, Number(env.REMINDER_HOURS) || 24));
      // Yalnız hatırlatma penceresine giren günlerdeki onaylı kayıtlar okunur.
      const days = [];
      for (let t = now - 86400000; t <= now + hours * 3600000 + 86400000; t += 86400000)
        days.push(localDate(t));
      // Online transfer: her bacak (geliş / dönüş) için ayrı hatırlatma.
      const transfers = await db.find(
        "reservations",
        {
          kind: "transfer",
          status: "confirmed",
          "transfer_booking.legs": { $elemMatch: { date: { $in: days } } },
        },
        { projection: { reference: 1 } },
      );
      for (const { reference } of transfers) {
        const r = await api.get(reference, { fresh: false });
        for (const l of r.transfer_booking?.legs || []) {
          const start = Date.parse(`${l.date}T${l.time}:00+03:00`);
          if (start > now && start <= now + hours * 3600000)
            await notify(
              r,
              "departure_reminder",
              "Transferiniz yaklaşıyor. Alınış bilgilerinizi kontrol edin.",
              `departure_reminder:${r.reference}:${l.type}:${l.date}`,
              // Bilet kartı, QR ve PDF bilet: binişte e-postadan gösterilir.
              { ticket: true },
            );
        }
      }
      // Özel iş: hizmetin başlangıcından önce. Düzenlemede başlangıç değişirse yeni tarih ve saat
      // için yeniden hatırlatılır (tur kaydının başka sefere taşınması gibi).
      const customs = await db.find(
        "reservations",
        { kind: "custom", status: "confirmed", service_date: { $in: days } },
        { projection: { reference: 1 } },
      );
      for (const { reference } of customs) {
        const r = await api.get(reference, { fresh: false });
        const start = Date.parse(`${r.service_date}T${r.service_time}:00+03:00`);
        if (!(start > now && start <= now + hours * 3600000)) continue;
        const { extra, payUrl } = await reminderBalance(r, {
          before: "Hizmetten önce",
          fallback: "Ödemenizi acentemizle kararlaştırdığınız şekilde yapabilirsiniz.",
        });
        await notify(
          r,
          "departure_reminder",
          "Hizmetiniz yaklaşıyor. Tarih, saat ve alınış bilgilerinizi kontrol edin.",
          `departure_reminder:${r.reference}:${r.service_date}:${r.service_time}`,
          // Bilet kartı, QR ve PDF bilet: hizmette e-postadan gösterilir.
          { extra, actionUrl: payUrl, ticket: true },
        );
      }
      const departureIds = (
        await db.find("departures", { date: { $in: days } }, { projection: { id: 1 } })
      ).map((d) => d.id);
      if (!departureIds.length) return;
      const upcoming = await db.find(
        "reservations",
        { status: "confirmed", departure_id: { $in: departureIds } },
        { projection: { reference: 1 } },
      );
      for (const { reference } of upcoming) {
        const r = await api.get(reference, { fresh: false });
        const start = Date.parse(r.date + "T" + r.start_time + ":00+03:00");
        if (!(start > now && start <= now + hours * 3600000)) continue;
        // Kalan bakiye varsa tutar yazılır; online ödeme açıksa e-postanın düğmesi
        // güvenli ödeme bağlantısı olur, bilet bağlantısı gövdede kalır.
        const { extra, payUrl } = await reminderBalance(r, {
          before: "Hareketten önce",
          fallback: "Lütfen tur günü hareketten önce ödeyin.",
        });
        // Sefer değişirse (taşıma) yeni sefer için yeniden hatırlatılır.
        await notify(
          r,
          "departure_reminder",
          "Yolculuğunuz yaklaşıyor. Buluşma bilgilerinizi kontrol edin.",
          `departure_reminder:${r.reference}:${r.departure_id}`,
          // Bilet kartı, QR ve PDF bilet: binişte e-postadan gösterilir.
          { extra, actionUrl: payUrl, ticket: true },
        );
      }
    },
    // Seferi olmayan işler (panelden özel iş ve online transfer) operasyon günü ve sefer planı
    // için satır satır: tarih aralığına (iki uç dahil) giren her hizmet. Online transferde her
    // bacak (geliş / dönüş) kendi gününde ayrı satırdır; birden çok güne yayılan özel iş (ör.
    // kiralık araç) başlangıcından bitişine her güne düşer. İptal ve süresi dolmuş kayıt yazılmaz.
    // Tur rezervasyonuna eklenen ekstralar kendi gününde (tarihi yoksa tur gününde), turla
    // birlikte alınan transfer tur gününde yazılır; ikisinin de saati kayıtta yoktur (time: "").
    async services({ from, to }) {
      const live = { $in: ["pending_agency", "confirmed", "completed", "no_show"] },
        inRange = (date) => date >= from && date <= to,
        tourDays = (
          await db.find("departures", { date: { $gte: from, $lte: to } }, { projection: { id: 1 } })
        ).map((d) => d.id),
        found = await db.find(
          "reservations",
          {
            status: live,
            $or: [
              {
                kind: "custom",
                service_date: { $lte: to },
                $or: [{ service_date: { $gte: from } }, { "custom_job.endDate": { $gte: from } }],
              },
              {
                kind: "transfer",
                "transfer_booking.legs": { $elemMatch: { date: { $gte: from, $lte: to } } },
              },
              { kind: null, extras: { $elemMatch: { date: { $gte: from, $lte: to } } } },
              {
                kind: null,
                departure_id: { $in: tourDays },
                $or: [{ "extras.0": { $exists: true } }, { transfer: { $ne: null } }],
              },
            ],
          },
          { projection: { reference: 1 } },
        ),
        rows = [];
      for (const { reference } of found) {
        const r = await api.get(reference, { fresh: false }),
          base = {
            reference: r.reference,
            kind: r.kind,
            pax: r.pax || 0,
            name: r.name,
            phone: r.phone,
            status: r.status,
            balanceDue: r.balance_due,
            checkedIn: Boolean(r.checked_in_at),
          };
        if (r.kind === "custom") {
          const job = r.custom_job || {};
          rows.push({
            ...base,
            id: r.reference,
            type: CUSTOM_JOB_TYPES[job.type] || "Özel iş",
            title: job.title || "",
            date: r.service_date,
            time: r.service_time,
            endDate: job.endDate || null,
            endTime: job.endTime || null,
            route: job.destination ? `${job.pickup} → ${job.destination}` : job.pickup || "",
            vehicle: job.vehicle || "",
            // Ekip bildirimi: işten kaç gün önce (0 = yok). Online transferde genel ayar geçerli.
            reminderDays: job.reminderDays ?? DEFAULT_REMINDER_DAYS,
          });
          continue;
        }
        if (!r.kind) {
          const { balanceDue: _balance, ...person } = base,
            // Kalan borç ve biniş turun kendisine aittir; ekstranınmış gibi yazılmaz.
            row = {
              ...person,
              pax: r.seats.length,
              checkedIn: false,
              time: "",
              endDate: null,
              endTime: null,
              vehicle: "",
              reminderDays: null,
            },
            tourText = `Tura ek · ${tourName(r)} · ${r.date.split("-").reverse().join(".")}`;
          extrasOf(r).forEach((e, i) => {
            const date = e.date || r.date;
            if (!inRange(date)) return;
            rows.push({
              ...row,
              id: `${r.reference}:extra:${e.id || i}`,
              kind: "extra",
              type: EXTRA_TYPES[e.type] || e.type,
              title: e.label,
              date,
              route: tourText,
            });
          });
          if (r.transfer && inRange(r.date)) {
            const x = r.transfer,
              place = x.destinationLabel || "Konaklama yeri",
              [way, route] =
                x.direction === "arrival"
                  ? ["geliş", `${x.pointLabel} → ${place}`]
                  : x.direction === "departure"
                    ? ["dönüş", `${place} → ${x.pointLabel}`]
                    : ["gidiş-dönüş", `${x.pointLabel} ⇄ ${place}`];
            rows.push({
              ...row,
              id: `${r.reference}:transfer`,
              kind: "tour_transfer",
              type: "Online transfer",
              title: `turla birlikte · ${way}`,
              date: r.date,
              route: [route, x.info, r.pickup_address && `alınış: ${r.pickup_address}`, tourText]
                .filter(Boolean)
                .join(" · "),
            });
          }
          continue;
        }
        const b = r.transfer_booking || {};
        for (const l of b.legs || []) {
          if (l.date < from || l.date > to) continue;
          const point = pointLabel(b.point);
          rows.push({
            ...base,
            id: `${r.reference}:${l.type}`,
            type: "Online transfer",
            title: transferTitle(b).replace(/^VIP transfer · /, "") + (l.type === "arrival" ? " · geliş" : " · dönüş"),
            date: l.date,
            time: l.time,
            endDate: null,
            endTime: null,
            route:
              (l.type === "arrival" ? `${point} → ${b.address}` : `${b.address} → ${point}`) +
              (l.flight ? ` · ${b.point === "airport" ? "uçuş" : "sefer"} ${l.flight}` : ""),
            vehicle: b.bags ? `${b.bags} bagaj` : "",
            reminderDays: null,
          });
        }
      }
      return rows.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time) || a.id.localeCompare(b.id));
    },
    // Dış transfere verilen bütün işler, en yeni iş üstte (tutarlar kuruş).
    async externalJobs() {
      const found = await db.find(
          "reservations",
          { kind: "custom", "custom_job.externalCost": { $gt: 0 }, status: { $in: EXTERNAL_STATUSES } },
          { projection: { reference: 1 } },
        ),
        rows = [];
      for (const { reference } of found) {
        const r = await api.get(reference, { fresh: false }),
          job = r.custom_job;
        rows.push({
          reference: r.reference,
          type: CUSTOM_JOB_TYPES[job.type] || "Özel iş",
          title: job.title || "",
          date: r.service_date,
          time: r.service_time,
          route: job.destination ? `${job.pickup} → ${job.destination}` : job.pickup || "",
          name: r.name,
          status: r.status,
          company: job.externalCompany || "",
          total: Number(r.total),
          cost: externalCostOf(r),
          paid: externalPaidOf(r),
          due: externalDueOf(r),
          paidAt: job.externalPaid?.at || null,
        });
      }
      return rows.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time) || a.reference.localeCompare(b.reference));
    },
    // İptal raporu: bütün iptaller (tur, özel iş, online transfer).
    async cancellations() {
      const rs = (await api.list({ all: true })).filter((r) => r.status === "cancelled"),
        undated = rs.filter((r) => !r.cancellation?.at).map((r) => r.id);
      return cancellationRows({
        reservations: rs,
        audits: undated.length
          ? await db.find("reservation_audit", {
              reservation_id: { $in: undated },
              event: { $in: ["cancelled", "cancellation_requested"] },
            })
          : [],
        nameOf: (r) =>
          r.kind === "custom"
            ? CUSTOM_JOB_TYPES[r.custom_job?.type] || "Özel iş"
            : r.kind === "transfer"
              ? "Online transfer"
              : tourName(r),
        externalCostOf,
        externalPaidOf,
      });
    },
    async report(date) {
      const ds = await departures.list({ date }),
        rs = await api.list({ date, all: true }),
        services = await api.services({ from: date, to: date });
      return {
        date,
        departures: ds.map((d) => ({
          ...d,
          reservations: rs.filter((r) => r.departure_id === d.id).length,
          confirmedGuests: rs
            .filter(
              (r) =>
                r.departure_id === d.id &&
                ["confirmed", "completed"].includes(r.status),
            )
            .reduce((n, r) => n + r.seats.length, 0),
          // Biniş ekranının ilerlemesi: okutulup binen yolcu (koltuk) sayısı.
          boardedGuests: rs
            .filter(
              (r) =>
                r.departure_id === d.id &&
                ["confirmed", "completed"].includes(r.status),
            )
            .reduce((n, r) => n + boardedSeats(r).length, 0),
        })),
        // Seferi olmayan işler (özel transfer, kiralık araç, online transfer) ayrı listelenir.
        services,
        reservations: rs.length,
        // Koltuksuz kayıtta (özel iş, online transfer) misafir sayısı kişi sayısıdır.
        guests: rs
          .filter((r) => !["cancelled", "expired"].includes(r.status))
          .reduce((n, r) => n + (isService(r) ? r.pax || 0 : r.seats.length), 0),
        netCollected: rs.reduce((n, r) => n + r.net_paid, 0),
        refunded: rs.reduce((n, r) => n + r.refunded_total, 0),
      };
    },
    // Aylık rapor. Tur bazında: o ay yapılan seferlerin doluluğu ve cirosu (tur
    // tarihine göre). Tahsilat: o ay kasaya giren/çıkan para (işlem tarihine göre).
    async monthReport(month) {
      const prefix = month + "-";
      const ds = (await departures.list()).filter((d) => d.date.startsWith(prefix));
      const rs = (await api.list({ all: true })).filter((r) => r.date?.startsWith(prefix));
      const live = (r) => !["cancelled", "expired"].includes(r.status);
      // Finans paneliyle aynı hesap: katalogdan kalkmış turun satışı da sayılır.
      const byTour = tourRows({ tours, departures: ds, reservations: rs.filter(live) });
      const start = Date.parse(month + "-01T00:00:00+03:00"),
        [y, m] = month.split("-").map(Number),
        end = Date.parse(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01T00:00:00+03:00`);
      const ledger = await db.find("payment_ledger", { created_at: { $gte: start, $lt: end } });
      const sum = (kind, method) =>
        ledger.filter((p) => p.kind === kind && (!method || p.method === method)).reduce((n, p) => n + Number(p.amount), 0);
      const cancelled = rs.filter((r) => r.status === "cancelled");
      return {
        month,
        totals: {
          departures: ds.length,
          capacity: byTour.reduce((n, x) => n + x.capacity, 0),
          guests: byTour.reduce((n, x) => n + x.guests, 0),
          reservations: byTour.reduce((n, x) => n + x.reservations, 0),
          revenue: byTour.reduce((n, x) => n + x.revenue, 0),
          // Özel işte dış transfere verilen (ciroya girmez).
          externalTransfer: byTour.reduce((n, x) => n + x.external, 0),
          outstanding: rs.filter(live).reduce((n, r) => n + Math.max(0, r.total - r.net_paid), 0),
          cancelled: cancelled.length,
          noShow: rs.filter((r) => r.status === "no_show").length,
        },
        cash: {
          payments: sum("payment"),
          refunds: sum("refund"),
          net: sum("payment") - sum("refund"),
          cash: sum("payment", "cash") - sum("refund", "cash"),
          bankTransfer: sum("payment", "bank_transfer") - sum("refund", "bank_transfer"),
          pos: sum("payment", "pos") - sum("refund", "pos"),
          card: sum("payment", "online:vakifbank") - sum("refund", "online:vakifbank"),
        },
        byTour,
        reservations: rs
          .sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time))
          .map((r) => ({
            reference: r.reference,
            date: r.date,
            time: r.start_time,
            tourName: tourName(r),
            name: r.name,
            phone: r.phone,
            seats: r.seats.length || r.pax || 0,
            status: r.status,
            source: r.source || "web",
            total: r.total,
            paid: r.net_paid,
          })),
      };
    },
    // Finans paneli: dönem cirosu/tahsilatı, alacaklar, beklenen ödemeler, talep hattı.
    async financeReport({ from, to, bucket = "day" }) {
      return buildFinance({
        reservations: await api.list({ all: true }),
        ledger: await db.find("payment_ledger", {}),
        departures: await departures.list(),
        requests: await db.find("requests", {}),
        tours,
        today: localDate(clock()),
        from,
        to,
        bucket,
      });
    },
    // Telefondaki yolcu listesi: arama/WhatsApp ve biniş işaretleme için.
    async passengerList(departureId) {
      const d = await departures.get(departureId, { allowClosed: true, allowPast: true }),
        bookings = (await api.list({ date: d.date, all: true }))
          .filter((r) => r.departure_id === d.id && !["cancelled", "expired"].includes(r.status))
          .sort((a, b) => Math.min(...a.seats) - Math.min(...b.seats));
      return {
        departure: {
          id: d.id,
          tourName: tours.find((t) => t.id === d.tour_id)?.name || d.tour_id,
          date: d.date,
          startTime: d.start_time,
          pickup: d.pickup,
          guideName: d.guide_name || null,
        },
        bookings: bookings.map((r) => ({
          reference: r.reference,
          status: r.status,
          name: r.name,
          phone: r.phone,
          whatsapp: waLink(r.phone) || null,
          seats: r.seats,
          passengers: r.passengers,
          passengerDetails: r.passenger_details,
          notes: r.notes || "",
          // Rehberin telefonunda: karşılanacak misafirler (havalimanı/otogar/gar).
          transfer: r.transfer ? transferLine(r.transfer) : "",
          // Tura sonradan eklenen hizmetler, günüyle (tutarsız).
          extras: extrasOf(r).map(extraOpsLine),
          // Operasyon: sizi nereden alalım, çocuk koltuğu ve müşterinin notu.
          pickupAddress: r.pickup_address || "",
          children: childrenDetail(r.children),
          customerNote: r.customer_note || "",
          checkedIn: Boolean(r.checked_in_at),
          boardedSeats: boardedSeats(r),
          // Kapıda tahsil edilecek kalan tutar (kuruş).
          balanceDue: r.balance_due || 0,
          ticketToken: r.status === "confirmed" ? r.ticket_token : null,
        })),
      };
    },
    async manifest(departureId) {
      const d = await departures.get(departureId, {
          allowClosed: true,
          allowPast: true,
        }),
        bookings = (await api.list({ date: d.date, all: true })).filter(
          (r) =>
            r.departure_id === d.id &&
            !["cancelled", "expired"].includes(r.status),
        );
      const rows = [
        [
          "Referans",
          "Tarih",
          "Saat",
          "Tur",
          "Koltuk",
          "Yolcu",
          "Uyruk",
          "T.C. kimlik / pasaport no",
          "Cinsiyet",
          "İletişim kişisi",
          "Telefon",
          "Durum",
          "Alınış yeri",
          "Çocuk",
          "Müşteri notu",
        ],
      ];
      for (const r of bookings)
        r.seats.forEach((seat, i) =>
          rows.push([
            r.reference,
            r.date,
            r.start_time,
            tours.find((t) => t.id === r.tourId)?.name,
            seat,
            r.passengers[i],
            r.passenger_details[i]?.nationality
              ? `${countryName(r.passenger_details[i].nationality)} (${r.passenger_details[i].nationality})`
              : "",
            r.passenger_details[i]?.idNumber || "",
            r.passenger_details[i]?.gender || "",
            r.name,
            r.phone,
            r.status,
            // Rezervasyon bilgisi yalnız ilk yolcunun satırında (aynı kayıt tekrar yazılmaz).
            i === 0 ? r.pickup_address || "" : "",
            i === 0 ? childrenDetail(r.children) : "",
            i === 0 ? r.customer_note || "" : "",
          ]),
        );
      const cell = (v) => {
        let s = String(v ?? "");
        if (/^[\s]*[=+\-@]/.test(s)) s = "'" + s;
        return '"' + s.replaceAll('"', '""') + '"';
      };
      return "\uFEFF" + rows.map((row) => row.map(cell).join(",")).join("\r\n");
    },
    // Yolcu listeleri paneli ve Excel çıktıları. Seferler tarih aralığından (varsayılan
    // bugün ve sonrası: süren ve gelecek turlar) ya da seçilen kimliklerden gelir.
    async _passengerSet({ ids, from, to, tourId } = {}) {
      let list;
      if (ids?.length) {
        list = [];
        for (const id of ids) list.push(await departures.get(id, { allowClosed: true, allowPast: true }));
        list.sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time) || (a.vehicle_no || 1) - (b.vehicle_no || 1));
      } else {
        from ||= localDate(clock());
        list = (await departures.list(tourId ? { tourId } : {})).filter((d) => d.date >= from && (!to || d.date <= to));
      }
      const set = new Set(list.map((d) => d.id)),
        dates = list.map((d) => d.date).sort();
      const bookings = list.length
        ? (await api.list({ from: dates[0], to: dates.at(-1), all: true }))
            .filter((r) => set.has(r.departure_id) && !["cancelled", "expired"].includes(r.status))
            .sort((a, b) => Math.min(...a.seats) - Math.min(...b.seats))
        : [];
      // Aynı tarih/saatte birden çok araç varsa sayfa ve satır "2. araç" diye ayrılır.
      const groupSize = new Map();
      for (const g of new Set(list.map((d) => d.group_id || d.id)))
        groupSize.set(g, Math.max(1, await db.count("departures", { group_id: g })));
      return list.map((d) => ({
        d,
        tour: tours.find((t) => t.id === d.tour_id),
        vehicle: groupSize.get(d.group_id || d.id) > 1 ? `${d.vehicle_no || 1}. araç` : "",
        bookings: bookings.filter((r) => r.departure_id === d.id),
      }));
    },
    // Panel: seçilen aralıktaki seferler ve yolcu/kimlik eksikleri.
    async passengerLists(input) {
      return (await api._passengerSet(input)).map(({ d, tour, vehicle, bookings: own }) => {
        const pax = own.flatMap((r) => r.seats.map((_, i) => (r.passenger_details || [])[i] || null));
        return {
          id: d.id,
          date: d.date,
          startTime: d.start_time,
          tourId: d.tour_id,
          tourName: tour?.name || d.tour_id,
          vehicle,
          plate: d.vehicle?.unit?.plate || "",
          guideName: d.guide_name || "",
          capacity: d.vehicle?.sellableSeats || 0,
          reservations: own.length,
          passengers: pax.length,
          confirmedPassengers: own
            .filter((r) => ["confirmed", "completed"].includes(r.status))
            .reduce((n, r) => n + r.seats.length, 0),
          missingId: pax.filter((p) => !p?.idNumber).length,
          missingBirthDate: pax.filter((p) => !p?.birthDate).length,
          birthDateRequired: birthDateRequired(tour),
          paid: own.reduce((n, r) => n + (r.net_paid || 0), 0),
          balance: own.reduce((n, r) => n + (r.balance_due || 0), 0),
        };
      });
    },
    // İki şablon:
    //   uetds     – U-ETDS'e yükleme: Uyruk/Ülke, Yolcu Adı, Yolcu Soyadı, TC/Pasaport No,
    //               Cinsiyet, Telefon, Koltuk No. Yalnız onaylı (ve tamamlanmış) rezervasyonlar.
    //   operasyon – iç kullanım: ad, soyad, kimlik, doğum tarihi, telefon, alınma yeri ve
    //               saati, ödenen ve kalan tutar (iptal/süresi dolan hariç bütün kayıtlar).
    // Her sefer ayrı sayfa; tek sefer seçilirse tek sayfalık dosya.
    async passengerWorkbook({ template = "operasyon", ids, departureId, from, to, tourId } = {}) {
      const set = await api._passengerSet({ ids: departureId ? [departureId] : ids, from, to, tourId });
      const uetds = template === "uetds";
      const tl = (k) => Math.round(k || 0) / 100;
      const trDate = (v) => (v ? `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)}` : "");
      const sheets = set.map(({ d, tour, vehicle, bookings: own }) => {
        const rows = [];
        if (uetds) {
          rows.push(["Uyruk/Ülke", "Yolcu Adı", "Yolcu Soyadı", "TC/Pasaport No", "Cinsiyet", "Telefon", "Koltuk No"]);
          for (const r of own.filter((r) => ["confirmed", "completed"].includes(r.status)))
            r.seats.forEach((seat, i) => {
              const p = (r.passenger_details || [])[i] || {},
                n = splitName(r.passengers?.[i] || "");
              rows.push([p.nationality || "", n.adi, n.soyadi, p.idNumber || "", p.gender || "", r.phone || "", seat]);
            });
        } else {
          rows.push([
            "Koltuk No",
            "Yolcu Adı",
            "Yolcu Soyadı",
            "TC/Pasaport No",
            "Doğum Tarihi",
            "Telefon",
            "Alınma Yeri",
            "Alınma Saati",
            "Ödenen (TL)",
            "Kalan (TL)",
            "Referans",
            "Durum",
            "Not",
          ]);
          const STATUS = { pending_agency: "Onay bekliyor", confirmed: "Onaylı", completed: "Tamamlandı", no_show: "Gelmedi" };
          let paid = 0,
            balance = 0;
          for (const r of own) {
            paid += r.net_paid || 0;
            balance += r.balance_due || 0;
            r.seats.forEach((seat, i) => {
              const p = (r.passenger_details || [])[i] || {},
                n = splitName(r.passengers?.[i] || "");
              // Tutarlar rezervasyonun ilk yolcusunun satırında (toplam iki kez sayılmasın).
              rows.push([
                seat,
                n.adi,
                n.soyadi,
                p.idNumber || "",
                trDate(p.birthDate),
                r.phone || "",
                r.pickup_address || d.pickup || "",
                d.start_time,
                i === 0 ? tl(r.net_paid) : "",
                i === 0 ? tl(r.balance_due) : "",
                r.reference,
                STATUS[r.status] || r.status,
                i === 0
                  ? [r.transfer ? transferLine(r.transfer) : "", ...extrasOf(r).map(extraOpsLine), childrenDetail(r.children) || "", r.customer_note || ""]
                      .filter(Boolean)
                      .join(" · ")
                  : "",
              ]);
            });
          }
          if (own.length) rows.push(["", "TOPLAM", "", "", "", "", "", "", tl(paid), tl(balance), "", "", ""]);
        }
        return {
          name: `${d.date.slice(8, 10)}.${d.date.slice(5, 7)} ${d.start_time.replace(":", ".")} ${vehicle ? vehicle.replace(". ", ".") + " " : ""}${tour?.name || d.tour_id}`,
          rows,
          money: uetds ? [] : [8, 9],
        };
      });
      const kind = uetds ? "uetds" : "operasyon";
      let filename;
      if (set.length === 1) filename = `yolcu-${kind}-${set[0].d.date}-${set[0].d.start_time.replace(":", "")}.xlsx`;
      else if (set.length) filename = `yolcu-${kind}-${set[0].d.date}_${set.at(-1).d.date}.xlsx`;
      else filename = `yolcu-${kind}.xlsx`;
      return { filename, buffer: buildXlsx(sheets.length ? sheets : [{ name: "Yolcu listesi", rows: [["Seçilen aralıkta sefer yok."]] }]) };
    },
    async audit(reference) {
      const r = await api.get(reference);
      return db.find(
        "reservation_audit",
        { reservation_id: r.id },
        { sort: { created_at: 1, id: 1 } },
      );
    },
  };
  return api;
}
