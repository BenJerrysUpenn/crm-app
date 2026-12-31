// The step catalogue: which steps adding someone or offboarding them
// produces, in order, who does each one, and what each one waits for.
//
//   auto    the app does it: in the request, or later from the five-minute
//           check once its time or the step it waits for has come
//   worker  a system with a sign-in the agent Chrome holds (Square,
//           QuickBooks). `system`, `action` and `payload` say what to do;
//           `detail.lines` say how a manager does it by hand.
//   manual  a manager does it and ticks it
//
// What a step waits for is in its payload, so the page, the five-minute check
// and a tick all read the same rule (stepWait):
//   after       step keys that must be finished first
//   not_before  the instant it may run from
//   hold        true: a manager has to say go (releaseStep in execute.ts)
//
// Nothing in this file touches the database. lib/staffing/execute.ts runs
// the auto steps and applies the side effects of ticking one.
import type { LifecycleStep, Role, WorkerSystem } from "@/lib/types";
import type { PayType } from "@/lib/payroll/payType";
import { nyInputToIso } from "@/lib/coverage";
import { isManagerRole } from "@/lib/roles";

export const SQUARE_TEAM_URL = "https://app.squareup.com/dashboard/team";
export const SLACK_ADMIN_URL = "https://benandjerrys4-nsh6689.slack.com/admin";
export const QBO_EMPLOYEES_URL = "https://app.qbo.intuit.com/app/employees";
export const GOOGLE_GROUP = "upennscoops@withers-ventures.com";
export const GOOGLE_GROUP_URL =
  "https://groups.google.com/a/withers-ventures.com/g/upennscoops/members";
export const GOOGLE_ADMIN_URL = "https://admin.google.com/ac/users";

export const PAY_SCHEDULE_DEFAULT = "Every other Monday";
export const COMP_TYPES_DEFAULT: string[] = [
  "Regular Pay",
  "Overtime",
  "Paycheck Tips",
  "Travel Reimbursement",
  "Solo Close",
  "Catering Premium",
];

export const OFFBOARD_REASONS = ["Quit", "Let go", "No-show", "Seasonal", "Other"] as const;

// The outside systems a request can limit an invite, re-invite or offboarding
// to. Withers Time itself is always included.
export const SYSTEMS: WorkerSystem[] = ["square", "slack", "qbo", "google"];

/** A step is finished once it is done or skipped; a record closes when every step is. */
export function stepFinished(s: Pick<LifecycleStep, "status">): boolean {
  return s.status === "done" || s.status === "skipped";
}

/**
 * May a manager mark this step "Not needed"? Not final pay: skipping it would
 * let QuickBooks drop them out of the run that pays them.
 */
export function canSkip(s: Pick<LifecycleStep, "key">): boolean {
  return s.key !== "final_pay";
}

export type StepWait = { kind: "step"; label: string } | { kind: "time"; until: string } | { kind: "manager" };

/**
 * What `step` still waits for on its record, or null when it can go ahead. A
 * step named in `after` that the record does not have blocks: being stuck
 * shows on the page, while going early can drop someone out of their last pay
 * run.
 */
export function stepWait(
  step: Pick<LifecycleStep, "payload">,
  steps: Pick<LifecycleStep, "key" | "label" | "status">[],
  now: Date,
): StepWait | null {
  for (const key of (step.payload?.after as string[] | undefined) ?? []) {
    const first = steps.find((s) => s.key === key);
    if (!first || !stepFinished(first)) return { kind: "step", label: first?.label ?? key };
  }
  if (step.payload?.hold) return { kind: "manager" };
  const until = step.payload?.not_before as string | undefined;
  if (until && now.getTime() < new Date(until).getTime()) return { kind: "time", until };
  return null;
}

/**
 * 3am in Philadelphia on the morning after `day` (YYYY-MM-DD): the end of that
 * day's work. Someone closing on their last day can still clock out after
 * midnight.
 */
export function endOfWorkday(day: string): Date {
  const next = new Date(`${day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return new Date(nyInputToIso(`${next.toISOString().slice(0, 10)}T03:00`)!);
}

// The part of a step row (LifecycleStep) the catalogue decides; execute.ts
// writes it as the row, with seq from the step's position.
export type StepSpec = Pick<LifecycleStep, "key" | "mode" | "label" | "detail"> & {
  system?: WorkerSystem;
  action?: string;
  payload?: Record<string, unknown>;
};

// ---------------------------------------------------------------------------
// Adding someone, and re-inviting them
// ---------------------------------------------------------------------------

export type InviteForm = {
  legal_name: string;
  preferred_name: string | null;
  email: string;
  phone: string | null;
  role: Role;
  start_date: string | null; // YYYY-MM-DD
  pay_type: PayType | null;
  pay_rate: number | null; // an hour
  annual_salary: number | null;
  systems: WorkerSystem[];
  // Re-invite only: the existing profile.
  employee_id: string | null;
};

/** "December 31, 2026" for 2026-12-31. */
function longDate(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "long" });
}

const dollars = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

function payLine(f: InviteForm): string {
  if (f.annual_salary !== null) return `${dollars(f.annual_salary)} a year, 40 hours a week`;
  if (f.pay_rate !== null) return `${dollars(f.pay_rate)} an hour`;
  return "pay not entered on the form";
}

export function inviteSteps(f: InviteForm, kind: "onboarding" | "reinvite"): StepSpec[] {
  const name = f.legal_name;
  const manager = isManagerRole(f.role);
  const has = (s: WorkerSystem) => f.systems.includes(s);
  const steps: StepSpec[] = [
    {
      key: "withers_time_invite",
      mode: "auto",
      label: kind === "reinvite" ? "Withers Time: sign-in link sent again" : "Withers Time account",
      detail: { recipient: f.email },
    },
  ];

  if (f.annual_salary !== null) {
    steps.push({
      key: "salary_record",
      mode: "auto",
      label: "Salary recorded",
      detail: {},
      payload: { after: ["withers_time_invite"] },
    });
  }

  if (has("qbo")) {
    steps.push(
      {
        key: "qbo_create_employee",
        mode: "worker",
        system: "qbo",
        action: "create_employee",
        payload: {
          legal_name: name,
          email: f.email,
          phone: f.phone,
          hire_date: f.start_date,
          pay_type: f.pay_type,
          pay_rate: f.pay_rate,
          annual_salary: f.annual_salary,
          pay_schedule: PAY_SCHEDULE_DEFAULT,
          comp_types: COMP_TYPES_DEFAULT,
          role: f.role,
        },
        label: "QuickBooks employee record and pay",
        detail: {
          link: QBO_EMPLOYEES_URL,
          lines: [
            `Payroll, Employees, Add an employee. Search for ${f.email} first, in case they are already there.`,
            `${name}, first day worked ${f.start_date ? longDate(f.start_date) : "not entered on the form"}, ${payLine(f)}, paid every other Monday.`,
            `Turn on these pay types: ${COMP_TYPES_DEFAULT.join(", ")}.`,
            "Do this before a pay run is keyed: editing an employee mid-run wipes the Solo close cells already keyed.",
          ],
        },
      },
      {
        key: "qbo_invite_workforce",
        mode: "worker",
        system: "qbo",
        action: "invite_workforce",
        payload: { legal_name: name, email: f.email, after: ["qbo_create_employee"] },
        label: "QuickBooks Workforce invite",
        detail: {
          recipient: f.email,
          link: QBO_EMPLOYEES_URL,
          lines: [
            `Open ${name} in Employees and invite them to Workforce at ${f.email}.`,
            "They enter their Social Security number, date of birth, home address and bank details there themselves.",
          ],
        },
      },
    );
  }

  if (has("square")) {
    const permissions = manager ? "General Manager" : "Shift Leader";
    steps.push({
      key: "square_invite",
      mode: "worker",
      system: "square",
      action: "invite",
      payload: { full_name: name, email: f.email, phone: f.phone, role: f.role, permission_set: permissions },
      label: "Square team member and invite",
      detail: {
        recipient: f.email,
        link: SQUARE_TEAM_URL,
        lines: [
          `Team members, Add team member: ${name}, ${f.email}, ${payLine(f)}.`,
          `Pick the "${permissions}" permissions while adding them. Square makes their passcode, shown on their profile.`,
        ],
      },
    });
  }

  if (has("slack")) {
    const channels = ["#all-staff-updates", "#attendance-chat", ...(manager ? ["#managers-chat"] : [])];
    steps.push({
      key: "slack_invite",
      mode: "manual",
      label: "Slack invite",
      detail: {
        recipient: f.email,
        link: SLACK_ADMIN_URL,
        lines: [`Invite ${f.email} and add them to ${channels.join(", ")}.`],
      },
    });
  }

  if (has("google")) {
    steps.push({
      key: "google_group_add",
      mode: "manual",
      label: "Google group",
      detail: { recipient: f.email, link: GOOGLE_GROUP_URL, lines: [`Add ${f.email} to ${GOOGLE_GROUP}.`] },
    });
    if (manager && kind === "onboarding") {
      steps.push({
        key: "google_account_add",
        mode: "manual",
        label: "Google account for a manager",
        detail: {
          link: GOOGLE_ADMIN_URL,
          lines: [`Create their @withers-ventures.com account and have Google email the sign-in steps to ${f.email}.`],
        },
      });
    }
  }

  if (kind === "onboarding") {
    steps.push({
      key: "yolink_share",
      mode: "manual",
      label: "YoLink",
      detail: { lines: [`Share the home with ${f.email} from the YoLink phone app.`] },
    });
  }

  if (has("qbo")) {
    steps.push({
      key: "workforce_completed",
      mode: "manual",
      payload: { after: ["qbo_invite_workforce"] },
      label: "Workforce finished",
      detail: { link: QBO_EMPLOYEES_URL, lines: ["Tick when QuickBooks shows them ready to pay. Until then they can't be paid."] },
    });
  }

  return steps;
}

// ---------------------------------------------------------------------------
// Offboarding
// ---------------------------------------------------------------------------

/**
 * When an offboarding blocks the sign-in: 3am after the last day; at once, for
 * someone let go on the spot; or not until a manager says so.
 */
export const BLOCK_WHEN = ["last_day", "now", "hold"] as const;
export type BlockWhen = (typeof BLOCK_WHEN)[number];

export type OffboardingForm = {
  employee_id: string;
  employee_name: string;
  employee_email: string | null;
  employee_role: Role;
  last_day: string; // YYYY-MM-DD
  reason: string;
  reason_note: string | null;
  block_when: BlockWhen;
  systems: WorkerSystem[];
};

// Everything but a Google account is switched off, never deleted: a ban in
// Withers Time (deleting the person would delete their hours), Deactivate in
// Square and Slack, Terminated in QuickBooks. The order is the point: they can clock out of their
// last shift, their mail and files are saved before the Google account goes, and
// they stay on payroll until the final pay is in.
export function offboardingSteps(f: OffboardingForm): StepSpec[] {
  const name = f.employee_name;
  const has = (s: WorkerSystem) => f.systems.includes(s);
  const night = f.block_when === "now" ? {} : { not_before: endOfWorkday(f.last_day).toISOString() };
  const steps: StepSpec[] = [
    { key: "shifts_release", mode: "auto", label: "Shifts after the last day opened up", detail: {} },
    { key: "sign_in_block", mode: "auto", label: "Withers Time sign-in blocked", detail: {}, payload: f.block_when === "hold" ? { hold: true } : night },
    {
      key: "handover",
      mode: "manual",
      label: "Work files and ride receipts collected",
      detail: {
        lines: [
          "Before the last day, ask for anything they keep in their own Gmail, Drive or phone: training notes, spreadsheets, photos. We can't get to those once they leave.",
          "Get their Lyft or Uber ride report, and have them take the company card off those accounts.",
        ],
      },
    },
    {
      key: "papers",
      mode: "manual",
      label: "Paperwork saved",
      detail: { lines: ["Offer letter, resignation or termination note, I-9 and any food safety certificate, in their personnel file."] },
    },
  ];
  if (has("square")) {
    steps.push({
      key: "square_deactivate",
      mode: "worker",
      system: "square",
      action: "deactivate",
      payload: { full_name: name, email: f.employee_email, ...night },
      label: "Square deactivated",
      detail: {
        link: SQUARE_TEAM_URL,
        lines: [`Open ${name} in Team members, then the ⋯ menu, Deactivate. It can be undone.`],
      },
    });
  }
  if (has("slack")) {
    steps.push({
      key: "slack_deactivate",
      mode: "manual",
      label: "Slack deactivated",
      detail: {
        link: SLACK_ADMIN_URL,
        lines: [
          `Search for ${name} by name and deactivate every account you find. One person can have two.`,
          "Save anything you need from their messages first. Slack's free plan hides everything older than 90 days and deletes it after a year, and a direct message is visible only to the people in it.",
          "If they are the workspace's Primary Owner, they have to pass that on before Slack lets anyone deactivate them.",
        ],
      },
    });
  }
  if (has("google")) {
    const account = isManagerRole(f.employee_role) || f.employee_email?.endsWith("@withers-ventures.com");
    steps.push({
      key: "google_group_remove",
      mode: "manual",
      label: "Google group",
      detail: {
        link: GOOGLE_GROUP_URL,
        lines: [
          `Remove ${name} from ${GOOGLE_GROUP}.`,
          ...(account ? [] : ["If they also had a @withers-ventures.com account, copy its mail and files to a manager before deleting it."]),
        ],
      },
    });
    if (account) {
      steps.push(
        {
          key: "google_data_save",
          mode: "manual",
          label: "Google mail, files and calendar saved",
          detail: {
            link: GOOGLE_ADMIN_URL,
            lines: [
              "Mail: copy it to a manager with Data, Data import, Business Gmail. Check the number copied against the number in their mailbox. Spam, deleted mail and Google Chat are not copied.",
              "Files and calendar: transfer both to the same manager, and check that they arrived.",
              "Send new mail for their address to that manager.",
            ],
          },
        },
        {
          key: "google_account_delete",
          mode: "manual",
          payload: { after: ["google_data_save"] },
          label: "Google account deleted",
          detail: { link: GOOGLE_ADMIN_URL, lines: ["Google can bring it back for 20 days. After that it is gone for good."] },
        },
      );
    }
  }
  steps.push(
    {
      key: "yolink_remove",
      mode: "manual",
      label: "YoLink",
      detail: { lines: ["Remove them from the home in the YoLink phone app, if they were on it."] },
    },
    {
      key: "emails_check",
      mode: "manual",
      label: "Automatic emails checked for their address",
      detail: { lines: ["Ask Claude to search the code for their email address, so nothing we send bounces."] },
    },
    {
      key: "permits_check",
      mode: "manual",
      label: "Permits and licenses that name them checked",
      detail: { lines: ["Look at any event permit or food license that lists them as the person in charge."] },
    },
    {
      key: "final_pay",
      mode: "manual",
      label: "Final pay submitted",
      detail: {
        link: QBO_EMPLOYEES_URL,
        lines: [
          `Pay every hour worked through ${longDate(f.last_day)}, and any catering tips still held. The law requires it, even if they say not to.`,
          "Check for a punch left open on their last day first.",
        ],
      },
    },
  );
  if (has("qbo")) {
    steps.push({
      key: "qbo_terminate",
      mode: "manual",
      payload: { after: ["final_pay"] },
      label: "Terminated in QuickBooks",
      detail: {
        link: QBO_EMPLOYEES_URL,
        lines: [`Open ${name}, Employment details, and set the status to Terminated with last day ${longDate(f.last_day)}.`],
      },
    });
  }
  steps.push({
    key: "mark_inactive",
    mode: "auto",
    payload: { after: ["sign_in_block", "final_pay"] },
    label: "Off the team list",
    detail: {},
  });
  return steps;
}
