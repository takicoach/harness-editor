/** キーの札（⌘ E など）。ツールチップの層と、メニューの右端のショートカットで使う。 */

/** "⌘ ⇧ E" のような空白区切りの文字列か、キーの並びを受け取る。 */
export function splitKeys(keys: string | readonly string[]): string[] {
  return typeof keys === 'string' ? keys.trim().split(/\s+/).filter(Boolean) : [...keys];
}

export interface KeyComboProps {
  keys: string | readonly string[];
  className?: string;
}

export function KeyCombo({ keys, className }: KeyComboProps) {
  return <span className={['ui-kbd-combo', className ?? ''].filter(Boolean).join(' ')}>
    {splitKeys(keys).map((key, index) => <kbd key={index} className="ui-kbd">{key}</kbd>)}
  </span>;
}
