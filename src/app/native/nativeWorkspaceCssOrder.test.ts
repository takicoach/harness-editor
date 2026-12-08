import { existsSync } from 'node:fs';
import { relative, resolve, win32 } from 'node:path';
import { build, type Rollup } from 'vite';
import { expect, it } from 'vitest';

function markStylesheet(css: string, relativePath: string): string | undefined {
  const name = relativePath.replaceAll('\\', '/');
  if (name.startsWith('src/app/') && name.endsWith('.css'))
    return `${css}\n:root{--app-style-order-${name.slice('src/app/'.length).replace(/[/.]/g, '_')}:1}`;
}

it('Windows の相対パスで組み立てた CSS にも共通の順序マーカーを付ける', () => {
  const name = win32.relative('C:/project', 'C:/project/src/app/native/native.css');
  expect(markStylesheet('body{}', name)).toBe('body{}\n:root{--app-style-order-native_native_css:1}');
});

it('同梱の CSS は Vite で組み立てた後も 5cfa0b4f の先頭からの適用順を保つ', async () => {
  const root = process.cwd();
  const built = await build({
    root, configFile: false, logLevel: 'silent', publicDir: false,
    resolve: { alias: { '@harness/frame-runtime': resolve(root, 'src/captureRuntime/index.ts') } },
    plugins: [{ name: 'record-css-input-order', enforce: 'pre', transform: (css, id) => markStylesheet(css, relative(root, id)) }],
    build: { write: false, minify: false, cssMinify: false, reportCompressedSize: false,
      rollupOptions: { input: resolve(root, 'src/app/main.tsx') } },
  }) as Rollup.RollupOutput;
  const orders = Object.fromEntries(built.output.flatMap(file =>
    file.type === 'asset' && file.fileName.endsWith('.css')
      ? [[file.fileName.replace(/-[A-Za-z0-9_-]{8}\.css$/, '.css'),
        [...String(file.source).matchAll(/--app-style-order-([\w-]+)/g)].map(match => match[1])]]
      : []));
  // 有料の編集指示の CSS は、部品がある版（社内・有料）だけ同じ位置に入る。公開版には無い（2026-11-29 段 2 で公開版へ戻した）。
  const paid = (id: string, file: string) => existsSync(resolve(__dirname, file)) ? [id] : [];
  // Measured from a build of 5cfa0b4f with the same marker transform.
  expect(orders).toEqual({
    'assets/main.css': [
      // ホームの時間軸（home-timeline）と、ホームを鋼に揃える部品（home-steel）。ほかの CSS の順は変えない。
      'styles_css', 'components_TaskProgress_css', 'panels_home-timeline_css', 'panels_editorProjectBoard_css', 'setup_ai-setup_css',
      'native_native-context-menu_css', 'native_native-file-drop_css', 'native_native-silence-cut_css',
      'native_native-save-progress_css',
      // 下端の帯（orca-features 候補 1）。ほかの CSS の順は変えない。
      'native_native-status-bar_css', 'preferences_preferences_css', 'native_keymap_keymap_css',
      'offer_paid-offer_css', 'panels_voiceNoteButton_css', ...paid('native_native-edit-notes_css', 'native-edit-notes.css'),
      'native_native-timeline-interaction_css', 'native_native-import_css', 'panels_inspector_colorWheels_css',
      'panels_ScriptPanel_css', 'native_native-caption-panel_css', 'native_native-cut-panel_css', 'native_native_css',
      'native_native-polish_css', 'native_native-media-copy_css', 'native_native-restoration_css', 'native_native-studio_css',
      'native_native-edit-style_css', 'native_native-track-timeline_css', 'native_native-audio-meter_css',
      'native_slides_slides_css', 'panels_home-steel_css',
      // 設定の全画面・初回の案内・ホームの縦タブ・⌘K（Orca の型 束 B）。NativeApp が読む。ほかの CSS の順は変えない。
      'native_native-shell_css', 'native_thumbnail_thumbnail_css', 'native_native-mg_css', 'feedback_feedback_css',
    ],
    'assets/App.css': ['panels_inspector_mainAudioControls_css', 'layout_rightDockResize_css', 'panels_aiRequestPanel_css'],
    // 2026-12-03 お手本のスタイル（NativeReferenceStyleSection が読み込む）。調整タブと一緒に遅れて読まれる塊に入る。クラスは style-ref- だけなので順に依らない。
    'assets/NativeWorkspace.css': ['native_native-style-ref_css'],
    'assets/native-track-panels.css': ['native_trackEditing_native-track-panels_css'],
  });
}, 25000);
