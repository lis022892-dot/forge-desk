// 无限画板纯逻辑冒烟：种子布局、实体同步、隐藏/删线不回加、贝塞尔。
// 运行：node scripts/test-board.mjs（内部用 esbuild 打包 src/boardLogic.ts 到临时文件）
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(mkdtempSync(path.join(tmpdir(), 'fd-board-')), 'boardLogic.mjs');
execFileSync(path.join(root, 'node_modules/.bin/esbuild'), [
  path.join(root, 'src/boardLogic.ts'),
  '--bundle',
  '--format=esm',
  `--outfile=${out}`,
]);
const { seedBoard, syncBoard, bezierPath, accountNodeId, employeeNodeId, jobNodeId } = await import(
  pathToFileURL(out).href
);

const entities = {
  accounts: [
    { id: 'a1', name: '主号' },
    { id: 'a2', name: '备用号' },
  ],
  employees: [
    { handle: 'writer', displayName: '文案', role: '写稿', accountId: 'a1', taskSeq: 3, concurrency: 2 },
    { handle: 'free', displayName: '自由人', role: '', accountId: null, taskSeq: 0, concurrency: 1 },
  ],
  jobs: [
    { id: 'j1', title: '写帖子', prompt: '写一篇帖子', status: 'queued', backendId: 'a2', createdAt: 1 },
    { id: 'j2', title: null, prompt: '无目标', status: 'done', backendId: null, createdAt: 2 },
  ],
};

// 种子：2 账号 + 2 员工 + 2 工单 + 群聊 + 笔记本 + 便签 = 9 节点
const board = seedBoard(entities);
assert.equal(board.nodes.length, 9, `seed nodes ${board.nodes.length}`);
const kinds = board.nodes.map((n) => n.kind).sort().join(',');
assert.equal(kinds, 'account,account,employee,employee,group,job,job,notebook,sticky');
// 自动连线：员工writer->账号a1、工单j1->账号a2、两员工->派单群 = 4
assert.equal(board.edges.length, 4, `seed edges ${JSON.stringify(board.edges)}`);
assert.ok(board.edges.some((e) => e.from === employeeNodeId('writer') && e.to === accountNodeId('a1')));
assert.ok(board.edges.some((e) => e.from === jobNodeId('j1') && e.to === accountNodeId('a2')));

// 同步幂等：无新实体返回同一引用
assert.equal(syncBoard(board, entities), board);

// 新账号/新工单补进画板并自动连线
const grown = syncBoard(board, {
  ...entities,
  accounts: [...entities.accounts, { id: 'a3', name: '三号' }],
  jobs: [...entities.jobs, { id: 'j3', title: '新活', prompt: 'x', status: 'queued', backendId: 'a3', createdAt: 3 }],
});
assert.equal(grown.nodes.length, 11);
assert.ok(grown.edges.some((e) => e.from === jobNodeId('j3') && e.to === accountNodeId('a3')));

// 隐藏节点不回加；删掉的自动连线不回加
const pruned = {
  ...board,
  nodes: board.nodes.filter((n) => n.id !== accountNodeId('a2')),
  edges: board.edges.filter((e) => !(e.from === employeeNodeId('writer') && e.to === accountNodeId('a1'))),
  hidden: [accountNodeId('a2')],
  removedAutoEdges: [`${employeeNodeId('writer')}->${accountNodeId('a1')}`],
};
const resynced = syncBoard(pruned, entities);
assert.ok(!resynced.nodes.some((n) => n.id === accountNodeId('a2')), 'hidden account re-added');
assert.ok(
  !resynced.edges.some((e) => e.from === employeeNodeId('writer') && e.to === accountNodeId('a1')),
  'removed auto edge re-added',
);

// 贝塞尔：起终点正确、控制点横向伸出
const d = bezierPath(0, 10, 300, 90);
assert.ok(d.startsWith('M 0 10 C 150 10, 150 90, 300 90'), d);
const back = bezierPath(300, 10, 0, 90); // 反向连线控制点仍向外
assert.ok(back.startsWith('M 300 10 C 450 10, -150 90, 0 90'), back);

console.log('test-board: all assertions passed');
