// Otomatik faturanın panel ve müşteri uçları (iş kuralları invoicing.mjs'te):
//   - ayarlar ve NES bağlantı testi (kaydı yalnız sahip yapar; bkz. admin-auth.mjs OWNER_ONLY),
//   - rezervasyonun fatura kartı (ödeme başına satırlar) ve "Düzeltildi",
//   - Faturalar bölümü: süzgeçli liste, ayrıntı; kayıt kimliğiyle aksiyonlar (Tekrar dene, Şimdi
//     kes, Faturası elle kesildi, Kontrol edildi) ve panelden PDF,
//   - Faturalar "Kontrol": online kart ödemelerinin NES'teki faturalarla (elle kesilenler dahil)
//     eşleştirmesi, "Bu fatura" onayı ve eşleşen NES faturasının PDF'i (invoice-reconcile.mjs),
//   - müşterinin "Faturayı indir"i (kayıt kimliğiyle): sorgulama doğrulamasıyla (referans +
//     e-posta) ya da üye oturumuyla. PDF NES'ten çekilip aktarılır; anahtar tarayıcıya gitmez.
// Rehber bu uçların hiçbirine erişemez (admin-auth.mjs roleAllows).
import { z } from "zod";
import { realDate } from "./invoice-reconcile.mjs";

const manualInput = z.object({
  number: z
    .string()
    .trim()
    .max(60)
    .default("")
    .refine((s) => s.length > 0, "Faturanın numarasını girin."),
  note: z.string().trim().max(500).default(""),
});
const correctedInput = z.object({ note: z.string().trim().min(1).max(500) });
const invoiceId = z.string().trim().min(1).max(200);
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Tarih YYYY-AA-GG olmalı.");
// Gerçek takvim günü (2026-02-31 reddedilir): Faturalar listesi ve Kontrol aralığı. Kontrolün
// varsayılanı ve 92 gün sınırı invoice-reconcile.mjs'te.
const calendarDay = ymd.refine(realDate, "Tarih takvimde yok.");
const STATUSES = [
  "queued",
  "sending",
  "dry",
  "draft",
  "issued",
  "manual",
  "failed",
  "manual_issued",
  "superseded",
  "void",
  "refunded",
  "pre_launch",
];
const listInput = z
  .object({
    from: calendarDay.optional(),
    to: calendarDay.optional(),
    status: z.enum(STATUSES).optional(),
    doc_type: z.enum(["earsiv", "efatura"]).optional(),
    q: z.string().max(80).optional(),
    page: z.coerce.number().int().min(1).max(10000).default(1),
  })
  .refine((x) => !x.from || !x.to || x.from <= x.to, {
    message: "Başlangıç tarihi bitişten sonra olamaz.",
  });

// refresh=1: "Yeniden karşılaştır", NES listesi önbellekten değil yeniden çekilir (30 sn'de bir).
const reconcileInput = z.object({
  from: calendarDay.optional(),
  to: calendarDay.optional(),
  refresh: z
    .enum(["0", "1"])
    .optional()
    .transform((v) => v === "1"),
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const nesUuid = z.string().trim().regex(UUID, "Geçerli bir ETTN girin.");
// acceptMismatch: belgenin tutarı ödemeyi ya da rezervasyon toplamını tutmuyor ve panelde
// ayrıca onaylandı.
const confirmInput = z.object({
  paymentId: z.string().trim().min(1).max(200),
  nesUuid,
  acceptMismatch: z.boolean().optional(),
});
// NES PDF yolundaki belge türü NES'in yol adıyla (earchive, einvoice).
const NES_DOC = { earchive: "earsiv", einvoice: "efatura" };
const nesPdfInput = z.object({
  docType: z.enum(["earchive", "einvoice"]),
  uuid: nesUuid,
});

export function attachInvoicingApi(
  app,
  { store, route, requireAdmin, requireMember, schemas: { email, reference } },
) {
  const invoicing = store.invoicing;
  const sendPdf = (r, { pdf, name }) => {
    r.set("Cache-Control", "private, no-store");
    r.attachment(`Fatura-${name}.pdf`);
    r.type("pdf").send(pdf);
  };

  app.get(
    "/api/admin/invoicing",
    requireAdmin,
    route(async (_q, r) => r.json(await invoicing.overview())),
  );
  app.post(
    "/api/admin/invoicing",
    requireAdmin,
    route(async (q, r) =>
      r.json(await invoicing.saveSettings(q.body, q.admin)),
    ),
  );

  app.get(
    "/api/admin/reservations/:reference/invoice",
    requireAdmin,
    route(async (q, r) => r.json(await invoicing.cardFor(q.params.reference))),
  );
  // Rezervasyon düzeyindeki aksiyon: "Düzeltildi" (kart iadesi); yanıt güncel karttır.
  app.post(
    "/api/admin/reservations/:reference/invoice/corrected",
    requireAdmin,
    route(async (q, r) => {
      await invoicing.markCorrected(
        q.params.reference,
        correctedInput.parse(q.body || {}),
        q.admin,
      );
      r.json(await invoicing.cardFor(q.params.reference));
    }),
  );

  // Faturalar bölümü: süzgeçli liste ve toplamlar, satır ayrıntısı (owner ve operations; rehber
  // admin-auth'ta reddedilir).
  app.get(
    "/api/admin/invoices",
    requireAdmin,
    route(async (q, r) =>
      r.json(await invoicing.list(listInput.parse(q.query))),
    ),
  );
  // "Kontrol": online kart ödemeleri NES'teki faturalarla (elle kesilenler dahil) eşleştirilir;
  // onaylı eşleşme ve eşleşen NES faturasının PDF'i. `:id` rotasından önce kayıtlıdır.
  app.get(
    "/api/admin/invoices/reconcile",
    requireAdmin,
    route(async (q, r) =>
      r.json(await invoicing.reconcile(reconcileInput.parse(q.query))),
    ),
  );
  app.post(
    "/api/admin/invoices/reconcile/confirm",
    requireAdmin,
    route(async (q, r) => {
      const { paymentId, nesUuid, acceptMismatch } = confirmInput.parse(
        q.body || {},
      );
      r.json(
        await invoicing.confirmMatch(paymentId, nesUuid, q.admin, {
          acceptMismatch: acceptMismatch === true,
        }),
      );
    }),
  );
  app.get(
    "/api/admin/invoices/nes/:docType/:uuid/pdf",
    requireAdmin,
    route(async (q, r) => {
      const { docType, uuid } = nesPdfInput.parse(q.params);
      sendPdf(r, await invoicing.nesPdf(NES_DOC[docType], uuid));
    }),
  );
  app.get(
    "/api/admin/invoices/:id",
    requireAdmin,
    route(async (q, r) => r.json(await invoicing.detail(q.params.id))),
  );
  // Kaydın aksiyonları satırın `actions` listesindeki adlarla; yanıt kaydın rezervasyonunun
  // güncel kartıdır.
  const actions = {
    retry: (id, _body, by) => invoicing.retry(id, by),
    queue: (id, _body, by) => invoicing.queueNow(id, by),
    manual: (id, body, by) =>
      invoicing.markManualIssued(id, manualInput.parse(body), by),
    checked: (id, _body, by) => invoicing.markChecked(id, by),
  };
  for (const [name, run] of Object.entries(actions))
    app.post(
      `/api/admin/invoices/:id/${name}`,
      requireAdmin,
      route(async (q, r) => {
        const reference = await invoicing.referenceOf(q.params.id);
        await run(q.params.id, q.body || {}, q.admin);
        r.json(await invoicing.cardFor(reference));
      }),
    );
  app.get(
    "/api/admin/invoices/:id/pdf",
    requireAdmin,
    route(async (q, r) => sendPdf(r, await invoicing.pdf(q.params.id))),
  );

  // Müşteri: rezervasyon sorgulamasıyla aynı doğrulama (yanlış e-posta "bulunamadı"); fatura
  // kaydı o rezervasyonun değilse 404.
  app.post(
    "/api/reservations/invoice.pdf",
    route(async (q, r) => {
      const input = z.object({ reference, email, invoiceId }).parse(q.body);
      const res = await store.lookup(input.reference, input.email);
      sendPdf(r, await invoicing.pdf(input.invoiceId, { customer: res }));
    }),
  );
  // Üye: oturum sahipliği kanıtlar, e-posta sorulmaz.
  app.post(
    "/api/member/reservations/invoice.pdf",
    requireMember,
    route(async (q, r) => {
      const input = z.object({ reference, invoiceId }).parse(q.body);
      const res = await store.lookupForMember(input.reference, q.member.id);
      sendPdf(r, await invoicing.pdf(input.invoiceId, { customer: res }));
    }),
  );
}
