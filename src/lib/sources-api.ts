import { ApiRequestError, apiRequest } from "@/lib/api-client";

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
export const MAX_FILE_MB = 20;

function basePath(workspaceId: string, knowledgeBaseId: string): string {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/knowledge-bases/${encodeURIComponent(knowledgeBaseId)}/sources`;
}

export async function listSources(workspaceId: string, knowledgeBaseId: string): Promise<Source[]> {
  const data = await apiRequest<{ sources: Source[] }>(basePath(workspaceId, knowledgeBaseId));
  return data.sources;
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

/** Answers to a file or link storage will not accept; trying again cannot fix those. */
function isRefusedByStorage(status: number): boolean {
  return status === 400 || status === 403;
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
  await sendToStorage(() => fetch(link.url, { method: "POST", body: form }));
}

/**
 * Step 2 for a bigger file (kind multipart): sends one part at a time with PUT, straight to object
 * storage, and keeps the ETag header storage answers with for each part. Calls onProgress after every
 * part so the caller can show how much of the file has been sent.
 */
async function sendMultipartFileToStorage(
  link: MultipartUploadLink,
  file: File,
  onProgress?: (sentBytes: number) => void,
): Promise<{ partNumber: number; etag: string }[]> {
  const parts: { partNumber: number; etag: string }[] = [];
  let sentBytes = 0;
  for (const part of link.parts) {
    const start = (part.partNumber - 1) * link.partSizeBytes;
    const end = Math.min(start + link.partSizeBytes, file.size);
    const body = file.slice(start, end);
    const response = await sendToStorage(() => fetch(part.url, { method: "PUT", body }));
    const etag = response.headers.get("ETag");
    if (etag === null) {
      throw new ApiRequestError(0, "File storage did not confirm part of the upload. Please try again.");
    }
    parts.push({ partNumber: part.partNumber, etag });
    sentBytes += end - start;
    onProgress?.(sentBytes);
  }
  return parts;
}

/**
 * Step 2: sends the file straight to object storage, not through the Ekam server, either in one
 * request (kind single) or part by part (kind multipart, which is then joined by completeMultipartUpload).
 */
export async function sendFileToStorage(
  workspaceId: string,
  knowledgeBaseId: string,
  link: UploadLink,
  file: File,
  onProgress?: (sentBytes: number) => void,
): Promise<void> {
  if (link.kind === "single") {
    await sendSingleFileToStorage(link, file);
    onProgress?.(file.size);
    return;
  }
  const parts = await sendMultipartFileToStorage(link, file, onProgress);
  await completeMultipartUpload(workspaceId, knowledgeBaseId, link.uploadId, parts);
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
  parts: readonly { partNumber: number; etag: string }[],
): Promise<{ uploadId: string }> {
  return apiRequest<{ uploadId: string }>(
    `${basePath(workspaceId, knowledgeBaseId)}/files/uploads/${encodeURIComponent(uploadId)}/complete`,
    { method: "POST", body: { parts } },
  );
}

/**
 * Step 3: turns uploaded files into sources. The server checks each file again, so every file has its own
 * result, in the same order as the files that were sent.
 */
export async function confirmFileUploads(
  workspaceId: string,
  knowledgeBaseId: string,
  files: readonly { uploadId: string; name: string }[],
): Promise<ConfirmResult[]> {
  const data = await apiRequest<{ files: ConfirmResult[] }>(`${basePath(workspaceId, knowledgeBaseId)}/files/confirm`, {
    method: "POST",
    body: { files },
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
