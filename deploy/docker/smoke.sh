#!/bin/bash
# P2 冒烟：用"临时实例目录 + 临时端口"起一个容器，验证硬隔离到底成不成立。
# 跑法（在服务器上）：bash /opt/ai-platform/deploy/docker/smoke.sh
# 不碰线上：不读 /opt/ai-platform/data 里的任何实例，端口用 3199。
#
# 端口约定：容器内 dsh 听 127.0.0.1:3081，入口脚本起转发层听 0.0.0.0:3080，
# 宿主把 127.0.0.1:3199 发布到容器 3080。见 deploy/docker/forward.mjs。
set -u
IMG=platform-dsh:0.1.5-rc.2
BASE=/root/smoke
PORT=3199
NAME=smoke-dsh
NET=platform-smoke
PASS=0; FAIL=0
ok(){ echo "  ✅ $1"; PASS=$((PASS+1)); }
bad(){ echo "  ❌ $1"; FAIL=$((FAIL+1)); }
chk(){ [ "$1" = "$2" ] && ok "$3（$1）" || bad "$3：期望 [$2] 实得 [$1]"; }
INSIDE(){ docker exec "$NAME" bash -lc "$1" 2>&1; }

finish(){
  echo
  echo "────────────────────────────────"
  echo "$PASS 通过 / $FAIL 失败"
  echo "（清理：docker rm -f $NAME; docker network rm $NET; rm -rf ${BASE}）"
  exit $([ "$FAIL" = 0 ] && echo 0 || echo 1)
}

echo "① 准备临时实例目录（属主与线上实例一致）"
rm -rf "$BASE"; mkdir -p "$BASE/dsh-home" "$BASE/workspace"
cat > "$BASE/skin.patch.yml" <<'YML'
- insert:
    - id: platform-skin
      name: 'file:///opt/ai-platform/packages/platform-skin/plugins/skin.mjs'
    - id: platform-ui
      name: 'file:///opt/ai-platform/packages/platform-ui/lib/index.js'
YML
chown -R 999:988 "$BASE"
echo "  就绪：$(ls -ld $BASE/dsh-home | awk '{print $3":"$4}')"

echo "② 一人一网桥"
docker rm -f "$NAME" >/dev/null 2>&1   # 先清旧容器：不然网桥被它占着，rm 会失败
docker network rm "$NET" >/dev/null 2>&1
docker network create "$NET" >/dev/null && ok "网桥 $NET 建好"

echo "③ 起容器（资源上限 + 只发布到宿主 127.0.0.1）"
docker rm -f "$NAME" >/dev/null 2>&1
docker run -d --name "$NAME" --network "$NET" \
  --memory 768m --cpus 1 --pids-limit 512 \
  --cap-drop ALL --security-opt no-new-privileges \
  -p 127.0.0.1:$PORT:3080 \
  -v "$BASE/dsh-home":/home/student/.dsh \
  -v "$BASE/workspace":/work \
  -v "$BASE/skin.patch.yml":/home/student/skin.patch.yml:ro \
  -v /usr/lib/node_modules/@deepseek-ai/dsh:/usr/local/lib/node_modules/@deepseek-ai/dsh:ro \
  "$IMG" --profile smoke --from-default-profile web \
  --patch /home/student/skin.patch.yml --host 127.0.0.1 --no-open --port 3081 \
  --trusted-host "127.0.0.1:$PORT" >/dev/null && ok "容器已启动"

echo "④ 等 dsh 起来（最多 150 秒）"
TOKEN=""
for i in $(seq 1 75); do
  TOKEN=$(docker logs "$NAME" 2>&1 | grep -o 'token=[A-Za-z0-9_-]*' | head -1 | cut -d= -f2)
  [ -n "$TOKEN" ] && break
  if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
    bad "容器退出了（退出码 $(docker inspect -f '{{.State.ExitCode}}' "$NAME" 2>/dev/null)）"
    echo "      —— 日志尾部 ——"; docker logs "$NAME" 2>&1 | tail -12 | sed 's/^/      /'
    finish
  fi
  sleep 2
done
if [ -n "$TOKEN" ]; then ok "dsh 起来了，token 长度 ${#TOKEN}"; else
  bad "150 秒没等到 token"
  docker logs "$NAME" 2>&1 | tail -12 | sed 's/^/      /'
  finish
fi
if docker logs "$NAME" 2>&1 | grep -q "\[forward\]"; then ok "容器内转发层已起"; else bad "转发层没起来（宿主会连不上）"; fi

echo "⑤ 宿主演 nginx 的角色：能打开吗"
chk "$(curl -s -o /dev/null -w '%{http_code}' -m 10 "http://127.0.0.1:$PORT/")" "401" "不带 token 打不开（dsh 自己的门槛，401）"
CJ=$(mktemp)
chk "$(curl -sL -c "$CJ" -b "$CJ" -o /dev/null -w '%{http_code}' -m 15 "http://127.0.0.1:$PORT/?token=$TOKEN")" "200" "带 token 能打开（token 换 cookie 后再打开，200）"
chk "$(curl -s -b "$CJ" -o /dev/null -w '%{http_code}' -m 10 "http://127.0.0.1:$PORT/")" "200" "换到 cookie 后不带 token 也能开"
rm -f "$CJ"

echo "⑥ 硬隔离：容器里看不见平台、看不见别人"
chk "$(INSIDE 'ls /opt/ai-platform | tr "\n" " "')" "packages " "镜像里只有 packages（没有 server/data）"
chk "$(INSIDE 'ls /opt/ai-platform/data 2>&1 | head -1 | grep -c "No such file"')" "1" "看不见平台数据目录 data/"
chk "$(INSIDE 'test -e /opt/ai-platform/data/instances/again && echo 看得见 || echo 看不见')" "看不见" "看不见别的账号的实例目录"
chk "$(INSIDE 'ls /work | tr "\n" " "')" "" "工作区只有自己的东西"
chk "$(INSIDE 'curl -s -m 3 -o /dev/null http://127.0.0.1:9000/api/status && echo 通 || echo 不通')" "不通" "进不去平台内部接口 127.0.0.1:9000"
chk "$(INSIDE 'test -S /var/run/docker.sock && echo 有 || echo 没有')" "没有" "看不见宿主 docker socket"
chk "$(INSIDE 'id -u')" "999" "容器内非 root（uid 对齐 aiplatform）"
# 注意 [a] 写法：否则 grep 会匹配到自己的命令行（这个坑刚在 pkill 上踩过一次）
chk "$(INSIDE 'ps -e -o args= | grep -c "[a]i-platform/server/app.mjs"')" "0" "看不到宿主上的平台进程（软隔离下看得见）"
chk "$(INSIDE 'ps -e -o args= | grep -c "[p]rofile again"')" "0" "看不到别人的 dsh 进程"
chk "$(INSIDE 'ps -e -o args= | grep -c "[b]in.js"')" "1" "只看得到自己那一个 dsh 进程"

echo "⑦ 资源上限"
# 容器里的 free 读到的是宿主内存（/proc/meminfo 是全机的）；真正的上限在 cgroup v2
MEMMAX=$(INSIDE 'cat /sys/fs/cgroup/memory.max 2>/dev/null')
chk "$MEMMAX" "805306368" "cgroup 内存上限 = 768MiB（memory.max）"
chk "$(docker inspect -f '{{.HostConfig.Memory}}' "$NAME")" "805306368" "容器配置里的内存上限也是 768MiB"
NANOCPUS=$(docker inspect -f '{{.HostConfig.NanoCpus}}' "$NAME")
chk "$NANOCPUS" "1000000000" "CPU 配额写进容器配置（=1 核；nproc 仍显示宿主核数，这是 docker 的正常行为）"
chk "$(docker inspect -f '{{.HostConfig.PidsLimit}}' "$NAME")" "512" "进程数上限写进容器配置"

echo "⑧ 双向写文件（属主对齐，平台与容器改得动同一份）"
INSIDE 'echo hello > /work/from-container.txt'
chk "$(stat -c '%u:%g' "$BASE/workspace/from-container.txt" 2>/dev/null)" "999:988" "容器写的文件属主 = aiplatform"
echo host > "$BASE/workspace/from-host.txt" && chown 999:988 "$BASE/workspace/from-host.txt"   # 平台自己就是 aiplatform，不能用 root 模拟
chk "$(INSIDE 'echo more >> /work/from-host.txt && echo 能 || echo 不能')" "能" "平台写的文件，容器里改得动"

finish
