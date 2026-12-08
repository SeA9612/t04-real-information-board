// 화면 문자열 생성(순수 함수) + 얇은 DOM 연결. import 시점에는 DOM을 건드리지 않는다.
import { ERROR_INFO, SchemaError, formatKst, kstDate, formatDifference, latestComparison, compareWithPrevious, emptyState } from './core.mjs';
import { PRIMARY_SIGNAL, AUX_SIGNALS, PATHS } from './signals.mjs';

export const TZ_LABEL = 'Asia/Seoul (KST, UTC+9)';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** 외부 값은 반드시 이 함수를 거쳐 HTML에 넣는다. */
export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

/** http(s) 주소만 링크로 만든다(javascript: 등 차단). */
function safeLink(url) {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`;
  }
  return esc(url ?? '-');
}

/** 천 단위 구분(예: 1330.89 → "1,330.89"). 소수부는 문자열 그대로 둔다. */
export function groupDigits(value) {
  const s = String(value ?? '');
  const m = /^(-?)(\d+)(\.\d+)?$/.exec(s);
  if (!m) return s;
  return `${m[1]}${m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${m[3] ?? ''}`;
}

/** 출처 시각(ISO) → 프랑크푸르트(Europe/Berlin) 날짜. raw 파일이 없을 때만 대체로 쓴다. */
export function berlinDate(iso) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  } catch { return null; }
}

const FX_DIRECTION = { increase: '상승', decrease: '하락', unchanged: '변화 없음' };
const FX_DIRECTION_NOTE = { increase: '원화 약세', decrease: '원화 강세', unchanged: '' };

function timeCell(iso) {
  if (iso == null) return '-';
  let k;
  try { k = formatKst(iso); } catch { k = '(해석 불가)'; }
  return `${esc(k)}<small class="iso">${esc(iso)}</small>`;
}

/** 환율용 출처 시각(푸터 한 줄): KST + ECB 기준일 설명. */
function ecbTimeText(iso, ecbDate) {
  if (iso == null) return '-';
  let k;
  try { k = formatKst(iso); } catch { k = '(해석 불가)'; }
  const date = ecbDate || berlinDate(iso) || '-';
  return `${k} (ECB 기준일 ${date}, 프랑크푸르트 16:00 고시)`;
}

function compareHtml(state, opts = {}) {
  const testId = opts.testId || 'board-delta';
  // 최신 조회값(live)은 ECB 직전 영업일과, 저장 기록은 이전 날짜 기록과 비교한다.
  if (state.live && !state.comparison) {
    return `<div class="delta" data-testid="${testId}" data-state="insufficient"><div class="delta-main muted">직전 영업일 값 없음</div></div>`;
  }
  const cmp = state.live ? state.comparison : latestComparison(state);
  const label = state.live ? '직전 영업일 대비' : '어제 대비';
  if (cmp.state === 'comparable') {
    const dirKo = opts.fx ? FX_DIRECTION[cmp.direction] : { increase: '증가', decrease: '감소', unchanged: '변화 없음' }[cmp.direction];
    const note = opts.fx && FX_DIRECTION_NOTE[cmp.direction] ? ` <span class="muted small">${esc(FX_DIRECTION_NOTE[cmp.direction])}</span>` : '';
    return `<div class="delta" data-testid="${testId}" data-state="comparable">
      <div class="delta-main">${label} ${esc(formatDifference(cmp))} (${esc(dirKo)})${note}</div>
      <div class="formula">${esc(cmp.current_record_date)} ${esc(cmp.current_value)} − ${esc(cmp.previous_record_date)} ${esc(cmp.previous_value)} = ${esc(cmp.difference)} ${esc(cmp.unit)}</div>
    </div>`;
  }
  if (cmp.state === 'unit_mismatch') {
    return `<div class="delta" data-testid="${testId}" data-state="unit_mismatch"><div class="delta-main">단위가 달라 비교할 수 없습니다</div>
      <div class="formula">${esc(cmp.current_record_date)} ${esc(cmp.current_value)} / ${esc(cmp.previous_record_date)} ${esc(cmp.previous_value)} (${esc(cmp.unit)})</div></div>`;
  }
  return `<div class="delta" data-testid="${testId}" data-state="insufficient"><div class="delta-main muted">${opts.fx ? '비교할 이전 날짜 기록 없음' : '비교할 이전 날짜 기록이 아직 없습니다'}</div></div>`;
}

/** 실패 안내의 공통 조각: 제목 줄과 본문(설명·다음 조치·HTTP/Retry-After/세부). */
function failParts(state) {
  const code = state.status.error_code;
  const info = ERROR_INFO[code] || { label: String(code), explain: '', next: '' };
  const run = state.last_run || {};
  const extra = [];
  if (run.http_status != null) extra.push(`HTTP 상태: ${esc(run.http_status)}`);
  if (run.retry_after_seconds != null) extra.push(`Retry-After: ${esc(run.retry_after_seconds)}초`);
  if (run.detail) extra.push(`세부: ${esc(run.detail)}`);
  const title = `조회 실패: ${esc(info.label)} <code data-testid="board-error-panel-code">${esc(code)}</code>`;
  const body = `<p>${esc(info.explain)}</p>
    <p><strong>다음 조치: </strong>${esc(info.next)}</p>
    ${extra.length ? `<p class="muted">${extra.join(' · ')}</p>` : ''}`;
  return { code, title, body };
}

function failPanelHtml(state, opts) {
  const { code, title, body } = failParts(state);
  const btn = !opts.hideRetry && (opts.onRetry || opts.retryLabel)
    ? `<button type="button" class="btn primary" data-testid="${esc(opts.retryTestId || 'retry-button')}" data-action="retry">${esc(opts.retryLabel || '다시 시도')}</button>`
    : '';
  return `<div class="panel warn" role="alert" data-error-code="${esc(code)}">
    <div class="panel-title">${title}</div>
    ${body}
    ${btn}
    ${opts.retryNote ? `<p class="muted small">${esc(opts.retryNote)}</p>` : ''}
  </div>`;
}

/** stale일 때만 overview 아래 전체 폭 경고 띠(접이식, 기본 닫힘). fresh·기록 없음이면 빈 문자열(렌더하지 않음). */
export function staleBandHtml(state) {
  if (state?.status?.freshness !== 'stale') return '';
  const { code, title, body } = failParts(state);
  const keep = state.current_reading ? ' — <span class="stalenote">마지막 정상값 유지(오래된 값)</span>' : '';
  return `<details class="panel warn" data-error-code="${esc(code)}">
    <summary><span class="summary-text">${title}${keep}</span></summary>
    ${body}
  </details>`;
}

function rowsTableHtml(rows) {
  if (!rows.length) return '';
  const body = rows.map((r) => `<tr>
    <td>${esc(r.record_date)}</td><td class="num">${esc(r.normalized_value)}</td><td>${esc(r.unit)}</td>
    <td>${timeCell(r.source_time)}</td>
    <td>최초 ${timeCell(r.first_fetched_at)}<br>최종 ${timeCell(r.last_fetched_at)}</td>
    <td class="num">${esc(r.update_count)}</td><td class="mono">${esc(r.record_id)}</td></tr>`).join('');
  return `<div class="tablewrap"><table>
    <thead><tr><th>날짜</th><th>값</th><th>단위</th><th>출처 시각</th><th>조회 시각</th><th>갱신 횟수</th><th>record_id</th></tr></thead>
    <tbody>${body}</tbody></table></div>`;
}

/** 합성 재생실용 정보판 HTML 문자열. opts: { onRetry, retryLabel, retryNote, retryTestId, notice, emptyText } */
export function boardHtml(state, opts = {}) {
  const rows = state.daily_readings || [];
  const cur = state.current_reading;
  const status = state.status;
  const stale = status?.freshness === 'stale';
  const freshness = status?.freshness ?? 'none';
  const code = status?.error_code ?? 'none';
  const parts = [];
  if (opts.notice) parts.push(`<div class="panel notice" role="status">${esc(opts.notice)}</div>`);

  if (!cur) {
    parts.push(`<div class="panel empty" data-testid="board-empty">${esc(opts.emptyText || '아직 실제 기록 없음 — 서버(GitHub Actions)가 첫 값을 저장하면 여기에 표시됩니다.')}</div>`);
  } else {
    parts.push(`<div class="hero ${stale ? 'is-stale' : ''}">
      <div class="bigvalue"><span data-testid="board-value" data-raw-value="${esc(cur.normalized_value)}">${esc(cur.normalized_value)}</span> <span class="unit" data-testid="board-unit">${esc(cur.unit)}</span></div>
      <div class="hero-meta">${freshBadge(stale)}</div>
      ${stale ? '<div class="stalenote">오래된 값(stale) — 마지막 정상 조회값을 그대로 유지하고 있습니다.</div>' : ''}
    </div>`);
  }
  if (stale) parts.push(failPanelHtml(state, opts));
  else if (opts.alwaysRetry && opts.onRetry && !opts.hideRetry) {
    parts.push(`<div class="toolbar"><button type="button" class="btn" data-testid="${esc(opts.retryTestId || 'retry-button')}" data-action="retry">${esc(opts.retryLabel || '다시 시도')}</button>${opts.retryNote ? `<span class="muted small">${esc(opts.retryNote)}</span>` : ''}</div>`);
  }

  if (cur) {
    parts.push(`<table class="kv"><tbody>
      <tr><th>출처</th><td data-testid="board-source">${esc(cur.source_name)}<br>${safeLink(cur.source_url)}</td></tr>
      <tr><th>출처 시각</th><td data-testid="board-source-time">${timeCell(cur.source_time)}</td></tr>
      <tr><th>조회 시각</th><td data-testid="board-fetched-at">${timeCell(cur.fetched_at)}</td></tr>
      <tr><th>기준 시간대</th><td data-testid="board-timezone">${esc(TZ_LABEL)}</td></tr>
      <tr><th>기록 날짜</th><td>${esc(cur.record_date)}</td></tr>
      <tr><th>record_id</th><td class="mono">${esc(`${cur.signal_id}-${cur.record_date}`)}</td></tr>
    </tbody></table>`);
  }

  parts.push(compareHtml(state));
  parts.push(`<p class="statusline mono" data-testid="board-status-line"><span data-testid="board-freshness-text">${esc(freshness)}</span> / <span data-testid="board-error-code" data-error-code="${esc(code)}">${esc(code)}</span> / <span data-testid="board-row-count">행 ${rows.length}건</span></p>`);
  parts.push(`<h4>일별 기록 ${rows.length}건</h4>${rows.length ? rowsTableHtml(rows) : '<p class="muted">일별 기록이 아직 없습니다.</p>'}`);
  return parts.join('\n');
}

/** 날짜별 기록 목록에서 원본 응답을 함께 읽는 최대 건수(최근 날짜부터). */
export const RECORD_RAW_LIMIT = 14;

function sortedRecords(state) {
  return [...(state?.daily_readings || [])].sort((a, b) => String(a.record_date).localeCompare(String(b.record_date)));
}

/** 원본 응답을 읽어야 하는 기록 날짜 목록. */
export function recordRawDates(state) {
  return sortedRecords(state).slice(-RECORD_RAW_LIMIT).map((r) => r.record_date);
}

function recordDeltaText(rows, row) {
  const cmp = compareWithPrevious(rows, row.reading);
  if (cmp.state !== 'comparable') return '이전 기록 없음';
  return `이전 날짜 대비 ${formatDifference(cmp)} (${FX_DIRECTION[cmp.direction]}) = 현재 ${groupDigits(cmp.current_value)} − 이전 ${groupDigits(cmp.previous_value)}`;
}

/** raw: 원본 응답 파일 내용. 못 읽었으면 null, 읽기 대상이 아니면(inRange=false) 링크만 보인다. */
function recordRawHtml(date, raw, inRange) {
  if (inRange && !raw) return '<span class="muted" data-testid="record-raw-value">원본 파일 없음</span>';
  const link = `<a href="${esc(PATHS.primaryRaw(encodeURIComponent(date)))}" target="_blank" rel="noopener" data-testid="record-raw-link">원본 응답 보기</a>`;
  if (!raw) return link;
  return `${link}<span class="muted" data-testid="record-raw-value">원본 값 rates.KRW = ${esc(raw.body?.rates?.KRW ?? '-')}, 기준일 ${esc(raw.body?.date ?? '-')}</span>`;
}

/** 날짜별 저장 기록 목록(주 지표). raws: { [record_date]: 원본 응답|null } */
export function recordsHtml(state, raws = {}) {
  const rows = sortedRecords(state);
  if (!rows.length) return '<p class="muted" data-testid="record-empty">아직 실제 기록 없음</p>';
  const rawDates = new Set(recordRawDates(state));
  const items = rows.map((r) => {
    const raw = raws[r.record_date] ?? null;
    const ecb = raw?.body?.date || (r.source_time == null ? null : berlinDate(r.source_time)) || '-';
    let fetched = '-';
    try { fetched = r.last_fetched_at == null ? '-' : formatKst(r.last_fetched_at); } catch { fetched = String(r.last_fetched_at); }
    return `<li class="panel record" data-testid="record-row" data-record-date="${esc(r.record_date)}">
      <div class="record-line"><strong>${esc(r.record_date)}</strong>
        <span><span class="record-value" data-testid="record-value" data-raw-value="${esc(r.normalized_value)}">${esc(groupDigits(r.normalized_value))}</span> <span class="muted small" data-testid="record-unit">${esc(r.unit)}</span></span>
        <span data-testid="record-delta">${esc(recordDeltaText(rows, r))}</span></div>
      <div class="record-line"><span>출처 시각 <span data-testid="record-source-time">${timeCell(r.source_time)} · ECB 기준일 ${esc(ecb)}</span></span>
        <span>조회 시각 <span data-testid="record-fetched-at">${esc(fetched)}</span></span></div>
      <div class="record-line"><span>출처 URL <span data-testid="record-source-url">${safeLink(r.source_url)}</span></span></div>
      <div class="record-line">${recordRawHtml(r.record_date, raw, rawDates.has(r.record_date))}</div>
    </li>`;
  }).join('');
  return `<ol class="record-list" data-testid="record-list">${items}</ol>`;
}

function freshBadge(stale, testId = 'board-freshness') {
  return stale
    ? `<span class="badge stale" data-testid="${testId}" data-freshness="stale">stale · 오래된 값</span>`
    : `<span class="badge fresh" data-testid="${testId}" data-freshness="fresh">fresh · 정상 최신</span>`;
}

/** 환율 계산 순수 함수. rates: { USD: { value, per, ... } } (value = per 단위당 원, JPY는 per=100). */
export const FX_CURRENCIES = Object.freeze([
  Object.freeze({ code: 'USD', ko: '달러' }),
  Object.freeze({ code: 'JPY', ko: '엔' }),
  Object.freeze({ code: 'CNY', ko: '위안' }),
]);

function fxRateText(code, rate) {
  const per = rate.per || 1;
  const ecb = rate.ecbDate || berlinDate(rate.sourceTime) || '-';
  let fetched = '-';
  try { if (rate.fetchedAt) fetched = formatKst(rate.fetchedAt); } catch { fetched = String(rate.fetchedAt); }
  return `적용 환율: ${per} ${code} = ${groupDigits(rate.value)} 원 (ECB 기준일 ${ecb}, 조회 ${fetched})${rate.stale ? ' · 오래된 값 기준' : ''}`;
}

/** → { result: "133,089 원" | "—", rateText, ok }. 음수·빈 값·NaN은 "—". direction: 'toKrw'(외화→원) | 'fromKrw'(원→외화). */
export function convertFx({ amount, currency, direction = 'toKrw', rates = {} } = {}) {
  const rate = rates?.[currency];
  const valid = rate && Number.isFinite(Number(rate.value)) && Number(rate.value) > 0;
  const rateText = valid ? fxRateText(currency, rate) : '환율 기록 없음';
  if (!valid) return { result: '—', rateText, ok: false };
  const raw = typeof amount === 'string' ? amount.trim() : amount;
  const n = raw === '' || raw == null ? NaN : Number(raw);
  if (!Number.isFinite(n) || n < 0) return { result: '—', rateText, ok: false };
  const per = rate.per || 1;
  const value = Number(rate.value);
  if (direction === 'fromKrw') {
    const out = (n * per) / value;
    return { result: `${groupDigits(out.toFixed(2))} ${currency}`, rateText, ok: true };
  }
  const krw = Math.round((n * value) / per);
  return { result: `${groupDigits(String(krw))} 원`, rateText, ok: true };
}

/** 신호 상태들에서 계산기용 환율표를 만든다. items: [{ signal, state|null }] (주 지표 포함). */
export function fxRatesFrom(items) {
  const rates = {};
  for (const { signal, state } of items) {
    const cur = state?.current_reading;
    const value = cur ? Number(cur.normalized_value) : NaN;
    if (!cur || !Number.isFinite(value) || value <= 0) continue;
    rates[signal.base] = {
      value, per: signal.multiplier || 1, stale: state.status?.freshness === 'stale',
      sourceTime: cur.source_time, fetchedAt: cur.fetched_at ?? cur.last_fetched_at ?? null,
    };
  }
  return rates;
}

function fxCalcHtml(rates, ui) {
  const has = Object.keys(rates).length > 0;
  const cur = FX_CURRENCIES.some((c) => c.code === ui.currency) ? ui.currency : 'USD';
  const dir = ui.direction === 'fromKrw' ? 'fromKrw' : 'toKrw';
  const out = convertFx({ amount: ui.amount, currency: cur, direction: dir, rates });
  const dis = has ? '' : ' disabled';
  const opts = FX_CURRENCIES.map((c) => `<option value="${c.code}"${c.code === cur ? ' selected' : ''}>${c.code} ${esc(c.ko)}</option>`).join('');
  return `<div class="fx" id="fx-calc">
    <div class="fx-row">
      <label class="fx-field" for="fx-amount"><span class="small muted">금액</span>
        <input type="number" id="fx-amount" class="fx-input" data-testid="fx-amount" min="0" step="any" inputmode="decimal" value="${esc(ui.amount)}"${dis}></label>
      <label class="fx-field" for="fx-currency"><span class="small muted">통화</span>
        <select id="fx-currency" class="fx-input" data-testid="fx-currency"${dis}>${opts}</select></label>
    </div>
    <button type="button" class="btn fx-dir" id="fx-direction" data-testid="fx-direction" data-direction="${dir}" aria-label="계산 방향 바꾸기: 현재 ${dir === 'toKrw' ? '외화에서 원' : '원에서 외화'}"${dis}><span aria-hidden="true">⇄</span> <span class="fx-dir-text">${dir === 'toKrw' ? '외화 → 원' : '원 → 외화'}</span></button>
    <div class="fx-out" aria-live="polite">
      <div class="fx-result" id="fx-result" data-testid="fx-result">${has ? esc(out.result) : '—'}</div>
      <div class="small muted" id="fx-rate" data-testid="fx-rate">${has ? esc(out.rateText) : '환율 기록 없음'}</div>
    </div>
    <p class="small muted fx-note">ECB 기준환율로 계산한 참고 값이며 실제 은행·카드 환율(수수료 포함)과 다릅니다.</p>
  </div>`;
}

/** 오른쪽 열 환율 계산기 카드 본문. fx: { rates, ui:{amount,currency,direction} } */
export function fxCardHtml(fx = {}) {
  const ui = { amount: '1', currency: 'USD', direction: 'toKrw', ...(fx.ui || {}) };
  return fxCalcHtml(fx.rates || {}, ui);
}

/** 푸터 2줄: 출처·시각 항목을 "항목 : 값" 으로 나열(항목 사이 세로 구분선은 CSS). opts.fx: { ecbDate } */
export function footerSourceHtml(state, opts = {}) {
  const cur = state?.current_reading;
  if (!cur) return '<span data-testid="board-source-empty">아직 실제 기록 없음 — 출처·시각은 첫 값이 저장되면 표시됩니다.</span>';
  let fetched = '-';
  try { fetched = cur.fetched_at == null ? '-' : formatKst(cur.fetched_at); } catch { fetched = String(cur.fetched_at); }
  const item = (label, value) => `<span class="foot-item">${label} : ${value}</span>`;
  return [
    `<span class="foot-group" data-testid="board-source">${item('출처', esc(cur.source_name))}${item('출처 URL', safeLink(cur.source_url))}</span>`,
    item('출처 시각', `<span data-testid="board-source-time">${esc(ecbTimeText(cur.source_time, opts.fx?.ecbDate))}</span>`),
    item('조회 시각', `<span data-testid="board-fetched-at">${esc(fetched)}</span>`),
    item('기준 시간대', `<span data-testid="board-timezone">${esc(TZ_LABEL)}</span>`),
    ...(state.live
      ? [item('구분', `${state.status?.freshness === 'stale' ? '마지막으로 조회에 성공한 값' : '접속 시 조회한 최신값'}(저장 기록 아님)`)]
      : [item('기록 날짜', esc(cur.record_date)),
        item('record_id', `<span class="mono">${esc(`${cur.signal_id}-${cur.record_date}`)}</span>`)]),
  ].join('');
}

const CLOCK_FMT = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

/** 상단 시계 문자열(순수 함수). date → { dateText: "2026년 12월 1일 (화)", timeText: "10:58:12" } (Asia/Seoul 기준). */
export function formatHeaderClock(date = new Date()) {
  const p = Object.fromEntries(CLOCK_FMT.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    dateText: `${p.year}년 ${p.month}월 ${p.day}일 (${p.weekday})`,
    timeText: `${p.hour}:${p.minute}:${p.second}`,
  };
}

/** 환율 추이에 보여 줄 수 있는 통화. 순서는 상단 요약 카드 순서와 같다. */
export const BAR_CURRENCIES = Object.freeze([
  Object.freeze({ id: PRIMARY_SIGNAL.signal_id, label: '원/달러', primary: true }),
  Object.freeze({ id: AUX_SIGNALS[0].signal_id, label: '원/100엔', primary: false }),
  Object.freeze({ id: AUX_SIGNALS[1].signal_id, label: '원/위안', primary: false }),
]);

/** 참고 추이 조회 기간: end = 오늘(KST) 날짜, start = days일 전. */
function rangeFor(days, now) {
  const end = kstDate(now.toISOString());
  const t = Date.UTC(+end.slice(0, 4), +end.slice(5, 7) - 1, +end.slice(8, 10)) - days * 86400000;
  return { start: new Date(t).toISOString().slice(0, 10), end };
}

function rangeUrl(signal, { start, end }) {
  return `https://api.frankfurter.dev/v1/${start}..${end}?base=${signal.base}&symbols=KRW`;
}

/** 일별 참고 추이는 최근 30일, 월별은 최근 365일. */
export const dailyRangeFor = (now = new Date()) => rangeFor(30, now);
export const monthlyRangeFor = (now = new Date()) => rangeFor(365, now);
export const dailyUrl = (signal, now = new Date()) => rangeUrl(signal, dailyRangeFor(now));
export const monthlyUrl = (signal, now = new Date()) => rangeUrl(signal, monthlyRangeFor(now));

/** Frankfurter 기간 조회 응답 → [날짜, 원 환율] 날짜순. 형식이 다르면 SchemaError. */
function rateEntries(body) {
  const rates = body?.rates;
  if (rates === null || typeof rates !== 'object' || Array.isArray(rates)) throw new SchemaError('rates 객체가 없습니다');
  return Object.entries(rates).map(([date, day]) => {
    const v = day?.KRW;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new SchemaError(`rates[${date}].KRW 형식 오류`);
    return [date, v];
  }).sort(([a], [b]) => a.localeCompare(b));
}

/** 기간 조회 응답 → 영업일별 값. 표시 전용(저장 기록과 섞지 않는다). */
export function dailyPoints(body, signal) {
  const mult = signal?.multiplier || 1;
  return rateEntries(body).map(([date, v]) => ({ date, value: Number((v * mult).toFixed(2)) }));
}

/** Frankfurter 기간 조회 응답 → 월(YYYY-MM)별 평균. 형식이 다르면 SchemaError. 표시 전용(저장 기록과 섞지 않는다). */
export function monthlyAverages(body, signal) {
  const byMonth = new Map();
  for (const [date, v] of rateEntries(body)) {
    const m = date.slice(0, 7);
    const e = byMonth.get(m) || { sum: 0, days: 0 };
    e.sum += v;
    e.days += 1;
    byMonth.set(m, e);
  }
  const mult = signal?.multiplier || 1;
  return [...byMonth.keys()].sort().map((month) => {
    const { sum, days } = byMonth.get(month);
    return { month, avg: Number(((sum / days) * mult).toFixed(2)), days };
  });
}

function barScale(vals) {
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const base = max > min ? min - (max - min) * 0.5 : min * 0.99;
  return (v) => (max > base ? Math.max(8, Math.round(((v - base) / (max - base)) * 100)) : 100);
}

const unitOf = (tab) => [PRIMARY_SIGNAL, ...AUX_SIGNALS].find((x) => x.signal_id === tab.id)?.unit ?? '';

/** 저장 기록 두 건의 전일 대비 계산식(주 지표만). 참고 추이 조회와 무관하게 저장 상태에서 만든다. */
function storedFormulaHtml(tab, state) {
  if (!tab.primary || !state) return '';
  try {
    const cmp = latestComparison(state);
    if (cmp.state !== 'comparable') return '';
    return `<p class="formula" data-testid="bars-formula">저장 기록 비교 · ${esc(String(cmp.current_record_date).slice(5))} ${esc(groupDigits(Number(cmp.current_value).toFixed(2)))} − ${esc(String(cmp.previous_record_date).slice(5))} ${esc(groupDigits(Number(cmp.previous_value).toFixed(2)))} = ${esc(formatDifference(cmp))}</p>`;
  } catch {
    return ''; // 비교 불가면 숨김
  }
}

/** 참고 추이 조회 오류 안내. err: { code, detail? } (core ERROR_INFO 문구 재사용). */
function refErrorHtml(err, period, name) {
  const info = ERROR_INFO[err?.code] || ERROR_INFO.schema_error;
  return `<div class="panel warn" role="alert" data-testid="${period}-error" data-error-code="${esc(err?.code)}">
    <div class="panel-title">${name}를 불러오지 못했습니다: ${esc(info.label)}${err?.detail ? ` <span class="muted small">(${esc(err.detail)})</span>` : ''}</div>
    <p>${esc(info.explain)}</p>
    <p><strong>다음 조치: </strong>${esc(info.next)}</p>
    <button type="button" class="btn" data-action="ref-retry">다시 불러오기</button>
  </div>`;
}

function dailyPanelHtml(tab, d, state) {
  const tag = '<p class="ref-tag" data-testid="daily-label"><strong>참고 추이</strong> · ECB 기간 조회 최근 1개월 · 저장된 일별 기록 아님</p>';
  const head = `<p class="bars-head"><strong>${esc(tab.label)} 최근 1개월</strong></p>`;
  const wrap = (body) => `${tag}${head}${body}${storedFormulaHtml(tab, state)}`;
  if (!d || d.status === 'loading') return wrap('<p class="muted" data-testid="daily-loading">최근 1개월 데이터를 불러오는 중…</p>');
  if (d.status === 'error') return wrap(refErrorHtml(d.error, 'daily', '일별 추이'));
  const points = d.data || [];
  if (!points.length) return wrap('<p class="muted" data-testid="daily-empty">표시할 일별 데이터가 없습니다.</p>');
  const vals = points.map((p) => p.value);
  const pct = barScale(vals);
  const show = (v) => groupDigits(v.toFixed(2));
  // 막대가 좁아 날짜는 마지막 날부터 5칸 간격으로만 적고, 값은 말풍선(data-tip, 마우스·누르기)과 아래 요약에 둔다.
  const bars = points.map((p, i) => `<div class="bar-col" tabindex="-1"><div class="bar-track"><div class="bar" style="height:${pct(p.value)}%" data-tip="${esc(p.date)}&#10;${esc(show(p.value))} 원"></div></div><span class="bar-date">${(points.length - 1 - i) % 5 === 0 ? esc(p.date.slice(5)) : '&nbsp;'}</span></div>`).join('');
  const low = points[vals.indexOf(Math.min(...vals))];
  const high = points[vals.indexOf(Math.max(...vals))];
  const item = (name, p) => `<span>${name} <strong>${esc(show(p.value))}</strong> <small>(${esc(p.date.slice(5))})</small></span>`;
  return wrap(`<div class="bars month-days" role="img" aria-label="${esc(tab.label)} 최근 1개월 영업일 막대그래프, ${points.length}일">${bars}</div>
  <p class="range-summary" data-testid="daily-summary">${item('최저', low)}${item('최고', high)}${item('마지막', points[points.length - 1])}</p>
  <p class="muted small" data-testid="daily-count">${points.length}영업일 · 날짜는 ECB 기준일입니다. 막대에 마우스를 올리거나 누르면 그날 값이 보입니다. 축은 최소값 근처에서 시작합니다.</p>`);
}

function monthlyPanelHtml(tab, m) {
  const tag = '<p class="ref-tag" data-testid="monthly-label"><strong>참고 추이</strong> · ECB 기간 조회 월평균 · 저장된 일별 기록 아님</p>';
  const head = `<p class="bars-head"><strong>${esc(tab.label)} 월별 평균</strong></p>`;
  if (!m || m.status === 'loading') return `${tag}${head}<p class="muted" data-testid="monthly-loading">월별 데이터를 불러오는 중…</p>`;
  if (m.status === 'error') return `${tag}${head}${refErrorHtml(m.error, 'monthly', '월별 추이')}`;
  const months = m.data || [];
  if (!months.length) return `${tag}${head}<p class="muted" data-testid="monthly-empty">표시할 월별 데이터가 없습니다.</p>`;
  const unit = unitOf(tab);
  const pct = barScale(months.map((x) => x.avg));
  const bars = months.map((x) => `<div class="bar-col" title="${esc(`${x.month} 평균 ${groupDigits(x.avg.toFixed(2))} ${unit} (${x.days}영업일)`)}"><span class="bar-val">${esc(groupDigits(x.avg.toFixed(2)))}</span><div class="bar-track"><div class="bar" style="height:${pct(x.avg)}%"></div></div><span class="bar-date">${esc(`${x.month.slice(2, 4)}.${x.month.slice(5, 7)}`)}</span></div>`).join('');
  return `${tag}${head}<div class="bars monthly" role="img" aria-label="${esc(tab.label)} 최근 월별 평균 막대그래프, ${months.length}개월">${bars}</div>
  <p class="muted small" data-testid="monthly-count">최근 ${months.length}개월 · 막대 위 값은 그 달 영업일 평균입니다. 축은 최소값 근처에서 시작합니다.</p>`;
}

/** 환율 추이 카드 본문(기간 탭은 index.html 제목 줄에 있다). states: { [signal_id]: state|null }, ui: { period, daily|monthly: { [signal_id]: {status, data|error} } }. */
export function barsCardHtml(states = {}, selected = PRIMARY_SIGNAL.signal_id, ui = {}) {
  const tab = BAR_CURRENCIES.find((t) => t.id === selected) || BAR_CURRENCIES[0];
  const period = ui.period === 'monthly' ? 'monthly' : 'daily';
  const body = period === 'monthly' ? monthlyPanelHtml(tab, ui.monthly?.[tab.id]) : dailyPanelHtml(tab, ui.daily?.[tab.id], states[tab.id]);
  return `<div id="bars-panel" role="tabpanel" aria-labelledby="period-tab-${period}">${body}</div>`;
}

/**
 * 상단 요약 카드 3개(원/달러·원/100엔·원/위안). 카드는 환율 추이 통화 선택 버튼이다.
 * 세 카드 모두 간단·상세 요소를 함께 만들고, 어느 쪽을 보일지는 aria-pressed에 따라 CSS가 정한다(.mini-detail / .mini-code).
 * testid 접두어: 주 지표는 board-*, 보조 지표는 aux-*. aux: [{ signal, state|null }], selected: 선택한 signal_id.
 */
export function overviewHtml(state, aux = [], selected = PRIMARY_SIGNAL.signal_id) {
  const pressed = (BAR_CURRENCIES.find((t) => t.id === selected) || BAR_CURRENCIES[0]).id;
  const card = ({ signal, st, prefix, cls, glyph, label, emptyText }) => {
    const id = signal.signal_id;
    const cur = st?.current_reading;
    const stale = st?.status?.freshness === 'stale';
    const value = cur
      ? `<span class="${stale ? 'is-stale' : ''}" data-testid="${prefix}-value" data-raw-value="${esc(cur.normalized_value)}">${esc(groupDigits(cur.normalized_value))}</span> <small>원</small>`
      : '<span class="muted">-</span>';
    const unit = cur
      ? `<span data-testid="${prefix}-unit">${esc(`${signal.unit_ko} · ${cur.unit}`)}</span>`
      : esc(`${signal.unit_ko} · ${signal.unit}`);
    // 정상일 때는 배지를 두지 않는다. stale 배지는 작은 카드에서도 보여야 하므로 상세(.mini-detail)로 묶지 않는다.
    const badge = stale ? `<div class="mini-badge">${freshBadge(true, `${prefix}-freshness`)}</div>` : '';
    let asof = '';
    if (cur) {
      asof = st.live
        ? `${stale ? '마지막 조회값' : '최신값'} · ECB 기준일 ${berlinDate(cur.source_time) ?? '-'} · 조회 ${formatKst(cur.fetched_at)}`
        : `저장 기록 ${cur.record_date} 값`;
    }
    return `<div class="mini-card" role="button" tabindex="0" aria-pressed="${id === pressed}" data-signal="${esc(id)}">
    <span class="badge-icon ${cls}" aria-hidden="true">${glyph}</span>
    <div class="mini-body"><div class="mini-label">${esc(label)}</div><div class="mini-value">${value}</div>
    <div class="mini-sub mini-code">${esc(cur?.unit ?? signal.unit)}</div>
    <div class="mini-sub mini-detail">${unit}</div>
    ${asof ? `<div class="mini-sub mini-detail" data-testid="${prefix}-asof">${esc(asof)}</div>` : ''}
    ${badge}
    <div class="mini-detail">
    ${cur ? '' : `<p class="muted small" data-testid="${prefix}-empty">${esc(emptyText)}</p>`}
    <div class="mini-delta">${compareHtml(st || emptyState(), { fx: true, testId: `${prefix}-delta` })}</div>
    </div></div></div>`;
  };
  const cards = [card({
    signal: PRIMARY_SIGNAL, st: state, prefix: 'board', cls: 'blue', glyph: '$', label: '원/달러',
    emptyText: '아직 실제 기록 없음 — 서버(GitHub Actions)가 첫 값을 저장하면 여기에 표시됩니다.',
  })];
  const meta = [['orange', '¥', '원/100엔'], ['purple', '元', '원/위안']];
  meta.forEach(([cls, glyph, label], i) => {
    cards.push(card({
      signal: AUX_SIGNALS[i], st: aux[i]?.state, prefix: 'aux', cls, glyph, label, emptyText: '아직 기록 없음',
    }));
  });
  return cards.join('\n');
}

/** DOM 연결: el.innerHTML을 채우고 retry 버튼에 핸들러를 건다. */
export function renderBoard(el, state, opts = {}) {
  el.innerHTML = boardHtml(state, opts);
  const btn = el.querySelector('[data-action="retry"]');
  if (btn && typeof opts.onRetry === 'function') btn.addEventListener('click', () => opts.onRetry());
}

export function replayLogHtml(log) {
  if (!log.length) return '<p class="muted">아직 재생한 fixture가 없습니다.</p>';
  const body = log.map((e) => {
    const bad = e.check.checks.filter((c) => !c.pass);
    const detail = bad.map((c) => `${esc(c.key)}: 기대 ${esc(JSON.stringify(c.expected))} / 실제 ${esc(JSON.stringify(c.actual))}`).join('<br>');
    return `<tr><td class="num">${esc(e.n)}</td><td class="mono">${esc(e.fixture_id)}</td><td>${esc(e.error_code)}</td><td class="num">${esc(e.rows)}</td>
      <td>${esc(e.stored ?? '-')}</td><td>${esc(e.delta ?? '-')}</td>
      <td>${e.check.pass ? '<span class="ok">PASS</span>' : `<span class="ng">FAIL</span><small class="iso">${detail}</small>`}</td></tr>`;
  }).join('');
  return `<div class="tablewrap"><table data-testid="replay-log"><thead><tr><th>순번</th><th>fixture_id</th><th>error_code</th><th>행 수</th><th>저장값</th><th>delta</th><th>기대값 대조</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
