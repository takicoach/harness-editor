/**
 * AI に、依頼の案件とモード、利用者が今見ている画面（主画面）を返す（harness-editor context）。
 * 書き込みの先は「依頼 1 件の番号」で決まる（設計 3.1）。今の画面と依頼の案件が違っても、利用者に確かめさせない
 * 確認を待つと、次の依頼が確認への返答として扱われ、別の案件へ入ることがある。
 * 主画面も依頼も無い時は推測で案件を決めさせない。
 */
import { aiScreenLabel, type AiMode, type AiScreen } from '../shared/aiFocus';
import type { EditorSessionSummary } from '../shared/editorSessions';
import type { ProjectDocument } from '../shared/projectDocuments';
import type { AiFocusRegistry } from './aiFocus';
import { aiRequestLabel, type AiRequest, type AiRequestLedger } from './aiRequests';
import { THUMBNAIL_TOOLS } from './thumbnail/agentInputs';

const VIDEO_TOOLS = ['harness-editor video read', 'harness-editor video validate', 'harness-editor video apply', 'harness-editor video runs', 'harness-editor video cancel',
  'harness-editor video work-start', 'harness-editor video work-status', 'harness-editor video work-stop',
  'harness-editor video import', 'harness-editor video import-runs', 'harness-editor video import-cancel'] as const;
/** モードごとに使う命令（context の tools に入る）。 */
export const MODE_TOOLS: Readonly<Record<AiMode, readonly string[]>> = {
  video: VIDEO_TOOLS,
  slides: ['harness-editor slides read', 'harness-editor slides validate', 'harness-editor slides apply-outline', 'harness-editor slides apply-pages', 'harness-editor slides runs', 'harness-editor slides cancel'],
  thumbnail: THUMBNAIL_TOOLS,
};
/** どのモードでも使う命令。 */
export const COMMON_TOOLS: readonly string[] = ['harness-editor context', 'harness-editor guide', 'harness-editor report'];

function contextTools(mode: AiMode | undefined, videoTool: string | undefined): string[] {
  const tools = mode ? [...MODE_TOOLS[mode]] : [];
  if (mode === 'video' && videoTool) tools.push(videoTool);
  return tools.concat(COMMON_TOOLS);
}
/** 依頼を確かめられた時に、next の最後に添える進め方。 */
const PROCEED = 'tools の命令で進めてください（手順は harness-editor guide <video|slides|thumbnail>）。';
/** 番号の分からない AI に、番号で読み直させる文。 */
const ASK_BY_NUMBER = '依頼の文の末尾の「（依頼 #12）」なら 12、送信の時の文脈の「依頼番号: r-…」ならその番号で harness-editor context --request <番号> を実行し、その依頼の案件を直してください。';
export interface ContextToolDeps {
  focus: AiFocusRegistry; requests: AiRequestLedger;
  videoTool?: string;
  sessions?: () => EditorSessionSummary[]; documents?: (projectId: string) => Promise<ProjectDocument[]>;
}
export interface AiRequestView {
  id: string; projectId: string; projectName: string; mode: AiMode; label: string; source: AiRequest['source']; state: AiRequest['state'];
  /** 動画の依頼の案件を開いている編集画面（video import の sessionId に使う。read・apply は --project で足りる）。無ければ null。動画以外は付けない。 */
  editorSession?: EditorSessionSummary | null;
}
export interface EditorContextResult {
  screen: (AiScreen & { label: string; editorSession: EditorSessionSummary | null }) | null;
  /** --request で指定した依頼、またはフックの無い AI に今渡した依頼。無ければ null。 */
  request: AiRequestView | null;
  /** 書ける（開いている）依頼。新しい順。 */
  openRequests: AiRequestView[];
  /** 今渡した依頼の後に、まだ渡していない端末からの依頼（古い順）。 */
  queuedTerminalRequests: AiRequestView[];
  tools: string[];
  next: string;
}

function viewOf(request: AiRequest, sessions: EditorSessionSummary[] | null): AiRequestView {
  const view: AiRequestView = { id: request.id, projectId: request.projectId, projectName: request.projectName, mode: request.mode,
    label: aiRequestLabel(request), source: request.source, state: request.state };
  if (request.mode === 'video') view.editorSession = sessions?.find(item => item.projectId === request.projectId && item.status === 'ready') ?? null;
  return view;
}
/** 依頼 1 件の進め方。今の画面が別の案件でも、依頼どおりに進めてよいと伝える。 */
function requestNext(request: AiRequestView, screen: AiScreen | null, lead: string): string {
  if (request.state !== 'open') {
    return `依頼 ${request.id}（${request.label}）はもう終わっています。新しい書き込みはできません（結果の照会はできます）。続きが要る時は、利用者に AI タブで改めて頼んでもらってください。`;
  }
  const elsewhere = screen && screen.projectId !== request.projectId
    ? `利用者は今「${aiScreenLabel(screen)}」を開いていますが、利用者に確かめる必要はありません。依頼どおり「${request.projectName}」を直してください。` : '';
  // 画面を開いていない案件にも、サーバーが担当として入れる（設計 3.2）。開いてもらうよう頼ませると、AI が止まって待つ。
  const noEditor = request.editorSession === null
    ? `「${request.projectName}」の編集画面は開いていませんが、画面を開いていなくても編集できます（動画の命令に --project ${request.projectId} を付けてください。利用者に開いてもらう必要はありません）。` : '';
  return `${lead}依頼 ${request.id} は「${request.label}」（ID: ${request.projectId}）への依頼です。${elsewhere}${noEditor}書き込みの命令には --request ${request.id} を付けてください。${PROCEED}`;
}

/** ホーム（看板）の AI が対象を選んでいない時に読める命令。 */
export const HOME_PROJECTS_TOOL = 'harness-editor projects';
/** ホームで対象を選んでいない時（案件の置き場全体が相手）。 */
const HOME_WHOLE = '利用者はホーム（案件の一覧・進行ボード・時間軸）にいて、AI の対象の案件を選んでいません（案件の置き場全体が相手）。'
  + '案件の一覧は harness-editor projects で読めます。一覧を見ての相談や、どの案件から進めるかの提案はしてかまいません。';
const HOME_PICK = '案件を直す依頼なら、どの案件か利用者に聞き、ホームの AI の上の「対象」でその案件を選ぶか、その案件を開いてもらってください（選ぶまで書き込めません）。';
/** ホームで対象の案件を選んでいる時。ホームでは編集画面を開いていないが、--project で編集できる。同じ案件が別の画面で開いていればそう伝える。 */
function homeTarget(screen: AiScreen, editorSession: EditorSessionSummary | null): string {
  const lead = `利用者はホームで「${screen.projectName}」（ID: ${screen.projectId}）を AI の対象に選んでいます。`;
  if (editorSession) return `${lead}この案件は別の画面で開いています（screen.editorSession）。動画の命令に --project ${screen.projectId} を付けて編集してください（開いている画面にも反映されます）。`;
  return `${lead}編集画面は開いていませんが、画面を開かずに編集できます（動画の命令に --project ${screen.projectId} を付けてください。利用者に開いてもらう必要はありません）。`;
}

export function editorContext(deps: ContextToolDeps, requestId?: string): EditorContextResult {
  const primary = deps.focus.primary();
  deps.focus.noteContextRead();
  const screen = primary?.screen ?? null;
  const target = screen?.target;
  const sessions = deps.sessions?.() ?? null;
  // ホームの対象には画面の ID が無いので、同じ案件を開いている編集画面（別の窓など）を案件の ID で探す。
  const editorSession = target?.kind === 'video' ? sessions?.find(item => item.sessionId === target.editorSessionId) ?? null
    : screen?.place === 'home' && screen.mode === 'video' ? sessions?.find(item => item.projectId === screen.projectId && item.status === 'ready') ?? null : null;
  const label = aiScreenLabel(screen);
  const screenView = screen ? { ...screen, label, editorSession } : null;

  let request: AiRequest | null = null, queued: AiRequest[] = [], lead = '';
  if (requestId !== undefined) {
    request = deps.requests.get(requestId);
    if (!request) throw new Error(`REQUEST_UNKNOWN: 依頼 ${requestId} は見つかりません。番号を作って付けないでください。開いている依頼は、番号を付けない harness-editor context で一覧できます`);
  } else {
    // フックの無い AI（Codex）は、送信の時に番号を受け取れない。Enter の時に作った依頼を、古い順に 1 件ずつここで渡す。
    const handed = deps.requests.handNextTerminal();
    // 渡せる依頼が無い時は、文字の無い Enter の控え（履歴から呼び出して送った依頼）を依頼にする。開いている端末の依頼が
    // ある間は作らない（その Enter は作業中の許可や選択への答えと見る）。控えはフックの無い AI でしか作られない。
    const fromBare = handed ? null : deps.requests.handBareSubmit();
    if (handed) {
      request = handed.request;
      queued = deps.requests.list().filter(item => item.source === 'terminal' && !item.handed && item.state === 'open').reverse();
      lead = 'いま届いた依頼です。';
    } else if (fromBare) {
      request = fromBare;
      lead = 'いま届いた依頼です。';
    }
  }
  // 控えから作った依頼も一覧に入るよう、渡した後に読む。
  const openRequests = deps.requests.list().filter(item => item.state === 'open').map(item => viewOf(item, sessions));
  if (request) {
    const view = viewOf(request, sessions);
    const backlog = queued.length > 0
      ? `まだ渡していない端末からの依頼が、ほかに ${queued.length} 件あります（queuedTerminalRequests。古い順）。1 件ずつ順番に進めます。この依頼が終わったら harness-editor report --id ${request.id} で知らせてから、もう一度 harness-editor context を実行してください（次の依頼が渡ります）。どの案件の依頼か文から決められない時だけ、利用者に確かめてください。`
      : '';
    return { screen: screenView, request: view, openRequests, queuedTerminalRequests: queued.map(item => viewOf(item, sessions)),
      tools: contextTools(view.mode, deps.videoTool), next: requestNext(view, screen, lead) + backlog };
  }
  const listed = openRequests.length > 0 ? `開いている依頼が openRequests（新しい順）にあります。${ASK_BY_NUMBER}` : '';
  const next = !primary ? `主画面がありません（AI タブを開いている画面が閉じられたか、まだありません）。${listed || '利用者に、直したい案件を開いて AI タブを開いてもらってください。'}推測で案件を決めないでください。`
    : !screen ? `${HOME_WHOLE}${listed || HOME_PICK}推測で案件を決めないでください。`
    : screen.place === 'home' ? `${homeTarget(screen, editorSession)}${listed || 'まだ依頼はありません。依頼を待ってください。'}`
    : listed ? `利用者は「${label}」を見ています。${listed}`
    : `利用者は「${label}」を見ています。まだ依頼はありません。依頼を待ってください。`;
  // ホームで対象を選んでいない時は、案件の一覧（harness-editor projects）を読めるようにする（相談・案件を探す）。
  const tools = primary && !screen ? [HOME_PROJECTS_TOOL, ...COMMON_TOOLS] : contextTools(screen?.mode, deps.videoTool);
  return { screen: screenView, request: null, openRequests, queuedTerminalRequests: [], tools, next };
}

/** 案件が保管している書類。読めない時は null（画面の情報まで失わない）。 */
export async function contextDocuments(deps: Pick<ContextToolDeps, 'documents'>, projectId: string | undefined): Promise<Array<{ path: string; absolutePath: string }> | null> {
  if (!projectId || !deps.documents) return null;
  try { return (await deps.documents(projectId)).map(({ path, absolutePath }) => ({ path, absolutePath })); } catch { return null; }
}
