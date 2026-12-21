/**
 * KHOA 조류예보 동봉 데이터(data/khoa-currents.json) 어댑터 (순수 함수 모듈)
 *
 * 2026-12-21 라이브 JSON 스키마 실측 기준:
 *   meta: {
 *     source, req_date: "YYYYMMDD", generated_at: "ISO 8601 (+09:00)",
 *     direction: "흐르는 쪽 방위각(도, 북=0)", speed: "m/s ...",
 *     weather_source: "Open-Meteo forecast + marine", weather_status: "ok"
 *   }
 *   stations: {
 *     "23LTC02": {
 *       label: "한림/신창", ports: ["hallim", "sinchang"], name: "제주도서측", lat, lon,
 *       hourly: [{
 *         time: "YYYY-MM-DD HH:00",
 *         direction_deg, direction_text, speed_ms, speed_raw_crsp,
 *         weather: { wind_speed_ms, wind_direction_deg, wind_gusts_ms,
 *                    wave_height_m, wave_direction_deg, wave_period_s }
 *       }]
 *     }
 *   }
 *
 *  - 조류: direction_deg = 물이 흐르는 쪽 방위각(도), speed_ms = m/s
 *  - 바람: wind_direction_deg = 바람이 불어오는 방향(Open-Meteo wind_direction_10m)
 *  - 파고: wave_height_m (m)
 * 위 값들이 부족하거나 날짜·정점이 맞지 않으면 ok:false 를 돌려주고,
 * 호출부(app.js)가 기존 Open-Meteo 실시간 호출로 조용히 폴백한다.
 */
import { HOURS, mod360 } from './engine.js';

export const KHOA_DATA_PATH = 'data/khoa-currents.json';

/** 항구 → KHOA 관측점 고정 매핑 (남부 4개 항구는 KHOA 정점 없음 → Open-Meteo) */
export const KHOA_PORT_STATIONS = {
  hallim: '23LTC02',
  sinchang: '23LTC02',
  jeju: '22MTC03',
  aewol: '22MTC03',
  seongsan: '23LTC01',
};

/** 폴백 시 출처 배지 텍스트 (가운뎃점 대신 콤마 사용) */
export const KHOA_FALLBACK_BADGE = 'Open-Meteo 해류 폴백';

const KST_HM = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false,
});

const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 항구 id → KHOA 정점 코드. 데이터에 정점이 없으면 null */
export function stationCodeForPort(portId, khoaData) {
  if (!portId || !khoaData || typeof khoaData !== 'object') return null;
  const stations = khoaData.stations;
  if (!stations || typeof stations !== 'object') return null;
  const preferred = KHOA_PORT_STATIONS[portId];
  if (preferred && stations[preferred]) return preferred;
  // 매핑표에 없더라도 stations[].ports 가 이 항구를 명시하면 그 정점을 쓴다
  for (const [code, st] of Object.entries(stations)) {
    if (Array.isArray(st?.ports) && st.ports.includes(portId)) return code;
  }
  return null;
}

/**
 * 선택한 항구·날짜(KST)에 맞는 KHOA 조류 + 동봉 날씨를 시간별 배열로 변환.
 * @returns {{ok:true, code, label, name, generatedAt, reqDate, windHourly, marineHourly, hours}
 *          | {ok:false, reason:string}}
 */
export function extractKhoaDay(khoaData, portId, dateStr) {
  const fail = (reason) => ({ ok: false, reason });
  if (!khoaData || typeof khoaData !== 'object') return fail('fetch');
  const meta = khoaData.meta;
  if (!meta || typeof meta !== 'object') return fail('schema');
  if (meta.weather_status !== 'ok') return fail('weather_status');

  const code = stationCodeForPort(portId, khoaData);
  if (!code) return fail('station');
  const st = khoaData.stations[code];
  const hourly = Array.isArray(st?.hourly) ? st.hourly : null;
  if (!hourly || hourly.length === 0) return fail('hourly');

  const byHour = new Map();
  for (const rec of hourly) {
    const t = String(rec?.time || '');
    if (!t.startsWith(`${dateStr} `)) continue;
    const hh = Number(t.slice(11, 13));
    if (Number.isInteger(hh) && hh >= 0 && hh <= 23) byHour.set(hh, rec);
  }
  if (byHour.size === 0) return fail('date');

  const windHourly = Array(24).fill(null);
  const marineHourly = Array(24).fill(null);
  for (const hour of HOURS) {
    const rec = byHour.get(hour);
    if (!rec) return fail(`hour_missing:${hour}`);
    const w = rec.weather;
    if (!w || typeof w !== 'object') return fail(`weather_missing:${hour}`);
    if (!isFiniteNum(rec.direction_deg) || !isFiniteNum(rec.speed_ms) || rec.speed_ms < 0) {
      return fail(`current_missing:${hour}`);
    }
    if (!isFiniteNum(w.wind_speed_ms) || !isFiniteNum(w.wind_direction_deg) || !isFiniteNum(w.wave_height_m)) {
      return fail(`weather_field_missing:${hour}`);
    }
    windHourly[hour] = {
      speedMs: w.wind_speed_ms,
      dirDeg: mod360(w.wind_direction_deg),
      gustMs: isFiniteNum(w.wind_gusts_ms) ? w.wind_gusts_ms : null,
    };
    marineHourly[hour] = {
      waveM: w.wave_height_m,
      currentDirDeg: mod360(rec.direction_deg),
      currentMs: rec.speed_ms,
      // KHOA 실측 조류는 0.02 m/s 이하의 약한 흐름도 실제 값(정조 무렵)으로 인정한다
      khoa: true,
    };
  }

  return {
    ok: true,
    code,
    label: st.label || '',
    name: st.name || '',
    generatedAt: typeof meta.generated_at === 'string' ? meta.generated_at : null,
    reqDate: typeof meta.req_date === 'string' ? meta.req_date : null,
    windHourly,
    marineHourly,
    hours: HOURS.length,
  };
}

/** generated_at(ISO) → KST "HH:MM" */
export function formatKhoaUpdatedAt(generatedAt) {
  if (!generatedAt) return null;
  const d = new Date(generatedAt);
  if (Number.isNaN(d.getTime())) return null;
  return KST_HM.format(d);
}

/** 출처 배지 문구 — KHOA 우선 사용 시 "KHOA 실시간 조류예보, 갱신 HH:MM", 폴백 시 "Open-Meteo 해류 폴백" */
export function khoaSourceBadge(result) {
  if (!result || !result.ok) return KHOA_FALLBACK_BADGE;
  const hm = formatKhoaUpdatedAt(result.generatedAt);
  return hm ? `KHOA 실시간 조류예보, 갱신 ${hm}` : 'KHOA 실시간 조류예보';
}
