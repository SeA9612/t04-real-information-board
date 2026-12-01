// 실제 조회: 주 지표 1개 + 보조 지표들. 신호마다 state 읽기 → 조회 → core.runOnce → state 저장(+성공 시 raw 저장).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyState, runOnce } from '../src/core.mjs';
import { fetchSignal } from '../src/live-source.mjs';
import { PRIMARY_SIGNAL, AUX_SIGNALS, PATHS } from '../src/signals.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const o = { dataDir: PROJECT_ROOT };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--data-dir') o.dataDir = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!o.dataDir) throw new Error('missing argument value');
  return path.resolve(o.dataDir);
}

async function loadState(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    if (e && e.code === 'ENOENT') return emptyState();
    throw e;
  }
}

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function runSignal(signal, stateRel, rawRelFn, { dataDir, fetchImpl, now }) {
  const stateFile = path.join(dataDir, stateRel);
  const before = await loadState(stateFile);
  const live = await fetchSignal(signal, { fetchImpl, now });
  const { state, result } = runOnce(before, {
    transport: live.transport, body: live.body, normalize: live.normalize, at: live.at, origin: 'live',
  });
  await writeJson(stateFile, state);
  let line;
  if (result.ok) {
    await writeJson(path.join(dataDir, rawRelFn(result.reading.record_date)), live.raw);
    line = `[${signal.signal_id}] ok status=${state.status.freshness}/${state.status.error_code} record_date=${result.reading.record_date} value=${result.reading.normalized_value} unit=${result.reading.unit} fetched_at=${result.reading.fetched_at}`;
  } else {
    line = `[${signal.signal_id}] failure status=${state.status.freshness}/${state.status.error_code} http_status=${result.http_status ?? '-'} fetched_at=${live.at} detail=${result.detail ?? '-'}`;
  }
  return { signal_id: signal.signal_id, ok: result.ok, state, result, line };
}

/** 모든 신호를 한 번씩 조회한다. 보조 지표의 예외는 주 지표에 영향을 주지 않는다. */
export async function runAll({ dataDir = PROJECT_ROOT, fetchImpl = fetch, now = () => new Date() } = {}) {
  const ctx = { dataDir: path.resolve(dataDir), fetchImpl, now };
  const outcomes = [];
  outcomes.push(await runSignal(PRIMARY_SIGNAL, PATHS.primaryState, (d) => PATHS.primaryRaw(d), ctx));
  for (const signal of AUX_SIGNALS) {
    try {
      outcomes.push(await runSignal(signal, PATHS.auxState(signal.signal_id), (d) => PATHS.auxRaw(signal.signal_id, d), ctx));
    } catch (e) {
      outcomes.push({ signal_id: signal.signal_id, ok: false, error: e, line: `[${signal.signal_id}] error ${e && e.message ? e.message : e}` });
    }
  }
  return outcomes;
}

async function main() {
  const dataDir = parseArgs(process.argv.slice(2));
  const outcomes = await runAll({ dataDir });
  for (const o of outcomes) console.log(o.line);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
