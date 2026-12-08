const keys = { cut: 'x', copy: 'c', paste: 'v', selectAll: 'a' };

async function runEditorMenu(contents, action) {
  if (!contents || contents.isDestroyed()) return;
  const key = keys[action];
  const input = JSON.stringify({ key, code: 'Key' + key.toUpperCase(), metaKey: process.platform === 'darwin',
    ctrlKey: process.platform !== 'darwin', bubbles: true, cancelable: true });
  const handled = await contents.executeJavaScript(`(() => {
    const target = document.activeElement || document.body;
    return !target.dispatchEvent(new KeyboardEvent('keydown', ${input}));
  })()`);
  if (!handled && !contents.isDestroyed()) contents[action]();
}

module.exports = { runEditorMenu };
