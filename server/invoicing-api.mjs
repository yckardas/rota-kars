// Otomatik faturanın panel ve müşteri uçları (iş kuralları invoicing.mjs'te):
//   - ayarlar ve NES bağlantı testi (kaydı yalnız sahip yapar; bkz. admin-auth.mjs OWNER_ONLY),
//   - rezervasyonun fatura kartı ve aksiyonları (Tekrar dene, Şimdi kes, Faturası elle kesildi,
//     Düzeltildi), panelden PDF,
//   - müşterinin "Faturayı indir"i: sorgulama doğrulamasıyla (referans + e-posta) ya da üye
//     oturumuyla. PDF NES'ten çekilip aktarılır; anahtar tarayıcıya gitmez.
import { z } from "zod";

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

export function attachInvoicingApi(
  app,
  { store, route, requireAdmin, requireMember, schemas: { email, reference } },
) {
  const invoicing = store.invoicing;
  const sendPdf = (r, ref, pdf) => {
    r.set("Cache-Control", "private, no-store");
    r.attachment(`Fatura-${ref}.pdf`);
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
  // Aksiyonlar kartın `actions` listesindeki adlarla; yanıt güncel karttır.
  const actions = {
    retry: (ref, _body, by) => invoicing.retry(ref, by),
    queue: (ref, _body, by) => invoicing.queueNow(ref, by),
    manual: (ref, body, by) =>
      invoicing.markManualIssued(ref, manualInput.parse(body), by),
    corrected: (ref, body, by) =>
      invoicing.markCorrected(ref, correctedInput.parse(body), by),
  };
  for (const [name, run] of Object.entries(actions))
    app.post(
      `/api/admin/reservations/:reference/invoice/${name}`,
      requireAdmin,
      route(async (q, r) => {
        await run(q.params.reference, q.body || {}, q.admin);
        r.json(await invoicing.cardFor(q.params.reference));
      }),
    );
  app.get(
    "/api/admin/reservations/:reference/invoice.pdf",
    requireAdmin,
    route(async (q, r) => {
      const ref = String(q.params.reference).toUpperCase();
      sendPdf(r, ref, await invoicing.pdf(ref));
    }),
  );

  // Müşteri: rezervasyon sorgulamasıyla aynı doğrulama (yanlış e-posta "bulunamadı").
  app.post(
    "/api/reservations/invoice.pdf",
    route(async (q, r) => {
      const input = z.object({ reference, email }).parse(q.body);
      const res = await store.lookup(input.reference, input.email);
      sendPdf(
        r,
        res.reference,
        await invoicing.pdf(res.reference, { customer: true }),
      );
    }),
  );
  // Üye: oturum sahipliği kanıtlar, e-posta sorulmaz.
  app.post(
    "/api/member/reservations/invoice.pdf",
    requireMember,
    route(async (q, r) => {
      const input = z.object({ reference }).parse(q.body);
      const res = await store.lookupForMember(input.reference, q.member.id);
      sendPdf(
        r,
        res.reference,
        await invoicing.pdf(res.reference, { customer: true }),
      );
    }),
  );
}
