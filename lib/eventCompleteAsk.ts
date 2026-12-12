import type { SupabaseClient } from "@supabase/supabase-js";
import type { Stage } from "@/lib/stages";
import type { PaymentStatus } from "@/lib/menuOptions";
import type { Deal } from "@/lib/types";
import { writePaymentStatus } from "@/lib/dealUpdate";

// Moving a deal to Event Complete when it is not Paid in Full asks first
// (withers-ventures-home #866, the owner's ruling of 2026-12-12). Once a deal is
// at Event Complete nothing chases its balance, so a silent move left paid
// deals showing unpaid, and comps looking like money owed.
//
// Every place the CRM moves a deal to a stage goes through useEventCompleteAsk
// (components/EventCompleteAsk.tsx), which uses the rules here.

export type EventCompleteChoice = "paid" | "marketing" | "cancel";

/** What a choice writes, in order: the payment first, then the stage. */
export type AnswerPlan = { payment: PaymentStatus | null; stage: Stage | null };

export function planAnswer(choice: EventCompleteChoice): AnswerPlan {
  switch (choice) {
    case "paid":
      return { payment: "Paid in Full", stage: "Event Complete" };
    case "marketing":
      // A comp or a marketing event: no charge, so no payment is recorded.
      return { payment: null, stage: "Closed Marketing Event" };
    case "cancel":
      return { payment: null, stage: null };
  }
}

export type MoveCheck =
  | { ask: false }
  | { ask: true; paymentStatus: string | null }
  | { error: { message: string } };

// Whether a move has to ask first. Only a move to Event Complete can; it reads
// the deal's payment status from the row, because what a screen holds can be
// stale (the catering sweep records payments too).
export async function checkMove(
  supabase: SupabaseClient,
  dealId: number,
  newStage: Stage,
): Promise<MoveCheck> {
  if (newStage !== "Event Complete") return { ask: false };
  const { data, error } = await supabase
    .from("deals")
    .select("payment_status")
    .eq("id", dealId)
    .maybeSingle();
  if (error) return { error };
  if (!data) return { error: { message: `Deal ${dealId} was not found.` } };
  const paymentStatus: string | null = data.payment_status ?? null;
  return paymentStatus === "Paid in Full" ? { ask: false } : { ask: true, paymentStatus };
}

/** The payment status in words a person reads in the ask. */
export function paymentInWords(paymentStatus: string | null): string {
  if (paymentStatus === "Deposit Paid") return "only a deposit paid";
  if (!paymentStatus || paymentStatus === "None") return "no payment";
  return `payment status ${paymentStatus}`;
}

/** What a view lends the ask: its client, its own stage move, and its screen. */
export type AskDeps = {
  supabase: SupabaseClient;
  /** The view's own stage move: optimistic, written and logged by writeStageChange. */
  move: (deal: Deal, stage: Stage) => Promise<void>;
  /** Show the payment status the deal now has. */
  setPayment: (dealId: number, status: string) => void;
  /** Tell the person something went wrong. */
  report: (message: string) => void;
};

export type Asking = { deal: Deal; paymentStatus: string | null };

// A person asked to move `deal` to `stage`. Either moves it, or hands back what
// the ask needs to show (null when nothing is asked).
export async function requestMove(deps: AskDeps, deal: Deal, stage: Stage): Promise<Asking | null> {
  if (deal.stage === stage) return null;
  const check = await checkMove(deps.supabase, deal.id, stage);
  if ("error" in check) {
    deps.report(`Could not move deal: ${check.error.message}`);
    return null;
  }
  if (check.ask) return { deal, paymentStatus: check.paymentStatus };
  await deps.move(deal, stage);
  return null;
}

// Carry out the person's answer. Both writes are logged in deal_events under
// the person: the payment by writePaymentStatus, the stage by the view's move.
// The payment goes first, and a failed payment write moves nothing.
export async function answerAsk(deps: AskDeps, deal: Deal, choice: EventCompleteChoice): Promise<void> {
  const plan = planAnswer(choice);
  let moving = deal;
  if (plan.payment) {
    const res = await writePaymentStatus(deps.supabase, deal.id, plan.payment);
    if (res.error) {
      deps.report(`Could not mark it ${plan.payment}, so the deal did not move: ${res.error.message}`);
      return;
    }
    deps.setPayment(deal.id, plan.payment);
    moving = { ...deal, payment_status: plan.payment };
    if (res.historyError) {
      deps.report(`Marked ${plan.payment}, but its history was not saved: ${res.historyError}`);
    }
  }
  if (plan.stage) await deps.move(moving, plan.stage);
}
