/**
 * 参考适配器 ②「步骤式」：文案写在 JSON，通用动词由这里实现，项目只需给 3~5 个钩子。
 *
 * config 里多两行：
 *   scenario: "./scenarios/xxx.json"
 *   hooks:    "./scenarios/xxx.hooks.mjs"   // export const login/goto/ask/…
 *
 * 好处：改文案不碰代码，一个项目可以攒一堆剧本。
 * 另一条路（流程写死在适配器里）见 adapters/ai-platform.example.mjs。
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const name = "steps";

export async function run(wf, cfg) {
  if (!cfg.scenario) throw new Error("步骤式适配器需要 config.scenario");
  const sc = JSON.parse(fs.readFileSync(path.resolve(cfg.scenario), "utf8"));
  const hooks = cfg.hooks
    ? await import(pathToFileURL(path.resolve(cfg.hooks)).href)
    : {};

  if (sc.titleCard) {
    await wf.card(sc.titleCard.title, sc.titleCard.sub);
    await wf.hold(sc.titleCard.ms || 2600);
    await wf.cardOff();
  }
  if (sc.base) await wf.page.goto(sc.base || wf.base, { waitUntil: "domcontentloaded" });

  const need = (n) => { if (typeof hooks[n] !== "function") throw new Error(`这个剧本用到 "${n}"，但 hooks 里没实现`); return hooks[n]; };

  const VERBS = {
    caption: (s) => wf.cap(s.text),
    clearCaption: () => wf.cap(""),
    hold: (s) => wf.hold(s.ms || 1500),
    shot: (s) => wf.shot(s.name || "shot"),
    login: (s) => need("login")(wf, s),
    goto: (s) => need("goto")(wf, s),
    /** 发一句会触发"写操作"的话：只打字回车，不等答复（答复要等确认之后才有） */
    askNoWait: async (s) => {
      await need("type")(wf, s.question);
      await wf.hold(600);
      await need("submit")(wf);
    },
    /** 等确认卡出现 → 演「取消」或「确认」 */
    confirmWrite: async (s) => {
      await need("confirm")(wf, s.action || "approve", s);
      await wf.hold(s.ms || 2500);
    },
    /** 等答复出现 */
    waitReply: async (s) => {
      if (typeof hooks.waitReply === "function") return hooks.waitReply(wf, s);
      await need("wait")(wf, { timeout: s.timeout || 90000, optional: s.optional });
    },
    /** 发一句话并等答复（读操作常用） */
    ask: async (s) => {
      await need("type")(wf, s.question);
      await need("submit")(wf);
      if (typeof hooks.waitReply === "function") await hooks.waitReply(wf, s);
      else await need("wait")(wf, { timeout: s.timeout || 90000, optional: s.optional });
      if (s.retryQuestion) wf.log("（失败时可换问法重试：" + s.retryQuestion + "）");
    },
  };

  for (const s of sc.steps || []) {
    const fn = VERBS[s.do];
    if (!fn) { wf.log("跳过不认识的步骤: " + s.do); continue; }
    wf.log("步骤 " + s.do);
    await fn(s);
  }
}
