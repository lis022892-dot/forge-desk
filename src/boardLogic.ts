// 无限画板纯逻辑：种子布局、实体节点同步、自动连线、贝塞尔路径。
// 无 React / Electron 依赖，可独立冒烟测试（scripts/test-board.mjs）。
import type { BoardData, BoardEdge, BoardEmployee, BoardJob, BoardNode, BoardNodeKind } from './types';

export const NODE_W = 232;
export const NODE_HEADER_H = 34;
/** 端口（连线圆点）相对节点左上角的纵向位置，与 styles.css .board-port 对齐。 */
export const PORT_Y = 17;

const COLUMN_X: Record<string, number> = {
  account: 0,
  employee: 330,
  group: 660,
  job: 990,
  notebook: 660,
  sticky: 330,
};
const ROW_H = 196;

export interface BoardEntities {
  accounts: { id: string; name: string }[];
  employees: BoardEmployee[];
  jobs: BoardJob[];
}

export const accountNodeId = (id: string) => `account:${id}`;
export const employeeNodeId = (handle: string) => `employee:${handle}`;
export const jobNodeId = (id: string) => `job:${id}`;
export const edgeKey = (from: string, to: string) => `${from}->${to}`;

function nextSlotY(nodes: BoardNode[], kind: BoardNodeKind): number {
  const col = nodes.filter((n) => n.kind === kind);
  if (!col.length) return 0;
  return Math.max(...col.map((n) => n.y)) + ROW_H;
}

function autoEdges(entities: BoardEntities): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (const e of entities.employees) {
    if (e.accountId) out.push({ from: employeeNodeId(e.handle), to: accountNodeId(e.accountId) });
  }
  for (const j of entities.jobs) {
    if (j.backendId) out.push({ from: jobNodeId(j.id), to: accountNodeId(j.backendId) });
  }
  return out;
}

/**
 * 把真实台账同步进画板：缺失的实体节点自动补位、自动连线补齐。
 * 用户移除过的节点（hidden）与删过的自动连线（removedAutoEdges）不加回。
 * 返回新对象；无变化时返回原对象（引用相等，调用方据此跳过保存）。
 */
export function syncBoard(board: BoardData, entities: BoardEntities): BoardData {
  const nodes = [...board.nodes];
  const have = new Set(nodes.map((n) => n.id));
  const hidden = new Set(board.hidden);
  let changed = false;

  const addNode = (kind: BoardNodeKind, id: string, refId: string) => {
    if (have.has(id) || hidden.has(id)) return;
    nodes.push({ id, kind, refId, x: COLUMN_X[kind] ?? 0, y: nextSlotY(nodes, kind) });
    have.add(id);
    changed = true;
  };
  entities.accounts.forEach((a) => addNode('account', accountNodeId(a.id), a.id));
  entities.employees.forEach((e) => addNode('employee', employeeNodeId(e.handle), e.handle));
  entities.jobs.forEach((j) => addNode('job', jobNodeId(j.id), j.id));

  const edges = [...board.edges];
  const edgeKeys = new Set(edges.map((e) => edgeKey(e.from, e.to)));
  const removed = new Set(board.removedAutoEdges);
  for (const ae of autoEdges(entities)) {
    const k = edgeKey(ae.from, ae.to);
    if (edgeKeys.has(k) || removed.has(k)) continue;
    if (!have.has(ae.from) || !have.has(ae.to)) continue;
    edges.push({ id: `e-${k}`, from: ae.from, to: ae.to });
    edgeKeys.add(k);
    changed = true;
  }
  return changed ? { ...board, nodes, edges } : board;
}

/** 首次打开画板：实体节点按列排布 + 一个派单群 + 一本笔记本 + 一张说明便签。 */
export function seedBoard(entities: BoardEntities): BoardData {
  const base: BoardData = {
    version: 1,
    nodes: [
      { id: 'n-group-main', kind: 'group', x: COLUMN_X.group, y: 0, title: '派单群', text: '' },
      { id: 'n-notebook-main', kind: 'notebook', x: COLUMN_X.notebook, y: ROW_H, title: '笔记本', text: '' },
      {
        id: 'n-sticky-welcome',
        kind: 'sticky',
        x: COLUMN_X.sticky,
        y: Math.max(ROW_H, entities.employees.length * ROW_H),
        title: '画板用法',
        text: '滚轮缩放 · 拖空白平移 · 拖节点头移动\n从节点右侧圆点拖出连线到另一节点\n点选连线/节点按 Delete 删除 · 双击标题改名',
        color: '#e8c96a',
      },
    ],
    edges: [],
    viewport: { x: 40, y: 30, zoom: 1 },
    hidden: [],
    removedAutoEdges: [],
  };
  const synced = syncBoard(base, entities);
  // 员工默认进派单群：员工 -> 群聊 连线（成员关系），删掉后不再自动加回靠 removedAutoEdges。
  const edges = [...synced.edges];
  const keys = new Set(edges.map((e) => edgeKey(e.from, e.to)));
  for (const e of entities.employees) {
    const from = employeeNodeId(e.handle);
    const k = edgeKey(from, 'n-group-main');
    if (!keys.has(k)) edges.push({ id: `e-${k}`, from, to: 'n-group-main' });
  }
  return { ...synced, edges };
}

/** ComfyUI 式水平贝塞尔：控制点横向伸出，距离越远弯得越开。 */
export function bezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(48, Math.abs(x2 - x1) * 0.5);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function nodeWidth(n: BoardNode): number {
  return n.w && n.w > 0 ? n.w : n.kind === 'shot' ? 280 : NODE_W;
}

export function outPort(n: BoardNode): { x: number; y: number } {
  return { x: n.x + nodeWidth(n), y: n.y + PORT_Y };
}
export function inPort(n: BoardNode): { x: number; y: number } {
  return { x: n.x, y: n.y + PORT_Y };
}

export function makeEdge(from: string, to: string): BoardEdge {
  return { id: `e-${from}->${to}-${Date.now().toString(36)}`, from, to };
}
