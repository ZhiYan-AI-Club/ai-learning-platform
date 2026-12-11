import fs from 'node:fs/promises';
import path from 'node:path';

// 异步逐目录遍历，既不截断，也不因深目录消耗 JS 调用栈。
// 隐藏项及软链接与工作区打包保持同一边界，避免越界或循环。
export async function listWorkspaceFiles(roots) {
  const files = [];
  for (const root of roots) {
    const pending = [''];
    while (pending.length) {
      const prefix = pending.pop();
      let dir;
      try { dir = await fs.opendir(path.join(root.dir, prefix)); }
      catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue; throw error; }
      for await (const entry of dir) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const name = prefix ? prefix + '/' + entry.name : entry.name;
        let stat;
        try { stat = await fs.lstat(path.join(root.dir, name)); }
        catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        if (!stat.isFile() && !stat.isDirectory()) continue;
        const directory = stat.isDirectory();
        files.push({ name: name + (directory ? '/' : ''), dir: directory, size: directory ? 0 : stat.size, mtime: stat.mtimeMs, ws: root.id, wsTitle: root.title });
        if (directory) pending.push(name);
      }
    }
  }
  return files.sort((a, b) => Number(b.dir) - Number(a.dir) || b.mtime - a.mtime || a.name.localeCompare(b.name, 'zh'));
}
