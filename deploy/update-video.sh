#!/usr/bin/env bash
# 在服务器上执行：把传上来的演示视频/演示页装到正式目录
# 用法：scp .runtime/video/成片.mp4 ubuntu@<host>:/tmp/demo-upload.mp4
#       scp web/demo.html        ubuntu@<host>:/tmp/demo-upload.html
#       scp deploy/update-video.sh ubuntu@<host>:/tmp/ && ssh ubuntu@<host> 'sudo bash /tmp/update-video.sh'
#
# 注意：只装 /opt/ai-platform（真正对外服务的目录）。
#       /opt/ai-platform-src 是 2026-09-19 的一次快照，不是当前仓库的镜像，别往里写，
#       否则会让人误以为它是"源码真身"。
set -euo pipefail
APP=/opt/ai-platform

if [ -f /tmp/demo-upload.mp4 ]; then
  install -m 644 -o root -g root /tmp/demo-upload.mp4 "$APP/web/preview/demo.mp4"
  echo "视频已更新：$(du -h "$APP/web/preview/demo.mp4" | cut -f1)  md5=$(md5sum "$APP/web/preview/demo.mp4" | cut -d' ' -f1)"
else
  echo "跳过视频（/tmp/demo-upload.mp4 不存在）"
fi

if [ -f /tmp/demo-upload.html ]; then
  install -m 644 -o root -g root /tmp/demo-upload.html "$APP/web/demo.html"
  echo "演示页已更新"
else
  echo "跳过演示页（/tmp/demo-upload.html 不存在）"
fi

chmod -R a+rX "$APP/web"
ls -la "$APP/web/preview/demo.mp4" "$APP/web/demo.html"
