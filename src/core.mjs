// T04 공통 코어: 실제 조회(live)와 합성 재생(replay)이 같은 판정·정규화 검증·저장 함수를 쓴다.
// 브라우저와 Node 양쪽에서 import 가능한 순수 ES 모듈(외부 의존성 없음).

export const RECORD_TIMEZONE = 'Asia/Seoul';
export const STATE_SCHEMA = 't04-board-state-v1';
export const ERROR_CODES = Object.freeze(['timeout', 'auth', 'rate_limit', 'offline', 'schema_error']);
export const NORMALIZED_KEYS = Object.freeze([
  'signal_id', 'normalized_value', 'unit', 'source_name', 'source_url',
  'source_time', 'fetched_at', 'record_timezone', 'record_date',
]);

export const ERROR_INFO = Object.freeze({
  timeout: {
    label: '응답 지연 (timeout)',
    explain: '외부 데이터 소스가 제한 시간 안에 응답하지 않았습니다.',
    next: '잠시 후 "다시 시도"를 누르세요. 계속되면 데이터 소스의 서비스 상태를 확인하세요.',
  },
  auth: {
    label: '외부 소스 접근 거부 (401/403)',
    explain: '외부 데이터 소스가 요청을 거부했습니다. 이 화면의 로그인과는 무관한, 데이터 원천 쪽 거절입니다.',
    next: '다시 시도로는 풀리지 않습니다. 운영자가 데이터 소스의 접근 조건(키·권한·정책 변경)을 점검해야 합니다.',
  },
  rate_limit: {
    label: '호출 제한 (429)',
    explain: '짧은 시간에 너무 많이 호출해 외부 데이터 소스가 요청을 제한했습니다.',
    next: 'Retry-After에 적힌 시간이 지난 뒤 "다시 시도"를 누르세요. 그 전에 반복 호출하지 마세요.',
  },
  offline: {
    label: '오프라인 (네트워크 연결 실패)',
    explain: '데이터 소스에 연결하지 못했습니다. 응답 자체를 받지 못한 상태입니다.',
    next: '네트워크 연결을 확인한 뒤 "다시 시도"를 누르세요.',
  },
  schema_error: {
    label: '응답 형식 변경 (schema_error)',
    explain: '응답은 받았지만 예상한 형식이 아니어서 값을 저장하지 않았습니다.',
    next: '다시 시도해도 같다면 데이터 소스 문서의 형식 변경을 확인하고 파서를 고쳐야 합니다.',
  },
});

export class SchemaError extends Error {
  constructor(message) { super(message); this.name = 'SchemaError'; }
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const SIGNAL_RE = /^[a-z0-9][a-z0-9._-]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDateTime(v) {
  return typeof v === 'string' && ISO_RE.test(v) && !Number.isNaN(new Date(v).getTime());
}

const kstParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: RECORD_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function parts(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new SchemaError(`invalid datetime: ${iso}`);
  const o = {};
  for (const p of kstParts.formatToParts(d)) o[p.type] = p.value;
  return o;
}

/** ISO 시각 → Asia/Seoul 날짜 (YYYY-MM-DD). 일별 고유키의 날짜 부분. */
export function kstDate(iso) {
  const p = parts(iso);
  return `${p.year}-${p.month}-${p.day}`;
}

/** ISO 시각 → "YYYY-MM-DD HH:mm:ss KST" 화면 표시용. null이면 null. */
export function formatKst(iso) {
  if (iso == null) return null;
  const p = parts(iso);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} KST`;
}

/** 정규화 값 검증. 실패하면 SchemaError를 던진다. 문자열 숫자("105")를 숫자로 바꾸지 않는다. */
export function validateNormalizedReading(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new SchemaError('reading is not an object');
  const keys = Object.keys(r).sort();
  const want = [...NORMALIZED_KEYS].sort();
  if (keys.length !== want.length || keys.some((k, i) => k !== want[i])) {
    throw new SchemaError(`keys mismatch: ${keys.join(',')}`);
  }
  if (typeof r.signal_id !== 'string' || !SIGNAL_RE.test(r.signal_id) || r.signal_id.length > 100) throw new SchemaError('signal_id');
  if (typeof r.normalized_value !== 'number' || !Number.isFinite(r.normalized_value)) throw new SchemaError('normalized_value must be a finite number');
  if (typeof r.unit !== 'string' || r.unit.length < 1 || r.unit.length > 24) throw new SchemaError('unit');
  if (typeof r.source_name !== 'string' || r.source_name.length < 1 || r.source_name.length > 120) throw new SchemaError('source_name');
  if (typeof r.source_url !== 'string' || !/^https:\/\//.test(r.source_url)) throw new SchemaError('source_url must be https');
  if (r.source_time !== null && !isIsoDateTime(r.source_time)) throw new SchemaError('source_time');
  if (!isIsoDateTime(r.fetched_at)) throw new SchemaError('fetched_at');
  if (r.record_timezone !== RECORD_TIMEZONE) throw new SchemaError('record_timezone');
  if (typeof r.record_date !== 'string' || !DATE_RE.test(r.record_date)) throw new SchemaError('record_date');
  if (r.record_date !== kstDate(r.fetched_at)) throw new SchemaError('record_date != Asia/Seoul date of fetched_at');
  return r;
}

export function emptyState() {
  return {
    schema_version: STATE_SCHEMA,
    record_timezone: RECORD_TIMEZONE,
    daily_readings: [],
    current_reading: null,
    status: null,
    last_comparison: insufficient(null, null),
    last_delta: null,
    last_run: null,
    sequence: 0,
  };
}

function header(headers, name) {
  if (!headers) return undefined;
  const k = Object.keys(headers).find((h) => h.toLowerCase() === name);
  return k === undefined ? undefined : headers[k];
}

function failure(error_code, extra = {}) {
  return { ok: false, error_code, http_status: null, retry_after_seconds: null, detail: null, ...extra };
}

/**
 * 전송 결과 하나를 판정한다. live와 replay가 같은 함수를 쓴다.
 * transport: { mode: 'http'|'timeout'|'offline', status, delay_ms, deadline_ms, headers }
 * body: 응답 본문(파싱된 JSON). normalize(body)는 정규화 reading을 돌려주거나 예외를 던진다.
 * 반환: { ok:true, reading, http_status } | { ok:false, error_code, http_status, retry_after_seconds, detail }
 */
export function evaluateResponse({ transport, body, normalize = (b) => b }) {
  const t = transport || {};
  if (t.mode === 'timeout' || (Number.isFinite(t.delay_ms) && Number.isFinite(t.deadline_ms) && t.delay_ms > t.deadline_ms)) {
    return failure('timeout', { detail: `no response within ${t.deadline_ms ?? '?'}ms` });
  }
  if (t.mode === 'offline') return failure('offline', { detail: 'network unreachable' });
  if (t.mode !== 'http') return failure('schema_error', { detail: `unknown transport mode: ${t.mode}` });
  const s = t.status;
  if (s === 401 || s === 403) return failure('auth', { http_status: s });
  if (s === 429) {
    const ra = Number(header(t.headers, 'retry-after'));
    return failure('rate_limit', { http_status: s, retry_after_seconds: Number.isFinite(ra) ? ra : null });
  }
  if (!(Number.isInteger(s) && s >= 200 && s < 300)) {
    return failure('schema_error', { http_status: s ?? null, detail: `unexpected http status ${s}` });
  }
  try {
    const reading = validateNormalizedReading(normalize(body));
    return { ok: true, reading, http_status: s };
  } catch (e) {
    return failure('schema_error', { http_status: s, detail: String(e && e.message ? e.message : e) });
  }
}

function decimals(x) {
  const s = String(x);
  if (/e/i.test(s)) return 10;
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

/** 부동소수 오차 없이 a - b (두 값의 소수 자릿수 중 큰 쪽으로 반올림). */
export function decimalSub(a, b) {
  const d = Math.min(20, Math.max(decimals(a), decimals(b)));
  return Number((a - b).toFixed(d));
}

function insufficient(current, unit) {
  return {
    state: 'insufficient', current_record_date: null, current_value: current, previous_record_date: null,
    previous_value: null, difference: null, direction: null, magnitude: null, unit,
  };
}

/**
 * 전일 대비 계산 규칙: 같은 signal에서 record_date가 현재보다 앞선 행 중 가장 최근 행과 비교.
 * difference = 현재값 - 이전값 (부호 있음), magnitude = |difference|.
 */
export function compareWithPrevious(rows, reading) {
  if (!reading) return insufficient(null, null);
  const prev = rows
    .filter((r) => r.signal_id === reading.signal_id && r.record_date < reading.record_date)
    .sort((a, b) => (a.record_date < b.record_date ? -1 : 1))
    .at(-1);
  if (!prev) return { ...insufficient(reading.normalized_value, reading.unit), current_record_date: reading.record_date };
  const base = {
    current_record_date: reading.record_date, current_value: reading.normalized_value,
    previous_record_date: prev.record_date, previous_value: prev.normalized_value, unit: reading.unit,
  };
  if (prev.unit !== reading.unit) {
    return { ...base, state: 'unit_mismatch', difference: null, direction: null, magnitude: null };
  }
  const difference = decimalSub(reading.normalized_value, prev.normalized_value);
  const direction = difference > 0 ? 'increase' : difference < 0 ? 'decrease' : 'unchanged';
  return { ...base, state: 'comparable', difference, direction, magnitude: Math.abs(difference) };
}

/** 저장된 일별 행 전체에서 마지막 행 기준 전일 대비를 다시 계산한다(화면 표시용). */
export function latestComparison(state) {
  const rows = state.daily_readings;
  if (!rows.length) return insufficient(null, null);
  const last = rows.at(-1);
  return compareWithPrevious(rows, last.reading);
}

export function recordId(signal_id, record_date) {
  return `${signal_id}-${record_date}`;
}

/** 성공 reading을 signal_id + record_date 고유키로 upsert. 같은 날짜면 같은 행을 갱신하고, 새 날짜면 새 행. */
export function applySuccess(state, reading, meta = {}) {
  const next = structuredClone(state);
  const id = recordId(reading.signal_id, reading.record_date);
  let row = next.daily_readings.find((r) => r.signal_id === reading.signal_id && r.record_date === reading.record_date);
  const created = !row;
  if (created) {
    row = { record_id: id, signal_id: reading.signal_id, record_date: reading.record_date, first_fetched_at: reading.fetched_at, update_count: 0 };
    next.daily_readings.push(row);
  }
  Object.assign(row, {
    normalized_value: reading.normalized_value,
    unit: reading.unit,
    source_name: reading.source_name,
    source_url: reading.source_url,
    source_time: reading.source_time,
    last_fetched_at: reading.fetched_at,
    update_count: row.update_count + 1,
    reading: structuredClone(reading),
  });
  next.daily_readings.sort((a, b) => (a.signal_id + a.record_date < b.signal_id + b.record_date ? -1 : 1));
  next.current_reading = structuredClone(reading);
  next.status = { freshness: 'fresh', error_code: 'none' };
  next.last_comparison = compareWithPrevious(next.daily_readings, reading);
  next.last_delta = next.last_comparison.state === 'comparable' ? next.last_comparison.magnitude : null;
  next.sequence += 1;
  next.last_run = {
    sequence: next.sequence, at: meta.at ?? reading.fetched_at, outcome: 'success', error_code: 'none',
    http_status: meta.http_status ?? null, record_id: id, created_new_row: created,
    retry_after_seconds: null, detail: null, origin: meta.origin ?? null, fixture_id: meta.fixture_id ?? null,
  };
  return next;
}

/** 실패 기록. 일별 행·마지막 정상값·전일 대비는 건드리지 않고 상태만 stale로 바꾼다. */
export function applyError(state, fail, meta = {}) {
  if (!ERROR_CODES.includes(fail.error_code)) throw new Error(`unknown error_code ${fail.error_code}`);
  const next = structuredClone(state);
  next.status = { freshness: 'stale', error_code: fail.error_code };
  next.sequence += 1;
  next.last_run = {
    sequence: next.sequence, at: meta.at ?? null, outcome: 'failure', error_code: fail.error_code,
    http_status: fail.http_status ?? null, record_id: null, created_new_row: false,
    retry_after_seconds: fail.retry_after_seconds ?? null, detail: fail.detail ?? null,
    origin: meta.origin ?? null, fixture_id: meta.fixture_id ?? null,
  };
  return next;
}

/** 판정 + 저장을 한 번에. live 스크립트와 replay 화면이 모두 이 함수를 호출한다. */
export function runOnce(state, { transport, body, normalize, at, origin, fixture_id }) {
  const result = evaluateResponse({ transport, body, normalize });
  const meta = { at, origin, fixture_id, http_status: result.http_status };
  const next = result.ok ? applySuccess(state, result.reading, meta) : applyError(state, result, meta);
  return { state: next, result };
}

/** 공개 fixture 하나를 재생한다(합성 데이터만). fixture.payload는 이미 정규화 형태이므로 normalize는 항등. */
export function replayFixture(state, fixture) {
  return runOnce(state, {
    transport: fixture.transport,
    body: fixture.payload,
    at: fixture.virtual_now,
    origin: 'replay',
    fixture_id: fixture.fixture_id,
  });
}

/** fixture.expected와 상태를 대조해 항목별 결과를 돌려준다. */
export function checkExpected(state, expected) {
  const rows = state.daily_readings;
  const actual = {
    freshness: state.status?.freshness ?? null,
    error_code: state.status?.error_code ?? null,
    row_count: rows.length,
    stored_value: state.current_reading?.normalized_value ?? null,
    delta: state.last_delta,
    record_date: state.current_reading?.record_date ?? null,
  };
  const checks = [];
  for (const k of ['freshness', 'error_code', 'row_count', 'stored_value', 'delta', 'record_date']) {
    if (k in expected) checks.push({ key: k, expected: expected[k], actual: actual[k], pass: expected[k] === actual[k] });
  }
  return { pass: checks.every((c) => c.pass), checks, actual };
}

export function formatDifference(cmp) {
  if (!cmp || cmp.state !== 'comparable') return null;
  const sign = cmp.difference > 0 ? '+' : cmp.difference < 0 ? '−' : '±';
  return `${sign}${cmp.magnitude} ${cmp.unit}`;
}
