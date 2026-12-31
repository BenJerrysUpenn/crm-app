import type { Metadata } from "next";
import { isOwnerRole } from "@/lib/roles";
import { ManagersOnly, financeViewer } from "@/components/finance/FinanceShell";
import ApproveUtility from "@/components/finance/ApproveUtility";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Approve payment · Withers Finance", referrer: "no-referrer" };

// finance.withers-ventures.com/payroll/utilities/<id>: where the approve link
// in the water and electric bill email lands. Opening it signed in as an owner
// is the approval. Signed out, sign-in comes back here (lib/nextPath.ts).
export default async function ApproveUtilityPage({ params }: { params: { id: string } }) {
  const viewer = await financeViewer();
  if (viewer.access === "refused")
    return <ManagersOnly name={viewer.profile.full_name ?? ""} timeHref={viewer.timeHref} />;
  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-100 dark:bg-slate-950 px-4">
      <div className="bg-white dark:bg-slate-900 rounded-lg shadow-xl p-8 w-full max-w-md space-y-3 border border-slate-200 dark:border-slate-800">
        {isOwnerRole(viewer.profile.role) ? (
          <ApproveUtility id={params.id} />
        ) : (
          <p className="text-sm text-slate-700 dark:text-slate-300">Only an owner can approve a payment. Nothing was approved.</p>
        )}
      </div>
    </main>
  );
}
