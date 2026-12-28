// Where sign-in sends you back to: the page you opened, so a link in an email
// still works when you were signed out. Pure, so the middleware, the login page
// and the tests share it.

const HERE = "http://here.invalid";

/** `raw` if it is a page on this site, else "/". Never another site, an API or the login page itself. */
export function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith("/")) return "/";
  let url: URL;
  try {
    url = new URL(raw, HERE);
  } catch {
    return "/";
  }
  if (url.origin !== HERE || /^\/(api|auth|login)(\/|$)/.test(url.pathname)) return "/";
  // Parsing can leave "//host" behind ("/.//host" does), which a browser reads as another site.
  return url.pathname.startsWith("//") ? "/" : url.pathname + url.search;
}

/** The login page's query string for someone who opened `path` signed out. */
export function loginSearch(path: string, search: string): string {
  const next = safeNext(path + search);
  return next === "/" ? "" : `?next=${encodeURIComponent(next)}`;
}
