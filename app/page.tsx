import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import TopBar from "@/components/TopBar";
import KanbanBoard from "@/components/KanbanBoard";
import { countOpenDeals, loadStageDeals } from "@/lib/boardDeals";
import { DEFAULT_VISIBLE } from "@/lib/stages";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  // Only the default columns' deals: the board reads any other column when it
  // is opened (lib/boardDeals.ts).
  const [{ deals, error }, openCount] = await Promise.all([
    loadStageDeals(supabase, DEFAULT_VISIBLE),
    countOpenDeals(supabase),
  ]);

  return (
    <div className="min-h-screen flex flex-col">
      <TopBar email={user.email ?? ""} />
      <main className="flex-1 overflow-hidden">
        {error ? (
          <div className="p-8 text-red-600">
            Could not load deals: {error}
          </div>
        ) : (
          <KanbanBoard
            initialDeals={deals}
            initialStages={DEFAULT_VISIBLE}
            initialOpenCount={openCount}
            userEmail={user.email ?? undefined}
          />
        )}
      </main>
    </div>
  );
}
