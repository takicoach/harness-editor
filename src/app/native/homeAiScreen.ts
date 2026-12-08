import type { AiScreen } from '../../shared/aiFocus';

/**
 * ホーム（看板）の AI が相手にする画面の状況。対象の案件を選んでいなければ null（案件の置き場全体＝今までのホーム）。
 * 選んでいれば、その案件の動画を編集画面を開かずに相手にする（target は null。AI は --project で書き込む）。
 * 作業画面の nativeAiScreen と同じ形にし、違いは place: 'home' だけ（サーバーの context がホーム用の案内を出す）。
 */
export function homeAiScreen(project: { id: string; name: string } | null): AiScreen | null {
  if (!project) return null;
  return { projectId: project.id, projectName: (project.name || project.id).slice(0, 200), mode: 'video', target: null,
    playheadSec: null, selection: [], materials: '', place: 'home' };
}
