// Panelden açılan özel iş: turdan bağımsız, serbest alanlı ve serbest fiyatlı kayıt (özel
// transfer, kiralık araç, diğer). Müşteri sitede özel iş açamaz; acente telefonda / WhatsApp'ta
// konuştuğu işi panelden yazar, ödeme bağlantısını gönderir.
//
// Kayıt, online transfer gibi "reservations" koleksiyonuna seferi ve koltuğu olmadan yazılır
// (kind: "custom", departure_id: null, seats: []); tahsilat, onay, iptal, iade, bilet ve panel
// akışları aynen kullanılır. Koltuk tutmadığı için 24 saatlik ön rezervasyon süresine girmez:
// onaylanmamış ve ödenmemiş iş, hizmetin başlangıç anında düşer (expires_at = başlangıç).
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { invoiceInfoSchema, sealInvoiceInfo } from "./invoice-info.mjs";
import { AppError } from "./store.mjs";
import { depositFor } from "./payments.mjs";
import { assertNonNegative, manualDiscountOf } from "./discounts.mjs";

export const CUSTOM_JOB_TYPES = {
  private_transfer: "Özel transfer",
  vehicle_rental: "Kiralık araç",
  other: "Diğer",
};
export const CUSTOM_JOB_TYPES_EN = {
  private_transfer: "Private transfer",
  vehicle_rental: "Vehicle rental",
  other: "Other",
};

// Ekip hatırlatması (server/service-reminders.mjs): işten kaç gün önce yönetim uygulamasına
// bildirim gider; 0 = bildirim yok.
export const DEFAULT_REMINDER_DAYS = 3;
// Dış transfer listesine giren durumlar (Finans'taki kapsamla aynı: iptal ve süresi dolmuş yok).
export const EXTERNAL_STATUSES = ["pending_agency", "confirmed", "completed", "no_show"];
export const REMINDER_DAY_OPTIONS = [0, 1, 2, 3, 4, 5, 7, 10, 14];
export const reminderDaysSchema = () =>
  z
    .number()
    .int()
    .refine((n) => REMINDER_DAY_OPTIONS.includes(n), "Geçerli bir bildirim zamanı seçin.");

// Seferi olmayan kayıt (online transfer ya da özel iş): tarih, saat ve alınış kaydın kendisinde.
export const isService = (r) => r?.kind === "transfer" || r?.kind === "custom";

// Şemalar ilk kullanımda kurulur (store.mjs ile döngüsel içe aktarım; bkz. transfer-booking.mjs).
const lazy = (build) => {
  let value;
  return () => (value ??= build());
};
const ymd = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Geçerli bir tarih seçin.")
  .refine((s) => {
    const d = new Date(s + "T12:00:00Z");
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "Geçerli bir tarih seçin.");
const hm = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Geçerli bir saat seçin.");
// Panel formu boş bırakılan bitiş alanını "" gönderebilir: bitiş yok sayılır.
const optional = (schema) => z.union([z.literal(""), schema]).optional();
const startOf = (x) => Date.parse(`${x.startDate}T${x.startTime}:00+03:00`);
// Bitiş saati yoksa günün sonu; bitiş tarihi yoksa başlangıç günü.
const endOf = (x) =>
  x.endDate || x.endTime
    ? Date.parse(`${x.endDate || x.startDate}T${x.endTime || "23:59"}:00+03:00`)
    : null;

// Düzenlemede de aynı alanlar istenir (panel formu kaydı bütün olarak gönderir).
const fields = lazy(() =>
  z.object({
    type: z.enum(Object.keys(CUSTOM_JOB_TYPES)),
    title: z.string().trim().min(3).max(160),
    startDate: ymd,
    startTime: hm,
    endDate: optional(ymd),
    endTime: optional(hm),
    pickup: z.string().trim().min(2).max(200),
    destination: z.string().trim().max(200).optional(),
    pax: z.number().int().min(1).max(60),
    vehicle: z.string().trim().max(120).optional(),
    amount: z.number().int().min(1).max(100000000),
    paymentMode: z.enum(["on_tour", "deposit", "full"]),
    name: z.string().trim().min(2).max(100),
    phone: z
      .string()
      .trim()
      .min(10)
      .max(24)
      .regex(/^[+\d\s()-]+$/),
    email: z
      .union([z.literal(""), z.string().trim().email().max(254)])
      .optional(),
    // Acentenin iç notu ve müşteriye (bilet, e-posta) görünen not.
    notes: z.string().trim().max(500).optional(),
    customerNote: z.string().trim().max(500).optional(),
    lang: z.enum(["tr", "en"]).optional(),
    // Ekip bildirimi: işten kaç gün önce (gönderilmezse açarken 3, düzenlemede kayıttaki).
    reminderDays: reminderDaysSchema().optional(),
    // Dış transfer: işi başka firmaya / şoföre verince ona ödenen tutar (kuruş; 0 = yok).
    // Müşterinin toplamı değişmez; Finans'ta ciro toplam − bu tutardır. Gönderilmezse açarken
    // 0, düzenlemede kayıttaki.
    externalCost: z.number().int().min(0).max(100000000).optional(),
    // İşin verildiği firma / şoför (iç bilgi). Gönderilmezse düzenlemede kayıttaki korunur.
    externalCompany: z.string().trim().max(120).transform((x) => x.replace(/\s+/g, " ")).optional(),
    // Şirket faturası bilgisi; düzenlemede gönderilmezse kayıttaki korunur.
    invoiceInfo: invoiceInfoSchema().optional(),
  }),
);
// Dış transfere verilen tutar işin fiyatını aşamaz (yazım hatası).
const externalWithinAmount = (x, ctx) => {
  if ((x.externalCost || 0) > x.amount)
    ctx.addIssue({
      code: "custom",
      path: ["externalCost"],
      message: "Dış transfere verilen tutar işin fiyatını aşamaz.",
    });
};
// Kayıtta dış transfere verilen tutar (kuruş); özel iş dışında 0.
export const externalCostOf = (r) =>
  r?.kind === "custom" ? Math.max(0, Number(r.custom_job?.externalCost) || 0) : 0;
// Dış firmaya ödenen ve ödenecek. Ödeme işareti o anki tutarla saklanır: tutar sonradan artarsa
// yalnız fark "ödenecek"e döner.
export const externalPaidOf = (r) =>
  Math.min(externalCostOf(r), Math.max(0, Number(r?.custom_job?.externalPaid?.amount) || 0));
export const externalDueOf = (r) => externalCostOf(r) - externalPaidOf(r);
// Dış transfer alanları: tutar 0 ise firma ve ödeme işareti de silinir.
const externalFields = (input, previous) => {
  const old = previous?.custom_job || {},
    externalCost = input.externalCost ?? old.externalCost ?? 0;
  return {
    externalCost,
    externalCompany: externalCost ? (input.externalCompany ?? old.externalCompany ?? "") : "",
    externalPaid: externalCost ? (old.externalPaid ?? null) : null,
  };
};
const endAfterStart = (x, ctx) => {
  const start = startOf(x),
    end = endOf(x);
  if (end !== null && Number.isFinite(start) && Number.isFinite(end))
    if (end <= start)
      ctx.addIssue({
        code: "custom",
        path: [x.endDate ? "endDate" : "endTime"],
        message: "Bitiş, başlangıçtan sonra olmalı.",
      });
};
export const customJobSchema = lazy(() =>
  fields()
    .extend({
      // Gelen talepten açılırsa talep "Rezervasyona döndü" olur ve not düşer.
      requestId: z.string().uuid().optional(),
      // Açarken isteğe bağlı tahsilat ve "hemen onayla" (panel rezervasyonu gibi).
      payment: z
        .object({
          amount: z.number().int().min(1).max(100000000),
          method: z.enum(["cash", "bank_transfer", "pos"]),
          note: z.string().trim().max(200).optional(),
          externalReference: z.string().trim().max(200).optional(),
        })
        .optional(),
      confirm: z.boolean().default(false),
      belowDeposit: z.boolean().default(false),
    })
    .superRefine(endAfterStart)
    .superRefine(externalWithinAmount),
);
const customJobUpdateSchema = lazy(() =>
  fields().superRefine(endAfterStart).superRefine(externalWithinAmount),
);

const trDate = (text) => {
  const [y, m, d] = String(text || "").split("-");
  return y && m && d ? `${d}.${m}.${y}` : String(text || "");
};

// Başlık: "Özel transfer · Havalimanı → Ani Ören Yeri".
export function customJobTitle(r, lang = "tr") {
  const job = r?.custom_job;
  if (!job) return lang === "en" ? "Custom service" : "Özel iş";
  const type =
    (lang === "en" ? CUSTOM_JOB_TYPES_EN : CUSTOM_JOB_TYPES)[job.type] ||
    job.type;
  return `${type} · ${job.title}`;
}
// E-posta, panel ve bilet için ayrıntı satırları: tarih-saat (– bitiş), alınış → varış,
// kişi · araç ve müşteriye görünen not. note: false → not satırı yazılmaz (bildirimde not
// ayrıca yazılıyorsa ya da herkese açık bilette).
export function customJobDetailLines(r, lang = "tr", { note = true } = {}) {
  const job = r?.custom_job;
  if (!job) return [];
  const en = lang === "en",
    end = job.endDate
      ? ` – ${trDate(job.endDate)}${job.endTime ? " " + job.endTime : ""}`
      : job.endTime
        ? ` – ${job.endTime}`
        : "",
    people = en ? `${r.pax} passenger${r.pax > 1 ? "s" : ""}` : `${r.pax} kişi`;
  return [
    `${trDate(r.service_date)} ${r.service_time}${end}`,
    job.destination ? `${job.pickup} → ${job.destination}` : job.pickup,
    job.vehicle ? `${people} · ${job.vehicle}` : people,
    note && r.customer_note && `${en ? "Note" : "Not"}: ${r.customer_note}`,
  ].filter(Boolean);
}
// Düzenlemede müşteriye görünen değişiklikler ("Rezervasyonunuz güncellendi." e-postasının
// satırları): hizmet, tarih-saat, alınış → varış, kişi · araç ve müşteriye görünen not. Fiyat
// değişikliği e-postada ayrıca "Güncel toplam" satırıyla yazılır; acentenin iç notu, telefon ve
// dil müşteriye bildirilmez.
export function customJobChanges(before, after) {
  const was = customJobDetailLines(before, "tr", { note: false }),
    now = customJobDetailLines(after, "tr", { note: false }),
    labels = [
      "Tarih ve saat",
      after?.custom_job?.destination ? "Güzergâh" : "Alınış yeri",
      "Kişi ve araç",
    ],
    changed = (label, a, b) => a !== b && `${label}: ${b} (önceki: ${a})`;
  return [
    changed("Hizmet", customJobTitle(before), customJobTitle(after)),
    ...labels.map((label, i) => changed(label, was[i], now[i])),
    (before?.customer_note || "") !== (after?.customer_note || "") &&
      (after?.customer_note ? "Not güncellendi." : "Not kaldırıldı."),
  ].filter(Boolean);
}
// İngilizce e-posta bölümü (yalnız İngilizce müşteride, Türkçenin altında). Müşteriye görünen
// not acentenin notudur; "Note from the agency" olarak yazılır.
export function customJobEnglish(r, headline) {
  return [
    headline,
    `${r.reference} · ${customJobTitle(r, "en")}`,
    ...customJobDetailLines(r, "en", { note: false }),
    r.customer_note && `Note from the agency: ${r.customer_note}`,
    `Total: ${(r.total / 100).toFixed(2)} TL`,
  ];
}
// Ödeme ekranında onaylanan metinler: tur sözleşmesi ve tur iptal koşulları özel işe uymaz;
// müşteri hizmet özetini ve acentenin belirlediği iptal cümlesini onaylar.
export const CUSTOM_LEGAL_VERSION = "custom-2026-12-08";
export const CUSTOM_CANCELLATION = [
  "Bu özel hizmetin iptal ve iadesi acenteyle birlikte belirlenir; iptal talebinizi Rezervasyonum sayfasından, telefonla veya e-postayla iletebilirsiniz.",
];
const tl = (kurus) =>
  (kurus / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2 }) + " TL";
// amount: bu ödeme oturumunun tutarı (kuruş).
export function customDocuments(r, amount) {
  return {
    kind: "custom",
    version: CUSTOM_LEGAL_VERSION,
    summary: [
      customJobTitle(r),
      ...customJobDetailLines(r, "tr", { note: false }),
      ...(manualDiscountOf(r) ? [`İndirim: -${tl(manualDiscountOf(r))}`] : []),
      `Toplam: ${tl(r.total)}`,
      `Bu ödeme: ${tl(amount)}`,
    ],
    cancellation: CUSTOM_CANCELLATION,
  };
}
// Seferi olmayan kayıtta tur bilgisinin yerine (workflow.parse).
export const customInfo = (r) => ({
  vehicle: null,
  date: r.service_date,
  tourId: "custom",
  tourName: customJobTitle(r),
  start_time: r.service_time,
  pickup: r.custom_job?.pickup || "",
  guide_name: null,
  guide_phone: null,
});

// Turda ödenecek (araçta / elden) iş kapora istemez; tam ödemede toplam, kaporada %30.
const depositOf = (mode, total) =>
  mode === "on_tour" ? 0 : mode === "deposit" ? depositFor(total) : total;
// Formdaki alanların kayıttaki karşılığı (açma ve düzenleme ortak). Düzenlemede gövdede dil
// yoksa kayıttaki dil korunur.
const recordFields = (input, pii, previous = null) => ({
  name: input.name,
  phone: input.phone,
  email: (input.email || "").toLowerCase(),
  passengers: [input.name],
  pax: input.pax,
  payment_mode: input.paymentMode,
  notes: input.notes || "",
  lang: (input.lang ?? previous?.lang) === "en" ? "en" : "tr",
  custom_job: {
    type: input.type,
    title: input.title,
    pickup: input.pickup,
    destination: input.destination || "",
    vehicle: input.vehicle || "",
    endDate: input.endDate || null,
    endTime: input.endTime || null,
    reminderDays:
      input.reminderDays ?? previous?.custom_job?.reminderDays ?? DEFAULT_REMINDER_DAYS,
    ...externalFields(input, previous),
  },
  service_date: input.startDate,
  service_time: input.startTime,
  // Müşteriye görünen not, tur kayıtlarındaki müşteri notu gibi şifreli saklanır.
  customer_note: pii
    ? pii.seal(input.customerNote || "")
    : input.customerNote || "",
  ...(!previous
    ? { invoice_info: sealInvoiceInfo(input.invoiceInfo, pii) }
    : {}),
});

export function createCustomJobs(
  db,
  {
    clock,
    tx,
    cleanup,
    workflow,
    pii = null,
    updateRequest = null,
    assertInvoiceInfoEditable = async () => {},
  },
) {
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
  const future = (input) => {
    const start = startOf(input);
    if (!Number.isFinite(start))
      throw new AppError(400, "Geçerli bir tarih ve saat seçin.");
    if (start <= clock())
      throw new AppError(400, "Geçmiş bir tarih veya saat seçilemez.");
    return start;
  };
  // Düzenleme hesabı (önizleme ve yazma ortak).
  const editPlan = (r, input) => {
    if (r.kind !== "custom")
      throw new AppError(409, "Bu kayıt bir özel iş değil.");
    if (!["pending_agency", "confirmed"].includes(r.status))
      throw new AppError(
        409,
        "Yalnız onay bekleyen veya onaylı özel iş düzenlenebilir.",
      );
    // Başlangıcı değişmeyen iş, saati geçmiş olsa da (ör. hizmet sonrası tutar) düzenlenir.
    const moved =
        input.startDate !== r.service_date ||
        input.startTime !== r.service_time,
      // Manuel indirim tutarıyla kalır: toplam = tutar − indirim; tutar indirimden küçük olamaz.
      total = input.amount - manualDiscountOf(r);
    assertNonNegative(total);
    return {
      moved,
      startsAt: moved ? future(input) : startOf(input),
      total,
      deposit: depositOf(input.paymentMode, total),
      refundable: Math.max(0, r.net_paid - total),
    };
  };
  return {
    // Kayıt, isteğe bağlı tahsilat ve onay tek işlemde (panel rezervasyonu gibi): önce her
    // şey doğrulanır; beklenmedik bir hata olursa yazılanlar telafi edilerek silinir (tek
    // düğümlü Mongo'da işlem geri alınamaz).
    create(raw, agent) {
      const input = customJobSchema().parse(raw);
      return tx(async () => {
        await cleanup();
        const startsAt = future(input),
          total = input.amount,
          deposit = depositOf(input.paymentMode, total),
          paid = input.payment?.amount || 0;
        if (paid > total)
          throw new AppError(
            400,
            "Tahsilat tutarı rezervasyon toplamını aşamaz.",
          );
        if (input.confirm && paid < deposit && !input.belowDeposit)
          throw new AppError(
            409,
            "Onay için en az seçilen kapora/tam ödeme tutarının tahsilatı kaydedilmeli.",
          );
        if (
          input.requestId &&
          !(await db.one("requests", { _id: input.requestId }))
        )
          throw new AppError(404, "Talep bulunamadı.");
        const id = randomUUID(),
          reference = "RK-" + randomBytes(5).toString("hex").toUpperCase();
        await db.insert("reservations", id, {
          id,
          reference,
          kind: "custom",
          departure_id: null,
          ...recordFields(input, pii),
          passenger_details: [],
          seats: [],
          total,
          deposit,
          subtotal: total,
          discount_amount: 0,
          discount_percent: 0,
          transfer: null,
          transfer_amount: 0,
          status: "pending_agency",
          created_at: clock(),
          expires_at: startsAt,
          member_id: null,
          coupon_id: null,
          ticket_token: randomBytes(24).toString("hex"),
          source: "agency",
          created_by: agent?.id || null,
        });
        try {
          // Acente hemen onaylıyorsa müşteriye "onay bekliyor" maili gitmez; tek mail onaydır.
          await workflow.created(reference, {
            byAgency: true,
            legal: null,
            notifyCustomer: !input.confirm,
          });
          if (input.payment)
            await workflow.payment(reference, {
              amount: input.payment.amount,
              method: input.payment.method,
              externalReference: "PANEL-" + reference,
              note: input.payment.note ?? input.payment.externalReference ?? "",
              by: agent,
              kind: "payment",
            });
          if (input.confirm)
            await workflow.confirm(reference, {
              belowDeposit: Boolean(input.belowDeposit),
            });
          if (input.requestId && updateRequest)
            await updateRequest(
              input.requestId,
              { status: "won", note: `Özel iş açıldı: ${reference}` },
              agent,
            );
          return workflow.get(reference);
        } catch (error) {
          await db.remove("payment_ledger", { reservation_id: id });
          await db.remove("reservation_audit", { reservation_id: id });
          await db.remove("reservations", { _id: id });
          throw error;
        }
      });
    },
    // Dış firmaya ödeme işareti (yalnız kayıt; para göndermez). İş tamamlandıktan sonra da
    // değişir: firmaya ödeme çoğunlukla işten sonra yapılır.
    markExternalPaid(reference, raw, agent) {
      const { paid } = z.object({ paid: z.boolean() }).parse(raw);
      return tx(async () => {
        const r = await workflow.get(reference),
          amount = externalCostOf(r);
        // İptal edilen işte yalnız işaret kaldırılır (firma parayı geri verdiyse).
        if (!amount || !(EXTERNAL_STATUSES.includes(r.status) || (!paid && r.status === "cancelled")))
          throw new AppError(409, "Bu kayıt dış transfere verilmiş açık bir iş değil.");
        await db.update(
          "reservations",
          { _id: r.id },
          {
            custom_job: {
              ...r.custom_job,
              externalPaid: paid
                ? { amount, at: clock(), by: { id: agent?.id || null, name: agent?.name || "" } }
                : null,
            },
          },
        );
        await audit(r, paid ? "external_paid" : "external_unpaid", {
          amount,
          by: agent ? { id: agent.id || null, name: agent.name || "" } : null,
        });
        return workflow.get(reference);
      });
    },
    // Düzenleme önizlemesi: yeni toplam, kapora ve iade edilebilir tutar. Panel ucu iadeyi
    // yazmadan önce bu sınırla denetler (ekstra kalemdeki extraQuote gibi).
    async quote(reference, raw) {
      const input = customJobUpdateSchema().parse(raw),
        r = await workflow.get(reference),
        p = editPlan(r, input);
      return {
        totalBefore: r.total,
        total: p.total,
        deposit: p.deposit,
        netPaid: r.net_paid,
        refundable: p.refundable,
      };
    },
    // Alanlar ve tutar kayıt açıkken düzenlenir. Toplam = tutar (özel işe ekstra eklenmez);
    // kapora kuralı yeniden uygulanır. Onaysız ve ödenmemiş işin düşme anı yeni başlangıçtır.
    // Tutar düşürülebilir (ekstra kalemdeki kural): net tahsilatın yeni toplamı aşan kısmı iade
    // edilebilir olarak kalır; iade panel ucunda kaydedilir.
    // Müşteriye görünen bir alan (customJobChanges), tutar değiştiyse ya da iade yapılıyorsa
    // müşteriye "Rezervasyonunuz güncellendi." e-postası gider (notify: false → gitmez).
    // refundNote: panelde düzenlemeyle birlikte yapılan iadenin müşteriye giden cümlesi.
    update(reference, raw, agent, { notify = true, refundNote = "" } = {}) {
      const input = customJobUpdateSchema().parse(raw);
      return tx(async () => {
        await cleanup();
        const r = await workflow.get(reference),
          p = editPlan(r, input);
        // Fatura bilgisi yalnız gönderilmiş ve kayıttakinden farklıysa değişir; değişiklik
        // fatura kilidine tabidir, aynı değer ya da hiç göndermemek kilitli kayıtta serbesttir.
        const invoiceChanged =
          input.invoiceInfo &&
          JSON.stringify(input.invoiceInfo) !== JSON.stringify(r.invoice_info);
        if (invoiceChanged) await assertInvoiceInfoEditable(r);
        await db.update(
          "reservations",
          { _id: r.id },
          {
            ...recordFields(input, pii, r),
            ...(invoiceChanged
              ? { invoice_info: sealInvoiceInfo(input.invoiceInfo, pii) }
              : {}),
            total: p.total,
            subtotal: input.amount,
            deposit: p.deposit,
            ...(r.status === "pending_agency" && r.net_paid === 0
              ? { expires_at: p.startsAt }
              : {}),
          },
        );
        await audit(r, "custom_job_updated", {
          totalBefore: r.total,
          totalAfter: p.total,
          ...(p.moved
            ? {
                startBefore: `${r.service_date} ${r.service_time}`,
                startAfter: `${input.startDate} ${input.startTime}`,
              }
            : {}),
          by: agent ? { id: agent.id || null, name: agent.name || "" } : null,
        });
        // Fatura kontrolü (tutar değişince tam ödenmiş olabilir ya da fatura düzeltmesi gerekir).
        await workflow.touched(reference);
        const updated = await workflow.get(reference),
          lines = customJobChanges(r, updated),
          repriced = updated.total !== r.total;
        if (notify && updated.email && (lines.length || repriced || refundNote))
          await workflow.notifyUpdated(reference, {
            lines,
            totalBefore: repriced ? r.total : null,
            refundNote,
          });
        return updated;
      });
    },
  };
}
