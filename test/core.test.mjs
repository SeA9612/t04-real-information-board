import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  emptyState, replayFixture, checkExpected, runOnce, applySuccess, evaluateResponse,
  validateNormalizedReading, kstDate, decimalSub, compareWithPrevious, latestComparison,
  ERROR_CODES, ERROR_INFO,
} from '../src/core.mjs';

const ASSETS = new URL('../t04-assets/', import.meta.url);
const readBytes = (rel) => readFileSync(new URL(rel, ASSETS));
const readJson = (rel) => JSON.parse(readBytes(rel).toString('utf8'));
const fx = (name) => readJson(`fixtures/${name}.json`);

function play(names) {
  let state = emptyState();
  const steps = [];
  for (const n of names) {
    const fixture = fx(n);
    const { state: next, result } = replayFixture(state, fixture);
    steps.push({ name: n, fixture, state: next, result, check: checkExpected(next, fixture.expected) });
    state = next;
  }
  return { state, steps };
}

const baseReading = (over = {}) => ({
  signal_id: 'synthetic-signal',
  normalized_value: 10,
  unit: 'pt',
  source_name: 'synthetic',
  source_url: 'https://fixtures.example.invalid/x',
  source_time: null,
  fetched_at: '2026-08-24T00:00:00.000Z',
  record_timezone: 'Asia/Seoul',
  record_date: '2026-08-24',
  ...over,
});

test('정상 시퀀스 D1-A -> D1-B -> D2', () => {
  const { steps } = play(['normal-d1-a', 'normal-d1-b', 'normal-d2']);
  for (const s of steps) assert.equal(s.check.pass, true, `${s.name}: ${JSON.stringify(s.check.checks)}`);
  const [a, b, d2] = steps;
  assert.equal(b.state.daily_readings.length, 1);
  assert.equal(b.state.daily_readings[0].record_id, a.state.daily_readings[0].record_id);
  assert.equal(b.state.daily_readings[0].normalized_value, 105);
  assert.equal(d2.state.daily_readings.length, 2);
  assert.equal(d2.state.last_delta, 15);
  assert.equal(d2.state.last_comparison.difference, 15);
  assert.equal(d2.state.last_comparison.direction, 'increase');
  assert.equal(d2.state.last_comparison.state, 'comparable');
  assert.equal(latestComparison(d2.state).difference, 15);
});

const FAILS = [
  ['timeout', 'timeout'],
  ['auth-401', 'auth'],
  ['rate-429', 'rate_limit'],
  ['offline', 'offline'],
  ['schema-break', 'schema_error'],
];

for (const [name, code] of FAILS) {
  test(`실패 ${name}: stale/${code}, 마지막 정상값 보존`, () => {
    const { steps } = play(['normal-d1-a', 'normal-d1-b', name]);
    const before = steps[1].state;
    const f = steps[2];
    assert.equal(f.check.pass, true, JSON.stringify(f.check.checks));
    assert.equal(f.result.ok, false);
    assert.equal(f.state.status.freshness, 'stale');
    assert.equal(f.state.status.error_code, code);
    assert.equal(f.state.daily_readings.length, 1);
    assert.equal(f.state.current_reading.normalized_value, 105);
    assert.deepEqual(f.state.daily_readings, before.daily_readings);
    assert.equal(f.state.last_run.outcome, 'failure');
    assert.equal(f.state.last_run.error_code, code);
    if (name === 'rate-429') assert.strictEqual(f.state.last_run.retry_after_seconds, 60);
  });
}

test('실패 5종의 error_code는 서로 모두 다르다', () => {
  const codes = FAILS.map(([name]) => play(['normal-d1-a', 'normal-d1-b', name]).state.status.error_code);
  assert.equal(new Set(codes).size, 5);
  assert.deepEqual([...codes].sort(), [...ERROR_CODES].sort());
  for (const c of ERROR_CODES) assert.ok(ERROR_INFO[c] && ERROR_INFO[c].label && ERROR_INFO[c].next);
});

test('회복: TIMEOUT 뒤 RECOVER-D2 (criterion-registry C19와 대조)', () => {
  const find = (o) => {
    if (o && typeof o === 'object') {
      if (o.expected_recovery_transition) return o.expected_recovery_transition;
      for (const v of Object.values(o)) { const r = find(v); if (r) return r; }
    }
    return null;
  };
  const t = find(readJson('criterion-registry.json'));
  assert.ok(t, 'expected_recovery_transition not found');
  assert.equal(t.failure_fixture_id, fx('timeout').fixture_id);
  assert.equal(t.recovery_fixture_id, fx('recover-d2').fixture_id);

  const { steps } = play(['normal-d1-a', 'normal-d1-b', 'timeout', 'recover-d2']);
  const before = steps[2].state;
  const after = steps[3].state;
  assert.equal(before.status.freshness, t.before_retry.freshness);
  assert.equal(before.status.error_code, t.before_retry.error_code);
  assert.equal(before.daily_readings.length, t.before_retry.daily_row_count);
  assert.equal(before.current_reading.normalized_value, t.before_retry.last_good_value);
  assert.equal(before.current_reading.record_date, t.before_retry.record_date);

  assert.equal(after.status.freshness, t.after_retry.freshness);
  assert.equal(after.status.error_code, t.after_retry.error_code);
  assert.equal(after.daily_readings.length, t.after_retry.daily_row_count);
  assert.equal(after.daily_readings.filter((r) => r.record_date === t.after_retry.record_date).length, t.after_retry.new_next_date_rows);
  assert.equal(after.current_reading.normalized_value, t.after_retry.stored_value);
  assert.equal(after.current_reading.record_date, t.after_retry.record_date);
  assert.equal(steps[3].check.pass, true);
});

test('합성 시계: 같은 KST 날짜 3회 성공은 1행, 다음 날짜는 새 행', () => {
  let state = emptyState();
  const times = ['2026-08-24T00:00:00Z', '2026-08-24T05:00:00Z', '2026-08-24T14:59:59Z'];
  times.forEach((t, i) => {
    state = applySuccess(state, baseReading({ fetched_at: t, normalized_value: 10 + i, record_date: kstDate(t) }));
  });
  assert.equal(state.daily_readings.length, 1);
  assert.equal(state.daily_readings[0].update_count, 3);
  assert.equal(state.daily_readings[0].normalized_value, 12);
  assert.equal(state.daily_readings[0].first_fetched_at, times[0]);
  assert.equal(state.daily_readings[0].last_fetched_at, times[2]);

  const t4 = '2026-08-24T15:00:00Z';
  state = applySuccess(state, baseReading({ fetched_at: t4, normalized_value: 20, record_date: kstDate(t4) }));
  assert.equal(state.daily_readings.length, 2);
  assert.equal(state.daily_readings[1].record_date, '2026-08-25');
  assert.equal(state.last_delta, 8);
});

test('KST 자정 경계', () => {
  assert.equal(kstDate('2026-08-24T14:59:59Z'), '2026-08-24');
  assert.equal(kstDate('2026-08-24T15:00:00Z'), '2026-08-25');
});

test('검증: 스키마 위반은 schema_error, 인증/그 외 상태 코드 분류', () => {
  const ok = { mode: 'http', status: 200, headers: {} };
  const run = (body, transport = ok) => evaluateResponse({ transport, body });

  assert.equal(run(baseReading()).ok, true);
  assert.equal(run(baseReading({ normalized_value: '105' })).error_code, 'schema_error');
  assert.equal(run({ ...baseReading(), extra: 1 }).error_code, 'schema_error');
  assert.equal(run(baseReading({ source_url: 'http://fixtures.example.invalid/x' })).error_code, 'schema_error');
  assert.equal(run(baseReading({ record_date: '2026-08-25' })).error_code, 'schema_error');
  assert.throws(() => validateNormalizedReading(baseReading({ normalized_value: '105' })));

  assert.equal(run(null, { mode: 'http', status: 401 }).error_code, 'auth');
  assert.equal(run(null, { mode: 'http', status: 403 }).error_code, 'auth');
  const e500 = run(null, { mode: 'http', status: 500 });
  assert.equal(e500.error_code, 'schema_error');
  assert.equal(e500.http_status, 500);
  assert.equal(run(null, { mode: 'http', status: 429, headers: { 'Retry-After': '60' } }).retry_after_seconds, 60);
});

test('runOnce도 같은 판정과 저장을 쓴다', () => {
  const { state, result } = runOnce(emptyState(), {
    transport: { mode: 'http', status: 200, headers: {} }, body: baseReading(), at: '2026-08-24T00:00:00Z', origin: 'test',
  });
  assert.equal(result.ok, true);
  assert.equal(state.daily_readings.length, 1);
  assert.equal(compareWithPrevious(state.daily_readings, state.current_reading).state, 'insufficient');
});

test('decimalSub 부동소수 오차 제거', () => {
  assert.strictEqual(decimalSub(3.2, 1.5), 1.7);
  assert.strictEqual(decimalSub(-0.4, 1.1), -1.5);
});

test('공개 자료 무결성: asset-manifest sha256/bytes', () => {
  const m = readJson('asset-manifest.json');
  assert.equal(m.package_id, 'aleph-t04-real-information-board-public-contract-v2');
  assert.ok(m.files.length > 0);
  for (const f of m.files) {
    const buf = readBytes(f.path);
    assert.equal(buf.length, f.bytes, `${f.path} bytes`);
    assert.equal(createHash('sha256').update(buf).digest('hex'), f.sha256, `${f.path} sha256`);
  }
});

test('fixture 원본은 재생 전후 변형되지 않는다', () => {
  const names = ['normal-d1-a', 'normal-d1-b', 'normal-d2', 'timeout', 'auth-401', 'rate-429', 'offline', 'schema-break', 'recover-d2'];
  for (const n of names) {
    const fixture = fx(n);
    const snapshot = structuredClone(fixture);
    const first = replayFixture(emptyState(), fx('normal-d1-a')).state;
    const { state: next } = replayFixture(first, fixture);
    checkExpected(next, fixture.expected);
    assert.deepEqual(fixture, snapshot, `${n} mutated`);
  }
});
