import type { ComponentProps } from 'react';
import { Icon } from '../Icon';
import { showPreparingControl, type PreparingControl } from './preparingControls';

export const PREPARING_NOTICE = 'この機能は準備中です';
export const preparingName = (label: string) => label + '（準備中）';

export function NativePreparingButton({ control, label, icon, onNotice, className = '', tipSide }: {
  control: PreparingControl;
  label: string;
  icon: ComponentProps<typeof Icon>['name'];
  onNotice(): void;
  className?: string;
  tipSide?: 'right' | 'above';
}) {
  if (!showPreparingControl(control)) return null;
  return <button type="button" className={`btn-ghost native-preparing-button ${className}`.trim()}
    data-preparing="" aria-label={preparingName(label)} title={label} data-tip={label} data-tip-side={tipSide} onClick={onNotice}>
    <Icon name={icon} size={14} />
  </button>;
}
