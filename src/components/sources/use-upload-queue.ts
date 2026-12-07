"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fileProblem } from "@/components/sources/source-format";
import { ApiRequestError, errorMessage } from "@/lib/api-client";
import {
  FILES_PER_REQUEST,
  cancelFileUpload,
  confirmFileUploads,
  requestUploadLinks,
  sendFileToStorage,
  type Source,
  type UploadLinkResult,
} from "@/lib/sources-api";

/**
 * waiting: chosen, not sent yet. uploading: on its way to storage. ready: in storage, waiting for the
 * user to confirm. adding: being turned into a source. failed: not added, with the reason.
 */
export type UploadStatus = "waiting" | "uploading" | "ready" | "adding" | "failed";

export type UploadItem = {
  id: number;
  file: File;
  status: UploadStatus;
  /** Why the file failed; empty otherwise. */
  error: string;
  /** False when trying again cannot help, for example an unsupported file type. */
  retryable: boolean;
  /** Set once the file is in storage (status ready or adding). */
  uploadId: string;
};

// Answers that mean the same file will fail again: invalid request (400), knowledge base gone (404).
const FINAL_STATUSES = new Set([400, 404]);

const FALLBACK_MESSAGE = "Something went wrong. Please try again.";

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
}

/**
 * Adds files in two steps. First they are uploaded straight to storage, one at a time, so a large batch
 * never opens several connections at once. They then wait as "ready" until the user confirms them, and
 * only confirmed files become sources. Files that are never confirmed are deleted by storage after a
 * while. Failed files stay with their reason until they are retried or removed. Files are checked
 * before anything is sent.
 */
export function useUploadQueue({
  workspaceId,
  knowledgeBaseId,
  onAdded,
}: {
  workspaceId: string;
  knowledgeBaseId: string;
  /** Called with every file that became a source. */
  onAdded: (source: Source) => void;
}) {
  const [items, setItems] = useState<UploadItem[]>([]);
  // Why the last confirm request failed as a whole. The files stay ready, so the user can confirm again.
  const [confirmError, setConfirmError] = useState("");
  // The loops run across renders, so they read and write the queue through a ref.
  const itemsRef = useRef<UploadItem[]>([]);
  const nextId = useRef(1);
  const uploading = useRef(false);
  const confirming = useRef(false);
  const latest = useRef({ workspaceId, knowledgeBaseId, onAdded });
  useEffect(() => {
    latest.current = { workspaceId, knowledgeBaseId, onAdded };
  });

  const commit = useCallback((next: UploadItem[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);

  const patch = useCallback((ids: readonly number[], change: Partial<UploadItem>) => {
    commit(itemsRef.current.map(item => (ids.includes(item.id) ? { ...item, ...change } : item)));
  }, [commit]);

  const fail = useCallback((id: number, message: string, retryable: boolean) => {
    patch([id], { status: "failed", error: message, retryable, uploadId: "" });
  }, [patch]);

  const upload = useCallback(async () => {
    if (uploading.current) return;
    uploading.current = true;
    try {
      for (;;) {
        const batch = itemsRef.current.filter(item => item.status === "waiting").slice(0, FILES_PER_REQUEST);
        if (batch.length === 0) break;
        const batchIds = batch.map(item => item.id);
        patch(batchIds, { status: "uploading" });

        let results: UploadLinkResult[];
        try {
          results = await requestUploadLinks(latest.current.workspaceId, latest.current.knowledgeBaseId, batch.map(item => item.file));
        } catch (cause) {
          const status = cause instanceof ApiRequestError ? cause.status : 0;
          // An ended session fails every later request the same way, so the rest stop here too.
          const sessionEnded = status === 401;
          commit(itemsRef.current.map(item =>
            batchIds.includes(item.id) || (sessionEnded && item.status === "waiting")
              ? { ...item, status: "failed", error: errorMessage(cause), retryable: !FINAL_STATUSES.has(status) }
              : item,
          ));
          continue;
        }

        for (const [index, item] of batch.entries()) {
          const link = results[index]?.upload ?? null;
          if (link === null) {
            // The server rejected this file (type, size). Sending it again would be rejected again.
            fail(item.id, results[index]?.error ?? FALLBACK_MESSAGE, false);
            continue;
          }
          try {
            await sendFileToStorage(latest.current.workspaceId, latest.current.knowledgeBaseId, link, item.file);
            patch([item.id], { status: "ready", uploadId: link.uploadId, error: "" });
          } catch (cause) {
            fail(item.id, errorMessage(cause), true);
          }
        }
      }
    } finally {
      uploading.current = false;
    }
  }, [commit, fail, patch]);

  const enqueue = useCallback((files: readonly File[]) => {
    if (files.length === 0) return;
    setConfirmError("");
    const queued = files.map((file): UploadItem => {
      const problem = fileProblem(file);
      return {
        id: nextId.current++,
        file,
        status: problem ? "failed" : "waiting",
        error: problem ?? "",
        retryable: false,
        uploadId: "",
      };
    });
    commit([...itemsRef.current, ...queued]);
    void upload();
  }, [commit, upload]);

  /**
   * Turns every ready file into a source. Resolves with how many were added. Files the server rejects
   * stay in the list as failed, with the reason.
   */
  const confirm = useCallback(async (): Promise<number> => {
    if (confirming.current) return 0;
    confirming.current = true;
    setConfirmError("");
    let added = 0;
    try {
      const ready = itemsRef.current.filter(item => item.status === "ready");
      for (const batch of chunk(ready, FILES_PER_REQUEST)) {
        const batchIds = batch.map(item => item.id);
        patch(batchIds, { status: "adding" });
        try {
          const results = await confirmFileUploads(
            latest.current.workspaceId,
            latest.current.knowledgeBaseId,
            batch.map(item => ({ uploadId: item.uploadId, name: item.file.name })),
          );
          for (const [index, item] of batch.entries()) {
            const result = results[index];
            if (result?.source) {
              commit(itemsRef.current.filter(other => other.id !== item.id));
              added++;
              latest.current.onAdded(result.source);
            } else {
              // The file is gone or was refused, so another try means uploading it again.
              fail(item.id, result?.error ?? FALLBACK_MESSAGE, true);
            }
          }
        } catch (cause) {
          // The request itself failed, so the files are still in storage and can be confirmed again.
          patch(batchIds, { status: "ready" });
          setConfirmError(errorMessage(cause));
          break;
        }
      }
    } finally {
      confirming.current = false;
    }
    return added;
  }, [commit, fail, patch]);

  const retry = useCallback((id: number) => {
    setConfirmError("");
    patch([id], { status: "waiting", error: "" });
    void upload();
  }, [patch, upload]);

  /** Deletes the stored copy of a file that was uploaded but never confirmed. A failure only leaves it to expire. */
  const discardUploaded = useCallback((uploadId: string) => {
    if (uploadId === "") return;
    cancelFileUpload(latest.current.workspaceId, latest.current.knowledgeBaseId, uploadId).catch(() => {
      /* storage deletes unconfirmed files by itself */
    });
  }, []);

  /** Removes a waiting, ready or failed file. A file that is being sent or added cannot be removed. */
  const dismiss = useCallback((id: number) => {
    const item = itemsRef.current.find(other => other.id === id);
    if (!item || item.status === "uploading" || item.status === "adding") return;
    if (item.status === "ready") discardUploaded(item.uploadId);
    commit(itemsRef.current.filter(other => other.id !== id));
  }, [commit, discardUploaded]);

  /** Drops every ready and failed file. Files that are still moving keep going. */
  const cancelAll = useCallback(() => {
    setConfirmError("");
    for (const item of itemsRef.current) {
      if (item.status === "ready") discardUploaded(item.uploadId);
    }
    commit(itemsRef.current.filter(item => item.status !== "ready" && item.status !== "failed"));
  }, [commit, discardUploaded]);

  const clearFailed = useCallback(() => {
    commit(itemsRef.current.filter(item => item.status !== "failed"));
  }, [commit]);

  // Files that are moving or waiting for the user's confirmation are lost when the page closes.
  const busy = items.some(item => item.status !== "failed");

  // Leaving the page would cancel the uploads, so the browser asks first.
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  return { items, busy, confirmError, enqueue, confirm, retry, dismiss, cancelAll, clearFailed };
}
