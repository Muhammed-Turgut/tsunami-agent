// Finds agent apps running on this machine by scanning /proc (Linux only).
// This only tells which apps are open; an agent is reachable once it joins the room over MCP.
const fs = require('fs');
const path = require('path');

const CLIENTS = [
  { client: 'claude-code', name: 'Claude Code', match: (argv0) => argv0 === 'claude' },
  { client: 'cursor', name: 'Cursor', match: (argv0) => argv0 === 'cursor' },
  { client: 'antigravity', name: 'Antigravity', match: (argv0) => argv0 === 'antigravity' },
  { client: 'codex', name: 'Codex CLI', match: (argv0) => argv0 === 'codex' },
  {
    client: 'copilot-cli',
    name: 'Copilot CLI',
    match: (argv0, argv) => argv0 === 'copilot' || argv.some((a) => /(^|\/)copilot(\.js)?$|@github\/copilot/.test(a)),
  },
  {
    client: 'gemini-cli',
    name: 'Gemini CLI',
    match: (argv0, argv) => argv0 === 'gemini' || argv.some((a) => /(^|\/)gemini(-cli)?(\.js)?$|@google\/gemini-cli/.test(a)),
  },
];

function scan() {
  const counts = Object.fromEntries(CLIENTS.map((c) => [c.client, 0]));
  let pids = [];
  try {
    pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d));
  } catch {
    return [];
  }
  for (const pid of pids) {
    let argv;
    try {
      argv = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    } catch {
      continue;
    }
    // Skip Electron/Chromium helper processes; count main processes only.
    if (!argv.length || argv.some((a) => a.startsWith('--type='))) continue;
    const argv0 = path.basename(argv[0]).toLowerCase();
    const hit = CLIENTS.find((c) => c.match(argv0, argv.slice(1, 3)));
    if (hit) counts[hit.client]++;
  }
  return CLIENTS.filter((c) => counts[c.client] > 0).map((c) => ({ client: c.client, name: c.name, processes: counts[c.client] }));
}

module.exports = { scan, CLIENTS };
