import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, applySuccess } from '../src/core.mjs';
import { fetchSignal, liveView, withPreviousDay } from '../src/live-source.mjs';
import { PRIMARY_SIGNAL } from '../src/signals.mjs';
import { overviewHtml, footerSourceHtml } from '../src/render.mjs';

// 합성 값만 사용한다.
const ok = (krw, date) => async () => new Response(JSON.stringify({ amount: 1, base: 'USD', date, rates: { KRW: krw } }), { status: 200 });
const get = (fetchImpl) => fetchSignal(PRIMARY_SIGNAL, { fetchImpl, now: () => new Date('2026-08-26T01:00:00Z') });

function storedState() {
  const reading = {
    signal_id: PRIMARY_SIGNAL.signal_id, normalized_value: 105, unit: PRIMARY_SIGNAL.unit, source_name: 'test',
    source_url: PRIMARY_SIGNAL.url, source_time: null, fetched_at: '2026-08-24T03:00:00.000Z',
    record_timezone: 'Asia/Seoul', record_date: '2026-08-24',
  };
  return applySuccess(emptyState(), reading);
}

test('화면 값: 조회 성공이면 저장 기록 대신 최신값을 보이고 저장 상태는 그대로다', async () => {
  const stored = storedState();
  const before = structuredClone(stored);
  const view = withPreviousDay(liveView(await get(ok(120, '2026-08-25')), stored), '2026-08-25',
    [{ date: '2026-08-24', value: 110 }, { date: '2026-08-25', value: 120 }]);
  const html = overviewHtml(view);
  assert.match(html, /data-testid="board-value" data-raw-value="120"/);
  assert.match(html, /직전 영업일 대비 \+10 KRW\/USD/);
  assert.match(html, /ECB 기준일 2026-08-25/);
  assert.match(footerSourceHtml(view), /저장 기록 아님/);
  assert.deepEqual(stored, before);
});

test('화면 값: 조회 실패면 저장 기록을 남기고 stale로 표시한다', async () => {
  const view = liveView(await get(async () => { throw new Error('down'); }), storedState());
  assert.equal(view.status.freshness, 'stale');
  assert.equal(view.status.error_code, 'offline');
  assert.equal(view.current_reading.normalized_value, 105);
  assert.match(overviewHtml(view), /저장 기록 2026-08-24 값/);
});

test('화면 값: 성공 뒤 실패면 직전 최신값을 유지한다', async () => {
  const first = liveView(await get(ok(120, '2026-08-25')), storedState());
  const view = liveView(await get(async () => new Response('{}', { status: 429 })), first);
  assert.equal(view.current_reading.normalized_value, 120);
  assert.equal(view.status.error_code, 'rate_limit');
  assert.match(overviewHtml(view), /마지막 조회값 · ECB 기준일 2026-08-25/);
});
