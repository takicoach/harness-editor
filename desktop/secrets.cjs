// 合言葉の保存（main の側）。safeStorage で暗号化して userData/secrets/<名前>.bin（0600）に置く。値はログに出さない。
const {join} = require('node:path');
const NAME = /^[a-z0-9-]{1,40}$/;
exports.handleSecretMessage = (message, {safeStorage, dir, fs}) => {
  if (!message || message.type !== 'secret' || typeof message.id !== 'string') return null;
  const reply = patch => ({type: 'secret-reply', id: message.id, ...patch});
  if (typeof message.name !== 'string' || !NAME.test(message.name) || !['get', 'set', 'remove'].includes(message.op)) return reply({ok: false, error: 'invalid'});
  const file = join(dir, `${message.name}.bin`);
  try {
    if (message.op === 'remove') { fs.rmSync(file, {force: true}); return reply({ok: true}); }
    if (message.op === 'get') return reply({ok: true, value: fs.existsSync(file) && safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(fs.readFileSync(file)) : null});
    if (typeof message.value !== 'string' || message.value.length === 0 || message.value.length > 4096) return reply({ok: false, error: 'invalid'});
    if (!safeStorage.isEncryptionAvailable()) return reply({ok: false, error: 'unavailable'});
    fs.mkdirSync(dir, {recursive: true, mode: 0o700});
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, safeStorage.encryptString(message.value), {mode: 0o600});
    fs.renameSync(temporary, file);
    return reply({ok: true});
  } catch { return reply({ok: false, error: 'failed'}); }
};
