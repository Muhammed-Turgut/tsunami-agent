const CODE_BLOCK = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
const URL = /\b(?:https?:\/\/|www\.)\S+/gi;
const FILE_PATH = /(?:[\w.-]+\/)+([\w.-]+\.[\w.-]+)/g;

function toSpeech(text) {
  if (typeof text !== 'string' || !text.trim()) return '';

  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(CODE_BLOCK, ' Kod bloğu atlandı. ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(URL, ' bağlantı ')
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]+\|?\s*$/gm, ' ')
    .replace(/^\s*#{1,6}\s*/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/\|/g, ', ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\d[\d.,]*)\s*₺/g, '$1 lira')
    .replace(/₺/g, ' lira ')
    .replace(FILE_PATH, '$1')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/[ \t]*\n+[ \t]*/g, '. ')
    .replace(/\s+/g, ' ')
    .replace(/([.!?])(?:\s*[.!?])+/g, '$1')
    .trim();
}

function splitSentences(text) {
  const cleaned = toSpeech(text);
  if (!cleaned) return [];

  return cleaned
    .split(/(?<=[.!?])\s+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

module.exports = { toSpeech, splitSentences };
