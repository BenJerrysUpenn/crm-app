// Parsing and validation of the invite / re-invite / offboard forms. Pure
// functions: a request body in, a typed form or an error string out.
import { normaliseRole, validEmail, validName } from "@/lib/team";
import { isDay } from "@/lib/controlBoard/settings";
import { parsePayType } from "@/lib/payroll/payType";
import type { Role, WorkerSystem } from "@/lib/types";
import { BLOCK_WHEN, SYSTEMS, type InviteForm, type OffboardingForm } from "./catalogue";

type Body = Record<string, unknown>;

function str(b: Body, k: string): string {
  const v = b[k];
  return typeof v === "string" ? v.trim() : "";
}
function optStr(b: Body, k: string): string | null {
  const s = str(b, k);
  return s || null;
}
function num(b: Body, k: string): number | null {
  const v = b[k];
  if (typeof v === "number" && !isNaN(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v))) return Number(v);
  return null;
}
function date(b: Body, k: string): string | null {
  const s = str(b, k);
  return isDay(s) ? s : null;
}
function uuid(b: Body, k: string): string | null {
  const s = str(b, k);
  return /^[0-9a-f-]{36}$/i.test(s) ? s : null;
}
// Unknown keys are dropped; a missing list means "every system".
function systems(b: Body): WorkerSystem[] {
  const v = b.systems;
  if (!Array.isArray(v)) return SYSTEMS;
  return SYSTEMS.filter((s) => v.includes(s));
}

export type Parsed<T> = { ok: true; form: T } | { ok: false; error: string };

export function parseInvite(
  b: Body,
  existing: { id: string; email: string | null } | null,
): Parsed<InviteForm> {
  const legal_name = validName(str(b, "legal_name"));
  if (!legal_name) return { ok: false, error: "Full name required (not an email)." };
  const em = validEmail(str(b, "email")) ?? (existing?.email ? existing.email.toLowerCase() : null);
  if (!em) return { ok: false, error: "Valid email required." };
  const start_date = date(b, "start_date");
  const role = normaliseRole(str(b, "role"));
  const pay_rate = num(b, "pay_rate");
  if (pay_rate !== null && pay_rate < 0) return { ok: false, error: "Pay rate cannot be negative." };
  const pay = parsePayType(b.pay_type);
  if (!pay.ok) return { ok: false, error: pay.error };
  const annual_salary = num(b, "annual_salary");
  if (annual_salary !== null && annual_salary <= 0) return { ok: false, error: "Salary must be more than zero." };
  if (annual_salary !== null && pay.value !== "salaried")
    return { ok: false, error: "Set pay to Salary to enter a yearly amount." };
  return {
    ok: true,
    form: {
      legal_name,
      preferred_name: optStr(b, "preferred_name"),
      email: em,
      phone: optStr(b, "phone"),
      role,
      start_date,
      pay_type: pay.value,
      pay_rate: pay.value === "salaried" ? null : pay_rate,
      annual_salary,
      systems: systems(b),
      employee_id: existing?.id ?? null,
    },
  };
}

export function parseOffboarding(
  b: Body,
  lookup: { name: string; email: string | null; role: Role } | null,
): Parsed<OffboardingForm> {
  const employee_id = uuid(b, "employee_id");
  if (!employee_id) return { ok: false, error: "Pick the person." };
  if (!lookup) return { ok: false, error: "No such team member." };
  const last_day = date(b, "last_day");
  if (!last_day) return { ok: false, error: "Last day required (YYYY-MM-DD)." };
  const reason = str(b, "reason");
  if (!reason) return { ok: false, error: "Reason required." };
  return {
    ok: true,
    form: {
      employee_id,
      employee_name: lookup.name,
      employee_email: lookup.email,
      employee_role: lookup.role,
      last_day,
      reason,
      reason_note: optStr(b, "reason_note"),
      block_when: BLOCK_WHEN.find((w) => w === b.block_when) ?? "last_day",
      systems: systems(b),
    },
  };
}

export { uuid as parseUuid };
