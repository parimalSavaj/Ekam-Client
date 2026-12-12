import { apiRequest } from "@/lib/api-client";

export type KnowledgeBase = {
  id: string;
  workspaceId: string;
  name: string;
  /** Null when no description was written. */
  description: string | null;
  createdAt: string;
  updatedAt: string;
};

function basePath(workspaceId: string): string {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/knowledge-bases`;
}

function pathFor(workspaceId: string, id: string): string {
  return `${basePath(workspaceId)}/${encodeURIComponent(id)}`;
}

export type KnowledgeBasePage = {
  knowledgeBases: KnowledgeBase[];
  /** Starts at 1. */
  page: number;
  pageSize: number;
  /** Knowledge bases in the whole workspace, not only on this page. */
  total: number;
};

/** Cards per page. Fills whole rows in the 2 and 3 column grids. */
const PAGE_SIZE = 12;

/** One page, oldest first. A page after the last one comes back empty. */
export function listKnowledgeBases(workspaceId: string, page: number): Promise<KnowledgeBasePage> {
  return apiRequest<KnowledgeBasePage>(`${basePath(workspaceId)}?page=${page}&pageSize=${PAGE_SIZE}`);
}

export function getKnowledgeBase(workspaceId: string, id: string): Promise<KnowledgeBase> {
  return apiRequest<KnowledgeBase>(pathFor(workspaceId, id));
}

export function createKnowledgeBase(
  workspaceId: string,
  input: { name: string; description: string },
): Promise<KnowledgeBase> {
  return apiRequest<KnowledgeBase>(basePath(workspaceId), { method: "POST", body: input });
}

/** An empty description clears it. */
export function updateKnowledgeBase(
  workspaceId: string,
  id: string,
  input: { name: string; description: string },
): Promise<KnowledgeBase> {
  return apiRequest<KnowledgeBase>(pathFor(workspaceId, id), { method: "PATCH", body: input });
}

export function deleteKnowledgeBase(workspaceId: string, id: string): Promise<{ id: string }> {
  return apiRequest<{ id: string }>(pathFor(workspaceId, id), { method: "DELETE" });
}
