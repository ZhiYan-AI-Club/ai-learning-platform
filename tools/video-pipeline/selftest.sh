#!/usr/bin/env bash
# 流水线自检：不碰任何真实产品、不花 AI 额度 —— 录一个本地静态页，然后 转 → 剪 → 验 全跑一遍。
# 用法：bash tools/video-pipeline/selftest.sh
# 退出码非 0 = 流水线某一段坏了（改脚本后先跑这个，别直接拿去录真项目）
set -uo pipefail
cd "$(dirname "$0")/../.."                     # 仓库根
HERE=tools/video-pipeline
OUT=.runtime/vp-selftest
PASS=0; FAIL=0
ok()  { echo "  ✅ $1"; PASS=$((PASS+1)); }
bad() { echo "  ❌ $1"; FAIL=$((FAIL+1)); }
size_of() { stat -f%z "$1" 2>/dev/null || stat -c%s "$1" 2>/dev/null || echo 0; }

rm -rf "$OUT"; mkdir -p "$OUT"
ABS=$(cd "$HERE/selftest" && pwd)

echo "=== ⓪ 生成配置（file:// 打开自检页，不用起服务器）==="
cat > "$OUT/demo.config.mjs" <<JS
export default {
  base: "file://$ABS",
  name: "demo",
  outDir: "$OUT",
  viewport: { width: 1280, height: 800 },
  adapter: "$ABS/adapter.mjs",
};
JS
# spec 里的 OUTDIR/ 换成这次的实际输出目录（写到 $OUT，不动包里的模板）
python3 - "$HERE/selftest/edit-spec.json" "$OUT/edit-spec.json" "$OUT" <<'PY'
import sys
src, dst, out = sys.argv[1], sys.argv[2], sys.argv[3]
open(dst, "w").write(open(src).read().replace("OUTDIR/", out + "/"))
PY
echo "  配置 + spec 就绪"

echo "=== ① 录（通用录制器 + 假光标/字幕/标题卡）==="
if node "$HERE/record.mjs" --config "$OUT/demo.config.mjs" > "$OUT/record.log" 2>&1; then
  grep -q "标记 aiStart" "$OUT/record.log" && ok "标记打上了（$(grep -o '标记 aiStart @ [0-9.]*s' "$OUT/record.log")）" || bad "没有 aiStart 标记"
  SZ=$(size_of "$OUT/demo.webm")
  [ "$SZ" -gt 50000 ] && ok "录像有内容（$((SZ / 1024)) KB）" || bad "录像太小/空（${SZ} 字节）—— 十有八九是 ctx.close() 之前就去取录像了"
else
  bad "录制失败"; tail -5 "$OUT/record.log" | sed 's/^/     /'
fi

echo "=== ② 转（webm → mp4，按标记把等待段提速）==="
if bash "$HERE/to-mp4.sh" "$OUT/demo.webm" "$OUT/demo.mp4" "$OUT/marks.json" > "$OUT/tomp4.log" 2>&1; then
  grep -qE "加速段 [0-9.]+s → [0-9.]+s" "$OUT/tomp4.log" && ok "$(grep -oE '加速段 [0-9.]+s → [0-9.]+s（[0-9]+×）' "$OUT/tomp4.log")" || bad "没走提速分支（标记没读到？）"
  [ -s "$OUT/demo.mp4" ] && ok "mp4 出来了" || bad "mp4 是空的"
else
  bad "转码失败"; tail -5 "$OUT/tomp4.log" | sed 's/^/     /'
fi

echo "=== ③ 剪（spec 驱动：裁剪 + 段内文字 + 提速 + 转场 + 水印）==="
if node "$HERE/edit.mjs" "$OUT/edit-spec.json" --stage=all > "$OUT/edit.log" 2>&1; then
  [ -s "$OUT/cut.mp4" ] && ok "成片出来了（$(grep -oE '成片时长 [0-9.]+s' "$OUT/edit.log" | head -1)）" || bad "成片是空的"
else
  bad "剪辑失败"; tail -8 "$OUT/edit.log" | sed 's/^/     /'
fi

echo "=== ④ 验（硬指标 + 抽帧）==="
if node "$HERE/verify.mjs" "$OUT/cut.mp4" "$OUT/check" > "$OUT/verify.log" 2>&1; then
  ok "$(grep -E '视频' "$OUT/verify.log" | sed 's/^ *//' | cut -c1-52)"
  NF=$(ls "$OUT/check"/*.png 2>/dev/null | wc -l | tr -d ' ')
  [ "$NF" -ge 3 ] && ok "抽了 $NF 帧（$OUT/check/）" || bad "抽帧失败"
else
  bad "自检不通过"; tail -6 "$OUT/verify.log" | sed 's/^/     /'
fi

echo
if [ "$FAIL" = 0 ]; then echo "✅ 流水线自检全过（产物在 $OUT/，可以 open 看两眼）"; else echo "❌ 有 $FAIL 项没过"; fi
exit $FAIL
