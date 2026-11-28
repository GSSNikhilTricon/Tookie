// Steer server: serves the widget and the chat API. Zero dependencies.
// Run: node server.js   (Node 18+). Port 4400 by default.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, isConfigured, friendlyError } from './llm.js';
import { chatTurn, loadWorkflows, loadKnowledge } from './brain.js';
import { handleAdmin } from './admin/api.js';
import { handleExtract } from './extract.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4400;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }
    if (await handleAdmin(req, res, url, { sendJson })) return;
    if (await handleExtract(req, res, url, { sendJson, readJson })) return;
    if (url.pathname === '/steer.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', ...cors });
      return res.end(fs.readFileSync(path.join(here, 'widget', 'steer.js')));
    }
    if (url.pathname === '/tookie-icon.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600', ...cors });
      return res.end(fs.readFileSync(path.join(here, '..', 'tookie-icon.png')));
    }
    if (url.pathname === '/api/status') {
      const cfg = loadConfig();
      return sendJson(res, 200, { ai: isConfigured(cfg), provider: cfg.provider || null, model: cfg.model || null, workflows: loadWorkflows().length, documents: loadKnowledge().length });
    }
    if (url.pathname === '/api/workflows') {
      return sendJson(res, 200, loadWorkflows());
    }
    if (url.pathname === '/api/chat' && req.method === 'POST') {
      if (!isConfigured()) return sendJson(res, 503, { message: 'AI isn\'t connected yet (no model configured in config.json).' });
      const body = await readJson(req);
      const history = (body.messages || []).filter((m) => m && m.text).slice(-12);
      if (!history.length || history[history.length - 1].role !== 'user') return sendJson(res, 400, { message: 'Send at least one user message.' });
      const result = await chatTurn(history, { role: body.role });
      console.log(`[chat] intent=${result.intent} route=${result.timings.routeMs}ms${result.timings.answerMs ? ` answer=${result.timings.answerMs}ms` : ''}`);
      return sendJson(res, 200, result);
    }
    return sendJson(res, 404, { message: 'Not found' });
  } catch (err) {
    console.error(err);
    const fe = friendlyError(err);
    return sendJson(res, fe.status, { message: fe.message });
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Steer may already be running.`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, () => {
  const cfg = loadConfig();
  console.log(`Steer running at http://localhost:${PORT}`);
  console.log(isConfigured(cfg) ? `AI: ${cfg.provider} / ${cfg.model}` : 'AI: not configured yet (copy config.example.json to config.json). The runner still works.');
});
