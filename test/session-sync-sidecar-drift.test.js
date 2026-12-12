'use strict';

// 回归：附属文件（artifact-index / workspace 索引）由各端客户端独立改写，
// 内容漂移不能被判定为会话内容分叉，否则每次同步都会新建一条物理会话，
// 侧边栏里同一份工作就会出现两次。
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const { compareSnapshots } = require(path.join(repoRoot, 'scripts', 'session-sync.js'));
const { lineageRedundantSessionIds } = require(path.join(repoRoot, 'scripts', 'lib.js'));

const TRANSCRIPT = 'projects/p/__session__.jsonl';

function snapshot(records, files = {}) {
  return {
    records,
    transcriptKey: TRANSCRIPT,
    files: new Map(Object.entries(files).map(([name, semantic]) => [name, { semantic }])),
  };
}

test('identical transcript with drifted sidecar is repairable, not a fork', () => {
  const left = snapshot(['r1', 'r2', 'r3'], {
    'artifact-index/__session__.json': 'artifact-a',
    'workspace/sessions/x/index.json': 'index-same',
  });
  const right = snapshot(['r1', 'r2', 'r3'], {
    'artifact-index/__session__.json': 'artifact-b',
    'workspace/sessions/x/index.json': 'index-same',
  });
  const result = compareSnapshots(left, right);
  assert.strictEqual(result.kind, 'repair');
  assert.strictEqual(result.sidecarDrift, true);
  assert.strictEqual(result.missingRight, false);
  assert.strictEqual(result.missingLeft, false);
});

test('divergent transcript still reports a real fork', () => {
  const left = snapshot(['r1', 'r2', 'left-branch']);
  const right = snapshot(['r1', 'r2', 'right-branch']);
  assert.strictEqual(compareSnapshots(left, right).kind, 'conflict');
});

test('prefix transcript is still an extension, never a conflict', () => {
  const left = snapshot(['r1', 'r2', 'r3']);
  const right = snapshot(['r1', 'r2']);
  assert.strictEqual(compareSnapshots(left, right).kind, 'left-extends');
  assert.strictEqual(compareSnapshots(right, left).kind, 'right-extends');
});

test('missing sidecar file is repaired without reporting a fork', () => {
  const left = snapshot(['r1'], { 'tasks/x/state.json': 'state' });
  const right = snapshot(['r1'], {});
  const result = compareSnapshots(left, right);
  assert.strictEqual(result.kind, 'repair');
  assert.strictEqual(result.missingRight, true);
});

test('one account keeps a single visible copy per lineage', () => {
  const rows = [
    { id: 'old', user_id: 'u1', title: 'fund-tracker', custom_title: 'fund-tracker', last_activity_at: 100, updated_at: 100 },
    { id: 'new', user_id: 'u1', title: 'fund-tracker', custom_title: 'fund-tracker', last_activity_at: 200, updated_at: 200 },
    { id: 'titleless', user_id: 'u1', title: 'chat', custom_title: '', last_activity_at: 300, updated_at: 300 },
    { id: 'titled', user_id: 'u1', title: 'chat', custom_title: 'chat', last_activity_at: 300, updated_at: 300 },
    { id: 'other', user_id: 'u1', title: 'unrelated', custom_title: 'unrelated', last_activity_at: 50, updated_at: 50 },
  ];
  const lineages = { u1: { old: 'L1', new: 'L1', titleless: 'L2', titled: 'L2', other: 'L3' } };
  const hidden = lineageRedundantSessionIds(rows, lineages).sort();
  assert.deepStrictEqual(hidden, ['old', 'titleless']);
  // 判定函数只读取行，不改写调用方的数据
  assert.deepStrictEqual(Object.keys(rows[0]).sort(), ['custom_title', 'id', 'last_activity_at', 'title', 'updated_at', 'user_id']);
});
