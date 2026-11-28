// Minimal, local, zero-dependency text extraction for text-based PDFs (the kind a bank or a
// word processor exports). Nothing leaves the machine. It does not do OCR: scans and photos have
// no text and return an empty string, and PDFs with custom font encodings may come out garbled.

import zlib from 'node:zlib';

function ascii85(str) {
  const s = str.replace(/\s+/g, '').replace(/^<~/, '').replace(/~>$/, '');
  const out = [];
  let group = [];
  for (const ch of s) {
    if (ch === 'z' && group.length === 0) { out.push(0, 0, 0, 0); continue; }
    group.push(ch.charCodeAt(0) - 33);
    if (group.length === 5) {
      let n = 0; for (const g of group) n = n * 85 + g;
      out.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
      group = [];
    }
  }
  if (group.length > 1) {
    const k = group.length;
    while (group.length < 5) group.push(84);
    let n = 0; for (const g of group) n = n * 85 + g;
    const bytes = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    out.push(...bytes.slice(0, k - 1));
  }
  return Buffer.from(out);
}

function decodeStream(dict, raw) {
  let buf = raw;
  const filters = [...dict.matchAll(/\/(ASCII85Decode|A85|FlateDecode|Fl)\b/g)].map((m) => m[1]);
  for (const f of filters) {
    try {
      if (f === 'ASCII85Decode' || f === 'A85') buf = ascii85(buf.toString('latin1'));
      else buf = zlib.inflateSync(buf);
    } catch { return null; }
  }
  return buf;
}

function unescapeLiteral(s) {
  return s.slice(1, -1).replace(/\\([nrtbf()\\]|[0-7]{1,3}|\r?\n)/g, (m, c) => {
    if (c === 'n') return '\n'; if (c === 'r') return '\r'; if (c === 't') return '\t'; if (c === 'b' || c === 'f') return '';
    if (/^[0-7]+$/.test(c)) return String.fromCharCode(parseInt(c, 8));
    if (c === '\n' || c === '\r\n' || c === '\r') return '';
    return c;
  });
}
function unhex(s) {
  const h = s.slice(1, -1).replace(/\s+/g, '');
  let out = '';
  for (let i = 0; i < h.length; i += 2) out += String.fromCharCode(parseInt((h.slice(i, i + 2) + '0').slice(0, 2), 16));
  return out;
}

function contentToText(content) {
  const lines = [];
  let cur = '', y = 0, lastY = null, nums = [], arr = null;
  const emit = (t) => {
    if (lastY !== null && Math.abs(y - lastY) > 0.5) { lines.push(cur); cur = ''; }
    else if (cur && !cur.endsWith(' ') && !t.startsWith(' ')) cur += ' ';
    cur += t; lastY = y;
  };
  const re = /\((?:\\[\s\S]|[^\\()])*\)|<[0-9A-Fa-f\s]*>|\[|\]|-?\d*\.?\d+|[A-Za-z'"*]+/g;
  for (const m of content.matchAll(re)) {
    const t = m[0];
    if (t === '[') { arr = []; continue; }
    if (t === ']') continue;
    if (t[0] === '(' || (t[0] === '<' && t.length > 1 && t[1] !== '<')) {
      const s = t[0] === '(' ? unescapeLiteral(t) : unhex(t);
      if (arr) arr.push(s); else nums.push(s);
      continue;
    }
    if (/^-?\d*\.?\d+$/.test(t)) { const n = Number(t); if (arr) arr.push(n); else nums.push(n); continue; }
    switch (t) {
      case 'Tm': y = Number(nums[5]) || 0; break;
      case 'Td': case 'TD': y += Number(nums[1]) || 0; break;
      case 'T*': y -= 14; break;
      case 'Tj': emit(String(nums[nums.length - 1] ?? '')); break;
      case "'": case '"': y -= 14; emit(String(nums[nums.length - 1] ?? '')); break;
      case 'TJ': if (arr) emit(arr.map((x) => (typeof x === 'number' ? (x < -200 ? ' ' : '') : x)).join('')); break;
      default: break;
    }
    if (!['[', ']'].includes(t)) { nums = []; arr = null; }
  }
  lines.push(cur);
  return lines.filter((l) => l.trim()).join('\n');
}

export function pdfToText(buffer) {
  const s = buffer.toString('latin1');
  const parts = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    if (end < 0) break;
    const dictStart = s.lastIndexOf('obj', m.index);
    const dict = s.slice(dictStart < 0 ? 0 : dictStart, m.index);
    const decoded = decodeStream(dict, Buffer.from(s.slice(start, end), 'latin1'));
    re.lastIndex = end;
    if (!decoded) continue;
    const content = decoded.toString('latin1');
    if (/\bBT\b/.test(content) && /\bET\b/.test(content)) parts.push(contentToText(content));
  }
  return parts.join('\n');
}
