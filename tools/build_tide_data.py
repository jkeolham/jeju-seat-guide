#!/usr/bin/env python3
"""제주 9개 항구의 조석(만조·간조 시각) 데이터를 물때 웹앱 데이터에서 압축 추출한다.

입력: sea-fishing-calendar 저장소의 frontend/public/data/{port}/{YYYY-MM}.json
출력: data/tides-jeju.json

형식:
{
  "meta": {"years": [2026, 2027, 2028], "ports": [...], "source": "..."},
  "ports": {
    "hallim": {
      "2026-12-21": ["5물", 45, ["0214L", "0857H", "1519L", "2029H"]],
      ...
    }, ...
  }
}
  - [0] 물때 이름(예: "5물")
  - [1] 조류 세기 상대값(%, 게시용 참고)
  - [2] 조석 시각 배열 "HHMM" + "L"(간조) / "H"(만조)
"""
import json
import sys
from pathlib import Path

PORTS = ["hallim", "sinchang", "jeju", "aewol", "moseulpo", "sagye", "gangjeong", "seogwipo", "seongsan"]
YEARS = [2026, 2027, 2028]


def main(src_root: str, out_path: str) -> None:
    src = Path(src_root)
    out = {"meta": {"years": YEARS, "ports": PORTS,
                    "source": "jkeolham/sea-fishing-calendar generated tide data"},
           "ports": {}}
    missing = []
    for port in PORTS:
        port_data = {}
        for year in YEARS:
            for month in range(1, 13):
                f = src / port / f"{year}-{month:02d}.json"
                if not f.exists():
                    missing.append(str(f))
                    continue
                d = json.loads(f.read_text(encoding="utf-8"))
                for day in d.get("days", []):
                    tides = []
                    for t in day.get("tides", []):
                        hhmm = t.get("time", "").replace(":", "")
                        typ = "L" if t.get("type") == "low" else "H"
                        if len(hhmm) == 4:
                            tides.append(hhmm + typ)
                    port_data[day["date"]] = [day.get("tide_name", ""), day.get("current_pct", 0), tides]
        out["ports"][port] = port_data
    outp = Path(out_path)
    outp.parent.mkdir(parents=True, exist_ok=True)
    outp.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size = outp.stat().st_size
    print(f"wrote {outp} ({size/1024:.1f} KB), days={sum(len(v) for v in out['ports'].values())}")
    if missing:
        print(f"missing files: {len(missing)} (e.g. {missing[:3]})", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/workspace/repos/sea-fishing-calendar/frontend/public/data",
         sys.argv[2] if len(sys.argv) > 2 else "data/tides-jeju.json")
