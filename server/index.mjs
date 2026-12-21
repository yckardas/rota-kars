import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import express from "express";
import { createApp } from "./app.mjs";
import { openStore } from "./store.mjs";
import { seoHtmlHandler } from "./seo.mjs";
import { createReviewWatch, reviewWatchInterval } from "./review-watch.mjs";
const port = Number(process.env.PORT || 5173),
  store = await openStore(),
  app = createApp(store);
if (process.env.NODE_ENV === "production") {
  if (process.env.TRUST_PROXY !== "1")
    console.warn(
      "TRUST_PROXY=1 ayarlı değil: Railway gibi bir proxy arkasında istemci IP'si ve https doğru algılanmaz (giriş sınırları, güvenli çerezler).",
    );
  if (!process.env.TURNSTILE_SITE_KEY || !process.env.TURNSTILE_SECRET_KEY)
    console.warn(
      "TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY ayarlı değil: üyelik, rezervasyon ve talep formlarında bot koruması KAPALI (sahte rezervasyonla koltuk tutma, form e-postası, parola denemesi).",
    );
  if (!/^https:\/\//.test(process.env.PUBLIC_BASE_URL || ""))
    console.warn(
      "PUBLIC_BASE_URL ayarlı değil: e-posta ve bilet bağlantılarında https://rotakarsturizm.com kullanılacak.",
    );
  const template = await readFile(resolve("dist/index.html"), "utf8");
  // Adında içerik özeti olan derleme dosyaları bir yıl, görseller bir hafta önbellekte kalır.
  app.use(
    "/assets",
    express.static(resolve("dist/assets"), { immutable: true, maxAge: "365d", index: false }),
  );
  app.use("/images", express.static(resolve("dist/images"), { maxAge: "7d", index: false }));
  app.use(express.static(resolve("dist"), { index: false }));
  app.use(seoHtmlHandler(process.env, async () => template, app.locals.catalog));
} else {
  const { createServer } = await import("vite");
  const vite = await createServer({
    server: {
      middlewareMode: true,
      hmr: {
        port: port + 100,
      },
    },
    appType: "spa",
  });
  app.use(
    seoHtmlHandler(process.env, async (url) =>
      vite.transformIndexHtml(
        url,
        await readFile(resolve("index.html"), "utf8"),
      ),
      app.locals.catalog,
    ),
  );
  app.use(vite.middlewares);
}
const host =
  process.env.HOST ||
  (process.env.NODE_ENV === "production" && process.env.DEMO_MODE !== "1"
    ? "0.0.0.0"
    : "127.0.0.1");
let jobsBusy = false;
const jobs = setInterval(async () => {
  if (jobsBusy) return;
  jobsBusy = true;
  try {
    await store.cleanup({ force: true });
    await store.workflow.reminders();
    // Özel iş ve online transferden önce ekibe anlık bildirim (varsayılan 3 gün).
    await store.serviceReminders.run();
    // Bekleme listesi: yer açılan seferi bekleyenlere haber (e-posta kuyruğuna yazılır).
    await store.interest.notifyOpenings();
    // Talep tarihi satılabilir olunca o tarihe ön kayıt bırakanlara haber.
    await store.interest.notifyDemandDates();
    // Satışa kapalı tur açılınca "tarih açılınca haber ver" listesine haber.
    await store.interest.notifyTourOpenings();
    // Tur sonrası yorum isteği (rezervasyon başına bir kez; en çok 10 dakikada bir bakılır).
    await store.guestReviews.sendRequests();
    await store.notifications.processBatch();
  } catch (e) {
    console.error(
      JSON.stringify({
        level: "error",
        job: "notifications",
        error: e?.name,
        message: String(e?.message || "").slice(0, 300),
      }),
    );
  } finally {
    jobsBusy = false;
  }
}, 30000);
jobs.unref();
// Otomatik fatura (NES): kuyruktaki faturalar ve açık taslaklar 30 saniyede bir, kaydı kaçan
// tam ödenmiş rezervasyon taraması saatte bir. NES yavaşlığı e-posta kuyruğunu bekletmesin diye
// ayrı döngü ve ayrı meşgul bayrağı.
let invoicingBusy = false,
  lastInvoiceSweep = 0;
const invoicingStep = async (step, run) => {
  try {
    await run();
  } catch (e) {
    console.error(
      JSON.stringify({
        level: "error",
        job: "invoicing",
        step,
        error: e?.name,
        message: String(e?.message || "").slice(0, 300),
      }),
    );
  }
};
const invoicingJobs = setInterval(async () => {
  if (invoicingBusy) return;
  invoicingBusy = true;
  try {
    await invoicingStep("process", () => store.invoicing.processBatch());
    await invoicingStep("poll", () => store.invoicing.pollOpenDocuments());
    if (Date.now() - lastInvoiceSweep >= 3600000) {
      lastInvoiceSweep = Date.now();
      await invoicingStep("sweep", () => store.invoicing.sweep());
    }
  } finally {
    invoicingBusy = false;
  }
}, 30000);
invoicingJobs.unref();
// KVKK saklama süreleri: açılışta ve günde bir kez eski kişisel veriler temizlenir.
const retention = async () => {
  try {
    const r = await store.privacy.runRetention();
    console.log(JSON.stringify({ level: "info", job: "retention", ...r }));
  } catch (e) {
    console.error(JSON.stringify({ level: "error", job: "retention", error: e?.name, message: String(e?.message || "").slice(0, 200) }));
  }
};
setTimeout(retention, 60000).unref();
setInterval(retention, 24 * 3600 * 1000).unref();
// Gece yedeği (BACKUP_* tanımlıysa): 10 dakikada bir bakılır; 03:00'ten sonra
// bugünün yedeği yoksa alınır. Yeniden başlatma ya da deploy günü kaçırtmaz.
const backup = app.locals.backup;
if (backup.configured) {
  const backupTick = async () => {
    try {
      const r = await backup.tick();
      if (!r.skipped) console.log(JSON.stringify({ level: "info", job: "backup", ...r }));
    } catch (e) {
      console.error(JSON.stringify({ level: "error", job: "backup", message: String(e?.message || "").slice(0, 300) }));
    }
  };
  setTimeout(backupTick, 120000).unref();
  setInterval(backupTick, 10 * 60000).unref();
} else if (backup.partial)
  console.warn(`Gece yedeği kapalı: ${backup.config.error || "eksik değişkenler " + backup.config.missing.join(", ")}.`);
// Google'a yeni yorum gelince yöneticilere bildirim.
const reviewWatch = createReviewWatch({ db: store.db, notifications: store.notifications });
if (reviewWatch.configured) {
  let watching = false;
  const watchReviews = async () => {
    if (watching) return;
    watching = true;
    try {
      const r = await reviewWatch.check();
      if (r.added || r.initialized) console.log(JSON.stringify({ level: "info", job: "google-reviews", ...r }));
    } catch (e) {
      console.error(JSON.stringify({ level: "error", job: "google-reviews", message: String(e?.message || "").slice(0, 200) }));
    } finally {
      watching = false;
    }
  };
  setTimeout(watchReviews, 90000).unref();
  setInterval(watchReviews, reviewWatchInterval()).unref();
}
const server = app.listen(port, host, () =>
  console.log(`Rota Kars local: http://127.0.0.1:${port}`),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    clearInterval(jobs);
    clearInterval(invoicingJobs);
    server.close(async () => {
      await store.db.close();
      process.exit(0);
    });
  });
