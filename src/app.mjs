// 페이지 연결: 실제 정보판, 합성 장애 재생실. 상대 경로만 사용한다.
import { emptyState, replayFixture, checkExpected, SchemaError } from './core.mjs';
import { fetchSignal, liveView, withPreviousDay } from './live-source.mjs';
import {
  renderBoard, replayLogHtml, esc,
  fxCardHtml, footerSourceHtml, staleBandHtml, formatHeaderClock, barsCardHtml, overviewHtml, convertFx, fxRatesFrom,
  dailyPoints, dailyUrl, monthlyAverages, monthlyUrl, recordsHtml, recordRawDates, berlinDate,
} from './render.mjs';
import { PRIMARY_SIGNAL, AUX_SIGNALS, ALL_SIGNALS, PATHS } from './signals.mjs';

const $ = (id) => document.getElementById(id);
const ASSETS = 't04-assets';
const REF_TIMEOUT_MS = 10000;
const REFRESH_MS = 10 * 60 * 1000;
const FAILS = [['timeout', 'TIMEOUT'], ['auth-401', 'AUTH-401'], ['rate-429', 'RATE-429'], ['offline', 'OFFLINE'], ['schema-break', 'SCHEMA-BREAK']];

async function getJson(path) {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} (${path})`);
  return res.json();
}

/* ---------- 실제 정보판 ---------- */
let liveState = null; // 저장 기록(주 지표)
let auxStates = {};
let views = {}; // 화면에 보이는 값: 최신 조회값, 실패하면 직전 값 + stale
let fxRates = {};
let loadRun = 0;
let loadedAt = 0;
let barsSignal = PRIMARY_SIGNAL.signal_id;
let barsPeriod = 'daily';
// 일별·월별 참고 추이(표시 전용 메모리 캐시). 저장 기록·state와 섞지 않는다.
const refs = { daily: {}, monthly: {} };
const REF_QUERIES = {
  daily: { url: dailyUrl, parse: dailyPoints },
  monthly: { url: monthlyUrl, parse: monthlyAverages },
};
const fxUi = { amount: '1', currency: 'USD', direction: 'toKrw' };

function drawBars() {
  $('live-bars').innerHTML = barsCardHtml(
    { [PRIMARY_SIGNAL.signal_id]: liveState || emptyState(), ...auxStates }, barsSignal, { period: barsPeriod, ...refs },
  );
}

/** 선택한 통화·기간으로 추이를 그리고, 필요한 참고 추이 조회를 시작한다. */
function showBars() {
  drawBars();
  ensureRef(barsPeriod, barsSignal);
}

/** 참고 추이 조회 1회. 실패는 { code, detail }로 던진다. */
async function fetchRef(period, signal) {
  const { url, parse } = REF_QUERIES[period];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REF_TIMEOUT_MS);
  try {
    const res = await fetch(url(signal), { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) {
      const code = res.status === 401 || res.status === 403 ? 'auth' : res.status === 429 ? 'rate_limit' : 'offline';
      throw { code, detail: `HTTP ${res.status}` };
    }
    let body;
    try { body = await res.json(); } catch (e) {
      if (e instanceof SyntaxError) throw new SchemaError('JSON이 아닙니다');
      throw e;
    }
    return parse(body, signal);
  } catch (e) {
    if (ctrl.signal.aborted) throw { code: 'timeout' };
    if (e instanceof SchemaError) throw { code: 'schema_error', detail: e.message };
    if (e?.code && typeof e.code === 'string') throw e;
    throw { code: 'offline' };
  } finally {
    clearTimeout(timer);
  }
}

/** 기간·통화별 1회만 조회한다. 실패한 것은 "다시 불러오기"(force)로만 다시 조회한다. */
async function ensureRef(period, id, force = false) {
  const cache = refs[period];
  if (cache[id] && !(force && cache[id].status === 'error')) return;
  const signal = ALL_SIGNALS.find((s) => s.signal_id === id);
  if (!signal) return;
  cache[id] = { status: 'loading' };
  drawBars();
  try {
    cache[id] = { status: 'ok', data: await fetchRef(period, signal) };
  } catch (error) {
    cache[id] = { status: 'error', error };
  }
  drawBars();
  if (period === 'daily') drawOverview();
}

function drawFx() {
  // 입력 중에 자동 갱신돼도 입력칸을 다시 만들지 않는다.
  const input = $('fx-amount');
  if (input && !input.disabled) { updateFx(); return; }
  $('live-fx').innerHTML = fxCardHtml({ rates: fxRates, ui: fxUi });
}

function updateFx() {
  const out = convertFx({ ...fxUi, rates: fxRates });
  const r = $('fx-result');
  const t = $('fx-rate');
  if (r) r.textContent = out.result;
  if (t) t.textContent = out.rateText;
}

/** 저장 기록을 읽고, 카드·계산기·하단 출처에는 지금 조회한 최신값을 보인다. 최신값은 저장하지 않는다. */
async function loadLive() {
  loadRun += 1;
  const run = loadRun;
  loadedAt = Date.now();
  let notice = null;
  try {
    liveState = await getJson(PATHS.primaryState);
  } catch (e) {
    notice = `${PATHS.primaryState}을 읽지 못했습니다(${e.message}). ${liveState ? '마지막으로 읽은 상태를 그대로 보여 줍니다.' : '네트워크 연결을 확인한 뒤 다시 시도하세요.'}`;
  }
  const state = liveState || emptyState();
  const raws = await loadRaws(state);
  $('live-notice').innerHTML = notice ? `<div class="panel notice" role="status">${esc(notice)}</div>` : '';
  drawRecords(state, raws);
  const auxItems = await loadAux();
  auxStates = Object.fromEntries(auxItems.map((it) => [it.signal.signal_id, it.state]));
  const stored = { [PRIMARY_SIGNAL.signal_id]: state, ...auxStates };
  const noCache = (url, opts) => fetch(url, { ...opts, cache: 'no-store' });
  const latest = await Promise.all(ALL_SIGNALS.map(async (signal) => {
    const id = signal.signal_id;
    return [id, liveView(await fetchSignal(signal, { fetchImpl: noCache }), views[id] || stored[id])];
  }));
  if (run !== loadRun) return; // 더 늦게 시작한 조회가 있으면 그 결과만 반영한다.
  views = Object.fromEntries(latest);
  const primary = views[PRIMARY_SIGNAL.signal_id];
  drawStaleBand(primary);
  $('live-time').innerHTML = footerSourceHtml(primary);
  fxRates = fxRatesFrom(ALL_SIGNALS.map((signal) => ({ signal, state: views[signal.signal_id] })));
  // 모두 성공했으면 참고 추이도 새로 받는다. 실패했으면 받아 둔 것을 남긴다.
  if (latest.every(([, view]) => view.status.freshness === 'fresh')) {
    refs.daily = {};
    refs.monthly = {};
  }
  drawOverview();
  drawFx();
  showBars();
  // 카드의 "직전 영업일 대비"에는 세 통화의 일별 값이 필요하다.
  for (const signal of ALL_SIGNALS) ensureRef('daily', signal.signal_id);
}

/** 상단 통화 카드: 다시 그려도 선택한 카드와 키보드 초점은 유지한다. */
function drawOverview() {
  if (!Object.keys(views).length) return;
  const [state, ...aux] = ALL_SIGNALS.map((signal) => {
    const view = views[signal.signal_id];
    const cur = view.current_reading;
    return withPreviousDay(view, cur && berlinDate(cur.source_time), refs.daily[signal.signal_id]?.data);
  });
  const auxItems = AUX_SIGNALS.map((signal, i) => ({ signal, state: aux[i] }));
  const box = $('overview-cards');
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.signal : '';
  box.innerHTML = overviewHtml(state, auxItems, barsSignal);
  if (focused) box.querySelector(`[data-signal="${focused}"]`)?.focus({ preventScroll: true });
}

/** 기록 목록의 최근 날짜와 현재값 날짜의 원본 응답을 읽는다. 못 읽은 날짜는 null. */
async function loadRaws(state) {
  const dates = new Set(recordRawDates(state));
  const current = state.current_reading?.record_date;
  if (current) dates.add(current);
  return Object.fromEntries(await Promise.all([...dates].map(async (date) => {
    try { return [date, await getJson(PATHS.primaryRaw(encodeURIComponent(date)))]; } catch { return [date, null]; }
  })));
}

/** 날짜별 기록: details는 index.html에 있고 제목과 안쪽만 다시 그려 열림 상태를 유지한다. */
function drawRecords(state, raws) {
  $('records-title').textContent = `날짜별 기록 ${state.daily_readings?.length ?? 0}건`;
  $('records-body').innerHTML = recordsHtml(state, raws);
}

/** 실패 안내 띠: 사용자가 펼친 상태는 다시 읽어도 유지한다. */
function drawStaleBand(state) {
  const band = $('stale-band');
  const wasOpen = band.querySelector('details')?.open;
  band.innerHTML = staleBandHtml(state);
  if (wasOpen) band.querySelector('details')?.setAttribute('open', '');
}

async function loadAux() {
  return Promise.all(AUX_SIGNALS.map(async (signal) => {
    let state = null;
    try { state = await getJson(PATHS.auxState(signal.signal_id)); } catch { state = null; }
    return { signal, state };
  }));
}

/* ---------- 합성 재생실 ---------- */
let rState = emptyState();
let rLog = [];
const fixtureCache = new Map();

async function fixture(name) {
  if (!fixtureCache.has(name)) fixtureCache.set(name, await getJson(`${ASSETS}/fixtures/${name}.json`));
  return fixtureCache.get(name);
}

function drawReplay(notice) {
  renderBoard($('replay-board'), rState, {
    onRetry: () => play('recover-d2'),
    retryTestId: 'replay-retry-button',
    retryLabel: '다시 시도 (T04-RECOVER-D2 재생)',
    retryNote: '합성 재생실의 다시 시도는 T04-RECOVER-D2를 재생합니다.',
    emptyText: '재생 전: 위 시나리오 버튼으로 fixture를 재생하세요.',
    notice,
  });
  $('replay-log').innerHTML = replayLogHtml(rLog);
}

function resetReplay() {
  rState = emptyState();
  rLog = [];
  drawReplay();
}

/** 마지막으로 누른 재생만 반영한다. 파일을 받는 동안 다른 버튼을 눌러도 결과가 섞이지 않는다. */
let rRun = 0;

function applyFixture(fx) {
  const { state } = replayFixture(rState, fx);
  rState = state;
  const check = checkExpected(state, fx.expected);
  rLog.push({
    n: rLog.length + 1, fixture_id: fx.fixture_id, error_code: state.status?.error_code ?? 'none',
    rows: state.daily_readings.length, stored: state.current_reading?.normalized_value ?? null,
    delta: state.last_delta, check,
  });
}

/** 필요한 fixture를 모두 받은 뒤 한 번에 순서대로 적용한다. */
async function playAll(names, run) {
  try {
    const list = await Promise.all(names.map(fixture));
    if (run !== rRun) return;
    list.forEach(applyFixture);
    drawReplay();
  } catch (e) {
    if (run === rRun) drawReplay(`fixture 재생 실패: ${e.message}`);
  }
}

function play(name) {
  rRun += 1;
  return playAll([name], rRun);
}

function scenario(names) {
  rRun += 1;
  resetReplay();
  return playAll(names, rRun);
}

function buildReplayButtons() {
  const mk = (label, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = label;
    b.addEventListener('click', fn);
    $('replay-scenarios').appendChild(b);
  };
  mk('정상: D1-A→D1-B→D2', () => scenario(['normal-d1-a', 'normal-d1-b', 'normal-d2']));
  for (const [file, label] of FAILS) {
    mk(`D1-A→D1-B→${label}`, () => scenario(['normal-d1-a', 'normal-d1-b', file]));
  }
  mk('회복: D1-A→D1-B→TIMEOUT→다시 시도(RECOVER-D2)', () => scenario(['normal-d1-a', 'normal-d1-b', 'timeout', 'recover-d2']));
}

/* ---------- 기타 ---------- */
/** 재생실: 사이드바 아이콘 클릭이나 주소 해시 #replay로 오면 접이식을 연다. */
function wireReplayOpen() {
  const box = $('replay');
  const open = () => { box.open = true; };
  const openIfHash = () => { if (location.hash === '#replay') open(); };
  // 해시가 이미 #replay면 hashchange가 없으므로 클릭에서도 연다.
  document.querySelector('.sidebar a[href="#replay"]').addEventListener('click', open);
  window.addEventListener('hashchange', openIfHash);
  openIfHash();
}

/** 사이드바 현재 위치 강조(선택 기능). IntersectionObserver가 없으면 건너뛴다. */
function highlightNav() {
  if (typeof IntersectionObserver === 'undefined') return;
  const links = [...document.querySelectorAll('.sidebar a[href^="#"]')];
  const byId = new Map(links.map((a) => [a.getAttribute('href').slice(1), a]));
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      links.forEach((a) => a.removeAttribute('aria-current'));
      byId.get(e.target.id)?.setAttribute('aria-current', 'true');
    }
  }, { rootMargin: '-30% 0px -60% 0px' });
  for (const id of byId.keys()) { const t = document.getElementById(id); if (t) io.observe(t); }
}

/** 환율 추이 기간 탭(제목 줄의 정적 버튼): 선택 표시를 바꾸고 카드 본문만 다시 그린다. */
function wireBars() {
  const tabs = $('period-tabs');
  const list = [...tabs.querySelectorAll('[role="tab"]')];
  const select = (b) => {
    barsPeriod = b.dataset.period;
    for (const t of list) {
      const on = t === b;
      t.classList.toggle('on', on);
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    }
    showBars();
  };
  $('live-bars').addEventListener('click', (e) => {
    if (e.target.closest('[data-action="ref-retry"]')) ensureRef(barsPeriod, barsSignal, true);
  });
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[role="tab"]');
    if (b) select(b);
  });
  tabs.addEventListener('keydown', (e) => {
    const b = e.target.closest('[role="tab"]');
    if (!b || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    let i = list.indexOf(b);
    if (e.key === 'ArrowLeft') i = (i + list.length - 1) % list.length;
    else if (e.key === 'ArrowRight') i = (i + 1) % list.length;
    else i = e.key === 'Home' ? 0 : list.length - 1;
    select(list[i]);
    list[i].focus();
  });
}

/** 상단 통화 카드: 클릭 또는 Enter/Space로 고르면 환율 추이가 그 통화로 바뀐다. 카드는 선택 표시만 바꾼다. */
function wireCards() {
  const box = $('overview-cards');
  const select = (card) => {
    barsSignal = card.dataset.signal;
    for (const c of box.querySelectorAll('[data-signal]')) c.setAttribute('aria-pressed', String(c === card));
    showBars();
  };
  box.addEventListener('click', (e) => {
    const card = e.target.closest('[data-signal]');
    if (card) select(card);
  });
  box.addEventListener('keydown', (e) => {
    const card = e.target.closest('[data-signal]');
    if (!card || !['Enter', ' '].includes(e.key)) return;
    e.preventDefault();
    select(card);
  });
}

/** 환율 계산기: 입력 즉시 결과만 갱신한다. */
function wireFx() {
  const box = $('live-fx');
  box.addEventListener('input', (e) => {
    if (e.target.id === 'fx-amount') { fxUi.amount = e.target.value; updateFx(); }
  });
  box.addEventListener('change', (e) => {
    if (e.target.id === 'fx-currency') { fxUi.currency = e.target.value; updateFx(); }
  });
  box.addEventListener('click', (e) => {
    const b = e.target.closest('#fx-direction');
    if (!b) return;
    fxUi.direction = fxUi.direction === 'toKrw' ? 'fromKrw' : 'toKrw';
    b.dataset.direction = fxUi.direction;
    b.querySelector('.fx-dir-text').textContent = fxUi.direction === 'toKrw' ? '외화 → 원' : '원 → 외화';
    b.setAttribute('aria-label', `계산 방향 바꾸기: 현재 ${fxUi.direction === 'toKrw' ? '외화에서 원' : '원에서 외화'}`);
    updateFx();
  });
}

/** 상단 시계: 매초 현재 시각(Asia/Seoul)을 계산해 바뀐 글자만 갱신한다. 숨겨진 탭에서 타이머가 느려져도 매번 새로 계산하므로 어긋나지 않는다. */
function startClock() {
  const dateEl = $('header-date');
  const timeEl = $('header-time');
  const tick = () => {
    const { dateText, timeText } = formatHeaderClock(new Date());
    if (dateEl.textContent !== dateText) dateEl.textContent = dateText;
    if (timeEl.textContent !== timeText) timeEl.textContent = timeText;
  };
  tick();
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
}

function start() {
  startClock();
  buildReplayButtons();
  wireReplayOpen();
  $('live-retry').addEventListener('click', () => loadLive());
  wireBars();
  wireCards();
  wireFx();
  highlightNav();
  drawReplay();
  loadLive();
  // 열어 둔 화면도 최신값을 유지한다: 10분마다, 그리고 오래 숨겨졌다가 돌아올 때 다시 조회한다.
  const refreshIfOld = () => { if (!document.hidden && Date.now() - loadedAt >= REFRESH_MS) loadLive(); };
  setInterval(refreshIfOld, 60 * 1000);
  document.addEventListener('visibilitychange', refreshIfOld);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}

export { esc };
