/**
 * Moves to `path` with a full page load after a confirmed sign-in or sign-out (M12b follow-up).
 *
 * A client-side `router.push` can be overtaken by another client transition (the old code paired
 * it with a `router.refresh()` in the same tick, which rendered the Overview twice and on the
 * development server serially), and it keeps the previous user's pages in the client router cache.
 * A full load can't be interrupted by either and starts with an empty cache. `replace` drops the
 * page we leave from the history, so Back never returns to the sign-in form after signing in or
 * to a private page after signing out. The caller keeps its pending state: the page stays until
 * the new one has loaded.
 */
export function loadPageAfterAuthChange(path: "/" | "/login"): void {
  window.location.replace(path);
}
