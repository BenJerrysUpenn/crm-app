"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { approvalText, itemized, type UtilityPayment } from "@/lib/utilityPayment";

type State = { kind: "working" } | { kind: "done"; payment: UtilityPayment } | { kind: "error"; message: string };

const LOST = "The approval did not get through, or its answer was lost. Trying again is safe: a payment is only approved once.";

/** Approves the payment as soon as the page opens: the click on the email's link was the approval. */
export default function ApproveUtility({ id }: { id: string }) {
  const [state, setState] = useState<State>({ kind: "working" });
  const started = useRef(false);

  const approve = useCallback(async () => {
    setState({ kind: "working" });
    try {
      const res = await fetch(`/api/payroll/utilities/${encodeURIComponent(id)}/approve`, { method: "POST" });
      const body = (await res.json()) as { payment?: UtilityPayment; error?: string };
      setState(body.payment ? { kind: "done", payment: body.payment } : { kind: "error", message: body.error ?? LOST });
    } catch {
      setState({ kind: "error", message: LOST });
    }
  }, [id]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void approve();
  }, [approve]);

  if (state.kind === "working")
    return <p role="status" className="text-sm text-slate-600 dark:text-slate-400">Approving...</p>;
  if (state.kind === "error")
    return (
      <div role="alert" className="space-y-3">
        <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Not approved</h1>
        <p className="text-sm text-slate-700 dark:text-slate-300">{state.message}</p>
        <button onClick={() => void approve()} className="text-sm border border-slate-300 dark:border-slate-700 rounded-md px-3 py-1.5 text-slate-800 dark:text-slate-200">
          Try again
        </button>
      </div>
    );
  const { title, detail } = approvalText(state.payment);
  return (
    <div role="status" className="space-y-3">
      <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">{title}</h1>
      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{itemized(state.payment)}</p>
      <p className="text-sm text-slate-700 dark:text-slate-300">{detail}</p>
    </div>
  );
}
