// Admin API for Steer: list, upload and delete knowledge docs and workflow docs.
// Zero dependencies. server.js calls handleAdmin() first; it returns true if it handled the request.
// Docs are read from disk on every chat turn, so changes apply to the very next answer (no restart).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const adminDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(adminDir, '..');
const dirs = { knowledge: path.join(root, 'knowledge'), workflows: path.join(root, 'workflows') };
const exts = { knowledge: ['.md'], workflows: ['.json'] };
const VALID_ROLES = ['owner', 'employee'];
const PARAM_TYPES = ['text', 'choice', 'date', 'number', 'list'];
const MAX_BYTES = 1024 * 1024;

class AdminError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ---------- parsing ----------

// Returns { title, roles } for a knowledge doc. roles is null when the doc has no Roles line (everyone).
// Throws AdminError with a readable message if the doc is invalid.
export function parseKnowledge(text) {
  const lines = String(text).replace(/^﻿/, '').split(/\r?\n/);
  const first = (lines[0] || '').trim();
  const t = first.match(/^#\s+(\S.*)$/);
  if (!t) throw new AdminError('A knowledge doc must start with a "# Title" line. The first line is: "' + first.slice(0, 60) + '".');
  let roles = null;
  const rl = (lines[1] || '').match(/^Roles:\s*(.*)$/i);
  if (rl) {
    roles = rl[1].split(',').map((r) => r.trim().toLowerCase()).filter(Boolean);
    const bad = roles.filter((r) => !VALID_ROLES.includes(r));
    if (!roles.length || bad.length) {
      throw new AdminError('The "Roles:" line must list only ' + VALID_ROLES.join(' and ') + ' (for example "Roles: owner, employee").' + (bad.length ? ' Unknown: ' + bad.join(', ') + '.' : ''));
    }
  }
  return { title: t[1].trim(), roles };
}

// Validates a workflow doc (as text). Returns the parsed object or throws AdminError.
export function validateWorkflow(text) {
  let wf;
  try { wf = JSON.parse(String(text).replace(/^﻿/, '')); } catch (e) { throw new AdminError('This is not valid JSON: ' + e.message); }
  if (!wf || typeof wf !== 'object' || Array.isArray(wf)) throw new AdminError('A workflow doc must be a JSON object.');
  const missing = ['id', 'params', 'steps'].filter((k) => wf[k] === undefined || wf[k] === null || wf[k] === '');
  if (missing.length) throw new AdminError('The workflow doc is missing: ' + missing.join(', ') + '.');
  if (typeof wf.id !== 'string' || !/^[a-z0-9_]+$/.test(wf.id)) throw new AdminError('"id" must be lowercase letters, digits and underscores (for example "clear_condition").');
  if (!Array.isArray(wf.params)) throw new AdminError('"params" must be a list.');
  if (!Array.isArray(wf.steps) || !wf.steps.length) throw new AdminError('"steps" must be a list with at least one step.');
  wf.params.forEach((p, i) => {
    if (!p || typeof p.name !== 'string' || !p.name) throw new AdminError('Param ' + (i + 1) + ' has no "name".');
    if (!PARAM_TYPES.includes(p.type)) throw new AdminError('Param "' + p.name + '" has type "' + p.type + '"; use one of: ' + PARAM_TYPES.join(', ') + '.');
    if (p.type === 'choice' && !(Array.isArray(p.options) && p.options.length)) throw new AdminError('Choice param "' + p.name + '" needs "options".');
    if (p.type === 'list' && !(Array.isArray(p.fields) && p.fields.length)) throw new AdminError('List param "' + p.name + '" needs "fields".');
  });
  return wf;
}

// ---------- files ----------

function safeFileName(kind, raw) {
  const base = path.basename(String(raw || '').trim());
  const ext = path.extname(base).toLowerCase();
  const stem = base.slice(0, base.length - ext.length);
  if (!exts[kind].includes(ext)) throw new AdminError('A ' + (kind === 'knowledge' ? 'knowledge' : 'workflow') + ' doc must be a ' + exts[kind][0] + ' file.');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(stem)) throw new AdminError('The file name may only use letters, digits, dot, dash and underscore.');
  return stem + ext;
}

function listDocs() {
  const knowledge = fs.readdirSync(dirs.knowledge).filter((f) => /\.md$/i.test(f)).sort().map((file) => {
    const text = fs.readFileSync(path.join(dirs.knowledge, file), 'utf8');
    try {
      const { title, roles } = parseKnowledge(text);
      return { file, title, roles: roles || ['owner', 'employee'], rolesSet: !!roles, bytes: Buffer.byteLength(text) };
    } catch (e) {
      return { file, title: file, roles: ['owner', 'employee'], rolesSet: false, bytes: Buffer.byteLength(text), warning: e.message };
    }
  });
  const workflows = fs.readdirSync(dirs.workflows).filter((f) => /\.json$/i.test(f)).sort().map((file) => {
    try {
      const wf = JSON.parse(fs.readFileSync(path.join(dirs.workflows, file), 'utf8'));
      return { file, id: wf.id, name: wf.name || wf.id, description: wf.description || '', params: (wf.params || []).length, steps: (wf.steps || []).length };
    } catch (e) {
      return { file, id: '', name: file, description: '', params: 0, steps: 0, warning: 'Not valid JSON: ' + e.message };
    }
  });
  return { knowledge, workflows };
}

function upload(kind, body) {
  const file = safeFileName(kind, body.fileName);
  const content = typeof body.content === 'string' ? body.content : '';
  if (!content.trim()) throw new AdminError('The file is empty.');
  let summary;
  if (kind === 'knowledge') {
    const { title, roles } = parseKnowledge(content);
    const clash = listDocs().knowledge.find((d) => d.title === title && d.file !== file);
    if (clash) throw new AdminError('Another knowledge doc ("' + clash.file + '") already has the title "' + title + '". Titles must be unique.');
    summary = { title, roles: roles || ['owner', 'employee'] };
  } else {
    const wf = validateWorkflow(content);
    const clash = listDocs().workflows.find((w) => w.id === wf.id && w.file !== file);
    if (clash) throw new AdminError('Workflow id "' + wf.id + '" is already used by "' + clash.file + '". Use a different id, or upload under that file name to replace it.');
    summary = { id: wf.id, name: wf.name || wf.id };
  }
  const target = path.join(dirs[kind], file);
  const replaced = fs.existsSync(target);
  fs.writeFileSync(target, content);
  return { ok: true, file, replaced, ...summary };
}

function remove(kind, rawFile) {
  const file = safeFileName(kind, rawFile);
  const target = path.join(dirs[kind], file);
  if (!fs.existsSync(target)) throw new AdminError('"' + file + '" does not exist.', 404);
  fs.unlinkSync(target);
  return { ok: true, file };
}

// ---------- http ----------

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BYTES) { reject(new AdminError('The file is too large (limit 1 MB).', 413)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new AdminError('Could not read the upload.')); }
    });
    req.on('error', reject);
  });
}

export async function handleAdmin(req, res, url, { sendJson }) {
  const p = url.pathname;
  if (p === '/admin' || p === '/admin/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(path.join(adminDir, 'index.html')));
    return true;
  }
  if (!p.startsWith('/api/admin/')) return false;
  try {
    if (p === '/api/admin/docs' && req.method === 'GET') { sendJson(res, 200, listDocs()); return true; }
    const m = p.match(/^\/api\/admin\/(knowledge|workflows)(?:\/([^/]+))?$/);
    if (m && req.method === 'POST' && !m[2]) { sendJson(res, 200, upload(m[1], await readBody(req))); return true; }
    if (m && req.method === 'DELETE' && m[2]) { sendJson(res, 200, remove(m[1], decodeURIComponent(m[2]))); return true; }
    sendJson(res, 404, { message: 'Not found' });
  } catch (err) {
    sendJson(res, err.status || 500, { message: err.message || 'Server error' });
  }
  return true;
}
