import {createPublicKey} from 'node:crypto';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {join, relative, sep} from 'node:path';

const blocked = new Promise(() => {});
async function stopAtCheckpoint() {
  const peakBytes = process.resourceUsage().maxRSS * 1024;
  await new Promise((resolve, reject) => process.send({type: 'checkpoint', peakBytes}, error => error ? reject(error) : resolve()));
  await blocked;
}

async function run({repo, root, base, pem, source, operation, checkpoint, version, previousVersion}) {
  const state = join(root, 'state.json'), rename = fs.rename;
  fs.rename = async (from, to) => {
    const stateCommit = to === state, storeCommit = to === join(root, 'store', 'harness.pro', version);
    if (checkpoint === 'before state' && stateCommit) await stopAtCheckpoint();
    await rename(from, to);
    if (checkpoint === 'stored' && storeCommit || checkpoint === 'after state' && stateCommit) await stopAtCheckpoint();
  };
  if (checkpoint === 'extracting') {
    const open = fs.open;
    fs.open = async (path, ...args) => {
      const handle = await open(path, ...args);
      if (typeof path !== 'string') return handle;
      const [staging, , directory, ...name] = relative(root, path).split(sep);
      if (staging === '.staging' && directory === 'payload' && name.join('/') === 'overlay/src/server/proFeatures/startup.ts') {
        const write = handle.write.bind(handle);
        handle.write = async (buffer, offset, length, position) => {
          await write(buffer, offset, Math.min(length, 8), position);
          await stopAtCheckpoint();
        };
      }
      return handle;
    };
  }
  syncBuiltinESMExports();
  const {createPaidPluginRuntime, loadPaidPluginCore} = await import('./paid-plugin-runtime.mjs');
  const service = await createPaidPluginRuntime({base, root, appVersion: '1.0.0', buildId: 'test-build',
    trustedKeys: new Map([['fixture', createPublicKey(pem)]]), loadCore: () => loadPaidPluginCore(repo),
    async copyFile(...args) {
      await fs.copyFile(...args);
      if (checkpoint === 'building') await stopAtCheckpoint();
    },
  });
  if (operation === 'remove') await service.remove('harness.pro', version);
  else if (operation === 'rollback') {
    await service.rollback('harness.pro', version, previousVersion);
  } else if (operation !== 'restart') {
    const candidate = await service.prepare(source);
    if (checkpoint === 'prepared') await stopAtCheckpoint();
    await service.install(candidate);
  }
  if (checkpoint === 'building' || checkpoint === 'trial') await service.begin(await service.plan());
  if (checkpoint === 'trial') await stopAtCheckpoint();
  throw new Error('The requested checkpoint was never reached');
}

if (process.send) {
  process.once('disconnect', () => process.exit(1));
  process.on('message', input => {
    void run(input).catch(error => {
      process.send({type: 'failure', message: error.stack ?? String(error)}, () => process.exit(1));
    });
  });
}
