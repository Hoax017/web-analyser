import { create } from "zustand";

import { graphApi } from "@/api";
import {
  requestGroupKey,
  type ExchangeEvent,
  type GraphData,
  type Link,
  type LinkId,
  type NodeGroup,
  type ProjectId,
  type RequestId,
  type RequestSummary,
} from "@/types/domain";

export interface XY {
  x: number;
  y: number;
}

export type LinkEditorState =
  | { mode: "create"; sourceRequestId: RequestId | null; targetRequestId: RequestId }
  | { mode: "edit"; link: Link };

interface GraphStore {
  projectId: ProjectId | null;
  requests: ReadonlyMap<RequestId, RequestSummary>;
  links: ReadonlyMap<LinkId, Link>;
  /** Pinned / manually placed nodes. `null` = pinned without fixed position. */
  positions: ReadonlyMap<string, XY | null>;
  /** Nodes hidden by the user, by group key (`requestGroupKey`). */
  hidden: ReadonlyMap<string, NodeGroup>;
  /** Group key of the node highlighted from the request list ("View"). */
  highlighted: string | null;
  loading: boolean;
  editor: LinkEditorState | null;

  load: (projectId: ProjectId) => Promise<void>;
  applyGraph: (data: GraphData) => void;
  applyExchanges: (events: ExchangeEvent[]) => void;
  upsertLink: (link: Link, requests?: RequestSummary[]) => void;
  removeLink: (linkId: LinkId) => void;
  pin: (request: RequestSummary) => void;
  unpin: (requestId: RequestId) => void;
  hide: (node: NodeGroup) => void;
  unhide: (node: NodeGroup) => void;
  /** Drops the links and pins of every occurrence of `node` (after `deleteNode`). */
  removeNode: (node: NodeGroup) => void;
  highlight: (groupKey: string | null) => void;
  setPosition: (nodeKey: string, position: XY) => void;
  setPositions: (entries: Iterable<[string, XY]>) => void;
  openEditor: (state: LinkEditorState) => void;
  closeEditor: () => void;
}

export const USER_NODE_ID = "user";
export const requestNodeId = (id: RequestId): string => `req:${id}`;

export function parseNodeId(nodeId: string): { kind: "user" } | { kind: "request"; id: RequestId } | null {
  if (nodeId === USER_NODE_ID) return { kind: "user" };
  const match = /^req:(\d+)$/.exec(nodeId);
  return match?.[1] ? { kind: "request", id: Number(match[1]) } : null;
}

function withRequests(
  map: ReadonlyMap<RequestId, RequestSummary>,
  requests: readonly RequestSummary[],
): Map<RequestId, RequestSummary> {
  const next = new Map(map);
  for (const r of requests) next.set(r.id, r);
  return next;
}

export const useGraphStore = create<GraphStore>((set, get) => ({
  projectId: null,
  requests: new Map(),
  links: new Map(),
  positions: new Map(),
  hidden: new Map(),
  highlighted: null,
  loading: false,
  editor: null,

  load: async (projectId) => {
    set({
      projectId,
      loading: true,
      requests: new Map(),
      links: new Map(),
      positions: new Map(),
      hidden: new Map(),
      highlighted: null,
      editor: null,
    });
    try {
      const data = await graphApi.get(projectId);
      if (get().projectId === projectId) get().applyGraph(data);
    } finally {
      if (get().projectId === projectId) set({ loading: false });
    }
  },

  applyGraph: (data) =>
    set({
      requests: new Map(data.requests.map((r) => [r.id, r])),
      links: new Map(data.links.map((l) => [l.id, l])),
      positions: new Map(
        data.positions.map((p) => [p.nodeKey, p.x !== null && p.y !== null ? { x: p.x, y: p.y } : null]),
      ),
      hidden: new Map(data.hidden.map((node) => [requestGroupKey(node), node])),
    }),

  applyExchanges: (events) => {
    const own = events.filter((e) => e.projectId === get().projectId && e.links.length > 0);
    if (own.length === 0) return;
    set((s) => {
      const links = new Map(s.links);
      const incoming: RequestSummary[] = [];
      for (const e of own) {
        incoming.push(e.request, ...e.related);
        for (const l of e.links) links.set(l.id, l);
      }
      return { links, requests: withRequests(s.requests, incoming) };
    });
  },

  upsertLink: (link, requests = []) =>
    set((s) => ({
      links: new Map(s.links).set(link.id, link),
      requests: withRequests(s.requests, requests),
    })),

  removeLink: (linkId) =>
    set((s) => {
      const links = new Map(s.links);
      links.delete(linkId);
      return { links };
    }),

  pin: (request) =>
    set((s) => {
      const key = requestNodeId(request.id);
      const positions = new Map(s.positions);
      if (!positions.has(key)) positions.set(key, null);
      return { positions, requests: withRequests(s.requests, [request]) };
    }),

  unpin: (requestId) =>
    set((s) => {
      const positions = new Map(s.positions);
      positions.delete(requestNodeId(requestId));
      return { positions };
    }),

  hide: (node) => set((s) => ({ hidden: new Map(s.hidden).set(requestGroupKey(node), node) })),

  unhide: (node) =>
    set((s) => {
      const hidden = new Map(s.hidden);
      hidden.delete(requestGroupKey(node));
      return { hidden };
    }),

  removeNode: (node) =>
    set((s) => {
      const key = requestGroupKey(node);
      const members = new Set([...s.requests.values()].filter((r) => requestGroupKey(r) === key).map((r) => r.id));
      const links = new Map(
        [...s.links].filter(
          ([, l]) => !members.has(l.targetRequestId) && (l.sourceRequestId === null || !members.has(l.sourceRequestId)),
        ),
      );
      const positions = new Map(s.positions);
      for (const id of members) positions.delete(requestNodeId(id));
      return { links, positions };
    }),

  highlight: (highlighted) => set({ highlighted }),

  setPosition: (nodeKey, position) =>
    set((s) => ({ positions: new Map(s.positions).set(nodeKey, position) })),

  setPositions: (entries) =>
    set((s) => {
      const positions = new Map(s.positions);
      for (const [key, xy] of entries) positions.set(key, xy);
      return { positions };
    }),

  openEditor: (editor) => set({ editor }),
  closeEditor: () => set({ editor: null }),
}));
