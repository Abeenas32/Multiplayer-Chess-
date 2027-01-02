const KEY = "chess.reloaded-at";
const AGAIN_AFTER_MS = 60_000;

/**
 * Each update renames the page files, so a tab opened before it can't load its
 * next page. Reloading gets the new version. If that just happened the file is
 * missing for another reason, and the error page shows instead of a loop.
 */
export function reloadOnStalePage(reload = () => location.reload()): () => void {
  const onError = (event: Event): void => {
    if (Date.now() - Number(sessionStorage.getItem(KEY) ?? 0) < AGAIN_AFTER_MS) return;
    sessionStorage.setItem(KEY, String(Date.now()));
    event.preventDefault();
    reload();
  };
  window.addEventListener("vite:preloadError", onError);
  return () => window.removeEventListener("vite:preloadError", onError);
}
