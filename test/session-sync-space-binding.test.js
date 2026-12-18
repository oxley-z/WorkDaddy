'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const lib = require('../scripts/lib.js');
const sessionSync = require('../scripts/session-sync.js');
const { createDirtyIndex } = require('../scripts/session-dirty.js');
const { createSessionAccountResolver } = require('../scripts/account-identity');
const { sanitizeSessionCopyError } = require('../scripts/session-copy-error');
const assertSessionAccountIdentity = createSessionAccountResolver([]).assertUnambiguous;
const source = fs.readFileSync(path.join(__dirname, '../scripts/daemon.js'), 'utf8');
const base = [{ type: 'message', role: 'user', content: [{ text: 'question' }] }, { type: 'message', role: 'assistant', content: [{ text: 'answer' }] }];

function revision(row) {
  return JSON.stringify([
    String(row && row.id || ''), String(row && row.user_id || ''),
    Number(row && row.updated_at || 0), Number(row && row.last_activity_at || 0),
    String(row && row.status || ''), String(row && row.title || ''), String(row && row.custom_title || ''),
  ]);
}

function harness(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-space-binding-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rows = new Map();
  const file = id => path.join(root, 'projects', 'p', id + '.jsonl');
  const write = (id, messages) => {
    fs.mkdirSync(path.dirname(file(id)), { recursive: true });
    fs.writeFileSync(file(id), messages.map(x => JSON.stringify(x)).join('\n') + '\n');
  };
  const spaces = new Map(Object.entries(options.spaces || {}));
  const folders = options.folders || [];
  let bindingUpdates = 0;
  const lineage = lib.ensureAutoCopySession(root, 'one', 'a');
  const baseRow = { title: 'fund-tracker', custom_title: '', status: 'completed', created_at: 1, updated_at: 5, last_activity_at: 5 };
  const sourceRow = { ...baseRow, id: 'a', user_id: 'one', cwd: 'C:\\old\\fund-tracker', space_id: 'src-space' };
  rows.set('a', sourceRow);
  lib.addAutoCopySessionMember(root, lineage, 'one', 'a');
  write('a', base);
  if (!options.withoutTarget) {
    const targetRow = { ...baseRow, id: 'b', user_id: 'two', cwd: 'C:\\old\\fund-tracker', space_id: 'tgt-main' };
    rows.set('b', targetRow);
    lib.addAutoCopySessionMember(root, lineage, 'two', 'b');
    write('b', base);
    lib.setAutoCopyMapping(root, lineage, 'two', {
      targetId: 'b', fingerprintVersion: 3,
      sourceRevision: revision(sourceRow), targetRevision: revision(targetRow),
    });
  }
  lib.setAutoCopySessionMember && lib.setAutoCopySessionMember;
  const syncCacheMap = new Map();
  const dirtyIndex = createDirtyIndex();
  dirtyIndex.markBaseline('one');
  const ctx = {
    codeBuddyFiles: null, assertSessionAccountIdentity, sanitizeSessionCopyError, ...lib,
    sessionSync, fs, path, crypto, DATA_DIR: root,
    PROFILE: { dataRoot: root, kind: 'workbuddy' },
    SESSIONS_DB: path.join(root, 'workbuddy.db'),
    createDirtyIndex, sessionCopyRowRevision: revision,
    accountSwitchInProgress: false,
    SESSION_COPY_COLUMNS: ['id', 'cwd', 'user_id', 'title', 'custom_title', 'status', 'created_at', 'updated_at',
      'last_activity_at', 'is_playground', 'source_mode', 'is_background_automation', 'mode', 'model', 'expert_id',
      'expert_locale', 'expert_runtime_identity', 'expert_marketplace', 'permission_mode', 'use_sandbox_cli', 'project_id'],
    sessionCopyLocks: new Map(),
    yieldAutoCopyToRenderer: async () => {},
    assertSessionSyncIdle: async () => {},
    getSessionSyncCache: () => syncCacheMap,
    scheduleSessionSyncCacheSave: () => {},
    getSessionDirtyIndex: () => dirtyIndex,
    setTimeout, clearTimeout,
    log: () => {},
    sqlPlaceholders: values => values.map(() => '?').join(','),
    writeSessionContextWindow: async () => {},
    copySessionUsage: async () => {},
    sqliteQuery: async (sql, params = []) => {
      if (/FROM spaces\b/.test(sql)) return (spaces.get(String(params[0])) || []).map(space => ({ ...space }));
      if (/FROM space_folders\b/.test(sql)) return folders.map(folder => ({ ...folder }));
      if (/SELECT id, space_id FROM sessions/.test(sql)) {
        const row = rows.get(String(params[0]));
        return row && String(row.user_id) === String(params[1]) ? [{ id: row.id, space_id: row.space_id }] : [];
      }
      if (/FROM sessions WHERE id = \? AND user_id = \?/.test(sql)) {
        const row = rows.get(String(params[0]));
        if (!row || String(row.user_id) !== String(params[1])) return [];
        const copy = { ...row };
        if (!/space_id/.test(sql)) delete copy.space_id;
        return [copy];
      }
      if (/FROM sessions WHERE deleted_at IS NULL/.test(sql)) {
        const wanted = { user_id: String(params[0]), cwd: String(params[1]), title: String(params[2]), custom_title: String(params[3]) };
        return [...rows.values()].filter(row => row.deleted_at == null && String(row.user_id) === wanted.user_id &&
          String(row.cwd || '') === wanted.cwd && String(row.title || '') === wanted.title &&
          String(row.custom_title || '') === wanted.custom_title).map(row => ({ ...row }));
      }
      if (/FROM sessions WHERE deleted_at IS NOT NULL/.test(sql)) return [...rows.values()].filter(row => row.deleted_at != null);
      return [];
    },
    sqliteRun: async (sql, params = []) => {
      if (/^UPDATE spaces SET primary_folder_path = \?/.test(sql)) {
        for (const list of spaces.values()) for (const space of list) {
          if (space.id === params[2]) { space.primary_folder_path = params[0]; return { changes: 1 }; }
        }
        return { changes: 0 };
      }
      if (/^UPDATE space_folders SET path = \?/.test(sql)) {
        let changes = 0;
        for (const folder of folders) {
          if (folder.space_id === params[1] && folder.path === params[2]) { folder.path = params[0]; changes++; }
        }
        return { changes };
      }
      if (/^INSERT OR REPLACE INTO space_folders/.test(sql)) {
        folders.push({ space_id: params[0], path: params[1] });
        return { changes: 1 };
      }
      if (/^UPDATE sessions SET cwd = \?, space_id = \?/.test(sql)) {
        const row = rows.get(String(params[2]));
        assert.ok(row, 'binding update must target an existing row');
        assert.equal(String(row.user_id), String(params[3]));
        row.cwd = params[0];
        row.space_id = params[1];
        bindingUpdates++;
        return { changes: 1 };
      }
      if (/^UPDATE sessions SET cwd = \?/.test(sql)) {
        const row = rows.get(String(params[1]));
        assert.ok(row);
        row.cwd = params[0];
        bindingUpdates++;
        return { changes: 1 };
      }
      if (/^INSERT INTO sessions \(/.test(sql)) {
        const columns = sql.slice(sql.indexOf('(') + 1, sql.indexOf(')')).split(',').map(x => x.trim());
        const row = {};
        columns.forEach((column, index) => { row[column] = params[index]; });
        rows.set(String(row.id), row);
        return { changes: 1 };
      }
      if (/^UPDATE sessions SET title = \?, custom_title = \?, status = \?/.test(sql)) {
        const row = rows.get(String(params[5]));
        assert.ok(row);
        Object.assign(row, { title: params[0], custom_title: params[1], status: params[2], updated_at: params[3], last_activity_at: params[4] });
        return { changes: 1 };
      }
      if (/^UPDATE sessions SET title = \?, custom_title = \?, updated_at = \?/.test(sql)) {
        const row = rows.get(String(params[3]));
        assert.ok(row);
        Object.assign(row, { title: params[0], custom_title: params[1], updated_at: params[2] });
        return { changes: 1 };
      }
      throw new Error('unexpected sqliteRun: ' + sql);
    },
  };
  const start = source.indexOf('function sessionCopyContentRevision(');
  const end = source.indexOf('const autoCopyJobs', start);
  vm.runInNewContext(source.slice(start, end), ctx);
  const insertStart = source.indexOf('async function insertCopiedSession(');
  const insertEnd = source.indexOf('async function createForkSession(', insertStart);
  vm.runInNewContext(source.slice(insertStart, insertEnd), ctx);
  return {
    root, rows, spaces, lineage, ctx,
    bindingUpdates: () => bindingUpdates,
    copy: (targetUid = 'two') => ctx.copySessionRecord(rows.get('a'), targetUid, { auto: true, lineageId: lineage }),
  };
}

test('account sync re-binds an unchanged copied task to the target account project after the source project folder is re-pointed', async t => {
  const h = harness(t, {
    spaces: {
      one: [{ id: 'src-space', name: 'fund-tracker', primary_folder_path: 'D:\\asus\\tmp\\git\\fund-tracker', create_folder_path: 'C:\\old\\fund-tracker', updated_at: 10 }],
      two: [
        { id: 'tgt-fund', name: 'fund-tracker', primary_folder_path: 'D:\\asus\\tmp\\git\\fund-tracker', create_folder_path: 'D:\\asus\\tmp\\git\\fund-tracker', updated_at: 10 },
        { id: 'tgt-main', name: 'main-16cc280c', primary_folder_path: 'C:\\old\\fund-tracker', create_folder_path: 'C:\\old\\fund-tracker', updated_at: 20 },
      ],
    },
  });
  const first = await h.copy();
  assert.equal(first.status, 'copied');
  assert.equal(first.spaceAligned, true);
  assert.equal(h.rows.get('b').cwd, 'D:\\asus\\tmp\\git\\fund-tracker');
  assert.equal(h.rows.get('b').space_id, 'tgt-fund');
  assert.equal(h.rows.get('a').cwd, 'C:\\old\\fund-tracker', 'source account binding must not be changed');
  assert.equal(h.bindingUpdates(), 1);
  const second = await h.copy();
  assert.equal(second.status, 'skipped');
  assert.equal(h.bindingUpdates(), 1, 'stable binding must not write again');
});

test('first copy into an account binds the new task to the target account same-name project', async t => {
  const h = harness(t, {
    withoutTarget: true,
    spaces: {
      one: [{ id: 'src-space', name: 'fund-tracker', primary_folder_path: 'D:\\asus\\tmp\\git\\fund-tracker', create_folder_path: 'C:\\old\\fund-tracker', updated_at: 10 }],
      two: [
        { id: 'tgt-fund', name: 'fund-tracker', primary_folder_path: 'D:\\asus\\tmp\\git\\fund-tracker', create_folder_path: 'D:\\asus\\tmp\\git\\fund-tracker', updated_at: 10 },
        { id: 'tgt-main', name: 'main-16cc280c', primary_folder_path: 'C:\\old\\fund-tracker', create_folder_path: 'C:\\old\\fund-tracker', updated_at: 20 },
      ],
    },
  });
  const result = await h.copy();
  assert.equal(result.status, 'copied');
  assert.ok(result.targetId);
  const copied = h.rows.get(result.targetId);
  assert.equal(copied.cwd, 'D:\\asus\\tmp\\git\\fund-tracker');
  assert.equal(copied.space_id, 'tgt-fund');
});

test('target account without the same-name project follows the new folder and detaches the stale project id', async t => {
  const h = harness(t, {
    spaces: {
      one: [{ id: 'src-space', name: 'fund-tracker', primary_folder_path: 'D:\\asus\\tmp\\git\\fund-tracker', create_folder_path: 'C:\\old\\fund-tracker', updated_at: 10 }],
      two: [{ id: 'tgt-main', name: 'main-16cc280c', primary_folder_path: 'C:\\old\\fund-tracker', create_folder_path: 'C:\\old\\fund-tracker', updated_at: 20 }],
    },
  });
  const result = await h.copy();
  assert.equal(result.status, 'copied');
  assert.equal(h.rows.get('b').cwd, 'D:\\asus\\tmp\\git\\fund-tracker');
  assert.equal(h.rows.get('b').space_id, null);
});


test('changing a copied task cwd moves its transcript into the new project slug folder', async t => {
  const h = harness(t, {
    spaces: {
      one: [{ id: 'src-space', name: 'fund-tracker', primary_folder_path: 'D:////asus////tmp////git////fund-tracker', create_folder_path: 'C:////old////fund-tracker', updated_at: 10 }],
      two: [
        { id: 'tgt-fund', name: 'fund-tracker', primary_folder_path: 'D:////asus////tmp////git////fund-tracker', create_folder_path: 'D:////asus////tmp////git////fund-tracker', updated_at: 10 },
        { id: 'tgt-main', name: 'main-16cc280c', primary_folder_path: 'C:////old////fund-tracker', create_folder_path: 'C:////old////fund-tracker', updated_at: 20 },
      ],
    },
  });
  const oldSlug = path.join(h.root, 'projects', 'c-old-fund-tracker');
  const newSlug = path.join(h.root, 'projects', 'd-asus-tmp-git-fund-tracker');
  fs.mkdirSync(oldSlug, { recursive: true });
  fs.writeFileSync(path.join(oldSlug, 'b.jsonl'), 'hello');
  fs.mkdirSync(path.join(oldSlug, 'b'), { recursive: true });
  fs.writeFileSync(path.join(oldSlug, 'b', 'meta.txt'), 'x');
  await h.copy();
  assert.equal(fs.existsSync(path.join(newSlug, 'b.jsonl')), true);
  assert.equal(fs.existsSync(path.join(newSlug, 'b', 'meta.txt')), true);
  assert.equal(fs.existsSync(path.join(oldSlug, 'b.jsonl')), false);
});

test('identical copies stored under different project folders are not treated as a content fork', async t => {
  const h = harness(t, {
    spaces: {
      one: [{ id: 'src-space', name: 'fund-tracker', primary_folder_path: 'D://new//fund-tracker', create_folder_path: 'D://new//fund-tracker', updated_at: 10 }],
      two: [{ id: 'tgt-fund', name: 'fund-tracker', primary_folder_path: 'C://old//fund-tracker', create_folder_path: 'C://old//fund-tracker', updated_at: 10 }],
    },
  });
  h.rows.get('a').cwd = 'D://new//fund-tracker';
  fs.rmSync(path.join(h.root, 'projects'), { recursive: true, force: true });
  const writeAt = (slug, id) => {
    const dir = path.join(h.root, 'projects', slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, id + '.jsonl'), base.map(x => JSON.stringify(x)).join('\n') + '\n');
  };
  writeAt('d-new-fund-tracker', 'a');
  writeAt('c-old-fund-tracker', 'b');
  // Force the snapshot comparison path instead of the revision fast path.
  lib.setAutoCopyMapping(h.root, h.lineage, 'two', {
    targetId: 'b', fingerprintVersion: 2,
    sourceRevision: revision(h.rows.get('a')), targetRevision: revision(h.rows.get('b')),
  });
  const result = await h.copy();
  assert.equal(result.targetId, 'b', 'must reuse the existing target copy');
  assert.equal(h.rows.size, 2, 'must not allocate a branch copy for identical content');
  assert.equal(fs.existsSync(path.join(h.root, 'projects', 'c-old-fund-tracker', 'b.jsonl')), true);
});

test('a new copy writes its transcript into the target account project folder', async t => {
  const h = harness(t, {
    withoutTarget: true,
    spaces: {
      one: [{ id: 'src-space', name: 'fund-tracker', primary_folder_path: 'D://asus//tmp//git//fund-tracker', create_folder_path: 'D://asus//tmp//git//fund-tracker', updated_at: 10 }],
      two: [{ id: 'tgt-fund', name: 'fund-tracker', primary_folder_path: 'C://Users//asus//old//fund-tracker', create_folder_path: 'C://Users//asus//old//fund-tracker', updated_at: 10 }],
    },
  });
  h.rows.get('a').cwd = 'D://asus//tmp//git//fund-tracker';
  fs.rmSync(path.join(h.root, 'projects'), { recursive: true, force: true });
  const sourceDir = path.join(h.root, 'projects', 'd-asus-tmp-git-fund-tracker');
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, 'a.jsonl'), base.map(x => JSON.stringify(x)).join('\n') + '\n');
  const result = await h.copy();
  assert.equal(result.status, 'copied');
  const copied = h.rows.get(result.targetId);
  assert.equal(copied.cwd, 'C://Users//asus//old//fund-tracker');
  const targetFile = path.join(h.root, 'projects', 'c-Users-asus-old-fund-tracker', result.targetId + '.jsonl');
  assert.equal(fs.existsSync(targetFile), true, 'transcript must follow the target cwd folder');
  assert.equal(fs.existsSync(path.join(sourceDir, result.targetId + '.jsonl')), false);
});
