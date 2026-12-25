"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SCRUB_MAX_AGE_DAYS } from "@/lib/callDesk/compliance";
import { readRegistryFile, RegistryFileError, toBase64 } from "@/lib/callDesk/registryFile";
import { calendarDaysBetween, easternTodayYmd, fmtEasternDate } from "@/lib/dateFormat";

/** The copy in force for one area code: the newest dnc_registry_imports row. */
export type RegistryCopy = {
  area_code: string;
  obtained_on: string;
  numbers: number;
  our_matches: number;
};

/**
 * Load the national registry files (supabase/crm/022): the copies we hold and
 * their age, and one file picker that takes every area code's file at once.
 * The file's own date is when it was downloaded, and starts the 31-day clock.
 * `copies` is null when the load log could not be read.
 */
export default function RegistryImportForm({ copies }: { copies: RegistryCopy[] | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<{ ok: boolean; text: string }[]>([]);
  const today = easternTodayYmd();

  async function load(files: File[]) {
    setBusy(true);
    setLines([]);
    const say = (ok: boolean, text: string) =>
      setLines((prev) => [...prev, { ok, text }]);
    for (const file of files) {
      try {
        const obtained_on = easternTodayYmd(new Date(file.lastModified));
        for (const [area_code, bits] of await readRegistryFile(file)) {
          const res = await fetch("/api/call-desk/dnc/registry", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ area_code, obtained_on, bits: toBase64(bits) }),
          });
          const payload = await res.json().catch(() => ({}));
          if (res.ok)
            say(
              true,
              `${area_code} loaded: ${payload.numbers.toLocaleString()} numbers, ${payload.our_matches.toLocaleString()} of them in our contacts.`,
            );
          else say(false, `${file.name}: ${payload.error || `failed (${res.status})`}`);
        }
      } catch (err) {
        say(
          false,
          `${file.name}: ${err instanceof RegistryFileError ? err.message : "Could not reach the CRM."}`,
        );
      }
    }
    setBusy(false);
    router.refresh();
  }

  return (
    <section className="px-3 sm:px-6 pt-4 max-w-2xl">
      <h1 className="text-lg font-semibold text-slate-100">National Do Not Call list</h1>
      <p className="mt-1 text-xs text-slate-500">
        Download the full list for each area code from{" "}
        <a
          href="https://telemarketing.donotcall.gov"
          target="_blank"
          rel="noreferrer"
          className="text-sky-400 hover:text-sky-300 underline underline-offset-2"
        >
          telemarketing.donotcall.gov
        </a>
        , then choose all the files here. No need to unzip them. Do it every 4 weeks:
        a copy counts for {SCRUB_MAX_AGE_DAYS} days.
      </p>

      <ul className="mt-3 space-y-1 text-sm text-slate-300">
        {!copies && (
          <li className="text-rose-300">
            Could not read which copies we hold. Reload the page.
          </li>
        )}
        {copies?.length === 0 && <li className="text-amber-300">No copy loaded yet.</li>}
        {copies?.map((c) => {
          const left = SCRUB_MAX_AGE_DAYS - calendarDaysBetween(c.obtained_on, today);
          return (
            <li key={c.area_code}>
              {c.area_code}: {c.numbers.toLocaleString()} numbers, downloaded{" "}
              {fmtEasternDate(c.obtained_on)},{" "}
              <span className={left < 0 ? "text-amber-300" : "text-slate-500"}>
                {left < 0 ? "too old to use" : `good for ${left} more days`}
              </span>
            </li>
          );
        })}
      </ul>

      <label className="mt-4 min-h-[44px] w-full text-sm font-medium rounded-md bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-500 flex items-center justify-center cursor-pointer focus-within:ring-2 focus-within:ring-slate-300">
        {busy ? "Loading…" : "Choose the files"}
        <input
          type="file"
          multiple
          disabled={busy}
          className="sr-only"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) load(files);
          }}
        />
      </label>

      {lines.length > 0 && (
        <ul aria-live="polite" className="mt-3 space-y-1 text-sm">
          {lines.map((l, i) => (
            <li key={i} className={l.ok ? "text-emerald-200" : "text-rose-300"}>
              {l.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
