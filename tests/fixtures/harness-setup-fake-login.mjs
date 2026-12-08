#!/usr/bin/env node
// 通し確認（scripts/harness-setup-server-check.ts）用の偽の Claude Code。ログインの命令だけをまねる（ブラウザは開かない）。
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('9.9.9 (fake)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'login') {
  console.log('Opening browser to sign in…');
  console.log('If the browser didn\'t open, visit: \x1b]8;;https://example.invalid/oauth/authorize?code=true&state=fake\x1b\\https://example.invalid/oauth/authorize?code=true&state=fake\x1b]8;;\x1b\\');
  process.stdout.write('Paste code here if prompted > ');
  setTimeout(() => process.exit(args.includes('--claudeai') ? 0 : 3), Number(process.env.HARNESS_FAKE_LOGIN_MS ?? 2500));
} else { console.log('fake'); process.exit(0); }
