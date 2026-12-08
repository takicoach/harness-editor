/**
 * ホームの左端の縦タブ（Orca の型 O8、2026-12-01）。幅 40px（--rail-w）、ボタン 28px・角 5px・アイコン 16px・線 1.75。
 * 選んでいる行き先は文字色 10% の面（線の強調は使わない）。ツールチップは右に出す（data-tooltip-side）。
 * ↑↓・Home・End で中を移る。行き先の切り替えは親（NativeHome）がする。
 */
import { useRef, type KeyboardEvent } from 'react';
import { Icon } from '../../Icon';
import { HOME_RAIL_ACTIONS, homeRailViews, railFocusIndex, type HomeRailAction, type HomeView } from './homeRailModel';

export interface HomeRailProps {
  view: HomeView;
  onView(view: HomeView): void;
  onAction(action: HomeRailAction): void;
  /** 「作業」を出すか（既定は HOME_RAIL_WORK_ENABLED）。 */
  workEnabled?: boolean;
  /** 終わった作業を見ていない（「作業」のベルに 7px の点。作業の画面を開くと消す。束 D1）。 */
  workDot?: boolean;
}

export function HomeRail({ view, onView, onAction, workEnabled, workDot }: HomeRailProps) {
  const root = useRef<HTMLElement>(null);
  const move = (event: KeyboardEvent) => {
    const buttons = [...root.current?.querySelectorAll<HTMLButtonElement>('.home-rail-btn') ?? []];
    const next = railFocusIndex(event.key, buttons.indexOf(document.activeElement as HTMLButtonElement), buttons.length);
    if (next === null) return;
    event.preventDefault();
    buttons[next]?.focus();
  };
  return <nav ref={root} className="home-rail" aria-label="ホームの行き先" onKeyDown={move}>
    <div className="home-rail-group">
      {homeRailViews(workEnabled).map(item => {
        const dot = item.id === 'work' && workDot && view !== 'work';
        return <button key={item.id} type="button" className="home-rail-btn" aria-label={item.label} aria-description={dot ? '終わった作業があります' : undefined}
          aria-current={view === item.id ? 'page' : undefined} data-rail={item.id} data-tooltip={item.label} data-tooltip-side="right" onClick={() => onView(item.id)}>
          <Icon name={item.icon} size={16} strokeWidth={1.75} />
          {dot && <span className="home-rail-dot" aria-hidden="true" />}
        </button>;
      })}
    </div>
    <div className="home-rail-group home-rail-bottom">
      {HOME_RAIL_ACTIONS.map(item => <button key={item.id} type="button" className="home-rail-btn" aria-label={item.label} data-rail={item.id}
        data-tooltip={item.label} data-tooltip-side="right" data-shortcut={item.shortcut} onClick={() => onAction(item.id)}>
        <Icon name={item.icon} size={16} strokeWidth={1.75} />
      </button>)}
    </div>
  </nav>;
}
