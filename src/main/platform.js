// What differs between Linux and Windows when outside programs are run. Pure Node (no Electron).
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const WIN = process.platform === 'win32';

// Full path of a program on PATH, or null. On Windows the PATHEXT endings (.exe, .cmd, ...) are tried.
function findCommand(cmd, { win = WIN, env = process.env } = {}) {
  const pathVar = env.PATH ?? env.Path ?? '';
  const exts = win ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of pathVar.split(win ? ';' : path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = path.join(dir, cmd + ext.toLowerCase());
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {}
    }
  }
  return null;
}

const commandExists = (cmd) => findCommand(cmd) !== null;

// Python talks to the app through pipes. On Windows those default to the local code page (cp1254), which
// breaks Turkish text, so UTF-8 is asked for.
const pythonEnv = () => ({ ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' });

// The Python that has one of these modules installed, or null. Windows has no "python3": the python.org
// installer gives "python" and the "py" launcher, and each may be a different installation.
function findPython(modules, candidates = WIN ? ['python', 'py', 'python3'] : ['python3']) {
  const code = `import importlib.util,sys;sys.exit(0 if any(importlib.util.find_spec(m) for m in ${JSON.stringify(modules)}) else 1)`;
  for (const python of candidates) {
    const r = spawnSync(python, ['-c', code], { timeout: 5000, windowsHide: true });
    if (r.status === 0) return python;
  }
  return null;
}

module.exports = { WIN, findCommand, commandExists, findPython, pythonEnv };
