import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { applySequenceCommandDetailed, type AppliedSequenceCommand, type SequenceCommand } from '../../core/sequence/commands';
import type { SequenceDocument } from '../../core/sequence/model';
import { sequenceContentBytes } from '../../core/sequence/validate';

/** 文書ごとの内容バイト（revision を除く正規化 JSON）。手元で適用した結果のものを覚え、次の命令で入力側の正規化を省く（サーバーの session と同じ工夫）。 */
const contents = new WeakMap<SequenceDocument, string>();
/** 直近に画面が持った文書（手元適用の入力と結果）と内容ハッシュ。元に戻す／やり直しの応答が文書を省いた時、一致するものを採用する（第5弾）。 */
const RECENT_LIMIT = 24;
const recent: { document: SequenceDocument; hash: Promise<string> }[] = [];

export interface LocalApplication { document: SequenceDocument; /** サーバーの contentHash と同じ式（内容バイトの SHA-256 の 16 進）。 */ contentHash: Promise<string> }

function remember(document: SequenceDocument, content: string): Promise<string> {
  contents.set(document, content);
  const hash = digest(content);
  recent.push({ document, hash });
  if (recent.length > RECENT_LIMIT) recent.shift();
  return hash;
}

/**
 * サーバーと同じ純粋なレデューサーを手元で適用する（第3弾）。送信と並行して呼び、応答の contentHash と一致すれば
 * 応答の文書を受け取らずに済む（受信・解析・複製を省き、触っていないクリップは同じオブジェクトのまま残る）。
 * 適用できない命令（手元で例外）なら null。その時は呼び手が全文を取り直す。
 */
export function applyLocally(document: SequenceDocument, command: SequenceCommand, checked?: { applied: AppliedSequenceCommand | null }): LocalApplication | null {
  // 送る前の依存の確かめで当てた結果があれば使い回す（同じ文書へ同じ命令を当て直さない）。
  if (checked && !checked.applied) return null;
  try {
    // 入力の内容バイト。サーバーから全文で届いた文書は未算出なのでここで 1 回だけ作る（レデューサーに渡して二度計算しない）。
    let known = contents.get(document);
    if (known === undefined) { known = sequenceContentBytes(document); remember(document, known); }
    const applied = checked?.applied ?? applySequenceCommandDetailed(document, command, known);
    const contentHash = applied.document === document ? digest(known) : remember(applied.document, applied.content);
    return { document: applied.document, contentHash };
  } catch { return null; }
}

/** 内容ハッシュが一致する直近の文書（新しいものから探す）。無ければ null。 */
export async function rememberedDocument(contentHash: string): Promise<SequenceDocument | null> {
  for (let index = recent.length - 1; index >= 0; index--) {
    const entry = recent[index]!;
    if (await entry.hash === contentHash) return entry.document;
  }
  return null;
}

/** 覚えている文書に別の版番号を付けた写し（元に戻すは同じ内容に新しい版を与える）。中身の参照はそのまま共有し、新しい写しも覚える。 */
export function withRevision(document: SequenceDocument, revision: number): SequenceDocument {
  if (document.revision === revision) return document;
  const next = { ...document, revision };
  const content = contents.get(document);
  if (content !== undefined) remember(next, content);
  return next;
}

/** 試験用: 覚えている文書を忘れる。 */
export function forgetRemembered(): void { recent.length = 0; }

async function digest(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const subtle = globalThis.crypto?.subtle;
  // 使えれば OS の実装（主スレッドを塞がない）。無ければ同梱の実装（書き出しの指紋と同じ）。
  if (subtle) return bytesToHex(new Uint8Array(await subtle.digest('SHA-256', bytes)));
  return bytesToHex(sha256(bytes));
}
