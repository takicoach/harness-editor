import type { NativeEffectsPanelProps } from '../trackPanelProps';
import {useMemo, useState} from 'react';
import {EFFECT_ENTRIES, effectDragType, effectTree, filterEffects, type EffectEntry} from './effectCatalog';
import {planEffect, type EffectPlan} from './effectApply';
import './native-track-panels.css';

export const EFFECTS_BLOCKED_REASON = 'いまは編集できません（処理中・確認中・ロック中などの間は適用できません）。';

/**
 * Track 配置の左下「エフェクト」。製品に今ある効果・切り替え・文字の動き・音のフェードを分類の木で並べ、
 * 名前で絞り込み、選んだクリップへ適用する（行をダブルクリック、または「適用」）。
 * 命令は既存の編集命令だけ（effectApply.ts）。使えない組み合わせは理由を出して無効にする。
 */
export function NativeEffectsPanel({document, selected, locks, blocked, onApply}: NativeEffectsPanelProps) {
  const [query, setQuery] = useState('');
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const entries = useMemo(() => filterEffects(query), [query]);
  const tree = useMemo(() => effectTree(entries), [entries]);
  const plans = useMemo(() => new Map(entries.map(entry => [entry.id, planEffect(document, selected, entry, locks)] as const)), [entries, document, selected, locks]);
  const picked = EFFECT_ENTRIES.find(entry => entry.id === pickedId) ?? null;
  const pickedPlan: EffectPlan | null = picked ? (plans.get(picked.id) ?? planEffect(document, selected, picked, locks)) : null;
  const inactive = blocked || saving;
  const reasonFor = (plan: EffectPlan | null | undefined): string | null => blocked ? EFFECTS_BLOCKED_REASON : plan && !plan.ok ? plan.reason : null;
  const apply = async (entry: EffectEntry) => {
    const plan = plans.get(entry.id);
    if (inactive || !plan?.ok) return;
    setSaving(true);
    try { await onApply(plan.command); } finally { setSaving(false); }
  };
  const status = !picked ? 'クリップへドラッグするか、選んで「適用」。' : reasonFor(pickedPlan) ?? `${picked.label}：${picked.hint}`;
  const canApply = !!picked && !inactive && !!pickedPlan?.ok;
  return <div className="native-pp native-effects" id="native-panel-effects" role="tabpanel" aria-label="エフェクト">
    <div className="native-effects-head">
    <div className="native-effects-bar">
      <input type="search" value={query} placeholder="名前で絞り込み（かな・英字）" aria-label="エフェクトを検索" onChange={event => setQuery(event.currentTarget.value)} />
      <button type="button" className="btn-tonal" disabled={!canApply} onClick={() => picked && void apply(picked)}>適用</button>
    </div>
    <p className="native-effects-status" role="status" data-blocked={reasonFor(pickedPlan) ? 'true' : undefined}>{status}</p>
    </div>
    {tree.length === 0 && <p className="native-pp-empty">一致するエフェクトがありません。</p>}
    <div className="native-effects-tree" role="group" aria-label="エフェクトの分類">
      {tree.map(category => <details key={category.name} className="native-effects-category" open>
        <summary>{category.name}<span className="native-effects-count">{category.count}</span></summary>
        {category.branches.map(branch => <section key={branch.name} className="native-effects-branch" aria-label={branch.name}>
          <h4>{branch.name}</h4>
          <ul className="native-pp-list">
            {branch.entries.map(entry => {
              const plan = plans.get(entry.id), unavailable = selected.length > 0 && plan !== undefined && !plan.ok;
              return <li key={entry.id} className="native-pp-row native-effect-row" data-picked={pickedId === entry.id ? 'true' : undefined}>
                <button type="button" className="native-pp-row-button" aria-pressed={pickedId === entry.id}
                  draggable={!inactive} onDragStart={event=>{
                    if(inactive){event.preventDefault();return;}
                    event.dataTransfer.effectAllowed='copy';
                    event.dataTransfer.setData(effectDragType(entry.id),entry.id);
                  }}
                  aria-disabled={unavailable || blocked ? 'true' : undefined} title={reasonFor(plan) ?? entry.hint}
                  onClick={() => setPickedId(entry.id)} onDoubleClick={() => { setPickedId(entry.id); void apply(entry); }}>
                  <span className="native-effect-label">{entry.label}</span>
                </button>
              </li>;
            })}
          </ul>
        </section>)}
      </details>)}
    </div>
  </div>;
}
