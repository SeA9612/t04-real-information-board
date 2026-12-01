// Frankfurter(ECB 기준환율) 실제 조회 소스: 서버(GitHub Actions)에서만 호출한다. 판정·저장은 core.mjs가 맡는다.
import { SchemaError, RECORD_TIMEZONE, kstDate } from './core.mjs';
import { SOURCE_NAME, toNormalizedValue, ecbDateToSourceTime } from './signals.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Frankfurter 응답 본문 → 정규화 reading 9키. 형식이 다르면 SchemaError. */
export function normalizeFrankfurter(signal, body, { fetchedAt } = {}) {
  if (!isObject(body)) throw new SchemaError('body is not an object');
  if (body.base !== signal.base) throw new SchemaError(`base must be ${signal.base}, got ${JSON.stringify(body.base)}`);
  if (body.amount !== 1) throw new SchemaError(`amount must be 1, got ${JSON.stringify(body.amount)}`);
  if (typeof body.date !== 'string' || !DATE_RE.test(body.date)) throw new SchemaError('date must be YYYY-MM-DD');
  if (!isObject(body.rates)) throw new SchemaError('rates missing');
  const krw = body.rates.KRW;
  if (typeof krw !== 'number' || !Number.isFinite(krw)) throw new SchemaError('rates.KRW must be a finite number');
  if (typeof fetchedAt !== 'string') throw new SchemaError('fetchedAt missing');
  let sourceTime;
  try {
    sourceTime = ecbDateToSourceTime(body.date);
  } catch (e) {
    throw new SchemaError(e.message);
  }
  return {
    signal_id: signal.signal_id,
    normalized_value: toNormalizedValue(signal, krw),
    unit: signal.unit,
    source_name: SOURCE_NAME,
    source_url: signal.url,
    source_time: sourceTime,
    fetched_at: fetchedAt,
    record_timezone: RECORD_TIMEZONE,
    record_date: kstDate(fetchedAt),
  };
}

function headersToObject(h) {
  const out = {};
  if (!h) return out;
  if (typeof h.forEach === 'function' && typeof h.get === 'function') {
    h.forEach((v, k) => { out[String(k).toLowerCase()] = v; });
  } else if (typeof h === 'object') {
    for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v;
  }
  return out;
}

/** 신호 하나를 조회해 core.runOnce에 넣을 재료를 돌려준다. 예외는 던지지 않고 transport.mode로 표현한다. */
export async function fetchSignal(signal, { fetchImpl = fetch, now = () => new Date(), deadlineMs = 10000 } = {}) {
  const controller = new AbortController();
  const started = Date.now();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, deadlineMs);
  let transport;
  let body = null;
  let httpStatus = null;
  try {
    const res = await fetchImpl(signal.url, { signal: controller.signal, headers: { accept: 'application/json' } });
    httpStatus = res.status;
    try {
      body = typeof res.text === 'function' ? JSON.parse(await res.text()) : await res.json();
    } catch (e) {
      if (timedOut) throw e;
      body = null; // 본문 파싱 실패 → core가 schema_error로 판정
    }
    transport = {
      mode: 'http', status: res.status, delay_ms: Date.now() - started,
      deadline_ms: deadlineMs, headers: headersToObject(res.headers),
    };
  } catch (e) {
    body = null;
    httpStatus = null;
    transport = timedOut
      ? { mode: 'timeout', status: null, delay_ms: Date.now() - started, deadline_ms: deadlineMs, headers: {} }
      : { mode: 'offline', status: null, delay_ms: Date.now() - started, deadline_ms: deadlineMs, headers: {} };
  } finally {
    clearTimeout(timer);
  }
  const at = now().toISOString();
  return {
    transport,
    body,
    normalize: (b) => normalizeFrankfurter(signal, b, { fetchedAt: at }),
    at,
    raw: { request_url: signal.url, fetched_at: at, http_status: httpStatus, body },
  };
}
