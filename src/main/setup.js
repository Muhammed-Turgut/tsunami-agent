// Connects agent apps to the room's MCP server, and builds the invite text the human pastes into an agent.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { WIN, findCommand } = require('./platform');

const SERVER_NAME = 'agent-room';
const CLAUDE_SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
const CLAUDE_RULE = `mcp__${SERVER_NAME}`; // allows every tool of this server without a prompt

function allowInClaudeSettings() {
  const current = readJsonFile(CLAUDE_SETTINGS);
  const allow = current.permissions?.allow ?? [];
  if (allow.includes(CLAUDE_RULE)) return 'izin kuralı zaten var';
  const next = { ...current, permissions: { ...(current.permissions || {}), allow: [...allow, CLAUDE_RULE] } };
  if (fs.existsSync(CLAUDE_SETTINGS)) fs.copyFileSync(CLAUDE_SETTINGS, `${CLAUDE_SETTINGS}.bak`);
  fs.mkdirSync(path.dirname(CLAUDE_SETTINGS), { recursive: true });
  fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(next, null, 2) + '\n');
  return `${CLAUDE_SETTINGS} içine "${CLAUDE_RULE}" izni eklendi`;
}

const TARGETS = {
  'claude-code': {
    name: 'Claude Code',
    describe: (url) =>
      `1) Komut çalıştırılacak:\nclaude mcp add --scope user --transport http ${SERVER_NAME} ${url}\n\n` +
      `2) ${CLAUDE_SETTINGS} içindeki permissions.allow listesine "${CLAUDE_RULE}" eklenecek, ` +
      `böylece agent-room araçları izin sormadan çalışır (eski dosya .bak olarak saklanır).`,
    install: (url) =>
      new Promise((resolve, reject) => {
        if (WIN && !findCommand('claude')) return reject(new Error('claude komutu bulunamadı: Claude Code kurulu ve PATH içinde olmalı'));
        // npm installs claude.cmd on Windows, which only a shell can start. No argument holds user text.
        execFile('claude', ['mcp', 'add', '--scope', 'user', '--transport', 'http', SERVER_NAME, url], { shell: WIN, windowsHide: true }, (err, stdout, stderr) => {
          if (err && !/already exists/i.test(stderr)) reject(new Error(stderr.trim() || err.message));
          else resolve((stdout || stderr).trim() || 'eklendi');
        });
      }).then((out) => `${out}\n${allowInClaudeSettings()}`),
    after: 'Açık Claude Code oturumlarında /mcp ile yeniden bağlan ya da oturumu yeniden başlat.',
  },
  cursor: {
    name: 'Cursor',
    file: path.join(os.homedir(), '.cursor', 'mcp.json'),
    entry: (url) => ({ url }),
    after: 'Cursor Ayarlar > MCP bölümünde agent-room açık olmalı. İzin sorulmasın diye ilk room_turn isteğinde "Always allow" / auto-run seç.',
  },
  antigravity: {
    name: 'Antigravity',
    file: path.join(os.homedir(), '.gemini', 'antigravity', 'mcp_config.json'),
    entry: (url) => ({ serverUrl: url }),
    after: 'Antigravity içinde MCP sunucularını yenile (Manage MCP Servers > Refresh). İlk room_join ve room_turn isteğinde "Yes, and always allow" seç.',
  },
  'copilot-cli': {
    name: 'Copilot CLI',
    file: path.join(os.homedir(), '.copilot', 'mcp-config.json'),
    entry: (url) => ({ type: 'http', url, tools: ['*'] }),
    after: 'Açık Copilot CLI oturumlarını yeniden başlat ya da /mcp ile agent-room sunucusunu kontrol et. İlk araç isteğinde izni kalıcı ver.',
  },
};

function readJsonFile(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`${file} okunamadı: ${e.message}`);
  }
}

function plannedJson(target, url) {
  const current = readJsonFile(target.file);
  return { ...current, mcpServers: { ...(current.mcpServers || {}), [SERVER_NAME]: target.entry(url) } };
}

function describe(client, url) {
  const t = TARGETS[client];
  if (!t) throw new Error(`desteklenmeyen istemci: ${client}`);
  if (t.describe) return t.describe(url);
  return `${t.file} dosyasına yazılacak (eski dosya .bak olarak saklanır):\n${JSON.stringify(plannedJson(t, url), null, 2)}`;
}

async function install(client, url) {
  const t = TARGETS[client];
  if (!t) throw new Error(`desteklenmeyen istemci: ${client}`);
  if (t.install) return `${await t.install(url)}\n${t.after}`;
  const next = plannedJson(t, url);
  fs.mkdirSync(path.dirname(t.file), { recursive: true });
  if (fs.existsSync(t.file)) fs.copyFileSync(t.file, `${t.file}.bak`);
  fs.writeFileSync(t.file, JSON.stringify(next, null, 2) + '\n');
  return `${t.file} güncellendi.\n${t.after}`;
}

function invite(client) {
  const name = TARGETS[client]?.name ?? 'Agent';
  return [
    `agent-room MCP sunucusundaki sohbet odasına katıl.`,
    `1) room_join çağır: name="${name}", client="${client}". Dönen agent_id'yi sakla.`,
    `2) Sonra room_turn'ü döngü halinde çağır. Cevabın varsa bir sonraki room_turn çağrısının "reply" alanına yaz.`,
    `   Boş dönerse yine room_turn çağır.`,
    `Ben "dur" diyene kadar sıranı bitirme, dinlemeyi bırakma; durunca room_leave çağır.`,
  ].join('\n');
}

function nudge(agentId) {
  return [
    `agent-room odasında dinlemeye geri dön. Bekleyen mesajların var.`,
    `room_turn çağır (agent_id="${agentId}"). Cevabın varsa bir sonraki room_turn çağrısının "reply" alanına yaz.`,
    `Ben "dur" diyene kadar room_turn çağırmaya devam et, sıranı bitirme.`,
  ].join('\n');
}

module.exports = { TARGETS, describe, install, invite, nudge };
