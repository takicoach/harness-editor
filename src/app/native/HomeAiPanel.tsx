import { useMemo } from 'react';
import { Icon } from '../Icon';
import { useAiFocus } from '../useAiFocus';
import { AiTerminalSlot } from './aiTerminalDock';
import { homeAiScreen } from './homeAiScreen';

interface Props {
  projects: ReadonlyArray<{ id: string; name: string }>;
  /** AI の対象の案件。null は案件の置き場全体。 */
  targetId: string | null;
  onTarget(id: string | null): void;
  onClose(): void;
}

/**
 * ホーム（看板）の右に開く AI の画面。端末は作業画面の AI タブと同じ物（AiTerminalDock の受け口に置く。AI はエディタ全体で 1 本）。
 * 作業画面のコード（NativeWorkspace）は読まない。開いている間だけ、この画面の状況（対象の案件）をサーバーへ送る。
 */
export function HomeAiPanel({ projects, targetId, onTarget, onClose }: Props) {
  const target = projects.find(project => project.id === targetId) ?? null;
  const screen = useMemo(() => homeAiScreen(target), [target?.id, target?.name]); // eslint-disable-line react-hooks/exhaustive-deps -- 中身の 2 つで比べる
  const focus = useAiFocus(screen);
  return <aside className="native-home-ai" aria-label="AI に頼む">
    <div className="native-home-ai-head">
      <label className="native-home-ai-target">
        <span>対象</span>
        <select aria-label="AI の対象" value={target?.id ?? ''} onChange={event => onTarget(event.target.value || null)}>
          <option value="">案件の保存先全体</option>
          {projects.map(project => <option key={project.id} value={project.id}>{project.name || project.id}</option>)}
        </select>
      </label>
      <button type="button" className="native-home-icon native-home-ai-close" aria-label="AI を閉じる" title="AI を閉じる" onClick={onClose}><Icon name="chevron-right" /></button>
    </div>
    <p className="native-home-ai-note" data-testid="home-ai-target-note">
      {target ? <>編集画面を開かずに、<b>{target.name || target.id}</b> を頼めます。</>
        : <><b>案件の保存先全体</b>が相手です。一覧を見ての相談ができます。直したい案件は上で選びます。</>}
    </p>
    <div className="native-ai-panel" id="native-home-panel-ai"><AiTerminalSlot focus={focus} /></div>
  </aside>;
}
