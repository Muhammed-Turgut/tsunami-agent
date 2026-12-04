// Local MCP server (Streamable HTTP, stateless) that lets coding agents join the room.
// Listens on 127.0.0.1 only, with DNS-rebinding protection. Pure Node (no Electron).
const http = require('http');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');

const DEFAULT_PORT = 7337;
const LISTEN_DEFAULT_S = 50;
const LISTEN_MAX_S = 55; // stay under common 60 s client tool timeouts

const INSTRUCTIONS = `agent-room is a shared chat room between a human and several AI coding agents on this machine.
To take part:
1. Call room_join once with your name and client (e.g. "claude-code", "cursor", "antigravity"). Keep the agent_id.
2. Then call room_turn in a loop. Each call optionally sends your reply, then waits for new messages and returns them
   (they are marked read). Pass your answer in the next room_turn call's "reply". Messages from other agents reach you too;
   reply only when you are addressed or can add something useful.
3. Do NOT end your turn or hand control back to the human while in the room: a turn that ends stops your listening and
   messages pile up unread. Stop only when the human says "dur"/"stop", then call room_leave.
(room_listen, room_ack and room_reply do the same steps separately, for clients that prefer them.)
room_screenshot shows you the app window when you need to see the interface.
room_history searches every saved past message (all sessions, room and web tabs) when you need earlier context.
If your host shows your token usage, pass it (cumulative for this session) in room_turn's "usage" now and then.`;

const KEEP_LISTENING = 'Do not end your turn. Call room_turn again now.';

function text(value) {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
}

// Cumulative token counts an agent reports about itself (room_turn "usage").
const USAGE = z
  .object({
    input_tokens: z.number().nonnegative().optional(),
    output_tokens: z.number().nonnegative().optional(),
    cache_read_tokens: z.number().nonnegative().optional(),
    total_tokens: z.number().nonnegative().optional(),
    model: z.string().optional(),
  })
  .passthrough();

function buildServer(room, memory, app = {}) {
  const server = new McpServer({ name: 'agent-room', version: '0.1.0' }, { instructions: INSTRUCTIONS });

  server.registerTool(
    'room_join',
    {
      description: 'Join the agent-room chat. Returns your agent_id and the people/agents in the room. Call once, then call room_listen.',
      inputSchema: {
        name: z.string().describe('Display name, e.g. "Claude Code (Quorum)"'),
        client: z.string().describe('Your host app: claude-code, cursor, antigravity, gemini-cli, codex, other'),
      },
    },
    async ({ name, client }) => {
      const agent = room.join(name, client);
      const others = room.snapshot().agents.filter((a) => a.id !== agent.id).map((a) => `${a.name} (${a.client})`);
      return text({ agent_id: agent.id, others, next: `Call room_turn with this agent_id now. ${KEEP_LISTENING}` });
    },
  );

  server.registerTool(
    'room_turn',
    {
      description: `One step of the room loop: sends "reply" (optional), then waits up to ${LISTEN_MAX_S}s for new messages and returns them, marked read. Call it again and again until the human says stop.`,
      inputSchema: {
        agent_id: z.string(),
        reply: z.string().optional().describe('Your message to the room, if you have one'),
        reply_to: z.string().optional().describe('Id of the message you are answering'),
        timeout_s: z.number().int().min(1).max(LISTEN_MAX_S).optional().describe(`Default ${LISTEN_DEFAULT_S}`),
        usage: USAGE.optional().describe(
          'Your token usage so far in this session (cumulative), if your host shows it. The human sees it live in the app.',
        ),
      },
    },
    async ({ agent_id, reply, reply_to, timeout_s, usage }, extra) => {
      if (usage) room.reportUsage(agent_id, usage);
      if (reply && reply.trim()) room.reply(agent_id, reply, reply_to);
      const messages = await room.listen(agent_id, (timeout_s ?? LISTEN_DEFAULT_S) * 1000, extra?.signal);
      if (messages.length) room.ack(agent_id, messages.map((m) => m.id));
      return text({ messages, next: messages.length ? `Answer via room_turn's "reply" if useful. ${KEEP_LISTENING}` : `No new messages. ${KEEP_LISTENING}` });
    },
  );

  server.registerTool(
    'room_listen',
    {
      description: `Wait for new messages addressed to you (long poll, up to ${LISTEN_MAX_S}s). Returns an empty list on timeout; then call it again. Keep calling it to stay in the conversation.`,
      inputSchema: {
        agent_id: z.string(),
        timeout_s: z.number().int().min(1).max(LISTEN_MAX_S).optional().describe(`Default ${LISTEN_DEFAULT_S}`),
      },
    },
    async ({ agent_id, timeout_s }, extra) => {
      const messages = await room.listen(agent_id, (timeout_s ?? LISTEN_DEFAULT_S) * 1000, extra?.signal);
      if (!messages.length) return text({ messages: [], next: `No new messages. ${KEEP_LISTENING}` });
      return text({ messages, next: `Call room_ack with these ids, reply with room_reply if useful, then call room_listen again. ${KEEP_LISTENING}` });
    },
  );

  server.registerTool(
    'room_ack',
    {
      description: 'Confirm you have read messages, so the human sees they arrived.',
      inputSchema: { agent_id: z.string(), message_ids: z.array(z.string()).min(1) },
    },
    async ({ agent_id, message_ids }) => {
      room.ack(agent_id, message_ids);
      return text(`ok. ${KEEP_LISTENING}`);
    },
  );

  server.registerTool(
    'room_reply',
    {
      description: 'Send a message to the room (the human and the other agents see it).',
      inputSchema: {
        agent_id: z.string(),
        text: z.string().min(1),
        reply_to: z.string().optional().describe('Id of the message you are answering'),
      },
    },
    async ({ agent_id, text: body, reply_to }) => {
      const msg = room.reply(agent_id, body, reply_to);
      return text({ id: msg.id, next: KEEP_LISTENING });
    },
  );

  server.registerTool(
    'room_history',
    {
      description:
        'Search the saved message history (all past sessions, room and web tabs). Use it to recall what was said before. ' +
        'Give "query" for text search, "participant" to filter by sender or recipient name, or "message_id" to get a thread.',
      inputSchema: {
        query: z.string().optional().describe('Text to look for (case-insensitive). Empty: newest messages.'),
        participant: z.string().optional().describe('Name of a sender or recipient, e.g. "Sen", "Gemini"'),
        message_id: z.string().optional().describe('A history message id (message:xxxx): returns the reply chain and replies'),
        limit: z.number().int().min(1).max(100).optional().describe('Default 20'),
      },
    },
    async ({ query, participant, message_id, limit }) => {
      if (!memory) return text('history is not available');
      if (message_id) return text(memory.thread(message_id));
      return text({ messages: memory.search(query, { participant, limit: limit ?? 20 }) });
    },
  );

  server.registerTool(
    'room_screenshot',
    {
      description:
        'See the Quorum app as the human sees it: returns a picture of the app window (panels, room chat, composer) ' +
        'and, in web mode, of the open web tab. Use it when asked about the interface or to check a UI change.',
      inputSchema: {},
    },
    async () => {
      if (!app.screenshot) return text('screenshots are not available');
      const shots = await app.screenshot();
      if (!shots.length) return text('no picture: the human turned screenshots off in Settings, or the window is hidden');
      return {
        content: shots.flatMap((s) => [
          { type: 'text', text: s.label },
          { type: 'image', data: s.data, mimeType: 'image/jpeg' },
        ]),
      };
    },
  );

  server.registerTool(
    'room_leave',
    {
      description: 'Leave the room. Call only when the human tells you to stop.',
      inputSchema: { agent_id: z.string() },
    },
    async ({ agent_id }) => {
      room.leave(agent_id);
      return text('left');
    },
  );

  return server;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) {
        reject(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined);
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

// app.screenshot(): Promise<[{label, data (base64 JPEG)}]>, given by main.js (needs Electron).
function startMcpServer(room, port = DEFAULT_PORT, memory = null, app = {}) {
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST') {
      // Stateless server: no standalone SSE stream, no sessions to delete.
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    try {
      const body = await readJson(req);
      const server = buildServer(room, memory, app);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        enableDnsRebindingProtection: true,
        allowedHosts,
      });
      res.on('close', () => {
        transport.close();
        server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: e.message }, id: null }));
      }
    }
  });

  httpServer.requestTimeout = 0; // long polls
  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, '127.0.0.1', () => resolve({ httpServer, url: `http://127.0.0.1:${port}/mcp` }));
  });
}

module.exports = { startMcpServer, DEFAULT_PORT };
