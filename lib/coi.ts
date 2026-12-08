// Certificate of Insurance (COI) — the pure half.
//
// bj-finance #343 (CH-10) built the first COI widget; withers-ventures-home
// #795 turns it into a request button: the CRM writes a `coi_requests` row
// (supabase/crm/015_coi_requests.sql), a worker on the Dell fills The
// Hartford's certificate form, waits for the certificate at admin@ and drafts
// the reply on the deal's thread. Nothing is sent to the customer by anyone
// but the human.
//
// Nothing here touches Supabase or React. Given a deal row it answers:
//
//   1. Where does this deal stand on its COI?          -> coiStatus()
//   2. What does Hartford's form get, pre-filled?       -> buildCoiAnswers()
//   3. Is the form ready to send, and if not, why not?  -> coiAnswerProblems()
//   4. What do the button and the popup say about the newest request?
//      -> coiButton(), coiProgressLines()
//
// The status logic is the CRM-side twin of the production conformance check
// `revive.coi_required_unsent` in Catering-Manager health/conformance.sql:
//   coi_required = 1 AND coi_sent_at IS NULL AND event_date in [today, +14d].
// Keeping the 14-day window identical here means the button colour the human
// sees and the red row the instrument raises in prod are the same fact.
//
// The DB columns this reads (Catering-Manager migrations/pg_schema.sql):
//   coi_required INTEGER (0/1, nullable) — the requirement gate
//   coi_sent_at  TEXT (ISO timestamp, nullable) — NULL until the COI is sent
//   venue_name / company — the certificate holder
//   venue_address, else billing_* — the holder's address

import type { Deal } from "@/lib/types";

/** How close an event has to be for an unsent-COI to count as urgent. Kept
 *  identical to the prod conformance window so the CRM and the instrument
 *  agree on what "at risk" means. */
export const COI_URGENT_WINDOW_DAYS = 14;

export type CoiStatus =
  | "not_required" // coi_required is not set
  | "sent" // coi_sent_at is stamped
  | "needed" // required, unsent, event not inside the urgent window
  | "needed_urgent"; // required, unsent, event within COI_URGENT_WINDOW_DAYS

/** Parse a stored "YYYY-MM-DD" event_date into whole days from `today`
 *  (also "YYYY-MM-DD"). Both are treated as calendar dates in the same zone —
 *  the stored value is already Eastern-local — so this is pure date
 *  arithmetic with no timezone shift. Returns null when either is unparseable.
 *
 *  Deliberately separate from lib/dateFormat.ts `daysUntilEvent`: that one reads
 *  the clock itself (takes a `Date now`), while this takes `today` as a required
 *  argument so the COI decision has no clock dependency of its own — the panel
 *  reads Eastern-today once and hands the same value to both this and the status.
 *  Keeping that contract is why the two are not merged. */
export function daysUntil(
  eventDate: string | null | undefined,
  today: string,
): number | null {
  const ev = parseYmd(eventDate);
  const now = parseYmd(today);
  if (ev === null || now === null) return null;
  const MS = 24 * 60 * 60 * 1000;
  return Math.round((ev - now) / MS);
}

/** The stored calendar-date shape: a leading "YYYY-MM-DD", as its digit
 *  groups. */
function matchYmd(
  s: string | null | undefined,
): [year: string, month: string, day: string] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((s ?? "").trim());
  return m ? [m[1], m[2], m[3]] : null;
}

function parseYmd(s: string | null | undefined): number | null {
  const ymd = matchYmd(s);
  if (!ymd) return null;
  const [y, mo, d] = ymd;
  const t = Date.UTC(Number(y), Number(mo) - 1, Number(d));
  return Number.isNaN(t) ? null : t;
}

/** Where this deal stands on its COI, measured from `today` ("YYYY-MM-DD",
 *  Eastern — the caller reads the clock). */
export function coiStatus(deal: Deal, today: string): CoiStatus {
  if (deal.coi_required !== 1) return "not_required";
  if (deal.coi_sent_at && deal.coi_sent_at.trim() !== "") return "sent";
  const d = daysUntil(deal.event_date, today);
  if (d !== null && d >= 0 && d <= COI_URGENT_WINDOW_DAYS) return "needed_urgent";
  return "needed";
}

/** The exact patch written to `deals` when a COI is marked sent, and when that
 *  mark is cleared (Undo). `value` is the ISO timestamp to stamp into
 *  coi_sent_at, or null to clear it; `now` is the write time for updated_at.
 *  Extracted from the panel so the write contract is unit-testable and the DB
 *  update and the optimistic local echo cannot drift — one source for both
 *  (the same shape as buildStagePatch in lib/dealUpdate.ts). Stamping a value
 *  clears the prod conformance red `revive.coi_required_unsent`; clearing it
 *  (null) re-opens that red. */
export type CoiSentPatch = { coi_sent_at: string | null; updated_at: string };

export function buildCoiSentPatch(
  value: string | null,
  now: string,
): CoiSentPatch {
  return { coi_sent_at: value, updated_at: now };
}


// ---------------------------------------------------------------------------
// The request: Hartford's own form, as the `answers` jsonb of a coi_requests
// row. The Dell worker (withers-ventures-home agent-chrome/coi-worker) reads
// exactly this shape and types each value into Hartford's Business Service
// Center, so every option value below is Hartford's own wording.
// ---------------------------------------------------------------------------

/** Who the certificate holder is to us, as Hartford's form names the choices. */
export const COI_HOLDER_TYPES = [
  { value: "LandorProp", label: "Landlord or property manager" },
  { value: "Vendor", label: "Vendor" },
  { value: "WeLease", label: "Lessor (we lease from them)" },
  { value: "Franchisee", label: "Franchisor" },
  { value: "GovEntity", label: "Government entity" },
  { value: "Other", label: "Other" },
] as const;

export type CoiHolderType = (typeof COI_HOLDER_TYPES)[number]["value"];

export const JOB_DESCRIPTION_WORDING = "Job Description / Contract Number";
export const CUSTOM_WORDING = "Custom Wording";

/** The wording Hartford can put on the certificate, in its form's order. */
export const COI_WORDING_OPTIONS = [
  "Additional Insured",
  "Waiver of Subrogation",
  "Notice of Cancelation",
  "Primary and Non-Contributory",
  "ATIMA (as Their Interests May Appear) and/or ISAOA (it's Successors and/or Assigns)",
  JOB_DESCRIPTION_WORDING,
  CUSTOM_WORDING,
] as const;

export type CoiWording = (typeof COI_WORDING_OPTIONS)[number];

/** Hartford prints the holder's name on up to three lines of this many characters. */
export const HOLDER_LINE_MAX = 39;
export const HOLDER_LINES_MAX = 3;

/** The two-letter codes Hartford's state picker offers: the states and DC. */
export const US_STATES = [
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "HI", "ID",
  "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO",
  "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA",
  "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
] as const;

export type CoiAnswers = {
  written_contract: boolean;
  holder_type: CoiHolderType;
  /** Empty means "I don't require any wording". */
  wording: CoiWording[];
  /** One line; a string only when JOB_DESCRIPTION_WORDING is in `wording`. */
  job_description: string | null;
  /** A string only when CUSTOM_WORDING is in `wording`. */
  custom_wording: string | null;
  /** 1 to 3 lines of at most 39 characters, the first non-empty. */
  holder_name: string[];
  street: string;
  city: string;
  /** Two-letter code. */
  state: string;
  /** "12345" or "12345-6789". */
  zip: string;
};

export type CoiAddress = Pick<CoiAnswers, "street" | "city" | "state" | "zip">;

/** The form pre-filled from a deal: holder from the venue name, else the
 *  company; address from the venue address, else the billing address; and the
 *  defaults Alina took on #795 (written contract yes, holder Other, Additional
 *  Insured only). Every value stays editable in the popup. */
export function buildCoiAnswers(deal: Deal): CoiAnswers {
  const holder = firstNonEmpty(deal.venue_name, deal.company) ?? "";
  return {
    written_contract: true,
    holder_type: "Other",
    wording: ["Additional Insured"],
    job_description: null,
    custom_wording: null,
    holder_name: wrapHolderName(holder),
    ...coiAddressFromDeal(deal),
  };
}

/** The venue address when there is one, else the billing address. The two are
 *  never mixed: a part the chosen address lacks stays empty for the human. */
export function coiAddressFromDeal(deal: Deal): CoiAddress {
  const venue = firstNonEmpty(deal.venue_address);
  if (venue) return parseUsAddress(venue);
  const state = (deal.billing_state ?? "").trim();
  return {
    street: (deal.billing_street ?? "").trim(),
    city: (deal.billing_city ?? "").trim(),
    state: isUsState(state) ? state.toUpperCase() : state,
    zip: normalizeZip((deal.billing_zip ?? "").trim()),
  };
}

/** Split a holder name onto Hartford's lines at word boundaries. A word
 *  longer than a line is cut; text that does not fit on three lines stays on
 *  the third, over length, so the popup flags it instead of dropping it. */
export function wrapHolderName(name: string): string[] {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (let word of words) {
    if (line !== "" && line.length + 1 + word.length <= HOLDER_LINE_MAX) {
      line += ` ${word}`;
      continue;
    }
    if (line !== "") lines.push(line);
    while (word.length > HOLDER_LINE_MAX) {
      lines.push(word.slice(0, HOLDER_LINE_MAX));
      word = word.slice(HOLDER_LINE_MAX);
    }
    line = word;
  }
  if (line !== "" || lines.length === 0) lines.push(line);
  if (lines.length <= HOLDER_LINES_MAX) return lines;
  return [
    ...lines.slice(0, HOLDER_LINES_MAX - 1),
    lines.slice(HOLDER_LINES_MAX - 1).join(" "),
  ];
}

const ZIP_RE = /\b(\d{5})(?:-?(\d{4}))?\s*$/;

/** "19003-2405" and "190032405" -> "19003-2405"; "18901" stays; anything else
 *  is returned as given, for the popup to flag. */
export function normalizeZip(zip: string): string {
  const m = /^(\d{5})(?:-?(\d{4}))?$/.exec(zip.trim());
  if (!m) return zip.trim();
  return m[2] ? `${m[1]}-${m[2]}` : m[1];
}

export function isUsState(s: string): boolean {
  return isStateCode(s.trim().toUpperCase());
}

// Exact, upper case: inside a typed address "In" or "Me" is a word, not a state.
function isStateCode(word: string): boolean {
  return (US_STATES as readonly string[]).includes(word);
}

/** Read a one-line US address the way staff type them into venue_address:
 *  "street[, more street], city, ST[ extra] zip". Whatever comes after the
 *  state other than the ZIP ("Suite 200") belongs to the street line. A part
 *  that cannot be found is left empty rather than guessed: with no state, the
 *  whole address before the ZIP is the street and the city is empty. */
export function parseUsAddress(raw: string): CoiAddress {
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  let zip = "";
  if (parts.length > 0) {
    const last = parts.length - 1;
    const m = ZIP_RE.exec(parts[last]);
    if (m && (last > 0 || m.index > 0)) {
      zip = m[2] ? `${m[1]}-${m[2]}` : m[1];
      parts[last] = parts[last].slice(0, m.index).trim();
      if (parts[last] === "") parts.pop();
    }
  }
  // The state: a two-letter code opening or closing a part after the first.
  for (let i = parts.length - 1; i >= 1; i--) {
    const words = parts[i].split(/\s+/);
    const first = words[0];
    const lastWord = words[words.length - 1];
    if (isStateCode(first)) {
      const extra = words.slice(1).join(" ");
      const city = i >= 2 ? parts[i - 1] : "";
      const streetParts = parts.slice(0, i >= 2 ? i - 1 : i);
      return {
        street: joinStreet(streetParts, extra),
        city,
        state: first.toUpperCase(),
        zip,
      };
    }
    if (words.length > 1 && isStateCode(lastWord)) {
      return {
        street: joinStreet(parts.slice(0, i), ""),
        city: words.slice(0, -1).join(" "),
        state: lastWord.toUpperCase(),
        zip,
      };
    }
  }
  return { street: parts.join(", "), city: "", state: "", zip };
}

function joinStreet(parts: string[], extra: string): string {
  return [parts.join(", "), extra].filter(Boolean).join(" ");
}

/** What stops the form going to Hartford, in plain words; empty when ready. */
export function coiAnswerProblems(a: CoiAnswers): string[] {
  const problems: string[] = [];
  const lines = a.holder_name;
  if ((lines[0] ?? "").trim() === "") {
    problems.push("Holder name: the first line is empty.");
  }
  if (lines.length > HOLDER_LINES_MAX) {
    problems.push(`Holder name: Hartford takes at most ${HOLDER_LINES_MAX} lines.`);
  }
  lines.forEach((line, i) => {
    const n = line.trim().length;
    if (n > HOLDER_LINE_MAX) {
      problems.push(
        `Holder name line ${i + 1} has ${n} characters; Hartford takes ${HOLDER_LINE_MAX}.`,
      );
    }
  });
  if (a.street.trim() === "") problems.push("Street address is empty.");
  if (a.city.trim() === "") problems.push("City is empty.");
  if (!isUsState(a.state)) {
    problems.push("State: pick the two-letter state.");
  }
  if (!/^\d{5}(-\d{4})?$/.test(a.zip.trim())) {
    problems.push("ZIP: 5 digits, or 5 and 4 like 19003-2405.");
  }
  if (!COI_HOLDER_TYPES.some((t) => t.value === a.holder_type)) {
    problems.push("Pick who the certificate holder is.");
  }
  if (a.wording.some((w) => !(COI_WORDING_OPTIONS as readonly string[]).includes(w))) {
    problems.push("Wording: one of the ticked choices is not one Hartford offers.");
  }
  if (a.wording.includes(JOB_DESCRIPTION_WORDING) && !(a.job_description ?? "").trim()) {
    problems.push("Job description / contract number is ticked but empty.");
  }
  if (a.wording.includes(CUSTOM_WORDING) && !(a.custom_wording ?? "").trim()) {
    problems.push("Custom wording is ticked but empty.");
  }
  return problems;
}

/** The answers with one wording box ticked or unticked. */
export function withWording(a: CoiAnswers, w: CoiWording, on: boolean): CoiAnswers {
  const rest = a.wording.filter((x) => x !== w);
  return { ...a, wording: on ? [...rest, w] : rest };
}

/** The answers with holder-name line `i` (0-based) set, adding empty lines
 *  before it as needed. */
export function withHolderLine(a: CoiAnswers, i: number, value: string): CoiAnswers {
  const lines = [...a.holder_name];
  while (lines.length <= i) lines.push("");
  lines[i] = value;
  return { ...a, holder_name: lines };
}

/** The answers exactly as they are stored: trimmed, empty name lines dropped,
 *  wording in Hartford's order, the job line on one line, and the two texts
 *  null unless their box is ticked. */
export function finalizeCoiAnswers(a: CoiAnswers): CoiAnswers {
  const wording = COI_WORDING_OPTIONS.filter((w) => a.wording.includes(w));
  const job = (a.job_description ?? "").replace(/\s+/g, " ").trim();
  const custom = (a.custom_wording ?? "").trim();
  return {
    written_contract: a.written_contract,
    holder_type: a.holder_type,
    wording,
    job_description: wording.includes(JOB_DESCRIPTION_WORDING) ? job : null,
    custom_wording: wording.includes(CUSTOM_WORDING) ? custom : null,
    holder_name: a.holder_name.map((l) => l.trim()).filter(Boolean),
    street: a.street.trim(),
    city: a.city.trim(),
    state: a.state.trim().toUpperCase(),
    zip: normalizeZip(a.zip),
  };
}

// ---------------------------------------------------------------------------
// A request's progress, as the button and the popup tell it.
// ---------------------------------------------------------------------------

export type CoiRequestStatus =
  | "pending"
  | "submitting"
  | "waiting_certificate"
  | "drafted"
  | "failed"
  | "cancelled";

/** A coi_requests row (supabase/crm/015_coi_requests.sql). */
export type CoiRequestRow = {
  id: number;
  deal_id: number;
  status: CoiRequestStatus;
  answers: CoiAnswers;
  requested_by: string | null;
  requested_at: string;
  claimed_at: string | null;
  submitted_at: string | null;
  hartford_outcome: "instant" | "review" | null;
  certificate_message_id: string | null;
  certificate_received_at: string | null;
  draft_message_id: string | null;
  drafted_at: string | null;
  error: string | null;
  attempts: number;
  updated_at: string;
};

/** The statuses the one-open-request-per-deal index covers. */
export const OPEN_COI_STATUSES: readonly CoiRequestStatus[] = [
  "pending",
  "submitting",
  "waiting_certificate",
];

/** The statuses a manager may cancel from (the 015 update policy). */
export const CANCELLABLE_COI_STATUSES: readonly CoiRequestStatus[] = [
  "pending",
  "waiting_certificate",
];

export function isOpenCoiRequest(r: CoiRequestRow | null): boolean {
  return r !== null && OPEN_COI_STATUSES.includes(r.status);
}

export function canCancelCoiRequest(r: CoiRequestRow | null): boolean {
  return r !== null && CANCELLABLE_COI_STATUSES.includes(r.status);
}

const STAGE_LABEL: Record<CoiRequestStatus, string | null> = {
  pending: "Requested",
  submitting: "Sending to Hartford",
  waiting_certificate: "Waiting for Hartford",
  drafted: "Draft ready in Gmail",
  failed: "Failed: open to retry",
  cancelled: null,
};

export type CoiButton = {
  /** Red while a certificate is still needed, green once it is marked sent. */
  tone: "red" | "green";
  label: string;
};

/** The deal page's one COI button; null when the deal needs no certificate
 *  (the rule the old panel used: coi_required = 1). */
export function coiButton(
  status: CoiStatus,
  latest: CoiRequestRow | null,
): CoiButton | null {
  if (status === "not_required") return null;
  const base = "Certificate of Insurance";
  if (status === "sent") return { tone: "green", label: `${base}: sent` };
  const stage = latest ? STAGE_LABEL[latest.status] : null;
  return { tone: "red", label: stage ? `${base}: ${stage}` : base };
}

/** The newest request's progress, one plain line per step reached, oldest
 *  first. `fmt` renders a timestamp (the popup passes fmtEasternDateTime). */
export function coiProgressLines(
  r: CoiRequestRow,
  fmt: (iso: string) => string,
): string[] {
  const lines: string[] = [];
  lines.push(
    `Requested ${fmt(r.requested_at)}${r.requested_by ? ` by ${r.requested_by}` : ""}.`,
  );
  if (r.status === "pending") {
    lines.push("Waiting for the office computer to pick it up.");
  }
  if (r.status === "submitting") {
    lines.push("The office computer is filling in Hartford's form.");
  }
  if (r.submitted_at) {
    lines.push(
      r.hartford_outcome === "review"
        ? `Sent to Hartford ${fmt(r.submitted_at)}. Hartford is reviewing the wording; this can take hours to days.`
        : `Sent to Hartford ${fmt(r.submitted_at)}.`,
    );
  }
  if (r.status === "waiting_certificate") {
    lines.push("Waiting for the certificate email from Hartford.");
  }
  if (r.certificate_received_at) {
    lines.push(`Certificate received ${fmt(r.certificate_received_at)}.`);
  }
  if (r.status === "drafted") {
    lines.push(
      `Draft reply ready${r.drafted_at ? ` ${fmt(r.drafted_at)}` : ""}: open Gmail Drafts, check it, send it, then press Mark COI sent.`,
    );
  }
  if (r.status === "failed") {
    lines.push(
      `It failed: ${r.error ?? "no reason recorded"}. Check the fields and press Request COI to try again.`,
    );
  }
  if (r.status === "cancelled") {
    lines.push(`Cancelled ${fmt(r.updated_at)}.`);
  }
  return lines;
}

function firstNonEmpty(...vals: (string | null | undefined)[]): string | null {
  for (const v of vals) {
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  return null;
}
