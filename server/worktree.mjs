// Which linked git worktree a folder is in, read from git's own files (no git process).
import fs from 'node:fs';
import path from 'node:path';

const network = (p) => /^[\\/]{2}/.test(p); // a sync network lookup can block the event loop
const read = (p) => fs.readFileSync(p, 'utf8').trim();

// undefined: can't tell (the folder is gone or unreadable). null: not in a linked worktree.
export function linkedWorktree(cwd) {
  try {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || network(cwd) || !fs.existsSync(cwd)) return undefined;
    for (let root = path.resolve(cwd); ; root = path.dirname(root)) {
      const dotGit = path.join(root, '.git');
      const stat = fs.statSync(dotGit, { throwIfNoEntry: false });
      if (!stat) { if (path.dirname(root) === root) return null; continue; }
      if (!stat.isFile()) return null; // the main checkout
      const link = /^gitdir: (.+)$/m.exec(read(dotGit))?.[1].trim();
      const gitDir = link && path.resolve(root, link);
      // Submodules also have a .git file, but only a linked worktree has a commondir.
      if (!gitDir || network(gitDir) || !fs.existsSync(path.join(gitDir, 'commondir'))) return null;
      const head = read(path.join(gitDir, 'HEAD'));
      return { root, branch: /^ref: refs\/heads\/(.+)$/.exec(head)?.[1] || head.slice(0, 7) };
    }
  } catch { return undefined; }
}
