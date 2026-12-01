// 추적 신호 정의 (브라우저·Node 공용, 외부 의존성 없음).
// 주 지표(채점 대상) 1개 + 보조 지표(참고용) 2개. 모두 Frankfurter(ECB 기준환율), 키 불필요.

export const SOURCE_NAME = 'Frankfurter API (ECB 유럽중앙은행 기준환율)';
export const SOURCE_HOME = 'https://frankfurter.dev/';
export const ECB_PUBLISH_LOCAL_TIME = '16:00';   // ECB 기준환율 고시 시각(프랑크푸르트 현지)
export const ECB_PUBLISH_TIMEZONE = 'Europe/Berlin';

const api = (base) => `https://api.frankfurter.dev/v1/latest?base=${base}&symbols=KRW`;

/**
 * multiplier: 원본 rates.KRW(외화 1단위당 원)에 곱하는 값. 엔은 관례대로 100엔당.
 * decimals: 정규화 값 반올림 자릿수.
 */
export const PRIMARY_SIGNAL = Object.freeze({
  signal_id: 'krw-per-usd',
  label: '원/달러 환율',
  base: 'USD',
  unit: 'KRW/USD',
  unit_ko: '원 (1달러당)',
  multiplier: 1,
  decimals: 2,
  url: api('USD'),
  role: 'primary',
});

export const AUX_SIGNALS = Object.freeze([
  Object.freeze({
    signal_id: 'krw-per-100jpy', label: '원/엔 환율 (100엔당)', base: 'JPY', unit: 'KRW/100JPY',
    unit_ko: '원 (100엔당)', multiplier: 100, decimals: 2, url: api('JPY'), role: 'aux',
  }),
  Object.freeze({
    signal_id: 'krw-per-cny', label: '원/위안 환율', base: 'CNY', unit: 'KRW/CNY',
    unit_ko: '원 (1위안당)', multiplier: 1, decimals: 2, url: api('CNY'), role: 'aux',
  }),
]);

export const ALL_SIGNALS = Object.freeze([PRIMARY_SIGNAL, ...AUX_SIGNALS]);

/** 파일 위치 규칙 (fetch-live 가 쓰고 화면이 읽는다). */
export const PATHS = Object.freeze({
  primaryState: 'data/state.json',                         // 주 지표 상태(core state)
  primaryRaw: (recordDate) => `data/raw/${recordDate}.json`, // 주 지표 원본 응답
  // 'aux'는 Windows 예약 장치 이름이라 폴더명으로 쓰지 않는다.
  auxState: (signalId) => `data/extra/${signalId}.json`,     // 보조 지표 상태(core state, 신호별)
  auxRaw: (signalId, recordDate) => `data/raw-extra/${signalId}/${recordDate}.json`,
});

/** 원본 rates.KRW → 정규화 값. 부동소수 오차 없이 반올림. */
export function toNormalizedValue(signal, rawKrw) {
  return Number((rawKrw * signal.multiplier).toFixed(signal.decimals));
}

/**
 * ECB 기준일(YYYY-MM-DD) → 출처 시각 ISO(UTC).
 * 규칙: 그 날짜 프랑크푸르트 현지 16:00(CET=UTC+1, CEST=UTC+2)을 UTC로 바꾼 값.
 */
export function ecbDateToSourceTime(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`invalid ECB date: ${date}`);
  const [h, m] = ECB_PUBLISH_LOCAL_TIME.split(':').map(Number);
  const guess = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h, m);
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: ECB_PUBLISH_TIMEZONE, timeZoneName: 'longOffset' });
  const off = fmt.formatToParts(new Date(guess)).find((p) => p.type === 'timeZoneName').value; // "GMT+01:00"
  const mm = /GMT([+-])(\d{2}):(\d{2})/.exec(off);
  const offsetMin = mm ? (mm[1] === '-' ? -1 : 1) * (Number(mm[2]) * 60 + Number(mm[3])) : 0;
  return new Date(guess - offsetMin * 60000).toISOString();
}
