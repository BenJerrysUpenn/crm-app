import { PRIVACY_HTML } from "@/lib/outreach/privacyPage";

// GET /privacy: the page the Privacy link in our cold emails opens. Public,
// the same for everyone, and it reads and writes nothing.
export function GET(): Response {
  return new Response(PRIVACY_HTML, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "x-robots-tag": "noindex, nofollow",
      "referrer-policy": "no-referrer",
    },
  });
}
