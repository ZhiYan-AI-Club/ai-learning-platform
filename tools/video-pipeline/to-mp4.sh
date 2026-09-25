#!/usr/bin/env bash
# webm → mp4，并把「等 AI / 等加载」那一段按 SPEED 倍速压掉。
#
# 用法：bash tools/video-pipeline/to-mp4.sh <in.webm> <out.mp4> [marks.json] [起标记名] [止标记名]
#   marks.json 由 record.mjs 写出：{ elapsed, marks:{ 名字: 秒 } }
#   默认标记名 aiStart / aiEnd；项目里叫别的名字就传进来。
# 环境：SPEED=10（倍速） FF=~/.local/bin/ffmpeg（完整版 ffmpeg，别用 Playwright 自带那个）
set -euo pipefail
FF="${FF:-$HOME/.local/bin/ffmpeg}"
IN="${1:?用法: to-mp4.sh <in.webm> <out.mp4> [marks.json] [起标记] [止标记]}"
OUT="${2:?缺输出路径}"
MK="${3:-$(dirname "$IN")/marks.json}"
MA="${4:-aiStart}"
MB="${5:-aiEnd}"
SPEED="${SPEED:-10}"

[ -f "$IN" ] || { echo "找不到 $IN"; exit 1; }
[ -x "$FF" ] || { echo "找不到完整版 ffmpeg：$FF
装法：python3 -m venv /tmp/ffvenv && /tmp/ffvenv/bin/pip install imageio-ffmpeg
     然后把 imageio_ffmpeg.get_ffmpeg_exe() 指到 ~/.local/bin/ffmpeg"; exit 1; }

read -r DUR A B < <(python3 - "$IN" "$MK" "$SPEED" "$MA" "$MB" "$FF" <<'PY'
import json, os, re, subprocess, sys
src, mk, speed, ma, mb, ff = sys.argv[1], sys.argv[2], float(sys.argv[3]), sys.argv[4], sys.argv[5], sys.argv[6]
out = subprocess.run([ff, "-i", src], capture_output=True, text=True).stderr
m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", out)
if not m:
    print("0 0 0"); sys.exit()
dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
try:
    j = json.load(open(mk))
    marks = j.get("marks") or {}
    a = float(marks.get(ma, j.get(ma)) or 0)
    b = float(marks.get(mb, j.get(mb)) or 0)
    el = float(j.get("elapsed") or 0)
except Exception:
    a = b = el = 0
# 录像时长 ≠ 挂钟时长（起录有偏移），按比例校正一次
scale = (dur / el) if (el and dur) else 1.0
a, b = a * scale, b * scale
if b <= a or b > dur:
    a, b = 0, 0
else:
    a = max(a - 1.2, 0); b = min(b + 0.4, dur)   # 前后各留一点，别切在字中间
print(f"{dur:.3f} {a:.3f} {b:.3f}")
PY
)

echo "时长 ${DUR}s　加速段 ${A}s → ${B}s（${SPEED}×）"
if [ "${B:-0}" = "0" ]; then
  "$FF" -y -i "$IN" -c:v libx264 -preset veryfast -crf 22 -pix_fmt yuv420p -movflags +faststart "$OUT"
else
  # yuv420p 必须加：不然 QuickTime / 微信不认
  "$FF" -y -i "$IN" -filter_complex \
    "[0:v]trim=start=0:end=${A},setpts=PTS-STARTPTS[v0];\
[0:v]trim=start=${A}:end=${B},setpts=(PTS-STARTPTS)/${SPEED},fps=25[v1];\
[0:v]trim=start=${B},setpts=PTS-STARTPTS[v2];\
[v0][v1][v2]concat=n=3:v=1:a=0[out]" \
    -map "[out]" -c:v libx264 -preset veryfast -crf 22 -pix_fmt yuv420p -movflags +faststart "$OUT"
fi
"$FF" -i "$OUT" 2>&1 | grep -E "Duration|Stream #" | head -3 || true
ls -lh "$OUT" | awk '{print "产物: "$9"  "$5}'
