#!/usr/bin/env bash
# webm → mp4，并把「等 AI」那一段按 SPEED 倍速压缩
set -euo pipefail
FF="$HOME/.local/bin/ffmpeg"
IN="${1:-.runtime/video/demo.webm}"
OUT="${2:-.runtime/video/demo.mp4}"
SPEED="${SPEED:-10}"
MK=".runtime/video/marks.json"

[ -f "$IN" ] || { echo "找不到 $IN"; exit 1; }
read -r DUR AI_A AI_B < <(python3 - "$IN" "$MK" "$SPEED" <<'PY'
import json, os, re, subprocess, sys
src, mk, speed = sys.argv[1], sys.argv[2], float(sys.argv[3])
out = subprocess.run([os.path.expanduser("~/.local/bin/ffmpeg"), "-i", src], capture_output=True, text=True).stderr
m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", out)
if not m:
    print("0 0 0"); sys.exit()
dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
try:
    j = json.load(open(mk))
    a = float(j.get("aiStart") or 0); b = float(j.get("aiEnd") or 0); el = float(j.get("elapsed") or 0)
except Exception:
    a = b = el = 0
scale = (dur / el) if (el and dur) else 1.0          # 录像时长/挂钟时长，校正起录偏移
a, b = a * scale, b * scale
if b <= a or b > dur:
    a, b = 0, 0
else:
    a = max(a - 1.2, 0); b = min(b + 0.4, dur)       # 前后各留一点，避免切在字中间
print(f"{dur:.3f} {a:.3f} {b:.3f}")
PY
)
echo "时长 ${DUR}s　加速段 ${AI_A}s → ${AI_B}s（${SPEED}×）"
if [ "${AI_B:-0}" = "0" ]; then
  "$FF" -y -i "$IN" -c:v libx264 -preset veryfast -crf 22 -pix_fmt yuv420p -movflags +faststart "$OUT"
else
  "$FF" -y -i "$IN" -filter_complex \
    "[0:v]trim=start=0:end=${AI_A},setpts=PTS-STARTPTS[v0];\
[0:v]trim=start=${AI_A}:end=${AI_B},setpts=(PTS-STARTPTS)/${SPEED},fps=25[v1];\
[0:v]trim=start=${AI_B},setpts=PTS-STARTPTS[v2];\
[v0][v1][v2]concat=n=3:v=1:a=0[out]" \
    -map "[out]" -c:v libx264 -preset veryfast -crf 22 -pix_fmt yuv420p -movflags +faststart "$OUT"
fi
"$FF" -i "$OUT" 2>&1 | grep -E "Duration|Stream #" | head -3
ls -lh "$OUT" | awk '{print "产物: "$9"  "$5}'
