import { lazy, type ComponentType } from "react";
// Yeni sürüm yayınlanınca eski paket dosyaları (adında içerik özeti olan
// /assets/*.js) sunucudan kalkar. Sayfayı yayından önce açmış ziyaretçi, örneğin
// çarktan "Üye olun" deyince, artık olmayan parçayı ister; import düşer ve sayfa
// beyaz kalırdı. Parça yüklenemezse sayfa bir kez yenilenir: yeni index.html
// güncel dosya adlarını getirir. Kısa sürede ikinci kez düşerse yenileme döngüsüne
// girmeden hata, ErrorBoundary'nin göstereceği ekrana bırakılır.
const RELOAD_KEY = "rota-chunk-reload";
const RELOAD_WINDOW = 30_000;
export const isChunkError = (e: unknown) =>
  e instanceof Error &&
  /dynamically imported module|Importing a module script failed|error loading dynamically imported|Failed to fetch|ChunkLoadError|Loading chunk/i.test(
    e.message,
  );
export function reloadOnceForChunk(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < RELOAD_WINDOW) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // Depolama kapalıysa döngü riskine girmeden yenilemeyiz.
    return false;
  }
  window.location.reload();
  return true;
}
export function lazyPage<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
) {
  return lazy(() =>
    load().catch((e) => {
      if (isChunkError(e) && reloadOnceForChunk())
        // Yenileme başladı; bu arada Suspense yükleniyor ekranında kalır.
        return new Promise<{ default: T }>(() => {});
      throw e;
    }),
  );
}
