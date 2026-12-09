// What the enquiry queue renders (withers-ventures-home #251 CH-22): the empty
// state when nothing is waiting, and a card per candidate carrying subject,
// sender, snippet, first-seen and a Dismiss button. Rendered to static markup,
// the same way the deal card's badge is tested.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import EnquiryQueue from "@/components/EnquiryQueue";
import type { NonFormCandidate } from "@/lib/nonFormCandidates";

function mk(overrides: Partial<NonFormCandidate> = {}): NonFormCandidate {
  return {
    id: 1,
    thread_id: "t1",
    sender: "someone@corp.test",
    subject: "Graduation party catering",
    snippet: "Hi — can you cater a party for 40 on June 2?",
    message_id: "m1",
    first_seen_at: "2026-12-02T14:30:00",
    classifier_verdict: null,
    status: "new",
    ...overrides,
  };
}

function render(candidates: NonFormCandidate[]): string {
  return renderToStaticMarkup(
    createElement(EnquiryQueue, { initialCandidates: candidates }),
  );
}

describe("EnquiryQueue", () => {
  it("shows the empty state when nothing is waiting", () => {
    const html = render([]);
    expect(html).toContain("No enquiries waiting");
    expect(html).not.toContain("Dismiss");
  });

  it("renders a card per candidate with its details and a Dismiss button", () => {
    const html = render([
      mk(),
      mk({ id: 2, sender: "two@corp.test", subject: "Office social" }),
    ]);
    expect(html).toContain("Graduation party catering");
    expect(html).toContain("someone@corp.test");
    expect(html).toContain("Hi — can you cater a party for 40 on June 2?");
    expect(html).toContain("Office social");
    expect(html).toContain("First seen");
    // Eastern rendering of the naive-UTC first_seen_at (2:30 PM UTC -> 9:30 AM ET).
    expect(html).toContain("9:30");
    expect((html.match(/>Dismiss<\/button>/g) ?? []).length).toBe(2);
    expect(html).toContain("2 enquiries waiting");
  });

  it("falls back for a candidate with no subject or sender", () => {
    const html = render([mk({ subject: null, sender: null, snippet: null })]);
    expect(html).toContain("(no subject)");
    expect(html).toContain("(unknown sender)");
    expect(html).toContain("1 enquiry waiting");
  });
});
