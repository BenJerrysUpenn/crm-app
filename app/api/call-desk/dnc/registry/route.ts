import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

// POST /api/call-desk/dnc/registry
//
// Replace our copy of the National Do Not Call Registry for one area code. Body:
//   { area_code: "215", obtained_on: "YYYY-MM-DD", bits: base64 }
//
// The browser reads the downloaded file and sends one bitmap per area code
// (lib/callDesk/registryFile.ts says why), about 1.7 MB as base64.
// dnc_registry_import holds every rule: managers only, no file over 31 days old,
// none older than the copy in force, none that lost over a tenth of its numbers. Its
// refusals are written for the person loading the file, so they go back as they are.

/** SQLSTATE of a refusal by dnc_registry_import: the file, not the server. */
const REFUSED = "22023";

export async function POST(request: Request) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user)
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (
    typeof body?.area_code !== "string" ||
    typeof body.obtained_on !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(body.obtained_on) ||
    typeof body.bits !== "string"
  )
    return NextResponse.json({ error: "Bad request" }, { status: 400 });

  const { data, error } = await supabase
    .rpc("dnc_registry_import", {
      p_area_code: body.area_code,
      p_obtained_on: body.obtained_on,
      p_bits: body.bits,
    })
    .single();
  if (error)
    return NextResponse.json(
      { error: error.message },
      { status: error.code === REFUSED ? 422 : 500 },
    );

  return NextResponse.json(data);
}
