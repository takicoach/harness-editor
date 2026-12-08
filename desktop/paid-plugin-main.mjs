import {randomUUID} from 'node:crypto';

const fail = (code, message) => Object.assign(new Error(message), {code});
const stale = () => fail('stale', '選んだパックが見つかりません');
const unavailable = () => fail('unavailable', '機能パックを追加できる状態ではありません');
const busy = () => fail('busy', '別の確認を開いています');
const reasonOf = error => {
  if (['stale', 'unavailable', 'busy'].includes(error.code)) return error.code;
  if (error.code === 'ETIMEDOUT') return 'storage-unresponsive';
  if (error.code === 'compatibility' || error.code === 'version') return 'incompatible';
  return 'invalid-file';
};
const publicVersion = ({id, name, version}) => ({id, name, version});
const candidateKey = item => `${item.id}:${item.version}:${item.archiveSha256}`;

/** The server can open a native confirmation. Only the dialog result can change installed state. */
export function createPaidPluginController({plugins, dialog, window, downloads, restart, log, discoveryLimitMs = 5000}) {
  if (!plugins) return null;
  let snapshots = new Map(), listing, action, closed = false, discoveryFailed = false;
  const cancel = new AbortController();

  async function scanDownloads() {
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(discoveryLimitMs)]);
    signal.throwIfAborted();
    let abort;
    const expired = new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, {once: true});
    });
    const scan = Promise.resolve().then(() => plugins.discover(downloads, signal)).then(async found => {
      if (!signal.aborted) return found;
      await Promise.allSettled(found.map(item => plugins.discard(item)));
      signal.throwIfAborted();
    });
    try { return await Promise.race([scan, expired]); }
    finally { signal.removeEventListener('abort', abort); }
  }

  async function catalog() {
    // If this read began during a write, even a status read just before it committed needs another read.
    const operationPending = !!action;
    const status = await plugins.status();
    if (closed) throw unavailable();
    const owner = !operationPending && !action && plugins.takeRecoveryNotice ? window?.() : null;
    if (owner && plugins.takeRecoveryNotice?.()) {
      void Promise.resolve().then(() => dialog.showMessageBox(owner, {
        type: 'info', message: '中断したパックの操作から復旧しました',
        detail: '使う版は設定で確かめられます。', buttons: ['閉じる'],
      })).catch(error => log(error.message));
    }
    if (!operationPending) {
      const found = await scanDownloads().catch(error => {
        if (closed) throw unavailable();
        log(`ダウンロードの確認: ${error.code ?? 'error'}`);
      });
      discoveryFailed = found === undefined;
      const existing = new Map([...snapshots].map(([id, item]) => [candidateKey(item), {id, item}]));
      const next = new Map(), redundant = [];
      for (const item of found ?? []) {
        const key = candidateKey(item);
        const previous = existing.get(key);
        if (previous) {
          next.set(previous.id, previous.item);
          if (item !== previous.item) redundant.push(item);
        } else {
          const duplicate = [...next.values()].some(candidate => candidateKey(candidate) === key);
          if (duplicate) redundant.push(item);
          else next.set(randomUUID(), item);
        }
      }
      if (closed) {
        await Promise.allSettled((found ?? []).map(item => plugins.discard(item)));
        throw unavailable();
      }
      for (const [id, item] of snapshots) if (!next.has(id)) redundant.push(item);
      snapshots = next;
      void Promise.allSettled(redundant.map(item => plugins.discard(item)));
    }
    return {management: true, ...status, ...(operationPending ? {operationPending: true} : {}),
      ...(discoveryFailed ? {discoveryFailed: true} : {}), candidates: [...snapshots].map(([snapshotId, item]) => ({
      ...publicVersion(item), snapshotId, archiveSha256: item.archiveSha256,
    }))};
  }

  async function confirm(owner, message, button, detail) {
    const {response} = await dialog.showMessageBox(owner, {
      type: 'question', message, detail, buttons: ['やめる', button], defaultId: 0, cancelId: 0, noLink: true,
    });
    return response === 1 && !closed;
  }

  async function confirmInstall(owner, candidate, installed) {
    const verb = installed.some(item => item.id === candidate.id) ? '更新する' : '追加する';
    if (!await confirm(owner, `${candidate.name}（版 ${candidate.version}）を${verb === '更新する' ? '更新' : '追加'}しますか？`,
      verb, '変更を使うには再起動が必要です。')) return false;
    await plugins.install(candidate);
    return true;
  }

  function openAction(owner, work) {
    if (action) throw busy();
    action = Promise.resolve().then(work).catch(async error => {
      if (closed) return;
      log(`プラグインの操作: ${error.code ?? 'error'}`);
      const detail = ['compatibility', 'version', 'signature', 'manifest', 'zip', 'limit', 'path', 'hash', 'changed', 'stale'].includes(error.code)
        ? error.message : 'ファイルや保存場所を確かめてください。';
      await dialog.showMessageBox(owner, {type: 'warning', message: 'パックの操作を完了できませんでした', detail, buttons: ['閉じる']});
    }).catch(error => log(error.message)).finally(() => { action = undefined; });
    return {requested: true};
  }

  return {
    async request(input) {
      if (closed) throw unavailable();
      if (input.op === 'catalog') return listing ??= catalog().finally(() => { listing = undefined; });
      if (listing) await listing;
      if (action) throw busy();
      const owner = window();
      if (!owner || closed) throw unavailable();
      if (input.op === 'confirm') {
        const item = snapshots.get(input.snapshotId);
        if (!item || item.archiveSha256 !== input.archiveSha256) throw stale();
        return openAction(owner, async () => {
          const {installed} = await plugins.status();
          try {
            if (await confirmInstall(owner, item, installed)) snapshots.delete(input.snapshotId);
          } catch (error) {
            snapshots.delete(input.snapshotId);
            await plugins.discard(item);
            throw error;
          }
        });
      }
      if (input.op !== 'manage') throw unavailable();
      const {op, ...fields} = input;
      const parsed = plugins.protocol.safeParse(fields);
      if (!parsed.success) throw unavailable();
      const selection = parsed.data;
      return openAction(owner, async () => {
        const {installed, restartRequired} = await plugins.status();
        if (selection.action === 'choose') {
          const chosen = await dialog.showOpenDialog(owner, {title: '追加するファイルを選ぶ', properties: ['openFile'],
            filters: [{name: '機能パック', extensions: ['harnessplugin', 'zip']}]});
          if (chosen.canceled || !chosen.filePaths[0] || closed) return;
          const candidate = await plugins.prepare(chosen.filePaths[0], cancel.signal);
          try { await confirmInstall(owner, candidate, installed); }
          finally { await plugins.discard(candidate); }
          return;
        }
        if (selection.action === 'restart') {
          if (!restartRequired) throw stale();
          if (await confirm(owner, '再起動して使い始めますか？', '再起動する', '編集を保存し、書き出しが終わったことを確かめてください。')) restart();
          return;
        }
        const item = installed.find(pack => pack.id === selection.pluginId && pack.version === selection.version);
        if (!item || selection.action === 'rollback' && item.previousVersion !== selection.previousVersion) throw stale();
        if (selection.action === 'remove') {
          if (await confirm(owner, `${item.name}を外しますか？`, '外す', '次に起動した時から使われなくなります。'))
            await plugins.remove(item.id, item.version);
        } else if (await confirm(owner, `${item.name}を版 ${selection.previousVersion} に戻しますか？`, '前の版に戻す', '変更を使うには再起動が必要です。')) {
          await plugins.rollback(item.id, item.version, selection.previousVersion);
        }
      });
    },
    idle: () => action,
    async close() {
      closed = true;
      cancel.abort();
      await Promise.allSettled([...snapshots.values()].map(item => plugins.discard(item)));
      snapshots.clear();
    },
  };
}

export async function handlePaidPluginMessage(controller, message, send) {
  if (message?.type !== 'paid-plugin' || typeof message.id !== 'string'
    || !/^[0-9a-f-]{36}$/.test(message.id)) return;
  const {id, type, ...operation} = message;
  const reply = {type: 'paid-plugin-reply', id};
  let result;
  try {
    if (!controller) throw unavailable();
    result = {ok: true, result: await controller.request(operation)};
  } catch (error) { result = {ok: false, reason: reasonOf(error)}; }
  send({...reply, ...result});
}
