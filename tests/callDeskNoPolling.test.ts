// The call desk loads its list when someone needs it and never on a timer: the whole
// list is over 1 MB, which counts against the database's monthly transfer. The page's own
// clock still runs, so calling hours end on time without a load.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CallDesk from "@/components/callDesk/CallDesk";
import type { CallDeskRow } from "@/lib/callDesk/types";
import { tinyPage } from "./support/tinyDom";

vi.mock("next/navigation", () => ({
  usePathname: () => "/call-desk",
  useRouter: () => ({ replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

// A prospect whose phone may be dialled whenever calling hours are open.
const callable = {
  prospect_id: 1,
  name: "Synthetic Prospect",
  phone: "2155550100",
  status: "sequenced",
  calls_count: 0,
  pending_disposition_event_id: null,
  ebr_active: true,
  ebr_expires_on: "2027-06-01",
  registry_status: "not_listed",
  registry_obtained_on: "2026-11-20",
} as CallDeskRow;

const fetched = vi.fn(async () => Response.json({ rows: [callable] }));
let page: ReturnType<typeof tinyPage>;
let root: Root;

/** Open the call desk at an instant and let its first load land. */
async function openAt(iso: string) {
  vi.setSystemTime(new Date(iso));
  root = createRoot(page.container as unknown as HTMLElement);
  await act(async () => root.render(createElement(CallDesk, { callerEmail: "staff@example.com" })));
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  fetched.mockClear();
  page = tinyPage();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the call desk's list", () => {
  it("loads once on open and not again however long the page stays open", async () => {
    await openAt("2026-12-01T15:00:00Z");
    expect(page.container.textContent).toContain("Synthetic Prospect");
    await pass(8 * 60 * 60 * 1000);
    expect(fetched.mock.calls).toEqual([["/api/call-desk/queue", { cache: "no-store" }]]);
  });

  it("greys out the phone within 30 seconds of 7 p.m. Eastern, without a load", async () => {
    await openAt("2026-12-01T23:59:50Z"); // Tuesday, 6:59:50 p.m. Eastern
    await pass(9_000);
    expect(page.container.textContent).toContain("Call now");
    expect(page.container.textContent).not.toContain("After hours");

    await pass(31_000); // 7:00:30 p.m.
    expect(page.container.textContent).toContain("After hours");
    expect(page.container.textContent).not.toContain("Call now");
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("leaves no clock running after the page is closed", async () => {
    await openAt("2026-12-01T15:00:00Z");
    await act(async () => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("loads again when someone comes back to it", async () => {
    await openAt("2026-12-01T15:00:00Z");
    await act(async () => void page.window.dispatchEvent(new Event("focus")));
    expect(fetched).toHaveBeenCalledTimes(2);
    await act(async () => void page.document.dispatchEvent(new Event("visibilitychange")));
    expect(fetched).toHaveBeenCalledTimes(3);
  });

  it("does not load when the page is hidden", async () => {
    await openAt("2026-12-01T15:00:00Z");
    page.document.visibilityState = "hidden";
    await act(async () => void page.document.dispatchEvent(new Event("visibilitychange")));
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});
