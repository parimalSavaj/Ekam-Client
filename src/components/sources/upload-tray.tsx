"use client";

import { CircleAlert, Clock, LoaderCircle, RotateCcw, X } from "lucide-react";
import { fileKind, formatFileSize, visibleFileName } from "@/components/sources/source-format";
import type { UploadItem } from "@/components/sources/use-upload-queue";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

const plural = (count: number) => (count === 1 ? "1 file" : `${count} files`);

function heading({ adding, moving, ready, failed }: { adding: number; moving: number; ready: number; failed: number }): string {
  if (adding > 0) return `Adding ${plural(adding)}`;
  if (moving > 0) return `Uploading ${plural(moving)}`;
  if (ready > 0) return `${plural(ready)} ready to add`;
  return failed === 1 ? "1 file was not added" : `${failed} files were not added`;
}

/**
 * Files on their way into the knowledge base. They are uploaded first, then wait here until the user
 * adds them. Files that could not be added stay with the reason.
 */
export function UploadTray({
  items,
  confirmError,
  connectionLost,
  onConfirm,
  onCancelAll,
  onRetry,
  onDismiss,
  onClearFailed,
}: {
  items: readonly UploadItem[];
  /** Why the last attempt to add the ready files failed as a whole. */
  confirmError: string;
  /** The connection is gone and the queue goes on by itself when it is back. */
  connectionLost: boolean;
  onConfirm: () => void;
  onCancelAll: () => void;
  onRetry: (id: number) => void;
  onDismiss: (id: number) => void;
  onClearFailed: () => void;
}) {
  const count = (status: UploadItem["status"]) => items.filter(item => item.status === status).length;
  const adding = count("adding");
  const ready = count("ready");
  const failed = count("failed");
  const moving = count("waiting") + count("uploading");
  // Adding starts once every file is uploaded, so the user adds a whole batch in one step.
  const canConfirm = ready > 0 && moving === 0 && adding === 0;

  return (
    <Card className="mb-6 gap-0 py-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-(--card-padding) py-3">
        {/* Announced as it changes, so screen reader users hear progress without moving focus. */}
        <div role="status" className="min-w-0">
          <p className="text-sm font-semibold">{heading({ adding, moving, ready, failed })}</p>
          {(moving > 0 || adding > 0) && <p className="text-xs text-muted-foreground">Keep this page open until this finishes.</p>}
          {canConfirm && <p className="text-xs text-muted-foreground">
            Add them to this knowledge base. Files you do not add are deleted automatically.
          </p>}
        </div>
        {canConfirm && <div className="flex flex-wrap gap-2">
          {failed > 0 && <Button variant="ghost" size="sm" onClick={onClearFailed}>Clear failed</Button>}
          <Button variant="outline" size="sm" onClick={onCancelAll}>Cancel</Button>
          <Button size="sm" onClick={onConfirm}>{ready === 1 ? "Add 1 file" : `Add ${ready} files`}</Button>
        </div>}
        {adding > 0 && <Button size="sm" loading>Adding...</Button>}
        {moving === 0 && adding === 0 && ready === 0 && failed > 0 && <Button variant="ghost" size="sm" onClick={onClearFailed}>Clear list</Button>}
      </div>
      {connectionLost && <div className="border-b px-(--card-padding) py-3">
        <Alert variant="warning">
          {adding > 0
            ? "Connection lost. Checking again as soon as you are back online. You do not need to do anything."
            : "Connection lost. The upload continues by itself when you are back online."}
        </Alert>
      </div>}
      {confirmError && <div className="border-b px-(--card-padding) py-3">
        <Alert variant="error">{confirmError}</Alert>
      </div>}
      <ul>
        {items.map(item => {
          const name = visibleFileName(item.file.name);
          const Kind = fileKind(name).icon;
          return <li key={item.id} className="flex items-start gap-3 border-b px-(--card-padding) py-3 last:border-b-0 sm:gap-4">
            {/* Decorative, so phones give its width to the file name and the reason. */}
            <span className="grid size-10 shrink-0 place-items-center rounded-md border bg-secondary max-sm:hidden" aria-hidden="true">
              <Kind className="size-5 text-muted-foreground" strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium wrap-anywhere">{name}</p>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                {(item.status === "uploading" || item.status === "adding") && <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  {item.status === "uploading" ? "Uploading..." : "Adding..."}
                </span>}
                {item.status === "waiting" && <span className="inline-flex items-center gap-1.5">
                  <Clock className="size-3.5" aria-hidden="true" />Waiting
                </span>}
                {item.status === "ready" && <Badge variant="success">Ready to add</Badge>}
                <span>{formatFileSize(item.file.size)}</span>
              </p>
              {item.status === "failed" && <p className="mt-1 flex items-start gap-1.5 text-xs font-medium text-error-foreground">
                <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 wrap-anywhere">Not added. {item.error}</span>
              </p>}
              {/* -ml-2.5 lines the label up with the text above while the button keeps its padding. */}
              {item.status === "failed" && item.retryable && <Button variant="ghost" size="sm" className="mt-1 -ml-2.5" onClick={() => onRetry(item.id)}>
                <RotateCcw aria-hidden="true" />Try again
              </Button>}
            </div>
            {item.status !== "uploading" && item.status !== "adding" && <Button
              variant="ghost"
              size="icon-sm"
              className="-mr-2 shrink-0"
              aria-label={`Remove ${name} from the list`}
              onClick={() => onDismiss(item.id)}
            >
              <X aria-hidden="true" />
            </Button>}
          </li>;
        })}
      </ul>
    </Card>
  );
}
