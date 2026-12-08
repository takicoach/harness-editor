// src/server/spawnShell.ts — npm/npx 等の子プロセス spawn 共通ヘルパ。
// Windows の npm/npx は .cmd のため shell 経由でないと起動できない
// （Node の CVE-2024-27980 対応で .cmd の直接 spawn は EINVAL になる）ロジックを
// AIツール導入の toolInstallJob で使用する共通処理（native 新規作成は使用しない）。
import { spawn as nodeSpawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { EventEmitter } from 'node:events';

/** テスト容易性のため最小 subset に絞ったプロセスインターフェース。 */
export interface FakeProcess extends EventEmitter {
  stdout: Readable;
  stderr: Readable;
  kill(signal: NodeJS.Signals | number): boolean;
  pid?: number;
  unref?: () => void;
}

export interface SpawnCommandOptions {
  /** 実行するコマンド（npm / npx 等）。 */
  command: string;
  /** コマンドに渡す引数配列。 */
  args: string[];
  cwd?: string;
}

/**
 * cmd.exe（shell:true）向けの引数 quote。空白だけでなく cmd の予約文字
 * （& | < > ( ) ^ % ! , ; =）を含む引数も quote しないと、`R&D` や `swing(2026)` の
 * ようなフォルダ名で render コマンドが壊れる（別コマンド連結・文法エラー・変数展開）。
 * 残余リスク: %VAR% は cmd の quote 内でも展開されうる（該当パスは実運用では稀）。
 */
export function quoteForCmdShell(args: string[]): string[] {
  return args.map(quoteOneForCmdShell);
}

/** 1 つ分の quote。実行ファイルのパス（空白入りの絶対パス）にも使う。 */
export function quoteOneForCmdShell(value: string): string {
  return /[\s&|<>()^%!,;=]/.test(value) ? `"${value}"` : value;
}

/** spawnCommand が node の spawn へ渡す中身。OS ごとの違いをここに集め、Windows の形を他の OS でも試験できるようにする。 */
export interface SpawnPlan { file: string; args: string[]; shell: boolean; detached: boolean }

/**
 * Windows は shell:true + quote、POSIX はプロセスグループ kill（killGroup）用に detach。
 * Windows ではコマンド自体も quote する: 管理フォルダの道具（…\Jane Doe\…\codex.cmd のような絶対パス）を
 * 起動する時、quote が無いと cmd.exe が最初の空白でパスを切り、入れた道具の起動の確かめが必ず落ちる。
 * npm.cmd のような素の名前は quote されない（今までと同じ）。
 */
export function spawnPlan(command: string, args: string[], platform: NodeJS.Platform = process.platform): SpawnPlan {
  if (platform !== 'win32') return { file: command, args, shell: false, detached: true };
  return { file: quoteOneForCmdShell(command), args: quoteForCmdShell(args), shell: true, detached: false };
}

/** npm/npx・AI の道具などのコマンドを spawn する。 */
export function spawnCommand({ command, args, cwd }: SpawnCommandOptions): FakeProcess {
  const plan = spawnPlan(command, args);
  return nodeSpawn(plan.file, plan.args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: plan.detached,
    shell: plan.shell,
    windowsHide: true,
  }) as unknown as FakeProcess;
}
