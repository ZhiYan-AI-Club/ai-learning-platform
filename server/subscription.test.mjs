import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { config, save, dispatch, plan, report, budgets, subscriptionApi, start, discoverModels } from "./subscription.mjs";
import { startLlmGateway } from "./llm-gateway.mjs";
import { once } from "node:events";
const users = ["verify", "verify-2"];
const req = { user: users[0], model: "orbit:m", input: 60, output: 40 };
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-"));
  t.after(() => {
    if (path.dirname(root) === os.tmpdir() && path.basename(root).startsWith("orbit-"))
      fs.rmSync(root, { recursive: true });
  });
  const cfg = config(root);
  assert.ok(cfg.channels.every((c) => !c.enabled));
  cfg.channels[1].base = "https://example.com/v1";
  for (const c of cfg.channels.slice(0, 2)) {
    c.enabled = true;
    for (const model of ["orbit:m", "orbit:m2"])
      cfg.maps.push({ model, channel: c.id, allowUsers: users, upstream: "up-" + model, input: 1, output: 1, cache: 0.5 });
  }
  cfg.limits = [
    { user: "*", model: "orbit:m", tokens: 100, usd: null, period: "day" },
    { user: "*", model: "*", tokens: null, usd: 0.0002, period: "month" },
  ];
  return {
    root,
    cfg,
    env: { POOL_GOAT_KEY: "fake", POOL_RELAY_KEY: "fake", POOL_RELAY_BASE: cfg.channels[1].base },
  };
}
const good = () => Response.json({ usage: { prompt_tokens: 60, completion_tokens: 40 }, choices: [] });
test("配置冲突、重复、未登录角色写入及非法规则", async (t) => {
  const { root, cfg } = fixture(t);
  save(root, cfg, users, "verify");
  assert.throws(() => save(root, cfg, users, "verify"), /刷新/);
  cfg.limits.push(cfg.limits[0]);
  assert.throws(() => save(root, cfg, users, "verify"), /重复/);
  const status = await subscriptionApi(
    root,
    { method: "POST" },
    { setHeader() {} },
    {},
    { role: "student" },
    { json: (_, s) => s },
  );
  assert.equal(status, 403);
});
test("并发预占、模型隔离、金额触顶、成员隔离、故障切换", async (t) => {
  const { root, cfg, env } = fixture(t);
  save(root, cfg, users, "verify");
  const urls = [];
  const run = (r = req) =>
    dispatch(
      root,
      r,
      { messages: [] },
      {
        env,
        send: async (url) => {
          urls.push(url);
          return urls.length === 1 ? new Response(null, { status: 503 }) : good();
        },
      },
    );
  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 429);
  assert.equal(urls.length, 2);
  assert.match(urls[1], /example.com/);
  assert.equal((await run()).status, 429);
  assert.equal((await run({ ...req, model: "orbit:m2" })).status, 200);
  assert.equal((await run({ ...req, model: "orbit:m2" })).status, 429);
  assert.equal((await run({ ...req, user: users[1] })).status, 200);
  const view = report(root, { username: users[1] }, 7, users);
  assert.equal(view.rows.length, 1);
  assert.equal(view.config, undefined);
  assert.equal(view.rows[0].channel, undefined);
  assert.equal(view.budgets[0].used, 100);
});
test("超时保守预占、不记录正文、地址绑定", async (t) => {
  const { root, cfg, env } = fixture(t);
  cfg.channels[0].enabled = false;
  save(root, cfg, users, "verify");
  let calls = 0;
  const send = async () => {
    calls++;
    throw Error("timeout");
  };
  const run = () => dispatch(root, req, { messages: [{ content: "private-text" }] }, { env, send });
  env.POOL_RELAY_BASE = "";
  assert.equal((await run()).status, 503);
  assert.equal(calls, 0);
  env.POOL_RELAY_BASE = cfg.channels[1].base;
  assert.equal((await run()).status, 502);
  assert.equal((await run()).status, 429);
  assert.doesNotMatch(
    fs.readFileSync(path.join(root, "data/subscriptions/events.jsonl"), "utf8"),
    /private-text|fake/,
  );
});
test("北京时间跨周、月、滚动窗口与个人规则", (t) => {
  const { cfg } = fixture(t);
  const now = Date.parse("2026-06-01T00:00:00+08:00");
  for (const p of ["week", "day", "month"]) assert.equal(start(now, p), now);
  cfg.limits.push({ ...cfg.limits[0], user: req.user, tokens: 0 });
  assert.equal(plan(cfg, [], req).status, 429);
  cfg.limits = [{ ...cfg.limits[0], period: "5h" }];
  assert.equal(
    budgets(cfg, req.user, [{ ...req, at: now - 18000001, tokens: 60, units: 1 }], now)[0].used,
    0,
  );
});
test("SSE 跨分片解析，按真实输入、缓存与输出结算", async (t) => {
  const { root, cfg, env } = fixture(t);
  save(root, cfg, users, "verify");
  const chunks = [];
  const send = async () =>
    new Response(
      new ReadableStream({
        start(c) {
          for (const x of [
            'data: {"choices":[]',
            ',"model":"up-m"}\r\n\r\ndata: {"usage":{"prompt_tokens":20,"prompt_tokens_details":{"cached_tokens":10},"completion_tokens":10}}\n\ndata: [DONE]\n\n',
          ])
            c.enqueue(new TextEncoder().encode(x));
          c.close();
        },
      }),
    );
  const r = await dispatch(
    root,
    req,
    { stream: true, messages: [] },
    { env, send, onChunk: (x) => chunks.push(x) },
  );
  assert.equal(r.status, 200);
  assert.equal(chunks[0].model, "orbit:m");
  const v = report(root, { role: "admin" }, 7, users);
  assert.equal(v.rows[0].tokens, 30);
  assert.equal(v.rows[0].usd, 0.000025);
});
test("历史代付按调用者归属，仅返回本人记录，不泄漏渠道与正文", (t) => {
  const { root } = fixture(t);
  const at = Date.parse("2026-12-11T10:00:00+08:00");
  const dir = path.join(root, "data/usage/__platform__");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "2026-12-11.jsonl"),
    users
      .map((caller) =>
        JSON.stringify({
          at,
          caller,
          model: "demo",
          channel: "internal",
          status: 200,
          hit: 12,
          miss: 8,
          out: 4,
          body: "private-text",
        }),
      )
      .join("\n"),
  );
  const view = report(root, { username: users[0] }, 7, users, at + 1);
  assert.equal(view.rows.length, 1);
  assert.equal(view.rows[0].tokens, 24);
  assert.equal(view.rows[0].usd, null);
  assert.doesNotMatch(JSON.stringify(view), /private-text|internal|verify-2/);
  assert.equal(report(root, { role: "admin" }, 7, users, at + 10 * 86400000).rows.length, 0);
});
test("管理员预配置与试算不产生账单，普通用户不能修改配置", async (t) => {
  const { root, cfg } = fixture(t);
  const call = (data, q = "", role = "admin") =>
    subscriptionApi(
      root,
      { method: "POST", headers: { "content-type": "application/json" } },
      { setHeader() {} },
      new URL("https://example.com/api/subscriptions?" + q),
      { role, username: users[0] },
      {
        json: (_, status, body) => ({ status, body }),
        readBody: async () => JSON.stringify(data),
        users: () => users,
      },
    );
  assert.equal((await call(cfg, "", "student")).status, 403);
  assert.equal((await call(cfg)).body.revision, 1);
  assert.equal((await call({ config: cfg, ...req }, "simulate")).body.status, 200);
  assert.equal((await call({ config: cfg, ...req, input: 120 }, "simulate")).body.status, 429);
  assert.equal(report(root, { role: "admin" }, 7, users).rows.length, 0);
});

test("目录发现仅访问绑定源；重复、非法模型 ID 不被登记", async (t) => {
  const { cfg, env } = fixture(t);
  env.POOL_RELAY_BASE = "https://another.example.com/v1";
  const upstreams = await discoverModels(cfg, env, async (url, options) => {
    assert.equal(url, cfg.channels[0].base + "/models");
    assert.equal(options.redirect, "error");
    return Response.json({ data: [{ id: "real/model" }, { id: "real/model" }, { id: "not a model" }, { id: "~vendor/model" }] });
  });
  assert.deepEqual(upstreams.slice(0, 2).map((x) => [x.status, x.models]), [[200, ["real/model", "~vendor/model"]], ["not-configured", []]]);
});

test("实际 HTTP 网关按调用账号列出并执行业务授权，拒绝不走旧池", async (t) => {
  const { root, cfg, env } = fixture(t);
  for (const m of cfg.maps) m.allowUsers = [users[0]];
  for (const m of cfg.maps.filter((x) => x.model === "orbit:m2")) m.input = null;
  cfg.limits = [{ user: "*", model: "*", period: "day", tokens: 10000, usd: 1 }];
  save(root, cfg, users, users[0]);
  let calls = 0;
  const server = startLlmGateway({ root, port: 0, log: () => {}, auth: (r) => ({ user: r.headers.authorization, via: "key", billTo: "platform" }),
    orbitOptions: { env, send: async () => { calls++; return good(); } } });
  t.after(() => server.close());
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  const headers = (user) => ({ authorization: user, "x-pool-bill-to": "platform", "content-type": "application/json" });
  const listed = async (user) => (await (await fetch(base + "/models", { headers: headers(user) })).json()).data.filter((m) => m.owned_by === "orbit").map((m) => m.id);
  const post = (user, model) => fetch(base + "/chat/completions", { method: "POST", headers: headers(user), body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 40 }) });
  assert.deepEqual(await listed(users[1]), []);
  assert.deepEqual(await listed(users[0]), ["orbit:m"]);
  assert.equal((await post(users[1], "orbit:m")).status, 403);
  assert.equal((await post(users[0], "orbit:m2")).status, 503);
  assert.equal((await post(users[0], "orbit:absent")).status, 403);
  assert.equal(calls, 0);
  const ok = await post(users[0], "orbit:m");
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).model, "orbit:m");
  assert.equal(calls, 1);
  assert.equal(report(root, { role: "admin" }, 7, users).rows[0].user, users[0]);
});
