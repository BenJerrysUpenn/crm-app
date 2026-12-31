"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import ClockinRemindersAdmin, { type ReminderWithAcks } from "@/components/ClockinRemindersAdmin";
import StoreHoursAdmin from "@/components/StoreHoursAdmin";
import type { Profile, Location, ShiftType, StoreHours, StoreHoursException, StoreHoursSeason } from "@/lib/types";
import type { Holiday } from "@/lib/holidays";
import type { AppSettings } from "@/lib/settings";
import { usableName, validateFullName } from "@/lib/profileName";
import { PAY_TYPE_LABELS, PAY_TYPES } from "@/lib/payroll/payType";
import { assignableRoles, canEditProfile } from "@/lib/roles";
import type { Role } from "@/lib/types";
import {
  ARCHIVE_NEEDS_MIGRATION,
  archiveColumnReady,
  archiveConfirmMessage,
  archiveName,
  archivePatch,
  archivedToggleLabel,
  isArchived,
  splitArchived,
} from "@/lib/teamArchive";
import { useUndo } from "./UndoProvider";
import { send } from "@/lib/undo";

const ROLE_LABELS: Record<Role, string> = {
  employee: "Employee",
  manager: "Manager",
  owner: "Owner",
};

// What the Team page sends to PATCH /api/profiles/:id. archived_at is sent as
// true (archive now, the server stamps the time) or null (unarchive).
type ProfilePatch = Partial<Omit<Profile, "archived_at">> & { archived_at?: true | null };

export default function TeamAdmin({
  viewerRole,
  employees,
  locations,
  emailById,
  settings,
  shiftTypes,
  reminders,
  employeeCount,
  storeHours,
  storeExceptions,
  storeSeasons = [],
  storeHoursReady,
  holidays,
}: {
  // The signed-in person's role. Decides which roles the forms offer and
  // which rows are read-only (a manager cannot edit an owner).
  viewerRole: Role;
  employees: Profile[];
  locations: Location[];
  emailById: Record<string, string>;
  settings: AppSettings;
  shiftTypes: ShiftType[];
  reminders: ReminderWithAcks[];
  employeeCount: number;
  storeHours: StoreHours[];
  storeExceptions: StoreHoursException[];
  /** Store-hours seasons (migration 47); none before it. */
  storeSeasons?: StoreHoursSeason[];
  storeHoursReady: boolean;
  holidays: Holiday[];
}) {
  const router = useRouter();
  const [savingId, setSavingId] = useState<string | null>(null);
  // What the last save did to the schedule: "3 upcoming shifts are now open".
  const [notice, setNotice] = useState<string | null>(null);

  // Add-employee form state. Open by clicking the "+ Add employee" button.
  const [addOpen, setAddOpen] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addErr, setAddErr] = useState<string | null>(null);
  const [addOk, setAddOk] = useState<string | null>(null);
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newRole, setNewRole] = useState<Role>("employee");
  const viewer = { role: viewerRole };
  const roleOptions = assignableRoles(viewer);
  const [newRate, setNewRate] = useState<string>("");

  // Archived people (profiles.archived_at set, migration 32) sit below the
  // table, hidden until the manager asks for them. Before migration 32 the
  // column is absent, nobody reads as archived, and Archive says so.
  const { current, archived } = splitArchived(employees);
  const archiveReady = archiveColumnReady(employees);
  const [showArchived, setShowArchived] = useState(false);

  // Returns the server's message when a save is refused, or null when it stuck.
  // Most edits here cannot be refused, but pay type, On schedule and archive
  // read their answer back, so a refused save never leaves the row showing a value the
  // database does not have.
  async function saveProfile(id: string, patch: ProfilePatch): Promise<string | null> {
    setSavingId(id);
    const res = await fetch(`/api/profiles/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    setSavingId(null);
    router.refresh();
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      setNotice(typeof body.notice === "string" ? body.notice : null);
      return null;
    }
    return body.error ?? `Save failed (${res.status}).`;
  }

  async function addEmployee() {
    setAddErr(null);
    setAddOk(null);
    const email = newEmail.trim();
    if (!email || !email.includes("@")) {
      setAddErr("Enter a valid email.");
      return;
    }
    const name = validateFullName(newName);
    if (!name.ok) {
      setAddErr(name.error);
      return;
    }
    setAddBusy(true);
    const res = await fetch("/api/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        full_name: name.name,
        role: newRole,
        phone: newPhone,
        hourly_rate: newRate ? Number(newRate) : undefined,
      }),
    });
    setAddBusy(false);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setAddErr(body.error ?? `Failed (${res.status}).`);
      return;
    }
    const supabaseSent =
      body.delivery === "supabase"
        ? " (sent by Supabase; needs the redirect URL allowed in Supabase Auth settings)"
        : "";
    setAddOk(
      `Invite emailed to ${email}. They'll set a password from the link and then appear here.${supabaseSent}`,
    );
    setNewEmail("");
    setNewName("");
    setNewPhone("");
    setNewRole("employee");
    setNewRate("");
    router.refresh();
  }

  // Resend a sign-in link to someone who already has an account.
  async function resendInvite(id: string): Promise<string> {
    const res = await fetch(`/api/profiles/${id}/invite`, { method: "POST" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return body.error ?? `Failed (${res.status}).`;
    return `Invite emailed to ${body.email}.`;
  }

  return (
    <div className="space-y-8">
      {/* As wide as the staff table needs, centred, and no wider. On a phone
          the table box scrolls sideways instead. */}
      <section className="mx-auto w-fit max-w-full">
        <div className="flex items-start justify-between mb-1 gap-3">
          <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Team</h1>
          <button
            type="button"
            onClick={() => { setAddOpen((v) => !v); setAddErr(null); setAddOk(null); }}
            className="text-xs rounded-md bg-emerald-500 text-slate-950 font-medium px-3 py-1.5 hover:bg-emerald-400"
          >
            {addOpen ? "Cancel" : "+ Add employee"}
          </button>
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-400 mb-4 max-w-prose">
          Use the button above to invite a new person by email. They get a link
          to set their password, and then they appear in the list below. Use
          Resend invite if the link expired. <strong>Pay</strong> is salaried or
          hourly: the payroll sheet prints &ldquo;salary&rdquo; instead of hours
          for a salaried person. <strong>On schedule</strong> shows someone on the
          schedule and availability; <strong>Archive</strong> takes them off
          everything, this list included, and deletes nothing. Anyone marked
          Name missing needs their full name typed into the Name box.
        </p>
        {addOpen && (
          <form
            onSubmit={(ev) => { ev.preventDefault(); addEmployee(); }}
            className="mb-4 max-w-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3 space-y-2"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="email"
                required
                placeholder="email (required)"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                className="text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1"
              />
              <input
                type="text"
                required
                autoComplete="off"
                placeholder="full name (required)"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1"
              />
              <input
                type="tel"
                placeholder="phone (for SMS)"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                className="text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1"
              />
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as Role)}
                className="text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1"
              >
                {roleOptions.map((r) => (
                  <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                ))}
              </select>
              <input
                type="number"
                step="0.01"
                placeholder="hourly rate"
                value={newRate}
                onChange={(e) => setNewRate(e.target.value)}
                className="text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1"
              />
            </div>
            {addErr && <div className="text-xs text-rose-500">{addErr}</div>}
            {addOk && <div className="text-xs text-emerald-500">{addOk}</div>}
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={addBusy}
                className="text-xs rounded-md bg-emerald-500 text-slate-950 font-medium px-3 py-1.5 hover:bg-emerald-400 disabled:opacity-50"
              >
                {addBusy ? "Inviting…" : "Send invite"}
              </button>
            </div>
          </form>
        )}
        {notice && (
          <div role="status" className="mb-3 rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-sm text-amber-900 dark:text-amber-200 flex items-start justify-between gap-3">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} className="text-xs text-amber-700 dark:text-amber-300 hover:underline shrink-0">Dismiss</button>
          </div>
        )}
        <div className="relative bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-100 dark:bg-slate-800/60 text-slate-600 dark:text-slate-400 text-xs">
              <tr>
                <th className="text-left px-3 py-2">Email</th>
                <th className="text-left px-3 py-2">Name</th>
                <th className="text-left px-3 py-2">Phone</th>
                <th className="text-left px-3 py-2">Role</th>
                <th className="text-right px-3 py-2">Rate $/h</th>
                <th className="text-left px-3 py-2">Pay</th>
                <th
                  className="text-center px-3 py-2 whitespace-nowrap"
                  title="On the schedule, availability, the staff pickers and the payroll roster. Unticking this does NOT end anyone's access: only banning their login does."
                >
                  On schedule
                </th>
                <th className="text-left px-3 py-2" title="Drives their own car to events. After each event they work, Slack asks them for their mileage.">
                  Has a car
                </th>
                <th className="text-left px-3 py-2">Invite</th>
                <th className="px-3 py-2"><span className="sr-only">Archive</span></th>
              </tr>
            </thead>
            <tbody>
              {current.map((e) => (
                <EmployeeRow key={e.id} e={e} email={emailById[e.id] ?? ""} saving={savingId === e.id} archiveReady={archiveReady} editable={canEditProfile(viewer, e)} roleOptions={roleOptions} onSave={saveProfile} onResend={resendInvite} />
              ))}
            </tbody>
            {showArchived && archived.length > 0 && (
              <tbody>
                <tr className="border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40">
                  <th colSpan={10} className="text-left px-3 py-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                    Archived
                  </th>
                </tr>
                {archived.map((e) => (
                  <EmployeeRow key={e.id} e={e} email={emailById[e.id] ?? ""} saving={savingId === e.id} archiveReady={archiveReady} editable={canEditProfile(viewer, e)} roleOptions={roleOptions} onSave={saveProfile} onResend={resendInvite} />
                ))}
              </tbody>
            )}
          </table>
        </div>
        {archived.length > 0 && (
          <div className="mt-2">
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
            >
              {archivedToggleLabel(archived.length, showArchived)}
            </button>
          </div>
        )}
      </section>

      <div className="mx-auto max-w-4xl space-y-8">
        <ClockinRemindersAdmin
          reminders={reminders}
          employees={employees.filter((e) => e.active)}
          employeeCount={employeeCount}
        />

        <StoreHoursAdmin
          hours={storeHours}
          exceptions={storeExceptions}
          seasons={storeSeasons}
          holidays={holidays}
          ready={storeHoursReady}
        />

        <ShiftTypesSection shiftTypes={shiftTypes} />

        <LocationSection locations={locations} />

        <SettingsSection settings={settings} />
      </div>
    </div>
  );
}

function ShiftTypesSection({ shiftTypes }: { shiftTypes: ShiftType[] }) {
  const router = useRouter();
  const { record } = useUndo();
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState("#10b981");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Every write goes through here. These calls used to ignore the response and
  // refresh regardless, so a rejected save looked exactly like a successful
  // one and the row silently reverted.
  async function run(url: string, init: RequestInit): Promise<boolean> {
    setErr(null);
    try {
      const res = await fetch(url, init);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(body.error ?? `Failed (${res.status}).`);
        return false;
      }
      if (body.warning) setErr(body.warning);
      router.refresh();
      return true;
    } catch {
      setErr("Couldn't reach the server. Check your connection and try again.");
      return false;
    }
  }

  const asJson = (method: string, payload: unknown): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  async function add() {
    if (!newName.trim()) return;
    setBusy(true);
    const ok = await run(
      "/api/shift-types",
      asJson("POST", {
        name: newName.trim(),
        color: newColor,
        sort_order: shiftTypes.length + 1,
        in_store: true,
      }),
    );
    setBusy(false);
    // Keep what they typed if it failed, so they can retry.
    if (ok) setNewName("");
  }
  async function save(id: number, patch: Partial<ShiftType>) {
    await run(`/api/shift-types/${id}`, asJson("PATCH", patch));
  }
  // Remove hides the type (active = false); Undo shows it again.
  async function remove(id: number) {
    if (!(await run(`/api/shift-types/${id}`, { method: "DELETE" }))) return;
    const name = shiftTypes.find((t) => t.id === id)?.name ?? "shift type";
    record({
      label: `Removed shift type "${name}"`,
      undo: async () => { await send(`/api/shift-types/${id}`, "PATCH", { active: true }); },
      redo: async () => { await send(`/api/shift-types/${id}`, "DELETE"); },
    });
  }

  // shift_types.in_store arrives with migration 24. If the column isn't there,
  // Supabase simply omits the key, so every row reads as undefined.
  const inStoreSupported = shiftTypes.some((t) => t.in_store !== undefined);

  return (
    <section>
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-1">Shift types</h2>
      <p className="text-sm text-slate-600 dark:text-slate-400 mb-4">
        These appear in the schedule dropdown and color-code shifts. Tick
        <span className="font-medium"> In-store</span> for the ones that put someone behind the
        counter — only those count toward store coverage.
      </p>
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
        {!inStoreSupported && shiftTypes.length > 0 && (
          <div className="text-xs rounded border border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 px-3 py-2">
            In-store can&rsquo;t be set until migration 24 is applied in Supabase.
          </div>
        )}
        {err && <div className="text-xs text-rose-500">{err}</div>}
        {shiftTypes.map((t) => (
          <ShiftTypeRow key={t.id} t={t} onSave={save} onRemove={remove} inStoreSupported={inStoreSupported} />
        ))}
        <div className="flex items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <input type="color" value={newColor} onChange={(e) => setNewColor(e.target.value)} className="w-9 h-9 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700" />
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New shift type name" className="flex-1 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1.5 text-slate-900 dark:text-slate-100 text-sm" />
          <button onClick={add} disabled={busy || !newName.trim()} className="px-3 py-1.5 text-sm rounded-md bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 font-medium hover:bg-slate-800 dark:hover:bg-white disabled:opacity-50">Add</button>
        </div>
      </div>
    </section>
  );
}

function ShiftTypeRow({
  t,
  onSave,
  onRemove,
  inStoreSupported,
}: {
  t: ShiftType;
  onSave: (id: number, patch: Partial<ShiftType>) => void;
  onRemove: (id: number) => void;
  inStoreSupported: boolean;
}) {
  const [name, setName] = useState(t.name);
  const [color, setColor] = useState(t.color);
  const [ds, setDs] = useState((t.default_start ?? "").slice(0, 5));
  const [de, setDe] = useState((t.default_end ?? "").slice(0, 5));
  // Undefined means the column isn't there yet; read that as in-store.
  const [inStore, setInStore] = useState(t.in_store ?? true);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input type="color" value={color} onChange={(e) => { setColor(e.target.value); onSave(t.id, { color: e.target.value }); }} className="w-9 h-9 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700" />
      <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name !== t.name && onSave(t.id, { name })} className="flex-1 min-w-[120px] bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1.5 text-slate-900 dark:text-slate-100 text-sm" />
      <span className="text-[11px] text-slate-500">default</span>
      <input type="time" value={ds} onChange={(e) => setDs(e.target.value)} onBlur={() => onSave(t.id, { default_start: ds ? ds + ":00" : null } as Partial<ShiftType>)} className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-1.5 py-1.5 text-slate-900 dark:text-slate-100 text-xs" />
      <input type="time" value={de} onChange={(e) => setDe(e.target.value)} onBlur={() => onSave(t.id, { default_end: de ? de + ":00" : null } as Partial<ShiftType>)} className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-1.5 py-1.5 text-slate-900 dark:text-slate-100 text-xs" />
      <label
        title="Counts toward store coverage"
        className="flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400 select-none"
      >
        <input
          type="checkbox"
          checked={inStore}
          disabled={!inStoreSupported}
          onChange={(e) => { setInStore(e.target.checked); onSave(t.id, { in_store: e.target.checked }); }}
          className="disabled:opacity-40"
        />
        In-store
      </label>
      <button onClick={() => onRemove(t.id)} className="text-xs text-slate-500 hover:text-rose-400 px-2">Remove</button>
    </div>
  );
}

function SettingsSection({ settings }: { settings: AppSettings }) {
  const [empGrace, setEmpGrace] = useState(String(settings.employee_clockin_grace_min));
  const [mgrGrace, setMgrGrace] = useState(String(settings.manager_clockin_grace_min));
  const [tardy, setTardy] = useState(String(settings.tardy_grace_min));
  const [reminder, setReminder] = useState(String(settings.shift_reminder_lead_min));
  const [clockout, setClockout] = useState(String(settings.clockout_reminder_after_min));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setMsg(null);
    const res = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        employee_clockin_grace_min: Number(empGrace),
        manager_clockin_grace_min: Number(mgrGrace),
        tardy_grace_min: Number(tardy),
        shift_reminder_lead_min: Number(reminder),
        clockout_reminder_after_min: Number(clockout),
      }),
    });
    setBusy(false);
    setMsg(res.ok ? "Saved." : (await res.json().catch(() => ({}))).error ?? "Save failed.");
  }

  const Field = ({ label, value, set, hint }: { label: string; value: string; set: (v: string) => void; hint: string }) => (
    <label className="block text-xs text-slate-600 dark:text-slate-400">
      {label}
      <div className="mt-1 flex items-center gap-2">
        <input type="number" min={0} value={value} onChange={(e) => set(e.target.value)} className="w-20 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1.5 text-slate-900 dark:text-slate-100" />
        <span className="text-slate-500">minutes</span>
      </div>
      <span className="text-[11px] text-slate-600">{hint}</span>
    </label>
  );

  return (
    <section>
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-1">Timing &amp; alerts</h2>
      <p className="text-sm text-slate-600 dark:text-slate-400 mb-4">Grace periods used for reminders, missed-clock-in alerts, and attendance.</p>
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Employee missed clock-in" value={empGrace} set={setEmpGrace} hint="Nudge the employee this long after their shift starts." />
        <Field label="Manager missed clock-in" value={mgrGrace} set={setMgrGrace} hint="Escalate to managers this long after the start." />
        <Field label="Tardy threshold" value={tardy} set={setTardy} hint="Clock-ins later than this count as late on attendance." />
        <Field label="Shift reminder lead" value={reminder} set={setReminder} hint="Remind employees this long before a shift." />
        <Field label="Clock-out reminder (minutes after shift end)" value={clockout} set={setClockout} hint="Nudge anyone still clocked in this long after their shift ended." />
        <div className="sm:col-span-2 flex items-center gap-3">
          <button onClick={save} disabled={busy} className="px-3 py-1.5 text-sm rounded-md bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 font-medium hover:bg-slate-800 dark:hover:bg-white disabled:opacity-50">
            {busy ? "Saving…" : "Save settings"}
          </button>
          {msg && <span className="text-sm text-emerald-400">{msg}</span>}
        </div>
      </div>
    </section>
  );
}

function EmployeeRow({
  e,
  email,
  saving,
  archiveReady,
  editable,
  roleOptions,
  onSave,
  onResend,
}: {
  e: Profile;
  email: string;
  saving: boolean;
  archiveReady: boolean;
  // False on an owner's row when a manager is looking: shown, not editable.
  editable: boolean;
  roleOptions: Role[];
  onSave: (id: string, patch: ProfilePatch) => Promise<string | null>;
  onResend: (id: string) => Promise<string>;
}) {
  const { record } = useUndo();
  // An email-like saved name is treated as no name: the box starts empty so
  // the manager types the real one.
  const usable = usableName(e.full_name);
  const savedName = usable ?? "";
  const nameMissing = usable === null;
  const [name, setName] = useState(savedName);
  const [nameErr, setNameErr] = useState<string | null>(null);
  const [phone, setPhone] = useState(e.phone ?? "");
  const [role, setRole] = useState(e.role);
  const [rate, setRate] = useState(e.hourly_rate?.toString() ?? "");
  const [payType, setPayType] = useState<string>(e.pay_type ?? "");
  const [payErr, setPayErr] = useState<string | null>(null);

  // A refused save puts the select back to what the database holds, so the
  // row never shows a pay type that is not stored.
  async function savePayType(next: string) {
    setPayType(next);
    const err = await onSave(e.id, { pay_type: next === "" ? null : (next as Profile["pay_type"]) });
    setPayErr(err);
    if (err) setPayType(e.pay_type ?? "");
  }

  // On schedule is profiles.active: the schedule, availability, the staff
  // pickers and the payroll roster read it. It is not access: the owners are
  // off the schedule and still sign in. Access ends by offboarding, which bans
  // the login (crm-app PR #19), or a ban in Supabase Auth (audit H2). A
  // refused save puts the box back to what the database holds.
  const archivedRow = isArchived(e);
  const [active, setActive] = useState(e.active);
  const [activeErr, setActiveErr] = useState<string | null>(null);
  async function saveActive(next: boolean) {
    setActive(next);
    const err = await onSave(e.id, { active: next });
    setActiveErr(err);
    if (err) setActive(e.active);
  }

  // Has a car: asked in Slack for a mileage form after a catering event they
  // worked (lib/receiptReminders/). A refused save puts the box back.
  const [hasCar, setHasCar] = useState(e.has_car === true);
  const [hasCarErr, setHasCarErr] = useState<string | null>(null);
  async function saveHasCar(next: boolean) {
    setHasCar(next);
    const err = await onSave(e.id, { has_car: next });
    setHasCarErr(err);
    if (err) setHasCar(e.has_car === true);
  }

  // Archive is profiles.archived_at (migration 32): off the team table, and
  // the server also sets active = false, so off the schedule too. Unarchive
  // clears archived_at only; the manager ticks On schedule if they're back on
  // the floor. Nothing is deleted. Before migration 32 both refuse with a
  // message instead of falling back to active alone.
  const [archiveErr, setArchiveErr] = useState<string | null>(null);
  async function setArchived(archive: boolean) {
    if (!archiveReady) {
      setArchiveErr(ARCHIVE_NEEDS_MIGRATION);
      return;
    }
    if (archive && !window.confirm(archiveConfirmMessage(archiveName(e, email)))) return;
    const err = await onSave(e.id, archivePatch(archive));
    setArchiveErr(err);
    if (err) return;
    // Archiving also takes them off the schedule; Undo puts On schedule back as it was.
    const wasActive = e.active;
    const who = archiveName(e, email);
    const back = async (patch: object) => { await send(`/api/profiles/${e.id}`, "PATCH", patch); };
    record(
      archive
        ? { label: `Archived ${who}`, undo: () => back({ archived_at: null, active: wasActive }), redo: () => back(archivePatch(true)) }
        : { label: `Unarchived ${who}`, undo: () => back(archivePatch(true)), redo: () => back(archivePatch(false)) },
    );
  }
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteMsg, setInviteMsg] = useState<string | null>(null);

  async function resend() {
    setInviteBusy(true);
    setInviteMsg(null);
    const msg = await onResend(e.id);
    setInviteBusy(false);
    setInviteMsg(msg);
  }

  // Saves on blur, like the other fields, but only when the name changed.
  async function saveName() {
    if (name.trim() === savedName) {
      setNameErr(null);
      return;
    }
    const checked = validateFullName(name);
    if (!checked.ok) {
      setNameErr(checked.error);
      return;
    }
    setNameErr(await onSave(e.id, { full_name: checked.name }));
  }

  return (
    <tr className="border-t border-slate-200 dark:border-slate-800">
      <td className="px-3 py-2 text-slate-600 dark:text-slate-400 whitespace-nowrap">
        {email || "—"}
        {nameMissing && (
          <span className="ml-2 text-[11px] text-amber-600 dark:text-amber-400 border border-amber-300 dark:border-amber-800 rounded px-1.5 py-0.5">
            Name missing
          </span>
        )}
      </td>
      <td className="px-3 py-2">
        <input disabled={!editable} value={name} onChange={(ev) => setName(ev.target.value)} onBlur={saveName} placeholder={nameMissing ? "Enter full name" : undefined} aria-invalid={nameMissing || !!nameErr} className={`bg-slate-100 dark:bg-slate-800 border rounded px-2 py-1 text-slate-900 dark:text-slate-100 w-48 ${nameMissing || nameErr ? "border-amber-400 dark:border-amber-700" : "border-slate-300 dark:border-slate-700"}`} />
        {nameErr && <div className="text-[11px] text-rose-500 mt-0.5 max-w-[160px] whitespace-normal">{nameErr}</div>}
      </td>
      <td className="px-3 py-2">
        <input disabled={!editable} value={phone} onChange={(ev) => setPhone(ev.target.value)} onBlur={() => onSave(e.id, { phone })} placeholder="+1215..." className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-slate-900 dark:text-slate-100 w-32" />
      </td>
      <td className="px-3 py-2">
        <select disabled={!editable} value={role} onChange={(ev) => { const r = ev.target.value as Profile["role"]; setRole(r); onSave(e.id, { role: r }); }} className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-slate-900 dark:text-slate-100">
          {(roleOptions.includes(e.role) ? roleOptions : [e.role, ...roleOptions]).map((r) => (
            <option key={r} value={r} disabled={!roleOptions.includes(r)}>{r}</option>
          ))}
        </select>
      </td>
      <td className="px-3 py-2 text-right">
        <input disabled={!editable} value={rate} onChange={(ev) => setRate(ev.target.value)} onBlur={() => onSave(e.id, { hourly_rate: rate ? Number(rate) : null })} className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-slate-900 dark:text-slate-100 w-16 text-right" />
      </td>
      <td className="px-3 py-2">
        <select
          disabled={!editable}
          value={payType}
          onChange={(ev) => savePayType(ev.target.value)}
          title="Salaried or hourly. The payroll sheet reads this."
          className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-slate-900 dark:text-slate-100"
        >
          {(["", ...PAY_TYPES] as const).map((t) => (
            <option key={t} value={t}>{PAY_TYPE_LABELS[t]}</option>
          ))}
        </select>
        {payErr && <div className="text-[11px] text-rose-500 mt-0.5 max-w-[220px]">{payErr}</div>}
      </td>
      <td className="px-3 py-2 text-center">
        <input
          type="checkbox"
          checked={active}
          disabled={archivedRow || !editable}
          title={archivedRow ? "Unarchive first to put them back on the schedule." : "On the schedule and availability. This does not remove their login."}
          onChange={(ev) => saveActive(ev.target.checked)}
          className="disabled:opacity-40"
        />
        {activeErr && <div className="text-[11px] text-rose-500 mt-0.5 max-w-[220px] text-left">{activeErr}</div>}
      </td>
      <td className="px-3 py-2 text-center">
        <input
          type="checkbox"
          checked={hasCar}
          disabled={!editable || e.has_car === undefined}
          aria-label="Has a car"
          title="Drives their own car to events. After each event they work, Slack asks them for their mileage."
          onChange={(ev) => saveHasCar(ev.target.checked)}
          className="disabled:opacity-40"
        />
        {hasCarErr && <div className="text-[11px] text-rose-500 mt-0.5 max-w-[220px] text-left">{hasCarErr}</div>}
      </td>
      <td className="px-3 py-2 align-top">
        {email ? (
          <>
            <button type="button" onClick={resend} disabled={inviteBusy || !editable} className="text-xs text-slate-500 hover:text-emerald-500 disabled:opacity-50 whitespace-nowrap">
              {inviteBusy ? "Sending…" : "Resend invite"}
            </button>
            {inviteMsg && <div className="text-[11px] text-slate-500 mt-0.5 max-w-[220px]">{inviteMsg}</div>}
          </>
        ) : null}
      </td>
      <td className="px-3 py-2 align-top text-right">
        {!archivedRow ? (
          <button
            type="button"
            onClick={() => setArchived(true)}
            disabled={saving || !editable}
            title="Hide from the team, schedule and availability. Does not remove their login."
            className="text-xs text-slate-500 hover:text-rose-500 disabled:opacity-50"
          >
            Archive
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setArchived(false)}
            disabled={saving || !editable}
            title="Put them back in the team list. Tick On schedule if they're back on the floor."
            className="text-xs text-slate-500 hover:text-emerald-500 disabled:opacity-50"
          >
            Unarchive
          </button>
        )}
        {archiveErr && <div className="text-[11px] text-rose-500 mt-0.5 max-w-[220px] text-left">{archiveErr}</div>}
      </td>
    </tr>
  );
}

function LocationSection({ locations }: { locations: Location[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function saveLoc(id: number, patch: Partial<Location>) {
    setBusy(true);
    await fetch(`/api/locations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    setBusy(false);
    router.refresh();
  }

  function useMyLocation(id: number) {
    setMsg(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        saveLoc(id, { latitude: pos.coords.latitude, longitude: pos.coords.longitude });
        setMsg("Set to your current location. Stand at the store when you do this.");
      },
      () => setMsg("Could not read your location."),
      { enableHighAccuracy: true },
    );
  }

  return (
    <section>
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-1">Locations &amp; geofence</h2>
      <p className="text-sm text-slate-600 dark:text-slate-400 mb-4">
        Clock-in is allowed only within the radius of the default location. Easiest: stand at the store, tap &ldquo;Use my location&rdquo;.
      </p>
      <div className="space-y-4">
        {locations.map((l) => (
          <LocationRow key={l.id} l={l} busy={busy} onSave={saveLoc} onUseMine={useMyLocation} />
        ))}
        {msg && <div className="text-sm text-emerald-400">{msg}</div>}
      </div>
    </section>
  );
}

function LocationRow({
  l,
  busy,
  onSave,
  onUseMine,
}: {
  l: Location;
  busy: boolean;
  onSave: (id: number, patch: Partial<Location>) => void;
  onUseMine: (id: number) => void;
}) {
  const [name, setName] = useState(l.name);
  const [lat, setLat] = useState(String(l.latitude));
  const [lng, setLng] = useState(String(l.longitude));
  const [radius, setRadius] = useState(String(l.radius_meters));

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
      <div className="flex items-center gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => onSave(l.id, { name })} className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-slate-900 dark:text-slate-100 flex-1" />
        {l.is_default && <span className="text-xs text-emerald-400 border border-emerald-900 rounded px-2 py-0.5">default</span>}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <label className="text-xs text-slate-600 dark:text-slate-400">Latitude
          <input value={lat} onChange={(e) => setLat(e.target.value)} onBlur={() => onSave(l.id, { latitude: Number(lat) })} className="mt-1 w-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-slate-900 dark:text-slate-100" />
        </label>
        <label className="text-xs text-slate-600 dark:text-slate-400">Longitude
          <input value={lng} onChange={(e) => setLng(e.target.value)} onBlur={() => onSave(l.id, { longitude: Number(lng) })} className="mt-1 w-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-slate-900 dark:text-slate-100" />
        </label>
        <label className="text-xs text-slate-600 dark:text-slate-400">Radius (m)
          <input value={radius} onChange={(e) => setRadius(e.target.value)} onBlur={() => onSave(l.id, { radius_meters: Number(radius) })} className="mt-1 w-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-slate-900 dark:text-slate-100" />
        </label>
        <div className="flex items-end">
          <button onClick={() => onUseMine(l.id)} disabled={busy} className="w-full px-2 py-1.5 text-xs rounded-md bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 font-medium hover:bg-slate-800 dark:hover:bg-white">Use my location</button>
        </div>
      </div>
    </div>
  );
}
