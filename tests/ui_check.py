#!/usr/bin/env python3
"""제주 자리 선택 가이드 UI 검증 (Playwright 헤드리스 Chromium)

- 390x844 / 1200x800 스크린샷
- 가로 오버플로우 0, 콘솔 에러 0 확인
- 라이트/다크 테마 확인
- 1200x630 og-image.png 생성 (--og 옵션)

실행:
  python3 tests/ui_check.py [--base-url URL] [--out DIR] [--og PATH]

로컬 검증이면 로컬 정적 서버를 자동 기동한다.
"""
import argparse
import functools
import http.server
import os
import socket
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
LIBS_CANDIDATES = [
    os.environ.get("PLAYWRIGHT_LIB_DIR", ""),
    "/workspace/tmp/celltest/chlibs/usr/lib/x86_64-linux-gnu",
]


def build_env():
    env = dict(os.environ)
    for d in LIBS_CANDIDATES:
        if d and os.path.isdir(d):
            env["LD_LIBRARY_PATH"] = d + (":" + env["LD_LIBRARY_PATH"] if env.get("LD_LIBRARY_PATH") else "")
            break
    return env


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def start_server(directory):
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    handler = functools.partial(QuietHandler, directory=str(directory))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{port}"


OVERFLOW_JS = """
() => {
  const vw = window.innerWidth;
  const docScroll = document.documentElement.scrollWidth;
  const bodyScroll = document.body.scrollWidth;
  const offenders = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('.table-scroll')) continue; // 내부 가로 스크롤은 의도된 것
    if (el.closest('svg')) continue; // SVG는 viewBox로 자체 클립됨
    if (el.closest('.sr-only')) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.right > vw + 1 || r.left < -1) {
      offenders.push({tag: el.tagName, cls: el.getAttribute('class') || '', left: Math.round(r.left), right: Math.round(r.right)});
      if (offenders.length >= 8) break;
    }
  }
  return {vw, docScroll, bodyScroll, offenders};
}
"""


def wait_ready(page, timeout=20000):
    page.wait_for_function(
        """() => {
            const status = document.getElementById('status-row')?.textContent || '';
            const body = document.getElementById('summary-body')?.textContent || '';
            return !status.includes('불러오는 중') && !body.includes('불러오는 중') && body.trim().length > 0
              && (document.querySelector('.sum-top') || body.includes('Δ를 계산할 수 없습니다') || body.includes('약풍'));
        }""",
        timeout=timeout,
    )
    page.wait_for_timeout(250)


def check_page(browser, url, width, height, out_path, color_scheme="dark", label=""):
    ctx = browser.new_context(
        viewport={"width": width, "height": height},
        device_scale_factor=1,
        color_scheme=color_scheme,
        locale="ko-KR",
        timezone_id="Asia/Seoul",
    )
    page = ctx.new_page()
    console_errors = []
    page_errors = []
    page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: page_errors.append(str(e)))
    failed_requests = []
    page.on("requestfailed", lambda r: failed_requests.append(f"{r.url} :: {r.failure}"))

    resp = page.goto(url, wait_until="domcontentloaded", timeout=30000)
    wait_ready(page)
    ov = page.evaluate(OVERFLOW_JS)
    panel_display = page.evaluate("() => getComputedStyle(document.getElementById('manual-panel')).display")
    is_manual = 'manual=1' in url
    panel_ok = (panel_display != 'none') if is_manual else (panel_display == 'none')
    title = page.title()
    page.screenshot(path=str(out_path), full_page=True)
    summary = page.inner_text("#summary-body")[:300].replace("\n", " | ")
    status = page.inner_text("#status-row")[:220].replace("\n", " | ")

    ok = ov["docScroll"] <= width + 1 and ov["bodyScroll"] <= width + 1 and not (console_errors or page_errors) and panel_ok
    print(f"[{label or color_scheme}] {width}x{height} HTTP {resp.status if resp else '?'} -> {'PASS' if ok else 'FAIL'} | manual-panel={panel_display} (expect {'shown' if is_manual else 'hidden'})")
    print(f"   title: {title}")
    print(f"   scrollWidth doc={ov['docScroll']} body={ov['bodyScroll']} vw={ov['vw']} offenders={ov['offenders']}")
    print(f"   console_errors={console_errors[:3]} page_errors={page_errors[:3]} failed_requests={failed_requests[:3]}")
    print(f"   summary: {summary}")
    print(f"   status: {status}")
    ctx.close()
    return ok, {
        "docScroll": ov["docScroll"], "bodyScroll": ov["bodyScroll"], "offenders": ov["offenders"],
        "console_errors": console_errors, "page_errors": page_errors, "summary": summary,
    }


def check_fallback(browser, base_url, date, out_path, block_wind=True, block_marine=True, label="",
                   block_khoa=False, expect_text=None):
    """API·KHOA 동봉 데이터 차단 상태에서 폴백 동작 확인 (죽지 않고 배지 표시 + 가로 오버플로우 0)"""
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=1,
                              color_scheme="dark", locale="ko-KR", timezone_id="Asia/Seoul")
    page = ctx.new_page()
    page_errors = []
    page.on("pageerror", lambda e: page_errors.append(str(e)))

    def _abort(route):
        route.abort()

    if block_wind:
        page.route("**/api.open-meteo.com/**", _abort)
    if block_marine:
        page.route("**/marine-api.open-meteo.com/**", _abort)
    if block_khoa:
        page.route("**/data/khoa-currents.json*", _abort)
    url = f"{base_url}/?port=hallim&date={date}"
    resp = page.goto(url, wait_until="domcontentloaded", timeout=30000)
    wait_ready(page, timeout=25000)
    status = page.inner_text("#status-row")
    summary = page.inner_text("#summary-body")
    ov = page.evaluate(OVERFLOW_JS)
    page.screenshot(path=str(out_path), full_page=True)
    text_ok = (expect_text in status) if expect_text else True
    ok = (resp.status == 200) and not page_errors and ov["docScroll"] <= 391 and text_ok
    print(f"[{label}] 390x844 HTTP {resp.status} -> {'PASS' if ok else 'FAIL'} (expect={expect_text!r} text_ok={text_ok}) | status: {status[:160]} | summary: {summary[:120]}")
    ctx.close()
    return ok, status, summary


def make_og(browser, base_url, og_path):
    """1200x630 og-image.png 생성 (전용 OG 템플릿 페이지를 스크린샷)"""
    ctx = browser.new_context(viewport={"width": 1200, "height": 630}, device_scale_factor=1,
                              color_scheme="dark", locale="ko-KR", timezone_id="Asia/Seoul")
    page = ctx.new_page()
    page.goto(f"{base_url}/tools/og-template.html", wait_until="networkidle", timeout=30000)
    page.wait_for_timeout(400)
    page.screenshot(path=str(og_path), full_page=False)
    ctx.close()
    print(f"[og] saved {og_path} ({Path(og_path).stat().st_size} bytes)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default=None)
    ap.add_argument("--out", default=str(ROOT / "tests" / "screens"))
    ap.add_argument("--og", default=None, help="og-image.png 출력 경로")
    ap.add_argument("--shots", default="1", help="캡처할 변형: all | core")
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    srv = None
    base = args.base_url
    if not base:
        srv, base = start_server(ROOT)

    all_ok = True
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(env=build_env(), args=["--no-sandbox"])
            date = datetime.now(timezone(timedelta(hours=9))).strftime("%Y-%m-%d")  # KST 기준(동봉 KHOA 데이터와 같은 날짜)

            # 1) 자동 모드 (Open-Meteo 실시간) — 한림항 오늘, 수동 프리셋이 아닌 실제 예보
            auto_url = f"{base}/?port=hallim&date={date}"
            ok, _ = check_page(browser, auto_url, 390, 844, out / "mobile-390-auto.png", "dark", "auto-mobile")
            all_ok &= ok
            ok, _ = check_page(browser, auto_url, 1200, 800, out / "desktop-1200-auto.png", "dark", "auto-desktop")
            all_ok &= ok

            # 2) 수동 시뮬레이션 (검증① 프리셋과 동일: 서쪽 북서풍 밀물) — API 없이도 결정적
            manual_url = f"{base}/?port=hallim&date={date}&manual=1&wind=315&speed=5&tide=flood"
            ok, _ = check_page(browser, manual_url, 390, 844, out / "mobile-390-manual.png", "dark", "manual-mobile")
            all_ok &= ok
            ok, _ = check_page(browser, manual_url, 1200, 800, out / "desktop-1200-manual.png", "dark", "manual-desktop")
            all_ok &= ok

            # 3) 라이트 테마 + 검증② 프리셋 (서귀포 동풍 밀물 → 선미)
            light_url = f"{base}/?port=seogwipo&date={date}&manual=1&wind=90&speed=5&tide=flood"
            ok, _ = check_page(browser, light_url, 390, 844, out / "mobile-390-light-v2.png", "light", "v2-light-mobile")
            all_ok &= ok
            ok, _ = check_page(browser, light_url, 1200, 800, out / "desktop-1200-light-v2.png", "light", "v2-light-desktop")
            all_ok &= ok

            # 4) 검증③ 프리셋 (서귀포 동풍 썰물 → 선수 + 짝물 경고)
            v3_url = f"{base}/?port=seogwipo&date={date}&manual=1&wind=90&speed=5&tide=ebb"
            ok, _ = check_page(browser, v3_url, 390, 844, out / "mobile-390-v3-pair.png", "dark", "v3-mobile")
            all_ok &= ok

            if args.og:
                make_og(browser, base, args.og)

            # 5) 폴백 검증
            #   a) KHOA 동봉 + Open-Meteo 모두 차단 → Open-Meteo 폴백 배지 + 바람 없음 폴백
            #   b) KHOA 차단(Open-Meteo 해양 차단 없음) → Open-Meteo 실시간 폴백
            #   c) 해양 API 차단(KHOA 허용) → 오늘 데이터면 KHOA 우선 사용
            if srv:  # 로컬 서버일 때만(라이브는 외부 API 차단 라우트가 동일하게 동작)
                ok, st, sm = check_fallback(browser, base, date, out / "mobile-390-fallback-all.png", True, True,
                                            "fallback-all", block_khoa=True, expect_text="Open-Meteo 해류 폴백")
                all_ok &= ok
                ok, st, sm = check_fallback(browser, base, date, out / "mobile-390-fallback-khoa-blocked.png", False, False,
                                            "fallback-khoa-blocked", block_khoa=True, expect_text="Open-Meteo 해류 폴백")
                all_ok &= ok
                ok, st, sm = check_fallback(browser, base, date, out / "mobile-390-khoa-priority.png", False, True,
                                            "khoa-priority-marine-blocked", block_khoa=False, expect_text="KHOA 실시간 조류예보")
                all_ok &= ok

            browser.close()
    finally:
        if srv:
            srv.shutdown()

    print("RESULT:", "ALL PASS" if all_ok else "SOME FAILED")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
