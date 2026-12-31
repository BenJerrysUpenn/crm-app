import { describe, expect, it } from "vitest";
import { GET } from "@/app/texts/route";

// What Quo's registration guide asks the business's page to show: who we are,
// how to reach us, what people agree to, how to stop, and the privacy page.
describe("GET /texts", () => {
  it("serves what the carriers look for", async () => {
    const response = GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await response.text();
    for (const text of [
      "Withers Ventures LLC",
      "218 S 40th St, Philadelphia, PA 19104",
      "(445) 285-5019",
      "<blockquote>By giving us your phone number, you agree to get texts from Ben &amp; Jerry's Philadelphia (Withers Ventures LLC) about your catering event. How many depends on your event. Message and data rates may apply. Reply STOP to stop. You don't have to agree to texts to buy from us.</blockquote>",
      "<blockquote>By saving your number, you agree to get texts from Ben &amp; Jerry's Philadelphia (Withers Ventures LLC) about your shifts. How many depends on your schedule. Message and data rates may apply. Reply STOP to stop.</blockquote>",
      'href="/privacy"',
    ])
      expect(html).toContain(text);
  });

  it("can be found by a carrier's reviewer", () => {
    expect(GET().headers.get("x-robots-tag")).toBeNull();
  });
});
