import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useNavigate } from "react-router-dom";
import { apiBase, fetchSession } from "./AccountPages";
import { AdminAlert } from "./AdminAlert";

type MatrixTier = 1 | 2 | 3 | 4;
type MatrixNode = {
  id: string;
  userId: string;
  parentId: string | null;
  side: "left" | "right" | null;
  sequenceNo: number;
};
type QueueHold = {
  activationOrderId: string;
  userId: string;
  reason: "pending_refund" | "refund_request_window";
  refundId: string | null;
  refundRequestedAt: string | null;
  availableAt: string | null;
};
type TreeSummary = {
  tier: number;
  root: MatrixNode | null;
  totalMembers: number;
  depth: number;
  queueHold?: QueueHold | null;
};
type MatrixResponse = { nodes?: MatrixNode[] };
type ChildResponse = { left: MatrixNode | null; right: MatrixNode | null };
type TreeData = {
  summary: TreeSummary;
  nodes: Map<string, MatrixNode>;
  children: Map<string, MatrixNode[]>;
  expanded: Set<string>;
  highlighted: Set<string>;
};
type MatrixConnector = {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};
type ConnectorLayout = {
  width: number;
  height: number;
  edges: MatrixConnector[];
};

const tiers: Array<{ value: MatrixTier; label: string }> = [
  { value: 1, label: "Tier 1 Builder" },
  { value: 2, label: "Tier 2 Booster" },
  { value: 3, label: "Tier 3 Leader" },
  { value: 4, label: "Tier 4 Legacy" },
];

function displayIst(value: string) {
  return new Date(value).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function matrixFetch<T>(path: string): Promise<T> {
  const response = await fetch(`${apiBase()}${path}`, { credentials: "include" });
  const result: unknown = await response.json();
  if (!response.ok) {
    const payload = isRecord(result) ? result : {};
    const details = isRecord(payload.error) ? payload.error : payload;
    const message =
      typeof details.message === "string" ? details.message : "Unable to load matrix data.";
    const requestId = typeof details.requestId === "string" ? details.requestId : null;
    throw new Error(requestId ? `${message} (Request ID: ${requestId})` : message);
  }
  return result as T;
}

function emptyTreeData(summary: TreeSummary): TreeData {
  const nodes = new Map<string, MatrixNode>();
  if (summary.root) nodes.set(summary.root.id, summary.root);
  return {
    summary,
    nodes,
    children: new Map(),
    expanded: new Set(summary.root ? [summary.root.id] : []),
    highlighted: new Set(),
  };
}

function addLevel(tree: TreeData, nodes: MatrixNode[]) {
  const nextNodes = new Map(tree.nodes);
  const nextChildren = new Map(tree.children);
  for (const node of nodes) {
    nextNodes.set(node.id, node);
    const siblings = nextChildren.get(node.parentId ?? "") ?? [];
    if (!siblings.some((sibling) => sibling.id === node.id)) {
      nextChildren.set(node.parentId ?? "", [...siblings, node]);
    }
  }
  return { ...tree, nodes: nextNodes, children: nextChildren };
}

async function loadExpandedTree(apiPath: string, tier: MatrixTier, tree: TreeData) {
  let next = tree;
  for (let firstDepth = 1; firstDepth <= tree.summary.depth; firstDepth += 8) {
    const depths = Array.from(
      { length: Math.min(8, tree.summary.depth - firstDepth + 1) },
      (_, index) => firstDepth + index,
    );
    const levels = await Promise.all(
      depths.map((depth) => matrixFetch<MatrixResponse>(`${apiPath}/${tier}/levels/${depth}`)),
    );
    for (const level of levels) next = addLevel(next, level.nodes ?? []);
  }
  const children = new Map(next.children);
  for (const node of next.nodes.values()) {
    if (!children.has(node.id)) children.set(node.id, []);
  }
  return { ...next, expanded: new Set(next.nodes.keys()), children };
}

export function MatrixTreePage({ adminOnly }: { adminOnly: boolean }) {
  const navigate = useNavigate();
  const [tier, setTier] = useState<MatrixTier>(1);
  const [tree, setTree] = useState<TreeData | null>(null);
  const [checking, setChecking] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [searchValue, setSearchValue] = useState("");
  const [searching, setSearching] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState<{ pointerId: number; x: number; y: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [connectorLayout, setConnectorLayout] = useState<ConnectorLayout>({
    width: 0,
    height: 0,
    edges: [],
  });
  const activeTierRef = useRef<MatrixTier>(tier);
  const apiPath = adminOnly ? "/admin/matrix" : "/matrix";

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const summary = await matrixFetch<TreeSummary>(`${apiPath}/${tier}`);
      if (activeTierRef.current !== tier) return;
      let next = emptyTreeData(summary);
      if (summary.root) {
        if (summary.totalMembers <= 1000) {
          next = await loadExpandedTree(apiPath, tier, next);
        } else {
          const children = await matrixFetch<ChildResponse>(
            `${apiPath}/${tier}/nodes/${encodeURIComponent(summary.root.id)}/children`,
          );
          next = addLevel(
            next,
            [children.left, children.right].filter((node): node is MatrixNode => node !== null),
          );
          const loadedChildren = new Map(next.children);
          if (!loadedChildren.has(summary.root.id)) loadedChildren.set(summary.root.id, []);
          next = { ...next, children: loadedChildren };
        }
      }
      if (activeTierRef.current === tier) setTree(next);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to load matrix.");
    } finally {
      setLoading(false);
    }
  }, [apiPath, tier]);

  useEffect(() => {
    let active = true;
    void fetchSession()
      .then((session) => {
        if (!active) return;
        if (!session) {
          navigate("/login", { replace: true });
          return;
        }
        if (adminOnly && session.role !== "admin") {
          navigate("/dashboard", { replace: true });
          return;
        }
        if (!adminOnly && session.role !== "member") {
          navigate("/admin", { replace: true });
          return;
        }
        setChecking(false);
      })
      .catch((sessionError: unknown) => {
        if (active) {
          setError(
            sessionError instanceof Error ? sessionError.message : "Unable to verify session.",
          );
          setChecking(false);
        }
      });
    return () => {
      active = false;
    };
  }, [adminOnly, navigate]);

  useEffect(() => {
    if (!checking) void loadSummary();
  }, [checking, loadSummary]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const updateConnectors = () => {
      const stageBounds = stage.getBoundingClientRect();
      const scaleX = stage.offsetWidth ? stageBounds.width / stage.offsetWidth : 1;
      const scaleY = stage.offsetHeight ? stageBounds.height / stage.offsetHeight : 1;
      const edges: MatrixConnector[] = [];

      for (const child of stage.querySelectorAll<HTMLLIElement>(
        ".matrix-tree-node[data-node-id]",
      )) {
        const parent = child.parentElement?.closest<HTMLLIElement>(
          ".matrix-tree-node[data-node-id]",
        );
        const childCard = child.querySelector<HTMLElement>(":scope > .matrix-node-card");
        const parentCard = parent?.querySelector<HTMLElement>(":scope > .matrix-node-card");
        if (!parent || !childCard || !parentCard) continue;

        const parentBounds = parentCard.getBoundingClientRect();
        const childBounds = childCard.getBoundingClientRect();
        edges.push({
          id: child.dataset.nodeId ?? child.id,
          x1: (parentBounds.left + parentBounds.width / 2 - stageBounds.left) / (scaleX || 1),
          y1: (parentBounds.bottom - stageBounds.top) / (scaleY || 1),
          x2: (childBounds.left + childBounds.width / 2 - stageBounds.left) / (scaleX || 1),
          y2: (childBounds.top - stageBounds.top) / (scaleY || 1),
        });
      }

      setConnectorLayout({
        width: Math.max(stage.clientWidth, stage.scrollWidth),
        height: Math.max(stage.clientHeight, stage.scrollHeight),
        edges,
      });
    };

    updateConnectors();
    const observer = new ResizeObserver(updateConnectors);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [tree]);

  const byParent = useMemo(() => tree?.children ?? new Map<string, MatrixNode[]>(), [tree]);

  async function loadChildren(nodeId: string) {
    if (!tree || tree.children.has(nodeId)) return;
    const result = await matrixFetch<ChildResponse>(
      `${apiPath}/${tier}/nodes/${encodeURIComponent(nodeId)}/children`,
    );
    setTree((current) => {
      if (!current || current.summary.tier !== tier) return current;
      const children = new Map(current.children);
      children.set(
        nodeId,
        [result.left, result.right].filter((node): node is MatrixNode => node !== null),
      );
      return { ...current, children };
    });
  }

  async function toggleNode(nodeId: string) {
    if (!tree) return;
    if (!tree.expanded.has(nodeId)) {
      try {
        await loadChildren(nodeId);
        setTree((current) => {
          if (!current || current.summary.tier !== tier) return current;
          return { ...current, expanded: new Set(current.expanded).add(nodeId) };
        });
      } catch (requestError) {
        setError(requestError instanceof Error ? requestError.message : "Unable to load children.");
      }
      return;
    }
    setTree((current) => {
      if (!current || current.summary.tier !== tier) return current;
      const expanded = new Set(current.expanded);
      expanded.delete(nodeId);
      return { ...current, expanded };
    });
  }

  async function expandAll() {
    if (!tree || tree.summary.totalMembers > 1000) return;
    try {
      setLoading(true);
      setTree(await loadExpandedTree(apiPath, tier, tree));
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to expand the tree.");
    } finally {
      setLoading(false);
    }
  }

  function collapseAll() {
    setTree((current) =>
      current?.summary.root
        ? { ...current, expanded: new Set([current.summary.root.id]) }
        : current,
    );
  }

  async function loadNextLevel() {
    if (!tree) return;
    const currentDepth = Math.max(
      ...[...tree.nodes.values()].map((node) => {
        let depth = 0;
        let parentId = node.parentId;
        while (parentId) {
          depth += 1;
          parentId = tree.nodes.get(parentId)?.parentId ?? null;
        }
        return depth;
      }),
    );
    const depth = currentDepth + 1;
    if (depth > tree.summary.depth) return;
    try {
      setLoading(true);
      const result = await matrixFetch<MatrixResponse>(`${apiPath}/${tier}/levels/${depth}`);
      setTree((current) => {
        if (!current || current.summary.tier !== tier) return current;
        const next = addLevel(current, result.nodes ?? []);
        const expanded = new Set(next.expanded);
        for (const node of next.nodes.values()) {
          if (node.parentId) expanded.add(node.parentId);
        }
        return { ...next, expanded };
      });
      setError("");
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Unable to load the next level.",
      );
    } finally {
      setLoading(false);
    }
  }

  async function searchTree(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const userId = searchValue.trim().toUpperCase();
    if (!/^LT\d{7}$/.test(userId)) {
      setError("Enter a User ID such as LT0371234.");
      return;
    }
    setSearching(true);
    setError("");
    try {
      const result = await matrixFetch<{
        path: Array<{
          id: string;
          userId: string;
          sequenceNo: number;
          parentId: string | null;
          side: "left" | "right" | null;
        }>;
      }>(`${apiPath}/${tier}/search?userId=${encodeURIComponent(userId)}`);
      if (result.path.length === 0) {
        setError("That User ID is not in this tree.");
        return;
      }
      const nodes = result.path;
      const contexts = await Promise.all(
        nodes.slice(0, -1).map(async (node) => ({
          nodeId: node.id,
          children: await matrixFetch<ChildResponse>(
            `${apiPath}/${tier}/nodes/${encodeURIComponent(node.id)}/children`,
          ),
        })),
      );
      setTree((current) => {
        if (!current || current.summary.tier !== tier) return current;
        let next = addLevel(current, nodes);
        const nextNodes = new Map(next.nodes);
        const children = new Map(next.children);
        for (const context of contexts) {
          const slots = [context.children.left, context.children.right].filter(
            (node): node is MatrixNode => node !== null,
          );
          for (const node of slots) nextNodes.set(node.id, node);
          children.set(context.nodeId, slots);
        }
        const expanded = new Set(next.expanded);
        for (const node of nodes.slice(0, -1)) expanded.add(node.id);
        next = {
          ...next,
          nodes: nextNodes,
          children,
          expanded,
          highlighted: new Set(nodes.map(({ id }) => id)),
        };
        return next;
      });
      window.setTimeout(() => {
        canvasRef.current
          ?.querySelector(`[data-node-id="${nodes.at(-1)?.id}"]`)
          ?.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
      }, 100);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to search the tree.");
    } finally {
      setSearching(false);
    }
  }

  function renderNode(node: MatrixNode, isSlot = false): ReactNode {
    const children = byParent.get(node.id) ?? [];
    const left = children.find((child) => child.side === "left") ?? null;
    const right = children.find((child) => child.side === "right") ?? null;
    const expanded = tree?.expanded.has(node.id) ?? false;
    const slots = [left, right];
    return (
      <li
        className={`matrix-tree-node${isSlot ? " matrix-tree-slot" : ""}`}
        key={node.id}
        data-node-id={node.id}
      >
        <div
          className={`matrix-node-card${tree?.highlighted.has(node.id) ? " matrix-node-card--highlight" : ""}`}
        >
          <strong>{node.userId}</strong>
          <span>Position {node.sequenceNo}</span>
          <button
            className="matrix-node-toggle"
            type="button"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} ${node.userId}`}
            onClick={() => void toggleNode(node.id)}
          >
            {expanded ? "Collapse" : "Expand"}
          </button>
        </div>
        {expanded ? (
          <ul className="matrix-tree-children">
            {slots.map((child, index) =>
              child ? (
                renderNode(child, true)
              ) : (
                <li className="matrix-tree-slot" key={index}>
                  <div
                    className="matrix-node-card matrix-node-card--empty"
                    aria-label="Empty position"
                  >
                    <strong>Empty</strong>
                    <span>{index === 0 ? "Left" : "Right"} position</span>
                  </div>
                </li>
              ),
            )}
          </ul>
        ) : null}
      </li>
    );
  }

  function startPan(event: PointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("button, input, form")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ pointerId: event.pointerId, x: event.clientX - pan.x, y: event.clientY - pan.y });
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    setPan({ x: event.clientX - drag.x, y: event.clientY - drag.y });
  }

  function changeZoom(factor: number) {
    setZoom((current) => {
      const next = current * factor;
      return Number.isFinite(next) && next > 0 ? next : current;
    });
  }

  if (checking) {
    return (
      <main className="matrix-page matrix-page--checking">
        <p role="status">Checking access…</p>
      </main>
    );
  }

  return (
    <main className="matrix-page">
      <section className="matrix-workspace">
        <header className="matrix-page-header">
          <div className="matrix-page-heading">
            <p className="eyebrow">{adminOnly ? "Admin matrix" : "Member matrix"}</p>
            <h1>{adminOnly ? "Matrix trees" : "My matrix trees"}</h1>
          </div>
          <div className="matrix-tabs" role="tablist" aria-label="Matrix tiers">
            {tiers.map((item) => (
              <button
                type="button"
                role="tab"
                aria-selected={tier === item.value}
                className={tier === item.value ? "matrix-tab matrix-tab--active" : "matrix-tab"}
                key={item.value}
                onClick={() => {
                  activeTierRef.current = item.value;
                  setTier(item.value);
                  setTree(null);
                  setError("");
                  setPan({ x: 0, y: 0 });
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </header>

        {tree?.summary.queueHold && adminOnly ? (
          <aside className="matrix-queue-hold" role="status">
            <strong>
              {tree.summary.queueHold.userId}'s Starter placement is waiting; other eligible
              placements continue.
            </strong>
            {tree.summary.queueHold.reason === "pending_refund" ? (
              <span>
                Pending refund {tree.summary.queueHold.refundId} requested{" "}
                {tree.summary.queueHold.refundRequestedAt
                  ? displayIst(tree.summary.queueHold.refundRequestedAt)
                  : ""}
              </span>
            ) : (
              <span>
                Placement can resume after{" "}
                {tree.summary.queueHold.availableAt
                  ? displayIst(tree.summary.queueHold.availableAt)
                  : "the refund decision"}
              </span>
            )}
          </aside>
        ) : null}

        {tree ? (
          <div className="matrix-toolbar">
            <p>
              {tree.summary.totalMembers.toLocaleString()} members · Depth {tree.summary.depth}
            </p>
            <form className="matrix-search" onSubmit={(event) => void searchTree(event)}>
              <label className="sr-only" htmlFor="matrix-user-search">
                Search by User ID
              </label>
              <input
                id="matrix-user-search"
                value={searchValue}
                onChange={(event) => setSearchValue(event.target.value)}
                placeholder="Search User ID"
              />
              <button type="submit" disabled={searching}>
                {searching ? "Searching…" : "Search"}
              </button>
            </form>
            <div className="matrix-view-controls">
              <button type="button" onClick={() => changeZoom(1 / 1.1)} aria-label="Zoom out">
                −
              </button>
              <span>
                {zoom < 0.001 || zoom >= 10000
                  ? `${zoom.toExponential(1)}x`
                  : `${Math.round(zoom * 100)}%`}
              </span>
              <button type="button" onClick={() => changeZoom(1.1)} aria-label="Zoom in">
                +
              </button>
              <button
                type="button"
                onClick={() => void expandAll()}
                disabled={loading || tree.summary.totalMembers > 1000}
                title={
                  tree.summary.totalMembers > 1000
                    ? "Load large trees a level at a time"
                    : undefined
                }
              >
                Expand all
              </button>
              <button type="button" onClick={collapseAll}>
                Collapse all
              </button>
              {tree.summary.totalMembers > 1000 && tree.nodes.size < tree.summary.totalMembers ? (
                <button type="button" onClick={() => void loadNextLevel()} disabled={loading}>
                  Load next level
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {adminOnly ? (
          <AdminAlert error={error} />
        ) : error ? (
          <p className="matrix-error" role="alert">
            {error}
          </p>
        ) : null}
        {loading && !tree ? <p role="status">Loading matrix tree…</p> : null}
        {!loading && tree?.summary.root === null ? (
          <p className="matrix-empty" role="status">
            You do not have a placement in this tier yet.
          </p>
        ) : null}
        {tree?.summary.root ? (
          <div
            className="matrix-canvas"
            ref={canvasRef}
            onPointerDown={startPan}
            onPointerMove={movePan}
            onPointerUp={() => setDrag(null)}
            onPointerCancel={() => setDrag(null)}
            onWheel={(event) => {
              event.preventDefault();
              changeZoom(event.deltaY < 0 ? 1.05 : 1 / 1.05);
            }}
          >
            <div
              className="matrix-tree-stage"
              ref={stageRef}
              style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
            >
              <svg
                className="matrix-tree-connectors"
                width={connectorLayout.width}
                height={connectorLayout.height}
                viewBox={`0 0 ${connectorLayout.width} ${connectorLayout.height}`}
                aria-hidden="true"
              >
                {connectorLayout.edges.map((edge) => (
                  <line
                    key={edge.id}
                    x1={edge.x1}
                    y1={edge.y1}
                    x2={edge.x2}
                    y2={edge.y2}
                    stroke="#fff"
                    strokeWidth="4"
                    strokeLinecap="round"
                  />
                ))}
              </svg>
              <ul className="matrix-tree-root">{renderNode(tree.summary.root)}</ul>
            </div>
          </div>
        ) : null}
        {adminOnly ? (
          <p className="matrix-read-only">Read only. Matrix positions cannot be changed here.</p>
        ) : null}
      </section>
    </main>
  );
}
