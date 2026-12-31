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
    expect(html).toContain("We don't share your phone number, or the fact that you agreed to texts");
  });

  it("tells search engines not to index the page", () => {
    expect(GET().headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });
});
