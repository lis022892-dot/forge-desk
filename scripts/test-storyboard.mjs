// 短剧分镜纯逻辑冒烟：连线顺序、一集导出、导入解析（自家格式+别名容忍）、派单提示词。
// 运行：node scripts/test-storyboard.mjs（内部用 esbuild 打包 src/storyboardLogic.ts）
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(mkdtempSync(path.join(tmpdir(), 'fd-story-')), 'storyboardLogic.mjs');
execFileSync(path.join(root, 'node_modules/.bin/esbuild'), [
  path.join(root, 'src/storyboardLogic.ts'),
  '--bundle',
  '--format=esm',
  `--outfile=${out}`,
]);
const { orderShots, exportEpisode, parseEpisodeImport, composeShotPrompt, nextShotNo } = await import(
  pathToFileURL(out).href
);

const shot = (id, shotNo, extra = {}) => ({
  id, kind: 'shot', episodeId: 'ep1', shotNo, x: 0, y: 0,
  title: `镜头 ${shotNo}`, prompt: `画面${shotNo}`, dialogue: '', durationSec: 5, status: 'pending', ...extra,
});
const ep = { id: 'ep1', kind: 'episode', x: 0, y: 0, title: '第 1 集' };
const board = {
  version: 1,
  nodes: [ep, shot('s2', 2), shot('s1', 1, { dialogue: '你来了', durationSec: 8, status: 'done', outputPath: 'D:\\ep1\\s1.mp4' }), shot('s3', 3), shot('sx', 9, { episodeId: 'other' })],
  // 连线顺序故意与镜头号相反：s2 -> s1，s3 无连线排链后
  edges: [{ id: 'e1', from: 's2', to: 's1' }],
  viewport: { x: 0, y: 0, zoom: 1 },
  hidden: [],
  removedAutoEdges: [],
};

// 顺序：连线链优先（s2,s1），未连线按镜头号接续（s3）
assert.deepEqual(orderShots(board.nodes.filter((n) => n.episodeId === 'ep1'), board.edges).map((n) => n.id), ['s2', 's1', 's3']);
// 环路不死循环
const cyc = orderShots([shot('a', 1), shot('b', 2)], [
  { id: 'x', from: 'a', to: 'b' },
  { id: 'y', from: 'b', to: 'a' },
]);
assert.equal(cyc.length, 2);

// 导出：只含本集、总时长、成片路径带出
const exp = exportEpisode(board, ep, 123);
assert.equal(exp.kind, 'forgedesk-episode');
assert.equal(exp.shots.length, 3);
assert.equal(exp.totalDurationSec, 18);
assert.equal(exp.shots[1].outputPath, 'D:\\ep1\\s1.mp4');
assert.equal(exp.shots[1].dialogue, '你来了');

// 导入往返：自家导出原样读回
const back = parseEpisodeImport(JSON.parse(JSON.stringify(exp)));
assert.equal(back.title, '第 1 集');
assert.equal(back.shots.length, 3);
assert.equal(back.shots[0].shotNo, 1); // 导入按镜头号排序

// 别名容忍：scenes + 中文字段 + 顶层数组
const alias = parseEpisodeImport({ name: '别名集', scenes: [{ 镜头号: 2, 提示词: '雨夜', 台词: '走', 时长: 6 }] });
assert.equal(alias.title, '别名集');
assert.equal(alias.shots[0].prompt, '雨夜');
assert.equal(alias.shots[0].durationSec, 6);
const arr = parseEpisodeImport([{ prompt: '开场' }]);
assert.equal(arr.shots[0].shotNo, 1);
assert.equal(arr.shots[0].durationSec, 5);
// 坏数据返回 null，不编造
assert.equal(parseEpisodeImport({ foo: 1 }), null);
assert.equal(parseEpisodeImport(null), null);
assert.equal(parseEpisodeImport({ shots: [] }), null);

// 派单提示词：集名/镜头/时长/台词齐全
const p = composeShotPrompt('第 1 集', board.nodes[2]);
assert.ok(p.includes('第 1 集') && p.includes('8 秒') && p.includes('台词：你来了') && p.includes('画面1'), p);

assert.equal(nextShotNo(board, 'ep1'), 4);
assert.equal(nextShotNo(board, 'nope'), 1);

// Misevane storyboard.json 格式（2.9.x）：index/beat/seconds/visual_prompt/
// negative_prompt/camera/voiceover_en 全部对齐，运镜与负面词并入提示词不丢
const mv = parseEpisodeImport({
  genre: 'drama',
  shots: [
    { index: 2, beat: 'reversal', seconds: 6, visual_prompt: 'girl turns', negative_prompt: 'blurry', camera: 'dolly in', voiceover_en: 'Wait.' },
    { index: 1, beat: 'opening', seconds: 4, visual_prompt: 'sea at dusk', negative_prompt: '', camera: '', voiceover_en: '' },
  ],
});
assert.equal(mv.shots.length, 2);
assert.equal(mv.shots[0].shotNo, 1);
assert.equal(mv.shots[0].title, 'opening');
assert.equal(mv.shots[0].prompt, 'sea at dusk');
assert.equal(mv.shots[1].title, 'reversal');
assert.equal(mv.shots[1].durationSec, 6);
assert.ok(mv.shots[1].prompt.includes('girl turns'));
assert.ok(mv.shots[1].prompt.includes('Camera: dolly in'));
assert.ok(mv.shots[1].prompt.includes('Negative: blurry'));
assert.equal(mv.shots[1].dialogue, 'Wait.');

console.log('test-storyboard: all assertions passed');
