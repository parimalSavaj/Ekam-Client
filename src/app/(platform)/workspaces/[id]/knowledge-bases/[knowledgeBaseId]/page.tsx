"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { CloudUpload, Globe, Pencil, Trash, Upload } from "lucide-react";
import { EditKnowledgeBaseDialog } from "@/components/knowledge-bases/edit-knowledge-base-dialog";
import { ActionMenu } from "@/components/platform/action-menu";
import { Breadcrumbs } from "@/components/platform/breadcrumbs";
import { ConfirmDeleteDialog } from "@/components/platform/confirm-delete-dialog";
import { DotList } from "@/components/platform/dot-list";
import { EmptyState } from "@/components/platform/empty-state";
import { LoadError } from "@/components/platform/load-error";
import { HeaderPlaceholder, RowListPlaceholder } from "@/components/platform/loading-placeholders";
import { PageHeader } from "@/components/platform/page-header";
import { Pagination } from "@/components/platform/pagination";
import { SectionHeader } from "@/components/platform/section-header";
import { AddWebPageDialog } from "@/components/sources/add-web-page-dialog";
import { DropOverlay } from "@/components/sources/drop-overlay";
import { ACCEPT_ATTRIBUTE, FILE_RULES_TEXT, shortSourceTitle, summarizeSources } from "@/components/sources/source-format";
import { SourceList, type SourceFilter } from "@/components/sources/source-list";
import { UploadTray } from "@/components/sources/upload-tray";
import { useFileDrop } from "@/components/sources/use-file-drop";
import { useUploadQueue } from "@/components/sources/use-upload-queue";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/components/workspaces/format-date";
import { ApiRequestError, errorMessage } from "@/lib/api-client";
import { deleteKnowledgeBase, getKnowledgeBase, type KnowledgeBase } from "@/lib/knowledge-bases-api";
import { pageFrom } from "@/lib/page-number";
import { deleteSource, listSources, type Source, type SourcePage, type SourceType } from "@/lib/sources-api";
import { getWorkspace } from "@/lib/workspaces-api";

type LoadState = "loading" | "ready" | "missing" | "error";
type OpenDialog = "" | "web-page" | "edit" | "delete-knowledge-base" | "delete-source";

const HEADING_ID = "sources-heading";

/** The type filter in the address. Anything else means every type. */
function typeFrom(value: string | null): SourceType | null {
  return value === "pdf" || value === "web_page" || value === "text_file" ? value : null;
}

export default function KnowledgeBasePage() {
  const router = useRouter();
  const { id: workspaceId, knowledgeBaseId } = useParams<{ id: string; knowledgeBaseId: string }>();
  const [knowledgeBase, setKnowledgeBase] = useState<KnowledgeBase | null>(null);
  const [workspaceName, setWorkspaceName] = useState<string | null>(null);
  const [state, setState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState("");
  const searchParams = useSearchParams();
  const page = pageFrom(searchParams.get("page"));
  const type = typeFrom(searchParams.get("type"));
  const basePath = `/workspaces/${workspaceId}/knowledge-bases/${knowledgeBaseId}`;
  // The last page that loaded. It stays on screen while the next one loads.
  const [list, setList] = useState<SourcePage | null>(null);
  const [listError, setListError] = useState("");
  const [listAttempt, setListAttempt] = useState(0);
  // A source was added or deleted, so what is on screen is out of date until the list has loaded again.
  const [refreshing, setRefreshing] = useState(false);
  const shown = useRef<{ page: number; type: SourceType | null } | null>(null);
  const [dialog, setDialog] = useState<OpenDialog>("");
  // Kept after the dialog closes so its text does not change during the closing animation.
  const [sourceToDelete, setSourceToDelete] = useState<Source | null>(null);
  const [notice, setNotice] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const loadKnowledgeBase = useCallback(async () => {
    try {
      setKnowledgeBase(await getKnowledgeBase(workspaceId, knowledgeBaseId));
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
  }, [workspaceId, knowledgeBaseId]);

  useEffect(() => {
    queueMicrotask(() => { void loadKnowledgeBase(); });
  }, [loadKnowledgeBase]);

  const hrefFor = useCallback((targetPage: number, targetType: SourceType | null) => {
    const query = new URLSearchParams();
    if (targetType !== null) query.set("type", targetType);
    if (targetPage > 1) query.set("page", String(targetPage));
    return query.size > 0 ? `${basePath}?${query}` : basePath;
  }, [basePath]);

  useEffect(() => {
    // Set when another page or type is opened first, so a slow answer never replaces a newer one.
    let cancelled = false;
    listSources(workspaceId, knowledgeBaseId, page, type)
      .then(result => {
        if (cancelled) return;
        const lastPage = Math.max(1, Math.ceil(result.total / result.pageSize));
        // The type or the page no longer exists, for example after its last source was deleted.
        if (type !== null && result.total === 0) { router.replace(hrefFor(1, null), { scroll: false }); return; }
        if (page > lastPage) { router.replace(hrefFor(lastPage, type), { scroll: false }); return; }
        setListError("");
        setRefreshing(false);
        setList(result);
        // After a page change, start at the top of the new page. The link that was used may be gone or disabled now.
        // Choosing a type keeps the focus on the filter.
        if (shown.current && shown.current.type === type && shown.current.page !== page) document.getElementById(HEADING_ID)?.focus();
        shown.current = { page, type };
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setRefreshing(false);
        setListError(errorMessage(cause));
      });
    return () => { cancelled = true; };
  }, [workspaceId, knowledgeBaseId, page, type, listAttempt, router, hrefFor]);

  /** Loads the page on screen and the totals again. */
  function refreshList() {
    setRefreshing(true);
    setListAttempt(attempt => attempt + 1);
  }

  // Only used to label the middle crumb. If it fails the crumb says "Workspace" and the page still works.
  useEffect(() => {
    let cancelled = false;
    getWorkspace(workspaceId)
      .then(workspace => { if (!cancelled) setWorkspaceName(workspace.name); })
      .catch(() => { /* fall back to the generic label */ });
    return () => { cancelled = true; };
  }, [workspaceId]);

  /** New sources are at the top of the first page. A type filter could hide them, so it is cleared. */
  function showAdded() {
    refreshList();
    router.replace(hrefFor(1, null), { scroll: false });
  }

  const uploads = useUploadQueue({ workspaceId, knowledgeBaseId });
  // Once files are waiting to be added, adding them is the one main action of the page.
  const hasFilesToAdd = uploads.items.some(item => item.status === "ready");

  function addFiles(files: File[]) {
    setNotice("");
    uploads.enqueue(files);
  }

  async function confirmFiles() {
    setNotice("");
    const added = await uploads.confirm();
    if (added === 0) return;
    showAdded();
    setNotice(added === 1 ? "1 file added." : `${added} files added.`);
  }

  function cancelFiles() {
    setNotice("");
    uploads.cancelAll();
  }

  const dragging = useFileDrop(addFiles, state === "ready" && dialog === "");

  function open(next: OpenDialog) {
    setNotice("");
    setDialog(next);
  }

  function chooseFiles() {
    setNotice("");
    fileInput.current?.click();
  }

  async function removeKnowledgeBase() {
    try {
      await deleteKnowledgeBase(workspaceId, knowledgeBaseId);
    } catch (cause) {
      // Already gone (for example deleted in another tab): the goal is reached.
      if (!(cause instanceof ApiRequestError && cause.status === 404)) throw cause;
    }
    router.replace(`/workspaces/${workspaceId}`);
  }

  async function removeSource() {
    if (!sourceToDelete) return;
    try {
      await deleteSource(workspaceId, knowledgeBaseId, sourceToDelete.id);
    } catch (cause) {
      if (!(cause instanceof ApiRequestError && cause.status === 404)) throw cause;
    }
    const removedId = sourceToDelete.id;
    // The row goes away at once. The refresh brings the totals and the source that moves up from the next page.
    setList(current => current && { ...current, sources: current.sources.filter(source => source.id !== removedId) });
    refreshList();
    setNotice("Source deleted.");
  }

  const trail = (current: string) => [
    { label: "Workspaces", href: "/workspaces" },
    { label: workspaceName ?? "Workspace", href: `/workspaces/${workspaceId}` },
    { label: current },
  ];

  if (state === "loading") {
    return <div className="max-w-4xl">
      <Breadcrumbs items={trail("Knowledge base")} />
      <HeaderPlaceholder label="Loading knowledge base..." />
      <RowListPlaceholder label="Loading sources..." />
    </div>;
  }

  if (state === "missing") {
    return <>
      <Breadcrumbs items={trail("Not found")} />
      <PageHeader title="Knowledge base not found" description="It may have been deleted, or it may belong to another account." />
    </>;
  }

  if (state === "error" || !knowledgeBase) {
    return <>
      <Breadcrumbs items={trail("Knowledge base")} />
      <PageHeader eyebrow="KNOWLEDGE BASE" title="Knowledge base" />
      <LoadError message={loadError} onRetry={() => { setState("loading"); void loadKnowledgeBase(); }} />
    </>;
  }

  const meta = <DotList items={[...(list ? summarizeSources(list.summary) : []), `Created ${formatDate(knowledgeBase.createdAt)}`]} />;

  return <div className="max-w-4xl">
    <Breadcrumbs items={trail(knowledgeBase.name)} />
    <PageHeader
      eyebrow="KNOWLEDGE BASE"
      title={<span className="wrap-anywhere">{knowledgeBase.name}</span>}
      description={knowledgeBase.description ?? undefined}
      meta={meta}
      actions={<>
        {/* On phones this moves into the menu, so the header keeps one row: Upload files and the menu. */}
        <Button variant="outline" className="max-sm:hidden" onClick={() => open("web-page")}><Globe aria-hidden="true" />Add web page</Button>
        <Button variant={hasFilesToAdd ? "outline" : "default"} className="max-sm:flex-1" onClick={chooseFiles}><Upload aria-hidden="true" />Upload files</Button>
        <ActionMenu label="Knowledge base actions" entries={[
          { kind: "action", label: "Add web page", icon: Globe, className: "sm:hidden", onSelect: () => open("web-page") },
          { kind: "action", label: "Edit name and description", icon: Pencil, onSelect: () => open("edit") },
          { kind: "separator" },
          { kind: "action", label: "Delete knowledge base", icon: Trash, destructive: true, onSelect: () => open("delete-knowledge-base") },
        ]} />
      </>}
    />

    {/* Opened by the Upload files buttons; the visible controls are those buttons. */}
    <input
      ref={fileInput}
      type="file"
      multiple
      accept={ACCEPT_ATTRIBUTE}
      hidden
      tabIndex={-1}
      onChange={event => {
        const files = Array.from(event.target.files ?? []);
        // Cleared so choosing the same file again still counts as a change.
        event.target.value = "";
        addFiles(files);
      }}
    />

    {notice && <Alert variant="success" className="mb-6">{notice}</Alert>}

    <section aria-labelledby={HEADING_ID} aria-busy={refreshing || (!listError && (list?.page !== page || list === null))}>
      <SectionHeader id={HEADING_ID} title="Sources" count={list?.summary.total || undefined} />

      {uploads.items.length > 0 && <UploadTray
        items={uploads.items}
        confirmError={uploads.confirmError}
        connectionLost={uploads.connectionLost}
        onConfirm={() => { void confirmFiles(); }}
        onCancelAll={cancelFiles}
        onRetry={uploads.retry}
        onDismiss={uploads.dismiss}
        onClearFailed={uploads.clearFailed}
      />}

      {listError ? (
        <LoadError message={listError} onRetry={() => { setListError(""); refreshList(); }} />
      ) : list === null || (refreshing && list.sources.length === 0) ? (
        <RowListPlaceholder label="Loading sources..." />
      ) : list.summary.total === 0 ? (
        // Files in the upload tray are the first sources on their way, so the invitation steps aside.
        uploads.items.length === 0 && <EmptyState
          icon={CloudUpload}
          headingLevel="h3"
          className="border-dashed border-input"
          title="Add the first sources"
          description={<>Drag files anywhere onto this page, or choose them from your computer. {FILE_RULES_TEXT}</>}
          actions={<>
            <Button variant="outline" onClick={chooseFiles}><Upload aria-hidden="true" />Choose files</Button>
            <Button variant="outline" onClick={() => open("web-page")}><Globe aria-hidden="true" />Add web page</Button>
          </>}
        />
      ) : <>
        <SourceList
          sources={list.sources}
          summary={list.summary}
          filter={type ?? "all"}
          onFilterChange={(next: SourceFilter) => router.replace(hrefFor(1, next === "all" ? null : next), { scroll: false })}
          onDelete={source => { setSourceToDelete(source); open("delete-source"); }}
        />
        <Pagination
          label="Source pages"
          page={list.page}
          pageCount={Math.ceil(list.total / list.pageSize)}
          hrefFor={target => hrefFor(target, type)}
        />
        <p className="mt-4 text-xs text-muted-foreground">
          Sources are stored as soon as you add them. Reading and indexing them for questions comes in a later step.
          Drag more files onto this page at any time.
        </p>
      </>}
    </section>

    <DropOverlay visible={dragging} knowledgeBaseName={knowledgeBase.name} />

    <AddWebPageDialog
      workspaceId={workspaceId}
      knowledgeBaseId={knowledgeBase.id}
      open={dialog === "web-page"}
      onOpenChange={next => setDialog(next ? "web-page" : "")}
      onAdded={() => {
        showAdded();
        setDialog("");
        setNotice("Web page added.");
      }}
    />
    <EditKnowledgeBaseDialog
      knowledgeBase={knowledgeBase}
      open={dialog === "edit"}
      onOpenChange={next => setDialog(next ? "edit" : "")}
      onSaved={saved => { setKnowledgeBase(saved); setDialog(""); setNotice("Changes saved."); }}
    />
    <ConfirmDeleteDialog
      open={dialog === "delete-knowledge-base"}
      onOpenChange={next => setDialog(next ? "delete-knowledge-base" : "")}
      title="Delete this knowledge base?"
      description={<>This permanently deletes the knowledge base &ldquo;{knowledgeBase.name}&rdquo; and all of its sources. This cannot be undone.</>}
      keepLabel="Keep knowledge base"
      onConfirm={removeKnowledgeBase}
    />
    <ConfirmDeleteDialog
      open={dialog === "delete-source"}
      onOpenChange={next => setDialog(next ? "delete-source" : "")}
      title="Delete this source?"
      description={sourceToDelete?.type === "web_page"
        ? <>This removes the web page &ldquo;{shortSourceTitle(sourceToDelete)}&rdquo; from this knowledge base. This cannot be undone.</>
        : <>This permanently deletes &ldquo;{sourceToDelete ? shortSourceTitle(sourceToDelete) : ""}&rdquo; and its stored file. This cannot be undone.</>}
      keepLabel="Keep source"
      onConfirm={removeSource}
      focusAfterDelete={() => document.getElementById(HEADING_ID)}
    />
  </div>;
}
