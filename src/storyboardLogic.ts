// 短剧分镜纯逻辑：分镜卡字段、剧情顺序（连线优先）、一集导入/导出 JSON、派单提示词组装。
// 无 React / Electron 依赖，可独立冒烟测试（scripts/test-storyboard.mjs）。
import type { BoardData, BoardEdge, BoardNode, ShotStatus } from './types';

export const SHOT_STATUSES: { id: ShotStatus; label: string }[] = [
  { id: 'pending', label: '待生成' },
  { id: 'generating', label: '生成中' },
  { id: 'done', label: '已出片' },
  { id: 'locked', label: '已定版' },
];

export function shotStatusLabel(s: ShotStatus | undefined): string {
  return SHOT_STATUSES.find((x) => x.id === s)?.label ?? '待生成';
}

export interface ShotExport {
  shotNo: number;
  title: string;
  prompt: string;
  dialogue: string;
  durationSec: number;
  status: ShotStatus;
  refImagePath?: string;
  outputPath?: string;
}

export interface EpisodeExport {
  kind: 'forgedesk-episode';
  version: 1;
  title: string;
  exportedAt: number;
  totalDurationSec: number;
  shots: ShotExport[];
}

/**
 * 剧情顺序：分镜间连线构成链时按链走（无入边的卡为链头，多链按镜头号接续），
 * 没连线的卡按镜头号排在链后。环路不死循环，剩余卡按镜头号补齐。
 */
export function orderShots(shots: BoardNode[], edges: BoardEdge[]): BoardNode[] {
  const byId = new Map(shots.map((s) => [s.id, s]));
  const next = new Map<string, string>();
  const hasIn = new Set<string>();
  for (const e of edges) {
    if (byId.has(e.from) && byId.has(e.to) && e.from !== e.to && !next.has(e.from)) {
      next.set(e.from, e.to);
      hasIn.add(e.to);
    }
  }
  const byNo = (a: BoardNode, b: BoardNode) => (a.shotNo ?? 0) - (b.shotNo ?? 0);
  const out: BoardNode[] = [];
  const seen = new Set<string>();
  const walk = (start: BoardNode) => {
    let cur: BoardNode | undefined = start;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      out.push(cur);
      const nid = next.get(cur.id);
      cur = nid ? byId.get(nid) : undefined;
    }
  };
  shots.filter((s) => !hasIn.has(s.id)).sort(byNo).forEach(walk);
  shots.filter((s) => !seen.has(s.id)).sort(byNo).forEach(walk);
  return out;
}

export function episodeShots(board: BoardData, episodeId: string): BoardNode[] {
  return orderShots(
    board.nodes.filter((n) => n.kind === 'shot' && n.episodeId === episodeId),
    board.edges,
  );
}

export function exportEpisode(board: BoardData, episode: BoardNode, now = Date.now()): EpisodeExport {
  const shots = episodeShots(board, episode.id).map((n, i) => ({
    shotNo: n.shotNo ?? i + 1,
    title: n.title ?? `镜头 ${n.shotNo ?? i + 1}`,
    prompt: n.prompt ?? '',
    dialogue: n.dialogue ?? '',
    durationSec: n.durationSec ?? 5,
    status: n.status ?? 'pending',
    ...(n.refImagePath ? { refImagePath: n.refImagePath } : {}),
    ...(n.outputPath ? { outputPath: n.outputPath } : {}),
  }));
  return {
    kind: 'forgedesk-episode',
    version: 1,
    title: episode.title ?? '未命名一集',
    exportedAt: now,
    totalDurationSec: shots.reduce((sum, s) => sum + (s.durationSec || 0), 0),
    shots,
  };
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const pick = (o: Record<string, unknown>, keys: string[]): unknown => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
};

/**
 * 解析导入 JSON：认自家导出格式，也容忍 Misevane storyboard.json
 * （shots[].index/beat/seconds/visual_prompt/negative_prompt/camera/voiceover_en）
 * 与 Forge 工作流常见的 {shots:[...]}、{scenes:[...]}、顶层数组与字段别名。
 * 解析不出分镜返回 null。
 */
export function parseEpisodeImport(raw: unknown): { title: string; shots: ShotExport[] } | null {
  const root = (Array.isArray(raw) ? { shots: raw } : raw) as Record<string, unknown> | null;
  if (!root || typeof root !== 'object') return null;
  const list = pick(root, ['shots', 'scenes', 'storyboard', 'clips']);
  if (!Array.isArray(list) || list.length === 0) return null;
  const shots: ShotExport[] = [];
  list.forEach((item, i) => {
    if (!item || typeof item !== 'object') return;
    const o = item as Record<string, unknown>;
    const statusRaw = str(pick(o, ['status', 'state']));
    const status = (SHOT_STATUSES.some((s) => s.id === statusRaw) ? statusRaw : 'pending') as ShotStatus;
    // Misevane storyboard.json：visual_prompt 为主提示词，camera/negative_prompt
    // 并入提示词尾部不丢信息；beat 作标题，voiceover_en 作台词。
    const visual = str(pick(o, ['prompt', 'visual_prompt', 'text', 'description', 'visual', '提示词', '画面']));
    const camera = str(pick(o, ['camera', 'camera_move', '运镜']));
    const negative = str(pick(o, ['negative_prompt', 'negative', '负面提示词']));
    const prompt = [visual, camera && `Camera: ${camera}`, negative && `Negative: ${negative}`]
      .filter(Boolean)
      .join('\n');
    shots.push({
      shotNo: Math.round(num(pick(o, ['shotNo', 'shot', 'index', 'no', '镜头号']), i + 1)),
      title: str(pick(o, ['title', 'name', 'beat', '镜头', '标题'])) || `镜头 ${i + 1}`,
      prompt,
      dialogue: str(pick(o, ['dialogue', 'line', 'lines', 'voiceover_en', 'voiceover', '台词', '对白'])),
      durationSec: num(pick(o, ['durationSec', 'duration', 'seconds', '时长']), 5),
      status,
      refImagePath: str(pick(o, ['refImagePath', 'refImage', 'referenceImage', '定妆图'])) || undefined,
      outputPath: str(pick(o, ['outputPath', 'output', 'videoPath', '成片'])) || undefined,
    });
  });
  if (!shots.length) return null;
  shots.sort((a, b) => a.shotNo - b.shotNo);
  return { title: str(pick(root, ['title', 'name', 'episode', '集名'])) || '导入的一集', shots };
}

/** 派单给账号的提示词：镜头信息一次说清，台词/时长不丢。 */
export function composeShotPrompt(episodeTitle: string, shot: BoardNode): string {
  const lines = [
    `【短剧分镜生成】${episodeTitle} · 镜头 ${shot.shotNo ?? ''}${shot.title ? `「${shot.title}」` : ''}，时长约 ${shot.durationSec ?? 5} 秒。`,
    '',
    shot.prompt?.trim() || '（未填提示词）',
  ];
  if (shot.dialogue?.trim()) lines.push('', `台词：${shot.dialogue.trim()}`);
  if (shot.refImagePath) lines.push('', `定妆/参考图本地路径：${shot.refImagePath}（如需参考图请提醒我上传）`);
  return lines.join('\n');
}

export function nextShotNo(board: BoardData, episodeId: string): number {
  const nos = board.nodes
    .filter((n) => n.kind === 'shot' && n.episodeId === episodeId)
    .map((n) => n.shotNo ?? 0);
  return (nos.length ? Math.max(...nos) : 0) + 1;
}
