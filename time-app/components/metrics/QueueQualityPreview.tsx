"use client";

// The local preview's page (withers-ventures-home #881): the queue tiles card
// drawn by the Metrics board's own WidgetCard, as one widget of a view, with
// its period kept in this page's state instead of a saved view. A banner says
// where the figures came from. Rendered only under LOCAL_PREVIEW=1 in dev.

import { useState } from "react";
import { WidgetCard } from "./MetricsBoard";
import { cleanSettings } from "@/lib/metrics/views";
import type { WidgetConfig } from "@/lib/metrics/widgets";
import type { QueuePreview } from "@/lib/metrics/queueQualityPreview";

export default function QueueQualityPreview({ preview }: { preview: QueuePreview }) {
  const [widget, setWidget] = useState<WidgetConfig>({ id: "preview", metric: "queue_quality", settings: cleanSettings("queue_quality", {}) });
  const read = new Date(preview.readAt).toLocaleString("en-US", { timeZone: "America/New_York" });
  return (
    <main className="min-h-screen bg-slate-50 dark:bg-slate-950 px-3 sm:px-4 py-6">
      <div className="metrics-root max-w-6xl mx-auto space-y-4">
        <div role="note" className="rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
          <p className="font-semibold">Local preview, not live. Nothing here is saved.</p>
          <p className="mt-1">
            {preview.source === "database"
              ? `Read from the live deviation log and working tables, read-only, at ${read}. `
              : `Invented figures, dated as if today were ${preview.data.today}, so every state shows. None of them are real. `}
            <a className="underline" href={preview.source === "database" ? "?invented=1" : "?"}>
              {preview.source === "database" ? "Show invented figures" : "Show the live figures"}
            </a>
          </p>
        </div>
        <WidgetCard
          widget={widget}
          data={preview.data}
          editing={false}
          first
          last
          onSettings={(s) => setWidget((w) => ({ ...w, settings: { ...w.settings, ...s } }))}
          onMove={() => {}}
          onRemove={() => {}}
        />
      </div>
    </main>
  );
}
