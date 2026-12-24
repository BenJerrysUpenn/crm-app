import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import TopBar from "@/components/TopBar";
import DncImportForm from "@/components/callDesk/DncImportForm";
import RegistryImportForm, { type RegistryCopy } from "@/components/callDesk/RegistryImportForm";

export const dynamic = "force-dynamic";

// /call-desk/dnc-import — load the do-not-call lists: the national registry
// every 4 weeks, and the Pennsylvania state list (bj-finance #420). The call desk links here when the national copy lapses.
// Manager-only, like every page here (middleware.ts).
export default async function DncImportPage() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  // Newest first, so the first row seen for an area code is the copy in force.
  const { data, error } = await supabase
    .from("dnc_registry_imports")
    .select("area_code, obtained_on, numbers, our_matches")
    .order("id", { ascending: false })
    .limit(500);
  const copies = new Map<string, RegistryCopy>();
  for (const c of (data ?? []) as RegistryCopy[])
    if (!copies.has(c.area_code)) copies.set(c.area_code, c);

  return (
    <div className="min-h-screen flex flex-col">
      <TopBar email={user.email ?? ""} />
      <main className="flex-1 bg-slate-950">
        <RegistryImportForm
          copies={
            error
              ? null
              : [...copies.values()].sort((a, b) => a.area_code.localeCompare(b.area_code))
          }
        />
        <DncImportForm />
      </main>
    </div>
  );
}
