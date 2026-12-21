/**
 * 제주 선상 낚시 자리(선적) 선택 가이드 — 계산 엔진 (순수 함수 모듈)
 *
 * 근거: docs/jeju-seat-selection-logic.md (자비스 '낚시이야기' 회신 정리본, 2026-12-21)
 *   - boat-entry-predict + 3원 벡터 합성(해류/조류 + 풍압표류)
 *   - Δ = (COG(V_ship) - Heading) mod 360°, Heading = 풍향(불어오는 방향)
 *   - CALM_MS = 2.0 m/s, 짝물 |Δ| ≤ 30° AND 풍속 ≥ 5.0 m/s, 파고 참고 1.5 m
 *   - 10인승 좌석 3요소 모델: ① 끝자리 근접도 ② 퍼지는 띠 가장자리 투영 ③ 오전 진행방향 앞선 자리
 *
 * 좌표 규약
 *   - 방향(°): 0=북, 90=동, 180=남, 270=서 (시계방향)
 *   - 풍향(windDirDeg): 바람이 '불어오는' 방향 (기상청/Open-Meteo wind_direction_10m)
 *   - 해류·조류 방향(currentDirDeg): 물이 '흐르는' 방향 (Open-Meteo ocean_current_direction)
 *   - 선수 좌표계(Δ): 선수 0°, 우현(오른쪽) 90°, 선미 180°, 좌현(왼쪽) 270°
 */

export const CALM_MS = 2.0;
export const PAIR_TIDE_WIND_MS = 5.0;
export const PAIR_TIDE_MAX_DELTA_DEG = 30;
export const WAVE_WARN_M = 1.5;
export const MIN_WIND_DRIFT_MS = 0.07;
export const MAX_WIND_DRIFT_MS = 0.32;

/** 시간대별 표 구간 (05:00 ~ 17:00) */
export const HOURS = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
/** 오전 기준 자리 순위 구간 (07:00 ~ 12:00) */
export const MORNING_HOURS = [7, 8, 9, 10, 11, 12];

/** 제주 4해역 기본 조류 방향(흐르는 쪽, °)과 기준 유속(m/s) — Open-Meteo Marine 실패·수동 시 폴백 */
export const SEA_AREAS = {
  west: {
    id: 'west', name: '서쪽바다', note: '한림·신창 — 조류 비중 높음(밀물 북, 썰물 남)',
    floodDirDeg: 0, ebbDirDeg: 180, defaultSpeedMs: 0.40,
  },
  south: {
    id: 'south', name: '남쪽바다', note: '서귀포·모슬포·사계·강정 — 대마난류 지배(밀물 서, 썰물 동)',
    floodDirDeg: 270, ebbDirDeg: 90, defaultSpeedMs: 0.55,
  },
  east: {
    id: 'east', name: '동쪽바다', note: '성산 — 조석파 분리 지점(밀물 북, 썰물 남)',
    floodDirDeg: 0, ebbDirDeg: 180, defaultSpeedMs: 0.25,
  },
  north: {
    id: 'north', name: '북쪽바다', note: '제주·애월 — 제주해협 반시계 회전조류(밀물 서, 썰물 동)',
    floodDirDeg: 270, ebbDirDeg: 90, defaultSpeedMs: 0.30,
  },
};

/**
 * 제주 9개 항구 매핑표 (물때 웹앱 영문 코드와 동일)
 *  - area: 해역 4방위 코드 (SEA_AREAS)
 *  - khoa: 참고용 KHOA 관측점(실시간 미연동, Open-Meteo Marine 좌표 격자 우선)
 */
export const PORTS = [
  {
    id: 'hallim', name: '한림항', label: '한림항 · 주력', area: 'west',
    lat: 33.414, lon: 126.262,
    khoa: { code: '23LTC02', name: '제주도서측', lat: 33.368, lon: 126.1758 },
  },
  {
    id: 'sinchang', name: '신창항', label: '신창항 · 주력', area: 'west',
    lat: 33.344, lon: 126.173,
    khoa: { code: '23LTC02', name: '제주도서측', lat: 33.368, lon: 126.1758 },
  },
  {
    id: 'jeju', name: '제주항(서부두)', label: '제주항(서부두)', area: 'north',
    lat: 33.527, lon: 126.543,
    khoa: { code: '22MTC03', name: '제주해협', lat: 33.7825, lon: 126.5875 },
  },
  {
    id: 'aewol', name: '애월항', label: '애월항', area: 'north',
    lat: 33.466, lon: 126.329,
    khoa: { code: '22MTC03', name: '제주해협', lat: 33.7825, lon: 126.5875 },
  },
  {
    id: 'moseulpo', name: '모슬포항', label: '모슬포항', area: 'south',
    lat: 33.218, lon: 126.251,
    khoa: { code: 'Open-Meteo Marine', name: '남부 격자', lat: null, lon: null },
  },
  {
    id: 'sagye', name: '사계항', label: '사계항', area: 'south',
    lat: 33.227, lon: 126.308,
    khoa: { code: 'Open-Meteo Marine', name: '남부 격자', lat: null, lon: null },
  },
  {
    id: 'gangjeong', name: '강정항', label: '강정항', area: 'south',
    lat: 33.226, lon: 126.476,
    khoa: { code: 'Open-Meteo Marine', name: '남부 격자', lat: null, lon: null },
  },
  {
    id: 'seogwipo', name: '서귀포항', label: '서귀포항', area: 'south',
    lat: 33.240, lon: 126.562,
    khoa: { code: 'Open-Meteo Marine', name: '남부 격자', lat: null, lon: null },
  },
  {
    id: 'seongsan', name: '성산항', label: '성산항(성산포)', area: 'east',
    lat: 33.475, lon: 126.928,
    khoa: { code: '23LTC01', name: '우도북서측', lat: 33.5217, lon: 126.9339 },
  },
];

export function getPort(id) {
  return PORTS.find((p) => p.id === id) || PORTS[0];
}

/** 10인승 좌석 배치 — 선수↑. 좌현 1~5번(선수→선미), 우현 6~10번(선수→선미) */
export const SEATS = [
  { no: 1, side: 'port', sideKo: '좌현', row: 0, f: 2, s: -0.5, pos: '선수', name: '좌현 선수', short: '좌현선수' },
  { no: 2, side: 'port', sideKo: '좌현', row: 1, f: 1, s: -0.5, pos: '2번째', name: '좌현 2번째', short: '좌현2' },
  { no: 3, side: 'port', sideKo: '좌현', row: 2, f: 0, s: -0.5, pos: '중앙', name: '좌현 중앙', short: '좌현중앙' },
  { no: 4, side: 'port', sideKo: '좌현', row: 3, f: -1, s: -0.5, pos: '4번째', name: '좌현 4번째', short: '좌현4' },
  { no: 5, side: 'port', sideKo: '좌현', row: 4, f: -2, s: -0.5, pos: '선미', name: '좌현 선미', short: '좌현선미' },
  { no: 6, side: 'starboard', sideKo: '우현', row: 0, f: 2, s: 0.5, pos: '선수', name: '우현 선수', short: '우현선수' },
  { no: 7, side: 'starboard', sideKo: '우현', row: 1, f: 1, s: 0.5, pos: '2번째', name: '우현 2번째', short: '우현2' },
  { no: 8, side: 'starboard', sideKo: '우현', row: 2, f: 0, s: 0.5, pos: '중앙', name: '우현 중앙', short: '우현중앙' },
  { no: 9, side: 'starboard', sideKo: '우현', row: 3, f: -1, s: 0.5, pos: '4번째', name: '우현 4번째', short: '우현4' },
  { no: 10, side: 'starboard', sideKo: '우현', row: 4, f: -2, s: 0.5, pos: '선미', name: '우현 선미', short: '우현선미' },
];

export const COMPASS8 = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];

// ---------------------------------------------------------------------------
// 기본 수학 유틸
// ---------------------------------------------------------------------------

export const DEG = Math.PI / 180;
export const mod360 = (deg) => ((deg % 360) + 360) % 360;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function degToCompass8(deg) {
  if (deg === null || deg === undefined || Number.isNaN(deg)) return '';
  return COMPASS8[Math.round(mod360(deg) / 45) % 8];
}

export function compassLabel(deg) {
  if (deg === null || deg === undefined || Number.isNaN(deg)) return '—';
  return `${degToCompass8(deg)} ${Math.round(mod360(deg))}°`;
}

/** 방향(°, 흐르는 쪽) + 크기(m/s) → 벡터 (x=동, y=북) */
export function toVector(dirDeg, speed) {
  const r = mod360(dirDeg) * DEG;
  return { x: speed * Math.sin(r), y: speed * Math.cos(r) };
}

/** 벡터 (x=동, y=북) → 방향(흐르는 쪽, °), 크기 */
export function toPolar(v) {
  return { dirDeg: mod360(Math.atan2(v.x, v.y) / DEG), speed: Math.hypot(v.x, v.y) };
}

/**
 * 풍압표류 크기(m/s): clamp(0.07 + (wind_ms / 12) * 0.25, 0.07, 0.32), 풍속 0이면 0
 */
export function windDriftMagnitude(windMs) {
  if (!(windMs > 0)) return 0;
  return clamp(MIN_WIND_DRIFT_MS + (windMs / 12) * 0.25, MIN_WIND_DRIFT_MS, MAX_WIND_DRIFT_MS);
}

/**
 * 3원 벡터 합성 (해류/조류 우선 + 풍압표류)
 *  - Heading = 풍향(불어오는 방향)
 *  - 풍압표류: 방향 = 풍향 + 180°, 크기 = windDriftMagnitude(풍속)
 *  - V_ship = V_current + V_wind_drift, COG = 방향(V_ship)
 *  - Δ = (COG - Heading) mod 360
 */
export function computeVectors({ windDirDeg, windMs, currentDirDeg, currentMs }) {
  const headingDeg = mod360(windDirDeg);
  const driftMs = windDriftMagnitude(windMs);
  const driftDirDeg = mod360(windDirDeg + 180);
  const windV = toVector(driftDirDeg, driftMs);
  const curV = toVector(currentDirDeg, currentMs);
  const shipV = { x: curV.x + windV.x, y: curV.y + windV.y };
  const speed = Math.hypot(shipV.x, shipV.y);
  const cogDeg = speed > 1e-9 ? toPolar(shipV).dirDeg : null;
  const deltaDeg = cogDeg === null ? null : mod360(cogDeg - headingDeg);
  return { headingDeg, driftMs, driftDirDeg, windV, curV, shipV, shipSpeedMs: speed, cogDeg, deltaDeg };
}

/**
 * 4분면 판정: 0~90 우현쪽 선수 / 90~180 우현쪽 선미 / 180~270 좌현쪽 선미 / 270~360 좌현쪽 선수
 * 추가로 축(선수/선미/측면)과 좌우(우현/좌현/양현), 진입 모드(전후/측면/사선)를 함께 돌려준다.
 */
export function classifyEntry(deltaDeg) {
  if (deltaDeg === null || deltaDeg === undefined || Number.isNaN(deltaDeg)) {
    return {
      deltaDeg: null, quadrant: null, axis: null, side: null, axisSide: null,
      display: '판정 유보', mode: null, modeNote: '',
    };
  }
  const d = mod360(deltaDeg);
  const quadrant =
    d < 90 ? '우현쪽 선수' : d < 180 ? '우현쪽 선미' : d < 270 ? '좌현쪽 선미' : '좌현쪽 선수';
  const cos = Math.cos(d * DEG);
  const sin = Math.sin(d * DEG);
  const axis = Math.abs(cos) < 0.0872 ? '측면' : cos > 0 ? '선수' : '선미';
  const side = Math.abs(sin) < 0.0872 ? '양현' : sin > 0 ? '우현' : '좌현';

  let display = quadrant;
  if (axis === '선수' && side === '양현') display = '정선수 · 양현 대칭';
  else if (axis === '선미' && side === '양현') display = '정선미 · 양현 대칭';
  else if (axis === '측면') display = side === '우현' ? '우현 정측면' : '좌현 정측면';

  const dAxis = Math.min(d, Math.abs(d - 180), 360 - d);
  const dLat = Math.min(Math.abs(d - 90), Math.abs(d - 270));
  let mode = '사선진입';
  if (dAxis <= 15) mode = '전후진입';
  else if (dLat <= 15) mode = '측면진입';

  const modeNote =
    mode === '측면진입'
      ? '유리한 현 5자리 폭이 넓어 순번이 늦어도 무방'
      : mode === '전후진입'
        ? '유리한 끝 양현 코너 2자리를 먼저 선점'
        : '끝자리(코너) 중 띠 바깥 가장자리·진행방향 앞선 자리 우선';

  return { deltaDeg: d, quadrant, axis, side, axisSide: `${axis}·${side}`, display, mode, modeNote };
}

/** 짝물(S자 조류 어긋남) 경고: |Δ| ≤ 30° AND 풍속 ≥ 5.0 m/s */
export function isPairTideWarning(deltaDeg, windMs) {
  if (deltaDeg === null || deltaDeg === undefined || Number.isNaN(deltaDeg)) return false;
  if (!(windMs >= PAIR_TIDE_WIND_MS)) return false;
  const d = mod360(deltaDeg);
  return d <= PAIR_TIDE_MAX_DELTA_DEG || d >= 360 - PAIR_TIDE_MAX_DELTA_DEG;
}

/** 약풍 판정 유보: 풍속 < CALM_MS(2.0 m/s)이면 뱃머리 정렬이 안 되어 Δ 판정 무의미 */
export function isCalm(windMs) {
  if (windMs === null || windMs === undefined || Number.isNaN(windMs)) return true;
  return windMs < CALM_MS;
}

export function isWaveWarning(waveM) {
  return waveM !== null && waveM !== undefined && !Number.isNaN(waveM) && waveM >= WAVE_WARN_M;
}

// ---------------------------------------------------------------------------
// 10인승 좌석 순위 3요소 모델
// ---------------------------------------------------------------------------
//  좌표: (f, s) = (선수 방향 +, 우현 방향 +). 선수 0°, 우현 90° 기준.
//  ① 끝자리 근접도: tier = |f| (코너 2 > 끝에서 두 번째 1 > 중앙 0) — 그룹 분리 최우선
//  ② 훑는 띠 가장자리 투영: p = (cos(Δ+90°), sin(Δ+90°)) → |f·px + s·py| 큰 순
//  ③ 동률이면 오전 진행방향 앞선 자리: u = (cos Δ, sin Δ) → f·ux + s·uy 큰 순
// ---------------------------------------------------------------------------

export function seatProjection(seat, deltaDeg) {
  const d = mod360(deltaDeg);
  const u = { x: Math.cos(d * DEG), y: Math.sin(d * DEG) };
  const p = { x: Math.cos((d + 90) * DEG), y: Math.sin((d + 90) * DEG) };
  const projP = seat.f * p.x + seat.s * p.y;
  const projU = seat.f * u.x + seat.s * u.y;
  const tier = Math.abs(seat.f);
  const tierLabel = tier === 2 ? '코너' : tier === 1 ? '끝에서 2번째' : '중앙';
  return { tier, tierLabel, projP, projU, absProjP: Math.abs(projP) };
}

export function rankSeats(deltaDeg) {
  if (deltaDeg === null || deltaDeg === undefined || Number.isNaN(deltaDeg)) return [];
  const rows = SEATS.map((seat) => ({ seat, ...seatProjection(seat, deltaDeg) }));
  rows.sort((a, b) => {
    if (b.tier !== a.tier) return b.tier - a.tier;
    const ap = Math.round(a.absProjP * 1e6) / 1e6;
    const bp = Math.round(b.absProjP * 1e6) / 1e6;
    if (bp !== ap) return bp - ap;
    const au = Math.round(a.projU * 1e6) / 1e6;
    const bu = Math.round(b.projU * 1e6) / 1e6;
    if (bu !== au) return bu - au;
    return a.seat.no - b.seat.no;
  });
  // 공동 순위(경쟁 순위): ①·②·③ 값이 모두 같으면 같은 순위
  const sameKey = (a, b) =>
    a.tier === b.tier &&
    Math.abs(a.absProjP - b.absProjP) < 1e-4 &&
    Math.abs(a.projU - b.projU) < 1e-4;
  let rank = 0;
  for (let i = 0; i < rows.length; i++) {
    if (i === 0 || !sameKey(rows[i], rows[i - 1])) rank = i + 1;
    rows[i].rank = rank;
    rows[i].tied = rows.some((o, j) => j !== i && sameKey(o, rows[i]));
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 조석(밀물/썰물) 판정 유틸
// ---------------------------------------------------------------------------

/** "HHMM" + "L"/"H" → 분 단위 */
export function parseTideHHMM(code) {
  const hh = Number(code.slice(0, 2));
  const mm = Number(code.slice(2, 4));
  return { minutes: hh * 60 + mm, type: code.slice(4) === 'L' ? 'low' : 'high', hh, mm };
}

/** 날짜 문자열("YYYY-MM-DD") 이동 */
export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * tidesJson(data/tides-jeju.json)에서 dateStr 전날·당일·다음 날 조석 이벤트를 모아
 * 절대 분(minutes, UTC 기준 일수*1440 + 분) 순으로 정렬해 돌려준다.
 */
export function buildTideEvents(tidesJson, portId, dateStr) {
  const portData = tidesJson?.ports?.[portId];
  if (!portData) return { events: [], day: null };
  const events = [];
  for (const offset of [-1, 0, 1]) {
    const ds = addDays(dateStr, offset);
    const rec = portData[ds];
    if (!rec) continue;
    const dayIndex = Math.round(Date.parse(ds + 'T00:00:00Z') / 86400000);
    for (const code of rec[2] || []) {
      const t = parseTideHHMM(code);
      events.push({ date: ds, minutes: t.minutes, type: t.type, abs: dayIndex * 1440 + t.minutes });
    }
  }
  events.sort((a, b) => a.abs - b.abs);
  const rec = portData[dateStr];
  const day = rec ? { tideName: rec[0], currentPct: rec[1], tides: rec[2] || [] } : null;
  return { events, day };
}

/**
 * 특정 날짜·시각(KST, 정시)의 물때 상태.
 *  간조(L) 이후 다음 만조(H) 전까지 = 밀물(flood), 만조 이후 다음 간조 전까지 = 썰물(ebb)
 */
export function tideStateAt(events, dateStr, hour) {
  if (!events || events.length === 0) return null;
  const dayIndex = Math.round(Date.parse(dateStr + 'T00:00:00Z') / 86400000);
  const abs = dayIndex * 1440 + hour * 60;
  let last = null;
  let next = null;
  for (const ev of events) {
    if (ev.abs <= abs) last = ev;
    if (ev.abs > abs && next === null) next = ev;
  }
  if (last) return last.type === 'low' ? 'flood' : 'ebb';
  if (next) return next.type === 'high' ? 'flood' : 'ebb';
  return null;
}

// ---------------------------------------------------------------------------
// 예측 조립
// ---------------------------------------------------------------------------

/**
 * @param {object} p
 * @param {object} p.port            PORTS 항목
 * @param {string} p.dateStr         "YYYY-MM-DD" (KST)
 * @param {object} [p.tideInfo]      buildTideEvents() 결과 {events, day}
 * @param {Array}  [p.windHourly]    길이 24, 항목 {speedMs, dirDeg} | null  (풍향=불어오는 방향)
 * @param {Array}  [p.marineHourly]  길이 24, 항목 {waveM, currentDirDeg, currentMs} | null
 * @param {object|null} [p.manual]   {windDirDeg, windMs, tide:'flood'|'ebb'} | null
 */
export function buildPrediction({ port, dateStr, tideInfo, windHourly, marineHourly, manual }) {
  const area = SEA_AREAS[port.area];
  const manualOn = !!(manual && manual.enabled !== false);
  const hours = [];

  for (const hour of HOURS) {
    const tideAuto = tideInfo ? tideStateAt(tideInfo.events, dateStr, hour) : null;
    const tide = manualOn ? manual.tide : (tideAuto || 'flood');
    const tideSource = manualOn ? 'manual' : (tideAuto ? 'tide-table' : 'default');

    // 바람
    let windDirDeg = null;
    let windMs = null;
    let windSource = null;
    if (manualOn) {
      windDirDeg = mod360(manual.windDirDeg);
      windMs = Math.max(0, manual.windMs);
      windSource = 'manual';
    } else if (windHourly && windHourly[hour] && Number.isFinite(windHourly[hour].speedMs)
      && Number.isFinite(windHourly[hour].dirDeg)) {
      windDirDeg = mod360(windHourly[hour].dirDeg);
      windMs = windHourly[hour].speedMs;
      windSource = 'api';
    }

    // 해류/조류
    let currentDirDeg = null;
    let currentMs = null;
    let currentSource = null;
    if (manualOn) {
      currentDirDeg = tide === 'flood' ? area.floodDirDeg : area.ebbDirDeg;
      currentMs = area.defaultSpeedMs;
      currentSource = 'manual';
    } else if (marineHourly && marineHourly[hour]
      && Number.isFinite(marineHourly[hour].currentDirDeg) && Number.isFinite(marineHourly[hour].currentMs)
      && (marineHourly[hour].khoa === true || marineHourly[hour].currentMs > 0.02)) {
      // KHOA 조류(khoa:true)는 정조 무렵의 작은 유속도 실측값으로 그대로 사용
      currentDirDeg = mod360(marineHourly[hour].currentDirDeg);
      currentMs = marineHourly[hour].currentMs;
      currentSource = 'api';
    } else {
      currentDirDeg = tide === 'flood' ? area.floodDirDeg : area.ebbDirDeg;
      currentMs = area.defaultSpeedMs;
      currentSource = 'default';
    }

    // 파고 (Δ 수식에는 직접 들어가지 않는 참고 경보)
    let waveM = null;
    let waveSource = null;
    if (marineHourly && marineHourly[hour] && Number.isFinite(marineHourly[hour].waveM)) {
      waveM = marineHourly[hour].waveM;
      waveSource = 'api';
    }

    const row = {
      hour,
      timeLabel: `${String(hour).padStart(2, '0')}:00`,
      tide,
      tideSource,
      windDirDeg, windMs, windSource,
      currentDirDeg, currentMs, currentSource,
      waveM, waveSource,
      tideName: tideInfo?.day?.tideName ?? null,
      currentPct: tideInfo?.day?.currentPct ?? null,
    };

    if (windDirDeg === null || windMs === null || currentDirDeg === null || currentMs === null) {
      Object.assign(row, {
        vx: null, vy: null, cogDeg: null, deltaDeg: null,
        quadrant: null, axis: null, side: null, display: '판정 유보', mode: null,
        calm: true, calmReason: windDirDeg === null ? '바람 데이터 없음' : '약풍 · 조류/엔진 영향 큼',
        pairTide: false, waveWarn: isWaveWarning(waveM),
        windDriftMs: null, shipSpeedMs: null, entry: classifyEntry(null),
      });
      hours.push(row);
      continue;
    }

    const vec = computeVectors({ windDirDeg, windMs, currentDirDeg, currentMs });
    const entry = classifyEntry(vec.deltaDeg);
    const calm = isCalm(windMs);
    row.vx = vec.shipV.x; row.vy = vec.shipV.y;
    row.cogDeg = vec.cogDeg;
    row.deltaDeg = vec.deltaDeg;
    row.quadrant = entry.quadrant;
    row.axis = entry.axis;
    row.side = entry.side;
    row.display = calm ? '판정 유보' : entry.display;
    row.mode = entry.mode;
    row.entry = entry;
    row.windDriftMs = vec.driftMs;
    row.shipSpeedMs = vec.shipSpeedMs;
    row.calm = calm;
    row.calmReason = calm ? '약풍 · 조류/엔진 영향 큼' : null;
    row.pairTide = !calm && isPairTideWarning(vec.deltaDeg, windMs);
    row.waveWarn = isWaveWarning(waveM);
    hours.push(row);
  }

  // ── 오전(07~12시) 기준 종합 ──────────────────────────────────────────────
  const mRows = hours.filter((h) => MORNING_HOURS.includes(h.hour));
  const valid = mRows.filter((r) => r.windMs !== null && r.cogDeg !== null);
  let morning = null;
  let ranking = [];

  if (valid.length > 0) {
    const n = valid.length;
    const shipX = valid.reduce((s, r) => s + r.vx, 0) / n;
    const shipY = valid.reduce((s, r) => s + r.vy, 0) / n;
    // 평균 풍하 방향 벡터(풍향+180° = 바람이 가는 쪽) → 평균 풍향(불어오는 쪽)
    const down = valid.map((r) => toVector(r.windDirDeg + 180, 1));
    const dx = down.reduce((s, v) => s + v.x, 0) / n;
    const dy = down.reduce((s, v) => s + v.y, 0) / n;
    const headingDeg = mod360(toPolar({ x: dx, y: dy }).dirDeg + 180);
    const shipSpeed = Math.hypot(shipX, shipY);
    const cogDeg = shipSpeed > 1e-9 ? toPolar({ x: shipX, y: shipY }).dirDeg : null;
    const deltaDeg = cogDeg === null ? null : mod360(cogDeg - headingDeg);
    const windMs = valid.reduce((s, r) => s + r.windMs, 0) / n;
    const calm = isCalm(windMs);
    const entry = classifyEntry(deltaDeg);
    const waves = mRows.map((r) => r.waveM).filter((v) => v !== null && Number.isFinite(v));
    const waveMaxM = waves.length ? Math.max(...waves) : null;
    const anyPairHour = valid.some((r) => r.pairTide);
    const pairTide = !calm && (isPairTideWarning(deltaDeg, windMs) || anyPairHour);
    const anyCalmHour = valid.some((r) => r.calm);
    const fallbackHours = valid.filter((r) => r.currentSource === 'default').length;
    const apiCurrentHours = valid.filter((r) => r.currentSource === 'api').length;
    const manualHours = valid.filter((r) => r.currentSource === 'manual').length;

    morning = {
      deltaDeg,
      cogDeg,
      headingDeg,
      windMs,
      windDirDeg: headingDeg,
      waveMaxM,
      shipSpeedMs: shipSpeed,
      calm,
      anyCalmHour,
      pairTide,
      waveWarn: isWaveWarning(waveMaxM),
      entry,
      quadrant: entry.quadrant,
      axis: entry.axis,
      side: entry.side,
      display: calm ? '판정 유보 (약풍)' : entry.display,
      mode: entry.mode,
      modeNote: entry.modeNote,
      currentSource: manualHours === n ? 'manual' : (apiCurrentHours === n ? 'api' : fallbackHours > 0 ? 'mixed' : 'api'),
    };
    ranking = rankSeats(morning.deltaDeg);
  }

  // 전체 시간대 데이터 출처 요약
  const allRows = hours;
  const apiWind = allRows.filter((r) => r.windSource === 'api').length;
  const manualCount = allRows.filter((r) => r.windSource === 'manual').length;
  const apiCur = allRows.filter((r) => r.currentSource === 'api').length;
  const defaultCur = allRows.filter((r) => r.currentSource === 'default').length;
  const missingWind = allRows.filter((r) => r.windSource === null).length;
  const sources = {
    total: allRows.length,
    apiWind, manualCount, missingWind,
    apiCurrent: apiCur, defaultCurrent: defaultCur,
    manual: manualOn,
  };

  return { port, dateStr, area, hours, morning, ranking, sources };
}

/** 오전 TOP 3 (공동 순위 포함해 상위 3석) */
export function topSeats(ranking, n = 3) {
  if (!ranking || ranking.length === 0) return [];
  const sorted = [...ranking].sort((a, b) => a.rank - b.rank || a.seat.no - b.seat.no);
  const out = [];
  const seenRanks = new Set();
  for (const r of sorted) {
    if (out.length >= n) break;
    // 공동 순위는 한 번에 2자리까지 포함하되 n명 초과 시 자른다
    out.push(r);
    seenRanks.add(r.rank);
  }
  return out;
}

/** 테스트·디버그용: 검증 사례 직접 계산 */
export function evaluateScenario({ portId, windDirDeg, windMs, tide, currentDirDeg, currentMs, tideInfo, dateStr = '2026-12-21' }) {
  const port = getPort(portId);
  const area = SEA_AREAS[port.area];
  const curDir = currentDirDeg ?? (tide === 'flood' ? area.floodDirDeg : area.ebbDirDeg);
  const curMs = currentMs ?? area.defaultSpeedMs;
  const vec = computeVectors({ windDirDeg, windMs, currentDirDeg: curDir, currentMs: curMs });
  const entry = classifyEntry(vec.deltaDeg);
  return {
    port, area, ...vec, ...entry,
    calm: isCalm(windMs),
    pairTide: isCalm(windMs) ? false : isPairTideWarning(vec.deltaDeg, windMs),
    currentDirDeg: curDir, currentMs: curMs,
    ranking: rankSeats(vec.deltaDeg),
  };
}
