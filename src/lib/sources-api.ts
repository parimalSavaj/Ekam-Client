import { ApiRequestError, apiRequest } from "@/lib/api-client";
import { withRetries } from "@/lib/connection";

export type SourceType = "pdf" | "web_page" | "text_file";
export type SourceStatus = "stored" | "processing" | "ready" | "failed";

export type Source = {
  id: string;
  knowledgeBaseId: string;
  type: SourceType;
  /** The file name for files, the web address for web pages. */
  name: string;
  /** Web pages only. */
  url: string | null;
  /** Files only. */
  sizeBytes: number | null;
  contentType: string | null;
  status: SourceStatus;
  createdAt: string;
  updatedAt: string;
};

/**
 * Largest file the upload dialog accepts, in megabytes. It matches the server default
 * (UPLOAD_MAX_FILE_MB); the server stays the authority and rejects larger files with its own message.
 */
export const MAX_FILE_MB = 50;

function basePath(workspaceId: string, knowledgeBaseId: string): string {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/knowledge-bases/${encodeURIComponent(knowledgeBaseId)}/sources`;
}

/** The whole knowledge base, counted by the server, whatever page or type is shown. */
export type SourcesSummary = {
  total: number;
  totalSizeBytes: number;
  countByType: Record<SourceType, number>;
};

export type SourcePage = {
  sources: Source[];
  /** Starts at 1. */
  page: number;
  pageSize: number;
  /** Sources on all pages of this list: of the requested type, or of every type. */
  total: number;
  summary: SourcesSummary;
};

/** Rows per page. */
const PAGE_SIZE = 20;

/** One page, newest first. A type of null lists every type. A page after the last one comes back empty. */
export function listSources(
  workspaceId: string,
  knowledgeBaseId: string,
  page: number,
  type: SourceType | null,
): Promise<SourcePage> {
  const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (type !== null) query.set("type", type);
  return apiRequest<SourcePage>(`${basePath(workspaceId, knowledgeBaseId)}?${query}`);
}

export function addWebPageSource(workspaceId: string, knowledgeBaseId: string, url: string): Promise<Source> {
  return apiRequest<Source>(`${basePath(workspaceId, knowledgeBaseId)}/web-pages`, { method: "POST", body: { url } });
}

/**
 * Most files one request may carry. The server allows 20; the client stays lower so a request with
 * very long file names still fits the server's request size limit.
 */
export const FILES_PER_REQUEST = 10;

/** A file of 8 MiB or less: sent straight to object storage in one request. */
export type SingleUploadLink = {
  kind: "single";
  uploadId: string;
  url: string;
  /** Form fields to send before the file, in this order. */
  fields: Record<string, string>;
};

/** One part of a multipart upload: send bytes [index * partSizeBytes, (index + 1) * partSizeBytes) with PUT. */
export type UploadPartLink = {
  partNumber: number;
  url: string;
};

/** A bigger file: cut into parts and sent part by part, then joined with a call to completeMultipartUpload. */
export type MultipartUploadLink = {
  kind: "multipart";
  uploadId: string;
  /** Size of every part except the last, which can be shorter. */
  partSizeBytes: number;
  parts: UploadPartLink[];
};

export type UploadLink = SingleUploadLink | MultipartUploadLink;

/** A part that storage has received, with the ETag it answered with. */
type SentPart = { partNumber: number; etag: string };

/** One file on its way to storage. Keep it when sending fails: sending again continues after the parts already sent. */
export type UploadProgress = {
  link: UploadLink;
  /** When the link was received (Date.now()). */
  receivedAt: number;
  /** Kind multipart only. Grows while the file is being sent. */
  sentParts: SentPart[];
};

// Links work for 15 minutes (single) and 60 minutes (multipart). They are replaced a little earlier.
const SINGLE_LINK_USABLE_MS = 13 * 60 * 1_000;
const MULTIPART_LINK_USABLE_MS = 55 * 60 * 1_000;

/** False when the link is about to expire, so the file needs a new one and starts from the beginning. */
export function isLinkUsable({ link, receivedAt }: UploadProgress): boolean {
  return Date.now() - receivedAt < (link.kind === "single" ? SINGLE_LINK_USABLE_MS : MULTIPART_LINK_USABLE_MS);
}

/** Longest wait for one file or part, so a connection that hangs is noticed. Slow connections still fit. */
const SEND_TIMEOUT_MS = 10 * 60 * 1_000;
/** Longest wait for the answer to a confirm. Asking again is safe, so it does not have to be exact. */
const CONFIRM_TIMEOUT_MS = 90 * 1_000;

/** The answer for one requested file: a link to upload to, or the reason the file was rejected. */
export type UploadLinkResult = {
  name: string;
  upload: UploadLink | null;
  error: string | null;
};

/** The result for one confirmed file: the new source, or the reason it could not be added. */
export type ConfirmResult = {
  uploadId: string;
  source: Source | null;
  error: string | null;
  /** True when the file is still in storage, so the same upload can be confirmed again. */
  retryable: boolean;
};

/**
 * Step 1 of adding files: asks the server to check them and to give an upload link for each accepted
 * one. The answers come in the same order as the files. Nothing is saved until the files are confirmed.
 */
export async function requestUploadLinks(
  workspaceId: string,
  knowledgeBaseId: string,
  files: readonly File[],
): Promise<UploadLinkResult[]> {
  const data = await apiRequest<{ files: UploadLinkResult[] }>(`${basePath(workspaceId, knowledgeBaseId)}/files/upload-urls`, {
    method: "POST",
    body: { files: files.map(file => ({ name: file.name, sizeBytes: file.size })) },
  });
  return data.files;
}

/** Storage does not accept the file or the link (expired, or the upload is gone). The file needs a new link. */
function isRefusedByStorage(status: number): boolean {
  return status === 400 || status === 403 || status === 404;
}

/** True when sending with the same link again cannot work, so the file has to start over with a new one. */
export function needsNewLink(cause: unknown): boolean {
  return cause instanceof ApiRequestError && isRefusedByStorage(cause.status);
}

/** Sends one request straight to object storage and returns its response, or throws an ApiRequestError. */
async function sendToStorage(request: () => Promise<Response>): Promise<Response> {
  let response: Response;
  try {
    // No cookies go to storage: its link already carries the permission.
    response = await request();
  } catch {
    throw new ApiRequestError(0, "Could not reach file storage. Check your connection and try again.");
  }
  if (!response.ok) {
    throw new ApiRequestError(
      response.status,
      isRefusedByStorage(response.status)
        ? "File storage did not accept the file. The upload link may have expired."
        : "The upload did not finish. Please try again.",
    );
  }
  return response;
}

/**
 * Step 2 for a small file (kind single): sends it straight to object storage, not through the Ekam
 * server, in one request. The storage server enforces the size and type the link was made for.
 */
async function sendSingleFileToStorage(link: SingleUploadLink, file: File): Promise<void> {
  const form = new FormData();
  // Storage reads the fields in order and needs the file last.
  for (const [name, value] of Object.entries(link.fields)) form.append(name, value);
  form.append("file", file);
  await withRetries(() => sendToStorage(() =>
    fetch(link.url, { method: "POST", body: form, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) })));
}

/**
 * Step 2 for a bigger file (kind multipart): sends one part at a time with PUT, straight to object
 * storage, and keeps the ETag header storage answers with for each part. Parts that are already in
 * sentParts are skipped, so a failed upload continues where it stopped.
 */
async function sendMissingPartsToStorage(link: MultipartUploadLink, sentParts: SentPart[], file: File): Promise<void> {
  const sent = new Set(sentParts.map(part => part.partNumber));
  for (const part of link.parts) {
    if (sent.has(part.partNumber)) continue;
    const start = (part.partNumber - 1) * link.partSizeBytes;
    const body = file.slice(start, Math.min(start + link.partSizeBytes, file.size));
    const response = await withRetries(() => sendToStorage(() =>
      fetch(part.url, { method: "PUT", body, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) })));
    const etag = response.headers.get("ETag");
    if (etag === null) {
      throw new ApiRequestError(0, "File storage did not confirm part of the upload. Please try again.");
    }
    sentParts.push({ partNumber: part.partNumber, etag });
  }
}

/**
 * Step 2: sends the file straight to object storage, not through the Ekam server, either in one
 * request (kind single) or part by part (kind multipart, which is then joined by completeMultipartUpload).
 * Short problems are retried here. When it still fails, call it again with the same progress to continue.
 */
export async function sendFileToStorage(
  workspaceId: string,
  knowledgeBaseId: string,
  { link, sentParts }: UploadProgress,
  file: File,
): Promise<void> {
  if (link.kind === "single") {
    await sendSingleFileToStorage(link, file);
    return;
  }
  await sendMissingPartsToStorage(link, sentParts, file);
  await withRetries(() => completeMultipartUpload(workspaceId, knowledgeBaseId, link.uploadId, sentParts));
}

/**
 * Joins the parts of a multipart upload (kind multipart) into one file in temporary storage. Only
 * needed for files cut into parts; a single upload needs no extra step. Safe to call again if the
 * answer to an earlier call was lost.
 */
export function completeMultipartUpload(
  workspaceId: string,
  knowledgeBaseId: string,
  uploadId: string,
  parts: readonly SentPart[],
): Promise<{ uploadId: string }> {
  return apiRequest<{ uploadId: string }>(
    `${basePath(workspaceId, knowledgeBaseId)}/files/uploads/${encodeURIComponent(uploadId)}/complete`,
    { method: "POST", body: { parts } },
  );
}

/**
 * Step 3: turns uploaded files into sources. The server checks each file again, so every file has its own
 * result, in the same order as the files that were sent. Safe to call again when the answer was lost:
 * a file that was already added answers with the same source.
 */
export async function confirmFileUploads(
  workspaceId: string,
  knowledgeBaseId: string,
  files: readonly { uploadId: string; name: string }[],
): Promise<ConfirmResult[]> {
  const data = await apiRequest<{ files: ConfirmResult[] }>(`${basePath(workspaceId, knowledgeBaseId)}/files/confirm`, {
    method: "POST",
    body: { files },
    timeoutMs: CONFIRM_TIMEOUT_MS,
  });
  return data.files;
}

/** Deletes a file that was uploaded but not confirmed. Succeeds when the file is already gone. */
export function cancelFileUpload(workspaceId: string, knowledgeBaseId: string, uploadId: string): Promise<{ uploadId: string }> {
  return apiRequest<{ uploadId: string }>(
    `${basePath(workspaceId, knowledgeBaseId)}/files/uploads/${encodeURIComponent(uploadId)}`,
    { method: "DELETE" },
  );
}

export function deleteSource(workspaceId: string, knowledgeBaseId: string, id: string): Promise<{ id: string }> {
  return apiRequest<{ id: string }>(`${basePath(workspaceId, knowledgeBaseId)}/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
