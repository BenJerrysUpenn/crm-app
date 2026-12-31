// My account tells staff what saving a phone number agrees to, next to the
// phone field (withers-ventures-home #986). The public texts page
// (lib/outreach/textsPage.ts at the repo root) says that is how staff agree.
//
//   npm test        (node --test; Node runs TypeScript directly)

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadAppModule, startFakeSupabase } from "./testing/fakeSupabase.ts";

const require = createRequire(import.meta.url);
const { AppRouterContext } = require("next/dist/shared/lib/app-router-context.shared-runtime.js") as {
  AppRouterContext: import("react").Context<unknown>;
};

startFakeSupabase({});
const { default: AccountForm } = await loadAppModule<{ default: unknown }>("components/AccountForm.tsx");

test("the form that saves a phone number says what saving it agrees to", () => {
  const html = renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: { refresh: () => {} } },
      createElement(AccountForm as never, {
        initialName: "Sam Lee",
        initialPhone: "",
        profileId: "00000000-0000-0000-0000-00000000000b",
        role: "employee",
        initialPrefs: {},
      } as never),
    ),
  );
  const form = html.split("</form>")[0];
  assert.match(form, /Phone \(for text alerts\)/);
  assert.match(form, /you agree to get texts from Ben &amp; Jerry(&#x27;|')s Philadelphia \(Withers Ventures LLC\) about your\s+shifts\./);
  assert.match(form, /Message and data rates may apply\. Reply STOP to stop\./);
  assert.match(form, /href="https:\/\/benjerryphilly\.com\/texts"/);
});
