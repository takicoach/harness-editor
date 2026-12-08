import { describe, expect, it } from 'vitest';
import { classify, descendants, parsePs, readDisk, readResources, summarize } from './resourceUsage';

const PS = [
  '    1     0   0.5  19504 /sbin/launchd',
  '  500     1  12.0 204800 /usr/local/bin/node',
  '  501   500   3.0  51200 /opt/harness/.local/bin/claude',
  '  502   500  40.5 102400 /opt/harness/tools/chrome-for-testing/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '  503   502   1.5  10240 /opt/harness/tools/chrome-for-testing/Google Chrome for Testing Helper (Renderer)',
  '  504   500  80.0  40960 /opt/harness/Harness/tools/ffmpeg',
  '  505   500   0.0   2048 /bin/zsh',
  '  600     1  99.0 999999 /Applications/Other.app/Contents/MacOS/Other',
  'garbage line',
].join('\n');

describe('プロセスの読み方', () => {
  it('空白の入ったコマンドも 1 行として読む', () => {
    const rows = parsePs(PS);
    expect(rows).toHaveLength(8);
    expect(rows[3]).toMatchObject({ pid: 502, ppid: 500, cpu: 40.5, rssKb: 102400 });
    expect(rows[3]?.command).toContain('Google Chrome for Testing.app');
  });

  it('自分と子孫だけを選ぶ（関係ないアプリは数えない）', () => {
    expect(descendants(parsePs(PS), 500).map(row => row.pid)).toEqual([500, 501, 502, 504, 505, 503]);
  });

  it('種類に分ける', () => {
    const rows = parsePs(PS);
    const kind = (pid: number) => classify(rows.find(row => row.pid === pid)!, 500);
    expect([500, 501, 502, 503, 504, 505].map(kind)).toEqual(['server', 'ai', 'browser', 'browser', 'ffmpeg', 'other']);
  });

  it('種類ごとに CPU とメモリを束ね、決まった順に並べる', () => {
    const { groups, total } = summarize(parsePs(PS), 500);
    expect(groups.map(group => [group.kind, group.count, group.cpuPercent, group.memoryBytes])).toEqual([
      ['server', 1, 12, 204800 * 1024],
      ['ai', 1, 3, 51200 * 1024],
      ['browser', 2, 42, (102400 + 10240) * 1024],
      ['ffmpeg', 1, 80, 40960 * 1024],
      ['other', 1, 0, 2048 * 1024],
    ]);
    expect(total).toEqual({ cpuPercent: 137, memoryBytes: (204800 + 51200 + 102400 + 10240 + 40960 + 2048) * 1024 });
  });
});

describe('readResources', () => {
  const now = () => new Date('2026-11-28T00:00:00Z');
  const diskOf = async () => ({ freeBytes: 10, totalBytes: 100 });

  it('ps と空き容量をまとめて返す', async () => {
    const snapshot = await readResources('/projects', { platform: 'darwin', pid: 500, listProcesses: async () => PS, diskOf, now });
    expect(snapshot).toMatchObject({ supported: true, disk: { freeBytes: 10, totalBytes: 100 }, takenAt: '2026-11-28T00:00:00.000Z' });
    expect(snapshot.groups).toHaveLength(5);
  });

  it('Windows と ps が使えない時は、空き容量だけを返す', async () => {
    expect(await readResources('/p', { platform: 'win32', diskOf, now })).toMatchObject({ supported: false, groups: [], disk: { freeBytes: 10 } });
    expect(await readResources('/p', { platform: 'darwin', listProcesses: async () => { throw new Error('no ps'); }, diskOf, now })).toMatchObject({ supported: false, groups: [] });
  });

  it('実物の ps で自分自身が見つかる', async () => {
    if (process.platform === 'win32') return;
    const snapshot = await readResources(process.cwd());
    expect(snapshot.supported).toBe(true);
    expect(snapshot.groups[0]?.kind).toBe('server');
    expect(snapshot.disk?.totalBytes).toBeGreaterThan(0);
  });
});

describe('空き容量の見張り（応答しない外付けでサーバーを止めない）', () => {
  it('statfs が戻らなければ上限で disk: null を返し、止まっている間は次の問い合わせを積まない', async () => {
    let calls = 0;
    const stuck = () => { calls += 1; return new Promise<never>(() => undefined); };
    const started = Date.now();
    expect(await readDisk('/Volumes/Gone/projects', { statfs: stuck, limitMs: 50 })).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await readDisk('/Volumes/Gone/projects', { statfs: stuck, limitMs: 50 })).toBeNull();
    expect(await readDisk('/Volumes/Gone/other', { statfs: stuck, limitMs: 50 })).toBeNull();
    expect(calls).toBe(1);
  });

  it('戻れば空き容量を返す', async () => {
    expect(await readDisk('/tmp', { statfs: async () => ({ bavail: 10, bsize: 2, blocks: 50 }), limitMs: 1000 })).toEqual({ freeBytes: 20, totalBytes: 100 });
  });
});
