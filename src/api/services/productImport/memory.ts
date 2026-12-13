import { readdir, readFile } from 'fs/promises';

const PAGE_BYTES = 4096;

/** Memória (RSS) deste processo somada à dos filhos dele, como o Chromium. Fora do Linux, só a dele. */
export async function processTreeBytes(): Promise<number> {
  const own = process.memoryUsage().rss;
  try {
    const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
    const stats = await Promise.all(
      pids.map((pid) => readFile(`/proc/${pid}/stat`, 'utf-8').catch(() => '')),
    );
    const children = new Map<number, { pid: number; bytes: number }[]>();
    stats.forEach((stat, index) => {
      // Depois do nome entre parênteses: estado, pai, ..., rss em páginas (22º campo)
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const parent = Number(fields[1]);
      const list = children.get(parent) ?? [];
      list.push({ pid: Number(pids[index]), bytes: (Number(fields[21]) || 0) * PAGE_BYTES });
      children.set(parent, list);
    });
    let total = own;
    const queue = [process.pid];
    for (let pid = queue.pop(); pid !== undefined; pid = queue.pop()) {
      for (const child of children.get(pid) ?? []) {
        total += child.bytes;
        queue.push(child.pid);
      }
    }
    return total;
  } catch {
    return own;
  }
}
