// 画面を開いていない案件へ、サーバーが担当として入れる（計画 multi-project-ai の M2・設計 3.2）。
// 実物の SequenceService と一時フォルダの案件を使い、保存された文書・版・取り消しの履歴・実行の記録まで照合する。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SequenceService } from './sequence/service';
import { SequenceStore } from './sequence/store';
import { EditorAgentService } from './editorAgentService';
import { EditorOperationStore } from './editorOperationStore';
import { createNativeEditorAgentAdapter } from './nativeEditorAgentAdapter';
import { createEditorServerExecutor, SERVER_EXECUTOR_SESSION_ID } from './editorServerExecutor';
import { sequenceEditorRevision, sequenceEditorTargets } from '../core/sequence/editorCommands';
import { editorChangeSetSchema } from '../shared/editorCommands';
import { editorBoardOperation } from '../shared/editorBoard';
import type { SequenceDocument } from '../core/sequence/model';
import { rational as r } from '../core/sequence/time';

const folders: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const documentOf = (id: string): SequenceDocument => ({ schemaVersion: 2, id, name: 'AI編集', revision: 0, fps: r(30), resolution: { width: 320, height: 180 }, sequenceEndFrame: 120, background: '#000',
  assets: [], tracks: [{ id: 'text', name: '字幕', kind: 'visual', enabled: true }], clips: [{ id: 'caption', name: '字幕', trackId: 'text', startFrame: 0, durationFrames: 120,
    clock: { offset: r(0), rate: r(1), duration: r(120) }, content: { kind: 'telop', data: { text: '元の字幕' } } }], transcripts: [], transitions: [], ducking: { enabled: false, strength: 'mid' } });

function fixture(options: { preview?: Parameters<typeof createEditorServerExecutor>[3]; document?:SequenceDocument } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'server-executor-')); folders.push(root);
  const project = (id: string) => { const directory = join(root, id); mkdirSync(directory); const store = new SequenceStore(directory);
    store.save({ document: options.document ?? documentOf('document'), executionId: 'initial', expectedSavedRevision: null }); return { directory, store }; };
  const a = project('case'); project('other');
  mkdirSync(join(root, 'legacy'));
  const sessions = new SequenceService(), native = createNativeEditorAgentAdapter(root, sessions);
  const file = join(root, 'operations.json');
  const operations = new EditorOperationStore(file, 'server-a');
  const executor = createEditorServerExecutor(root, sessions, native, options.preview);
  const service = new EditorAgentService(operations, id => { if (!['case', 'other', 'legacy'].includes(id)) throw new Error('PROJECT_NOT_FOUND: 案件が見つかりません'); },
    Date.now, 15000, undefined, undefined, native, undefined, executor);
  const credentials = { sessionId: 'browser', sessionKey: 'secret'.repeat(8) };
  let heartbeatSequence = 0;
  /** 案件 case の編集画面を開いた（画面が担当になる）。 */
  const openScreen = () => { const state = sessions.open(a.directory); return service.heartbeat({ ...credentials, sequence: ++heartbeatSequence, snapshot: { status: 'ready', projectId: 'case', documentFormat: 'sequence-v2',
    revision: sequenceEditorRevision(state.sessionId, state.document.revision), dirty: state.dirty, saving: false, humanBusy: false,
    ...(!state.dirty ? { scriptEditingHash: state.savedContentHash } : {}), elements: sequenceEditorTargets(state.document) } }); };
  const revision = () => { const state = sessions.open(a.directory); return sequenceEditorRevision(state.sessionId, state.document.revision); };
  const request = (commands: unknown[] = [{ type: 'ripple-delete', startFrame: 30, endFrame: 60 }], operationId = 'cut-one', baseRevision = revision(), projectId = 'case') =>
    editorChangeSetSchema.parse({ schemaVersion: 1, projectId, operationId, baseRevision, changes: [], sequence: { documentId: 'document', commands } });
  /** 断った後に変わっていてはいけない物（保存された文書・版・メモリの文書・取り消しの履歴・未保存・実行の記録）。 */
  const observe = () => { const saved = a.store.load()!; const state = sessions.open(a.directory);
    return { savedRevision: saved.savedRevision, savedHash: saved.contentHash, revision: state.document.revision, document: JSON.stringify(state.document),
      canUndo: state.canUndo, canRedo: state.canRedo, dirty: state.dirty, operations: JSON.stringify(operations.list()) }; };
  return { root, a, sessions, operations, file, service, credentials, openScreen, revision, request, observe };
}

describe('担当の決め方（1 か所）', () => {
  it('画面の無い案件はサーバー、開いている（期限の内の）画面がある案件は画面。どちらも無ければ断る', () => {
    const f = fixture();
    expect(f.service.resolveTarget({ project: 'case' })).toEqual({ owner: 'server', projectId: 'case' });
    f.openScreen();
    expect(f.service.resolveTarget({ project: 'case' })).toEqual({ owner: 'screen', projectId: 'case', sessionId: 'browser' });
    expect(f.service.resolveTarget({ project: 'other' })).toEqual({ owner: 'server', projectId: 'other' });
    expect(() => f.service.resolveTarget({})).toThrow(/^TARGET_REQUIRED: /);
  });
  it('--project と --sessionId（画面の案件）と本文の projectId が食い違えば断る', () => {
    const f = fixture();
    f.openScreen();
    expect(() => f.service.resolveTarget({ project: 'other', sessionId: 'browser' })).toThrow(/^TARGET_MISMATCH: /);
    expect(() => f.service.resolveTarget({ project: 'case' }, 'other')).toThrow(/^TARGET_MISMATCH: /);
    expect(() => f.service.resolveTarget({ project: 'case', sessionId: 'browser' }, 'other')).toThrow(/^TARGET_MISMATCH: /);
    expect(f.service.resolveTarget({ project: 'case', sessionId: 'browser' }, 'case')).toEqual({ owner: 'screen', projectId: 'case', sessionId: 'browser' });
  });
  it('サーバーの担当の値は、画面の ID として名乗れない（ぶつからない）', () => {
    const f = fixture();
    expect(() => f.service.heartbeat({ sessionId: SERVER_EXECUTOR_SESSION_ID, sessionKey: 'k'.repeat(32), sequence: 1, snapshot: { status: 'home', projectId: null } })).toThrow(/^SESSION_INVALID: /);
  });
});

describe('サーバーが担当の読み取り・検証', () => {
  it('画面なしで、保存済みの文書から読める（版は画面と同じ形）', () => {
    const f = fixture();
    const page = f.service.readTarget({ project: 'case' }) as Record<string, unknown>;
    expect(page).toMatchObject({ executor: 'server', projectId: 'case', status: 'ready', dirty: false, revision: f.revision(), total: 1 });
    const clips = f.service.readNativeTarget({ project: 'case' }, { section: 'clips' }) as { items: Array<{ id: string }>; revision: string };
    expect(clips.items.map(item => item.id)).toEqual(['caption']);
    expect(clips.revision).toBe(f.revision());
  });
  it('検証は文書も記録も変えない', () => {
    const f = fixture(), before = f.observe();
    const result = f.service.validateTarget({ project: 'case' }, f.request());
    expect(result).toMatchObject({ valid: true, executor: 'server', projectId: 'case', revision: f.revision() });
    expect(result.nativeEvidence?.beforeHash).not.toBe(result.nativeEvidence?.afterHash);
    expect(f.observe()).toEqual(before);
  });
});

describe('サーバーが担当の適用（1 続きの同期の処理）', () => {
  it('画面の無い案件に入り、保存され、版が進み、取り消しの履歴に入る。記録はサーバーの担当で saved', () => {
    const f = fixture(), changed = vi.fn();
    f.sessions.subscribe(f.a.directory, changed);
    const run = f.service.applyTarget({ project: 'case' }, f.request());
    expect(run).toMatchObject({ phase: 'saved', confirmed: { applied: true, saved: true }, sessionId: SERVER_EXECUTOR_SESSION_ID, result: { phase: 'saved', code: null } });
    const stored = f.operations.get(run.runId);
    expect(stored.claim?.sessionId).toBe(SERVER_EXECUTOR_SESSION_ID);
    expect(stored.nativeEvidence?.documentId).toBe('document');
    const saved = f.a.store.load()!;
    expect(saved.savedRevision).toBe(1);
    expect(saved.document.sequenceEndFrame).toBe(90);
    expect(saved.contentHash).toBe(stored.nativeEvidence?.afterHash);
    expect(changed).toHaveBeenCalled();
    // ホームの作業板に、そのまま出る形。
    expect(editorBoardOperation(stored)).toMatchObject({ phase: 'saved' });
    // 後で開いた画面（同じ編集の権威）から取り消し・やり直しができる。
    const state = f.sessions.open(f.a.directory);
    expect([state.dirty, state.canUndo]).toEqual([false, true]);
    const undone = f.sessions.execute(f.a.directory, { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: 'undo', command: { type: 'undo' } });
    expect(undone.document.sequenceEndFrame).toBe(120);
    const redone = f.sessions.execute(f.a.directory, { sessionId: state.sessionId, expectedRevision: undone.document.revision, executionId: 'redo', command: { type: 'redo' } });
    expect(redone.document.sequenceEndFrame).toBe(90);
  });
  it('同じ案件への 2 つの適用は順番になる。古い版の 2 つ目は文書を変えずに断り、新しい版なら入り、2 回取り消せる', () => {
    const f = fixture(), stale = f.revision();
    f.service.applyTarget({ project: 'case' }, f.request(undefined, 'first', stale));
    const before = f.observe();
    expect(() => f.service.applyTarget({ project: 'case' }, f.request([{ type: 'ripple-delete', startFrame: 0, endFrame: 10 }], 'second', stale))).toThrow(/^REVISION_CONFLICT: /);
    expect(f.observe()).toEqual(before);
    expect(f.service.applyTarget({ project: 'case' }, f.request([{ type: 'ripple-delete', startFrame: 0, endFrame: 10 }], 'second')).phase).toBe('saved');
    expect(f.a.store.load()!.document.sequenceEndFrame).toBe(80);
    let state = f.sessions.open(f.a.directory);
    for (const id of ['undo-1', 'undo-2']) state = f.sessions.execute(f.a.directory, { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: id, command: { type: 'undo' } });
    expect([state.document.sequenceEndFrame, state.canUndo]).toEqual([120, false]);
  });
  it('画面がある案件は、今までどおり画面へ渡す（サーバーは適用しない）', () => {
    const f = fixture();
    f.openScreen();
    const before = f.a.store.load()!.contentHash;
    const run = f.service.applyTarget({ project: 'case' }, f.request());
    expect(run).toMatchObject({ phase: 'running', sessionId: 'browser' });
    expect(f.a.store.load()!.contentHash).toBe(before);
    expect(f.sessions.open(f.a.directory).document.revision).toBe(0);
  });
});

describe('断る時は文書を一切変えない', () => {
  it('未保存の変更がある（画面は閉じている）', () => {
    const f = fixture(), state = f.sessions.open(f.a.directory);
    f.sessions.execute(f.a.directory, { sessionId: state.sessionId, expectedRevision: 0, executionId: 'human', command: { type: 'trim', clipId: 'caption', edge: 'end', frame: 90 } });
    const before = f.observe();
    expect(before.dirty).toBe(true);
    expect(() => f.service.applyTarget({ project: 'case' }, f.request())).toThrow(/^UNSAVED_CHANGES: /);
    expect(() => f.service.validateTarget({ project: 'case' }, f.request())).toThrow(/^UNSAVED_CHANGES: /);
    expect(f.observe()).toEqual(before);
  });
  it('古い形式の案件', () => {
    const f = fixture(), before = f.observe();
    expect(() => f.service.readTarget({ project: 'legacy' })).toThrow(/^NATIVE_EDITOR_REQUIRED: /);
    expect(() => f.service.applyTarget({ project: 'legacy' }, f.request(undefined, 'legacy-op', 'r', 'legacy'))).toThrow(/^NATIVE_EDITOR_REQUIRED: /);
    expect(f.observe()).toEqual(before);
  });
  it('保存で文書の形式が変わる（適用の前に、適用後の文書を純粋な関数で作って判定する）', () => {
    const f = fixture({ preview: doc => ({ ...doc, schemaVersion: 3 }) as SequenceDocument }), before = f.observe();
    expect(() => f.service.validateTarget({ project: 'case' }, f.request())).toThrow(/^FORMAT_CHANGE_NEEDS_EDITOR: /);
    expect(() => f.service.applyTarget({ project: 'case' }, f.request())).toThrow(/^FORMAT_CHANGE_NEEDS_EDITOR: /);
    expect(f.observe()).toEqual(before);
  });
  it('本文の案件の不一致・台本の編集', () => {
    const f = fixture(), before = f.observe();
    expect(() => f.service.applyTarget({ project: 'case' }, f.request(undefined, 'x', f.revision(), 'other'))).toThrow(/^TARGET_MISMATCH: /);
    const script = { ...f.request(), sequence: undefined, script: {} };
    expect(() => f.service.applyTarget({ project: 'case' }, script)).toThrow();
    expect(f.observe()).toEqual(before);
  });
});

describe('同じ operationId の再送（画面や版の検査より先に、記録と照合する）', () => {
  it('同じ中身は前の結果を返して適用し直さない。違う中身は断る', () => {
    const f = fixture(), input = f.request();
    const first = f.service.applyTarget({ project: 'case' }, input), after = f.observe();
    expect(f.service.applyTarget({ project: 'case' }, input)).toEqual(first);
    const changed = { ...input, sequence: { documentId: 'document', commands: [{ type: 'ripple-delete', startFrame: 0, endFrame: 10 }] } };
    expect(() => f.service.applyTarget({ project: 'case' }, changed)).toThrow(/^OPERATION_CONFLICT: /);
    expect(f.observe()).toEqual(after);
  });
  it('画面経由で受けた操作を、画面が閉じた後に直接送り直しても、前の記録を返す（違う中身は断る）', () => {
    const f = fixture(), input = f.request();
    f.openScreen();
    const viaScreen = f.service.applyTarget({ project: 'case' }, input);
    f.service.disconnect(f.credentials.sessionId, f.credentials.sessionKey);
    const before = f.observe();
    expect(f.service.applyTarget({ project: 'case' }, input)).toMatchObject({ runId: viaScreen.runId, phase: 'unknown' });
    expect(() => f.service.applyTarget({ project: 'case' }, { ...input, operationId: input.operationId, baseRevision: 'other' })).toThrow(/^OPERATION_CONFLICT: /);
    expect(f.observe()).toEqual(before);
  });
  it('直接入れた操作を、後で開いた画面経由（--sessionId）で送り直しても、前の記録を返す', () => {
    const f = fixture(), input = f.request();
    const direct = f.service.applyTarget({ project: 'case' }, input);
    f.openScreen();
    const before = f.observe();
    expect(f.service.applyTarget({ sessionId: 'browser' }, input)).toEqual(direct);
    expect(f.observe()).toEqual(before);
  });
});

describe('途中で止まった時の記録', () => {
  it('保存に失敗したら「適用済み・保存は未確認」（結果不明）として記録し、推測で適用し直さない', () => {
    const f = fixture();
    vi.spyOn(f.sessions, 'save').mockImplementation(() => { throw new Error('ドライブが応答しません'); });
    const run = f.service.applyTarget({ project: 'case' }, f.request());
    expect(run).toMatchObject({ phase: 'unknown', confirmed: { applied: true, saved: false }, result: { phase: 'applied', applied: true, saved: false },
      errorDetail: { recovery: { action: 'reconcile_result' } } });
    expect(f.a.store.load()!.savedRevision).toBe(0);
    expect(f.sessions.open(f.a.directory).dirty).toBe(true);
    // 次の適用は、結果を確かめるまで断る（文書は変えない）。
    vi.restoreAllMocks();
    const before = f.observe();
    expect(() => f.service.applyTarget({ project: 'case' }, f.request(undefined, 'next'))).toThrow(/^(UNSAVED_CHANGES|RECONCILIATION_REQUIRED): /);
    expect(f.observe()).toEqual(before);
  });
  it('サーバーを起動し直した後、サーバーの担当の途中の記録は結果不明になり、次の適用は文書を変えずに断る', () => {
    const f = fixture(), input = f.request();
    const queued = f.operations.enqueue(input, f.service.validateTarget({ project: 'case' }, input).nativeEvidence);
    f.operations.claim(queued.runId, SERVER_EXECUTOR_SESSION_ID);
    const restarted = new EditorOperationStore(f.file, 'server-b');
    restarted.recoverInterrupted();
    expect(restarted.get(queued.runId)).toMatchObject({ phase: 'unknown', claim: { sessionId: SERVER_EXECUTOR_SESSION_ID } });
    const before = f.observe();
    expect(() => f.service.applyTarget({ project: 'case' }, f.request(undefined, 'after-restart'))).toThrow(/^RECONCILIATION_REQUIRED: /);
    expect(f.observe()).toEqual(before);
  });
});

describe('AI の配置作業', () => {
  const target = {project:'case'};
  const stages = [{name:'字幕を配置しています',total:260},{name:'効果音を配置しています',total:20}];
  const start = (f:ReturnType<typeof fixture>) => f.service.declareWork('case','placements',stages);
  const batch = (f:ReturnType<typeof fixture>, index:number, trackId='text') => ({
    ...f.request(Array.from({length:20},(_,j)=>{
      const startFrame=120+(20*index+j)*2;
      return index<13 ? {type:'insert-caption',trackId,startFrame,durationFrames:2,text:String(index*20+j)}
        : {type:'insert-media',assetId:'se',kind:'audio',trackId:'audio',role:'effect',startFrame,durationFrames:2};
    }), 'place-'+index),
    work:{id:'placements',stage:stages[index<13?0:1]!.name},
  });
  it.each([false,true])('20件×14束の保存を一度ずつ数え、再接続しても読める（画面あり %s）', screen => {
    const document=documentOf('document');
    document.tracks.push({id:'audio',kind:'audio',name:'効果音',enabled:true});
    document.assets.push({id:'se',kind:'media',file:'public/se.wav',name:'効果音',fingerprint:'test-effect',
      streams:[{index:0,kind:'audio',codec:'pcm_s16le',sampleRate:48000,channels:2,duration:r(1)}]});
    const f=fixture({document}); start(f);
    for(let i=0;i<14;i++){
      if(screen) f.openScreen();
      const request=batch(f,i), run=f.service.applyTarget(target,request);
      if(screen){
        const delivery=f.openScreen().deliveries.find(item=>item.runId===run.runId)!;
        const state=f.sessions.open(f.a.directory);
        const applied=f.sessions.applyEditor(f.a.directory,'case',state.sessionId,delivery.request);
        const revision=f.revision(), token=delivery.claim!.token;
        f.service.acknowledge('browser',f.credentials.sessionKey,run.runId,token,{phase:'applied',revision,code:null,applied:true,saved:false});
        expect(f.service.workStatus('case')!.done).toBe(i*20);
        f.sessions.save(f.a.directory,{sessionId:state.sessionId,expectedRevision:applied.appliedRevision,expectedSavedRevision:state.savedRevision,executionId:'save-'+i});
        f.service.acknowledge('browser',f.credentials.sessionKey,run.runId,token,{phase:'saved',revision,code:null,applied:true,saved:true});
      }
      expect(f.service.applyTarget(target,request).phase).toBe('saved');
      expect(f.service.workStatus('case')!.done).toBe(20*(i+1));
    }
    const saved=f.a.store.load()!.document.clips;
    expect(saved).toHaveLength(281);
    expect(saved.filter(c=>c.content.kind==='audio'&&c.content.role==='effect')).toHaveLength(20);
    const reopened=new EditorOperationStore(f.file,'server-b');
    expect(reopened.workStatus('case')).toMatchObject({status:'complete',done:280,stages:[{done:260},{done:20}]});
    f.service.declareWork('case','next',[{name:'次の配置',total:1}]);
    expect(reopened.heartbeatState('case')).toMatchObject({works:[{id:'next'}],notice:{id:'placements',done:280}});
    expect(reopened.claimWorkNotice('case','placements','tab-1')).toBe(true);
    expect(f.operations.claimWorkNotice('case','placements','tab-2')).toBe(false);
    expect(reopened.claimWorkNotice('case','placements','tab-1')).toBe(true);
    expect(reopened.heartbeatState('case').notice).toBeUndefined();
  },30000);
  it('B の最初の束を待つ間に完了した A は、A を見ていた画面の次の応答にも残る',()=>{
    const f=fixture();
    f.service.declareWork('case','placements',[{...stages[0]!,total:20}]);
    f.service.declareWork('case','B',[{name:'次',total:1}]);
    const observed=f.operations.heartbeatState('case').works.map(w=>w.id);
    f.service.applyTarget(target,batch(f,0));
    expect(f.operations.heartbeatState('case',observed).works.map(w=>[w.id,w.status])).toEqual([['placements','complete'],['B','running']]);
    expect(f.operations.heartbeatState('case').works.map(w=>w.id)).toEqual(['B']);
  });
  it('通知IDを正規化し、空白だけのIDでは共有の記録を壊さない',()=>{
    const f=fixture();
    f.service.declareWork('case','placements',[{...stages[0]!,total:20}]);
    f.service.applyTarget(target,batch(f,0));
    expect(()=>f.operations.claimWorkNotice('case','placements',' \t ')).toThrow();
    expect(f.operations.heartbeatState('case').notice?.id).toBe('placements');
    expect(f.operations.claimWorkNotice('case','placements','  tab  ')).toBe(true);
    const reopened=new EditorOperationStore(f.file,'server-b');
    expect(reopened.claimWorkNotice('case','placements','tab')).toBe(true);
    expect(reopened.workStatus('case')?.status).toBe('complete');
  });
  it('表示されなかった完了通知を期限後に別の画面が引き継ぎ、表示済みは再配信しない',()=>{
    const f=fixture();
    f.service.declareWork('case','placements',[{...stages[0]!,total:20}]);
    f.service.applyTarget(target,batch(f,0));
    let now=Date.now();
    const store=new EditorOperationStore(f.file,'server-a',()=>now);
    expect(store.claimWorkNotice('case','placements','tab-1')).toBe(true);
    expect(store.heartbeatState('case').notice).toBeUndefined();
    expect(store.claimWorkNotice('case','placements','tab-2')).toBe(false);
    now+=20_000;
    const reopened=new EditorOperationStore(f.file,'server-b',()=>now);
    expect(reopened.heartbeatState('case').notice?.id).toBe('placements');
    expect(reopened.claimWorkNotice('case','placements','tab-2')).toBe(true);
    expect(store.confirmWorkNotice('case','placements','tab-1')).toBe(false);
    expect(reopened.confirmWorkNotice('case','placements','tab-2')).toBe(true);
    expect(reopened.confirmWorkNotice('case','placements','tab-2')).toBe(true);
    now+=20_000;
    expect(store.heartbeatState('case').notice).toBeUndefined();
    expect(store.claimWorkNotice('case','placements','tab-3')).toBe(false);
    expect(store.claimWorkNotice('case','placements','tab-2')).toBe(false);
  });
  it('再起動で未配信の束を引き継いでも、10分で停止した配置は再開しない',()=>{
    const f=fixture();start(f);
    const checked=f.service.validateTarget(target,batch(f,0));
    const queued=f.operations.enqueue(checked.request,checked.nativeEvidence);
    const restarted=new EditorOperationStore(f.file,'server-b',()=>queued.updatedAt+600_001);
    const stopped=restarted.workStatus('case');
    expect(stopped?.status).toBe('stopped');
    restarted.recoverInterrupted();
    expect(restarted.get(queued.runId)).toMatchObject({phase:'cancelled',updatedAt:queued.updatedAt,
      result:{phase:'cancelled',code:'CANCELLED_BEFORE_START',applied:false,saved:false}});
    expect(restarted.workStatus('case')).toEqual(stopped);
    const { work: _work, ...plain } = batch(f,1);
    const next=f.service.validateTarget(target,plain);
    expect(()=>restarted.enqueue(next.request,next.nativeEvidence)).not.toThrow();
  });
  it('再起動の時点でまだ10分経っていない作業の未配信の束は、引き継いで配れる',()=>{
    const f=fixture();start(f);
    const checked=f.service.validateTarget(target,batch(f,0));
    const queued=f.operations.enqueue(checked.request,checked.nativeEvidence);
    const restarted=new EditorOperationStore(f.file,'server-b',()=>queued.updatedAt+599_999);
    restarted.recoverInterrupted();
    expect(restarted.get(queued.runId)).toMatchObject({serverInstance:'server-b',phase:'queued',updatedAt:queued.updatedAt});
    expect(restarted.workStatus('case')?.status).toBe('running');
    // The batch then expires without another restart: the visible stop must not leave the project busy.
    const later=new EditorOperationStore(f.file,'server-b',()=>queued.updatedAt+600_001);
    const stopped=later.workStatus('case');
    expect(stopped?.status).toBe('stopped');
    const { work: _work, ...plain } = batch(f,1);
    const next=f.service.validateTarget(target,plain);
    expect(()=>later.enqueue(next.request,next.nativeEvidence)).not.toThrow();
    expect(later.get(queued.runId)).toMatchObject({phase:'cancelled',updatedAt:queued.updatedAt});
    expect(later.workStatus('case')).toEqual(stopped);
  });
  it('配置の途中で別の束がまだ動いている作業の待ちの束は、新しい編集の受付で片付けない',()=>{
    const f=fixture();start(f);
    const checked=f.service.validateTarget(target,batch(f,0));
    const queued=f.operations.enqueue(checked.request,checked.nativeEvidence);
    const { work: _work, ...plain } = batch(f,1);
    const next=f.service.validateTarget(target,plain);
    expect(()=>f.operations.enqueue(next.request,next.nativeEvidence)).toThrow('PROJECT_BUSY');
    expect(f.operations.get(queued.runId)?.phase).toBe('queued');
  });
  it.each(['表示を消す','まとめて外す'])('%s の後は、新規の通知請求も同じ受領者の再送も断る',action=>{
    for(const claimed of [false,true]){
      const f=fixture();
      f.service.declareWork('case','placements',[{...stages[0]!,total:20}]);
      f.service.applyTarget(target,batch(f,0));
      if(claimed)expect(f.operations.claimWorkNotice('case','placements','tab')).toBe(true);
      if(action==='表示を消す')f.operations.dismissWork('case','placements');
      else f.service.undoWork('case','placements');
      expect(f.operations.claimWorkNotice('case','placements','tab')).toBe(false);
    }
  });
  it('端末を閉じて束が途絶えると停止し、表示を消しても保存内容と照会は残る',()=>{
    const f=fixture();start(f);f.service.applyTarget(target,batch(f,0));
    const last=f.operations.list('case')[0]!.updatedAt;
    const active=new EditorOperationStore(f.file,'server-a',()=>last+599_999);
    expect(active.workStatus('case')?.status).toBe('running');
    expect(()=>active.dismissWork('case','placements')).toThrow('作業が終わってから');
    const idle=new EditorOperationStore(f.file,'server-a',()=>last+600_001);
    expect(idle.workStatus('case')).toMatchObject({done:20,status:'stopped',elapsedMs:last+600_000-f.operations.workStatus('case')!.startedAt});
    expect(idle.heartbeatState('case').works[0]?.status).toBe('stopped');
    idle.dismissWork('case','placements');
    expect(idle.heartbeatState('case').works).toEqual([]);
    expect(idle.workStatus('case','placements')?.done).toBe(20);
    expect(f.a.store.load()!.document.clips).toHaveLength(21);
  });
  it('予定を超す束は保存せず失敗を表示し、利用者が片付けられる',()=>{
    const f=fixture();f.service.declareWork('case','placements',[{...stages[0]!,total:19}]);
    expect(()=>f.service.applyTarget(target,batch(f,0))).toThrow();
    expect(f.service.workStatus('case')).toMatchObject({status:'failed',done:0});
    expect(f.service.workStatus('case')?.reason).toContain('予定19件を超える');
    f.operations.dismissWork('case','placements');
    expect(f.operations.heartbeatState('case').works).toHaveLength(0);
  });
  it.each(['連続','途中に別の編集','最後に別の編集','保存失敗','保存後に応答消失'])('まとめて外す前に全束を確かめ、途中まで戻さない（%s）',kind=>{
    const f=fixture();f.service.declareWork('case','placements',[{...stages[0]!,total:40}]);
    const other=()=>f.service.applyTarget(target,f.request([{type:'set-caption-text',clipId:'caption',text:'人の追記'}],'other'));
    f.service.applyTarget(target,batch(f,0));if(kind==='途中に別の編集')other();
    f.service.applyTarget(target,batch(f,1));if(kind==='最後に別の編集')other();
    const before=f.observe();
    if(kind==='連続'||kind==='保存後に応答消失'){
      if(kind==='保存後に応答消失'){
        const save=SequenceStore.prototype.save;
        vi.spyOn(SequenceStore.prototype,'save').mockImplementationOnce(function(this:SequenceStore,input){
          save.call(this,input);throw new Error('ack lost');
        });
      }
      f.service.undoWork('case','placements');
      const saved=f.a.store.load()!;
      expect(saved.document.clips).toHaveLength(1);expect(saved.savedRevision).toBe(before.savedRevision+2);
      expect(f.sessions.open(f.a.directory)).toMatchObject({dirty:false,canRedo:true,canUndo:false});
      f.service.undoWork('case','placements');
      expect(f.a.store.load()!.savedRevision).toBe(saved.savedRevision);
    }else{
      if(kind==='保存失敗')vi.spyOn(SequenceStore.prototype,'save').mockImplementationOnce(()=>{throw new Error('write failed');});
      expect(()=>f.service.undoWork('case','placements')).toThrow();
      expect(f.observe()).toEqual(before);
    }
  });
  it('配置と本文の変更が同じ束にある時は一括取り消しで人の本文を巻き戻さない',()=>{
    const f=fixture();f.service.declareWork('case','placements',[{...stages[0]!,total:1}]);
    const request=f.request([{type:'insert-caption',trackId:'text',startFrame:120,durationFrames:5,text:'追加'},
      {type:'set-caption-text',clipId:'caption',text:'修正'}]);
    f.service.applyTarget(target,{...request,work:{id:'placements',stage:stages[0]!.name}});
    const before=f.observe();
    expect(f.operations.heartbeatState('case').works).toMatchObject([{status:'complete',done:1,canUndoGrouped:false}]);
    expect(()=>f.service.undoWork('case','placements')).toThrow('配置以外');
    expect(f.observe()).toEqual(before);
  });
  it.each([false,true])('検証の時点で工程・残数・停止を読み、作業を閉じずに修正できる（画面あり %s）',screen=>{
    const f=fixture(), name='配置';
    f.service.declareWork('case','w',[{name,total:1},{name:'次',total:1}]);
    const insert={type:'insert-caption',trackId:'text',startFrame:125,durationFrames:5,text:'一つ'};
    const request={...f.request([insert,{...insert,startFrame:135}]),work:{id:'w',stage:name}};
    if(screen)f.openScreen();
    expect(()=>f.service.validateTarget(target,request)).toThrow('予定1件');
    expect(()=>f.service.validateTarget(target,{...request,work:{id:'w',stage:'次'}})).toThrow();
    expect(f.service.workStatus('case','w')).toMatchObject({status:'running',done:0});
    const fits={...request,sequence:{documentId:'document',commands:[insert]}};
    const checked=f.service.validateTarget(target,fits);
    expect(checked).toMatchObject({valid:true});
    f.service.stopWork('case','w');
    expect(()=>f.operations.enqueue(checked.request,checked.nativeEvidence)).toThrow('受け付けていません');
    expect(()=>f.service.validateTarget(target,fits)).toThrow();
    expect(f.operations.list('case')).toHaveLength(0);
  });
  it('分割した新規字幕を左だけ消して保存しても、由来の配置を1件数える',()=>{
    const f=fixture(),name='配置';f.service.declareWork('case','w',[{name,total:1}]);
    const req={...f.request([{type:'insert-caption',trackId:'text',startFrame:120,durationFrames:10,text:'左右'},
      {type:'split-caption',clipId:'native-ai-caption-1',frame:125,leftText:'左',rightText:'右'},
      {type:'delete',clipIds:['native-ai-caption-1']}]),work:{id:'w',stage:name}};
    expect(f.service.applyTarget(target,req).phase).toBe('saved');
    expect(f.a.store.load()!.document.clips.some(c=>c.content.kind==='telop'&&c.content.data.text==='右')).toBe(true);
    expect(f.service.workStatus('case','w')).toMatchObject({done:1,status:'complete'});
  });
  it('混合した束では、保存文書に残った配置だけを数える',()=>{
    const f=fixture();start(f);
    const insert={type:'insert-caption',trackId:'text',startFrame:120,durationFrames:2,text:'仮'};
    const request={...f.request([insert,{type:'delete',clipIds:['native-ai-caption-1']},
      {...insert,text:'残す'},{type:'set-caption-text',clipId:'caption',text:'変更'}]),work:{id:'placements',stage:stages[0]!.name}};
    expect(f.service.applyTarget(target,request).phase).toBe('saved');
    expect(f.a.store.load()!.document.clips).toHaveLength(2);
    expect(f.service.workStatus('case')!.done).toBe(1);
  });
  it('同じ案件でも別の作業を停止したり集計に混ぜたりしない',()=>{
    const f=fixture();start(f);
    f.service.declareWork('case','next',[{name:'別の工程',total:1}]);
    expect(f.operations.heartbeatState('case').works.map(work=>work.id)).toEqual(['placements','next']);
    f.service.stopWork('case','next');
    f.service.applyTarget(target,batch(f,0));
    expect(f.service.workStatus('case','placements')).toMatchObject({status:'running',done:20});
    expect(f.service.workStatus('case','next')).toMatchObject({status:'stopped',done:0});
  });
  it('停止は保存した配置を残し、新しい束を拒否する',()=>{
    const f=fixture();start(f);const first=batch(f,0);
    f.service.applyTarget(target,first);f.service.stopWork('case','placements');
    expect(f.service.applyTarget(target,first).phase).toBe('saved');
    expect(()=>f.service.applyTarget(target,batch(f,1))).toThrow();
    expect(f.service.workStatus('case')).toMatchObject({status:'stopped',done:20});
    expect(f.a.store.load()!.document.clips.length).toBe(21);
  });
  it('編集案の検証失敗と保存結果不明を済に含めない',()=>{
    for(const unknown of [false,true]){
      const f=fixture();start(f);
      if(unknown) {vi.spyOn(f.sessions,'save').mockImplementationOnce(()=>{throw new Error('write failed');});
        expect(f.service.applyTarget(target,batch(f,0)).phase).toBe('unknown');}
      else expect(()=>f.service.applyTarget(target,batch(f,0,'missing'))).toThrow();
      expect(f.service.workStatus('case')).toMatchObject({status:'failed',done:0});
    }
  });
});
