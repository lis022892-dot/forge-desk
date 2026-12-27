import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, BoardData, BoardEmployee, BoardJob, BoardNode, BoardPayload } from './types';
import { t } from './i18n';
import {
  NODE_W,
  accountNodeId,
  bezierPath,
  edgeKey,
  inPort,
  jobNodeId,
  makeEdge,
  nodeWidth,
  outPort,
  seedBoard,
  syncBoard,
  type BoardEntities,
} from './boardLogic';
import {
  SHOT_STATUSES,
  composeShotPrompt,
  episodeShots,
  exportEpisode,
  nextShotNo,
  parseEpisodeImport,
} from './storyboardLogic';

const api = window.forgeDesk;

const KIND_META: Record<BoardNode['kind'], { label: string; color: string }> = {
  account: { label: '账号', color: '#35d07f' },
  employee: { label: '员工', color: '#5aa9e6' },
  group: { label: '群聊派单', color: '#c9a24b' },
  job: { label: '工单', color: '#b48ce0' },
  notebook: { label: '笔记本', color: '#e08a5a' },
  sticky: { label: '便签', color: '#e8c96a' },
  episode: { label: '短剧一集', color: '#e05a7a' },
  shot: { label: '分镜', color: '#e05a7a' },
};
const STICKY_COLORS = ['#e8c96a', '#9fd08a', '#8ab8e0', '#e09ab0', '#c0a8e0'];
const JOB_STATUS: Record<string, string> = {
  queued: '待接单',
  claimed: '已接单',
  running: '进行中',
  needs_approval: '待审批',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

function fmtCountdown(endsAt: number, now: number): string {
  const s = Math.max(0, Math.floor((endsAt - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

interface Props {
  state: AppState;
  onOpenAccount: (id: string) => void;
  showToast: (msg: string) => void;
}

export default function Board({ state, onOpenAccount, showToast }: Props) {
  const [board, setBoard] = useState<BoardData | null>(null);
  const [employees, setEmployees] = useState<BoardEmployee[]>([]);
  const [jobs, setJobs] = useState<BoardJob[]>([]);
  const [selected, setSelected] = useState<{ type: 'node' | 'edge'; id: string } | null>(null);
  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [showMinimap, setShowMinimap] = useState(true);
  const [linkDrag, setLinkDrag] = useState<{ from: string; x: number; y: number } | null>(null);
  const [dispatchDraft, setDispatchDraft] = useState<Record<string, string>>({});
  const [now, setNow] = useState(Date.now());
  const [mediaCache, setMediaCache] = useState<Record<string, string | null>>({});

  const containerRef = useRef<HTMLDivElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const boardRef = useRef<BoardData | null>(null);
  boardRef.current = board;
  const loadedRef = useRef(false);
  const saveTimer = useRef<number | undefined>(undefined);

  const entities: BoardEntities = useMemo(
    () => ({
      accounts: state.accounts.map((a) => ({ id: a.id, name: a.name })),
      employees,
      jobs,
    }),
    [state.accounts, employees, jobs],
  );
  const entitiesRef = useRef(entities);
  entitiesRef.current = entities;

  const refreshEntities = useCallback(async () => {
    const payload = (await api.getBoard()) as BoardPayload;
    setEmployees(payload.employees);
    setJobs(payload.jobs);
    return payload;
  }, []);

  // 首次打开：读布局（无则种子生成）+ 台账投影，随后同步缺失实体节点
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const payload = await refreshEntities();
      if (cancelled) return;
      const ents: BoardEntities = {
        accounts: state.accounts.map((a) => ({ id: a.id, name: a.name })),
        employees: payload.employees,
        jobs: payload.jobs,
      };
      const initial = payload.board ? syncBoard(payload.board, ents) : seedBoard(ents);
      loadedRef.current = true;
      setBoard(initial);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 账号增减时把新账号节点补进画板
  const accountSig = state.accounts.map((a) => a.id).join(',');
  useEffect(() => {
    if (!loadedRef.current) return;
    setBoard((b) => (b ? syncBoard(b, entitiesRef.current) : b));
  }, [accountSig, employees, jobs]);

  // 防抖落盘（布局/连线/文本/视口）
  useEffect(() => {
    if (!board || !loadedRef.current) return;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void api.saveBoard(board), 600);
  }, [board]);

  // 卸载时刷盘，防防抖窗口内关画板丢改动
  useEffect(
    () => () => {
      if (loadedRef.current && boardRef.current) void api.saveBoard(boardRef.current);
    },
    [],
  );

  // 冷却倒计时每秒刷新（仅画板打开期间）
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  const updateNode = useCallback((id: string, patch: Partial<BoardNode>) => {
    setBoard((b) =>
      b ? { ...b, nodes: b.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) } : b,
    );
  }, []);

  const screenToWorld = useCallback((clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    const vp = boardRef.current?.viewport ?? { x: 0, y: 0, zoom: 1 };
    if (!rect) return { x: 0, y: 0 };
    return { x: (clientX - rect.left - vp.x) / vp.zoom, y: (clientY - rect.top - vp.y) / vp.zoom };
  }, []);

  // 滚轮缩放（以光标为锚点）；React onWheel 是 passive，必须原生挂载才能 preventDefault
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      setBoard((b) => {
        if (!b) return b;
        const zoom = Math.min(2.5, Math.max(0.15, b.viewport.zoom * Math.exp(-e.deltaY * 0.0012)));
        const k = zoom / b.viewport.zoom;
        return {
          ...b,
          viewport: { zoom, x: mx - (mx - b.viewport.x) * k, y: my - (my - b.viewport.y) * k },
        };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [board !== null]);

  // 通用拖拽：rAF 合并 pointermove，只改 transform 相关状态，不触发重排
  const startDrag = useCallback((onMove: (dx: number, dy: number, e: PointerEvent) => void, onUp?: (e: PointerEvent) => void) => {
    let lastX = 0;
    let lastY = 0;
    let raf = 0;
    let pending: PointerEvent | null = null;
    const flush = () => {
      raf = 0;
      if (!pending) return;
      const e = pending;
      pending = null;
      onMove(e.clientX - lastX, e.clientY - lastY, e);
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const move = (e: PointerEvent) => {
      if (!lastX && !lastY) {
        lastX = e.clientX;
        lastY = e.clientY;
      }
      pending = e;
      if (!raf) raf = window.requestAnimationFrame(flush);
    };
    const up = (e: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (raf) window.cancelAnimationFrame(raf);
      flush();
      onUp?.(e);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, []);

  const onBackgroundDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    setSelected(null);
    startDrag((dx, dy) => {
      setBoard((b) =>
        b ? { ...b, viewport: { ...b.viewport, x: b.viewport.x + dx, y: b.viewport.y + dy } } : b,
      );
    });
  };

  const onNodeHeaderDown = (e: React.PointerEvent, node: BoardNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setSelected({ type: 'node', id: node.id });
    const zoom = boardRef.current?.viewport.zoom ?? 1;
    startDrag((dx, dy) => {
      setBoard((b) =>
        b
          ? {
              ...b,
              nodes: b.nodes.map((n) =>
                n.id === node.id || (node.kind === 'episode' && n.episodeId === node.id)
                  ? { ...n, x: n.x + dx / zoom, y: n.y + dy / zoom }
                  : n,
              ),
            }
          : b,
      );
    });
  };

  const onPortDown = (e: React.PointerEvent, node: BoardNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const p = outPort(node);
    setLinkDrag({ from: node.id, x: p.x, y: p.y });
    startDrag(
      (_dx, _dy, ev) => {
        const w = screenToWorld(ev.clientX, ev.clientY);
        setLinkDrag({ from: node.id, x: w.x, y: w.y });
      },
      (ev) => {
        setLinkDrag(null);
        const target = (ev.target as HTMLElement).closest?.('[data-node-id]') as HTMLElement | null;
        const toId = target?.dataset.nodeId;
        if (!toId || toId === node.id) return;
        setBoard((b) => {
          if (!b) return b;
          if (b.edges.some((ed) => ed.from === node.id && ed.to === toId)) return b;
          return {
            ...b,
            edges: [...b.edges, makeEdge(node.id, toId)],
            removedAutoEdges: b.removedAutoEdges.filter((k) => k !== edgeKey(node.id, toId)),
          };
        });
      },
    );
  };

  const onResizeDown = (e: React.PointerEvent, node: BoardNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const zoom = boardRef.current?.viewport.zoom ?? 1;
    startDrag((dx, dy) => {
      setBoard((b) =>
        b
          ? {
              ...b,
              nodes: b.nodes.map((n) =>
                n.id === node.id
                  ? {
                      ...n,
                      w: Math.min(900, Math.max(220, nodeWidth(n) + dx / zoom)),
                      h: n.kind === 'episode' ? Math.min(1600, Math.max(240, (n.h ?? 420) + dy / zoom)) : n.h,
                    }
                  : n,
              ),
            }
          : b,
      );
    });
  };

  const deleteSelected = useCallback(() => {
    if (!selected) return;
    setBoard((b) => {
      if (!b) return b;
      if (selected.type === 'edge') {
        const edge = b.edges.find((e) => e.id === selected.id);
        if (!edge) return b;
        const k = edgeKey(edge.from, edge.to);
        return {
          ...b,
          edges: b.edges.filter((e) => e.id !== selected.id),
          removedAutoEdges: b.removedAutoEdges.includes(k)
            ? b.removedAutoEdges
            : [...b.removedAutoEdges, k],
        };
      }
      const node = b.nodes.find((n) => n.id === selected.id);
      if (!node) return b;
      return {
        ...b,
        nodes: b.nodes
          .filter((n) => n.id !== selected.id)
          .map((n) => (node.kind === 'episode' && n.episodeId === node.id ? { ...n, episodeId: undefined } : n)),
        edges: b.edges.filter((e) => e.from !== selected.id && e.to !== selected.id),
        hidden:
          node.kind === 'account' || node.kind === 'employee' || node.kind === 'job'
            ? [...new Set([...b.hidden, node.id])]
            : b.hidden,
      };
    });
    setSelected(null);
  }, [selected]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Delete' || e.key === 'Backspace') deleteSelected();
      if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteSelected]);

  const addFreeNode = (kind: 'sticky' | 'notebook' | 'group') => {
    const rect = containerRef.current?.getBoundingClientRect();
    const center = rect
      ? screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
      : { x: 0, y: 0 };
    const node: BoardNode = {
      id: `n-${crypto.randomUUID()}`,
      kind,
      x: center.x - NODE_W / 2 + (Math.random() * 60 - 30),
      y: center.y - 60 + (Math.random() * 60 - 30),
      title: kind === 'sticky' ? '便签' : kind === 'notebook' ? '笔记本' : '群聊',
      text: '',
      color: kind === 'sticky' ? STICKY_COLORS[0] : undefined,
    };
    setBoard((b) => (b ? { ...b, nodes: [...b.nodes, node] } : b));
    setSelected({ type: 'node', id: node.id });
  };

  const boardCenter = () => {
    const rect = containerRef.current?.getBoundingClientRect();
    return rect ? screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2) : { x: 0, y: 0 };
  };

  const addEpisode = () => {
    const c = boardCenter();
    const ep: BoardNode = {
      id: `ep-${crypto.randomUUID()}`,
      kind: 'episode',
      x: c.x - 340,
      y: c.y - 220,
      w: 680,
      h: 440,
      title: `第 ${(board?.nodes.filter((n) => n.kind === 'episode').length ?? 0) + 1} 集`,
    };
    setBoard((b) => (b ? { ...b, nodes: [...b.nodes, ep] } : b));
    setSelected({ type: 'node', id: ep.id });
  };

  const addShot = (episode?: BoardNode) => {
    if (!board) return;
    const ep = episode ?? board.nodes.find((n) => n.kind === 'episode' && selected?.id === n.id);
    const no = ep ? nextShotNo(board, ep.id) : board.nodes.filter((n) => n.kind === 'shot').length + 1;
    const siblings = ep ? episodeShots(board, ep.id) : [];
    const last = siblings[siblings.length - 1];
    const c = boardCenter();
    const shot: BoardNode = {
      id: `shot-${crypto.randomUUID()}`,
      kind: 'shot',
      episodeId: ep?.id,
      shotNo: no,
      title: `镜头 ${no}`,
      prompt: '',
      dialogue: '',
      durationSec: 5,
      status: 'pending',
      w: 280,
      x: ep ? ep.x + 24 + ((no - 1) % 2) * 304 : c.x - 140,
      y: ep ? ep.y + 64 + Math.floor((no - 1) / 2) * 330 : c.y - 140,
    };
    setBoard((b) =>
      b
        ? {
            ...b,
            nodes: [...b.nodes, shot],
            // 自动连上一镜，剧情顺序即连线顺序（可改可删）
            edges: last ? [...b.edges, makeEdge(last.id, shot.id)] : b.edges,
          }
        : b,
    );
    setSelected({ type: 'node', id: shot.id });
  };

  const exportEpisodeNode = async (ep: BoardNode) => {
    if (!board) return;
    const data = exportEpisode(board, ep);
    const path = (await api.exportEpisode({
      suggestedName: `${data.title.replace(/[\\/:*?"<>|]/g, '_')}-分镜.json`,
      json: JSON.stringify(data, null, 2),
    })) as string | null;
    showToast(path ? `已导出 ${data.shots.length} 个分镜：${path}` : t('已取消导出'));
  };

  const importEpisodeNode = async () => {
    const res = (await api.importEpisode()) as { path: string; data?: unknown; error?: string } | null;
    if (!res) return;
    if (res.error) {
      showToast(`导入失败：${res.error}`);
      return;
    }
    const parsed = parseEpisodeImport(res.data);
    if (!parsed) {
      showToast(t('导入失败：JSON 里没找到分镜（shots 数组）'));
      return;
    }
    const c = boardCenter();
    const epId = `ep-${crypto.randomUUID()}`;
    const cols = 2;
    const rows = Math.ceil(parsed.shots.length / cols);
    const ep: BoardNode = {
      id: epId, kind: 'episode', x: c.x - 340, y: c.y - 220, w: 680,
      h: Math.max(440, 90 + rows * 330), title: parsed.title,
    };
    const shotNodes: BoardNode[] = parsed.shots.map((sh, i) => ({
      id: `shot-${crypto.randomUUID()}`,
      kind: 'shot',
      episodeId: epId,
      shotNo: sh.shotNo,
      title: sh.title,
      prompt: sh.prompt,
      dialogue: sh.dialogue,
      durationSec: sh.durationSec,
      status: sh.status,
      refImagePath: sh.refImagePath,
      outputPath: sh.outputPath,
      w: 280,
      x: ep.x + 24 + (i % cols) * 304,
      y: ep.y + 64 + Math.floor(i / cols) * 330,
    }));
    const edges = shotNodes.slice(1).map((n, i) => makeEdge(shotNodes[i].id, n.id));
    setBoard((b) => (b ? { ...b, nodes: [...b.nodes, ep, ...shotNodes], edges: [...b.edges, ...edges] } : b));
    setSelected({ type: 'node', id: epId });
    showToast(`已导入「${parsed.title}」${shotNodes.length} 个分镜`);
  };

  const loadMedia = async (filePath: string) => {
    if (filePath in mediaCache) return;
    setMediaCache((m) => ({ ...m, [filePath]: null }));
    const data = (await api.boardMediaData(filePath)) as string | null;
    setMediaCache((m) => ({ ...m, [filePath]: data }));
    if (!data) showToast(t('预览不了（文件不存在或超过 64MB），点「打开文件」用外部播放器看'));
  };

  const pickShotMedia = async (shot: BoardNode, kind: 'image' | 'video') => {
    const res = (await api.pickBoardMedia(kind)) as { path: string; name: string; thumb?: string } | null;
    if (!res) return;
    if (kind === 'image') {
      updateNode(shot.id, { refImagePath: res.path, refImageData: res.thumb });
    } else {
      updateNode(shot.id, { outputPath: res.path, status: shot.status === 'locked' ? 'locked' : 'done' });
      showToast(`成片已回填镜头 ${shot.shotNo ?? ''}：${res.name}`);
    }
  };

  const pasteShotImage = (shot: BoardNode, e: React.ClipboardEvent) => {
    const item = [...e.clipboardData.items].find((i) => i.type.startsWith('image/'));
    const file = item?.getAsFile();
    if (!file) return;
    e.preventDefault();
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 480 / img.width);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      updateNode(shot.id, { refImageData: canvas.toDataURL('image/jpeg', 0.82), refImagePath: undefined });
      showToast(t('定妆图已贴上（缩略存画板）'));
    };
    img.src = URL.createObjectURL(file);
  };

  // 派单生成：复用群聊通道（主号网页隔离、小号标记逻辑在主进程硬门）。
  // 网页生成结果抓不回视频文件，如实标注待手动回填，不冒充自动出片。
  const dispatchShot = async (shot: BoardNode, accountId: string) => {
    if (!board || !accountId) return;
    const ep = board.nodes.find((n) => n.id === shot.episodeId);
    const account = state.accounts.find((a) => a.id === accountId);
    updateNode(shot.id, { status: 'generating', dispatchAccountId: accountId, dispatchNote: `派单中 → ${account?.name ?? ''}…` });
    const res = (await api.dispatchGroup({
      mode: 'parallel',
      memberIds: [accountId],
      prompt: composeShotPrompt(ep?.title ?? '短剧', shot),
      reverseEnabled: false,
    })) as { ok: boolean; error?: string; steps?: { ok: boolean; error?: string }[] };
    if (res.ok) {
      updateNode(shot.id, {
        status: 'generating',
        dispatchNote: `已派给 ${account?.name ?? ''}（${new Date().toLocaleTimeString()}），生成完点「回填成片」选文件`,
      });
      showToast(`镜头 ${shot.shotNo ?? ''} 已派给 ${account?.name ?? ''}`);
    } else {
      const err = res.steps?.find((x) => !x.ok)?.error ?? res.error ?? '未知错误';
      updateNode(shot.id, { status: 'pending', dispatchNote: `派单失败：${err}` });
      showToast(`派单失败：${err}`);
    }
  };

  const fitView = useCallback(() => {
    const b = boardRef.current;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!b || !rect || !b.nodes.length) return;
    const minX = Math.min(...b.nodes.map((n) => n.x));
    const minY = Math.min(...b.nodes.map((n) => n.y));
    const maxX = Math.max(...b.nodes.map((n) => n.x + nodeWidth(n)));
    const maxY = Math.max(...b.nodes.map((n) => n.y + 170));
    const zoom = Math.min(1.2, Math.max(0.15, Math.min(rect.width / (maxX - minX + 80), rect.height / (maxY - minY + 80))));
    setBoard({
      ...b,
      viewport: {
        zoom,
        x: (rect.width - (maxX - minX) * zoom) / 2 - minX * zoom,
        y: (rect.height - (maxY - minY) * zoom) / 2 - minY * zoom,
      },
    });
  }, []);

  const dispatchFromGroup = async (group: BoardNode) => {
    const prompt = (dispatchDraft[group.id] ?? '').trim();
    if (!prompt || !board) return;
    // 目标账号：连进群聊的账号节点优先，其次连进群聊的员工绑定账号，最后当前账号
    const incoming = board.edges.filter((e) => e.to === group.id).map((e) => e.from);
    let backendId: string | null = null;
    for (const fromId of incoming) {
      const n = board.nodes.find((x) => x.id === fromId);
      if (n?.kind === 'account' && n.refId) {
        backendId = n.refId;
        break;
      }
      if (n?.kind === 'employee') {
        const emp = employees.find((e) => e.handle === n.refId);
        if (emp?.accountId) {
          backendId = emp.accountId;
          break;
        }
      }
    }
    backendId ??= state.activeAccountId;
    const job = (await api.dispatchJob({
      title: `${group.title ?? '群聊'}派单`,
      prompt,
      backendId,
    })) as BoardJob | null;
    if (!job) {
      showToast(t('派单失败'));
      return;
    }
    setDispatchDraft((d) => ({ ...d, [group.id]: '' }));
    setJobs((js) => [...js.filter((j) => j.id !== job.id), job]);
    setBoard((b) => {
      if (!b) return b;
      const jobNode: BoardNode = {
        id: jobNodeId(job.id),
        kind: 'job',
        refId: job.id,
        x: group.x + NODE_W + 110,
        y: group.y + b.nodes.filter((n) => n.kind === 'job').length * 40,
      };
      const nodes = b.nodes.some((n) => n.id === jobNode.id) ? b.nodes : [...b.nodes, jobNode];
      const edges = [...b.edges, makeEdge(group.id, jobNode.id)];
      if (backendId && b.nodes.some((n) => n.id === accountNodeId(backendId))) {
        edges.push(makeEdge(jobNode.id, accountNodeId(backendId)));
      }
      return { ...b, nodes, edges, hidden: b.hidden.filter((h) => h !== jobNode.id) };
    });
    showToast(t('已派单进工单队列'));
  };

  // 小地图
  useEffect(() => {
    const canvas = minimapRef.current;
    if (!canvas || !board || !showMinimap) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    if (!board.nodes.length) return;
    const minX = Math.min(...board.nodes.map((n) => n.x)) - 60;
    const minY = Math.min(...board.nodes.map((n) => n.y)) - 60;
    const maxX = Math.max(...board.nodes.map((n) => n.x + nodeWidth(n))) + 60;
    const maxY = Math.max(...board.nodes.map((n) => n.y + 170)) + 60;
    const s = Math.min(W / (maxX - minX), H / (maxY - minY));
    for (const n of board.nodes) {
      ctx.fillStyle = KIND_META[n.kind].color;
      ctx.globalAlpha = 0.75;
      ctx.fillRect((n.x - minX) * s, (n.y - minY) * s, nodeWidth(n) * s, (n.kind === 'episode' ? (n.h ?? 420) : 120) * s);
    }
    ctx.globalAlpha = 1;
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect) {
      const vp = board.viewport;
      ctx.strokeStyle = '#ece9e2';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(
        (-vp.x / vp.zoom - minX) * s,
        (-vp.y / vp.zoom - minY) * s,
        (rect.width / vp.zoom) * s,
        (rect.height / vp.zoom) * s,
      );
    }
    canvas.dataset.minX = String(minX);
    canvas.dataset.minY = String(minY);
    canvas.dataset.scale = String(s);
  }, [board, showMinimap]);

  const onMinimapDown = (e: React.PointerEvent) => {
    const canvas = minimapRef.current;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!canvas || !rect || !board) return;
    const crect = canvas.getBoundingClientRect();
    const s = Number(canvas.dataset.scale || 1);
    const wx = (e.clientX - crect.left) / s + Number(canvas.dataset.minX || 0);
    const wy = (e.clientY - crect.top) / s + Number(canvas.dataset.minY || 0);
    const zoom = board.viewport.zoom;
    setBoard({ ...board, viewport: { zoom, x: rect.width / 2 - wx * zoom, y: rect.height / 2 - wy * zoom } });
  };

  const runtimeById = useMemo(() => new Map(state.runtime.map((r) => [r.id, r])), [state.runtime]);
  const cooldownById = useMemo(() => new Map(state.cooldowns.map((c) => [c.accountId, c])), [state.cooldowns]);
  const nodeById = useMemo(() => new Map((board?.nodes ?? []).map((n) => [n.id, n])), [board]);

  if (!board) return <div className="content-hint">{t('加载画板…')}</div>;
  const vp = board.viewport;
  const gridSize = 28 * vp.zoom;

  const renderNodeBody = (node: BoardNode) => {
    if (node.kind === 'account') {
      const account = state.accounts.find((a) => a.id === node.refId);
      if (!account) return <div className="board-node-gone">{t('账号已删除')}</div>;
      const rt = runtimeById.get(account.id);
      const cd = cooldownById.get(account.id);
      return (
        <>
          <div className="board-account-row">
            <div className="avatar" style={{ width: 30, height: 30 }}>
              {rt?.profileAvatar ? <img src={rt.profileAvatar} alt="" /> : (rt?.profileName ?? account.name).slice(0, 1)}
              <span className={`badge ${rt?.loggedOut ? 'alert' : rt?.state === 'sleeping' ? 'sleep' : 'on'}`} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="board-node-name">{rt?.profileName ?? account.name}</div>
              <div className="board-node-sub">
                {rt?.state === 'sleeping' ? t('休眠中') : rt?.memoryMB != null ? `${t('内存')} ≈ ${rt.memoryMB} MB` : t('运行中')}
                {rt?.loggedOut && <> · <span style={{ color: 'var(--red)' }}>{t('掉登录')}</span></>}
                {cd && cd.endsAt > now && <> · <span style={{ color: 'var(--amber)' }}>{t('冷却')} {fmtCountdown(cd.endsAt, now)}</span></>}
              </div>
            </div>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="gold" onClick={() => onOpenAccount(account.id)}>{t('打开')}</button>
            <button onClick={() => void api.setSplit(state.split.rightId === account.id ? null : account.id)}>{t('分屏')}</button>
            {rt?.state !== 'sleeping' && account.id !== state.activeAccountId && (
              <button onClick={() => void api.hibernate(account.id)}>{t('休眠')}</button>
            )}
          </div>
        </>
      );
    }
    if (node.kind === 'employee') {
      const emp = employees.find((e) => e.handle === node.refId);
      if (!emp) return <div className="board-node-gone">{t('员工档案已删除')}</div>;
      const bound = emp.accountId ? state.accounts.find((a) => a.id === emp.accountId) : null;
      return (
        <>
          <div className="board-node-name">{emp.displayName} <span className="chip">@{emp.handle}</span></div>
          <div className="board-node-sub">
            {emp.role || t('未设角色')} · {t('已派')} {emp.taskSeq} {t('单')} · {t('并发')} {emp.concurrency}
            <br />
            {bound ? `${t('绑定账号')}：${bound.name}` : t('未绑定账号')}
          </div>
        </>
      );
    }
    if (node.kind === 'job') {
      const job = jobs.find((j) => j.id === node.refId);
      if (!job) return <div className="board-node-gone">{t('工单不在最近 30 条内')}</div>;
      const target = job.backendId ? state.accounts.find((a) => a.id === job.backendId) : null;
      return (
        <>
          <div className="board-node-name">
            {job.title || job.prompt.slice(0, 24)}{' '}
            <span className={`chip board-job-${job.status}`}>{t(JOB_STATUS[job.status] ?? job.status)}</span>
          </div>
          <div className="board-node-sub board-clamp">{job.prompt}</div>
          <div className="board-node-sub">
            {target ? `→ ${target.name}` : t('未指定账号')} · {new Date(job.createdAt).toLocaleString()}
          </div>
        </>
      );
    }
    if (node.kind === 'group') {
      const members = board.edges
        .filter((e) => e.to === node.id)
        .map((e) => nodeById.get(e.from))
        .filter(Boolean) as BoardNode[];
      return (
        <>
          <div className="board-node-sub">
            {t('成员')} {members.length}
            {members.length > 0 && `：${members.map((m) => KIND_META[m.kind].label).join('、')}`}
          </div>
          <textarea
            className="board-text"
            rows={3}
            placeholder={t('输入要派的活，连进来的账号/员工接单…')}
            value={dispatchDraft[node.id] ?? ''}
            onChange={(e) => setDispatchDraft((d) => ({ ...d, [node.id]: e.target.value }))}
            onPointerDown={(e) => e.stopPropagation()}
          />
          <div className="row" style={{ marginTop: 6 }}>
            <button className="gold" onClick={() => void dispatchFromGroup(node)}>{t('派单')}</button>
          </div>
        </>
      );
    }
    if (node.kind === 'episode') {
      const shots = episodeShots(board, node.id);
      const total = shots.reduce((sum, x) => sum + (x.durationSec ?? 0), 0);
      const done = shots.filter((x) => x.status === 'done' || x.status === 'locked').length;
      return (
        <div onPointerDown={(e) => e.stopPropagation()}>
          <div className="board-node-sub">
            {shots.length} {t('个分镜')} · {t('总时长')} {total}s · {t('已出片')} {done}/{shots.length}
            {shots.length > 0 && <> · {shots.map((x) => x.shotNo ?? '?').join(' → ')}</>}
          </div>
          <div className="row" style={{ marginTop: 6, flexWrap: 'wrap' }}>
            <button className="gold" onClick={() => addShot(node)}>＋{t('分镜')}</button>
            <button onClick={() => void exportEpisodeNode(node)}>{t('导出 JSON')}</button>
          </div>
        </div>
      );
    }
    if (node.kind === 'shot') {
      const accountId = node.dispatchAccountId ?? state.activeAccountId ?? state.accounts[0]?.id ?? '';
      const outputData = node.outputPath ? mediaCache[node.outputPath] : undefined;
      return (
        <div onPointerDown={(e) => e.stopPropagation()} onPaste={(e) => pasteShotImage(node, e)}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <label className="board-shot-field">
              {t('镜头号')}
              <input
                type="number" min={1} style={{ width: 52 }}
                value={node.shotNo ?? 1}
                onChange={(e) => updateNode(node.id, { shotNo: Math.max(1, Number(e.target.value) || 1) })}
              />
            </label>
            <label className="board-shot-field">
              {t('时长')}s
              <input
                type="number" min={1} style={{ width: 52 }}
                value={node.durationSec ?? 5}
                onChange={(e) => updateNode(node.id, { durationSec: Math.max(1, Number(e.target.value) || 5) })}
              />
            </label>
            <select
              value={node.status ?? 'pending'}
              onChange={(e) => updateNode(node.id, { status: e.target.value as BoardNode['status'] })}
            >
              {SHOT_STATUSES.map((st) => (
                <option key={st.id} value={st.id}>{t(st.label)}</option>
              ))}
            </select>
          </div>
          {(node.refImageData || node.refImagePath) && (
            <div style={{ marginTop: 6 }}>
              {node.refImageData && <img className="board-shot-img" src={node.refImageData} alt="" />}
              {node.refImagePath && <div className="board-node-sub board-path" title={node.refImagePath}>{node.refImagePath}</div>}
            </div>
          )}
          <textarea
            className="board-text" rows={4}
            placeholder={t('提示词（画面/动作/镜头）…')}
            value={node.prompt ?? ''}
            onChange={(e) => updateNode(node.id, { prompt: e.target.value })}
          />
          <textarea
            className="board-text" rows={2}
            placeholder={t('台词（可空）…')}
            value={node.dialogue ?? ''}
            onChange={(e) => updateNode(node.id, { dialogue: e.target.value })}
          />
          <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 6 }}>
            <button onClick={() => void pickShotMedia(node, 'image')}>{t('定妆图')}</button>
            <span className="board-node-sub">{t('或点卡片 Ctrl+V 粘贴图')}</span>
          </div>
          <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 6 }}>
            <select
              value={accountId}
              onChange={(e) => updateNode(node.id, { dispatchAccountId: e.target.value })}
              style={{ maxWidth: 130 }}
            >
              {state.accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}{a.tier === 'alt' ? '（小号）' : ''}</option>
              ))}
            </select>
            <button
              className="gold"
              disabled={!accountId || !(node.prompt ?? '').trim()}
              onClick={() => void dispatchShot(node, accountId)}
            >
              {t('派单生成')}
            </button>
            <button onClick={() => void pickShotMedia(node, 'video')}>{t('回填成片')}</button>
          </div>
          {node.dispatchNote && <div className="board-node-sub" style={{ marginTop: 6 }}>{node.dispatchNote}</div>}
          {node.outputPath && (
            <div style={{ marginTop: 6 }}>
              <div className="board-node-sub board-path" title={node.outputPath}>{node.outputPath}</div>
              {outputData ? (
                <video className="board-shot-video" src={outputData} controls preload="metadata" />
              ) : (
                <div className="row" style={{ marginTop: 4, gap: 6 }}>
                  <button onClick={() => void loadMedia(node.outputPath!)}>{t('预览成片')}</button>
                  <button onClick={() => void api.openBoardPath(node.outputPath!)}>{t('打开文件')}</button>
                </div>
              )}
            </div>
          )}
        </div>
      );
    }
    // notebook / sticky
    return (
      <textarea
        className="board-text"
        rows={node.kind === 'notebook' ? 6 : 4}
        placeholder={node.kind === 'notebook' ? t('记点什么，自动保存…') : t('便签内容…')}
        value={node.text ?? ''}
        onChange={(e) => updateNode(node.id, { text: e.target.value })}
        onPointerDown={(e) => e.stopPropagation()}
      />
    );
  };

  const nodeTitle = (node: BoardNode): string => {
    if (node.kind === 'account') return state.accounts.find((a) => a.id === node.refId)?.name ?? t('账号');
    if (node.kind === 'employee') return employees.find((e) => e.handle === node.refId)?.displayName ?? t('员工');
    if (node.kind === 'job') return t('工单');
    if (node.kind === 'shot') return node.title ?? `${t('镜头')} ${node.shotNo ?? ''}`;
    return node.title ?? KIND_META[node.kind].label;
  };

  return (
    <div className="board-wrap">
      <div className="board-toolbar">
        <button onClick={() => addFreeNode('sticky')}>＋{t('便签')}</button>
        <button onClick={() => addFreeNode('notebook')}>＋{t('笔记本')}</button>
        <button onClick={() => addFreeNode('group')}>＋{t('群聊')}</button>
        <span className="board-sep" />
        <button onClick={addEpisode}>＋{t('短剧一集')}</button>
        <button onClick={() => addShot()}>＋{t('分镜')}</button>
        <button onClick={() => void importEpisodeNode()}>{t('导入分镜 JSON')}</button>
        <span className="board-sep" />
        <button onClick={fitView}>{t('适应画布')}</button>
        <button onClick={() => setBoard({ ...board, viewport: { ...vp, zoom: 1 } })}>{Math.round(vp.zoom * 100)}%</button>
        <button
          onClick={async () => {
            await refreshEntities();
            showToast(t('已刷新员工/工单数据'));
          }}
        >
          {t('刷新数据')}
        </button>
        {board.hidden.length > 0 && (
          <button
            onClick={() => {
              const restored = { ...board, hidden: [] };
              setBoard(syncBoard(restored, entitiesRef.current));
            }}
          >
            {t('恢复隐藏节点')}（{board.hidden.length}）
          </button>
        )}
        <button onClick={() => setShowMinimap((v) => !v)}>{t('小地图')}</button>
        <span className="board-hint">{t('滚轮缩放 · 拖空白平移 · 右侧圆点拖出连线 · Delete 删除选中')}</span>
      </div>

      <div
        ref={containerRef}
        className="board-canvas"
        style={{
          backgroundSize: `${gridSize}px ${gridSize}px`,
          backgroundPosition: `${vp.x}px ${vp.y}px`,
        }}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) onBackgroundDown(e);
        }}
      >
        <div
          className="board-world"
          style={{ transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})` }}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) onBackgroundDown(e);
          }}
        >
          <svg className="board-edges" width="1" height="1">
            {board.edges.map((edge) => {
              const from = nodeById.get(edge.from);
              const to = nodeById.get(edge.to);
              if (!from || !to) return null;
              const a = outPort(from);
              const b = inPort(to);
              const d = bezierPath(a.x, a.y, b.x, b.y);
              const isSel = selected?.type === 'edge' && selected.id === edge.id;
              return (
                <g key={edge.id}>
                  <path
                    d={d}
                    className="board-edge-hit"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelected({ type: 'edge', id: edge.id });
                    }}
                  />
                  <path d={d} className={`board-edge${isSel ? ' selected' : ''}`} />
                  <circle cx={a.x} cy={a.y} r={4} className="board-edge-dot" />
                  <circle cx={b.x} cy={b.y} r={4} className="board-edge-dot" />
                </g>
              );
            })}
            {linkDrag &&
              (() => {
                const from = nodeById.get(linkDrag.from);
                if (!from) return null;
                const a = outPort(from);
                return <path d={bezierPath(a.x, a.y, linkDrag.x, linkDrag.y)} className="board-edge dragging" />;
              })()}
          </svg>

          {[...board.nodes].sort((a, b) => Number(a.kind === 'episode') - Number(b.kind === 'episode')).map((node) => (
            <BoardNodeCard
              key={node.id}
              node={node}
              title={nodeTitle(node)}
              selected={selected?.type === 'node' && selected.id === node.id}
              editing={editingTitle === node.id}
              onHeaderDown={onNodeHeaderDown}
              onPortDown={onPortDown}
              onSelect={() => setSelected({ type: 'node', id: node.id })}
              onTitleEdit={() => {
                if (['group', 'notebook', 'sticky', 'episode', 'shot'].includes(node.kind)) {
                  setEditingTitle(node.id);
                }
              }}
              onTitleChange={(title) => updateNode(node.id, { title })}
              onTitleDone={() => setEditingTitle(null)}
              onResizeDown={onResizeDown}
              onCycleColor={() => {
                const idx = STICKY_COLORS.indexOf(node.color ?? STICKY_COLORS[0]);
                updateNode(node.id, { color: STICKY_COLORS[(idx + 1) % STICKY_COLORS.length] });
              }}
            >
              {renderNodeBody(node)}
            </BoardNodeCard>
          ))}
        </div>

        {showMinimap && (
          <canvas
            ref={minimapRef}
            className="board-minimap"
            width={180}
            height={120}
            onPointerDown={(e) => {
              e.stopPropagation();
              onMinimapDown(e);
            }}
          />
        )}
      </div>
    </div>
  );
}

const BoardNodeCard = memo(function BoardNodeCard({
  node,
  title,
  selected,
  editing,
  onHeaderDown,
  onPortDown,
  onSelect,
  onTitleEdit,
  onTitleChange,
  onTitleDone,
  onCycleColor,
  onResizeDown,
  children,
}: {
  node: BoardNode;
  title: string;
  selected: boolean;
  editing: boolean;
  onHeaderDown: (e: React.PointerEvent, node: BoardNode) => void;
  onPortDown: (e: React.PointerEvent, node: BoardNode) => void;
  onSelect: () => void;
  onTitleEdit: () => void;
  onTitleChange: (title: string) => void;
  onTitleDone: () => void;
  onCycleColor: () => void;
  onResizeDown: (e: React.PointerEvent, node: BoardNode) => void;
  children: React.ReactNode;
}) {
  const meta = KIND_META[node.kind];
  const headerColor = node.kind === 'sticky' && node.color ? node.color : meta.color;
  return (
    <div
      className={`board-node${selected ? ' selected' : ''}${node.kind === 'episode' ? ' board-episode' : ''}`}
      data-node-id={node.id}
      style={{ transform: `translate(${node.x}px, ${node.y}px)`, width: nodeWidth(node), minHeight: node.kind === 'episode' ? node.h ?? 420 : undefined }}
      onPointerDown={onSelect}
    >
      <div
        className="board-node-header"
        style={{ borderTopColor: headerColor }}
        onPointerDown={(e) => onHeaderDown(e, node)}
        onDoubleClick={onTitleEdit}
      >
        <span className="board-kind" style={{ color: headerColor }}>{t(meta.label)}</span>
        {editing ? (
          <input
            className="board-title-input"
            autoFocus
            defaultValue={title}
            onPointerDown={(e) => e.stopPropagation()}
            onBlur={(e) => {
              onTitleChange(e.target.value.trim() || title);
              onTitleDone();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') onTitleDone();
            }}
          />
        ) : (
          <span className="board-node-title" title={title}>{title}</span>
        )}
        {node.kind === 'sticky' && (
          <button
            className="icon board-color-btn"
            title={t('换颜色')}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onCycleColor}
          >
            ●
          </button>
        )}
      </div>
      <div className="board-node-body">{children}</div>
      <span className="board-port in" />
      {(node.kind === 'shot' || node.kind === 'episode') && (
        <span className="board-resize" title={t('拖拽缩放')} onPointerDown={(e) => onResizeDown(e, node)} />
      )}
      <span
        className="board-port out"
        title={t('拖出连线')}
        onPointerDown={(e) => onPortDown(e, node)}
      />
    </div>
  );
});
