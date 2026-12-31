import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { isManager } from "@/lib/roles";
import { siteOrigin } from "@/lib/authLinks";
import { releaseStep, runAutoSteps } from "@/lib/staffing/execute";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

// POST /api/staffing/:id/run
// Manager-only. Runs (or retries) the automatic steps that are ready. Body
// { release: key } first lets go of a step held for a manager.
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const me = await getProfile();
  if (!me || !isManager(me))
    return NextResponse.json({ error: "Managers only" }, { status: 403 });
  const id = Number(params.id);
  if (!Number.isInteger(id)) return NextResponse.json({ error: "Bad id" }, { status: 400 });
  const actor = { me, origin: siteOrigin(request) };
  const body = await request.json().catch(() => ({}));
  const { rec, error } =
    typeof body.release === "string"
      ? await releaseStep(id, body.release, actor)
      : { rec: await runAutoSteps(id, actor), error: undefined };
  if (error) return NextResponse.json({ error }, { status: 400 });
  if (!rec) return NextResponse.json({ error: "No such record" }, { status: 404 });
  return NextResponse.json({ ok: true, record: rec });
}
