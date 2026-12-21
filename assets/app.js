/**
 * 제주 자리 선택 가이드 — UI 로직 (순수 정적, 외부 라이브러리 없음)
 *  - data/khoa-currents.json(KHOA 조류예보 + Open-Meteo 날씨 동봉) 우선 사용
 *  - KHOA 데이터가 없거나 날짜·정점·날씨가 맞지 않으면 Open-Meteo 실시간 호출
 *    (api.open-meteo.com 바람 m/s + marine-api.open-meteo.com 파고·해류)로 조용히 폴백
 *  - 실패·누락 시 해역 4방위 기본 조류로 폴백 + 배지 표시
 *  - 풍향·풍속·물때 수동 시뮬레이션 모드
 */
import {
  PORTS, SEA_AREAS, HOURS, MORNING_HOURS, CALM_MS, PAIR_TIDE_WIND_MS, WAVE_WARN_M,
  getPort, degToCompass8, compassLabel, mod360, addDays, buildTideEvents,
  buildPrediction, topSeats, windDriftMagnitude,
} from './engine.js';
import {
  KHOA_DATA_PATH, KHOA_FALLBACK_BADGE, extractKhoaDay, khoaSourceBadge,
} from './khoa.js';

const $ = (id) => document.getElementById(id);

const el = {
  portSelect: $('port-select'),
  dateInput: $('date-input'),
  prevDay: $('prev-day'),
  nextDay: $('next-day'),
  dateChips: $('date-chips'),
  manualToggle: $('manual-toggle'),
  manualToggleText: $('manual-toggle-text'),
  manualPanel: $('manual-panel'),
  dirButtons: $('dir-buttons'),
  windDirRange: $('wind-dir-range'),
  windDirOut: $('wind-dir-out'),
  windSpeedRange: $('wind-speed-range'),
  windSpeedOut: $('wind-speed-out'),
  windSpeedHint: $('wind-speed-hint'),
  tideSeg: $('tide-seg'),
  tideHint: $('tide-hint'),
  presetChips: $('preset-chips'),
  statusRow: $('status-row'),
  summaryCard: $('summary-card'),
  summaryDate: $('summary-date'),
  summaryBody: $('summary-body'),
  boatDiagram: $('boat-diagram'),
  rankingWrap: $('ranking-wrap'),
  choiceNote: $('choice-note'),
  hourlyTable: $('hourly-table'),
  guideCards: $('guide-cards'),
};

// ── KST 날짜 유틸 ─────────────────────────────────────────────────────────
const kstParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
});
function todayKst() {
  const o = {};
  for (const p of kstParts.formatToParts(new Date())) o[p.type] = p.value;
  return `${o.year}-${o.month}-${o.day}`;
}
const weekdayFmt = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', weekday: 'short' });
function weekdayKo(dateStr) {
  try { return weekdayFmt.format(new Date(`${dateStr}T12:00:00+09:00`)); } catch { return ''; }
}
const kstTimeFmt = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false });
const kstHourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hour12: false });

const TODAY = todayKst();
const MIN_DATE = addDays(TODAY, -2);
const MAX_DATE = addDays(TODAY, 7);

// ── 상태 ────────────────────────────────────────────────────────────────
const state = {
  portId: 'hallim',
  date: TODAY,
  manual: false,
  windDirDeg: 315,
  windMs: 5,
  tide: 'flood',
  tides: null,
  tidesErr: null,
  khoa: null, // data/khoa-currents.json 원본
  khoaErr: null,
  khoaResult: null, // 이번 렌더에 실제로 쓴 KHOA 변환 결과
  cache: new Map(), // key `${port}|${date}` → {wind?, marine?, fetchedAt?, windErr?, marineErr?}
  pred: null,
  entry: null,
  tideInfo: null,
  renderSeq: 0,
};

const DIR8 = [
  { deg: 0, name: '북' }, { deg: 45, name: '북동' }, { deg: 90, name: '동' }, { deg: 135, name: '남동' },
  { deg: 180, name: '남' }, { deg: 225, name: '남서' }, { deg: 270, name: '서' }, { deg: 315, name: '북서' },
];

const PRESETS = [
  { key: 'v1', label: '검증① 서쪽·북서풍·밀물', port: 'hallim', dir: 315, speed: 5, tide: 'flood' },
  { key: 'v2', label: '검증② 서귀포·동풍·밀물', port: 'seogwipo', dir: 90, speed: 5, tide: 'flood' },
  { key: 'v3', label: '검증③ 서귀포·동풍·썰물', port: 'seogwipo', dir: 90, speed: 5, tide: 'ebb' },
  { key: 'v4', label: '미확정 서귀포·서풍·밀물', port: 'seogwipo', dir: 270, speed: 5, tide: 'flood' },
  { key: 'calm', label: '약풍 1.5 m/s (판정 유보)', port: 'hallim', dir: 315, speed: 1.5, tide: 'flood' },
];

// ── Open-Meteo 조회 ─────────────────────────────────────────────────────
async function fetchJson(url, timeoutMs = 9000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function hourlyFromIsoTime(times) {
  return times.map((t) => Number(String(t).split('T')[1]?.slice(0, 2)));
}

/** 바람: wind_speed_10m (m/s), wind_direction_10m (불어오는 방향) */
async function fetchWind(port, dateStr) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${port.lat}&longitude=${port.lon}`
    + `&hourly=wind_speed_10m,wind_direction_10m&wind_speed_unit=ms&timezone=Asia/Seoul`
    + `&start_date=${dateStr}&end_date=${dateStr}`;
  const data = await fetchJson(url);
  const h = data?.hourly;
  if (!h || !Array.isArray(h.time)) throw new Error('바람 데이터 형식 오류');
  const out = Array(24).fill(null);
  const hours = hourlyFromIsoTime(h.time);
  hours.forEach((hour, i) => {
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return;
    const speedMs = h.wind_speed_10m?.[i] ?? null;
    const dirDeg = h.wind_direction_10m?.[i] ?? null;
    if (speedMs !== null && dirDeg !== null && Number.isFinite(speedMs) && Number.isFinite(dirDeg)) {
      out[hour] = { speedMs: Number(speedMs), dirDeg: Number(dirDeg) };
    }
  });
  return out;
}

/** 해류·파고: wave_height(m), ocean_current_velocity(단위 자동 변환), ocean_current_direction(흐르는 쪽) */
async function fetchMarine(port, dateStr) {
  const url = `https://marine-api.open-meteo.com/v1/marine?latitude=${port.lat}&longitude=${port.lon}`
    + `&hourly=wave_height,ocean_current_velocity,ocean_current_direction&timezone=Asia/Seoul`
    + `&start_date=${dateStr}&end_date=${dateStr}`;
  const data = await fetchJson(url);
  const h = data?.hourly;
  if (!h || !Array.isArray(h.time)) throw new Error('해양 데이터 형식 오류');
  const unit = String(data?.hourly_units?.ocean_current_velocity || '').toLowerCase();
  const factor = unit.includes('km') ? 1 / 3.6 : unit.includes('kn') ? 0.514444 : unit.includes('mph') ? 0.44704 : 1;
  const out = Array(24).fill(null);
  const hours = hourlyFromIsoTime(h.time);
  hours.forEach((hour, i) => {
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return;
    const wave = h.wave_height?.[i];
    const vel = h.ocean_current_velocity?.[i];
    const dir = h.ocean_current_direction?.[i];
    out[hour] = {
      waveM: Number.isFinite(wave) ? Number(wave) : null,
      currentMs: Number.isFinite(vel) ? Number(vel) * factor : null,
      currentDirDeg: Number.isFinite(dir) ? mod360(Number(dir)) : null,
    };
  });
  return out;
}

/** 캐시 확인 + 필요한 데이터만 조회. 반환: {entry, fetched} */
async function ensureData(port, dateStr, needWind) {
  const key = `${port.id}|${dateStr}`;
  let entry = state.cache.get(key);
  if (!entry) entry = { wind: undefined, marine: undefined, fetchedAt: null, windErr: null, marineErr: null };
  const tasks = [];
  if (needWind && entry.wind === undefined) {
    tasks.push(fetchWind(port, dateStr).then(
      (v) => { entry.wind = v; entry.windErr = null; },
      (e) => { entry.wind = null; entry.windErr = String(e?.message || e); },
    ));
  }
  if (entry.marine === undefined) {
    tasks.push(fetchMarine(port, dateStr).then(
      (v) => { entry.marine = v; entry.marineErr = null; },
      (e) => { entry.marine = null; entry.marineErr = String(e?.message || e); },
    ));
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
    entry.fetchedAt = new Date();
  }
  state.cache.set(key, entry);
  return { entry, fetched: tasks.length > 0 };
}

function needsFetch(port, dateStr, needWind) {
  const entry = state.cache.get(`${port.id}|${dateStr}`);
  if (!entry) return true;
  if (needWind && entry.wind === undefined) return true;
  if (entry.marine === undefined) return true;
  return false;
}

// ── 상태 변경 → 예측 계산 → 렌더 ───────────────────────────────────────
function setLoading(loading) {
  if (loading) {
    el.statusRow.innerHTML = '<span class="badge badge-manual">⏳ 불러오는 중…</span>'
      + '<span class="meta-item">Open-Meteo 바람·해양 예보 조회 중</span>';
    if (!state.pred) {
      el.summaryBody.innerHTML = '<p class="summary-placeholder">예보를 불러오는 중…</p>';
    }
  }
}

async function update() {
  const seq = ++state.renderSeq;
  const port = getPort(state.portId);
  const dateStr = state.date;
  const needWind = !state.manual;

  // 1) KHOA 동봉 데이터 우선 — 수동 모드가 아니고 날짜·정점·날씨_status가 모두 맞을 때만
  let khoa = null;
  if (!state.manual && state.khoa) {
    const r = extractKhoaDay(state.khoa, port.id, dateStr);
    if (r.ok) khoa = r;
  }

  let entry;
  if (khoa) {
    entry = { wind: khoa.windHourly, marine: khoa.marineHourly, fetchedAt: null, origin: 'khoa', khoa };
  } else {
    if (needsFetch(port, dateStr, needWind)) setLoading(true);
    try {
      const res = await ensureData(port, dateStr, needWind);
      entry = res.entry;
    } catch (e) {
      entry = state.cache.get(`${port.id}|${dateStr}`) || {};
    }
    entry.origin = state.manual ? 'manual' : 'open-meteo';
  }
  if (seq !== state.renderSeq) return; // 더 최신 요청이 있으면 폐기

  const tideInfo = state.tides ? buildTideEvents(state.tides, port.id, dateStr) : { events: [], day: null };
  const manual = state.manual
    ? { windDirDeg: state.windDirDeg, windMs: state.windMs, tide: state.tide }
    : null;

  const pred = buildPrediction({
    port,
    dateStr,
    tideInfo,
    windHourly: entry?.wind ?? null,
    marineHourly: entry?.marine ?? null,
    manual,
  });

  pred.origin = entry?.origin || (state.manual ? 'manual' : 'open-meteo');
  pred.khoa = khoa;
  state.pred = pred;
  state.entry = entry;
  state.khoaResult = khoa;
  state.tideInfo = tideInfo;
  syncUrl();
  renderAll(pred, entry, tideInfo);
}

function renderAll(pred, entry, tideInfo) {
  renderStatus(pred, entry, tideInfo);
  renderSummary(pred, tideInfo);
  renderDiagram(pred);
  renderHourlyTable(pred);
  renderRanking(pred);
  renderGuides(pred);
  syncManualTexts();
}

// ── 상태 배지 ───────────────────────────────────────────────────────────
function renderStatus(pred, entry, tideInfo) {
  const port = pred.port;
  const area = SEA_AREAS[port.area];
  const parts = [];

  const origin = entry?.origin || (state.manual ? 'manual' : 'open-meteo');
  if (state.manual) {
    parts.push('<span class="badge badge-manual">수동 시뮬레이션</span>');
    parts.push(`<span class="meta-item">풍향 ${compassLabel(state.windDirDeg)} · ${state.windMs.toFixed(1)} m/s · ${state.tide === 'flood' ? '밀물' : '썰물'} (해역 기본 조류 ${area.defaultSpeedMs.toFixed(2)} m/s)</span>`);
  } else if (origin === 'khoa' && entry?.khoa) {
    // KHOA 동봉 데이터 사용 — 출처 배지 (가운뎃점 대신 콤마)
    const k = entry.khoa;
    parts.push(`<span class="badge badge-khoa" data-source="khoa" title="data/khoa-currents.json — KHOA 조류예보 ${k.code} ${k.name} (${k.label}), 생성 ${k.generatedAt || '—'}">${khoaSourceBadge(k)}</span>`);
    if (pred.sources.defaultCurrent > 0) {
      parts.push(`<span class="badge badge-warn">기본값 폴백 ${pred.sources.defaultCurrent}시간</span>`);
    }
  } else {
    // Open-Meteo 실시간 폴백 — 출처 배지 (가운뎃점 대신 콤마 없이 문구 그대로)
    parts.push(`<span class="badge badge-fallback" data-source="open-meteo-fallback" title="KHOA 동봉 데이터를 쓸 수 없어 Open-Meteo 실시간 조회로 폴백">${KHOA_FALLBACK_BADGE}</span>`);
    const windFailed = !entry || entry.wind === undefined || entry.wind === null;
    if (windFailed) {
      parts.push('<span class="badge badge-warn">바람 예보 없음 · 폴백</span>');
    } else if (pred.sources.defaultCurrent > 0) {
      parts.push(`<span class="badge badge-warn">예보 자동 + 기본값 폴백 ${pred.sources.defaultCurrent}시간</span>`);
    }
    if (entry?.fetchedAt) {
      parts.push(`<span class="meta-item">바람·해양 조회 ${kstTimeFmt.format(entry.fetchedAt)} KST</span>`);
    }
  }

  let khoaText;
  if (port.khoa.code === 'Open-Meteo Marine') {
    khoaText = '해류 Open-Meteo Marine';
  } else if (origin === 'khoa' && entry?.khoa) {
    khoaText = `KHOA ${port.khoa.code} ${entry.khoa.name} (${entry.khoa.label})`;
  } else if (state.manual) {
    khoaText = `KHOA ${port.khoa.code} (수동 시뮬레이션)`;
  } else {
    khoaText = `KHOA ${port.khoa.code} 미사용 / Open-Meteo 대체`;
  }
  parts.push(`<span class="meta-item">${port.name} · ${area.name} · ${khoaText}</span>`);
  if (tideInfo?.day) {
    parts.push(`<span class="meta-item">물때 ${tideInfo.day.tideName} · 조류 세기 ${tideInfo.day.currentPct}%</span>`);
  } else {
    parts.push('<span class="meta-item">물때 데이터 없음 · 기본 밀물 폴백</span>');
  }
  el.statusRow.innerHTML = parts.join('');
}

// ── 한 줄 요약 ──────────────────────────────────────────────────────────
function faceClass(quadrant) {
  return {
    '우현쪽 선수': 'face-q1', '우현쪽 선미': 'face-q2', '좌현쪽 선미': 'face-q3', '좌현쪽 선수': 'face-q4',
  }[quadrant] || '';
}

function renderSummary(pred, tideInfo) {
  const m = pred.morning;
  const dateLabel = `${pred.dateStr} (${weekdayKo(pred.dateStr)})`;
  el.summaryDate.textContent = `${pred.port.name} · ${dateLabel}${tideInfo?.day ? ` · ${tideInfo.day.tideName}` : ''}`;

  if (!m) {
    el.summaryBody.innerHTML = '<p class="sum-line"><strong>바람 예보를 불러오지 못해 Δ를 계산할 수 없습니다.</strong> '
      + '수동 시뮬레이션을 켜고 풍향·풍속·물때를 직접 넣어 확인해 보세요.</p>'
      + '<div class="sum-alerts"><span class="badge badge-warn">바람 데이터 없음</span></div>';
    return;
  }

  const parts = [];
  const tops = topSeats(pred.ranking, 3);
  if (m.calm) {
    parts.push(`<p class="sum-line"><strong>오전 평균 풍속 ${m.windMs.toFixed(1)} m/s</strong> — 약풍(${CALM_MS.toFixed(1)} m/s 미만)으로 <strong>Δ 판정 유보</strong>. 뱃머리가 바람에 정렬되지 않아 조류·엔진 영향이 큽니다.</p>`);
  } else if (tops.length) {
    const chips = tops.map((r) => {
      const rk = r.tied ? `공동${r.rank}` : `${r.rank}`;
      return `<span class="top-seat"><span class="rk">${rk}</span>${r.seat.no}번 ${r.seat.name}</span>`;
    }).join('');
    parts.push(`<div class="sum-top"><span class="sum-top-label">오전 기준 추천 자리 TOP 3</span>${chips}</div>`);
    parts.push(`<p class="sum-line">오전 평균 <strong>Δ ${m.deltaDeg.toFixed(1)}°</strong> → <span class="face-badge ${faceClass(m.quadrant)}">${m.display}</span> · <strong>${m.mode}</strong> — ${m.modeNote}</p>`);
  }

  // 경보
  const alerts = [];
  if (m.pairTide) {
    alerts.push(`<span class="badge badge-danger">⚠ 짝물 주의 — Δ ${m.deltaDeg.toFixed(0)}° · 풍속 ${m.windMs.toFixed(1)} m/s → 선미 계열이 안전</span>`);
  }
  if (m.waveWarn) {
    alerts.push(`<span class="badge badge-warn">🌊 파고 최대 ${m.waveMaxM.toFixed(1)} m ≥ ${WAVE_WARN_M.toFixed(1)} m — 출항취소 주의 참고</span>`);
  }
  if (m.calm) {
    alerts.push(`<span class="badge badge-muted">약풍 ${m.windMs.toFixed(1)} m/s < ${CALM_MS.toFixed(1)} m/s — Δ 판정 유보</span>`);
  }
  if (alerts.length === 0) {
    alerts.push('<span class="badge badge-ok">✓ 짝물·파고 경보 없음</span>');
  }
  parts.push(`<div class="sum-alerts">${alerts.join('')}</div>`);

  const srcText = state.manual
    ? '수동 입력 기준'
    : (pred.origin === 'khoa'
      ? `조류·바람 KHOA ${pred.khoa?.code || ''} 동봉 예보`
      : (pred.sources.defaultCurrent > 0
        ? `해류 ${pred.sources.apiCurrent}/${pred.sources.total}시간 예보 · ${pred.sources.defaultCurrent}시간 해역 기본값`
        : '해류 Open-Meteo Marine'));
  const waveText = m.waveMaxM === null ? '파고 —' : `오전 최대 파고 ${m.waveMaxM.toFixed(1)} m`;
  parts.push(`<p class="sum-meta">오전(07~12시) 평균 풍속 ${m.windMs.toFixed(1)} m/s · ${waveText} · ${srcText}${tideInfo?.day ? ` · 물때 ${tideInfo.day.tideName}(${tideInfo.day.currentPct}%)` : ''}</p>`);

  el.summaryBody.innerHTML = parts.join('');
}

// ── SVG 도식 ────────────────────────────────────────────────────────────
function rankColor(rank) {
  const hue = 45 + (Math.max(1, Math.min(10, rank)) - 1) * 19;
  return `hsl(${hue} 88% 56%)`;
}

const SEAT_X = { port: 156, starboard: 242 };
const SEAT_W = 62;
const SEAT_H = 56;
const SEAT_Y0 = 186;
const SEAT_STEP = 64; // 56 + 8 gap

function renderDiagram(pred) {
  const m = pred.morning;
  if (!m || m.deltaDeg === null || m.deltaDeg === undefined) {
    el.boatDiagram.innerHTML = '<p class="diagram-empty">바람 데이터가 없어 표류 방향 Δ를 그릴 수 없습니다.<br>수동 시뮬레이션을 켜면 도식이 나타납니다.</p>';
    return;
  }
  const delta = m.deltaDeg;
  const calm = m.calm;
  const cx = 230;
  const cy = 342; // 배 중앙 (3번째 줄 중앙)
  const rankByNo = new Map(pred.ranking.map((r) => [r.seat.no, r]));

  // 좌석 10개
  const seatSvg = [];
  for (const no of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    const side = no <= 5 ? 'port' : 'starboard';
    const row = (no - 1) % 5;
    const x = SEAT_X[side];
    const y = SEAT_Y0 + row * SEAT_STEP;
    const w = SEAT_W;
    const h = SEAT_H;
    const scx = x + w / 2;
    const cyRow = y + h / 2;
    const r = rankByNo.get(no);
    const rank = r ? r.rank : '–';
    const fill = r ? rankColor(r.rank) : 'hsl(210 20% 50%)';
    const rankLabel = r ? (r.tied ? `공동${r.rank}위` : `${r.rank}위`) : '–';
    const opacity = calm ? ' opacity="0.55"' : '';
    seatSvg.push(
      `<g class="seat" data-seat="${no}"${opacity}>`
      + `<rect class="seat-rect" x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${fill}"/>`
      + `<text class="seat-num" x="${scx}" y="${cyRow - 5}" text-anchor="middle">${no}</text>`
      + `<text class="seat-rank${r && r.tied ? ' tied' : ''}" x="${scx}" y="${cyRow + 17}" text-anchor="middle">${rankLabel}</text>`
      + '</g>',
    );
  }

  const top3 = topSeats(pred.ranking, 3).map((r) => `${r.rank}위 ${r.seat.no}번 ${r.seat.name}`).join(', ');
  const aria = `선수 방향이 위인 배 위 10석 도식. 좌현 1~5번(왼쪽), 우현 6~10번(오른쪽). 오전 평균 Δ ${delta.toFixed(1)}도, ${m.display}. `
    + `${calm ? '약풍으로 판정 유보.' : `상위 좌석: ${top3}.`}`;

  el.boatDiagram.innerHTML = `
  <svg class="boat-svg" viewBox="0 0 460 640" role="img" aria-label="${aria}">
    <defs>
      <marker id="cogArrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4.6" markerHeight="4.6" orient="auto-start-reverse">
        <path d="M0 0 L10 5 L0 10 z" fill="var(--cog)"/>
      </marker>
      <marker id="windArrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4.2" markerHeight="4.2" orient="auto-start-reverse">
        <path d="M0 0 L10 5 L0 10 z" fill="var(--wind-arrow)"/>
      </marker>
    </defs>

    <!-- 진입면 하이라이트 (Δ ±45°, 반지름 220 — 회전해도 SVG 안에 들어옴) -->
    <g transform="rotate(${delta.toFixed(1)} ${cx} ${cy})">
      <path class="entry-wedge" d="M${cx} ${cy} L 74.4 186.4 A 220 220 0 0 1 385.6 186.4 Z"/>
    </g>

    <!-- 선체 -->
    <path class="hull" d="M230 84 C 262 92, 308 120, 318 190 L 322 232 L 322 562 Q 322 584 300 584 L 160 584 Q 138 584 138 562 L 138 232 L 142 190 C 152 120, 198 92, 230 84 Z"/>
    <text class="hull-label" x="230" y="124" text-anchor="middle">선수 ▲</text>
    <text class="hull-label" x="124" y="${cy}" text-anchor="middle" transform="rotate(-90 124 ${cy})">좌현 · PORT</text>
    <text class="hull-label" x="336" y="${cy}" text-anchor="middle" transform="rotate(90 336 ${cy})">우현 · STBD</text>
    <text class="hull-label" x="230" y="548" text-anchor="middle">선미</text>

    <!-- 배 표류 COG 화살표 (선수 기준 Δ, 시계방향) — 좌석 숫자가 가려지지 않도록 좌석보다 아래 레이어 -->
    <g transform="rotate(${delta.toFixed(1)} ${cx} ${cy})">
      <line class="cog-line" x1="${cx}" y1="${cy}" x2="${cx}" y2="136" marker-end="url(#cogArrow)"/>
    </g>
    <circle class="center-dot" cx="${cx}" cy="${cy}" r="5"/>

    ${seatSvg.join('')}

    <!-- 풍향(불어오는 방향 = 선수 정렬): 위에서 아래로 -->
    <line class="wind-line" x1="230" y1="8" x2="230" y2="66" marker-end="url(#windArrow)"/>
    <text class="arrow-label sub" x="14" y="24">풍향(불어오는 방향)</text>
    <text class="arrow-label" x="14" y="42">${compassLabel(m.windDirDeg)} · ${m.windMs.toFixed(1)} m/s</text>
    <text class="arrow-label sub" x="446" y="24" text-anchor="end">${calm ? '약풍 · 판정 유보' : '오전 평균 Δ'}</text>
    <text class="arrow-label" x="446" y="42" text-anchor="end">${calm ? `${m.windMs.toFixed(1)} m/s < ${CALM_MS.toFixed(1)}` : `${delta.toFixed(1)}° · ${m.quadrant}`}</text>
  </svg>`;
}

// ── 시간대별 표 ─────────────────────────────────────────────────────────
function renderHourlyTable(pred) {
  const nowHour = Number(kstHourFmt.format(new Date()));
  const isToday = pred.dateStr === TODAY;
  const srcTag = (src, kind) => {
    if (src === 'api') {
      if (kind === 'current' && pred.origin === 'khoa') return '<span class="src src-khoa">KHOA</span>';
      return '<span class="src src-api">예보</span>';
    }
    if (src === 'manual') return '<span class="src src-manual">수동</span>';
    if (src === 'default') return '<span class="src src-default">기본</span>';
    return '';
  };

  const rows = pred.hours.map((h) => {
    const cls = [];
    if (MORNING_HOURS.includes(h.hour)) cls.push('is-morning');
    if (isToday && h.hour === nowHour) cls.push('is-now');
    if (h.calm) cls.push('row-calm');

    const windCell = h.windMs === null
      ? '<span class="muted">—</span>'
      : `<strong>${degToCompass8(h.windDirDeg)} ${Math.round(h.windDirDeg)}°</strong> · ${h.windMs.toFixed(1)} m/s${srcTag(h.windSource, 'wind')}`;
    const curCell = `<span class="muted">${h.tide === 'flood' ? '밀물' : '썰물'}</span> · <strong>${degToCompass8(h.currentDirDeg)} ${Math.round(h.currentDirDeg)}°</strong> · ${h.currentMs.toFixed(2)} m/s${srcTag(h.currentSource, 'current')}`;
    const waveCell = h.waveM === null ? '<span class="muted">—</span>' : h.waveM.toFixed(2);
    let deltaCell;
    if (h.deltaDeg === null) deltaCell = '<span class="muted">—</span>';
    else if (h.calm) deltaCell = `<span class="muted">${h.deltaDeg.toFixed(1)}° (유보)</span>`;
    else deltaCell = `<strong>${h.deltaDeg.toFixed(1)}°</strong>`;

    let faceCell;
    if (h.deltaDeg === null) faceCell = '<span class="muted">—</span>';
    else if (h.calm) faceCell = '<span class="face-badge">유보 · 약풍</span>';
    else faceCell = `<span class="face-badge ${faceClass(h.quadrant)}">${h.display}</span>`;

    const alerts = [];
    if (h.windMs === null) alerts.push('<span class="alert-none">바람 없음</span>');
    else {
      if (h.pairTide) alerts.push('<span class="alert-chip alert-pair">짝물</span>');
      if (h.waveWarn) alerts.push(`<span class="alert-chip alert-wave">파고 ${h.waveM.toFixed(1)}↑</span>`);
      if (h.calm) alerts.push('<span class="alert-chip alert-calm">약풍</span>');
      if (alerts.length === 0) alerts.push('<span class="alert-none">—</span>');
    }

    return `<tr class="${cls.join(' ')}" data-hour="${h.hour}">`
      + `<td class="time-cell">${h.timeLabel}${isToday && h.hour === nowHour ? ' <span class="src src-api">지금</span>' : ''}</td>`
      + `<td>${windCell}</td><td>${curCell}</td><td class="num">${waveCell}</td>`
      + `<td class="num">${deltaCell}</td><td>${faceCell}</td><td>${alerts.join(' ')}</td></tr>`;
  }).join('');

  el.hourlyTable.innerHTML = `
    <thead>
      <tr>
        <th scope="col">시각</th>
        <th scope="col">풍향(불어오는) · 풍속</th>
        <th scope="col">물때 · 해류(흐르는)</th>
        <th scope="col" class="num">파고(m)</th>
        <th scope="col" class="num">Δ</th>
        <th scope="col">진입면</th>
        <th scope="col">경보</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>`;
  el.hourlyTable.classList.add('hourly-table');
}

// ── 오전 기준 10석 순위 ─────────────────────────────────────────────────
function renderRanking(pred) {
  const m = pred.morning;
  if (!m || !pred.ranking.length) {
    el.rankingWrap.innerHTML = '<p class="diagram-empty">바람 데이터가 없어 좌석 순위를 계산할 수 없습니다.<br>수동 시뮬레이션을 켜 보세요.</p>';
    el.choiceNote.textContent = '';
    return;
  }
  const sorted = [...pred.ranking].sort((a, b) => a.rank - b.rank || a.seat.no - b.seat.no);
  const rows = sorted.map((r) => {
    const top = r.rank <= 3;
    return `<tr class="${top ? 'top-row' : ''}">`
      + `<td><span class="rank-pill ${top ? `r${r.rank}` : ''}${r.tied ? ' tied' : ''}">${r.tied ? `공동${r.rank}` : `${r.rank}위`}</span></td>`
      + `<td><span class="seat-name">${r.seat.no}번 · ${r.seat.name}</span></td>`
      + `<td class="seat-loc">${r.tierLabel}</td>`
      + `<td class="num">${r.absProjP.toFixed(2)}</td>`
      + `<td class="num">${r.projU >= 0 ? '+' : ''}${r.projU.toFixed(2)}</td>`
      + '</tr>';
  }).join('');

  el.rankingWrap.innerHTML = `
    <div class="table-scroll">
      <table class="data-table rank-table">
        <thead>
          <tr>
            <th scope="col">순위</th>
            <th scope="col">좌석 (선수↑ · 좌현 1~5 / 우현 6~10)</th>
            <th scope="col">① 끝자리</th>
            <th scope="col" class="num">② |p|</th>
            <th scope="col" class="num">③ 앞선 순</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;

  if (m.calm) {
    el.choiceNote.innerHTML = `약풍(오전 평균 ${m.windMs.toFixed(1)} m/s &lt; ${CALM_MS.toFixed(1)} m/s)으로 <strong>Δ 판정이 유보</strong>됩니다. 순위표는 참고용입니다.<br>`
      + '① 끝자리 근접도(그룹 최우선) → ② 훑는 띠 가장자리 투영 |p| 큰 순 → ③ 동률이면 오전 진행방향 앞선 자리.';
  } else {
    el.choiceNote.innerHTML = `<strong>오전 평균 Δ ${m.deltaDeg.toFixed(1)}° → ${m.display} · ${m.mode}</strong><br>${m.modeNote}<br>`
      + '<span class="muted">① 끝자리 근접도(그룹 최우선) → ② 훑는 띠 가장자리 투영 |p| = |좌석 · (cos(Δ+90°), sin(Δ+90°))| 큰 순 → ③ 동률이면 오전 진행방향 앞선 자리.</span>';
  }
}

// ── 진입 유형 가이드 ────────────────────────────────────────────────────
const GUIDES = [
  {
    key: '측면진입',
    title: '측면진입 · Δ≈90° / 270°',
    tag: '선택 폭 넓음 · 순번 늦어도 무방',
    text: '유리한 현 5자리 폭이 넓어 순번이 늦어도 무방합니다. Δ≈90°면 우현, Δ≈270°면 좌현 쪽을 노리세요.',
  },
  {
    key: '전후진입',
    title: '전후진입 · Δ≈0° / 180°',
    tag: '양현 코너 2자리 선점 필수',
    text: '유리한 끝 양현 코너 2자리가 확실히 갈립니다. Δ≈0°면 양현 선수(1·6번), Δ≈180°면 양현 선미(5·10번)를 먼저 잡으세요.',
  },
  {
    key: '사선진입',
    title: '사선진입 · Δ≈45° / 135° / 225° / 315°',
    tag: '코너 중 바깥 가장자리 우선',
    text: '코너 4석 중에서도 훑는 띠 바깥 가장자리(② |p|)와 오전 진행방향 앞선 자리(③)가 우선입니다.',
  },
];

function renderGuides(pred) {
  const m = pred.morning;
  const activeKey = m && !m.calm ? m.mode : null;
  el.guideCards.innerHTML = GUIDES.map((g) => `
    <article class="guide-item ${activeKey === g.key ? 'active' : ''}">
      <h3>${g.title} <span class="badge">${g.tag}</span>${activeKey === g.key ? ' <span class="badge badge-auto">현재</span>' : ''}</h3>
      <p>${g.text}</p>
    </article>`).join('');
}

// ── 컨트롤 렌더·동기화 ──────────────────────────────────────────────────
function initPortSelect() {
  el.portSelect.innerHTML = PORTS.map((p) => `<option value="${p.id}">${p.label} · ${SEA_AREAS[p.area].name}</option>`).join('');
  el.portSelect.value = state.portId;
}

function initDateControls() {
  el.dateInput.min = MIN_DATE;
  el.dateInput.max = MAX_DATE;
  el.dateChips.innerHTML = [
    { d: TODAY, label: '오늘' }, { d: addDays(TODAY, 1), label: '내일' }, { d: addDays(TODAY, 2), label: '모레' },
  ].map((c) => `<button type="button" class="chip" data-date="${c.d}">${c.label}</button>`).join('');
}

function initManualControls() {
  el.dirButtons.innerHTML = DIR8.map((d) => `<button type="button" class="dir-btn" data-deg="${d.deg}">${d.name}<small>${d.deg}°</small></button>`).join('');
  el.presetChips.innerHTML = PRESETS.map((p) => `<button type="button" class="chip" data-preset="${p.key}">${p.label}</button>`).join('');
}

function syncControlValues() {
  el.portSelect.value = state.portId;
  el.dateInput.value = state.date;
  el.prevDay.disabled = state.date <= MIN_DATE;
  el.nextDay.disabled = state.date >= MAX_DATE;
  for (const chip of el.dateChips.querySelectorAll('.chip')) {
    chip.classList.toggle('active', chip.dataset.date === state.date);
  }
  el.manualToggle.checked = state.manual;
  el.manualToggleText.textContent = state.manual ? '켜짐 · 수동 시뮬레이션' : '꺼짐 · 예보 자동 조회(KHOA 우선)';
  el.manualPanel.hidden = !state.manual;

  el.windDirRange.value = String(state.windDirDeg);
  el.windSpeedRange.value = String(state.windMs);
  syncManualTexts();
}

function syncManualTexts() {
  const dir = mod360(state.windDirDeg);
  el.windDirOut.textContent = `${degToCompass8(dir)} ${dir}°`;
  el.windSpeedOut.textContent = `${state.windMs.toFixed(1)} m/s`;
  const nearDeg = (Math.round(dir / 45) * 45) % 360;
  for (const b of el.dirButtons.querySelectorAll('.dir-btn')) {
    b.classList.toggle('active', Number(b.dataset.deg) === nearDeg);
  }
  const drift = windDriftMagnitude(state.windMs);
  if (state.windMs < CALM_MS) {
    el.windSpeedHint.textContent = '약풍 — 2.0 m/s 미만은 Δ 판정 유보 구간';
  } else if (state.windMs >= PAIR_TIDE_WIND_MS) {
    el.windSpeedHint.textContent = `강풍 — 짝물 경고(|Δ|≤30°) 조건 풍속 · 풍압표류 ${drift.toFixed(2)} m/s`;
  } else {
    el.windSpeedHint.textContent = `보통 — 풍압표류 ${drift.toFixed(2)} m/s (선수 +180° 방향)`;
  }
  for (const b of el.tideSeg.querySelectorAll('.seg-btn')) {
    b.classList.toggle('active', b.dataset.tide === state.tide);
  }
  const port = getPort(state.portId);
  const area = SEA_AREAS[port.area];
  const dirDeg = state.tide === 'flood' ? area.floodDirDeg : area.ebbDirDeg;
  el.tideHint.textContent = `${area.name} ${state.tide === 'flood' ? '밀물' : '썰물'} → 조류 ${degToCompass8(dirDeg)}(${dirDeg}°) · 기본 ${area.defaultSpeedMs.toFixed(2)} m/s`;
  for (const chip of el.presetChips.querySelectorAll('.chip')) {
    const preset = PRESETS.find((p) => p.key === chip.dataset.preset);
    const active = preset && state.manual && state.portId === preset.port && mod360(state.windDirDeg) === preset.dir
      && state.windMs === preset.speed && state.tide === preset.tide;
    chip.classList.toggle('active', !!active);
  }
}

function setDate(d) {
  if (d < MIN_DATE || d > MAX_DATE) return;
  state.date = d;
  syncControlValues();
  update();
}

function applyPreset(key) {
  const p = PRESETS.find((x) => x.key === key);
  if (!p) return;
  state.manual = true;
  state.portId = p.port;
  state.windDirDeg = p.dir;
  state.windMs = p.speed;
  state.tide = p.tide;
  syncControlValues();
  update();
}

// ── URL 동기화 (공유·iframe용) ──────────────────────────────────────────
function syncUrl() {
  const p = new URLSearchParams();
  if (state.portId !== 'hallim') p.set('port', state.portId);
  if (state.date !== TODAY) p.set('date', state.date);
  if (state.manual) {
    p.set('manual', '1');
    p.set('wind', String(state.windDirDeg));
    p.set('speed', String(state.windMs));
    p.set('tide', state.tide);
  }
  const qs = p.toString();
  try {
    history.replaceState(null, '', qs ? `${location.pathname}?${qs}` : location.pathname);
  } catch { /* iframe/file 스킴 등에서는 무시 */ }
}

function readUrl() {
  let q;
  try { q = new URLSearchParams(location.search); } catch { return; }
  const port = q.get('port');
  if (port && PORTS.some((p) => p.id === port)) state.portId = port;
  const date = q.get('date');
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= MIN_DATE && date <= MAX_DATE) state.date = date;
  if (q.get('manual') === '1') {
    state.manual = true;
    const wind = Number(q.get('wind'));
    const speed = Number(q.get('speed'));
    const tide = q.get('tide');
    if (Number.isFinite(wind)) state.windDirDeg = mod360(Math.round(wind));
    if (Number.isFinite(speed)) state.windMs = Math.max(0, Math.min(25, Math.round(speed * 2) / 2));
    if (tide === 'flood' || tide === 'ebb') state.tide = tide;
  }
}

// ── 이벤트 바인딩 ───────────────────────────────────────────────────────
function bindEvents() {
  el.portSelect.addEventListener('change', () => {
    state.portId = el.portSelect.value;
    syncControlValues();
    update();
  });
  el.dateInput.addEventListener('change', () => {
    const d = el.dateInput.value;
    if (d && d >= MIN_DATE && d <= MAX_DATE) setDate(d);
    else el.dateInput.value = state.date;
  });
  el.prevDay.addEventListener('click', () => setDate(addDays(state.date, -1)));
  el.nextDay.addEventListener('click', () => setDate(addDays(state.date, 1)));
  el.dateChips.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-date]');
    if (b) setDate(b.dataset.date);
  });
  el.manualToggle.addEventListener('change', () => {
    state.manual = el.manualToggle.checked;
    syncControlValues();
    update();
  });
  el.dirButtons.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-deg]');
    if (!b) return;
    state.windDirDeg = Number(b.dataset.deg);
    syncManualTexts();
    scheduleManualUpdate();
  });
  el.windDirRange.addEventListener('input', () => {
    state.windDirDeg = Number(el.windDirRange.value);
    syncManualTexts();
    scheduleManualUpdate();
  });
  el.windSpeedRange.addEventListener('input', () => {
    state.windMs = Number(el.windSpeedRange.value);
    syncManualTexts();
    scheduleManualUpdate();
  });
  el.tideSeg.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-tide]');
    if (!b) return;
    state.tide = b.dataset.tide;
    syncManualTexts();
    scheduleManualUpdate();
  });
  el.presetChips.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-preset]');
    if (b) applyPreset(b.dataset.preset);
  });
}

let manualTimer = null;
function scheduleManualUpdate() {
  if (manualTimer) clearTimeout(manualTimer);
  manualTimer = setTimeout(() => { manualTimer = null; update(); }, 120);
}

// ── 부트스트랩 ──────────────────────────────────────────────────────────
async function loadTides() {
  try {
    const res = await fetch('data/tides-jeju.json', { cache: 'force-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.tides = await res.json();
  } catch (e) {
    state.tides = null;
    state.tidesErr = String(e?.message || e);
  }
}

/** KHOA 동봉 조류예보 — 실패해도 페이지는 Open-Meteo 실시간 호출로 조용히 폴백 */
async function loadKhoa() {
  try {
    const data = await fetchJson(KHOA_DATA_PATH, 8000);
    if (!data || typeof data !== 'object' || !data.stations) throw new Error('KHOA 데이터 형식 오류');
    state.khoa = data;
    state.khoaErr = null;
  } catch (e) {
    state.khoa = null;
    state.khoaErr = String(e?.message || e);
  }
}

async function boot() {
  readUrl();
  initPortSelect();
  initDateControls();
  initManualControls();
  syncControlValues();
  bindEvents();
  setLoading(true);
  await Promise.all([loadTides(), loadKhoa()]);
  await update();
}

boot();

// 테스트·디버그용 (브라우저 콘솔)
if (typeof window !== 'undefined') {
  window.__jejuSeatGuide = { state, update, getPort };
}
