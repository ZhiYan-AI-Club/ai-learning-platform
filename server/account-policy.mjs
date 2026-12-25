import fs from "node:fs";
import path from "node:path";

const FILE = "account-policies.json";
const MAX = 324;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,323}$/;

export function policyFile(root) { return path.join(root, "data", "platform", FILE); }

function list(value, field) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(field + " 必须是数组");
  const out = [];
  for (const item of value) {
    if (typeof item !== "string" || !item || item.length > MAX || !MODEL_ID.test(item) || item.includes("*") || out.includes(item)) throw new Error(field + " 含有不合法模型 ID");
    out.push(item);
  }
  return out;
}

function normalizePolicy(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("账号策略必须是对象");
  if (Object.keys(value).some(k => !["allowModels", "denyModels", "defaultModel", "quota"].includes(k))) throw Error("未知账号策略字段");
  const allowed = list(value.allowModels, "allowModels");
  const denied = list(value.denyModels, "denyModels");
  const out = {};
  if (allowed !== undefined) out.allowModels = allowed;
  if (denied !== undefined) out.denyModels = denied;
  if (value.defaultModel !== undefined) {
    if (typeof value.defaultModel !== "string" || !value.defaultModel || value.defaultModel.length > MAX || !MODEL_ID.test(value.defaultModel)) throw new Error("defaultModel 不合法");
    out.defaultModel = value.defaultModel;
  }
  if (value.quota !== undefined) {
    if (!value.quota || typeof value.quota !== "object" || Array.isArray(value.quota)) throw new Error("quota 必须是对象");
    const q = {};
    if (value.quota.bonusTokens !== undefined) { const n = Number(value.quota.bonusTokens); if (!Number.isFinite(n) || n < 0) throw new Error("quota.bonusTokens 不合法"); q.bonusTokens = n; }
    if (value.quota.unlimited !== undefined) { if (typeof value.quota.unlimited !== "boolean") throw new Error("quota.unlimited 不合法"); q.unlimited = value.quota.unlimited; }
    out.quota = q;
  }
  return out;
}

export function normalizePolicies(input, users = [], modelIds) {
  if (!input || typeof input !== "object" || Array.isArray(input) || input.version !== 1 || !input.accounts || typeof input.accounts !== "object" || Array.isArray(input.accounts)) throw new Error("策略文件必须是 {version:1,accounts}");
  const knownUsers = new Set(users.map((u) => typeof u === "string" ? u : u.username));
  const knownModels = new Set(modelIds);
  const out = { version: 1, accounts: {} };
  for (const [username, value] of Object.entries(input.accounts)) {
    if (knownUsers.size && !knownUsers.has(username)) throw new Error("没有这个账号：" + username);
    const p = normalizePolicy(value);
    for (const id of [...(p.allowModels || []), ...(p.denyModels || [])]) {
      if (modelIds && !knownModels.has(id)) throw new Error("未知模型 ID：" + id);
    }
    if (modelIds && p.defaultModel && !knownModels.has(p.defaultModel)) throw new Error("未知 defaultModel：" + p.defaultModel);
    if (p.defaultModel && p.denyModels?.includes(p.defaultModel)) throw new Error("defaultModel 被 denyModels 拒绝");
    if (p.defaultModel && p.allowModels && !p.allowModels.includes(p.defaultModel)) throw new Error("defaultModel 不在 allowModels 中");
    if (username === "__proto__") throw Error("无效账号");
    out.accounts[username] = p;
  }
  return out;
}

export function loadPolicies(root) {
  try {
    const value = JSON.parse(fs.readFileSync(policyFile(root), "utf8"));
    return normalizePolicies(value);
  } catch (e) {
    if (e?.code !== "ENOENT") throw Error("模型策略读取失败，请管理员检查配置");
    return { version: 1, accounts: {} };
  }
}

export function savePolicies(root, value, users = [], modelIds) {
  const policies = normalizePolicies(value, users, modelIds);
  const file = policyFile(root); fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(policies, null, 2) + "\n", "utf8"); fs.renameSync(tmp, file); return policies;
}

export function policyFor(root, username) {
  const { accounts } = loadPolicies(root);
  return Object.hasOwn(accounts, username) ? accounts[username] : null;
}

export function isModelAllowed(root, username, modelId) {
  return permits(policyFor(root, username), modelId);
}

export function permits(policy, modelId) {
  if (!policy) return true;
  if (policy.denyModels?.includes(modelId)) return false;
  if (policy.allowModels !== undefined && !policy.allowModels.includes(modelId)) return false;
  return true;
}

export function defaultModelFor(root, username, fallback = "pool") {
  const policy = policyFor(root, username);
  return policy?.defaultModel && permits(policy, policy.defaultModel) ? policy.defaultModel : fallback;
}

export function publicPolicies(root) { return loadPolicies(root); }
