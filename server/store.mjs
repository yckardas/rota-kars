import { connectDatabase, fromJson } from "./database.mjs";
import { readFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { tours, vehicle } from "./catalog.mjs";
import { birthDateRequired } from "./passenger-id.mjs";
import { createOperations } from "./operations.mjs";
import { createMembers } from "./members.mjs";
import { createCampaigns } from "./campaigns.mjs";
import { createNotifications } from "./notifications.mjs";
import { createDepartures, localDate, migrateDeparturePrices } from "./departures.mjs";
import { createInstagramSettings } from "./instagram.mjs";
import { createWorkflow } from "./workflow.mjs";
import { createAccountSecurity } from "./account-security.mjs";
import { createAdminAuth } from "./admin-auth.mjs";
import { createPrivacy } from "./privacy.mjs";
import { piiCipher } from "./pii.mjs";
import { sealInvoiceInfo } from "./invoice-info.mjs";
import { createCompanions } from "./companions.mjs";
import { createUetds } from "./uetds.mjs";
import { depositFor } from "./payments.mjs";
import { discountAmount } from "./discounts.mjs";
import { createPush } from "./push.mjs";
import { createContent } from "./content.mjs";
import { createArticles } from "./articles.mjs";
import { articleSeed } from "./articles-seed.mjs";
import { createInterest } from "./interest.mjs";
import { createGuestReviews } from "./guest-reviews.mjs";
import { describeRequest, formMailPerDay, REQUEST_KINDS, statusLabel } from "./requests.mjs";
import { applyStandardTransfer, priceTransfer } from "./transfer.mjs";
import { childrenRecord } from "./trip-info.mjs";
import { priceParty } from "./stay.mjs";
import { createTransferBookings } from "./transfer-booking.mjs";
import { createCustomJobs } from "./custom-job.mjs";
import { createServiceReminders } from "./service-reminders.mjs";
import {
  createInvoicing,
  invoiceInfoLocked,
  invoicingEnv,
} from "./invoicing.mjs";
import {
  applyAniMinibus,
  applyCustomerCorrections,
  applyTourTranslations,
  removeTestReservations,
} from "./corrections.mjs";
export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export { REQUEST_STATUS } from "./requests.mjs";
export async function openStore(
  path = undefined,
  {
    clock = Date.now,
    seed = true,
    env = process.env,
    // Canlı veriye yönelik tek seferlik düzeltmeler (bkz. corrections.mjs) yalnız gerçek
    // veritabanında çalışır; testler örnek seferlerle kendi senaryolarını kurar.
    dataReleases = env.NODE_ENV === "production" || env.DATA_RELEASES === "1",
    pushFetch = fetch,
    webPush,
    uetdsFetch = fetch,
    // NES API (fatura işleyicisi); testler sahte yönlendirici verir.
    nesFetch = fetch,
  } = {},
) {
  // Geçersiz NES_ENV veritabanına bağlanmadan durdurur.
  invoicingEnv(env);
  const db = await connectDatabase({ path, env });
  await Promise.all([
    db.index("departures", { tour_id: 1, date: 1 }),
    // Rezervasyonun aracı: gruptaki araç sayısı (bkz. workflow parse).
    db.index("departures", { group_id: 1 }),
    db.index("member_companions", { member_id: 1 }),
    db.index("holds", { expires_at: 1 }),
    db.index("seat_locks", { owner: 1 }),
    db.index("seat_locks", { departure_id: 1, expires_at: 1 }),
    db.index("seat_locks", { expires_at: 1 }),
    db.index("reservations", { reference: 1 }, { unique: true }),
    db.index("reservations", { ticket_token: 1 }, { unique: true, sparse: true }),
    // Acentenin ödeme bağlantısı için ayrı belirteç (bilet belirteci ödeme açmaz).
    db.index("reservations", { pay_token: 1 }, { unique: true, sparse: true }),
    db.index("reservations", { status: 1, expires_at: 1 }),
    db.index("reservations", { departure_id: 1 }),
    db.index("reservations", { member_id: 1 }),
    db.index("reservations", { email: 1 }),
    db.index("requests", { created_at: -1 }),
    db.index("instagram_posts", { permalink: 1 }, { unique: true }),
    db.index("admin_sessions", { expires_at: 1 }),
  ]);
  // Görseller WebP'ye taşındı: veritabanında eski adresleri tutan kayıtlar güncellenir.
  const imageMigrations = JSON.parse(
    readFileSync(new URL("./image-migrations.json", import.meta.url), "utf8"),
  );
  for (const [from, to] of Object.entries(imageMigrations)) {
    await db.updateMany("instagram_posts", { cover: from }, { cover: to });
    await db.updateMany("hotels", { image: from }, { image: to });
  }
  // Kasım 2026: @rotakarstur'un orijinal sesli son Reels'leri (video dosyaları
  // public/videos altında) sitede yayına alınır. Her veritabanında bir kez çalışır;
  // aynı bağlantı zaten varsa eklenmez, sonra panelden yapılan silme ve
  // gizlemelere dokunulmaz.
  const reelsRelease = "instagram_reels_2026_11";
  if (seed && !(await db.one("integration_settings", { _id: reelsRelease }))) {
    const reels = JSON.parse(
      readFileSync(new URL("./instagram-posts.json", import.meta.url), "utf8"),
    );
    for (const post of reels) {
      if (await db.one("instagram_posts", { permalink: post.permalink })) continue;
      await db.upsert("instagram_posts", post.id, {
        id: post.id,
        title: post.title,
        permalink: post.permalink,
        cover: post.cover,
        position: post.position,
        active: post.active ? 1 : 0,
        videoSrc: post.videoSrc || null,
      });
    }
    await db.upsert("integration_settings", reelsRelease, {
      id: reelsRelease,
      body: { appliedAt: clock(), count: reels.length },
      updated_at: clock(),
    });
  }
  const tx = (fn) => db.transaction(fn);
  let members;
  // Süresi dolan kilit/ön rezervasyon temizliği. Yazma işlemlerinde (işlem içinde)
  // her seferinde yapılır; herkese açık okumalarda en fazla 5 sn'de bir çalışır,
  // böylece yoğun okuma trafiği işlem kuyruğunu tıkamaz. Okumalar ayrıca süre
  // filtresi uygular; arka plan işi de 30 sn'de bir zorla çalıştırır.
  let lastCleanup = 0,
    cleanupRunning = null;
  const cleanup = async ({ force = false } = {}) => {
    // İşlem içindeki temizlik o işlemle birlikte geri alınabilir; bu yüzden
    // kısıtlayıcı yalnız kalıcılaşan (işlem dışı) temizliklerle güncellenir.
    if (db.inTransaction()) return cleanupNow();
    if (!force && clock() - lastCleanup < 5000) return;
    if (cleanupRunning) return cleanupRunning;
    const run = cleanupNow()
      .then(() => {
        lastCleanup = clock();
      })
      .finally(() => {
        cleanupRunning = null;
      });
    cleanupRunning = run;
    return run;
  };
  const cleanupNow = async () =>
    tx(async () => {
      const now = clock();
      await db.remove("seat_locks", { expires_at: { $lte: now } });
      await db.remove("holds", { expires_at: { $lte: now } });
      await db.updateMany(
        "reservations",
        { status: "pending_agency", expires_at: { $lte: now } },
        { status: "expired" },
      );
      await members?.releaseCoupons();
    });
  const campaigns = await createCampaigns(db, { clock });
  const instagramSettings = await createInstagramSettings(db, { clock });
  const adminAuth = await createAdminAuth(db, { clock, env });
  await db.index("consents", { email_hash: 1 });
  await db.index("wheel_prizes", { token_hash: 1 });
  await db.index("wheel_prizes", { ip_hash: 1, created_at: 1 });
  const pii = piiCipher(env);
  const companions = createCompanions(db, { clock, pii });
  const privacy = createPrivacy(db, { clock, env, pii, companions, tx: (fn) => db.transaction(fn) });
  members = await createMembers(db, {
    campaigns,
    clock,
    tx,
  });
  const operations = await createOperations(db, {
    clock,
    cleanup,
    tx,
  });
  await applyStandardTransfer(db, { clock });
  if (dataReleases) {
    const corrections = await applyCustomerCorrections(db, { clock });
    if (corrections.applied)
      console.log(
        "Müşteri düzeltmeleri uygulandı:",
        JSON.stringify(corrections),
      );
    const minibus = await applyAniMinibus(db, { clock });
    if (minibus.applied) console.log("Ani-Çıldır seferleri minibüse geçti:", minibus.changed);
    const testRecords = await removeTestReservations(db, { clock });
    if (testRecords.applied) console.log("Deneme rezervasyonları silindi:", JSON.stringify(testRecords));
    const english = await applyTourTranslations(db, { clock });
    if (english.applied)
      console.log(
        "Turların İngilizce metinleri yazıldı:",
        JSON.stringify(english),
      );
  }
  await Promise.all([
    db.index("push_devices", { admin_id: 1 }),
    db.index("push_log", { created_at: 1 }),
  ]);
  const push = createPush(db, { env, clock, fetchImpl: pushFetch, ...(webPush ? { webPush } : {}) });
  const notifications = await createNotifications(db, { clock, tx, env, push });
  const content = await createContent(db, { clock });
  // Rehber yazıları; ilk yazılar panelde taslak olarak açılır.
  const articles = await createArticles(db, { clock, seed: articleSeed });
  await migrateDeparturePrices(db, { clock });
  const accountSecurity = await createAccountSecurity(db, {
    clock,
    tx,
    members,
    notifications,
  });
  const departures = await createDepartures(db, {
    clock,
    tx,
    operations,
    cleanup,
    env,
  });
  if (
    seed &&
    (env.NODE_ENV !== "production" ||
      env.DEMO_MODE === "1" ||
      env.SEED_DEMO === "1")
  ) {
    // Örnek veriler toplu ve "yoksa ekle" biçiminde yazılır.
    const ifAbsent = (doc) => ({
      updateOne: {
        filter: { _id: doc.id },
        update: { $setOnInsert: doc },
        upsert: true,
      },
    });
    const seedDepartures = [];
    const today = new Date(clock());
    // Örnek seferler yalnız kod içindeki turlara; panelden kopyalanan tur seferle başlamaz.
    for (const t of tours.filter((x) => !x.custom))
      for (let i = 0; i < 6; i++) {
        const d = new Date(today);
        d.setUTCDate(d.getUTCDate() + 3 + i * 7);
        if (t.id === "sarikamis" && d.getUTCMonth() < 11) {
          d.setUTCMonth(11);
          d.setUTCDate(5 + i * 7);
        }
        const date = d.toISOString().slice(0, 10),
          id = `${t.id}-${date}`;
        seedDepartures.push(
          ifAbsent({ id, tour_id: t.id, date, price: null, active: 1 }),
        );
      }
    await db.col("departures").bulkWrite(seedDepartures);
  }
  const workflow = await createWorkflow(db, {
    cleanup,
    clock,
    tx,
    departures,
    members,
    notifications,
    env,
    pii,
    operations,
  });
  const interest = await createInterest(db, { clock, tx, departures, operations, notifications, env });
  const guestReviews = await createGuestReviews(db, { clock, tx, notifications, privacy, env });
  await db.index("reservations", { kind: 1, service_date: 1 });
  const transferBookings = await createTransferBookings(db, {
    clock,
    tx,
    cleanup,
    workflow,
    env,
    pii,
  });
  // Panelden serbest fiyatlı özel iş; talepten açılırsa talebe not düşer (api.updateRequest).
  // Rezervasyonun herhangi bir faturası NES'e yüklenmeye başlamışsa (taslak, kesilmiş, elle
  // kesilmiş, gönderiliyor ya da yükleme izi var) fatura bilgisi panelden değişmez (invoiceInfoLocked;
  // panelin fatura kartı da "Fatura bilgisini düzenle"yi aynı kurala göre sunar).
  const assertInvoiceInfoEditable = async (r) => {
    if ((await invoicing.recordsFor(r.id)).some(invoiceInfoLocked))
      throw new AppError(409, "Fatura kesildi; bilgi değişikliği NES Portal'dan elle yapılır.");
  };
  const customJobs = createCustomJobs(db, {
    assertInvoiceInfoEditable: (r) => assertInvoiceInfoEditable(r),
    clock,
    tx,
    cleanup,
    workflow,
    pii,
    updateRequest: (...args) => api.updateRequest(...args),
  });
  // Özel iş ve online transferden önce ekibe anlık bildirim (server/service-reminders.mjs).
  const serviceReminders = createServiceReminders(db, { clock, push, localDate });
  const uetds = createUetds(db, {
    env,
    fetchImpl: uetdsFetch,
    clock,
    departures,
    workflow,
    pii,
  });
  // Otomatik fatura: workflow her tahsilat/toplam/durum değişikliğinden sonra kontrol ettirir.
  // invoicing.consider her çağrıda yeniden okunur (testler yerine sahte koyabilir).
  const invoicing = await createInvoicing(db, {
    clock,
    tx,
    env,
    pii,
    notifications,
    workflow,
    content,
    nesFetch,
  });
  workflow.useInvoicing((reference) => invoicing.consider(reference));
  const departure = (id) => departures.get(id);
  const api = {
    operations,
    departures,
    workflow,
    transferBookings,
    customJobs,
    serviceReminders,
    companions,
    uetds,
    invoicing,
    interest,
    guestReviews,
    campaigns,
    instagramSettings,
    adminAuth,
    privacy,
    notifications,
    push,
    content,
    articles,
    accountSecurity,
    members,
    db,
    clock,
    cleanup,
    // Halka açık liste: aynı tarihteki araçlar tek satırdır. Satır, ilk boş yeri olan aracı
    // gösterir; rezervasyon sayfası yolcu sayısına göre "vehicles" içinden sığan ilk aracı seçer.
    // rows: önceden okunmuş departures.list sonucu (katalog aynı listeyi talep tarihleri için
    // de kullanır; seferler iki kez okunmaz).
    async listDepartures(tourId, { rows } = {}) {
      const open = (rows || (await departures.list({ tourId }))).filter(
        (d) => d.salesOpen && d.date >= localDate(clock()),
      );
      const groups = new Map();
      for (const d of open) groups.set(d.group_id, [...(groups.get(d.group_id) || []), d]);
      return [...groups.values()].map((vs) => {
        vs.sort((a, b) => a.vehicle_no - b.vehicle_no);
        const pick = vs.find((v) => v.available > 0) || vs[0];
        return {
          ...pick,
          available: vs.reduce((n, v) => n + v.available, 0),
          vehicles: vs.map((v) => ({ id: v.id, available: v.available })),
        };
      });
    },
    async availability(id, { agent = false } = {}) {
      await cleanup();
      const d = agent ? await departures.get(id, { allowClosed: true }) : await departure(id),
        vehicle = d.vehicle;
      // Tüm koltuk kilitleri tek sorguda okunur.
      const taken = new Set(
        (
          await db.find(
            "seat_locks",
            { departure_id: id, expires_at: { $gt: clock() } },
            { projection: { seat: 1 } },
          )
        ).map((l) => l.seat),
      );
      return {
        departure: d,
        vehicle,
        // Satışa kapalı koltuk müşteriye dolu görünür; acenta "kapalı" görür ve seçebilir.
        seats: Array.from({ length: vehicle.sellableSeats }, (_, i) => ({
          number: i + 1,
          status: taken.has(i + 1)
            ? "occupied"
            : d.closed_seats.includes(i + 1)
              ? agent
                ? "closed"
                : "occupied"
              : "available",
        })),
      };
    },
    async hold(id, seats, { agent = false } = {}) {
      return tx(async () => {
        await cleanup();
        // Acente panelden ekliyorsa satışı kapanmış (ama tarihi geçmemiş) sefere de yazabilir.
        const d = agent ? await departures.get(id, { allowClosed: true }) : await departure(id),
          vehicle = d.vehicle;
        if (
          !Array.isArray(seats) ||
          !seats.length ||
          seats.length > vehicle.sellableSeats ||
          new Set(seats).size !== seats.length ||
          seats.some(
            (s) => !Number.isInteger(s) || s < 1 || s > vehicle.sellableSeats,
          )
        )
          throw new AppError(
            400,
            `Yalnızca 1–${vehicle.sellableSeats} numaralı yolcu koltukları seçilebilir.`,
          );
        if (!agent && seats.some((n) => d.closed_seats.includes(n)))
          throw new AppError(409, "Seçtiğiniz koltuklardan biri satışa kapalı.");
        // Online satışta önce küçük numaralı araç dolar; acenta bu sıradan muaftır.
        if (
          !agent &&
          d.vehicle_no > 1 &&
          (await departures.list({ tourId: d.tour_id, date: d.date })).some(
            (x) =>
              x.group_id === d.group_id &&
              x.vehicle_no < d.vehicle_no &&
              x.salesOpen &&
              x.available >= seats.length,
          )
        )
          throw new AppError(409, "Önce diğer araç doluyor; sayfayı yenileyip yeniden seçin.");
        const token = randomBytes(24).toString("hex"),
          expires = clock() + 600000;
        // Önce tüm koltuklar kontrol edilir, sonra hepsi yazılır: biri doluysa
        // hiçbir koltuk kilitlenmez. _id departure:seat olduğu için aynı koltuk
        // veritabanı düzeyinde de iki kez kilitlenemez.
        if (await db.one("seat_locks", { _id: { $in: seats.map((n) => `${id}:${n}`) } }))
          throw new AppError(
            409,
            "Seçtiğiniz koltuklardan biri az önce ayrıldı.",
          );
        await db.col("seat_locks").insertMany(
          seats.map((seat) => ({
            _id: `${id}:${seat}`,
            departure_id: id,
            seat,
            owner: token,
            expires_at: expires,
          })),
          db.opts(),
        );
        await db.insert("holds", token, {
          token,
          departure_id: id,
          seats,
          expires_at: expires,
          created_at: clock(),
          extensions: 0,
        });
        return { token, seats, expiresAt: expires };
      });
    },
    // Koltuk tutma süresi 10 dk; en fazla 2 kez uzatılabilir (toplam en fazla 30 dk).
    async extendHold(token) {
      return tx(async () => {
        await cleanup();
        const hold = await db.one("holds", { _id: token, expires_at: { $gt: clock() } });
        if (!hold)
          throw new AppError(410, "Koltuk ayırma süresi doldu. Lütfen koltuklarınızı yeniden seçin.");
        if ((hold.extensions || 0) >= 2)
          throw new AppError(409, "Süre en fazla iki kez uzatılabilir. Lütfen rezervasyonu tamamlayın.");
        const expires = Math.min(
          hold.expires_at + 600000,
          (hold.created_at || hold.expires_at - 600000) + 30 * 60000,
        );
        await db.update("holds", { _id: token }, { expires_at: expires, extensions: (hold.extensions || 0) + 1 });
        await db.updateMany("seat_locks", { owner: token }, { expires_at: expires });
        return { token, seats: hold.seats, expiresAt: expires, extensionsLeft: 1 - (hold.extensions || 0) };
      });
    },
    release(token) {
      return tx(async () => {
        await db.remove("seat_locks", { owner: token });
        await db.remove("holds", { _id: token });
      });
    },
    reserve({
      holdToken,
      name,
      email,
      phone,
      passengers,
      passengerDetails = [],
      paymentMode,
      memberId = null,
      couponId = null,
      agent = null,
      notes = "",
      legal = null,
      transfer = null,
      confirmNow = false,
      // Müşterinin yazdığı yolculuk bilgileri (server/trip-info.mjs); fiyatı değiştirmez.
      pickupAddress = "",
      children = null,
      note = "",
      // Oda dağılımı ve çocuk sayısı (bkz. stay.mjs); ayar kapalı turda yok sayılır.
      party = null,
      // Panelden yeni rezervasyonda manuel indirim ({ amount, percent, reason }); adminReserve
      // doğrular. Toplamdan düşülür, kapora indirimli toplamdan hesaplanır.
      manualDiscount = null,
      // Fatura bilgisi (bireysel ya da şirket); şirketse vergi no içerdiği için şifreli saklanır.
      invoiceInfo = null,
    }) {
      return tx(async () => {
        await cleanup();
        const hold = await db.one("holds", {
          _id: holdToken,
          expires_at: { $gt: clock() },
        });
        if (!hold)
          throw new AppError(
            410,
            "Koltuk ayırma süresi doldu. Lütfen koltuklarınızı yeniden seçin.",
          );
        const seats = fromJson(hold.seats, []),
          d = agent
            ? await departures.get(hold.departure_id, { allowClosed: true })
            : await departure(hold.departure_id);
        if (passengers.length !== seats.length)
          throw new AppError(
            400,
            "Her seçili koltuk için bir yolcu adı girin.",
          );
        if (passengerDetails.length && passengerDetails.length !== seats.length)
          throw new AppError(
            400,
            "Her yolcu için kimlik bilgilerini girin.",
          );
        // Konaklamalı turda sitedeki rezervasyon her yolcunun doğum tarihini ister
        // (panelden telefonla alınan kayıtta sonradan tamamlanabilir).
        if (!agent && birthDateRequired(tours.find((t) => t.id === d.tour_id))) {
          const missing = passengerDetails.findIndex((p) => !p?.birthDate);
          if (missing >= 0)
            throw new AppError(
              400,
              `${missing + 1}. yolcu: konaklamalı turda doğum tarihi zorunludur.`,
            );
        }
        const id = randomUUID(),
          reference = "RK-" + randomBytes(5).toString("hex").toUpperCase(),
          priced = priceParty(
            tours.find((t) => t.id === d.tour_id),
            d.price,
            seats.length,
            party || {},
          ),
          subtotal = priced.subtotal,
          discounted = await members.priceCoupon(
            memberId,
            couponId,
            subtotal,
            d.tour_id,
          ),
          // İsteğe bağlı transfer: tur ayarındaki grup fiyatı, kişi sayısına göre.
          // Kupon yalnız tur bedeline uygulanır; transfer toplamın üstüne eklenir.
          pricedTransfer = priceTransfer((await operations.get(d.tour_id)).transfer, transfer, seats.length),
          // Manuel indirim yalnız panelden (acente) gelir; site rezervasyonunda yok sayılır.
          applied = agent ? manualDiscount : null,
          total = discounted.total + (pricedTransfer?.amount || 0) - (applied?.amount || 0),
          discountEntry = applied && {
            id: randomUUID(),
            amount: applied.amount,
            percent: applied.percent ?? null,
            reason: applied.reason,
            created_at: clock(),
            created_by: agent ? { id: agent.id || null, name: agent.name || agent.email || "" } : null,
          },
          // "Turda ödenecek" yalnız acentenin panelden eklediği kayıtlarda seçilebilir.
          deposit =
            agent && paymentMode === "on_tour"
              ? 0
              : paymentMode === "deposit"
                ? depositFor(total)
                : total,
          // Onay bekleyen kayıt en fazla PENDING_HOLD_HOURS (varsayılan 24) saat ya da
          // satış kapanışına kadar koltuk tutar.
          expires = Math.min(
            clock() + Math.max(1, Number(env.PENDING_HOLD_HOURS) || 24) * 3600000,
            d.salesClosesAt ?? Infinity,
          );
        // Aynı e-postanın onay bekleyen toplam koltuğu sınırlıdır: sahte e-postayla değil
        // ama tek kişinin çok sayıda seferi bloke etmesi engellenir.
        const maxPending = Math.max(1, Number(env.PENDING_SEATS_PER_EMAIL) || 12);
        const pending = await db.find(
          "reservations",
          { email: email.toLowerCase(), status: "pending_agency", expires_at: { $gt: clock() } },
          { projection: { seats: 1 } },
        );
        const pendingSeats = pending.reduce((n, r) => n + (r.seats?.length || 0), 0);
        if (!agent && pendingSeats + seats.length > maxPending)
          throw new AppError(
            409,
            "Bu e-posta ile onay bekleyen çok sayıda koltuk var. Önceki ön rezervasyonlarınızı acenteyle netleştirin veya WhatsApp'tan yazın.",
          );
        // Kupon önce düşülür; kullanılmışsa hiçbir kayıt yazılmadan işlem durur.
        await members.consumeCoupon(couponId, id);
        await db.insert("reservations", id, {
          id,
          reference,
          departure_id: d.id,
          email: email.toLowerCase(),
          name,
          phone,
          passengers,
          passenger_details: pii.sealDetails(passengerDetails),
          seats,
          total,
          deposit,
          status: "pending_agency",
          created_at: clock(),
          expires_at: expires,
          vehicle_json: d.vehicle,
          member_id: memberId,
          coupon_id: couponId,
          subtotal,
          // Oda/çocuk dökümü (ayar kapalı turda null).
          party: priced.party,
          discount_amount: discounted.discount,
          ticket_token: randomBytes(24).toString("hex"),
          discount_percent: discounted.coupon?.percent || 0,
          source: agent ? "agency" : "web",
          created_by: agent?.id || null,
          payment_mode: agent && paymentMode === "on_tour" ? "on_tour" : paymentMode,
          notes: String(notes || "").slice(0, 500),
          transfer: pricedTransfer,
          transfer_amount: pricedTransfer?.amount || 0,
          // Alınış yeri ve not kimlik numaraları gibi şifreli saklanır.
          pickup_address: pii.seal(pickupAddress || ""),
          children: childrenRecord(children),
          customer_note: pii.seal(note || ""),
          invoice_info: sealInvoiceInfo(invoiceInfo, pii),
          ...(discountEntry
            ? { manual_discounts: [discountEntry], manual_discount_amount: discountEntry.amount }
            : {}),
        });

        await db.updateMany(
          "seat_locks",
          { owner: holdToken },
          { owner: reference, expires_at: expires },
        );
        await db.remove("holds", { _id: holdToken });
        return workflow.created(reference, {
          byAgency: Boolean(agent),
          legal: agent ? null : legal,
          // Acente hemen onaylıyorsa müşteriye "onay bekliyor" maili gitmez; tek mail onaydır.
          notifyCustomer: !(agent && confirmNow),
        });
      });
    },
    // Panelden fatura bilgisi düzeltmesi. Fatura NES'e yüklenmeye başlamışsa (taslak, kesilmiş,
    // elle kesilmiş, canlı öncesi, gönderiliyor ya da yükleme izi var) bilgi değişmez: yanıtı
    // kaybolmuş bir yükleme eski alıcıyla NES'te durabilir; düzeltme NES Portal'dan yapılır.
    setInvoiceInfo(reference, info, agent = null) {
      return tx(async () => {
        const r = await workflow.get(reference, { fresh: false });
        await assertInvoiceInfoEditable(r);
        await db.update("reservations", { _id: r.id }, { invoice_info: sealInvoiceInfo(info, pii) });
        const id = randomUUID();
        await db.insert("reservation_audit", id, {
          id,
          reservation_id: r.id,
          event: "invoice_info_changed",
          details: {
            by: agent ? { id: agent.id, name: agent.name } : null,
            from: r.invoice_info.type,
            to: info.type,
          },
          created_at: clock(),
        });
        return workflow.get(reference);
      });
    },
    // Telefon/WhatsApp ile gelen müşteriyi acente panelden kaydeder: koltuk, kayıt,
    // isteğe bağlı tahsilat ve onay tek işlemde (biri olmazsa hiçbiri yazılmaz).
    // Tek düğümlü Mongo'da işlem geri alınamaz: önce her şey doğrulanır, beklenmedik
    // bir hata olursa yazılanlar telafi edilerek silinir.
    adminReserve(input, agent) {
      return tx(async () => {
        const d = await departures.get(input.departureId, { allowClosed: true });
        if (input.passengers.length !== input.seats.length)
          throw new AppError(400, "Her seçili koltuk için bir yolcu adı girin.");
        const subtotal = priceParty(
            tours.find((t) => t.id === d.tour_id),
            d.price,
            input.seats.length,
            input.party || {},
          ).subtotal,
          // Manuel indirim: yüzdenin tabanı tur bedeli; en çok tur bedeli kadar.
          discount = input.discount ? discountAmount(subtotal, input.discount) : 0;
        if (input.discount && discount < 1) throw new AppError(400, "İndirim tutarı en az 0,01 TL olmalı.");
        if (discount > subtotal) throw new AppError(409, "İndirim tur bedelinden büyük olamaz.");
        const total = subtotal - discount,
          deposit = input.paymentMode === "on_tour" ? 0 : input.paymentMode === "deposit" ? depositFor(total) : total,
          paid = input.payment?.amount || 0;
        if (paid > total) throw new AppError(400, "Tahsilat tutarı rezervasyon toplamını aşamaz.");
        if (input.confirm && paid < deposit && !input.belowDeposit)
          throw new AppError(
            409,
            "Onay için en az seçilen kapora/tam ödeme tutarının tahsilatı kaydedilmeli.",
          );
        const h = await this.hold(input.departureId, input.seats, { agent: true });
        let r = null;
        try {
          r = await this.reserve({
            holdToken: h.token,
            name: input.name,
            email: input.email || "",
            phone: input.phone,
            passengers: input.passengers,
            passengerDetails: input.passengerDetails || [],
            paymentMode: input.paymentMode,
            agent,
            notes: input.notes,
            confirmNow: Boolean(input.confirm),
            party: input.party || null,
            invoiceInfo: input.invoiceInfo || null,
            manualDiscount: input.discount
              ? { amount: discount, percent: input.discount.percent ?? null, reason: input.discount.reason }
              : null,
          });
          if (input.payment)
            await workflow.payment(r.reference, {
              amount: input.payment.amount,
              method: input.payment.method,
              externalReference: "PANEL-" + r.reference,
              note: input.payment.note ?? input.payment.externalReference ?? "",
              by: agent,
              kind: "payment",
            });
          if (input.confirm) await workflow.confirm(r.reference, { belowDeposit: Boolean(input.belowDeposit) });
          const created = await workflow.get(r.reference);
          // İndirim bildirimi tahsilat ve onaydan sonra: "Kalan" satırı güncel bakiyeyi yazar.
          if (discount)
            await workflow.noteDiscount(created, created.manual_discounts[0], {
              totalBefore: created.total + discount,
              totalAfter: created.total,
            });
          return created;
        } catch (error) {
          if (r) {
            await db.remove("payment_ledger", { reservation_id: r.id });
            await db.remove("reservation_audit", { reservation_id: r.id });
            await db.remove("seat_locks", { owner: r.reference });
            await db.remove("reservations", { _id: r.id });
          }
          await this.release(h.token);
          throw error;
        }
      });
    },
    async lookup(reference, email) {
      await cleanup();
      const r = await workflow.get(reference);
      if (r.email !== email.toLowerCase())
        throw new AppError(
          404,
          "Bu referans ve e-posta ile bir ön rezervasyon bulunamadı.",
        );
      return r;
    },
    // Üye oturumuyla sorgulama: e-posta yeniden sorulmaz. Rezervasyon üye girişiyle
    // alınmışsa ya da üyenin doğrulanmış e-postasıyla eşleşiyorsa açılır; aksi halde
    // (başkasının rezervasyonu, doğrulanmamış e-posta) "bulunamadı" denir.
    async lookupForMember(reference, memberId) {
      await cleanup();
      const member = await db.one("members", { _id: memberId });
      const r = member
        ? await workflow.get(reference, { fresh: false }).catch(() => null)
        : null;
      const owns =
        r &&
        (r.member_id === memberId ||
          (Boolean(member.email_verified) && r.email === member.email));
      if (!owns)
        throw new AppError(404, "Bu rezervasyon hesabınızda bulunamadı.");
      return r;
    },
    cancel(reference, email) {
      return workflow.requestCancellation(reference, email);
    },
    async request(kind, body) {
      const id = randomUUID();
      // Alıcı başına günlük otomatik yanıt sınırı: form, bir adrese e-posta yağdırmak için
      // kullanılamaz. Talep yine kaydedilir ve acenteye bildirilir.
      const recentToSameEmail = body?.email
        ? await db.count("requests", {
            "body.email": body.email,
            created_at: { $gt: clock() - 24 * 3600000 },
          })
        : 0;
      await db.insert("requests", id, {
        id,
        kind,
        body,
        status: "new",
        created_at: clock(),
      });
      const reference = "TL-" + id.slice(0, 8).toUpperCase();
      const label = REQUEST_KINDS[kind] || "Yeni talep",
        tourName = tours.find((t) => t.id === body?.tourId)?.name || "",
        hotelName = body?.hotelId ? (await db.one("hotels", { _id: body.hotelId }))?.name || "" : "",
        summary = describeRequest(body || {}, { tourName, hotelName }),
        customerSummary = describeRequest(body || {}, { tourName, hotelName, forCustomer: true });
      // Müşteriye "talebiniz alındı" e-postası: referans ve acentenin döneceği bilgisi.
      if (body?.email && recentToSameEmail < formMailPerDay(env))
        await notifications.enqueue({
          email: body.email,
          subject: `Rota Kars · ${label} alındı (${reference})`,
          body:
            `Merhaba,\n${label.toLocaleLowerCase("tr-TR")} kaydedildi. Referans: ${reference}\n\n${customerSummary}\n\n` +
            (kind === "hotel"
              ? "Bu bir kesin rezervasyon değildir. Anlaşmalı otellerimizle görüşüp müsaitlik ve fiyatla size en kısa sürede dönüyoruz."
              : kind === "message"
                ? "Mesajınızı aldık. Ekibimiz en kısa sürede size dönecek."
                : "Bu bir kesin rezervasyon değildir. Ekibimiz en kısa sürede sizinle iletişime geçecek."),
          kind: "request_received",
          dedupeKey: "request-received:" + id,
        });
      await notifications.notifyAgency({
        subject: `${label}: ${reference}${tourName ? " · " + tourName : ""}`,
        body: `${label} · ${reference}\n${summary}`,
        actionUrl: (env.PUBLIC_BASE_URL || "") + "/yonetim?sekme=requests",
        pushUrl: "/yonetim?sekme=requests",
        kind: "request_" + kind,
        dedupeKey: "request:" + id,
      });
      return {
        reference,
        status: "received",
      };
    },
    async hotels() {
      return (await db.find("hotels", { active: 1 }, { sort: { name: 1 } })).map(
        (h) => ({ ...h, amenities: fromJson(h.amenities, []) }),
      );
    },
    // Panel ana ekranı: bugün kalkan seferler, onay bekleyenler (süresi yaklaşan
    // önce), iptal talepleri, yeni talepler ve önümüzdeki 7 günün doluluğu.
    // Menü rozetleri: hafif sayaçlar.
    async counts() {
      return {
        pending: await db.count("reservations", { status: "pending_agency", expires_at: { $gt: clock() } }),
        cancellationRequests: await db.count("reservations", {
          cancellation_requested_at: { $exists: true, $ne: null },
          status: { $in: ["pending_agency", "confirmed"] },
        }),
        newRequests: await db.count("requests", { status: "new" }),
      };
    },
    async overview() {
      await cleanup();
      const now = clock(),
        today = localDate(now),
        week = localDate(now + 7 * 86400000),
        tomorrow = localDate(now + 86400000);
      const tourName = (id) => tours.find((t) => t.id === id)?.name || id;
      const upcoming = (await departures.list()).filter((d) => d.date >= today && d.date <= week);
      const seatsOf = (d) => d.vehicle.sellableSeats;
      const pending = (await workflow.list({ status: "pending_agency", all: true }))
        .sort((a, b) => a.expires_at - b.expires_at)
        .map((r) => ({
          reference: r.reference,
          name: r.name,
          phone: r.phone,
          tourName: r.tourName || tourName(r.tourId),
          date: r.date,
          seats: r.seats.length || r.pax || 0,
          total: r.total,
          expiresAt: r.expires_at,
        }));
      const soon = upcoming.filter((d) => d.date <= tomorrow),
        bookedSeats = new Map();
      for (const r of await db.find("reservations", {
        departure_id: { $in: soon.map((d) => d.id) },
        status: { $in: ["pending_agency", "confirmed"] },
      }))
        bookedSeats.set(r.departure_id, (bookedSeats.get(r.departure_id) || 0) + (r.seats?.length || 0));
      const cancellationRequests = await db.count("reservations", {
        cancellation_requested_at: { $exists: true, $ne: null },
        status: { $in: ["pending_agency", "confirmed"] },
      });
      return {
        today,
        todayDepartures: upcoming
          .filter((d) => d.date === today)
          .map((d) => ({
            id: d.id,
            tourName: tourName(d.tour_id),
            startTime: d.start_time,
            pickup: d.pickup,
            guideName: d.guide_name || null,
            booked: seatsOf(d) - d.available - (d.closed || 0),
            capacity: seatsOf(d),
            active: Boolean(d.active),
          })),
        // Bugünkü sefersiz işler (özel transfer, kiralık araç, online transfer bacağı).
        todayServices: await workflow.services({ from: today, to: today }),
        // Bugün ve yarın yolcusu olan, rehberi veya plakası atanmamış seferler.
        // Yolcu sayısı gerçek rezervasyonlardan (ödeme ekranındaki geçici tutma sayılmaz);
        // online satışa kapatılmış ama yolcusu olan sefer de kalkacağı için uyarılır.
        staffing: soon
          .map((d) => ({
            id: d.id,
            tourName: tourName(d.tour_id),
            date: d.date,
            startTime: d.start_time,
            booked: bookedSeats.get(d.id) || 0,
            missing: [!d.guide_name && "rehber", !d.vehicle_id && "plaka"].filter(Boolean),
          }))
          .filter((x) => x.booked > 0 && x.missing.length)
          .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime)),
        pending: { count: pending.length, items: pending.slice(0, 8) },
        cancellationRequests,
        newRequests: await db.count("requests", { status: "new" }),
        week: {
          departures: upcoming.length,
          booked: upcoming.reduce((n, d) => n + seatsOf(d) - d.available - (d.closed || 0), 0),
          capacity: upcoming.reduce((n, d) => n + seatsOf(d), 0),
        },
      };
    },
    // Talep takibi: durum ve not geçmişi (kim, ne zaman).
    async updateRequest(id, { status, note }, actor) {
      return tx(async () => {
        const row = await db.one("requests", { _id: id });
        if (!row) throw new AppError(404, "Talep bulunamadı.");
        const notes = Array.isArray(row.notes) ? row.notes : [];
        const set = { updated_at: clock() };
        if (status && status !== row.status) {
          set.status = status;
          notes.push({ at: clock(), by: actor?.name || "Yönetici", text: "Durum: " + statusLabel(row.kind, status) });
        }
        if (note) notes.push({ at: clock(), by: actor?.name || "Yönetici", text: String(note).slice(0, 1000) });
        set.notes = notes.slice(-50);
        await db.update("requests", { _id: id }, set);
        const updated = await db.one("requests", { _id: id });
        return { ...updated, body: fromJson(updated.body, {}) };
      });
    },
    async dashboard() {
      await cleanup();
      return {
        requests: (
          await db.find("requests", {}, { sort: { created_at: -1 }, limit: 200 })
        ).map((r) => ({ ...r, body: fromJson(r.body, {}) })),
        hotels: (await db.find("hotels", {}, { sort: { name: 1 } })).map((h) => ({
          ...h,
          amenities: fromJson(h.amenities, []),
        })),
      };
    },
    async upsertHotel(h) {
      const id = h.id || randomUUID();
      await db.upsert("hotels", id, {
        id,
        name: h.name,
        location: h.location,
        description: h.description,
        amenities: h.amenities,
        image: h.image || null,
        active: h.active ? 1 : 0,
      });
      return {
        id,
      };
    },
    async removeHotel(id) {
      if (!(await db.remove("hotels", { _id: id }))) throw new AppError(404, "Otel bulunamadı.");
      return { ok: true };
    },
    async assignments() {
      return Object.fromEntries(
        (await db.find("review_assignments")).map((r) => [
          r.review_id,
          fromJson(r.tour_ids, []),
        ]),
      );
    },
    async assignReview(reviewId, tourIds) {
      await db.upsert("review_assignments", reviewId, {
        review_id: reviewId,
        tour_ids: tourIds,
      });
    },
    async instagramPosts(includeDrafts = false) {
      return db.find("instagram_posts", includeDrafts ? {} : { active: 1 }, {
        sort: { position: 1, id: 1 },
      });
    },
    async upsertInstagramPost(post) {
      const id = post.id || randomUUID();
      const duplicate = await db.one("instagram_posts", {
        permalink: post.permalink,
        _id: { $ne: id },
      });
      if (duplicate)
        throw new AppError(409, "Bu Instagram videosu zaten eklenmiş.");
      await db.upsert("instagram_posts", id, {
        id,
        title: post.title,
        permalink: post.permalink,
        cover: post.cover,
        position: post.position,
        active: post.active ? 1 : 0,
        videoSrc: post.videoSrc || null,
      });
      return {
        id,
      };
    },
  };
  return api;
}
