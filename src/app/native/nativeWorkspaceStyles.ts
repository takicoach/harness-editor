// 編集画面（NativeWorkspace）は後読みにした（NativeApp.tsx）。その CSS だけは、静的 import だった頃と同じ位置で先に読む。
// 同じ詳細度の規則は後から入った方が勝つので、編集画面を開いた時に末尾へ足すと、看板の CSS（native-mg.css など）との優先順が変わる。
// 並びは後読みにする前の評価順そのもの（nativeWorkspaceCssOrder.test.ts が Vite のビルドで、事前ビルドは順位表で同じ順を保つ）。
// 編集画面に CSS を足したらここにも足す（足さないと編集画面を開いた時に末尾へ入る。上の試験が気づく）。有料の CSS は部品がある時だけ読む。
import './native-context-menu.css';
import './native-file-drop.css';
import './native-silence-cut.css';
import './native-save-progress.css';
import './native-status-bar.css';
import '../preferences/preferences.css';
import './keymap/keymap.css';
import '../offer/paid-offer.css';
import '@xterm/xterm/css/xterm.css';
import '../panels/voiceNoteButton.css';
import './availableEditNotesStyles';
import './native-timeline-interaction.css';
import './native-import.css';
import '../panels/inspector/colorWheels.css';
import '../panels/ScriptPanel.css';
import './native-caption-panel.css';
import './native-cut-panel.css';
import './native.css';
import './native-polish.css';
import './native-media-copy.css';
import './native-restoration.css';
import './native-studio.css';
import './native-edit-style.css';
import './availableTrackTimelineStyles';
import './native-audio-meter.css';
// slides の CSS は以前、編集画面の部品経由で最後に読まれていた（鋼のホーム home-steel.css より前）。看板の SlidesHomeSection より先に読ませて順を保つ。
import './slides/slides.css';
