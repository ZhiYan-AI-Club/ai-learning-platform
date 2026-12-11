import fs from 'node:fs';
import path from 'node:path';

// 每一级都拒绝软链接；目标必须不存在，避免移动时覆盖已有作品。
export function moveWorkspaceEntry(base, source, destination) {
  const resolve = rel => {
    const parts = String(rel || '').split('/');
    if (parts.some(p => !p || p.startsWith('.') || p.includes('\\'))) throw new Error('路径不合法');
    let full = base;
    for (const part of parts) {
      full = path.join(full, part);
      try { if (fs.lstatSync(full).isSymbolicLink()) throw new Error('不能移动软链接路径'); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    return full;
  };
  const from = resolve(source), to = resolve(destination);
  if (to === from || to.startsWith(from + path.sep)) throw new Error('不能移动到自身或自己的子文件夹');
  const stat = fs.lstatSync(from);
  if (!stat.isFile() && !stat.isDirectory()) throw new Error('不支持此文件类型');
  if (!fs.statSync(path.dirname(to)).isDirectory()) throw new Error('目标文件夹不存在');
  if (fs.existsSync(to)) throw new Error('目标位置已有同名文件，请先改名');
  fs.renameSync(from, to);
}
