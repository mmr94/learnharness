#!/usr/bin/env node
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';
import { createAccountStore } from './accounts.mjs';

const HELP = `LearnHarness private accounts\n\nnode gateway/cli.mjs <add|set-password|disable|enable|list> --file /private/users.json [options]\n\nadd:          --id <stable-id> --username <login> --port <4109|4200-4299>\nset-password: --id <stable-id>\ndisable:      --id <stable-id>\nenable:       --id <stable-id>\n\nPasswords are read twice from a masked terminal, or once with --password-stdin.\nNever pass a password as a command-line argument. Passwords require at least 12 characters.\nThe file stores only scrypt hashes. Password changes and disable/enable revoke prior sessions.\n`;
function parse(argv) {
  const [command, ...args] = argv;
  if (command === '--help' || command === '-h' || !command) return { help: true };
  if (!['add', 'set-password', 'disable', 'enable', 'list'].includes(command)) throw new Error('Unknown account command. Use --help.');
  const options = { command, file: process.env.LH_USERS_FILE ?? '/accounts/users.json', passwordStdin: false };
  const names = new Map([['--file', 'file'], ['--filepath', 'file'], ['--id', 'id'], ['--username', 'username'], ['--port', 'port']]);
  const seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--password-stdin') { if (seen.has('passwordStdin')) throw new Error('Duplicate account option.'); options.passwordStdin = true; seen.add('passwordStdin'); continue; }
    const key = names.get(argument);
    if (!key || seen.has(key) || args[index + 1] === undefined || args[index + 1].startsWith('--')) throw new Error('Invalid account option. Use --help; passwords must not be command-line arguments.');
    options[key] = args[++index]; seen.add(key);
  }
  if (!path.isAbsolute(options.file)) throw new Error('The users file path must be absolute.');
  if (command !== 'list' && !options.id) throw new Error('A stable user ID is required.');
  if (command === 'add' && (!options.username || !options.port)) throw new Error('Username and runtime port are required.');
  if (options.port !== undefined && !/^[0-9]+$/.test(options.port)) throw new Error('Invalid runtime port.');
  if (command !== 'add' && (options.username !== undefined || options.port !== undefined) || !['add', 'set-password'].includes(command) && options.passwordStdin) throw new Error('Option is not valid for this account command.');
  return options;
}
async function readPassword(stdin, stderr, fromStdin) {
  if (fromStdin) {
    let text = '';
    for await (const chunk of stdin) {
      text += chunk.toString('utf8');
      if (Buffer.byteLength(text) > 1026) throw new Error('Password input is too large.');
    }
    return text.replace(/\r?\n$/, '');
  }
  if (!stdin.isTTY || !stderr.isTTY) throw new Error('Use a terminal or explicitly provide --password-stdin.');
  const quiet = new Writable({ write(_chunk, _encoding, complete) { complete(); } });
  const input = createInterface({ input: stdin, output: quiet, terminal: true });
  const cancellation = new AbortController();
  input.on('SIGINT', () => cancellation.abort());
  try {
    stderr.write('Password: ');
    const password = await input.question('', { signal: cancellation.signal }); stderr.write('\nConfirm password: ');
    const confirmation = await input.question('', { signal: cancellation.signal }); stderr.write('\n');
    if (password !== confirmation) throw new Error('Passwords do not match.');
    return password;
  } finally { input.close(); }
}

export async function runAccountCli(argv, { stdin = process.stdin, stdout = process.stdout, stderr = process.stderr } = {}) {
  const options = parse(argv);
  if (options.help) { stdout.write(HELP); return; }
  const store = createAccountStore(options.file, { allowMissing: options.command === 'add' });
  if (options.command === 'list') { stdout.write(`${JSON.stringify(store.list(), null, 2)}\n`); return; }
  if (options.command === 'disable' || options.command === 'enable') {
    const result = store.setEnabled(options.id, options.command === 'enable');
    stdout.write(`${result.id}: ${result.enabled ? 'enabled' : 'disabled'}\n`); return;
  }
  const password = await readPassword(stdin, stderr, options.passwordStdin);
  const result = options.command === 'add'
    ? await store.add({ id: options.id, username: options.username, upstreamPort: Number(options.port), password })
    : await store.setPassword(options.id, password);
  stdout.write(`${result.id}: ${options.command === 'add' ? 'created' : 'password updated'}\n`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runAccountCli(process.argv.slice(2)).catch(error => { process.stderr.write(`${error instanceof Error ? error.message : 'Account operation failed.'}\n`); process.exitCode = 1; });
}
