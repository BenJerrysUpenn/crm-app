import { TEXTS_HTML } from "@/lib/outreach/textsPage";

// GET /texts: who we text and how people agree to it. Public, the same for
// everyone, and it reads and writes nothing. Unlike /privacy, search engines
// may index it: the carriers' reviewers have to be able to find it.
export function GET(): Response {
  return new Response(TEXTS_HTML, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "no-referrer",
    },
  });
}
