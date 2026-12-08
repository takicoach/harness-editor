import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CRASH_CASES, runCrashSeed} from './paid-plugin-crash-fixture.mjs';
import {ARCHIVE_CASES, repo, runArchiveSeed} from './paid-plugin-fuzz-fixture.mjs';
import {loadPaidPluginCore} from './paid-plugin-runtime.mjs';

const core = loadPaidPluginCore(repo);

test('署名済みの小さな ZIP を種ごとに2回読み、結果と保存庫を照合する', {timeout: 8000}, async () => {
  for (let seed = 0; seed < ARCHIVE_CASES.length; seed++) {
    const start = performance.now();
    await runArchiveSeed(await core, seed);
    assert.ok(performance.now() - start < 2000, 'variant ' + ARCHIVE_CASES[seed]);
    assert.ok(process.resourceUsage().maxRSS * 1024 < 200_000_000, 'ZIP test peak RSS');
  }
});

for (const [seed, [operation, checkpoint]] of CRASH_CASES.entries()) {
  test(`パックの ${operation}/${checkpoint} の後に保存庫と選択を確かめる`, {
    timeout: 6500, skip: !process.getuid && operation !== 'concurrent' && '保存庫の所有者を確認できる環境で実行する',
  }, async () => {
    await runCrashSeed(await core, seed);
  });
}

test('中断試験は実際に止めたプロセスのピーク RSS を返す', {skip: !process.getuid}, async () => {
  const result = await runCrashSeed(await core, 2);
  assert.ok(Number.isSafeInteger(result.peakBytes) && result.peakBytes > 0);
});
