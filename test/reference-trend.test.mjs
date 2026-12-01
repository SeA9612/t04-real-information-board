import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, applySuccess, SchemaError } from '../src/core.mjs';
import { PRIMARY_SIGNAL, AUX_SIGNALS } from '../src/signals.mjs';
import { dailyUrl, dailyPoints, barsCardHtml } from '../src/render.mjs';

const body = { rates: { '2026-11-02': { KRW: 9.5 }, '2026-10-30': { KRW: 9.25 } } };

test('일별 참고 추이: KST 오늘부터 30일 전까지 조회한다', () => {
  // 2026-11-30T16:00Z = KST 12-01
  assert.equal(dailyUrl(PRIMARY_SIGNAL, new Date('2026-11-30T16:00:00Z')),
    'https://api.frankfurter.dev/v1/2026-11-01..2026-12-01?base=USD&symbols=KRW');
});

test('일별 참고 추이: 날짜순 정렬, 100엔 배수 적용, 형식 오류는 SchemaError', () => {
  assert.deepEqual(dailyPoints(body, AUX_SIGNALS[0]),
    [{ date: '2026-10-30', value: 925 }, { date: '2026-11-02', value: 950 }]);
  assert.throws(() => dailyPoints({ rates: { '2026-11-02': { KRW: '9.5' } } }, PRIMARY_SIGNAL), SchemaError);
  assert.throws(() => dailyPoints({}, PRIMARY_SIGNAL), SchemaError);
});

test('일별 화면: 참고 추이 표시를 붙이고 저장 상태는 바꾸지 않는다', () => {
  const state = emptyState();
  const before = structuredClone(state);
  const data = dailyPoints(body, PRIMARY_SIGNAL);
  const html = barsCardHtml({ [PRIMARY_SIGNAL.signal_id]: state }, PRIMARY_SIGNAL.signal_id,
    { period: 'daily', daily: { [PRIMARY_SIGNAL.signal_id]: { status: 'ok', data } } });
  assert.match(html, /저장된 일별 기록 아님/);
  assert.equal(html.match(/class="bar-col"/g).length, 2);
  assert.doesNotMatch(html, /bars-formula/);
  assert.deepEqual(state, before);
});

test('일별 화면: 조회 실패여도 저장 기록 전일 대비 계산식은 남는다', () => {
  const reading = (day, value) => ({
    signal_id: PRIMARY_SIGNAL.signal_id, normalized_value: value, unit: PRIMARY_SIGNAL.unit,
    source_name: 'test', source_url: PRIMARY_SIGNAL.source_url, source_time: null,
    fetched_at: `${day}T03:00:00.000Z`, record_timezone: 'Asia/Seoul', record_date: day,
  });
  const state = applySuccess(applySuccess(emptyState(), reading('2026-08-24', 105)), reading('2026-08-25', 120));
  const html = barsCardHtml({ [PRIMARY_SIGNAL.signal_id]: state }, PRIMARY_SIGNAL.signal_id,
    { period: 'daily', daily: { [PRIMARY_SIGNAL.signal_id]: { status: 'error', error: { code: 'offline' } } } });
  assert.match(html, /data-testid="daily-error"/);
  assert.match(html, /data-action="ref-retry"/);
  assert.match(html, /저장 기록 비교 · 08-25 120\.00 − 08-24 105\.00/);
});
