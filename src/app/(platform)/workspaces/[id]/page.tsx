"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Library, Pencil, Plus, Trash } from "lucide-react";
import { CreateKnowledgeBaseDialog } from "@/components/knowledge-bases/create-knowledge-base-dialog";
import { KnowledgeBaseCard } from "@/components/knowledge-bases/knowledge-base-card";
import { ActionMenu } from "@/components/platform/action-menu";
import { Breadcrumbs } from "@/components/platform/breadcrumbs";
import { ConfirmDeleteDialog } from "@/components/platform/confirm-delete-dialog";
import { DotList } from "@/components/platform/dot-list";
import { EmptyState } from "@/components/platform/empty-state";
import { LoadError } from "@/components/platform/load-error";
import { CardGridPlaceholder, HeaderPlaceholder } from "@/components/platform/loading-placeholders";
import { PageHeader } from "@/components/platform/page-header";
import { Pagination } from "@/components/platform/pagination";
import { SectionHeader } from "@/components/platform/section-header";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/components/workspaces/format-date";
import { RenameWorkspaceDialog } from "@/components/workspaces/rename-workspace-dialog";
import { ApiRequestError, errorMessage } from "@/lib/api-client";
import { listKnowledgeBases, type KnowledgeBasePage } from "@/lib/knowledge-bases-api";
import { deleteWorkspace, getWorkspace, type Workspace } from "@/lib/workspaces-api";

type LoadState = "loading" | "ready" | "missing" | "error";
type OpenDialog = "" | "create" | "rename" | "delete";

const TRAIL_ROOT = { label: "Workspaces", href: "/workspaces" };

const HEADING_ID = "knowledge-bases-heading";

/** The page number in the address. Anything that is not a whole number of 1 or more means page 1. */
function pageFrom(value: string | null): number {
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 ? page : 1;
}

export default function WorkspacePage() {
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [state, setState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState("");
  const page = pageFrom(useSearchParams().get("page"));
  // The last page that loaded. It stays on screen while the next one loads.
  const [list, setList] = useState<KnowledgeBasePage | null>(null);
  const [listError, setListError] = useState("");
  const [listAttempt, setListAttempt] = useState(0);
  const shownPage = useRef<number | null>(null);
  const [dialog, setDialog] = useState<OpenDialog>("");
  const [notice, setNotice] = useState("");

  const loadWorkspace = useCallback(async () => {
    try {
      setWorkspace(await getWorkspace(id));
      setState("ready");
    } catch (cause) {
      // 400 (malformed id) and 404 (missing or someone else's) look the same to the user.
      if (cause instanceof ApiRequestError && (cause.status === 404 || cause.status === 400)) {
        setState("missing");
      } else {
        setLoadError(errorMessage(cause));
        setState("error");
      }
    }
  }, [id]);

  useEffect(() => {
    queueMicrotask(() => { void loadWorkspace(); });
  }, [loadWorkspace]);

  useEffect(() => {
    // Set when another page is opened first, so a slow answer never replaces a newer one.
    let cancelled = false;
    listKnowledgeBases(id, page)
      .then(result => {
        if (cancelled) return;
        const lastPage = Math.max(1, Math.ceil(result.total / result.pageSize));
        // The page no longer exists, for example after its last knowledge base was deleted.
        if (page > lastPage) { router.replace(`/workspaces/${id}?page=${lastPage}`, { scroll: false }); return; }
        setListError("");
        setList(result);
        // After a page change, start at the top of the new page. The link that was used may be gone or disabled now.
        if (shownPage.current !== null && shownPage.current !== page) document.getElementById(HEADING_ID)?.focus();
        shownPage.current = page;
      })
      .catch((cause: unknown) => { if (!cancelled) setListError(errorMessage(cause)); });
    return () => { cancelled = true; };
  }, [id, page, listAttempt, router]);

  function open(next: OpenDialog) {
    setNotice("");
    setDialog(next);
  }

  async function remove() {
    try {
      await deleteWorkspace(id);
    } catch (cause) {
      // Already gone (for example deleted in another tab): the goal is reached.
      if (!(cause instanceof ApiRequestError && cause.status === 404)) throw cause;
    }
    router.replace("/workspaces");
  }

  if (state === "loading") {
    return <>
      <Breadcrumbs items={[TRAIL_ROOT, { label: "Workspace" }]} />
      <HeaderPlaceholder label="Loading workspace..." />
      <CardGridPlaceholder label="Loading knowledge bases..." />
    </>;
  }

  if (state === "missing") {
    return <>
      <Breadcrumbs items={[TRAIL_ROOT, { label: "Not found" }]} />
      <PageHeader title="Workspace not found" description="It may have been deleted, or it may belong to another account." />
    </>;
  }

  if (state === "error" || !workspace) {
    return <>
      <Breadcrumbs items={[TRAIL_ROOT, { label: "Workspace" }]} />
      <PageHeader eyebrow="WORKSPACE" title="Workspace" />
      <LoadError message={loadError} onRetry={() => { setState("loading"); void loadWorkspace(); }} />
    </>;
  }

  const count = list?.total;
  const meta = <DotList items={[
    count !== undefined && (count === 0 ? "No knowledge bases yet" : count === 1 ? "1 knowledge base" : `${count} knowledge bases`),
    `Created ${formatDate(workspace.createdAt)}`,
  ]} />;

  return <>
    <Breadcrumbs items={[TRAIL_ROOT, { label: workspace.name }]} />
    <PageHeader
      eyebrow="WORKSPACE"
      title={<span className="wrap-anywhere">{workspace.name}</span>}
      meta={meta}
      actions={<>
        <Button className="max-sm:flex-1" onClick={() => open("create")}><Plus aria-hidden="true" />New knowledge base</Button>
        <ActionMenu label="Workspace actions" entries={[
          { kind: "action", label: "Rename workspace", icon: Pencil, onSelect: () => open("rename") },
          { kind: "separator" },
          { kind: "action", label: "Delete workspace", icon: Trash, destructive: true, onSelect: () => open("delete") },
        ]} />
      </>}
    />

    {notice && <Alert variant="success" className="mb-6">{notice}</Alert>}

    <section aria-labelledby={HEADING_ID} aria-busy={!listError && list?.page !== page}>
      <SectionHeader id={HEADING_ID} title="Knowledge bases" count={count || undefined} />
      {listError ? (
        <LoadError message={listError} onRetry={() => { setListError(""); setListAttempt(attempt => attempt + 1); }} />
      ) : list === null ? (
        <CardGridPlaceholder label="Loading knowledge bases..." />
      ) : list.total === 0 ? (
        <EmptyState
          icon={Library}
          headingLevel="h3"
          title="Create your first knowledge base"
          description="A knowledge base keeps the sources on one subject together, such as a product handbook or a support playbook, so you can ask questions about just that."
          actions={<Button variant="outline" onClick={() => open("create")}><Plus aria-hidden="true" />Create knowledge base</Button>}
        />
      ) : <>
        <ul className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {list.knowledgeBases.map(knowledgeBase => <li key={knowledgeBase.id} className="min-w-0">
            <KnowledgeBaseCard knowledgeBase={knowledgeBase} />
          </li>)}
        </ul>
        <Pagination
          label="Knowledge base pages"
          page={list.page}
          pageCount={Math.ceil(list.total / list.pageSize)}
          hrefFor={target => `/workspaces/${workspace.id}?page=${target}`}
        />
      </>}
    </section>

    <CreateKnowledgeBaseDialog
      workspaceId={workspace.id}
      open={dialog === "create"}
      onOpenChange={next => setDialog(next ? "create" : "")}
      onCreated={knowledgeBase => router.push(`/workspaces/${workspace.id}/knowledge-bases/${knowledgeBase.id}`)}
    />
    <RenameWorkspaceDialog
      workspace={workspace}
      open={dialog === "rename"}
      onOpenChange={next => setDialog(next ? "rename" : "")}
      onRenamed={renamed => { setWorkspace(renamed); setDialog(""); setNotice("Workspace renamed."); }}
    />
    <ConfirmDeleteDialog
      open={dialog === "delete"}
      onOpenChange={next => setDialog(next ? "delete" : "")}
      title="Delete this workspace?"
      description={<>This permanently deletes the workspace &ldquo;{workspace.name}&rdquo;, its knowledge bases and their sources. This cannot be undone.</>}
      keepLabel="Keep workspace"
      onConfirm={remove}
    />
  </>;
}
