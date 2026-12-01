import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SchemaError, emptyState, runOnce, validateNormalizedReading } from '../src/core.mjs';
import { PRIMARY_SIGNAL, AUX_SIGNALS, SOURCE_NAME, PATHS } from '../src/signals.mjs';
import { normalizeFrankfurter, fetchSignal } from '../src/live-source.mjs';
import { runAll } from '../scripts/fetch-live.mjs';

const FETCHED_AT = '2026-12-01T03:05:00.000Z';
const NOW = () => new Date(FETCHED_AT);
const JPY = AUX_SIGNALS.find((s) => s.signal_id === 'krw-per-100jpy');

function body(base, krw, over = {}) {
  return { amount: 1.0, base, date: '2026-11-30', rates: { KRW: krw }, ...over };
}

function reply(status, payload, headers = {}) {
  return async () => ({
    status,
    headers: new Headers(headers),
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
  });
}

async function run(fetchImpl, opts = {}) {
  const live = await fetchSignal(PRIMARY_SIGNAL, { fetchImpl, now: NOW, ...opts });
  const { state, result } = runOnce(emptyState(), {
    transport: live.transport, body: live.body, normalize: live.normalize, at: live.at, origin: 'live',
  });
  return { live, state, result };
}

test('normalizeFrankfurter converts USD and passes validation', () => {
  const r = normalizeFrankfurter(PRIMARY_SIGNAL, body('USD', 1330.89), { fetchedAt: FETCHED_AT });
  assert.equal(r.signal_id, 'krw-per-usd');
  assert.equal(r.normalized_value, 1330.89);
  assert.equal(r.unit, PRIMARY_SIGNAL.unit);
  assert.equal(r.source_name, SOURCE_NAME);
  assert.equal(r.source_url, PRIMARY_SIGNAL.url);
  assert.equal(r.source_time, '2026-11-30T15:00:00.000Z');
  assert.equal(r.fetched_at, FETCHED_AT);
  assert.equal(r.record_timezone, 'Asia/Seoul');
  assert.equal(r.record_date, '2026-12-01');
  assert.equal(validateNormalizedReading(r), r);
});

test('normalizeFrankfurter converts JPY to KRW per 100 yen', () => {
  const r = normalizeFrankfurter(JPY, body('JPY', 8.3369), { fetchedAt: FETCHED_AT });
  assert.equal(r.signal_id, 'krw-per-100jpy');
  assert.equal(r.normalized_value, 833.69);
  assert.equal(r.unit, JPY.unit);
  assert.equal(r.source_time, '2026-11-30T15:00:00.000Z');
  assert.equal(validateNormalizedReading(r), r);
});

test('normalizeFrankfurter rejects bad shapes with SchemaError', () => {
  const opts = { fetchedAt: FETCHED_AT };
  const bad = [
    body('EUR', 1330.89),
    body('USD', '1330.89'),
    { amount: 1, base: 'USD', date: '2026-11-30', rates: {} },
    { amount: 1, base: 'USD', date: '2026-11-30' },
    body('USD', 1330.89, { date: '2026/11/30' }),
    body('USD', 1330.89, { date: undefined }),
    body('USD', 1330.89, { amount: 2 }),
    body('USD', Number.NaN),
    null,
    [],
  ];
  for (const b of bad) assert.throws(() => normalizeFrankfurter(PRIMARY_SIGNAL, b, opts), SchemaError);
});

test('fetchSignal 200 -> fresh/none, stores value', async () => {
  const { live, state, result } = await run(reply(200, body('USD', 1330.89)));
  assert.equal(live.transport.mode, 'http');
  assert.equal(live.raw.http_status, 200);
  assert.equal(live.raw.request_url, PRIMARY_SIGNAL.url);
  assert.equal(result.ok, true);
  assert.equal(state.status.freshness, 'fresh');
  assert.equal(state.status.error_code, 'none');
  assert.equal(state.current_reading.normalized_value, 1330.89);
});

for (const status of [401, 403]) {
  test(`fetchSignal ${status} -> auth`, async () => {
    const { state } = await run(reply(status, { error: true }));
    assert.equal(state.status.error_code, 'auth');
    assert.equal(state.status.freshness, 'stale');
  });
}

test('fetchSignal 429 with retry-after -> rate_limit', async () => {
  const { live, state } = await run(reply(429, { error: true }, { 'Retry-After': '60' }));
  assert.equal(live.transport.headers['retry-after'], '60');
  assert.equal(state.status.error_code, 'rate_limit');
  assert.equal(state.last_run.retry_after_seconds, 60);
});

test('fetchSignal network exception -> offline', async () => {
  const { live, state } = await run(async () => { throw new TypeError('fetch failed'); });
  assert.equal(live.transport.mode, 'offline');
  assert.equal(state.status.error_code, 'offline');
});

test('fetchSignal deadline exceeded -> timeout', async () => {
  const slow = (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
  const { live, state } = await run(slow, { deadlineMs: 20 });
  assert.equal(live.transport.mode, 'timeout');
  assert.equal(state.status.error_code, 'timeout');
});

test('fetchSignal broken JSON -> schema_error', async () => {
  const { live, state } = await run(reply(200, '{not json'));
  assert.equal(live.body, null);
  assert.equal(state.status.error_code, 'schema_error');
});

test('runAll writes state/raw per signal; aux 429 does not affect primary', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fxtest-'));
  try {
    const fetchImpl = async (url) => {
      if (url === PRIMARY_SIGNAL.url) return reply(200, body('USD', 1330.89))();
      if (url === JPY.url) return reply(429, { error: true }, { 'retry-after': '60' })();
      return reply(200, body('CNY', 187.12))();
    };
    const outcomes = await runAll({ dataDir: dir, fetchImpl, now: NOW });
    assert.equal(outcomes.length, 3);

    const primary = JSON.parse(await readFile(path.join(dir, PATHS.primaryState), 'utf8'));
    assert.equal(primary.status.freshness, 'fresh');
    assert.equal(primary.status.error_code, 'none');
    assert.equal(primary.current_reading.normalized_value, 1330.89);
    const raw = JSON.parse(await readFile(path.join(dir, PATHS.primaryRaw('2026-12-01')), 'utf8'));
    assert.equal(raw.http_status, 200);

    const jpy = JSON.parse(await readFile(path.join(dir, PATHS.auxState('krw-per-100jpy')), 'utf8'));
    assert.equal(jpy.status.freshness, 'stale');
    assert.equal(jpy.status.error_code, 'rate_limit');
    await assert.rejects(access(path.join(dir, PATHS.auxRaw('krw-per-100jpy', '2026-12-01'))));

    const cny = JSON.parse(await readFile(path.join(dir, PATHS.auxState('krw-per-cny')), 'utf8'));
    assert.equal(cny.status.freshness, 'fresh');
    assert.equal(cny.current_reading.normalized_value, 187.12);
    await access(path.join(dir, PATHS.auxRaw('krw-per-cny', '2026-12-01')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
