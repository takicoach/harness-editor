import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { EventBusProvider } from './eventBus';
import { NativeApp } from './native/NativeApp';
import { SlidesApp } from './native/slides/SlidesApp';
import './native/native-mg.css';
import './feedback/feedback.css';

// Temporary explicit route for verifying old features during their migration.
// Normal entry never imports the legacy Player or old editing state.
const LegacyApp = React.lazy(() => import('./App').then(module => ({ default: module.App })));

function DesktopEditorPainted() {
  useEffect(() => {
    const painted = window.harnessDesktop?.editorPainted;
    if (!painted) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (document.querySelector('main.native-home-app .native-header')) painted();
      });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return null;
}

const rootEl = document.getElementById('root');
const query = new URLSearchParams(location.search);
if (!rootEl) throw new Error('#root が見つかりません');
createRoot(rootEl).render(
  <React.StrictMode>
    {/* SSE 1 本統合（/api/events）。App が useEventBusProjectId で選択中プロジェクトを伝える。 */}
    <EventBusProvider>
      {query.get('legacy') === '1' ? <React.Suspense fallback={<p>読み込んでいます…</p>}><LegacyApp /></React.Suspense>
        : query.get('slides') ? <SlidesApp slidesId={query.get('slides')!} /> : <><NativeApp /><DesktopEditorPainted /></>}
    </EventBusProvider>
  </React.StrictMode>,
);
