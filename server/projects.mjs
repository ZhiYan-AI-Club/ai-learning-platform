// 把工作区里的一堆文件，归成"项目"。
//
// 为什么要归：同学让 AI 做一个东西，往往会产出好几个文件（index.html + README + 图），
// 甚至一整个文件夹。如果按"一个文件 = 一件作品"列，列表很快就糊成一片，
// 看不出"我做成了几件事"。
//
// 规则（按顺序，够用就好，别搞复杂）：
//   1) 一个文件夹 = 一个项目（文件夹里的所有文件都算它的）
//   2) 根目录下"同名开头"的几个文件 = 一个项目：工作台预览-手机.png / -电脑.png → 项目「工作台预览」
//   3) 其余单个文件各自算一个项目（单文件作品）
//   4) 平台自己的种子文件（欢迎.md）不算项目
const SEED_FILES = new Set(["欢迎.md"]);

/** 文件名去掉扩展名 */
function stem(name) {
  return name.replace(/\.[^./]+$/, "");
}

/** 取"前缀"：用 - 或 _ 或空格切开后的第一段；切开后没变化就返回空 */
function prefixOf(stemName) {
  const m = stemName.match(/^([^-_\s]{2,})[-_\s]/);
  return m ? m[1] : "";
}

/**
 * @param files 来自 listFiles(dir)：[{ name, dir, size, mtime }]，name 是相对路径
 * @returns { projects: [{ name, kind, files, count, bytes, newest }] } —— 新的项目排前面
 */
export function groupProjects(files) {
  const map = new Map();
  for (const f of files || []) {
    if (f.dir) continue;                       // 文件夹本身不进列表（它的文件会进）
    if (!f.name || SEED_FILES.has(f.name)) continue;
    const parts = String(f.name).split("/");
    let key, kind;
    if (parts.length > 1) {                    // 1) 文件夹项目
      key = parts[0];
      kind = "folder";
    } else {
      const st = stem(parts[0]);
      const pre = prefixOf(st);
      if (pre) { key = pre; kind = "group"; }  // 2) 同名开头的一组
      else { key = st; kind = "single"; }      // 3) 单文件
    }
    if (!map.has(key)) map.set(key, { name: key, kind, files: [] });
    map.get(key).files.push({ name: f.name, size: f.size ?? 0, mtime: f.mtime ?? 0 });
  }
  // 只凑出一个文件的"组"（比如 neon-survivor.html 被切成 neon），名字还不如用文件名
  for (const p of map.values()) {
    if (p.kind === "group" && p.files.length === 1) {
      p.name = stem(p.files[0].name);
      p.kind = "single";
    }
  }
  const projects = [...map.values()].map((p) => {
    p.files.sort((a, b) => a.name.localeCompare(b.name, "zh"));
    p.count = p.files.length;
    p.bytes = p.files.reduce((s, x) => s + (x.size || 0), 0);
    p.newest = p.files.reduce((s, x) => Math.max(s, x.mtime || 0), 0);
    // 有 index.html 或 .html 的当"能打开的主文件"，UI 里默认点它
    const main = p.files.find((x) => /(^|\/)index\.html?$/i.test(x.name)) || p.files.find((x) => /\.html?$/i.test(x.name));
    p.main = main ? main.name : p.files[0]?.name ?? null;
    return p;
  });
  projects.sort((a, b) => (b.newest || 0) - (a.newest || 0) || a.name.localeCompare(b.name, "zh"));
  return { projects };
}
