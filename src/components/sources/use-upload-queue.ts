"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { fileProblem } from "@/components/sources/source-format";
import { ApiRequestError, errorMessage } from "@/lib/api-client";
import { isConnectionError, waitForDelayOrOnline, withRetries } from "@/lib/connection";
import {
  FILES_PER_REQUEST,
  cancelFileUpload,
  confirmFileUploads,
  isLinkUsable,
  needsNewLink,
  requestUploadLinks,
  sendFileToStorage,
  type ConfirmResult,
  type Source,
  type UploadLinkResult,
  type UploadProgress,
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

// The server limits how often links can be requested (429). Its window is a minute, so this waits longer than that in total.
const LINK_LIMIT_WAIT_MS = 10_000;
const LINK_LIMIT_MAX_WAITS = 7;

// Waits between asking again whether the files were added, while the connection is lost. The last one repeats.
const CONFIRM_DELAYS_MS = [2_000, 4_000, 8_000, 15_000];

/** The server looked at the file and does not want it (type, size). Sending it again would be rejected again. */
class FileRejectedError extends Error {}

const FALLBACK_MESSAGE = "Something went wrong. Please try again.";

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
}

function subscribeToConnection(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** Asks for upload links. Waits by itself when the connection is lost or the user's limit is reached. */
async function requestLinks(workspaceId: string, knowledgeBaseId: string, files: readonly File[]): Promise<UploadLinkResult[]> {
  for (let waits = 0; ; waits++) {
    try {
      return await withRetries(() => requestUploadLinks(workspaceId, knowledgeBaseId, files), isConnectionError);
    } catch (cause) {
      const limited = cause instanceof ApiRequestError && cause.status === 429;
      if (!limited || waits >= LINK_LIMIT_MAX_WAITS) throw cause;
      await new Promise(resolve => setTimeout(resolve, LINK_LIMIT_WAIT_MS));
    }
  }
}

function toProgress(result: UploadLinkResult | undefined): UploadProgress {
  if (!result?.upload) throw new FileRejectedError(result?.error ?? FALLBACK_MESSAGE);
  return { link: result.upload, receivedAt: Date.now(), sentParts: [] };
}

/**
 * Adds files in two steps. First they are uploaded straight to storage, one at a time, so a large batch
 * never opens several connections at once. They then wait as "ready" until the user confirms them, and
 * only confirmed files become sources. Files that are never confirmed are deleted by storage after a
 * while. Failed files stay with their reason until they are retried or removed; a big file continues
 * after the parts that already arrived. When the connection is lost, the queue waits and goes on by
 * itself, also while files are being added. Files are checked before anything is sent.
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
  // The connection was lost while files were being added. It is not known yet whether they were.
  const [confirmUnanswered, setConfirmUnanswered] = useState(false);
  const online = useSyncExternalStore(subscribeToConnection, () => navigator.onLine, () => true);
  // Files that are partly sent, by item id. Not shown, so it is not part of the items.
  const progress = useRef(new Map<number, UploadProgress>());
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => { left.current = true; };
  }, []);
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

  /** Deletes the stored copy of a file that will not be added. A failure only leaves it to expire. */
  const discardUploaded = useCallback((uploadId: string) => {
    if (uploadId === "") return;
    cancelFileUpload(latest.current.workspaceId, latest.current.knowledgeBaseId, uploadId).catch(() => {
      /* storage deletes unconfirmed files by itself */
    });
  }, []);

  /** Forgets a partly sent file and deletes the parts that arrived. */
  const discardProgress = useCallback((id: number) => {
    const sent = progress.current.get(id);
    if (!sent) return;
    progress.current.delete(id);
    discardUploaded(sent.link.uploadId);
  }, [discardUploaded]);

  /** Sends one file and returns its upload id. Continues a partly sent file while its link still works. */
  const send = useCallback(async (item: UploadItem): Promise<string> => {
    const { workspaceId: workspace, knowledgeBaseId: target } = latest.current;
    for (let startedOver = false; ; startedOver = true) {
      let current = progress.current.get(item.id);
      if (!current || !isLinkUsable(current)) {
        discardProgress(item.id);
        current = toProgress((await requestLinks(workspace, target, [item.file]))[0]);
        progress.current.set(item.id, current);
      }
      try {
        await sendFileToStorage(workspace, target, current, item.file);
        progress.current.delete(item.id);
        return current.link.uploadId;
      } catch (cause) {
        if (!needsNewLink(cause)) throw cause;
        discardProgress(item.id);
        if (startedOver) throw cause;
      }
    }
  }, [discardProgress]);

  const upload = useCallback(async () => {
    if (uploading.current) return;
    uploading.current = true;
    try {
      // Nobody can add the files after the page was left, so the rest is not sent.
      while (!left.current) {
        const batch = itemsRef.current.filter(item => item.status === "waiting").slice(0, FILES_PER_REQUEST);
        if (batch.length === 0) break;
        patch(batch.map(item => item.id), { status: "uploading" });

        // One request gets the links of the whole batch. Files that were partly sent already have theirs.
        const withoutLink = batch.filter(item => !progress.current.has(item.id));
        const rejected = new Map<number, string>();
        if (withoutLink.length > 0) {
          try {
            const results = await requestLinks(latest.current.workspaceId, latest.current.knowledgeBaseId, withoutLink.map(item => item.file));
            for (const [index, item] of withoutLink.entries()) {
              try {
                progress.current.set(item.id, toProgress(results[index]));
              } catch (cause) {
                rejected.set(item.id, cause instanceof FileRejectedError ? cause.message : FALLBACK_MESSAGE);
              }
            }
          } catch (cause) {
            const status = cause instanceof ApiRequestError ? cause.status : 0;
            // An ended session fails every later request the same way, so the rest stop here too.
            const sessionEnded = status === 401;
            const batchIds = batch.map(item => item.id);
            commit(itemsRef.current.map(item =>
              batchIds.includes(item.id) || (sessionEnded && item.status === "waiting")
                ? { ...item, status: "failed", error: errorMessage(cause), retryable: !FINAL_STATUSES.has(status) }
                : item,
            ));
            continue;
          }
        }

        for (const item of batch) {
          if (left.current) break;
          const reason = rejected.get(item.id);
          if (reason !== undefined) {
            fail(item.id, reason, false);
            continue;
          }
          try {
            patch([item.id], { status: "ready", uploadId: await send(item), error: "" });
          } catch (cause) {
            if (cause instanceof FileRejectedError) fail(item.id, cause.message, false);
            else fail(item.id, errorMessage(cause), true);
          }
        }
      }
    } finally {
      uploading.current = false;
    }
  }, [commit, fail, patch, send]);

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
   * Asks the server to add files. Without an answer nobody knows whether they were added, so the same
   * request is sent again until there is one. The server never adds the same upload twice.
   */
  const confirmUntilAnswered = useCallback(async (batch: readonly UploadItem[]): Promise<ConfirmResult[]> => {
    const { workspaceId: workspace, knowledgeBaseId: target } = latest.current;
    const files = batch.map(item => ({ uploadId: item.uploadId, name: item.file.name }));
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return await confirmFileUploads(workspace, target, files);
        } catch (cause) {
          if (!isConnectionError(cause) || left.current) throw cause;
          setConfirmUnanswered(true);
          await waitForDelayOrOnline(CONFIRM_DELAYS_MS[Math.min(attempt, CONFIRM_DELAYS_MS.length - 1)]!);
        }
      }
    } finally {
      setConfirmUnanswered(false);
    }
  }, []);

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
          const results = await confirmUntilAnswered(batch);
          for (const [index, item] of batch.entries()) {
            const result = results[index];
            if (result?.source) {
              commit(itemsRef.current.filter(other => other.id !== item.id));
              added++;
              latest.current.onAdded(result.source);
            } else if (result?.retryable) {
              // A temporary problem. The file is still in storage, so it can be added again as it is.
              patch([item.id], { status: "ready" });
              setConfirmError(result.error ?? FALLBACK_MESSAGE);
            } else {
              // The file is gone or was refused, so another try means uploading it again.
              fail(item.id, result?.error ?? FALLBACK_MESSAGE, true);
            }
          }
        } catch (cause) {
          // The server answered with an error, so the files are still in storage and can be confirmed again.
          patch(batchIds, { status: "ready" });
          setConfirmError(errorMessage(cause));
          break;
        }
      }
    } finally {
      confirming.current = false;
    }
    return added;
  }, [commit, confirmUntilAnswered, fail, patch]);

  const retry = useCallback((id: number) => {
    setConfirmError("");
    patch([id], { status: "waiting", error: "" });
    void upload();
  }, [patch, upload]);

  /** Removes a waiting, ready or failed file. A file that is being sent or added cannot be removed. */
  const dismiss = useCallback((id: number) => {
    const item = itemsRef.current.find(other => other.id === id);
    if (!item || item.status === "uploading" || item.status === "adding") return;
    if (item.status === "ready") discardUploaded(item.uploadId);
    discardProgress(id);
    commit(itemsRef.current.filter(other => other.id !== id));
  }, [commit, discardProgress, discardUploaded]);

  /** Drops every ready and failed file. Files that are still moving keep going. */
  const cancelAll = useCallback(() => {
    setConfirmError("");
    for (const item of itemsRef.current) {
      if (item.status === "ready") discardUploaded(item.uploadId);
      if (item.status === "failed") discardProgress(item.id);
    }
    commit(itemsRef.current.filter(item => item.status !== "ready" && item.status !== "failed"));
  }, [commit, discardProgress, discardUploaded]);

  const clearFailed = useCallback(() => {
    for (const item of itemsRef.current) {
      if (item.status === "failed") discardProgress(item.id);
    }
    commit(itemsRef.current.filter(item => item.status !== "failed"));
  }, [commit, discardProgress]);

  // Files that are moving or waiting for the user's confirmation are lost when the page closes.
  const busy = items.some(item => item.status !== "failed");

  // Shown while the queue waits for the connection. It goes on by itself, so the user does nothing.
  const connectionLost = confirmUnanswered || (!online && items.some(item => item.status === "uploading" || item.status === "waiting"));

  // Leaving the page would cancel the uploads, so the browser asks first.
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  return { items, busy, confirmError, connectionLost, enqueue, confirm, retry, dismiss, cancelAll, clearFailed };
}
