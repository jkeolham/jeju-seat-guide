# 🧭 제주 자리 선택 가이드 (Jeju Seat Guide)

제주 선상 낚시(심해갑 등) 10인승 좌석 자리(선적) 선택을 돕는 **독립 공개 정적 웹앱**입니다.
[바다낚시 조석달력](https://jkeolham.github.io/sea-fishing-calendar/)과는 별도 저장소·별도 페이지입니다.

- 라이브: https://jkeolham.github.io/jeju-seat-guide/
- 저장소: https://github.com/jkeolham/jeju-seat-guide

> ⚠ **검증 전 가설 모델** — 문헌 정설이 아니라 실전 구술과 3원 벡터 물리 모델을 결합한 가설입니다.
> 회전조류·짝물(이층류) 시 겉조류와 100m 바닥 속조류가 달라 "가짜 선진입 착시"가 생길 수 있습니다.
> 한림·신창·제주·애월·성산은 KHOA 조류예보 동봉 JSON(`data/khoa-currents.json`, 매시간 갱신)을 우선 사용하고,
> 데이터가 없거나 날짜·정점·날씨가 맞지 않으면 Open-Meteo Marine 해류로 자동 폴백합니다.

## 기능

- **최소 입력 3개**: 항구(제주 9곳) · 날짜(KST, 예보 −2 ~ +7일) · 풍향/풍속/물때 수동 시뮬레이션 토글
- **데이터 우선순위**
  - 1순위: `data/khoa-currents.json` (KHOA 조류예보 + Open-Meteo 바람·파고 동봉, N100 cron이 매시 정각 갱신·푸시)
    - 정점 매핑: 한림·신창 → `23LTC02`, 제주·애월 → `22MTC03`, 성산 → `23LTC01`
    - `hourly[].direction_deg`(흐르는 쪽 °) · `speed_ms`(m/s) · `weather.wind_speed_ms`/`wind_direction_deg` · `weather.wave_height_m`
    - `meta.weather_status === 'ok'` 이고 선택 날짜의 05~17시 값이 모두 있을 때만 사용
  - 2순위(자동 폴백): 아래 Open-Meteo 실시간 호출 — JSON 없음/실패, 날짜 불일치, 정점 누락, 날씨 상태 이상·항목 누락 시 조용히 폴백
  - 출처 배지: `KHOA 실시간 조류예보, 갱신 HH:MM` / 폴백 시 `Open-Meteo 해류 폴백` (시간대별 표의 조류 셀에는 `KHOA` 태그)
- **Open-Meteo 자동 조회(폴백)**
  - 바람: `api.open-meteo.com` `wind_speed_10m`(m/s), `wind_direction_10m`(불어오는 방향)
  - 해류·파고: `marine-api.open-meteo.com` `wave_height`, `ocean_current_velocity`(km/h→m/s 변환), `ocean_current_direction`(흐르는 쪽)
  - 실패·누락 시 해역 4방위 기본 조류(밀물/썰물)로 폴백 + 배지 표시
  - KHOA 조류는 정조 무렵의 작은 유속(≤0.02 m/s)도 실측값으로 그대로 사용(`khoa:true`), Open-Meteo 해류만 0.02 m/s 이하를 누락으로 처리
- **계산 엔진** (`assets/engine.js`, 순수 함수)
  - `Heading = 풍향`, 풍압표류 방향 `풍향 + 180°`, 크기 `clamp(0.07 + (wind_ms/12)*0.25, 0.07, 0.32)` m/s (풍속 0이면 0)
  - `V_ship = V_current + V_wind_drift`, `Δ = (COG(V_ship) − Heading) mod 360°`
  - `CALM_MS = 2.0 m/s` 미만 → Δ 판정 유보
  - 4분면: 0~90 우현쪽 선수 / 90~180 우현쪽 선미 / 180~270 좌현쪽 선미 / 270~360 좌현쪽 선수
  - 짝물 경고: `(|Δ| ≤ 30° 또는 Δ ≥ 330°) AND 풍속 ≥ 5.0 m/s`
  - 파고 참고 경보: `wave_height ≥ 1.5 m`
  - 10인승 좌석 3요소 모델: ① 끝자리 근접도(코너>끝에서 2번째>중앙) ② 훑는 띠 바깥 가장자리 투영 `|p|`, `p=(cos(Δ+90°), sin(Δ+90°))` ③ 동률이면 오전 진행방향 앞선 자리
- **시각화**: 배 위 10석 SVG 도식(선수↑, 좌현 1~5·우현 6~10, 진입면 하이라이트, COG 화살표, 순위 색상), `05:00~17:00` 시간대별 표, 오전 기준 10석 순위표, 진입 유형 가이드, 연박자 우선권 팁
- 라이트/다크 자동 대응, 모바일 390px ~ 데스크톱 1200px, iframe 임베드 가능(프레임 차단 메타 없음)

## 파일 구성

```
index.html                 페이지 (OG 메타 태그 포함)
assets/engine.js           계산 엔진 (순수 ES 모듈)
assets/khoa.js             KHOA 동봉 JSON 어댑터 (정점 매핑·검증·시간별 변환·출처 배지)
assets/app.js              UI·KHOA 우선 사용·Open-Meteo 폴백 조회·렌더링
assets/styles.css          스타일 (다크/라이트)
data/khoa-currents.json    KHOA 조류예보 + Open-Meteo 날씨 동봉 (N100 cron 매시 갱신 — 손으로 덮어쓰지 말 것)
data/tides-jeju.json       제주 9개 항구 조석 시각 (2026~2028, 물때 웹앱 데이터에서 추출)
tools/build_tide_data.py   조석 데이터 추출 스크립트
tools/og-template.html     1200×630 OG 이미지 템플릿
og-image.png               1200×630 OG 이미지
tests/engine.test.mjs      계산 엔진 단위 테스트 (Node 내장 test runner)
tests/khoa.test.mjs        KHOA 파싱·매핑·폴백·배지 단위 테스트
tests/ui_check.py          Playwright 헤드리스 UI 검증 (스크린샷·오버플로우·콘솔 에러·폴백)
```

## 테스트

```bash
# 단위 테스트 (Node 20+) — engine + khoa
node --test tests/engine.test.mjs tests/khoa.test.mjs

# UI 검증 (Playwright + Chromium)
python3 tests/ui_check.py --out tests/screens
```

`tests/engine.test.mjs`는 `docs/jeju-seat-selection-logic.md`의 사용자 교차검증 일치 4건
(서쪽 북서풍 밀물 → 우현쪽 선수, 서귀포 동풍 밀물 → Δ 180° 선미, 서귀포 동풍 썰물 → Δ 0° 선수,
Δ=45° 10석 순위 1 좌현선수 / 2 우현선미 / 3 우현선수 / 4 좌현선미)과 짝물·CALM_MS·파고 임계값을 검증합니다.

## 항구 매핑표

| 코드 | 항구 | 해역 | 밀물/썰물 기본 조류 | KHOA 관측점(참고) |
|---|---|---|---|---|
| `hallim` | 한림항(주력) | 서쪽바다 | 북(0°) / 남(180°) | `23LTC02` |
| `sinchang` | 신창항(주력) | 서쪽바다 | 북 / 남 | `23LTC02` |
| `jeju` | 제주항(서부두) | 북쪽바다 | 서(270°) / 동(90°) | `22MTC03` |
| `aewol` | 애월항 | 북쪽바다 | 서 / 동 | `22MTC03` |
| `moseulpo` | 모슬포항 | 남쪽바다 | 서(270°) / 동(90°) | Open-Meteo Marine |
| `sagye` | 사계항 | 남쪽바다 | 서 / 동 | Open-Meteo Marine |
| `gangjeong` | 강정항 | 남쪽바다 | 서 / 동 | Open-Meteo Marine |
| `seogwipo` | 서귀포항 | 남쪽바다 | 서 / 동 | Open-Meteo Marine |
| `seongsan` | 성산항 | 동쪽바다 | 북(0°) / 남(180°) | `23LTC01` |

## 남은 한계

- **검증 전 가설 모델**: 사용자 교차검증 4건 외에는 실측 검증이 없습니다. 회전조류·짝물 시 "가짜 선진입 착시" 가능.
- **KHOA 동봉 데이터 범위**: `data/khoa-currents.json`은 오늘(KST) 하루·3개 정점(`23LTC02` 한림/신창, `22MTC03` 제주/애월, `23LTC01` 성산)만 담습니다. 남부 4개 항구(모슬포·사계·강정·서귀포)와 내일 이후 날짜는 Open-Meteo 실시간 폴백입니다. 연안 정확도는 제한적입니다.
- **조석 데이터**: 물때 웹앱의 항구별 만·간조 시각으로 밀물/썰물을 판정합니다(제주 정조 +1.5시간 지연 보정은 별도 적용하지 않음). 2026~2028년 범위만 내장.
- **월별 OG 이미지 아님**: `og-image.png`는 정적 1장입니다(월별 자동 갱신 없음).
- Open-Meteo 무료 API의 예보 범위(바람 16일·해양 10일)에 맞춰 날짜 선택은 오늘 −2 ~ +7일로 제한했습니다.

## GitHub Pages

- 현재 배포: **Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)`** (레거시 정적 배포). `main`에 push하면 GitHub가 자동으로 다시 배포합니다.
- `.github/workflows/pages.yml`(단위 테스트 → `upload-pages-artifact` → `deploy-pages`, `configure-pages@v5` 포함)도 준비돼 있지만, 이 저장소를 만든 Pickle GitHub 앱 토큰에 `workflows` 권한이 없어 원격에는 올리지 못했습니다. 원본은 작업 워크스페이스 `/workspace/work/jeju-seat-guide-workflow/pages.yml`에 보관돼 있으며, 사용자가 GitHub 웹에서 같은 경로로 추가하고 Pages Source를 `GitHub Actions`로 바꾸면 그때부터 워크플로 배포로 전환됩니다.
