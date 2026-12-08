import { applySequenceCommandDetailed, nextRevision, type SequenceCommand } from './commands';
import { SequenceError } from './errors';
import type { SequenceDocument } from './model';
import { canonicalSequence, sequenceContentBytes } from './validate';

export interface EditRequest {
  sessionId: string;
  expectedRevision: number;
  /** Stable across transport retries. A new edit must use a new ID. */
  executionId: string;
  command: SequenceCommand | { type: 'undo' } | { type: 'redo' };
}
export interface EditReceipt {
  executionId: string;
  appliedRevision: number;
  changed: boolean;
  replayed: boolean;
  document: SequenceDocument;
}

/** 履歴の一覧。entries は古い順の操作の種類、cursor は適用済みの件数（0 なら最初の状態）。 */
export interface SequenceHistory { entries: string[]; cursor: number }
function historyKinds(command: EditRequest['command']): string[] {
  if (command.type === 'batch') return command.commands.flatMap(historyKinds);
  if (command.type === 'update-clip-attributes' && command.intent) return [`${command.type}:${command.intent}`];
  return [command.type];
}

/** 画面で日本語の名前に直すための種類。batch では実際の編集の種類を出現順に並べる。 */
function commandKind(command: EditRequest['command']): string {
  const kinds = historyKinds(command);
  if (command.type !== 'batch') return kinds[0]!;
  return kinds.length ? `batch:${[...new Set(kinds)].join(',')}` : 'batch';
}

/** A session owns immutable snapshots. Saving is independent of the undo cursor. */
export class SequenceSession {
  private current: SequenceDocument;
  private undoStack: SequenceDocument[] = [];
  private redoStack: SequenceDocument[] = [];
  /** 各取り消し点（undoStack[i]）から次の状態へ進めた命令の種類。undoStack と同じ長さ・同じ順。保存の形には入らない。 */
  private undoKinds: string[] = [];
  /** redoStack と同じ長さ・同じ順（末尾が次にやり直す操作）。 */
  private redoKinds: string[] = [];
  private executions = new Map<string, { request: string; revision: number; changed: boolean }>();
  /** 文書ごとの内容バイト（revision を除く正規化 JSON）。適用のたびに入力側を正規化し直さないために覚える（第2弾）。 */
  private contents = new WeakMap<SequenceDocument, string>();
  /** 直前の replace の前の状態（保存に失敗した時の取り下げ用）。次の編集で消える。 */
  private replaced?: { revision: number; previous: SequenceDocument; redoStack: SequenceDocument[]; redoKinds: string[];
    /** 履歴が満杯で replace が押し出した一番古い取り消し点。取り下げる時に先頭へ戻す。 */
    evicted?: { document: SequenceDocument; kind: string | undefined } };

  constructor(readonly id: string, document: SequenceDocument, private readonly historyLimit = 100) {
    if (!id || !Number.isSafeInteger(historyLimit) || historyLimit < 1) throw new Error('Invalid sequence session');
    this.current = canonicalSequence(document);
  }
  get document(): SequenceDocument { return structuredClone(this.current); }
  get revision(): number { return this.current.revision; }
  /** 保存形式の版だけを、文書を複製せずに返す。 */
  get schemaVersion(): SequenceDocument['schemaVersion'] { return this.current.schemaVersion; }
  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  /** 操作の種類の一覧（古い順）と、いまどこまで適用済みか（適用済みの件数）。メモリ上だけの情報で、保存はしない。 */
  get history(): SequenceHistory {
    return { entries: [...this.undoKinds, ...[...this.redoKinds].reverse()], cursor: this.undoKinds.length };
  }
  /** Preview the destination without moving the cursor. A grouped undo saves this snapshot first. */
  previewUndo(count:number):SequenceDocument {
    const target=Number.isSafeInteger(count) && count>0 ? this.undoStack.at(-count) : undefined;
    if(!target)throw new SequenceError('REVISION_CONFLICT','この作業の取り消し履歴が残っていません');
    return {...structuredClone(target),revision:nextRevision(this.revision+count-1)};
  }
  /** 現在の文書の内容バイト（revision を除く正規化 JSON）。未算出なら 1 回だけ算出して覚える（応答の内容ハッシュ用。第3弾）。 */
  currentContent(): string {
    let content = this.contents.get(this.current);
    if (content === undefined) { content = sequenceContentBytes(this.current); this.contents.set(this.current, content); }
    return content;
  }

  execute(request: EditRequest): EditReceipt {
    if (request.sessionId !== this.id || !request.executionId) {
      throw new SequenceError('REVISION_CONFLICT', '別の編集セッションへの操作です');
    }
    const key = stableRequest(request);
    const previous = this.executions.get(request.executionId);
    if (previous) {
      if (previous.request !== key) throw new SequenceError('REVISION_CONFLICT', '同じ実行IDに異なる編集内容があります');
      return this.receipt(request.executionId, previous.revision, previous.changed, true);
    }
    if (request.expectedRevision !== this.current.revision) {
      throw new SequenceError('REVISION_CONFLICT', '編集内容が更新されています。現在の内容を確認してください');
    }
    let next: SequenceDocument;
    if (request.command.type === 'undo' || request.command.type === 'redo') {
      const source = request.command.type === 'undo' ? this.undoStack : this.redoStack;
      const destination = request.command.type === 'undo' ? this.redoStack : this.undoStack;
      const kindSource = request.command.type === 'undo' ? this.undoKinds : this.redoKinds;
      const kindDestination = request.command.type === 'undo' ? this.redoKinds : this.undoKinds;
      const snapshot = source.at(-1);
      if (snapshot) {
        // 履歴の文書は検証済みで、外へは必ず複製して渡す。版だけ付け替えれば足り、parse∘serialize（実案件 3 MB で 95 ms）は要らない。
        next = { ...snapshot, revision: nextRevision(this.current.revision) };
        const known = this.contents.get(snapshot); if (known !== undefined) this.contents.set(next, known);
        source.pop(); destination.push(this.current);
        const kind = kindSource.pop(); if (kind !== undefined) kindDestination.push(kind);
      } else next = this.current;
    } else {
      const applied = applySequenceCommandDetailed(this.current, request.command, this.contents.get(this.current));
      next = applied.document; this.contents.set(next, applied.content);
      if (next !== this.current) {
        this.undoStack.push(this.current); this.undoKinds.push(commandKind(request.command));
        if (this.undoStack.length > this.historyLimit) { this.undoStack.shift(); this.undoKinds.shift(); }
        this.redoStack = []; this.redoKinds = [];
      }
    }
    const changed = next !== this.current;
    if (changed) this.replaced = undefined;
    this.current = next;
    this.executions.set(request.executionId, { request: key, revision: next.revision, changed });
    return this.receipt(request.executionId, next.revision, changed, false);
  }
  /**
   * 文書を丸ごと別の中身にする（版の履歴の「この版に戻す」）。普通の編集と同じく取り消しの 1 段になり、版を 1 つ進め、やり直しの履歴を捨てる。
   * 戻す先は検証してから入れる（不正なら投げて状態を変えない）。
   */
  replace(document: SequenceDocument, kind = 'restore-version'): void {
    const next = canonicalSequence({ ...document, revision: nextRevision(this.current.revision) });
    const replaced: NonNullable<SequenceSession['replaced']> = { revision: next.revision, previous: this.current, redoStack: this.redoStack, redoKinds: this.redoKinds };
    this.undoStack.push(this.current); this.undoKinds.push(kind);
    if (this.undoStack.length > this.historyLimit) {
      // 保存が確かめられるまでは押し出した取り消し点を捨てない（保存に失敗して取り下げたら元の履歴に戻す）。
      const document = this.undoStack.shift()!;
      replaced.evicted = { document, kind: this.undoKinds.shift() };
    }
    this.replaced = replaced;
    this.redoStack = []; this.redoKinds = [];
    this.current = next;
  }
  /**
   * 直前の replace を取り下げる（戻した結果の保存に失敗した時）。replace の後に編集が入っていたら何もしない（その編集を捨てない）。
   * 取り下げも版を 1 つ進める（画面が見た版を巻き戻さない）。取り下げたら true。
   */
  rollbackReplace(expectedRevision: number): boolean {
    const replaced = this.replaced;
    if (!replaced || replaced.revision !== expectedRevision || this.current.revision !== expectedRevision) return false;
    this.replaced = undefined;
    if (this.undoStack.at(-1) === replaced.previous) {
      this.undoStack.pop(); this.undoKinds.pop();
      if (replaced.evicted) {
        this.undoStack.unshift(replaced.evicted.document);
        if (replaced.evicted.kind !== undefined) this.undoKinds.unshift(replaced.evicted.kind);
      }
    }
    this.redoStack = replaced.redoStack; this.redoKinds = replaced.redoKinds;
    const next = { ...replaced.previous, revision: nextRevision(this.current.revision) };
    const known = this.contents.get(replaced.previous); if (known !== undefined) this.contents.set(next, known);
    this.current = next;
    return true;
  }
  /** 受領の document は読まれた時だけ複製する。service は応答用に state() で別途複製するので、ここで毎回複製すると 1 コマンドで 2 回になる（実案件 3 MB で約 12 ms）。
   *  複製の元は受領時点の文書に固定する（後続の編集や Undo で受領の中身が変わってはならない。Codex レビュー 2026-10-17）。 */
  private receipt(executionId: string, appliedRevision: number, changed: boolean, replayed: boolean): EditReceipt {
    const snapshot = this.current;
    const receipt = { executionId, appliedRevision, changed, replayed } as EditReceipt;
    Object.defineProperty(receipt, 'document', { enumerable: true, configurable: true, get: () => structuredClone(snapshot) });
    return receipt;
  }
}

function stableRequest(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableRequest).join(',') + ']';
  const object = value as Record<string, unknown>;
  return '{' + Object.keys(object).filter(key => object[key] !== undefined).sort()
    .map(key => JSON.stringify(key) + ':' + stableRequest(object[key])).join(',') + '}';
}
