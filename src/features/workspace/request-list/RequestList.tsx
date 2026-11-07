import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useShallow } from "zustand/react/shallow";
import { Eye, Loader2, Pin, Trash2 } from "lucide-react";

import { graphApi } from "@/api";
import { MethodLabel, StatusBadge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast";
import { messages, plural, useT } from "@/i18n";
import { formatTime } from "@/lib/format";
import { errorMessage } from "@/lib/tauri";
import { cn } from "@/lib/utils";
import { useGraphStore } from "@/stores/graphStore";
import { useRequestListStore } from "@/stores/requestListStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { requestGroupKey, type NodeGroup, type ProjectId, type RequestGroup } from "@/types/domain";

import { deriveGraph } from "../graph/buildGraph";
import { NodeRemovalDialog } from "../graph/NodeRemovalDialog";

const ROW_HEIGHT = 70;
/** Vertical/horizontal offset of each card drawn behind a stack. */
const STACK_OFFSET = 3;
/** Start fetching the next page when this close to the end of loaded rows. */
const PREFETCH_THRESHOLD = 40;

/** Group keys of the requests currently shown as a node in the graph. */
function useGraphGroupKeys(): ReadonlySet<string> {
  const requests = useGraphStore((s) => s.requests);
  const links = useGraphStore((s) => s.links);
  const positions = useGraphStore((s) => s.positions);
  const hidden = useGraphStore((s) => s.hidden);
  return useMemo(() => {
    const keys = new Set<string>();
    for (const node of deriveGraph(requests, links, positions, hidden).nodes) {
      if (node.type === "request") keys.add(requestGroupKey(node.data.request));
    }
    return keys;
  }, [requests, links, positions, hidden]);
}

/**
 * Shows a request in the graph: un-hides or pins it when needed, then
 * highlights its node and switches to the graph view.
 */
async function viewInGraph(group: RequestGroup, inGraph: boolean): Promise<void> {
  const key = requestGroupKey(group);
  const store = useGraphStore.getState();
  try {
    const hiddenNode = store.hidden.get(key);
    if (hiddenNode) {
      await graphApi.unhideNode(group.projectId, hiddenNode);
      store.unhide(hiddenNode);
    }
    if (!inGraph && !hiddenNode) {
      await graphApi.pin(group.projectId, group.id);
      store.pin(group);
    }
    store.highlight(key);
    useWorkspaceStore.getState().showGraph();
  } catch (error: unknown) {
    toast.error(errorMessage(error));
  }
}

interface ListMenu {
  group: RequestGroup;
  inGraph: boolean;
  x: number;
  y: number;
}

/**
 * Virtualized, infinitely scrolling list: only visible rows are mounted and
 * only lightweight summaries are kept in memory.
 */
export function RequestList() {
  const { items, total, loading, error, query, loadMore } = useRequestListStore(
    useShallow((s) => ({
      items: s.items,
      total: s.total,
      loading: s.loading,
      error: s.error,
      query: s.query,
      loadMore: s.loadMore,
    })),
  );
  const t = useT();
  const selectedId = useWorkspaceStore((s) => (s.view.kind === "request" ? s.view.requestId : null));
  const selectedGroup = useWorkspaceStore((s) => s.selectedGroup);
  const scrollRef = useRef<HTMLDivElement>(null);
  const graphKeys = useGraphGroupKeys();
  const [menu, setMenu] = useState<ListMenu | null>(null);
  const [removing, setRemoving] = useState<{ projectId: ProjectId; nodes: NodeGroup[] } | null>(null);
  const openMenu = useCallback((event: MouseEvent, group: RequestGroup, inGraph: boolean) => {
    event.preventDefault();
    setMenu({ group, inGraph, x: event.clientX, y: event.clientY });
  }, []);

  useEffect(() => {
    if (menu === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual is intentionally not memoized.
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });
  const virtualItems = virtualizer.getVirtualItems();
  const lastVisible = virtualItems[virtualItems.length - 1]?.index ?? -1;

  useEffect(() => {
    if (lastVisible >= items.length - PREFETCH_THRESHOLD) void loadMore();
  }, [lastVisible, items.length, loadMore]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-border px-3 py-2 text-xs text-muted-foreground">
        <span>{plural(query ? t.list.results : t.list.distinct, total)}</span>
        {loading && <Loader2 className="size-3.5 animate-spin" />}
      </div>
      {error && <p className="px-3 py-2 text-xs text-red-400">{error}</p>}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualItems.map((row) => {
            const group = items[row.index];
            if (!group) return null;
            const key = requestGroupKey(group);
            return (
              <div
                key={key}
                className="absolute start-0 top-0 w-full px-2 pb-1 pt-2.5"
                style={{ height: row.size, transform: `translateY(${row.start}px)` }}
              >
                <RequestListItem
                  group={group}
                  selected={selectedGroup === null ? group.id === selectedId : key === selectedGroup}
                  inGraph={graphKeys.has(key)}
                  onContextMenu={openMenu}
                />
              </div>
            );
          })}
        </div>
        {!loading && items.length === 0 && (
          <p className="p-6 text-center text-sm text-muted-foreground">
            {query ? t.list.noMatch : t.list.empty}
          </p>
        )}
      </div>
      {menu !== null && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu(null);
            }}
          />
          <div
            className="fixed z-50 min-w-[180px] rounded-md border border-border bg-popover p-1 text-sm shadow-lg"
            style={{ left: menu.x, top: menu.y }}
          >
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start hover:bg-accent hover:text-accent-foreground"
              onClick={() => {
                void viewInGraph(menu.group, menu.inGraph);
                setMenu(null);
              }}
            >
              <Eye className="size-4" /> {t.list.view}
            </button>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start hover:bg-accent hover:text-accent-foreground"
              onClick={() => {
                const { projectId, method, host, path } = menu.group;
                setRemoving({ projectId, nodes: [{ method, host, path }] });
                setMenu(null);
              }}
            >
              <Trash2 className="size-4" /> {t.graph.removeNode}
            </button>
          </div>
        </>
      )}
      {removing !== null && (
        <NodeRemovalDialog projectId={removing.projectId} nodes={removing.nodes} onClose={() => setRemoving(null)} />
      )}
    </div>
  );
}

const RequestListItem = memo(function RequestListItem({
  group,
  selected,
  inGraph,
  onContextMenu,
}: {
  group: RequestGroup;
  selected: boolean;
  /** False when the request is not a node of the graph (unlinked, or hidden). */
  inGraph: boolean;
  onContextMenu: (event: MouseEvent, group: RequestGroup, inGraph: boolean) => void;
}) {
  const t = useT();
  const openRequest = useWorkspaceStore((s) => s.openRequest);
  // Latest occurrence: clicking opens it, tabs in the detail view list the others.
  const request = group;
  const depth = Math.min(group.count - 1, 2);

  const pin = async () => {
    try {
      await graphApi.pin(request.projectId, request.id);
      useGraphStore.getState().pin(request);
      toast.success(messages().list.pinned);
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  };

  return (
    // Space for two stacked layers is always reserved so that every row lines up.
    <div className="relative h-full" style={{ paddingInlineEnd: STACK_OFFSET * 2, paddingBottom: STACK_OFFSET * 2 }}>
      {Array.from({ length: depth }, (_, i) => {
        const shift = (depth - i) * STACK_OFFSET;
        return (
          <div
            key={shift}
            aria-hidden
            className="absolute rounded-md border border-border bg-card"
            style={{ insetInlineStart: shift, top: shift, insetInlineEnd: STACK_OFFSET * 2 - shift, bottom: STACK_OFFSET * 2 - shift }}
          />
        );
      })}
      <div
        role="button"
        tabIndex={0}
        onClick={() => openRequest(request.id)}
        onKeyDown={(e) => e.key === "Enter" && openRequest(request.id)}
        onContextMenu={(e) => onContextMenu(e, group, inGraph)}
        title={[
          request.url,
          group.count > 1 ? plural(t.list.occurrences, group.count) : null,
          inGraph ? null : t.list.notInGraph,
        ]
          .filter((line) => line !== null)
          .join("\n")}
        className={cn(
          "group relative flex h-full cursor-pointer flex-col justify-center gap-1 rounded-md border px-3 transition-colors",
          selected ? "border-primary bg-accent" : "border-border bg-card hover:bg-accent",
          !inGraph && "border-dashed",
          !inGraph && !selected && "border-muted-foreground/50",
        )}
      >
        <div className="flex items-center gap-2">
          <MethodLabel method={request.method} />
          <span dir="ltr" className="min-w-0 flex-1 truncate text-start font-mono text-sm">{request.path || "/"}</span>
          <StatusBadge status={request.status} failed={request.failed} />
        </div>
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">{request.host}</span>
          <span className="tabular-nums">{formatTime(request.startedAt)}</span>
          <button
            type="button"
            aria-label={t.list.pin}
            title={t.list.pin}
            onClick={(e) => {
              e.stopPropagation();
              void pin();
            }}
            className="opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
          >
            <Pin className="size-3.5" />
          </button>
        </div>
        {group.count > 1 && (
          <span className="absolute -end-1.5 -top-1.5 min-w-5 rounded-full bg-primary px-1.5 text-center text-[10px] font-semibold leading-5 text-primary-foreground tabular-nums shadow">
            {group.count > 999 ? "999+" : group.count}
          </span>
        )}
      </div>
    </div>
  );
});
