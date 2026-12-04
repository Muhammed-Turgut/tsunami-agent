// Per-site DOM adapters for web mode.
// Selectors are lists of fallbacks: the sites change their markup often, so this file is the one to fix
// when sending or reading replies breaks for a site.

const SITES = {
  claude: {
    url: 'https://claude.ai/new',
    input: ['div.ProseMirror[contenteditable="true"]', '[contenteditable="true"]'],
    send: ['button[aria-label="Send message"]', 'button[aria-label*="Send"]', 'button[aria-label*="Gönder"]'],
    reply: ['.font-claude-response', '.font-claude-message', '[data-is-streaming]'],
  },
  gemini: {
    url: 'https://gemini.google.com/app',
    input: ['rich-textarea .ql-editor[contenteditable="true"]', 'div.ql-editor[contenteditable="true"]'],
    send: ['button.send-button', 'button[aria-label="Send message"]', 'button[aria-label*="Send"]', 'button[aria-label*="Gönder"]'],
    reply: ['model-response message-content', 'message-content', '.model-response-text'],
  },
  chatgpt: {
    url: 'https://chatgpt.com/',
    input: ['#prompt-textarea', 'div.ProseMirror[contenteditable="true"]', 'textarea'],
    send: ['button[data-testid="send-button"]', '#composer-submit-button', 'button[aria-label*="Send"]'],
    reply: ['[data-message-author-role="assistant"] .markdown', '[data-message-author-role="assistant"]'],
  },
  deepseek: {
    url: 'https://chat.deepseek.com/',
    input: ['textarea#chat-input', 'textarea'],
    send: [], // DeepSeek sends on Enter; the main process presses Enter when no button is clicked.
    reply: ['.ds-markdown'],
  },
};

// Runs inside the site page. Fills the composer and clicks send if a send button shows up.
async function fillAndSend(cfg, text) {
  const pick = (sels) => {
    for (const s of sels) {
      const els = [...document.querySelectorAll(s)].filter((e) => e.offsetParent !== null);
      if (els.length) return els[els.length - 1];
    }
    return null;
  };
  const el = pick(cfg.input);
  if (!el) return { ok: false, error: 'mesaj kutusu bulunamadı (giriş yapıldı mı?)' };
  el.focus();
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    document.execCommand('selectAll');
    document.execCommand('insertText', false, text);
    if (!el.innerText.trim()) {
      el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
  }
  if (!cfg.send.length) return { ok: true, via: 'enter' };
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const b = pick(cfg.send);
    if (b && !b.disabled && b.getAttribute('aria-disabled') !== 'true') {
      b.click();
      return { ok: true, via: 'button' };
    }
  }
  return { ok: true, via: 'enter' };
}

// Runs inside the site page. Returns the text of the last assistant reply.
function readLastReply(cfg) {
  for (const s of cfg.reply) {
    const els = document.querySelectorAll(s);
    if (els.length) return { ok: true, text: els[els.length - 1].innerText.trim() };
  }
  return { ok: false, error: 'cevap bulunamadı' };
}

const sendScript = (id, text) => `(${fillAndSend})(${JSON.stringify(SITES[id])}, ${JSON.stringify(text)})`;
const readScript = (id) => `(${readLastReply})(${JSON.stringify(SITES[id])})`;

module.exports = { SITES, sendScript, readScript };
