'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const boundary = require('../scripts/windows-process-boundary.js');

// 构造 WorkBuddy 5.12+ 的版本化安装布局：安装根目录只有激活/更新启动器壳，
// 真正承载 Electron 主进程的 *-app.exe 位于 versions/<ver>/ 之下。
function createVersionedInstall(versions) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-versioned-'));
  fs.mkdirSync(path.join(root, 'versions'));
  for (const version of versions) {
    const dir = path.join(root, 'versions', version);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'WorkBuddy-app.exe'), '');
  }
  const launcher = path.join(root, 'WorkBuddy.exe');
  fs.writeFileSync(launcher, '');
  return { root, launcher };
}

test('versionedWorkBuddyBinary resolves the launcher shell to the newest versioned main process', () => {
  const { root, launcher } = createVersionedInstall(['5.11.3', '5.12.1', '5.12.10']);
  const resolved = boundary.versionedWorkBuddyBinary(launcher);
  assert.equal(resolved, path.join(root, 'versions', '5.12.10', 'WorkBuddy-app.exe'));
});

test('versionedWorkBuddyBinary keeps an already versioned binary and ignores legacy layouts', () => {
  const { root, launcher } = createVersionedInstall(['5.12.1']);
  const versioned = path.join(root, 'versions', '5.12.1', 'WorkBuddy-app.exe');
  assert.equal(boundary.versionedWorkBuddyBinary(versioned), versioned);

  // 旧布局（安装根目录即 Electron 主程序）应返回 null，调用方继续沿用原路径。
  const legacyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-legacy-'));
  const legacy = path.join(legacyRoot, 'WorkBuddy.exe');
  fs.writeFileSync(legacy, '');
  assert.equal(boundary.versionedWorkBuddyBinary(legacy), null);
  assert.equal(boundary.versionedWorkBuddyBinary(''), null);
});

test('sameWindowsInstall treats the install root and its versions directory as one installation', () => {
  const left = 'D:\\Program Files\\WorkBuddy\\WorkBuddy.exe';
  const versioned = 'D:\\Program Files\\WorkBuddy\\versions\\5.12.1\\WorkBuddy-app.exe';
  assert.equal(boundary.sameWindowsInstall(left, versioned), true);
  assert.equal(boundary.sameWindowsInstall(versioned, left), true);
  // 旧布局：同目录仍算一套安装。
  assert.equal(boundary.sameWindowsInstall(left, 'D:\\Program Files\\WorkBuddy\\WorkBuddyAI.exe'), true);
  // 不同安装盘/目录必须判为不同安装，避免误删其他安装的登录态。
  assert.equal(boundary.sameWindowsInstall(left, 'C:\\Program Files\\WorkBuddy\\versions\\5.12.1\\WorkBuddy-app.exe'), false);
  assert.equal(boundary.sameWindowsInstall(left, ''), false);
});

test('process filtering accepts the versioned main process image and verifies it by directory', () => {
  const { root } = createVersionedInstall(['5.12.1']);
  const expected = path.join(root, 'versions', '5.12.1', 'WorkBuddy-app.exe');
  const processes = [
    { ProcessId: 100, Name: 'WorkBuddy-app.exe', ExecutablePath: expected },
    // 其他安装目录下的同名进程必须被排除。
    { ProcessId: 200, Name: 'WorkBuddy-app.exe', ExecutablePath: 'C:\\Other\\versions\\5.12.1\\WorkBuddy-app.exe' },
  ];
  const verified = boundary.filterVerifiedWindowsProcesses(expected, processes, fs.realpathSync.native);
  assert.deepEqual(verified.map((process) => process.ProcessId), [100]);
});
