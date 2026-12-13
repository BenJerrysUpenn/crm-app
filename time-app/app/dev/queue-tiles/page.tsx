import { notFound } from "next/navigation";
import QueueQualityPreview from "@/components/metrics/QueueQualityPreview";
import { previewEnabled } from "@/lib/localPreview";
import { loadQueuePreview } from "@/lib/metrics/queueQualityPreview";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

// LOCAL PREVIEW ONLY (withers-ventures-home #881): the queue tiles card, before
// crm/021 is applied. A 404 unless the dev server runs with LOCAL_PREVIEW=1
// (`next dev` only; a production build is always a 404 here). The live
// database is read with SELECT only, in a read-only transaction; ?invented=1
// draws invented figures instead, so every state shows. Nothing is saved.
export default async function QueueTilesPreviewPage({ searchParams }: { searchParams: { invented?: string } }) {
  if (!previewEnabled()) notFound();
  const preview = await loadQueuePreview(searchParams.invented === "1");
  return <QueueQualityPreview preview={preview} />;
}
