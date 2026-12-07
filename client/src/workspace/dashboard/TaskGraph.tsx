import type { TaskView } from "../api";

const NODE_W = 172;
const NODE_H = 34;
const COL_GAP = 44;
const ROW_GAP = 10;

export interface GraphNode { id: string; title: string; status: TaskView["status"]; col: number; row: number }

/** Columns by dependency depth (a task sits right of everything it waits on); cycles and missing tasks are cut (29 Nov). */
export function layoutTaskGraph(tasks: Pick<TaskView, "id" | "title" | "status" | "dependencyIds">[]): { nodes: GraphNode[]; edges: [string, string][] } {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const depth = new Map<string, number>();
  const visit = (id: string, seen: Set<string>): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return 0;
    seen.add(id);
    const deps = (byId.get(id)?.dependencyIds ?? []).filter((d) => byId.has(d));
    const d = deps.length ? 1 + Math.max(...deps.map((x) => visit(x, seen))) : 0;
    seen.delete(id);
    depth.set(id, d);
    return d;
  };
  const rows = new Map<number, number>();
  const nodes = tasks.map((t) => {
    const col = visit(t.id, new Set());
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    return { id: t.id, title: t.title, status: t.status, col, row };
  });
  const edges = tasks.flatMap((t) => t.dependencyIds.filter((d) => byId.has(d) && d !== t.id).map((d) => [d, t.id] as [string, string]));
  return { nodes, edges };
}

/** Which task waits on which: arrows run from a dependency to the task that needs it. */
export function TaskGraph({ tasks, onSelect }: { tasks: TaskView[]; onSelect: (id: string) => void }) {
  const { nodes, edges } = layoutTaskGraph(tasks);
  const at = new Map(nodes.map((n) => [n.id, { x: n.col * (NODE_W + COL_GAP), y: n.row * (NODE_H + ROW_GAP) }]));
  const width = Math.max(...nodes.map((n) => n.col)) * (NODE_W + COL_GAP) + NODE_W;
  const height = Math.max(...nodes.map((n) => n.row)) * (NODE_H + ROW_GAP) + NODE_H;
  return (
    <div className="task-graph" aria-label="Task dependency graph">
      <div className="task-graph-canvas" style={{ width, height }}>
        <svg width={width} height={height} aria-hidden="true">
          <defs><marker id="task-graph-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" /></marker></defs>
          {edges.map(([from, to]) => {
            const a = at.get(from)!;
            const b = at.get(to)!;
            const x1 = a.x + NODE_W; const y1 = a.y + NODE_H / 2; const x2 = b.x - 2; const y2 = b.y + NODE_H / 2;
            const mid = (x1 + x2) / 2;
            return <path key={`${from}-${to}`} d={`M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`} markerEnd="url(#task-graph-arrow)" />;
          })}
        </svg>
        {nodes.map((n) => {
          const p = at.get(n.id)!;
          return (
            <button type="button" key={n.id} className={`task-graph-node task-status-${n.status}`} style={{ left: p.x, top: p.y, width: NODE_W, height: NODE_H }}
              title={n.title} onClick={() => onSelect(n.id)}>
              <i aria-hidden="true" /><span>{n.title}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
