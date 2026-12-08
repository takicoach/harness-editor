import assert from 'node:assert/strict';
import test from 'node:test';
import { runEditorMenu } from './editor-menu.cjs';

test('falls back to the desktop roles only when the editor leaves the shortcut unused', async () => {
  const calls = [];
  const content = {
    executeJavaScript: async script => { calls.push(script); return true; },
    isDestroyed: () => false,
    selectAll: () => calls.push('selectAll'),
    copy: () => calls.push('copy'),
  };
  await runEditorMenu(content, 'copy');
  assert.match(calls[0], /"code":"KeyC"/);
  assert.equal(calls.length, 1);
  content.executeJavaScript = async () => false;
  await runEditorMenu(content, 'selectAll');
  await runEditorMenu(content, 'copy');
  assert.deepEqual(calls.slice(1), ['selectAll', 'copy']);
});
