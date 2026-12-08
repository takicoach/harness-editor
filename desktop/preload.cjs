const {contextBridge, ipcRenderer, webUtils} = require('electron');

// Expose only the path of a File the user has already given to the renderer.
contextBridge.exposeInMainWorld('harnessDesktop', {
  getPathForFile(file) {
    return webUtils.getPathForFile(file);
  },
  // preference（設定のテーマ: system・light・dark）は Mac の vibrancy の素材の明暗を合わせるために渡す。
  setWindowTheme(theme, preference) {
    if (theme === 'light' || theme === 'dark') ipcRenderer.send('harness-window-theme', theme, ['system', 'light', 'dark'].includes(preference) ? preference : theme);
  },
  // 背景の透過（vibrancy）は Mac だけ。画面はこの口の有無で設定の項目を出すかを決める。
  ...(process.platform === 'darwin' ? {
    setWindowGlass(glass) { ipcRenderer.send('harness-window-glass', glass === true); },
    projectRoot() { return ipcRenderer.invoke('harness-project-root'); },
    changeProjectRoot(path) { return ipcRenderer.invoke('harness-change-project-root', path); },
    chooseMediaRoot() { return ipcRenderer.invoke('harness-choose-media-root'); },
    unavailableMediaRoots() { return ipcRenderer.invoke('harness-unavailable-media-roots'); },
    removeMediaRoot(key) { return ipcRenderer.invoke('harness-remove-media-root', key); },
  } : {}),
  ...(process.argv?.includes('--harness-plugin-startup') ? {
    editorPainted() { ipcRenderer.send('harness-editor-painted'); },
  } : {}),
});
