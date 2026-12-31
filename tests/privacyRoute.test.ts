import { describe, expect, it } from "vitest";
import { GET } from "@/app/privacy/route";

describe("GET /privacy", () => {
  it("serves the approved page as HTML", async () => {
    const response = GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await response.text();
    expect(html).toContain("We don't sell your information.");
    expect(html).toContain("To see, correct or delete what we have about you, write to");
    expect(html).toContain("mailto:catering@benjerryphilly.com");
  });

  it("says who gets texts, that the number is not shared, how to stop, and where to read more", async () => {
    const html = await GET().text();
    expect(html).toContain("we text customers about their catering event and staff about their shifts, only if they agreed to it");
    expect(html).toContain("We don't share your phone number, or the fact that you agreed to texts, with anyone for their marketing.");
    expect(html).toContain("Reply STOP to stop.");
    expect(html).toContain('href="/texts"');
  });

  it("tells search engines not to index the page", () => {
    expect(GET().headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });
});
