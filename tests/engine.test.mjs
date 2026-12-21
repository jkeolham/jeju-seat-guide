/**
 * 계산 엔진 단위 테스트 (Node 내장 test runner)
 * 실행: node --test tests/engine.test.mjs
 *
 * docs/jeju-seat-selection-logic.md 의 '사용자 교차검증 일치 4건' 및
 * 임계값(짝물·CALM_MS·파고)을 검증한다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  CALM_MS, PAIR_TIDE_WIND_MS, WAVE_WARN_M, PORTS, SEA_AREAS, SEATS, HOURS, MORNING_HOURS,
  mod360, degToCompass8, toVector, toPolar, windDriftMagnitude,
  computeVectors, classifyEntry, isPairTideWarning, isCalm, isWaveWarning,
  rankSeats, seatProjection, buildTideEvents, tideStateAt, buildPrediction,
  topSeats, evaluateScenario, getPort,
} from '../assets/engine.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TIDES = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'tides-jeju.json'), 'utf-8'));
const DATE = '2026-12-21';

const near = (actual, expected, tol, msg) => {
  assert.ok(Math.abs(actual - expected) <= tol,
    `${msg || ''} expected ${expected} ±${tol}, got ${actual}`);
};
const circularDiff = (a, b) => {
  const d = Math.abs(mod360(a) - mod360(b));
  return Math.min(d, 360 - d);
};

test('임계값 상수 — CALM_MS 2.0, 짝물 풍속 5.0, 짝물 |Δ| 30, 파고 1.5', () => {
  assert.equal(CALM_MS, 2.0);
  assert.equal(PAIR_TIDE_WIND_MS, 5.0);
  assert.equal(WAVE_WARN_M, 1.5);
  assert.equal(HOURS.length, 13);
  assert.equal(HOURS[0], 5);
  assert.equal(HOURS[12], 17);
  assert.deepEqual(MORNING_HOURS, [7, 8, 9, 10, 11, 12]);
});

test('항구 매핑표 — 제주 9개 항구·해역·KHOA 관측점', () => {
  const ids = PORTS.map((p) => p.id);
  assert.deepEqual(ids, ['hallim', 'sinchang', 'jeju', 'aewol', 'moseulpo', 'sagye', 'gangjeong', 'seogwipo', 'seongsan']);
  const by = Object.fromEntries(PORTS.map((p) => [p.id, p]));
  assert.equal(by.hallim.area, 'west');
  assert.equal(by.sinchang.area, 'west');
  assert.equal(by.hallim.khoa.code, '23LTC02');
  assert.equal(by.sinchang.khoa.code, '23LTC02');
  assert.equal(by.jeju.area, 'north');
  assert.equal(by.aewol.area, 'north');
  assert.equal(by.jeju.khoa.code, '22MTC03');
  assert.equal(by.aewol.khoa.code, '22MTC03');
  assert.equal(by.seongsan.area, 'east');
  assert.equal(by.seongsan.khoa.code, '23LTC01');
  for (const id of ['moseulpo', 'sagye', 'gangjeong', 'seogwipo']) {
    assert.equal(by[id].area, 'south');
    assert.equal(by[id].khoa.code, 'Open-Meteo Marine');
  }
  // 해역 4방위 기본 조류 방향: 서(밀물 북/썰물 남), 남(밀물 서/썰물 동), 동(북/남), 북(서/동)
  assert.deepEqual([SEA_AREAS.west.floodDirDeg, SEA_AREAS.west.ebbDirDeg], [0, 180]);
  assert.deepEqual([SEA_AREAS.south.floodDirDeg, SEA_AREAS.south.ebbDirDeg], [270, 90]);
  assert.deepEqual([SEA_AREAS.east.floodDirDeg, SEA_AREAS.east.ebbDirDeg], [0, 180]);
  assert.deepEqual([SEA_AREAS.north.floodDirDeg, SEA_AREAS.north.ebbDirDeg], [270, 90]);
  // 좌현 1~5, 우현 6~10, 코너 4석(1·5·6·10)
  assert.deepEqual(SEATS.filter((s) => Math.abs(s.f) === 2).map((s) => s.no), [1, 5, 6, 10]);
});

test('방향·벡터 유틸 — 8방위와 왕복 변환', () => {
  assert.equal(degToCompass8(0), '북');
  assert.equal(degToCompass8(45), '북동');
  assert.equal(degToCompass8(90), '동');
  assert.equal(degToCompass8(135), '남동');
  assert.equal(degToCompass8(180), '남');
  assert.equal(degToCompass8(225), '남서');
  assert.equal(degToCompass8(270), '서');
  assert.equal(degToCompass8(315), '북서');
  assert.equal(degToCompass8(359), '북');
  assert.equal(mod360(-10), 350);
  assert.equal(mod360(370), 10);
  const v = toVector(90, 2); // 동쪽 2 m/s
  near(v.x, 2, 1e-9); near(v.y, 0, 1e-9);
  const p = toPolar(toVector(225, 0.5));
  near(p.dirDeg, 225, 1e-9); near(p.speed, 0.5, 1e-9);
});

test('풍압표류 크기: clamp(0.07 + (wind_ms / 12) * 0.25, 0.07, 0.32), 풍속 0이면 0', () => {
  assert.equal(windDriftMagnitude(0), 0);
  assert.equal(windDriftMagnitude(-1), 0);
  near(windDriftMagnitude(0.001), 0.07, 1e-3, '최소값 clamp');
  near(windDriftMagnitude(3), 0.07 + (3 / 12) * 0.25, 1e-12);
  near(windDriftMagnitude(5), 0.07 + (5 / 12) * 0.25, 1e-12);
  near(windDriftMagnitude(12), 0.32, 1e-12);
  near(windDriftMagnitude(25), 0.32, 1e-12, '최대값 clamp');
});

test('검증 사례 1 — 제주 서쪽 · 북서풍 · 밀물 → Δ≈45° 우현쪽 선수', () => {
  // (a) 사용자 검증의 이론값 Δ=45° 직접 입력 → 우현쪽 선수
  const q45 = classifyEntry(45);
  assert.equal(q45.quadrant, '우현쪽 선수');
  assert.equal(q45.axis, '선수');
  assert.equal(q45.side, '우현');
  // (b) 3원 벡터 합성: 북서풍 315° · 5 m/s, 해역 기본 밀물 조류(북 0°, 0.40 m/s)
  const s = evaluateScenario({ portId: 'hallim', windDirDeg: 315, windMs: 5, tide: 'flood' });
  assert.equal(s.driftDirDeg, 135, '풍압표류 방향 = 풍향 + 180°');
  assert.equal(s.quadrant, '우현쪽 선수');
  assert.equal(s.axis, '선수');
  assert.ok(s.deltaDeg > 45 && s.deltaDeg < 90, `Δ=${s.deltaDeg} 는 0~90°(우현쪽 선수) 구간`);
  // (c) 조류가 우세할수록 이론값 45°에 수렴 (풍압표류 0.17 m/s가 더해져 기본값에서는 69°)
  const strong = evaluateScenario({ portId: 'hallim', windDirDeg: 315, windMs: 5, tide: 'flood', currentMs: 1.0 });
  assert.equal(strong.quadrant, '우현쪽 선수');
  near(strong.deltaDeg, 53.0, 1.0, '조류 1.0 m/s 우세 시');
  // (d) 북북서 계열 330° + 조류 0.5 m/s → Δ=44.0° (45°와 ±2° 이내)
  const nnw = evaluateScenario({ portId: 'hallim', windDirDeg: 330, windMs: 5, tide: 'flood', currentMs: 0.5 });
  assert.equal(nnw.quadrant, '우현쪽 선수');
  near(nnw.deltaDeg, 44.0, 2.0);
});

test('검증 사례 2 — 서귀포 · 동풍 · 밀물 → Δ=180° 선미(양현 대칭)', () => {
  const s = evaluateScenario({ portId: 'seogwipo', windDirDeg: 90, windMs: 5, tide: 'flood' });
  // 남쪽바다 밀물 = 서쪽(270°), 풍압표류도 서쪽(270°) → COG 270°, Heading 90° → Δ=180°
  assert.equal(s.currentDirDeg, 270);
  near(s.cogDeg, 270, 1e-9);
  near(s.deltaDeg, 180, 1e-9);
  assert.equal(s.axis, '선미');
  assert.equal(s.side, '양현');
  assert.match(s.display, /정선미/);
  assert.equal(s.quadrant, '좌현쪽 선미'); // 4분면 경계 규칙(180~270) — 축·좌우 판정은 선미·양현 대칭
  // 선미 계열 자리가 가장 안전: 상위 2석이 선미 코너(5, 10) 공동 1위
  const top = s.ranking.filter((r) => r.rank === 1).map((r) => r.seat.no).sort((a, b) => a - b);
  assert.deepEqual(top, [5, 10]);
  // 바람이 12 m/s로 커도(표류 0.32 < 조류 0.55) 같은 결과
  const gale = evaluateScenario({ portId: 'seogwipo', windDirDeg: 90, windMs: 12, tide: 'flood' });
  assert.equal(gale.axis, '선미');
  near(gale.deltaDeg, 180, 1e-6);
});

test('검증 사례 3 — 서귀포 · 동풍 · 썰물 → Δ=0° 선수(양현 대칭)', () => {
  const s = evaluateScenario({ portId: 'seogwipo', windDirDeg: 90, windMs: 5, tide: 'ebb' });
  // 남쪽바다 썰물 = 동쪽(90°) 0.55 m/s > 풍압표류 서쪽 0.174 m/s → COG 90°, Heading 90° → Δ=0°
  assert.equal(s.currentDirDeg, 90);
  near(s.cogDeg, 90, 1e-9);
  near(s.deltaDeg, 0, 1e-9);
  assert.equal(s.axis, '선수');
  assert.equal(s.side, '양현');
  assert.match(s.display, /정선수/);
  // 전후진입: 선수 코너(1, 6)가 공동 1위
  const top = s.ranking.filter((r) => r.rank === 1).map((r) => r.seat.no).sort((a, b) => a - b);
  assert.deepEqual(top, [1, 6]);
  assert.equal(s.mode, '전후진입');
});

test('검증 사례 4 — Δ_AM=45° 10인승 좌석 순위: 1 좌현선수 / 2 우현선미 / 3 우현선수 / 4 좌현선미', () => {
  const ranking = rankSeats(45);
  assert.equal(ranking.length, 10);
  const top4 = ranking.slice(0, 4);
  assert.deepEqual(top4.map((r) => r.rank), [1, 2, 3, 4]);
  assert.deepEqual(top4.map((r) => r.seat.name), ['좌현 선수', '우현 선미', '우현 선수', '좌현 선미']);
  assert.deepEqual(top4.map((r) => r.seat.no), [1, 10, 6, 5]);
  // ① 끝자리(코너) 4석이 1~4위 그룹, ② 띠 가장자리 투영 1.768 > 1.061
  for (const r of top4) assert.equal(r.tier, 2);
  near(top4[0].absProjP, 1.767767, 1e-4);
  near(top4[1].absProjP, 1.767767, 1e-4);
  near(top4[2].absProjP, 1.060660, 1e-4);
  near(top4[3].absProjP, 1.060660, 1e-4);
  // ③ 진행방향 앞선 자리 우선: 좌현선수(+1.06) > 우현선미(-1.06), 우현선수(+1.77) > 좌현선미(-1.77)
  near(top4[0].projU, 1.060660, 1e-4);
  near(top4[1].projU, -1.060660, 1e-4);
  near(top4[2].projU, 1.767767, 1e-4);
  near(top4[3].projU, -1.767767, 1e-4);
});

test('짝물 경고: |Δ| ≤ 30° (또는 ≥ 330°) AND 풍속 ≥ 5.0 m/s', () => {
  assert.equal(isPairTideWarning(0, 5.0), true);
  assert.equal(isPairTideWarning(20, 5.0), true);
  assert.equal(isPairTideWarning(30, 5.0), true);
  assert.equal(isPairTideWarning(330, 5.5), true);
  assert.equal(isPairTideWarning(350, 8), true);
  assert.equal(isPairTideWarning(30.1, 8), false, '|Δ| > 30°');
  assert.equal(isPairTideWarning(45, 8), false);
  assert.equal(isPairTideWarning(180, 8), false);
  assert.equal(isPairTideWarning(20, 4.9), false, '풍속 < 5.0 m/s');
  assert.equal(isPairTideWarning(null, 8), false);
});

test('CALM_MS: 풍속 2.0 m/s 미만이면 Δ 판정 유보', () => {
  assert.equal(isCalm(0), true);
  assert.equal(isCalm(1.99), true);
  assert.equal(isCalm(2.0), false, '2.0 m/s 정각은 판정 유효');
  assert.equal(isCalm(2.01), false);
  assert.equal(isCalm(null), true);
});

test('파고 참고 경보: wave_height ≥ 1.5 m', () => {
  assert.equal(isWaveWarning(1.49), false);
  assert.equal(isWaveWarning(1.5), true);
  assert.equal(isWaveWarning(2.4), true);
  assert.equal(isWaveWarning(null), false);
});

test('4분면 판정 경계값', () => {
  assert.equal(classifyEntry(0).quadrant, '우현쪽 선수');
  assert.equal(classifyEntry(0).axis, '선수');
  assert.equal(classifyEntry(44).quadrant, '우현쪽 선수');
  assert.equal(classifyEntry(89).quadrant, '우현쪽 선수');
  assert.equal(classifyEntry(90).quadrant, '우현쪽 선미');
  assert.equal(classifyEntry(135).quadrant, '우현쪽 선미');
  assert.equal(classifyEntry(179).quadrant, '우현쪽 선미');
  assert.equal(classifyEntry(180).quadrant, '좌현쪽 선미');
  assert.equal(classifyEntry(225).quadrant, '좌현쪽 선미');
  assert.equal(classifyEntry(269).quadrant, '좌현쪽 선미');
  assert.equal(classifyEntry(270).quadrant, '좌현쪽 선수');
  assert.equal(classifyEntry(315).quadrant, '좌현쪽 선수');
  assert.equal(classifyEntry(359).quadrant, '좌현쪽 선수');
  assert.equal(classifyEntry(90).mode, '측면진입');
  assert.equal(classifyEntry(270).mode, '측면진입');
  assert.equal(classifyEntry(180).mode, '전후진입');
  assert.equal(classifyEntry(45).mode, '사선진입');
  assert.equal(classifyEntry(69).mode, '사선진입');
  assert.equal(classifyEntry(null).display, '판정 유보');
});

test('좌석 3요소 모델 — 전후진입(Δ=0°/180°)은 양현 코너 2자리, 측면진입(Δ=90°/270°)은 폭 넓음', () => {
  const d0 = rankSeats(0);
  assert.deepEqual(d0.slice(0, 2).map((r) => [r.seat.no, r.rank]), [[1, 1], [6, 1]]);
  const d180 = rankSeats(180);
  assert.deepEqual(d180.slice(0, 2).map((r) => [r.seat.no, r.rank]), [[5, 1], [10, 1]]);
  const d90 = rankSeats(90);
  // 우현쪽 4개 코너가 상위 — 현(우현) 쪽이 앞선다
  assert.ok(d90.slice(0, 4).every((r) => r.seat.side === 'starboard' || r.rank === 3));
  assert.equal(d90[0].seat.side, 'starboard');
  const d270 = rankSeats(270);
  assert.equal(d270[0].seat.side, 'port');
  // 모든 좌석이 정확히 한 번씩
  assert.equal(new Set(rankSeats(123).map((r) => r.seat.no)).size, 10);
  // Δ→Δ+180° 에서도 |p| 투영값은 유지(하루 종일 바깥 가장자리 원리)
  for (const seat of SEATS) {
    near(Math.abs(seatProjection(seat, 45).projP), Math.abs(seatProjection(seat, 225).projP), 1e-9);
  }
});

test('조석 데이터: 물때 시각으로 밀물/썰물 판정 (한림 2026-12-21)', () => {
  const ti = buildTideEvents(TIDES, 'hallim', DATE);
  assert.equal(ti.day.tideName, '5물');
  // 간조 02:14 → 만조 08:57 → 간조 15:19 → 만조 20:29
  assert.equal(tideStateAt(ti.events, DATE, 5), 'flood', '02:14 간조 이후 → 밀물');
  assert.equal(tideStateAt(ti.events, DATE, 7), 'flood');
  assert.equal(tideStateAt(ti.events, DATE, 9), 'ebb', '08:57 만조 이후 → 썰물');
  assert.equal(tideStateAt(ti.events, DATE, 15), 'ebb');
  assert.equal(tideStateAt(ti.events, DATE, 16), 'flood', '15:19 간조 이후 → 밀물');
  assert.equal(tideStateAt(ti.events, DATE, 21), 'ebb', '20:29 만조 이후 → 썰물');
  // 9개 항구 모두 데이터 존재
  for (const p of PORTS) {
    const rec = TIDES.ports[p.id]?.[DATE];
    assert.ok(rec && rec[2].length >= 3, `${p.id} 조석 데이터`);
  }
});

test('buildPrediction — 수동 모드: 시간대 13행·오전 종합·좌석 순위 일치', () => {
  const port = getPort('hallim');
  const tideInfo = buildTideEvents(TIDES, port.id, DATE);
  const pred = buildPrediction({
    port, dateStr: DATE, tideInfo, windHourly: null, marineHourly: null,
    manual: { windDirDeg: 315, windMs: 5, tide: 'flood' },
  });
  assert.equal(pred.hours.length, 13);
  assert.equal(pred.hours[0].timeLabel, '05:00');
  assert.equal(pred.hours[12].timeLabel, '17:00');
  for (const h of pred.hours) {
    assert.equal(h.windSource, 'manual');
    assert.equal(h.currentSource, 'manual');
    assert.equal(h.currentDirDeg, 0, '서쪽바다 밀물 = 북쪽 흐름');
    assert.equal(h.tide, 'flood');
    near(h.deltaDeg, 68.981834, 1e-4);
  }
  assert.equal(pred.morning.display, '우현쪽 선수');
  near(pred.morning.deltaDeg, 68.981834, 1e-4);
  assert.equal(pred.morning.calm, false);
  assert.equal(pred.morning.pairTide, false);
  assert.equal(pred.ranking.length, 10);
  assert.deepEqual(pred.ranking.slice(0, 4).map((r) => r.seat.name), ['좌현 선수', '우현 선미', '우현 선수', '좌현 선미']);
  assert.equal(pred.sources.manual, true);
  assert.equal(pred.sources.manualCount, 13);
});

test('buildPrediction — 자동 모드: Open-Meteo 해류 우선·누락 시 해역 기본값 폴백', () => {
  const port = getPort('seogwipo');
  const tideInfo = buildTideEvents(TIDES, port.id, DATE);
  const windHourly = Array.from({ length: 24 }, (_, h) => (h === 9 ? null : { speedMs: 6.0, dirDeg: 90 }));
  const marineHourly = Array.from({ length: 24 }, (_, h) => (h === 10
    ? null
    : { waveM: h === 11 ? 1.6 : 0.8, currentDirDeg: 270, currentMs: 0.5 }));
  const pred = buildPrediction({ port, dateStr: DATE, tideInfo, windHourly, marineHourly, manual: null });
  const h9 = pred.hours.find((h) => h.hour === 9);
  const h10 = pred.hours.find((h) => h.hour === 10);
  const h8 = pred.hours.find((h) => h.hour === 8);
  assert.equal(h9.windSource, null);
  assert.equal(h9.deltaDeg, null);
  assert.equal(h9.display, '판정 유보');
  assert.equal(h8.currentSource, 'api');
  near(h8.currentDirDeg, 270, 1e-9);
  assert.equal(h10.currentSource, 'default', '해류 누락 시간은 해역 기본 조류로 폴백');
  assert.equal(h10.windSource, 'api');
  assert.equal(h10.waveM, null);
  const h11 = pred.hours.find((h) => h.hour === 11);
  assert.equal(h11.waveWarn, true, '파고 1.6 m ≥ 1.5 m');
  assert.equal(pred.sources.apiWind, 12);
  assert.equal(pred.sources.missingWind, 1);
  assert.equal(pred.sources.apiCurrent, 12);
  assert.equal(pred.sources.defaultCurrent, 1);
  assert.ok(pred.morning, '바람이 있는 5개 시간으로 오전 종합');
  assert.equal(pred.morning.waveWarn, true);
  assert.equal(pred.morning.waveMaxM, 1.6);
  // 썰물(동 90°) 해역 기본값과 서쪽(270°) 해류가 섞였으므로 오전 Δ는 0~360 사이 유효값
  assert.ok(pred.morning.deltaDeg >= 0 && pred.morning.deltaDeg < 360);
});

test('buildPrediction — 약풍(CALM_MS 미만)이면 판정 유보 + 짝물 경고 없음', () => {
  const port = getPort('seogwipo');
  const tideInfo = buildTideEvents(TIDES, port.id, DATE);
  const pred = buildPrediction({
    port, dateStr: DATE, tideInfo, windHourly: null, marineHourly: null,
    manual: { windDirDeg: 90, windMs: 1.5, tide: 'ebb' },
  });
  const h = pred.hours[8];
  assert.equal(h.calm, true);
  assert.equal(h.display, '판정 유보');
  assert.match(h.calmReason, /약풍/);
  assert.equal(h.pairTide, false);
  assert.equal(pred.morning.calm, true);
  assert.match(pred.morning.display, /판정 유보/);
});

test('topSeats — 오전 TOP 3 (공동 순위 처리)', () => {
  const r45 = topSeats(rankSeats(45), 3);
  assert.deepEqual(r45.map((r) => r.seat.name), ['좌현 선수', '우현 선미', '우현 선수']);
  const r0 = topSeats(rankSeats(0), 3);
  assert.deepEqual(r0.map((r) => `${r.seat.no}#${r.rank}`), ['1#1', '6#1', '5#3']);
  assert.deepEqual(topSeats([], 3), []);
});

test('짝물 조건 종합 예시 — Δ≤30° & 풍속 5 m/s 이상일 때만 경고', () => {
  // 서귀포 썰물(동 90°) + 동풍 → Δ=0°, 풍속 5 m/s → 짝물 경고
  const s = evaluateScenario({ portId: 'seogwipo', windDirDeg: 90, windMs: 5, tide: 'ebb' });
  assert.equal(s.pairTide, true);
  const s2 = evaluateScenario({ portId: 'seogwipo', windDirDeg: 90, windMs: 5, tide: 'flood' });
  assert.equal(s2.pairTide, false, 'Δ=180°(선미)는 짝물 경고 아님');
  const s3 = evaluateScenario({ portId: 'seogwipo', windDirDeg: 90, windMs: 4.5, tide: 'ebb' });
  assert.equal(s3.pairTide, false, '풍속 4.5 m/s는 짝물 경고 아님');
  // 풍향 80°·썰물: drift 260° @0.195 + current 90° @0.55 → COG≈95.4°, Δ≈15.4°
  const s4 = evaluateScenario({ portId: 'seogwipo', windDirDeg: 80, windMs: 6, tide: 'ebb' });
  const d = Math.min(s4.deltaDeg, 360 - s4.deltaDeg);
  assert.ok(d <= 30, `Δ=${s4.deltaDeg} ≤ 30°`);
  assert.equal(s4.pairTide, true);
});
