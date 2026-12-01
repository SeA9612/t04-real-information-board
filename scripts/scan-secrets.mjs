// 비밀키·개인정보 패턴 검사: 작업 트리(추적+미추적 파일)와 git 기록 전체.
// 패턴 정의 줄은 줄 끝의 제외 표식으로 검사에서 빠진다(작업 트리와 git 기록 모두).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const SKIP = 'scan:' + 'ignore';
const PATTERNS = [
  ['github-token', /gh[pousr]_[A-Za-z0-9]{20,}/], // scan:ignore
  ['github-pat', /github_pat_/], // scan:ignore
  ['sk-key', /sk-[A-Za-z0-9]{20,}/], // scan:ignore
  ['aws-key', /AKIA[0-9A-Z]{16}/], // scan:ignore
  ['google-key', /AIza[0-9A-Za-z_-]{35}/], // scan:ignore
  ['slack-token', /xox[baprs]-/], // scan:ignore
  ['private-key', /-----BEGIN .*PRIVATE KEY-----/], // scan:ignore
  ['generic-secret', /(api[_-]?key|secret|token|password)\s*[:=]\s*['"][^'"]{8,}/i], // scan:ignore
  ['pii-gmail', /@gmail\.com/], // scan:ignore
  ['pii-userpath', /C:\\Users\\/], // scan:ignore
];

function git(args) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 512 });
  if (r.error) throw r.error;
  return r.status === 0 ? r.stdout : '';
}

function hits(line) {
  if (line.includes(SKIP)) return [];
  return PATTERNS.filter(([, re]) => re.test(line)).map(([name]) => name);
}

const found = { tree: [], history: [] };

const files = new Set([
  ...git(['ls-files']).split('\n'),
  ...git(['ls-files', '--others', '--exclude-standard']).split('\n'),
].filter(Boolean));

for (const f of files) {
  if (/(^|\/)(node_modules|\.git)\//.test(f)) continue;
  let buf;
  try { buf = readFileSync(f); } catch { continue; }
  if (buf.includes(0)) continue; // 바이너리 제외
  buf.toString('utf8').split(/\r?\n/).forEach((line, i) => {
    for (const name of hits(line)) found.tree.push(`${f}:${i + 1} [${name}]`);
  });
}

const log = git(['log', '-p', '--all', '--no-color']);
let commit = '-';
let file = '-';
for (const line of log.split('\n')) {
  if (line.startsWith('commit ')) { commit = line.slice(7, 19); continue; }
  if (line.startsWith('+++ b/')) { file = line.slice(6); continue; }
  for (const name of hits(line)) found.history.push(`${commit} ${file} [${name}]`);
}

for (const x of found.tree) console.log(`작업트리: ${x}`);
for (const x of found.history) console.log(`git 기록: ${x}`);
console.log(`작업트리 ${found.tree.length}건 / git 기록 ${found.history.length}건`);
process.exit(found.tree.length + found.history.length > 0 ? 1 : 0);
