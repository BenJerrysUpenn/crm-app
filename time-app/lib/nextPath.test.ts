// Where sign-in sends you back to (lib/nextPath.ts).   npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { loginSearch, safeNext } from "./nextPath.ts";

test("safeNext keeps a page on this site, with its query", () => {
  assert.equal(safeNext("/payroll/utilities/abc"), "/payroll/utilities/abc");
  assert.equal(safeNext("/schedule?week=2026-12-28"), "/schedule?week=2026-12-28");
});

test("safeNext never leaves the site, and never opens an API or the login page", () => {
  for (const raw of [null, "", "payroll", "https://evil.example/x", "//evil.example/x", "/\\evil.example/x", "/\t/evil.example", "//", "javascript:alert(1)", "/api/logout", "/auth/confirm?x=1", "/login", "/login?next=/login", "/x/../api/logout", "/.//evil.example/x", "/x/..//evil.example/x", "/%2e//evil.example/x", "/./\\evil.example/x"])
    assert.equal(safeNext(raw), "/", String(raw));
});

test("loginSearch carries the page, and nothing for the home page", () => {
  assert.equal(loginSearch("/payroll/utilities/abc", "?a=1&b=2"), "?next=%2Fpayroll%2Futilities%2Fabc%3Fa%3D1%26b%3D2");
  assert.equal(loginSearch("/", ""), "");
  assert.equal(loginSearch("/api/shifts", ""), "");
});
