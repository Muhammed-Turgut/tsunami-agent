// Single source of truth for which agents are "active".
// Web mode, demo mode and (later) the MCP server all drive the colored frame through this module only.
const { EventEmitter } = require('events');

const AGENTS = {
  claude: { name: 'Claude', colors: ['#D97757'] },
  gemini: { name: 'Gemini', colors: ['#4285F4', '#9B72CB'] },
  chatgpt: { name: 'ChatGPT', colors: ['#10A37F'] },
  deepseek: { name: 'DeepSeek', colors: ['#4D6BFE'] },
  cursor: { name: 'Cursor', colors: ['#E8E8E8'] },
  copilot: { name: 'GitHub Copilot', colors: ['#8957E5'] },
};

const bus = new EventEmitter();
let active = ['claude'];

function getActive() {
  return [...active];
}

function setActive(ids) {
  const next = ids.filter((id) => AGENTS[id]);
  if (next.length === active.length && next.every((id, i) => id === active[i])) return;
  active = next;
  bus.emit('change', getActive());
}

function onChange(cb) {
  bus.on('change', cb);
  return () => bus.off('change', cb);
}

// Flat list of gradient stops for the given agents.
function colorsFor(ids) {
  return ids.flatMap((id) => (AGENTS[id] ? AGENTS[id].colors : []));
}

const DEMO_SEQUENCE = [
  ['claude'],
  ['gemini'],
  ['chatgpt'],
  ['claude', 'gemini'],
  ['claude', 'gemini', 'chatgpt'],
];

function startDemo(intervalMs = 5000) {
  let i = 0;
  setActive(DEMO_SEQUENCE[0]);
  return setInterval(() => {
    i = (i + 1) % DEMO_SEQUENCE.length;
    setActive(DEMO_SEQUENCE[i]);
  }, intervalMs);
}

module.exports = { AGENTS, getActive, setActive, onChange, colorsFor, startDemo };
