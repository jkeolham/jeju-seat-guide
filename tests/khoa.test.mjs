/**
 * KHOA 동봉 조류예보(data/khoa-currents.json) 어댑터·폴백·출처 배지 단위 테스트
 * 실행: node --test tests/khoa.test.mjs
 *
 * 2026-12-21 라이브 JSON 스키마(meta / stations / hourly / weather)를 그대로 따른
 * 픽스처로 파싱·매핑·폴백·예측 연동을 검증한다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  getPort, buildTideEvents, buildPrediction, topSeats, MORNING_HOURS, HOURS,
} from '../assets/engine.js';
import {
  KHOA_DATA_PATH, KHOA_FALLBACK_BADGE, KHOA_PORT_STATIONS,
  stationCodeForPort, extractKhoaDay, formatKhoaUpdatedAt, khoaSourceBadge,
} from '../assets/khoa.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const TIDES = JSON.parse(readFileSync(join(ROOT, 'data', 'tides-jeju.json'), 'utf-8'));
const DATE = '2026-12-21';

/** 라이브 스키마와 동일한 구조의 픽스처 (한림 07~12시는 오전 계산이 결정되도록 값 고정) */
function makeKhoaFixture({ date = DATE, weatherStatus = 'ok', stations = null } = {}) {
  const hourlyFor = (seed) => Array.from({ length: 24 }, (_, h) => ({
    time: `${date} ${String(h).padStart(2, '0')}:00`,
    direction_deg: seed.dir,
    direction_text: '북동',
    speed_ms: 0.02 + h * 0.01 * seed.k,
    speed_raw_crsp: (0.02 + h * 0.01 * seed.k) * 100,
    weather: {
      wind_speed_ms: 6 + h * 0.1,
      wind_direction_deg: seed.windDir,
      wind_gusts_ms: 8,
      wave_height_m: h === 11 ? 1.6 : 1.0,
      wave_direction_deg: 330,
      wave_period_s: 5.4,
    },
  }));
  const defaultStations = {
    '23LTC02': {
      label: '한림/신창', ports: ['hallim', 'sinchang'], name: '제주도서측',
      lat: 33.36805, lon: 126.17583, hourly: hourlyFor({ dir: 45, windDir: 350, k: 1 }),
    },
    '22MTC03': {
      label: '제주/애월', ports: ['jeju', 'aewol'], name: '제주해협',
      lat: 33.7825, lon: 126.5875, hourly: hourlyFor({ dir: 270, windDir: 200, k: 2 }),
    },
    '23LTC01': {
      label: '성산', ports: ['seongsan'], name: '우도북서측',
      lat: 33.52166, lon: 126.93388, hourly: hourlyFor({ dir: 0, windDir: 10, k: 1 }),
    },
  };
  return {
    meta: {
      source: 'KHOA 조류예보 (api-proxy khoa-crnt-fcst)',
      req_date: date.replaceAll('-', ''),
      generated_at: `${date}T18:05:40+09:00`,
      direction: '흐르는 쪽 방위각(도, 북=0), crdir 16방위 텍스트 환산',
      speed: 'm/s, crsp 원값(cm/s 판단) / 100, 원값은 speed_raw_crsp에 보존',
      weather_source: 'Open-Meteo forecast(10m 풍속 m/s·풍향·돌풍) + marine(파고·파향·파주기), Asia/Seoul',
      weather_status: weatherStatus,
    },
    stations: stations ?? defaultStations,
  };
}

test('항구 → KHOA 관측점 매핑: 한림/신창 23LTC02, 제주/애월 22MTC03, 성산 23LTC01, 남부 4곳은 없음', () => {
  const data = makeKhoaFixture();
  assert.equal(stationCodeForPort('hallim', data), '23LTC02');
  assert.equal(stationCodeForPort('sinchang', data), '23LTC02');
  assert.equal(stationCodeForPort('jeju', data), '22MTC03');
  assert.equal(stationCodeForPort('aewol', data), '22MTC03');
  assert.equal(stationCodeForPort('seongsan', data), '23LTC01');
  for (const id of ['moseulpo', 'sagye', 'gangjeong', 'seogwipo']) {
    assert.equal(stationCodeForPort(id, data), null, `${id} 는 KHOA 정점 없음`);
  }
  assert.deepEqual(KHOA_PORT_STATIONS, {
    hallim: '23LTC02', sinchang: '23LTC02', jeju: '22MTC03', aewol: '22MTC03', seongsan: '23LTC01',
  });
  assert.equal(KHOA_DATA_PATH, 'data/khoa-currents.json');
});

test('extractKhoaDay — 오늘·한림: 시간별 풍향·풍속·조류·파고 변환 (단위·방향 규약)', () => {
  const data = makeKhoaFixture();
  const r = extractKhoaDay(data, 'hallim', DATE);
  assert.equal(r.ok, true);
  assert.equal(r.code, '23LTC02');
  assert.equal(r.name, '제주도서측');
  assert.equal(r.label, '한림/신창');
  assert.equal(r.generatedAt, `${DATE}T18:05:40+09:00`);
  assert.equal(r.hours, HOURS.length);
  assert.equal(r.windHourly.length, 24);
  assert.equal(r.marineHourly.length, 24);
  // 05~17시 전 시간 채워짐
  for (const h of HOURS) {
    assert.ok(r.windHourly[h] && r.marineHourly[h], `${h}시 데이터`);
    assert.equal(r.marineHourly[h].khoa, true);
    assert.equal(r.marineHourly[h].currentDirDeg, 45, 'direction_deg 는 흐르는 쪽 방위각 그대로');
  }
  // 08시: speed_ms = 0.02 + 8*0.01 = 0.10, wind 6.8 m/s @350°, wave 1.0
  assert.ok(Math.abs(r.marineHourly[8].currentMs - 0.10) < 1e-12);
  assert.ok(Math.abs(r.windHourly[8].speedMs - 6.8) < 1e-12);
  assert.equal(r.windHourly[8].dirDeg, 350);
  assert.equal(r.marineHourly[8].waveM, 1.0);
  assert.equal(r.marineHourly[11].waveM, 1.6, '11시 파고 1.6 m');
  // 야간 시간은 비어 있음(표는 05~17시만 사용)
  assert.equal(r.windHourly[2], null);
});

test('extractKhoaDay — 날짜 불일치·weather_status·정점 누락·항목 누락·잘못된 JSON 은 모두 ok:false (폴백)', () => {
  const data = makeKhoaFixture();
  assert.deepEqual(extractKhoaDay(data, 'hallim', '2026-12-22'), { ok: false, reason: 'date' });
  assert.deepEqual(extractKhoaDay(data, 'seogwipo', DATE), { ok: false, reason: 'station' });
  assert.equal(extractKhoaDay(makeKhoaFixture({ weatherStatus: null }), 'hallim', DATE).reason, 'weather_status');
  assert.equal(extractKhoaDay(makeKhoaFixture({ weatherStatus: 'partial' }), 'hallim', DATE).reason, 'weather_status');
  assert.equal(extractKhoaDay(null, 'hallim', DATE).ok, false);

  // 필요한 시간 항목 누락 → 그 시간이 아니라 전체 폴백
  const missingHour = makeKhoaFixture();
  missingHour.stations['23LTC02'].hourly = missingHour.stations['23LTC02'].hourly.filter((x) => !x.time.endsWith('09:00'));
  assert.equal(extractKhoaDay(missingHour, 'hallim', DATE).reason, 'hour_missing:9');

  const missingCur = makeKhoaFixture();
  delete missingCur.stations['23LTC02'].hourly[8].direction_deg;
  assert.equal(extractKhoaDay(missingCur, 'hallim', DATE).reason, 'current_missing:8');

  const missingWeather = makeKhoaFixture();
  delete missingWeather.stations['23LTC02'].hourly[8].weather.wave_height_m;
  assert.equal(extractKhoaDay(missingWeather, 'hallim', DATE).reason, 'weather_field_missing:8');

  const noWeather = makeKhoaFixture();
  delete noWeather.stations['23LTC02'].hourly[8].weather;
  assert.equal(extractKhoaDay(noWeather, 'hallim', DATE).reason, 'weather_missing:8');
});

test('출처 배지 문구 — KHOA: "KHOA 실시간 조류예보, 갱신 HH:MM" / 폴백: "Open-Meteo 해류 폴백" (가운뎃점 없음)', () => {
  const r = extractKhoaDay(makeKhoaFixture(), 'hallim', DATE);
  assert.equal(formatKhoaUpdatedAt(r.generatedAt), '18:05');
  const badge = khoaSourceBadge(r);
  assert.equal(badge, 'KHOA 실시간 조류예보, 갱신 18:05');
  assert.ok(!badge.includes('·'), '배지에는 가운뎃점을 쓰지 않는다');
  assert.equal(khoaSourceBadge(extractKhoaDay(makeKhoaFixture(), 'hallim', '2026-12-22')), 'Open-Meteo 해류 폴백');
  assert.equal(KHOA_FALLBACK_BADGE, 'Open-Meteo 해류 폴백');
  assert.ok(!KHOA_FALLBACK_BADGE.includes('·'));
  assert.equal(khoaSourceBadge({ ok: true, generatedAt: null }), 'KHOA 실시간 조류예보');
  assert.equal(formatKhoaUpdatedAt('not-a-date'), null);
});

test('buildPrediction 연동 — KHOA 조류는 0.02 m/s 이하의 약한 흐름도 실측값으로 사용', () => {
  const data = makeKhoaFixture();
  const r = extractKhoaDay(data, 'hallim', DATE);
  const port = getPort('hallim');
  const tideInfo = buildTideEvents(TIDES, port.id, DATE);
  const pred = buildPrediction({
    port, dateStr: DATE, tideInfo, windHourly: r.windHourly, marineHourly: r.marineHourly, manual: null,
  });
  assert.equal(pred.hours.length, 13);
  // 05시 조류 0.02 + 0.05 = 0.07 m/s — Open-Meteo 였다면 기본값 폴백(0.40)으로 튀었을 값
  const h7 = pred.hours.find((h) => h.hour === 7);
  assert.equal(h7.currentSource, 'api');
  assert.equal(h7.windSource, 'api');
  assert.ok(Math.abs(h7.currentMs - (0.02 + 7 * 0.01)) < 1e-12, 'KHOA 실측 유속 그대로');
  assert.equal(h7.currentDirDeg, 45);
  assert.equal(pred.sources.defaultCurrent, 0, 'KHOA 시간은 기본값 폴백 0시간');
  assert.equal(pred.sources.apiCurrent, 13);
  assert.equal(pred.sources.apiWind, 13);
  // 오전 종합·좌석 순위 계산됨
  assert.ok(pred.morning && pred.morning.deltaDeg !== null);
  assert.equal(pred.morning.waveWarn, true, '오전 최대 파고 1.6 m ≥ 1.5 m');
  assert.equal(pred.morning.waveMaxM, 1.6);
  assert.equal(pred.ranking.length, 10);
  const top3 = topSeats(pred.ranking, 3);
  assert.equal(top3.length, 3);
  for (const row of pred.hours.filter((h) => MORNING_HOURS.includes(h.hour))) {
    assert.equal(row.currentSource, 'api');
    assert.ok(row.deltaDeg !== null);
  }
  // 오전 평균 풍향: 모든 시간 wind_direction 350° (북풍 계열)
  assert.ok(Math.abs(pred.morning.windDirDeg - 350) < 1e-6);
});

test('buildPrediction 연동 — 제주/애월(22MTC03)과 성산(23LTC01) 정점도 각각 동작', () => {
  const data = makeKhoaFixture();
  for (const [portId, code, dir] of [['jeju', '22MTC03', 270], ['aewol', '22MTC03', 270], ['seongsan', '23LTC01', 0], ['sinchang', '23LTC02', 45]]) {
    const r = extractKhoaDay(data, portId, DATE);
    assert.equal(r.ok, true, portId);
    assert.equal(r.code, code);
    assert.equal(r.marineHourly[8].currentDirDeg, dir);
  }
});

test('실데이터 스키마 적합성 — 저장소의 data/khoa-currents.json 이 있으면 그 날짜·정점을 그대로 파싱', () => {
  const p = join(ROOT, 'data', 'khoa-currents.json');
  if (!existsSync(p)) return; // cron 갱신 전 저장소라면 건너뜀
  const live = JSON.parse(readFileSync(p, 'utf-8'));
  assert.ok(live.meta && live.stations, 'meta·stations 존재');
  assert.equal(typeof live.meta.generated_at, 'string');
  assert.equal(live.meta.weather_status, 'ok');
  const req = String(live.meta.req_date);
  const date = `${req.slice(0, 4)}-${req.slice(4, 6)}-${req.slice(6, 8)}`;
  for (const code of ['23LTC02', '22MTC03', '23LTC01']) {
    const st = live.stations[code];
    assert.ok(st && Array.isArray(st.hourly) && st.hourly.length >= 24, `${code} hourly`);
    for (const portId of st.ports) {
      const r = extractKhoaDay(live, portId, date);
      assert.equal(r.ok, true, `${portId} (${code}) ${date}`);
      assert.equal(r.code, code);
      for (const h of HOURS) {
        assert.ok(Number.isFinite(r.marineHourly[h].currentDirDeg));
        assert.ok(Number.isFinite(r.marineHourly[h].currentMs) && r.marineHourly[h].currentMs >= 0);
        assert.ok(Number.isFinite(r.windHourly[h].speedMs) && Number.isFinite(r.windHourly[h].dirDeg));
        assert.ok(Number.isFinite(r.marineHourly[h].waveM));
      }
    }
  }
  // 남부 항구는 정점 없음 → 폴백
  assert.equal(extractKhoaDay(live, 'seogwipo', date).ok, false);
  // 다음 날짜 → 날짜 불일치 폴백
  const nextDate = new Date(`${date}T00:00:00Z`);
  nextDate.setUTCDate(nextDate.getUTCDate() + 1);
  assert.equal(extractKhoaDay(live, 'hallim', nextDate.toISOString().slice(0, 10)).ok, false);
});
