// Repo checks (run by .github/workflows/checks.yml): syntax of every source file, then the unit tests.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const run = (args) => execFileSync(process.execPath, args, { stdio: 'inherit' });
for (const dir of ['src', 'tools']) {
  for (const f of readdirSync(dir).filter((n) => /\.m?js$/.test(n))) run(['--check', `${dir}/${f}`]);
}
const tests = readdirSync('test').filter((n) => n.endsWith('.test.mjs')).map((n) => `test/${n}`);
run(['--no-warnings', '--test', ...tests]);
