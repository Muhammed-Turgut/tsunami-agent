// The room: connected agents, the shared message log and per-agent delivery tracking.
// Pure Node (no Electron) so it can be tested on its own.
const { EventEmitter } = require('events');
const { randomUUID } = require('crypto');

// An agent that has not polled for this long is shown as not listening.
const LISTEN_GRACE_MS = 15_000;
// An agent that has not been seen for this long is removed.
const STALE_MS = 10 * 60_000;

// Delivery status order: queued -> delivered (agent received it via listen) -> read (ack) -> replied.
const RANK = { queued: 0, delivered: 1, read: 2, replied: 3 };

class Room extends EventEmitter {
  constructor() {
    super();
    this.agents = new Map();
    this.messages = [];
    this.timer = setInterval(() => this.sweep(), 5_000);
    this.timer.unref?.();
  }

  // ---- agents ----

  join(name, client) {
    const agent = {
      id: randomUUID().slice(0, 8),
      name: String(name || 'agent').slice(0, 60),
      client: String(client || 'unknown').toLowerCase().slice(0, 40),
      joinedAt: Date.now(),
      lastSeen: Date.now(),
      listening: false,
      cursor: this.messages.length, // only messages sent after joining are delivered
      waiter: null,
    };
    this.agents.set(agent.id, agent);
    this.system(`${agent.name} (${agent.client}) odaya katıldı`);
    this.changed();
    return agent;
  }

  leave(agentId) {
    const agent = this.require(agentId);
    this.wake(agent, []);
    this.agents.delete(agentId);
    this.system(`${agent.name} odadan ayrıldı`);
    this.changed();
  }

  require(agentId) {
    const agent = this.agents.get(agentId);
    if (!agent) throw new Error(`bilinmeyen agent_id: ${agentId}. Önce room_join çağır.`);
    agent.lastSeen = Date.now();
    return agent;
  }

  status(agent) {
    if (agent.listening) return 'listening';
    return Date.now() - agent.lastSeen < LISTEN_GRACE_MS ? 'listening' : 'connected';
  }

  // ---- messages ----

  // from: 'user' or an agent id. to: list of agent ids, or null for everyone except the sender.
  // attachments: [{ id, name, mime, size, kind }] (see attachments.js); only the recipients may fetch them.
  post(from, text, { to = null, replyTo = null, kind = 'chat', attachments = [] } = {}) {
    const sender = from === 'user' ? null : this.agents.get(from);
    // System notices reach no agent unless `to` names them (e.g. the new-chat notice).
    const recipients = (kind === 'system' && !to ? [] : (to ?? [...this.agents.keys()])).filter((id) => id !== from && this.agents.has(id));
    const msg = {
      id: randomUUID().slice(0, 8),
      ts: Date.now(),
      kind,
      from,
      fromName: from === 'user' ? 'Sen' : sender ? sender.name : 'sistem',
      fromClient: sender ? sender.client : null,
      text: String(text),
      replyTo,
      attachments,
      deliveries: Object.fromEntries(recipients.map((id) => [id, 'queued'])),
    };
    this.messages.push(msg);
    this.emit('message', msg, { sender, recipients: recipients.map((id) => this.agents.get(id)) });
    for (const id of recipients) {
      const agent = this.agents.get(id);
      if (agent.waiter) this.wake(agent, this.drain(agent));
    }
    this.changed();
    return msg;
  }

  system(text) {
    return this.post('system', text, { kind: 'system' });
  }

  setDelivery(msg, agentId, status) {
    if (!(agentId in msg.deliveries)) return;
    if (RANK[status] > RANK[msg.deliveries[agentId]]) msg.deliveries[agentId] = status;
  }

  // Messages queued for this agent; marks them delivered.
  drain(agent) {
    const out = [];
    for (const msg of this.messages) {
      if (msg.deliveries[agent.id] === 'queued') {
        this.setDelivery(msg, agent.id, 'delivered');
        out.push({
          id: msg.id,
          from: msg.fromName,
          text: msg.text,
          reply_to: msg.replyTo,
          ts: new Date(msg.ts).toISOString(),
          ...(msg.attachments.length && { attachments: msg.attachments.map(({ id, name, kind, size }) => ({ id, name, kind, size })) }),
        });
      }
    }
    return out;
  }

  wake(agent, messages) {
    if (!agent.waiter) return;
    const { resolve, timer } = agent.waiter;
    clearTimeout(timer);
    agent.waiter = null;
    agent.listening = false;
    agent.lastSeen = Date.now();
    resolve(messages);
  }

  // Long poll: resolves with queued messages, or [] after timeoutMs.
  listen(agentId, timeoutMs, signal) {
    const agent = this.require(agentId);
    if (agent.waiter) this.wake(agent, []); // a newer listen replaces an older one
    const ready = this.drain(agent);
    if (ready.length) {
      this.changed();
      return Promise.resolve(ready);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.wake(agent, []), timeoutMs);
      agent.waiter = { resolve, timer };
      agent.listening = true;
      signal?.addEventListener('abort', () => agent.waiter?.resolve === resolve && this.wake(agent, []));
      this.changed();
    });
  }

  ack(agentId, messageIds) {
    this.require(agentId);
    for (const msg of this.messages) {
      if (messageIds.includes(msg.id)) this.setDelivery(msg, agentId, 'read');
    }
    this.changed();
  }

  reply(agentId, text, replyTo) {
    this.require(agentId);
    const original = replyTo && this.messages.find((m) => m.id === replyTo);
    if (original) this.setDelivery(original, agentId, 'replied');
    return this.post(agentId, text, { replyTo: replyTo || null });
  }

  // Start a new chat: drop the shown log, keep the agents, and tell every agent so they switch context.
  newChat() {
    for (const agent of this.agents.values()) agent.cursor = 0;
    this.messages = [];
    const to = [...this.agents.keys()];
    return this.post(
      'system',
      'Yeni sohbet başladı. Önceki konuşmanın bağlamını bırak; bundan sonraki mesajlar bu yeni sohbete ait. Dinlemeye devam et (room_turn).',
      { kind: 'system', to: to.length ? to : null },
    );
  }

  // May this agent fetch the attachment? Only if it was sent to it (or by it).
  canSee(agentId, attachmentId) {
    this.require(agentId);
    return this.messages.some((m) => m.attachments.some((a) => a.id === attachmentId) && (agentId in m.deliveries || m.from === agentId));
  }

  // An agent's own token counts (cumulative); main.js stores them (see usage.js).
  reportUsage(agentId, usage) {
    const agent = this.require(agentId);
    this.emit('usage', agent, usage);
  }

  // ---- housekeeping / views ----

  sweep() {
    const now = Date.now();
    let dirty = false;
    for (const agent of this.agents.values()) {
      if (!agent.waiter && now - agent.lastSeen > STALE_MS) {
        this.agents.delete(agent.id);
        this.system(`${agent.name} uzun süre görünmedi, odadan çıkarıldı`);
        dirty = true;
      }
    }
    // Status can flip from listening to connected purely by time passing.
    this.changed(dirty);
  }

  snapshot() {
    return {
      agents: [...this.agents.values()].map((a) => ({
        id: a.id,
        name: a.name,
        client: a.client,
        status: this.status(a),
        lastSeen: a.lastSeen,
      })),
      messages: this.messages.slice(-200).map(({ deliveries, ...m }) => ({
        ...m,
        deliveries: Object.entries(deliveries).map(([id, status]) => ({
          id,
          name: this.agents.get(id)?.name ?? id,
          client: this.agents.get(id)?.client ?? null,
          status,
        })),
      })),
    };
  }

  changed() {
    this.emit('change');
  }

  close() {
    clearInterval(this.timer);
    for (const agent of this.agents.values()) this.wake(agent, []);
  }
}

module.exports = { Room };
