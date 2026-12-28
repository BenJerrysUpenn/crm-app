// One landlord water and electric bill, approved by an owner from the link in
// the bill email (time-app migration 66). The bill job that writes the row, and
// moves it after the approval, is withers-ventures-home
// agent-chrome/utility_worker.py, which is not built yet.
// Pure: shared by the approve route, its page and the tests.

import { money } from "./payroll/paySheet.ts";

export type UtilityPaymentStatus =
  | "waiting" | "approved" | "entering" | "pressing" | "scheduled" | "unknown" | "failed" | "cancelled";

export type UtilityPayment = {
  id: string;
  payee: string;
  electric_cents: number;
  water_cents: number;
  total_cents: number;
  arrive_by: string;
  approve_by: string;
  status: UtilityPaymentStatus;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isPaymentId = (id: string): boolean => UUID.test(id);

/** "Jan 1, 2027" from "2027-01-01". */
export function dayText(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function itemized(p: UtilityPayment): string {
  return `${money(p.total_cents)} to ${p.payee}: electric ${money(p.electric_cents)}, water ${money(p.water_cents)}`;
}

/** What the approve page says for the state the payment is in after the click. */
export function approvalText(p: UtilityPayment): { title: string; detail: string } {
  switch (p.status) {
    case "approved":
    case "entering":
    case "pressing":
      return {
        title: "Approved",
        detail: `It is being scheduled in QuickBooks to arrive by ${dayText(p.arrive_by)}. You will get an email when it is scheduled, or if it fails.`,
      };
    case "scheduled":
      return { title: "Already scheduled", detail: "QuickBooks has this payment. To change or cancel it, open it in QuickBooks." };
    case "unknown":
      return { title: "Check QuickBooks", detail: "This payment was sent to QuickBooks and QuickBooks did not confirm it. Look there before paying it again." };
    case "failed":
      return { title: "Not paid", detail: "This payment failed and nothing was sent. The newest email about this bill says what to do." };
    case "cancelled":
      return { title: "Not needed", detail: "This payment was cancelled. Nothing was sent." };
    case "waiting":
      return { title: "Not approved", detail: "This payment is still waiting. Open the link in the email again." };
  }
}
