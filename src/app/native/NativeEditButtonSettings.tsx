import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { EDIT_BUTTONS, EDIT_BUTTON_AREAS, toolSlots, type EditButtonArea, type EditButtonSetting } from '../layout/editButtonLayout';
import { resetEditButtons, saveEditButtons, useEditButtonPreferences } from '../layout/editStylePref';
import { showEditButton } from './preparingControls';

const AREA_LABEL: Record<EditButtonArea, string> = {
  program: 'プログラムモニター',
  source: '素材プレビュー',
  tools: '工具欄',
};

export function NativeEditButtonSettings() {
  const {settings, blockedAreas} = useEditButtonPreferences();
  const [confirming, setConfirming] = useState(false);
  const reset = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirmationId = useId();
  const moved = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    moved.current?.focus();
    moved.current = null;
  }, [settings]);
  useEffect(() => { if (confirming) cancel.current?.focus(); }, [confirming]);
  const closeConfirmation = () => {
    setConfirming(false);
    reset.current?.focus();
  };
  const update = (area: EditButtonArea, items: readonly EditButtonSetting[]) => saveEditButtons({ [area]: items });
  const move = (area: EditButtonArea, index: number, target: number | undefined, trigger: HTMLButtonElement) => {
    if (target === undefined) return;
    const items = [...settings[area]];
    [items[index], items[target]] = [items[target]!, items[index]!];
    moved.current = trigger;
    update(area, items);
  };

  return <section className="native-edit-button-settings">
    <h3>ボタンの並び</h3>
    {blockedAreas.length > 0 && <p className="native-edit-button-compat">この並びは別の版で保存されています。既定に戻すと並び替えられます。</p>}
    {EDIT_BUTTON_AREAS.filter(area => !blockedAreas.includes(area)).map(area => {
      const items = settings[area];
      const toggle = (id: string, visible: boolean) => update(area, items.map(entry => entry.id === id ? {...entry, visible} : entry));
      if (area === 'tools') {
        const groups = toolSlots(items);
        const moveGroup = (row: number, target: number, trigger: HTMLButtonElement) => {
          if (!groups[target]) return;
          [groups[row], groups[target]] = [groups[target]!, groups[row]!];
          const ordered = groups.flatMap(group => group.members);
          const ids = new Set(ordered.map(item => item.id));
          let index = 0;
          moved.current = trigger;
          update(area, items.map(item => ids.has(item.id) ? ordered[index++]! : item));
        };
        return <details key={area}>
          <summary>{AREA_LABEL[area]}</summary>
          <p>枠の順を変更できます。枠の中で使う道具にチェックを入れてください。</p>
          <ol aria-label={AREA_LABEL[area]}>
            {groups.map(({slot, members}, row) => <li key={slot.id}>
              <strong>{slot.label}</strong>
              <button type="button" className="btn-ghost" aria-label={slot.label + 'を上へ'} aria-disabled={row===0}
                onClick={event => moveGroup(row, row-1, event.currentTarget)}>↑</button>
              <button type="button" className="btn-ghost" aria-label={slot.label + 'を下へ'} aria-disabled={row===groups.length-1}
                onClick={event => moveGroup(row, row+1, event.currentTarget)}>↓</button>
              <div className="native-edit-tool-members" role="group" aria-label={slot.label}>
                {members.map(item => <label key={item.id}><input type="checkbox" checked={item.visible}
                  onChange={event => toggle(item.id, event.currentTarget.checked)}/>{EDIT_BUTTONS.tools.find(([id]) => id === item.id)![1]}</label>)}
              </div>
            </li>)}
          </ol>
        </details>;
      }
      // 画面上の隣同士だけを交換し、準備中の項目の位置と設定を保持する。
      const indices = items.flatMap((item, index) => showEditButton(area, item.id) ? [index] : []);
      return <details key={area}>
        <summary>{AREA_LABEL[area]}</summary>
        <ol aria-label={AREA_LABEL[area]}>
          {indices.map((index, row) => {
            const item = items[index]!;
            const label = EDIT_BUTTONS[area].find(([id]) => id === item.id)![1];
            const previous = indices[row - 1], next = indices[row + 1];
            return <li key={item.id}>
              <label><input type="checkbox" checked={item.visible} onChange={event => toggle(item.id, event.currentTarget.checked)} />{label}</label>
              <button type="button" className="btn-ghost" aria-label={label + 'を上へ'} aria-disabled={previous === undefined} onClick={event => move(area, index, previous, event.currentTarget)}>↑</button>
              <button type="button" className="btn-ghost" aria-label={label + 'を下へ'} aria-disabled={next === undefined} onClick={event => move(area, index, next, event.currentTarget)}>↓</button>
            </li>;
          })}
        </ol>
      </details>;
    })}
    <button type="button" className="btn-secondary" ref={reset} aria-expanded={confirming}
      aria-controls={confirming ? confirmationId : undefined} onClick={() => setConfirming(true)}>既定の並びに戻す</button>
    {confirming && <div id={confirmationId} className="native-edit-button-confirm" role="group" aria-label="既定の並びに戻す確認">
      <p>プログラムモニター・素材プレビュー・工具欄の順番と表示を既定に戻します。</p>
      <button type="button" className="btn-secondary" ref={cancel} onClick={closeConfirmation}>キャンセル</button>
      <button type="button" className="btn-primary" onClick={() => {
        resetEditButtons();
        closeConfirmation();
      }}>3つの欄を戻す</button>
    </div>}
  </section>;
}
