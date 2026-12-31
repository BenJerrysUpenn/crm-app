// The call desk loads its list when someone needs it and never on a timer: the whole
// list is over 1 MB, which counts against the database's monthly transfer. There is no DOM in this
// test environment, so the page is rendered once and its effects are run by hand.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CallDesk from "@/components/callDesk/CallDesk";

const effects = vi.hoisted(() => [] as (() => void | (() => void))[]);

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: () => void | (() => void)) => void effects.push(effect),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/call-desk",
  useRouter: () => ({ replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

const fetched = vi.fn(async () => Response.json({ rows: [] }));
let page: EventTarget & { visibilityState: string };
let win: EventTarget;
let cleanups: (() => void)[];

beforeEach(() => {
  vi.useFakeTimers();
  effects.length = 0;
  fetched.mockClear();
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  win = Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null, setItem: () => {} },
  });
  vi.stubGlobal("fetch", fetched);
  renderToStaticMarkup(createElement(CallDesk, { callerEmail: "staff@example.com" }));
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", page);
  cleanups = effects.map((run) => run()).filter((c) => typeof c === "function");
});

afterEach(() => {
  cleanups.forEach((clean) => clean());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the call desk's list", () => {
  it("loads once on open and not again however long the page stays open", async () => {
    await vi.advanceTimersByTimeAsync(8 * 60 * 60 * 1000);
    expect(fetched.mock.calls).toEqual([["/api/call-desk/queue", { cache: "no-store" }]]);
  });

  it("keeps a clock running, so calling hours still end on time", () => {
    expect(vi.getTimerCount()).toBe(1);
    cleanups.forEach((clean) => clean());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("loads again when someone comes back to it", () => {
    win.dispatchEvent(new Event("focus"));
    expect(fetched).toHaveBeenCalledTimes(2);
    page.dispatchEvent(new Event("visibilitychange"));
    expect(fetched).toHaveBeenCalledTimes(3);
  });

  it("does not load when the page is hidden", () => {
    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});
