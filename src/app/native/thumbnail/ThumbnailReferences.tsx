import type { DragEvent } from 'react';
import type { ThumbnailReferences as References } from './useThumbnailReferences';

const size = (bytes: number) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1000))}KB`);
/** 欄の「参考画像」（計画 3）。競合のサムネを落とすか選ぶと、キャンバスと同じ向きの置き場に入る。AI は新しい案の前にここを調べる。 */
export function ThumbnailReferences({ references }: { references: References }) {
  const { summary, busy, notice } = references;
  const drop = (event: DragEvent<HTMLElement>) => { event.preventDefault(); if (!busy) void references.add([...event.dataTransfer.files]); };
  return (
    <fieldset className="native-thumbnail-references" aria-label="参考画像" role="group" onDragOver={event => event.preventDefault()} onDrop={drop}>
      <legend>参考画像</legend>
      {summary && <p className="native-thumbnail-note" data-state="references">
        {`${summary.folderName}の保存先: ${summary.count} 枚`}{summary.count > 0 ? `・${size(summary.bytes)}` : ''}</p>}
      {summary?.count === 0 && <p className="native-thumbnail-note">競合のサムネの画面写真を、ここに落とすか選んでください。AI は新しい案の前にこれを見て型を学びます</p>}
      <div className="native-thumbnail-row">
        <label className="btn-ghost native-thumbnail-references-pick">画像を選ぶ
          <input type="file" aria-label="参考画像を選ぶ" accept="image/jpeg,image/png,image/webp" multiple disabled={busy} hidden
            onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; void references.add(files); }} /></label>
        <button type="button" className="btn-ghost" onClick={() => void references.open()}>Finder で開く</button>
      </div>
      {notice && <p className="native-thumbnail-note" data-state="references-notice">{notice}</p>}
    </fieldset>
  );
}
