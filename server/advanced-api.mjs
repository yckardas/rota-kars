import { z } from "zod";
import { invoiceInfoSchema } from "./invoice-info.mjs";
import { tourIdSchema } from "./tour-id.mjs";
import QRCode from "qrcode";
import { AppError } from "./store.mjs";
import { vehicleModels, fleetVehicles } from "./operations.mjs";
import { tours } from "./catalog.mjs";
import { localDate } from "./departures.mjs";
import { siteBase as configuredBase } from "./seo.mjs";
import { maskDetails, passengerDetail } from "./passenger-id.mjs";
import { pickupAddressSchema } from "./trip-info.mjs";
import { partyChoiceSchema } from "./stay.mjs";
import { customerExtra, extraLine, extrasOf } from "./extras.mjs";
import { discountInputSchema } from "./discounts.mjs";
import { ticketPdfFile, ticketQrPng } from "./mail-template.mjs";
export const siteBase = (q, env) => configuredBase(env, q);
// Bilet sayfasından indirilen PDF'in verisi (workflow.ticket çıktısından): yalnız bilet
// sayfasındaki bilgiler. Özel işte ayrıntı satırları (not yok), turda tutarsız ek hizmet
// satırları; ad, iletişim ve tutar girmez.
export const publicTicketPdf = (info) => ({
  tour: info.tourName,
  date: info.date,
  time: info.startTime,
  pickup: info.pickup,
  seats: info.seats,
  reference: info.reference,
  kind: info.kind,
  transfer: info.transferLines?.join("\n") || null,
  ...(info.kind === "custom" ? { customLines: info.customLines || [] } : {}),
  ...(info.extra_lines?.length ? { extras: info.extra_lines } : {}),
  status: info.valid ? "confirmed" : "pending",
});
// customer: true → müşteriye dönen yanıt; tahsilat satırları (personel adı, dekont
// notu, iç referans) ve kaydı açan yöneticinin kimliği çıkarılır. Toplamlar kalır.
export async function receipt(reservation, q, env, { customer = false } = {}) {
  const ticketUrl = siteBase(q, env) + "/bilet/" + reservation.ticket_token;
  // pay_token: acentenin ödeme bağlantısının belirteci; yalnız panelde kullanılır.
  // eslint-disable-next-line no-unused-vars
  const { ledger, created_by, pay_token, ...safe } = reservation;
  // Özel işte notes acentenin iç notudur; müşteriye yalnız customer_note görünür.
  if (customer && reservation.kind === "custom") {
    delete safe.notes;
    // Dış transfer (kime, kaça verildi, ödendi mi) ve ekip bildirimi iç bilgidir.
    if (safe.custom_job) {
      // eslint-disable-next-line no-unused-vars
      const { externalCost, externalCompany, externalPaid, reminderDays, ...job } = safe.custom_job;
      safe.custom_job = job;
    }
  }
  // Manuel indirimin açıklaması ve yapan yönetici iç bilgidir; müşteriye yalnız toplam tutar gider.
  if (customer) delete safe.manual_discounts;
  // İptal nedeni ve açıklaması acentenin iç notudur.
  if (customer) delete safe.cancellation;
  // Fatura bilgisinden müşteriye yalnız tür ve unvan gider (vergi no, adres gitmez).
  if (customer && safe.invoice_info)
    safe.invoice_info =
      safe.invoice_info.type === "company"
        ? { type: "company", title: safe.invoice_info.title }
        : { type: "individual" };
  // Ek hizmetler: müşteriye kimin eklediği gitmez; satır metni sunucudan (iade edilmez ibaresi tek yerde).
  const extras = extrasOf(reservation);
  if (customer && extras.length) safe.extras = extras.map(customerExtra);
  return {
    ...(customer ? safe : reservation),
    ...(extras.length
      ? {
          extra_lines: extras.map((e) => extraLine(e)),
          extra_lines_en: extras.map((e) => extraLine(e, "en")),
        }
      : {}),
    // Müşteriye dönen belgede kimlik numaraları maskelenir.
    passenger_details: maskDetails(reservation.passenger_details),
    ticketUrl,
    // Kart mürekkebiyle (lacivert) beyaz zemine, 4 modül sessiz bölgeyle ve tam
    // sayı ölçekle basılır: ekranda, baskıda ve paneldeki okuyucuda net okunur.
    qrDataUrl: await QRCode.toDataURL(ticketUrl, {
      errorCorrectionLevel: "M",
      margin: 4,
      scale: 8,
      color: { dark: "#1a2846", light: "#ffffff" },
    }),
  };
}
export function attachAdvancedApi(
  app,
  {
    store,
    env,
    route,
    requireAdmin,
    requireMember,
    schemas: { ymd, clean, email, phone },
  },
) {
  const token = z.string().regex(/^[a-f0-9]{64}$/),
    tourId = tourIdSchema;
  app.post(
    "/api/auth/verification/request",
    requireMember,
    route(async (q, r) =>
      r.json(
        await store.accountSecurity.requestVerification(
          q.member,
          siteBase(q, env),
        ),
      ),
    ),
  );
  app.post(
    "/api/auth/verify",
    route(async (q, r) => {
      const input = z.object({ token }).parse(q.body);
      r.json(await store.accountSecurity.verify(input.token));
    }),
  );
  app.post(
    "/api/auth/forgot-password",
    route(async (q, r) => {
      const input = z.object({ email }).parse(q.body);
      r.json(
        await store.accountSecurity.requestReset(input.email, siteBase(q, env)),
      );
    }),
  );
  app.post(
    "/api/auth/reset-password",
    route(async (q, r) => {
      const input = z
        .object({ token, password: z.string().min(10).max(128) })
        .parse(q.body);
      r.json(await store.accountSecurity.reset(input.token, input.password));
    }),
  );
  app.post(
    "/api/member/profile",
    requireMember,
    route(async (q, r) => {
      const input = z
        .object({
          name: clean,
          phone: z.union([phone, z.literal("")]).default(""),
        })
        .parse(q.body);
      r.json({
        member: await store.accountSecurity.profile(q.member.id, input),
      });
    }),
  );
  app.get(
    "/api/campaigns",
    route(async (_q, r) => r.json(await store.campaigns.get())),
  );
  app.post(
    "/api/admin/campaigns",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          active: z.boolean(),
          // Yüzde: 1–50; tutar: kuruş, 10–1.000 TL; ağırlık: kazanma payı.
          sectors: z
            .array(
              z.discriminatedUnion("kind", [
                z.object({ kind: z.literal("percent"), value: z.number().int().min(1).max(50), weight: z.number().int().min(1).max(1000) }),
                z.object({ kind: z.literal("amount"), value: z.number().int().min(1000).max(100000), weight: z.number().int().min(1).max(1000) }),
              ]),
            )
            .min(4)
            .max(8),
          amountMinTotal: z.number().int().min(0).max(100000000),
          validDays: z.number().int().min(1).max(365),
          minTotal: z.number().int().min(0).max(100000000),
          tourIds: z.array(tourId).max(100),
          referralTrigger: z.enum(["paid", "completed"]),
          requireVerified: z.boolean(),
        })
        .parse(q.body);
      r.json(await store.campaigns.save(input));
    }),
  );
  app.get(
    "/api/admin/departures",
    requireAdmin,
    route(async (q, r) => {
      const filters = z
        .object({ date: ymd.optional(), tourId: tourId.optional() })
        .parse(q.query);
      r.json(await store.departures.list(filters));
    }),
  );
  app.post(
    "/api/admin/departures/:id/vehicles",
    requireAdmin,
    route(async (q, r) =>
      r.status(201).json(await store.departures.addVehicle(z.string().min(1).max(100).parse(q.params.id))),
    ),
  );
  app.post(
    "/api/admin/departures/:id/closed-seats",
    requireAdmin,
    route(async (q, r) => {
      const { seats } = z
        .object({ seats: z.array(z.number().int()).max(53) })
        .parse(q.body);
      r.json(await store.departures.setClosedSeats(z.string().min(1).max(100).parse(q.params.id), seats));
    }),
  );
  app.delete(
    "/api/admin/departures/:id",
    requireAdmin,
    route(async (q, r) => r.json(await store.departures.remove(z.string().min(1).max(100).parse(q.params.id)))),
  );
  // Toplu sefer: tarih aralığında seçilen hafta günlerine aynı plan. Aynı tur, gün ve
  // saatte zaten sefer varsa atlanır. En fazla 186 gün ve 200 sefer.
  app.post(
    "/api/admin/departures/bulk",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          tourId,
          from: ymd,
          to: ymd,
          weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
          startTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
          // null: tur fiyatını izler; sayı: bu sefere özel fiyat.
          price: z.number().int().min(1).max(100000000).nullable().default(null),
          pickup: clean,
          guideName: z.string().trim().max(100).default(""),
          guidePhone: z.union([phone, z.literal("")]).default(""),
          vehicleModel: z.enum(vehicleModels.map((m) => m.id)),
          passengerSeats: z.number().int().min(4).max(54),
          vehicleId: z
            .enum(["", ...fleetVehicles.map((v) => v.id)])
            .default(""),
          active: z.boolean(),
        })
        .parse(q.body);
      const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
      const start = day(input.from),
        end = day(input.to);
      if (end < start) throw new AppError(400, "Bitiş tarihi başlangıçtan önce olamaz.");
      if (end - start > 186 * 86400000) throw new AppError(400, "En fazla 6 aylık aralık seçin.");
      if (input.from < localDate(store.clock())) throw new AppError(400, "Geçmiş tarihe sefer açılamaz.");
      const dates = [];
      for (let t = start; t <= end; t += 86400000)
        if (input.weekdays.includes(new Date(t).getUTCDay())) dates.push(new Date(t).toISOString().slice(0, 10));
      if (!dates.length) throw new AppError(400, "Seçilen aralıkta bu günlere denk gelen tarih yok.");
      if (dates.length > 200) throw new AppError(400, "Tek seferde en fazla 200 sefer açılabilir.");
      const { from, to, weekdays, ...plan } = input;
      const result = await store.db.transaction(async () => {
        const existing = new Set(
          (await store.departures.list({ tourId: input.tourId }))
            .filter((d) => d.start_time === input.startTime)
            .map((d) => d.date),
        );
        const created = [];
        for (const date of dates)
          if (!existing.has(date)) created.push((await store.departures.save({ ...plan, date })).date);
        return { created: created.length, skipped: dates.length - created.length, dates: created };
      });
      r.status(201).json(result);
    }),
  );
  app.post(
    "/api/admin/departures",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          id: z.string().min(1).max(100).optional(),
          tourId,
          date: ymd,
          startTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
          // null: tur fiyatını izler; sayı: bu sefere özel fiyat.
          price: z.number().int().min(1).max(100000000).nullable().default(null),
          pickup: clean,
          guideName: z.string().trim().max(100).default(""),
          guidePhone: z.union([phone, z.literal("")]).default(""),
          vehicleModel: z.enum(vehicleModels.map((m) => m.id)),
          passengerSeats: z.number().int().min(4).max(54),
          vehicleId: z
            .enum(["", ...fleetVehicles.map((v) => v.id)])
            .default(""),
          active: z.boolean(),
          // null: turun satış moduna uyar; gönderilmezse mevcut değer kalır.
          salesMode: z.enum(["demand", "online"]).nullable().optional(),
        })
        .parse(q.body);
      const d = await store.db.transaction(async () => {
        const before = input.id
          ? await store.departures.get(input.id, {
              allowClosed: true,
              allowPast: true,
            })
          : null;
        const d = await store.departures.save(input);
        const pickupChanged = before && before.pickup !== d.pickup,
          guideChanged = before && (before.guide_name !== d.guide_name || before.guide_phone !== d.guide_phone);
        if (pickupChanged || guideChanged) {
          // Buluşma noktası gruptaki bütün araçlarda ortaktır: değişince her aracın yolcusuna
          // haber gider. Rehber araca özeldir; yalnız bu aracın yolcularına.
          const vehicles = new Map(
            (await store.departures.list({ tourId: d.tour_id, date: d.date }))
              .filter((x) => x.group_id === d.group_id && (pickupChanged || x.id === d.id))
              .map((x) => [x.id, x]),
          );
          for (const booking of await store.workflow.list({
            date: d.date,
            all: true,
          })) {
            if (
              !vehicles.has(booking.departure_id) ||
              !["pending_agency", "confirmed"].includes(booking.status)
            )
              continue;
            const v = vehicles.get(booking.departure_id);
            await store.notifications.enqueue({
              email: booking.email,
              subject: "Rota Kars · Buluşma bilgileriniz güncellendi",
              body: `${booking.reference} · ${d.date} ${d.start_time}\nBuluşma: ${d.pickup}\nRehber: ${v.guide_name || "Acente tarafından paylaşılacak"} ${v.guide_phone}`,
              kind: "pickup_updated",
              dedupeKey:
                "pickup:" + booking.reference + ":" + crypto.randomUUID(),
            });
          }
        }
        return d;
      });
      r.json(d);
    }),
  );
  app.get(
    "/api/admin/reservations",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          date: ymd.optional(),
          from: ymd.optional(),
          to: ymd.optional(),
          status: z.enum(["pending_agency", "confirmed", "cancelled", "expired", "completed", "no_show"]).optional(),
          q: z.string().max(80).optional(),
          flag: z
            .enum([
              "cancel_request",
              "balance",
              "transfer",
              "custom",
              "invoice",
            ])
            .optional(),
        })
        .refine((x) => !x.from || !x.to || x.from <= x.to, { message: "Başlangıç tarihi bitişten sonra olamaz." })
        .parse(q.query);
      await store.cleanup();
      // "Fatura sorunlu": diğer filtrelere uyan bütün kayıtlar (liste sınırı olmadan) taranır,
      // geçerli NES ortamında faturası sorunlu olanlar kalır (bkz. invoicing.problemIds).
      if (input.flag === "invoice") {
        const all = { ...input, flag: undefined, all: true },
          list = await store.workflow.list(all),
          ids = await store.invoicing.problemIds(list);
        return r.json(list.filter((x) => ids.has(x.id)));
      }
      r.json(await store.workflow.list(input));
    }),
  );
  app.get(
    "/api/admin/departures/:id/seats",
    requireAdmin,
    route(async (q, r) => r.json(await store.availability(q.params.id, { agent: true }))),
  );
  // Telefon/WhatsApp ile gelen müşteri için panelden rezervasyon.
  app.post(
    "/api/admin/reservations",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          departureId: z.string().min(1).max(100),
          seats: z.array(z.number().int().min(1).max(60)).min(1).max(53),
          name: clean,
          phone,
          email: z.union([z.literal(""), email]).optional(),
          passengers: z.array(clean).min(1).max(53),
          // Kimlik (U-ETDS için) isteğe bağlı: telefonda alınamayan yolcu null kalır,
          // rezervasyon kartından sefere kadar tamamlanır.
          passengerDetails: z.array(passengerDetail.nullable()).max(53).optional(),
          paymentMode: z.enum(["deposit", "full", "on_tour"]),
          notes: z.string().trim().max(500).optional(),
          payment: z
            .object({
              amount: z.number().int().min(1).max(100000000),
              method: z.enum(["cash", "bank_transfer", "pos"]),
              note: z.string().trim().max(200).optional(),
              externalReference: z.string().trim().max(200).optional(),
            })
            .optional(),
          confirm: z.boolean().default(false),
          // Acente, kapora altı tahsilatta uyarıyı onaylayıp yine de onaylar.
          belowDeposit: z.boolean().default(false),
          // Konaklamalı turda oda dağılımı / çocuk sayısı (bkz. stay.mjs).
          party: partyChoiceSchema.optional(),
          // Manuel indirim: açıklama zorunlu (bkz. server/discounts.mjs).
          discount: discountInputSchema().optional(),
          // Şirket faturası bilgisi (yoksa bireysel).
          invoiceInfo: invoiceInfoSchema().optional(),
        })
        .parse(q.body);
      if (q.adminCtx?.bootstrap)
        throw new AppError(403, "Rezervasyon eklemek için kendi yönetici hesabınızla giriş yapın.");
      const created = await store.adminReserve(input, q.admin);
      r.status(201).json(await receipt(created, q, env));
    }),
  );
  app.post(
    "/api/admin/reservations/:reference/confirm",
    requireAdmin,
    route(async (q, r) => {
      const { belowDeposit } = z.object({ belowDeposit: z.boolean().default(false) }).parse(q.body || {});
      r.json(await receipt(await store.workflow.confirm(q.params.reference, { belowDeposit }), q, env));
    }),
  );
  for (const [action, method] of [
    // İptal (isteğe bağlı iadeyle) app.mjs'de: karta iade ödeme modülünü kullanır.
    ["complete", "complete"],
    ["no-show", "noShow"],
  ])
    app.post(
      "/api/admin/reservations/:reference/" + action,
      requireAdmin,
      route(async (q, r) =>
        r.json(
          await receipt(
            await store.workflow[method](q.params.reference),
            q,
            env,
          ),
        ),
      ),
    );
  app.post(
    "/api/admin/reservations/:reference/move",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          departureId: z.string().min(1).max(100),
          seats: z.array(z.number().int().min(1).max(53)).min(1).max(53),
        })
        .parse(q.body);
      r.json(
        await receipt(
          await store.workflow.move(q.params.reference, input),
          q,
          env,
        ),
      );
    }),
  );
  app.post(
    "/api/admin/reservations/:reference/passengers",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          names: z.array(clean).min(1).max(53),
          details: z.array(passengerDetail.nullable()).max(53).optional(),
        })
        .parse(q.body);
      r.json(await store.workflow.passengers(q.params.reference, input.names, input.details));
    }),
  );
  // Müşteri alınış yerini sonradan iletirse (WhatsApp/telefon) operasyon panelden yazar.
  app.post(
    "/api/admin/reservations/:reference/pickup",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({ pickupAddress: pickupAddressSchema })
        .parse(q.body);
      r.json(
        await receipt(
          await store.workflow.setPickup(
            q.params.reference,
            input.pickupAddress,
          ),
          q,
          env,
        ),
      );
    }),
  );
  for (const [path, kind] of [
    ["payments", "payment"],
    ["refunds", "refund"],
  ])
    app.post(
      "/api/admin/reservations/:reference/" + path,
      requireAdmin,
      route(async (q, r) => {
        const input = z
          .object({
            amount: z.number().int().min(1).max(100000000),
            method: z.enum(["cash", "bank_transfer", "pos"]),
            // Dekont / makbuz alanı serbest not: boş, kısa ya da tekrar eden olabilir.
            // externalReference eski istemciler için aynı alanın eski adıdır.
            note: z.string().trim().max(200).optional(),
            externalReference: z.string().trim().max(200).optional(),
            recordedExternally: z.literal(true),
            // Form açılınca üretilen kimlik: bağlantı kopup "Kaydet"e yeniden basılırsa
            // aynı işlem ikinci kez yazılmaz (iç referans PANEL-<requestId> olur).
            requestId: z.string().uuid().optional(),
          })
          .parse(q.body);
        r.json(
          await store.workflow.payment(q.params.reference, {
            amount: input.amount,
            method: input.method,
            externalReference: input.requestId ? "PANEL-" + input.requestId : undefined,
            note: input.note ?? input.externalReference ?? "",
            kind,
            by: q.admin,
          }),
        );
      }),
    );
  app.get(
    "/api/admin/reservations/:reference/audit",
    requireAdmin,
    route(async (q, r) =>
      r.json(await store.workflow.audit(q.params.reference)),
    ),
  );
  app.get(
    "/api/tickets/:token",
    route(async (q, r) => r.json(await store.workflow.ticket(q.params.token))),
  );
  // Bilet sayfasından indirme: QR görseli ve PDF bilet. Belirteci bilen (QR'ı gören)
  // zaten bilet sayfasını açabildiği için yalnız oradaki bilgiler girer; ad, iletişim
  // ve tutar gibi kişisel veriler bu dosyalarda yoktur.
  const ticketFiles = async (q) => {
    const info = await store.workflow.ticket(q.params.token);
    return { info, url: siteBase(q, env) + "/bilet/" + q.params.token };
  };
  app.get(
    "/api/tickets/:token/qr.png",
    route(async (q, r) => {
      const { info, url } = await ticketFiles(q);
      r.set("Cache-Control", "private, no-store");
      r.attachment(`Bilet-QR-${info.reference}.png`);
      r.type("png").send(await ticketQrPng(url));
    }),
  );
  app.get(
    "/api/tickets/:token/pdf",
    route(async (q, r) => {
      const { info, url } = await ticketFiles(q);
      const pdf = await ticketPdfFile(
        publicTicketPdf(info),
        info.valid ? await ticketQrPng(url) : null,
      );
      r.set("Cache-Control", "private, no-store");
      r.attachment(`Bilet-${info.reference}.pdf`);
      r.type("pdf").send(pdf);
    }),
  );
  app.get(
    "/api/admin/tickets/:token",
    requireAdmin,
    route(async (q, r) => r.json(await store.workflow.ticketDetail(q.params.token))),
  );
  app.post(
    "/api/admin/tickets/:token/check-in",
    requireAdmin,
    route(async (q, r) => {
      // Okutma ekranı biletteki koltukları gönderir; gövde yoksa tüm koltuklar biner.
      const { seats } = z
        .object({ seats: z.array(z.number().int().min(1).max(99)).max(99).optional() })
        .parse(q.body || {});
      await store.workflow.checkIn(q.params.token, seats);
      r.json(await store.workflow.ticketDetail(q.params.token));
    }),
  );
  app.get("/api/admin/session", requireAdmin, (q, r) =>
    r.json({ ok: true, user: q.admin, bootstrap: q.adminCtx?.bootstrap || false }),
  );
  app.get(
    "/api/admin/reports",
    requireAdmin,
    route(async (q, r) => {
      const date = ymd.parse(q.query.date),
        rep = await store.workflow.report(date);
      // Rehber sefer ve biniş bilgisini görür; kasa rakamları (tahsilat, iade) ona gitmez.
      if (q.admin?.role === "guide") {
        delete rep.netCollected;
        delete rep.refunded;
        for (const x of rep.services) delete x.balanceDue;
      }
      r.json(rep);
    }),
  );
  // Sefer planı: seferi olmayan işler (panelden özel iş, online transfer); en fazla iki yıllık aralık.
  app.get(
    "/api/admin/services",
    requireAdmin,
    route(async (q, r) => {
      const { from, to } = z.object({ from: ymd, to: ymd }).parse(q.query);
      const days = (Date.parse(to) - Date.parse(from)) / 86400000;
      if (days < 0) throw new AppError(400, "Bitiş, başlangıçtan önce olamaz.");
      if (days > 731) throw new AppError(400, "En fazla iki yıllık aralık seçilebilir.");
      r.json(await store.workflow.services({ from, to }));
    }),
  );
  // İptal raporu: iptal edilen kayıtlar, nedenleri ve tutarları.
  app.get(
    "/api/admin/cancellations",
    requireAdmin,
    route(async (_q, r) => r.json(await store.workflow.cancellations())),
  );
  // Dış transfere verilen işler (kime, ne kadar, ödendi mi).
  app.get(
    "/api/admin/external-jobs",
    requireAdmin,
    route(async (_q, r) => r.json(await store.workflow.externalJobs())),
  );
  // Online transferin ekip bildirimi (işten kaç gün önce; özel işte süre işin kendisindedir).
  app.get(
    "/api/admin/service-reminders",
    requireAdmin,
    route(async (_q, r) => r.json(await store.serviceReminders.settings())),
  );
  app.post(
    "/api/admin/service-reminders",
    requireAdmin,
    route(async (q, r) => r.json(await store.serviceReminders.saveSettings(q.body || {}))),
  );
  const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Ay YYYY-AA biçiminde olmalı.");
  app.get(
    "/api/admin/reports/month",
    requireAdmin,
    route(async (q, r) => r.json(await store.workflow.monthReport(month.parse(q.query.month)))),
  );
  // Finans paneli: dönem (gün/hafta/ay/aralık) raporu; en fazla bir yıllık aralık.
  const DATE_MSG = "Başlangıç ve bitiş tarihini YYYY-AA-GG biçiminde seçin.";
  // Özel kural: eksik ya da bozuk tarihte genel "Bilgileri kontrol edin" yerine bu mesaj görünür.
  const dateParam = z
    .unknown()
    .refine((v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v), DATE_MSG)
    .pipe(ymd);
  app.get(
    "/api/admin/finance",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({
          from: dateParam,
          to: dateParam,
          bucket: z.enum(["day", "week"]).default("day"),
        })
        .refine((x) => x.from <= x.to, { message: "Başlangıç tarihi bitişten sonra olamaz." })
        // En fazla 366 gün (iki uç dahil).
        .refine((x) => Date.parse(x.to) - Date.parse(x.from) <= 365 * 86400000, { message: "En fazla bir yıllık aralık seçin." })
        .parse(q.query);
      r.json(await store.workflow.financeReport(input));
    }),
  );
  // Excel'in doğrudan açtığı CSV: noktalı virgül ayraç, UTF-8 BOM, formül enjeksiyonu engelli.
  app.get(
    "/api/admin/reports/month.csv",
    requireAdmin,
    route(async (q, r) => {
      const m = month.parse(q.query.month),
        rep = await store.workflow.monthReport(m);
      const cell = (v) => {
        let s = String(v ?? "");
        if (/^[\s]*[=+\-@\t\r]/.test(s)) s = "'" + s;
        return '"' + s.replaceAll('"', '""') + '"';
      };
      const tl = (k) => (k / 100).toFixed(2).replace(".", ",");
      const STATUS = { pending_agency: "Onay bekliyor", confirmed: "Onaylı", completed: "Tamamlandı", cancelled: "İptal", expired: "Süresi doldu", no_show: "Gelmedi" };
      const rows = [
        ["Rota Kars aylık rapor", m],
        [],
        ["Tur", "Sefer", "Kapasite", "Yolcu", "Doluluk %", "Rezervasyon", "Ciro (TL)", "Tahsil edilen (TL)"],
        ...rep.byTour.map((x) => [x.tourName, x.departures, x.capacity, x.guests, x.occupancy, x.reservations, tl(x.revenue), tl(x.collected)]),
        ["TOPLAM", rep.totals.departures, rep.totals.capacity, rep.totals.guests, rep.totals.capacity ? Math.round((rep.totals.guests / rep.totals.capacity) * 100) : 0, rep.totals.reservations, tl(rep.totals.revenue), ""],
        [],
        ["Ay içi tahsilat (işlem tarihine göre)"],
        ["Tahsilat", tl(rep.cash.payments)],
        ["İade", tl(rep.cash.refunds)],
        ["Net", tl(rep.cash.net)],
        ["Nakit (net)", tl(rep.cash.cash)],
        ["Havale/EFT (net)", tl(rep.cash.bankTransfer)],
        ["Kredi kartı POS (net)", tl(rep.cash.pos)],
        ["Online kart, Vakıfbank (net)", tl(rep.cash.card)],
        [],
        ["Referans", "Tarih", "Saat", "Tur", "Müşteri", "Telefon", "Kişi", "Durum", "Kaynak", "Tutar (TL)", "Ödenen (TL)"],
        ...rep.reservations.map((x) => [x.reference, x.date, x.time, x.tourName, x.name, x.phone, x.seats, STATUS[x.status] || x.status, x.source === "agency" ? "Panel" : "Site", tl(x.total), tl(x.paid)]),
      ];
      r.set({
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="rota-kars-rapor-${m}.csv"`,
      }).send("\ufeff" + rows.map((row) => row.map(cell).join(";")).join("\r\n"));
    }),
  );
  app.get(
    "/api/admin/departures/:id/passengers",
    requireAdmin,
    route(async (q, r) => {
      const list = await store.workflow.passengerList(q.params.id);
      // Rehber binişte kimliği eşleştirmek için yalnız son 4 haneyi görür.
      if (q.admin?.role === "guide")
        for (const b of list.bookings)
          b.passengerDetails = b.passengerDetails.map((p) =>
            p ? { ...p, idNumber: p.idNumber ? "•••" + p.idNumber.slice(-4) : "" } : null,
          );
      r.json(list);
    }),
  );
  // U-ETDS bildirimi (sahip ve operasyon).
  const crewSchema = z
    .object({
      name: clean,
      nationality: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/),
      idNumber: z.string().trim().min(5).max(20),
      gender: z.enum(["K", "E"]),
      phone: z.union([phone, z.literal("")]).default(""),
    })
    .nullable()
    .optional();
  app.get(
    "/api/admin/departures/:id/uetds",
    requireAdmin,
    route(async (q, r) => r.json(await store.uetds.status(q.params.id))),
  );
  app.post(
    "/api/admin/departures/:id/uetds/crew",
    requireAdmin,
    route(async (q, r) => {
      const input = z
        .object({ driver: crewSchema, guide: crewSchema })
        .parse(q.body);
      r.json(await store.uetds.saveCrew(q.params.id, input));
    }),
  );
  app.post(
    "/api/admin/departures/:id/uetds/report",
    requireAdmin,
    route(async (q, r) => r.json(await store.uetds.report(q.params.id))),
  );
  app.get(
    "/api/admin/departures/:id/uetds/pdf",
    requireAdmin,
    route(async (q, r) => {
      const pdf = await store.uetds.pdf(q.params.id);
      r.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="uetds-sefer.pdf"',
      }).send(pdf);
    }),
  );
  // Excel (.xlsx) yolcu listeleri: tek sefer ya da tarih aralığındaki bütün seferler
  // (varsayılan bugün ve sonrası). Kişisel veri içerir; denetim kaydına "export" yazılır.
  const sendXlsx = (r, { filename, buffer }) =>
    r
      .set({
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      })
      .send(buffer);
  // Yolcu listeleri paneli: aralıktaki seferler (varsayılan bugün ve sonrası) ya da
  // seçilen seferler; iki Excel şablonu (uetds, operasyon).
  const listQuery = (query) =>
    z
      .object({
        from: dateParam.optional(),
        to: dateParam.optional(),
        tourId: z.string().trim().max(80).optional(),
        ids: z
          .string()
          .max(4000)
          .transform((s) => [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))])
          .pipe(z.array(z.string().max(120)).max(200))
          .optional(),
        template: z.enum(["uetds", "operasyon"]).default("operasyon"),
      })
      .refine((x) => !x.from || !x.to || x.from <= x.to, { message: "Başlangıç tarihi bitişten sonra olamaz." })
      .parse(Object.fromEntries(Object.entries(query).filter(([, v]) => v !== "")));
  app.get(
    "/api/admin/passenger-lists",
    requireAdmin,
    route(async (q, r) => {
      const { template: _t, ...input } = listQuery(q.query);
      r.json(await store.workflow.passengerLists(input));
    }),
  );
  app.get(
    "/api/admin/passengers.xlsx",
    requireAdmin,
    route(async (q, r) => sendXlsx(r, await store.workflow.passengerWorkbook(listQuery(q.query)))),
  );
  app.get(
    "/api/admin/departures/:id/passengers.xlsx",
    requireAdmin,
    route(async (q, r) =>
      sendXlsx(
        r,
        await store.workflow.passengerWorkbook({
          departureId: q.params.id,
          template: z.enum(["uetds", "operasyon"]).default("operasyon").parse(q.query.template || undefined),
        }),
      ),
    ),
  );
  app.get(
    "/api/admin/departures/:id/passengers.csv",
    requireAdmin,
    route(async (q, r) => {
      const text = await store.workflow.manifest(q.params.id);
      r.set({
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition":
          'attachment; filename="rota-kars-yolcu-listesi.csv"',
      }).send(text);
    }),
  );
  app.get(
    "/api/admin/notifications",
    requireAdmin,
    route(async (_q, r) => r.json(await store.notifications.list())),
  );
  app.post(
    "/api/admin/notifications/:id/retry",
    requireAdmin,
    route(async (q, r) => {
      await store.notifications.retry(z.string().uuid().parse(q.params.id));
      r.json({ ok: true });
    }),
  );
  app.post(
    "/api/admin/notifications/:id/cancel",
    requireAdmin,
    route(async (q, r) => {
      await store.notifications.cancel(z.string().uuid().parse(q.params.id));
      r.json({ ok: true });
    }),
  );
  app.post(
    "/api/admin/notifications/process",
    requireAdmin,
    route(async (_q, r) => {
      await store.workflow.reminders();
      r.json(await store.notifications.processBatch());
    }),
  );
}
