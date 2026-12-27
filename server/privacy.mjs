// KVKK (6698 sayılı Kanun) araçları: rıza kayıtları, ilgili kişi başvurusunda
// verilerin dışa aktarılması ve silinmesi/anonimleştirilmesi, saklama süreleri.
//
// Saklama ilkesi:
// - Tahsilatı olan rezervasyonlar vergi/ticari mevzuat gereği (VUK 253, TTK 82)
//   10 yıl saklanır; süre dolunca anonimleştirilir.
// - Tahsilatı olmayan iptal/süresi dolmuş ön rezervasyonlar 1 yıl sonra anonimleşir.
// - Talepler 2 yıl, gönderilmiş bildirimler 90 gün, yönetici denetim kaydı 2 yıl.
// - Yolcu kimlik numaraları ile müşterinin yazdığı alınış yeri, çocuk bilgisi ve
//   rezervasyon notu tur tarihinden 1 yıl sonra silinir (RETENTION_PASSENGER_ID_DAYS).
// - Şirket fatura bilgisi (unvan, vergi no, adres) rezervasyonla birlikte anonimleşir. Kesilmiş
//   (issued) ve elle kesilmiş (manual_issued) fatura kayıtları yasal fatura kaydıdır, olduğu gibi
//   kalır; diğer fatura kayıtlarında alıcı ve kalem adları silinir.
// Süreler ortam değişkenleriyle değiştirilebilir. Metinler hukuki danışmanla
// teyit edilmelidir.
import { randomUUID, createHash } from "node:crypto";
import { AppError } from "./store.mjs";
import { localDate } from "./departures.mjs";
import { openInvoiceInfo } from "./invoice-info.mjs";

export const KVKK_NOTICE_VERSION = "2026-11-16";
export const CONSENT_TYPES = [
  "kvkk_notice",
  "marketing",
  "abroad_transfer",
  // Ön bilgilendirme formunun onayı.
  "pre_info",
  // Tur hizmet sözleşmesinin (mesafeli satış) onayı.
  "service_contract",
  // İptal ve iade koşullarının onayı.
  "cancellation_terms",
  // Başkası adına bilgi girme beyanı (rezervasyondaki diğer yolcular, yol arkadaşları).
  "others_declaration",
  // Tur sonrası yorumun ad ve soyadın baş harfiyle sitede yayımlanması.
  "review_publish",
];
const DAY = 86400000;
const emailHash = (email) =>
  createHash("sha256").update("rota-kvkk:" + String(email).trim().toLowerCase()).digest("hex");
const ANON = "Anonim";
const anonEmail = (id) => `anonim-${id.slice(0, 8)}@silindi.invalid`;

export function createPrivacy(db, { clock = Date.now, env = process.env, tx, pii, companions }) {
  const days = (name, fallback) => Math.max(1, Number(env[name]) || fallback);
  const retention = {
    unpaidReservationDays: days("RETENTION_UNPAID_DAYS", 365),
    paidReservationDays: days("RETENTION_PAID_DAYS", 3653),
    requestDays: days("RETENTION_REQUEST_DAYS", 730),
    notificationDays: days("RETENTION_NOTIFICATION_DAYS", 90),
    auditDays: days("RETENTION_AUDIT_DAYS", 730),
    // Yolcu kimlik numaraları tur tarihinden bu kadar gün sonra silinir.
    passengerIdDays: days("RETENTION_PASSENGER_ID_DAYS", 365),
  };
  const ledgerTotals = async (reservationIds) => {
    const rows = reservationIds.length
      ? await db.find("payment_ledger", { reservation_id: { $in: reservationIds } })
      : [];
    const paid = new Map();
    for (const p of rows)
      paid.set(p.reservation_id, (paid.get(p.reservation_id) || 0) + (p.kind === "refund" ? 0 : Number(p.amount)));
    return paid;
  };
  const departureDates = async (reservations) =>
    new Map(
      (
        await db.find("departures", {
          _id: { $in: [...new Set(reservations.map((r) => r.departure_id))] },
        })
      ).map((d) => [d.id, d.date]),
    );
  // Manuel indirim açıklaması serbest metindir (sağlık durumu, yakın adı içerebilir): kayıtta
  // ve denetim kaydında silinir; tutar, yapan ve zaman kalır.
  const MANUAL_DISCOUNT_EVENTS = ["manual_discount_added", "manual_discount_removed"];
  const anonymizeDiscountAudit = async (r) => {
    for (const a of await db.find("reservation_audit", {
      reservation_id: r.id,
      event: { $in: MANUAL_DISCOUNT_EVENTS },
    }))
      await db.update("reservation_audit", { _id: a.id }, { details: { ...a.details, reason: ANON } });
  };
  // Fatura kayıtları (her ortam): kesilmiş ve elle kesilmiş faturalar yasal saklama gereği kalır;
  // kesilmemişlerde alıcının adı (şirkette unvan) ve serbest metin kalem adları (ekstra, özel iş
  // açıklaması) silinir. Tutarlar, durum ve belge kimliği kalır.
  const KEPT_INVOICES = ["issued", "manual_issued"];
  const anonymizeInvoices = async (r) => {
    const filter = { reservation_id: r.id, status: { $nin: KEPT_INVOICES } };
    const records = await db.col("invoices").find(filter, db.opts()).toArray();
    for (const rec of records)
      await db.update(
        "invoices",
        { _id: rec._id, status: rec.status },
        {
          buyer: rec.buyer
            ? { type: rec.buyer.type ?? null, name: ANON }
            : null,
          lines: Array.isArray(rec.lines)
            ? rec.lines.map((l) => ({ ...l, name: ANON }))
            : (rec.lines ?? null),
        },
      );
  };
  const anonymizeReservation = async (r) => {
    await anonymizeDiscountAudit(r);
    await anonymizeInvoices(r);
    return db.update(
      "reservations",
      { _id: r.id },
      {
        name: ANON,
        email: anonEmail(r.id),
        phone: "",
        passengers: (Array.isArray(r.passengers) ? r.passengers : []).map(() => ANON),
        passenger_details: [],
        // Online transferde otel / adres ve not da kişisel veri sayılır.
        ...(r.transfer_booking
          ? {
              transfer_booking: { ...r.transfer_booking, address: ANON },
              notes: "",
            }
          : {}),
        // Özel işte başlık, alınış ve varış serbest metindir (ad, adres içerebilir); acentenin
        // iç notu da silinir. Tür, araç, tarih ve tutar kalır.
        ...(r.custom_job
          ? {
              custom_job: {
                ...r.custom_job,
                title: ANON,
                pickup: ANON,
                destination: r.custom_job.destination ? ANON : "",
              },
              notes: "",
            }
          : {}),
        // Ek hizmetin adı serbest metindir (otel, kişi adı içerebilir); tür, tutar, iade edilmez
        // işareti ve tarih kalır.
        ...(Array.isArray(r.extras) && r.extras.length
          ? { extras: r.extras.map((e) => ({ ...e, label: ANON })) }
          : {}),
        ...(Array.isArray(r.manual_discounts) && r.manual_discounts.length
          ? { manual_discounts: r.manual_discounts.map((e) => ({ ...e, reason: ANON })) }
          : {}),
        // İptal açıklaması serbest metindir; neden ve zaman kalır.
        ...(r.cancellation?.note ? { cancellation: { ...r.cancellation, note: ANON } } : {}),
        member_id: null,
        // Onaylanan belge metinleri ad, e-posta ve telefon içerir; onay zamanı ve
        // sürümü (legal_version, pre_info_accepted_at, contract_at) kalır.
        pre_info_text: null,
        contract_text: null,
        // Transferde müşterinin yazdığı uçuş/sefer bilgisi silinir; tutar ve nokta kalır.
        ...(r.transfer ? { transfer: { ...r.transfer, info: "" } } : {}),
        // Müşterinin yazdığı alınış yeri, çocuk bilgisi ve not silinir.
        pickup_address: "",
        children: null,
        customer_note: "",
        // Şirket fatura bilgisi (şifreli; unvan, vergi no, adres).
        invoice_info: null,
        anonymized_at: clock(),
      },
    );
  };
  // Bir e-posta adresine (ve varsa üyeye) ait tüm kayıtlar.
  // byEmail=false: yalnız üyeye bağlı kayıtlar. Üyenin e-postası doğrulanmamışsa
  // aynı e-postayla yapılmış misafir kayıtları ona verilmez (başkasının e-postasıyla
  // üye olup veri indirme/silme engellenir).
  async function collect(email, memberId = null, { byEmail = true } = {}) {
    const normalized = String(email).trim().toLowerCase();
    const reservations = await db.find("reservations", {
      $or: [...(byEmail ? [{ email: normalized }] : []), ...(memberId ? [{ member_id: memberId }] : [])],
    });
    const requests = byEmail
      ? (await db.find("requests", {}, { sort: { created_at: -1 }, limit: 5000 })).filter(
          (r) => String(r.body?.email || "").toLowerCase() === normalized,
        )
      : [];
    const reservationIds = reservations.map((r) => r.id);
    return {
      normalized,
      byEmail,
      reservations,
      // Tur sonrası site yorumları (guest-reviews.mjs) rezervasyona bağlıdır.
      guestReviews: reservationIds.length
        ? await db.find("guest_reviews", {
            reservation_id: { $in: reservationIds },
          })
        : [],
      requests,
      // Bekleme listesi ve ön kayıtlar (interest.mjs).
      interest: byEmail ? await db.find("interest_list", { email: normalized }) : [],
      notifications: byEmail ? await db.find("notification_outbox", { recipient: normalized }) : [],
      // E-posta ile eşleşen (misafir) onaylar yalnız adres doğrulandıysa verilir; aksi
      // halde başkasının adresiyle üye olan kişi geçmiş onayları görebilirdi.
      consents: await db.find("consents", {
        $or: [
          ...(byEmail ? [{ email_hash: emailHash(normalized) }] : []),
          ...(memberId ? [{ member_id: memberId }] : []),
        ],
      }),
    };
  }
  // Şirket adına fatura bilgisi (şifreli saklanır); bireysel ya da okunamayan kayıtta yok.
  const invoiceInfoOf = (r) => {
    try {
      const info =
        r.invoice_info && typeof r.invoice_info === "object"
          ? r.invoice_info
          : pii
            ? openInvoiceInfo(r.invoice_info, pii)
            : null;
      return info?.type === "company" ? info : null;
    } catch {
      return null;
    }
  };
  const shapeExport = async (data, member = null) => ({
    generatedAt: new Date(clock()).toISOString(),
    controller: "Rota Kars Turizm",
    note: "6698 sayılı KVKK md. 11 kapsamında hazırlanmış kişisel veri dökümüdür.",
    member: member && {
      name: member.name,
      email: member.email,
      phone: member.phone || null,
      emailVerified: Boolean(member.email_verified),
      createdAt: new Date(member.created_at).toISOString(),
    },
    socialAccounts: member
      ? (await db.find("social_accounts", { member_id: member.id })).map((s) => s.provider)
      : [],
    coupons: member
      ? (await db.find("member_coupons", { member_id: member.id })).map((c) => ({
          percent: c.percent,
          source: c.source,
          createdAt: new Date(c.created_at).toISOString(),
          used: Boolean(c.used_reservation),
        }))
      : [],
    reservations: data.reservations.map((r) => ({
      reference: r.reference,
      status: r.status,
      name: r.name,
      email: r.email,
      phone: r.phone,
      passengers: r.passengers,
      passengerDetails: pii ? pii.openDetails(r.passenger_details) : r.passenger_details || [],
      pickupAddress: (pii ? pii.open(r.pickup_address) : r.pickup_address) || null,
      children: r.children || null,
      note: (pii ? pii.open(r.customer_note) : r.customer_note) || null,
      seats: r.seats,
      total: r.total / 100,
      // Panelden açılan özel işin alanları ve tura eklenen ek hizmetler (varsa).
      ...(r.custom_job
        ? {
            customJob: {
              type: r.custom_job.type,
              title: r.custom_job.title,
              pickup: r.custom_job.pickup,
              destination: r.custom_job.destination || null,
              vehicle: r.custom_job.vehicle || null,
              startDate: r.service_date || null,
              startTime: r.service_time || null,
              endDate: r.custom_job.endDate || null,
              endTime: r.custom_job.endTime || null,
            },
          }
        : {}),
      ...(Array.isArray(r.extras) && r.extras.length
        ? {
            extras: r.extras.map((e) => ({
              type: e.type,
              label: e.label,
              amount: (Number(e.amount) || 0) / 100,
              nonRefundable: Boolean(e.nonRefundable),
              ...(e.date ? { date: e.date } : {}),
            })),
          }
        : {}),
      ...(invoiceInfoOf(r) ? { invoiceInfo: invoiceInfoOf(r) } : {}),
      createdAt: new Date(r.created_at).toISOString(),
    })),
    requests: data.requests.map((r) => ({ kind: r.kind, body: r.body, createdAt: new Date(r.created_at).toISOString() })),
    tourReviews: (data.guestReviews || []).map((r) => ({
      tour: r.tour_id,
      shownName: r.name,
      rating: r.rating,
      text: r.text,
      status: r.status,
      createdAt: new Date(r.created_at).toISOString(),
    })),
    waitlistAndPreRegistrations: (data.interest || []).map((r) => ({
      kind: r.kind,
      tour: r.tour_id,
      departureDate: r.departure_date,
      name: r.name,
      phone: r.phone,
      count: r.count,
      status: r.status,
      createdAt: new Date(r.created_at).toISOString(),
    })),
    messagesSent: data.notifications.map((n) => ({
      subject: n.subject,
      status: n.status,
      createdAt: new Date(n.created_at).toISOString(),
    })),
    consents: data.consents.map((c) => ({
      type: c.type,
      granted: c.granted,
      version: c.version,
      source: c.source,
      at: new Date(c.at).toISOString(),
    })),
  });
  // Silme: yaklaşan turu olan kayıtlar silinemez; tahsilatı olanlar yasal saklama
  // süresince tutulur; diğerleri anonimleşir. Bildirim kuyruğu ve talepler silinir.
  async function erase(data) {
    const today = localDate(clock());
    const dates = await departureDates(data.reservations);
    const paid = await ledgerTotals(data.reservations.map((r) => r.id));
    const upcoming = data.reservations.filter(
      (r) =>
        ["pending_agency", "confirmed"].includes(r.status) &&
        (dates.get(r.departure_id) || r.service_date || "") >= today,
    );
    if (upcoming.length)
      throw new AppError(
        409,
        `Yaklaşan ${upcoming.length} rezervasyon var (${upcoming.map((r) => r.reference).join(", ")}). Tur tarihinden sonra veya rezervasyon iptal edildikten sonra silinebilir.`,
      );
    let anonymized = 0,
      retained = 0;
    for (const r of data.reservations) {
      if ((paid.get(r.id) || 0) > 0) {
        retained++;
        continue;
      }
      await anonymizeReservation(r);
      anonymized++;
    }
    const requestIds = data.requests.map((r) => r.id);
    if (requestIds.length) await db.remove("requests", { _id: { $in: requestIds } });
    // Yayımlanmış olsa da kişinin yorumları ve yorum bağlantıları silinir.
    const reservationIds = data.reservations.map((r) => r.id);
    if (reservationIds.length) {
      await db.remove("guest_reviews", {
        reservation_id: { $in: reservationIds },
      });
      await db.remove("guest_review_requests", {
        reservation_id: { $in: reservationIds },
      });
    }
    if (data.byEmail) await db.remove("interest_list", { email: data.normalized });
    if (data.byEmail) await db.remove("notification_outbox", { recipient: data.normalized });
    return { anonymized, retainedForLegalObligation: retained, requestsDeleted: requestIds.length };
  }
  return {
    retention,
    async recordConsent({ email, memberId = null, type, granted = true, source, version = KVKK_NOTICE_VERSION }) {
      if (!CONSENT_TYPES.includes(type)) throw new Error("Bilinmeyen rıza türü");
      const id = randomUUID();
      // E-posta açık saklanmaz; ispat için karma (hash) tutulur.
      await db.insert("consents", id, {
        id,
        email_hash: email ? emailHash(email) : null,
        member_id: memberId,
        type,
        granted: Boolean(granted),
        version,
        source,
        at: clock(),
      });
    },
    async memberExport(memberId) {
      const member = await db.one("members", { _id: memberId });
      if (!member) throw new AppError(404, "Üyelik bulunamadı.");
      return {
        ...(await shapeExport(
          await collect(member.email, member.id, { byEmail: Boolean(member.email_verified) }),
          member,
        )),
        companions: companions ? await companions.exportFor(member.id) : [],
      };
    },
    async memberDelete(memberId) {
      return tx(async () => {
        const member = await db.one("members", { _id: memberId });
        if (!member) throw new AppError(404, "Üyelik bulunamadı.");
        const result = await erase(
          await collect(member.email, member.id, { byEmail: Boolean(member.email_verified) }),
        );
        await db.remove("member_sessions", { member_id: memberId });
        await db.remove("member_companions", { member_id: memberId });
        await db.remove("social_accounts", { member_id: memberId });
        await db.remove("account_tokens", { member_id: memberId });
        await db.remove("member_coupons", { member_id: memberId, used_reservation: null });
        await db.update(
          "members",
          { _id: memberId },
          {
            name: "Silinmiş üye",
            email: anonEmail(memberId),
            phone: null,
            password_hash: null,
            email_verified: 0,
            deleted_at: clock(),
          },
        );
        await db.updateMany("reservations", { member_id: memberId }, { member_id: null });
        return result;
      });
    },
    async exportByEmail(email) {
      const member = await db.one("members", { email: String(email).trim().toLowerCase() });
      return shapeExport(await collect(email, member?.id), member);
    },
    async eraseByEmail(email) {
      const member = await db.one("members", { email: String(email).trim().toLowerCase() });
      if (member) return { member: true, ...(await this.memberDelete(member.id)) };
      return tx(async () => ({ member: false, ...(await erase(await collect(email))) }));
    },
    // Günlük saklama süresi temizliği.
    async runRetention() {
      const now = clock();
      const result = { anonymizedUnpaid: 0, anonymizedPaid: 0 };
      await tx(async () => {
        const old = await db.find("reservations", {
          anonymized_at: { $exists: false },
          created_at: { $lt: now - retention.unpaidReservationDays * DAY },
        });
        const paid = await ledgerTotals(old.map((r) => r.id));
        for (const r of old) {
          const hasPayment = (paid.get(r.id) || 0) > 0;
          if (!hasPayment && ["cancelled", "expired"].includes(r.status)) {
            await anonymizeReservation(r);
            result.anonymizedUnpaid++;
          } else if (hasPayment && r.created_at < now - retention.paidReservationDays * DAY) {
            await anonymizeReservation(r);
            result.anonymizedPaid++;
          }
        }
      });
      // Kimlik numaraları: tur tarihinden passengerIdDays gün sonra silinir; uyruk
      // ve cinsiyet (tek başına kimlik belirtmez) istatistik için kalır. Turdan sonra
      // gerekmeyen alınış yeri, çocuk bilgisi ve müşteri notu da aynı anda silinir.
      const withIds = await db.find("reservations", {
        $or: [
          { "passenger_details.0": { $exists: true } },
          { pickup_address: { $nin: ["", null] } },
          { customer_note: { $nin: ["", null] } },
          { children: { $ne: null } },
        ],
        ids_purged_at: { $exists: false },
      });
      const dates = await departureDates(withIds),
        cutoff = localDate(now - retention.passengerIdDays * DAY);
      result.passengerIdsPurged = 0;
      for (const r of withIds) {
        // Seferi olmayan kayıtta (online transfer, özel iş) hizmet tarihi.
        const date = dates.get(r.departure_id) || r.service_date;
        if (!date || date >= cutoff) continue;
        await db.update(
          "reservations",
          { _id: r.id },
          {
            ...(Array.isArray(r.passenger_details)
              ? {
                  passenger_details: r.passenger_details.map((p) =>
                    p ? { ...p, idNumber: "", ...(p.birthDate ? { birthDate: "" } : {}) } : null,
                  ),
                }
              : {}),
            pickup_address: "",
            children: null,
            customer_note: "",
            ids_purged_at: now,
          },
        );
        result.passengerIdsPurged++;
      }
      result.requestsDeleted = await db.remove("requests", {
        created_at: { $lt: now - retention.requestDays * DAY },
      });
      // Bekleme listesi ve ön kayıtlar talepler kadar saklanır.
      result.interestDeleted = await db.remove("interest_list", {
        created_at: { $lt: now - retention.requestDays * DAY },
      });
      result.notificationsDeleted = await db.remove("notification_outbox", {
        // Panelden iptal edilenler de kişisel veri taşır; saklama süresi dolunca silinir.
        status: { $in: ["sent", "failed", "cancelled"] },
        created_at: { $lt: now - retention.notificationDays * DAY },
      });
      result.auditDeleted = await db.remove("admin_audit", { at: { $lt: now - retention.auditDays * DAY } });
      await db.remove("member_sessions", { expires_at: { $lt: now } });
      await db.remove("admin_sessions", { expires_at: { $lt: now } });
      await db.remove("account_tokens", { expires_at: { $lt: now - 30 * DAY } });
      await db.remove("oauth_used", { expires_at: { $lt: now } });
      // Yorum bağlantıları süresinden 30 gün sonra, reddedilen yorumlar bir yıl sonra silinir.
      await db.remove("guest_review_requests", {
        expires_at: { $lt: now - 30 * DAY },
      });
      await db.remove("guest_reviews", {
        status: "rejected",
        created_at: { $lt: now - 365 * DAY },
      });
      // Sahiplenilmeyen misafir çark hediyeleri (IP özeti dahil) süresinden 30 gün sonra.
      await db.remove("wheel_prizes", { member_id: null, expires_at: { $lt: now - 30 * DAY } });
      await db.remove("push_log", { created_at: { $lt: now - 30 * DAY } });
      // Uzun süredir görülmeyen (uygulaması silinmiş/açılmayan) cihazlar.
      await db.remove("push_devices", { last_seen: { $lt: now - 120 * DAY } });
      return result;
    },
  };
}
