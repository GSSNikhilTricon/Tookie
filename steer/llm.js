// Model-agnostic LLM access. No SDKs: plain HTTP to one of two API shapes.
//
//   provider "openai"    -> any OpenAI-compatible Chat Completions endpoint:
//                           OpenAI, Azure OpenAI, Groq, OpenRouter, Together,
//                           Gemini (OpenAI-compatible endpoint), Ollama, LM Studio...
//   provider "anthropic" -> Anthropic Messages API
//
// Configure with config.json (see config.example.json) or environment variables:
//   STEER_PROVIDER, STEER_MODEL, STEER_API_KEY, STEER_BASE_URL, STEER_JSON_MODE

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export function loadConfig() {
  let file = {};
  const p = path.join(here, 'config.json');
  if (fs.existsSync(p)) file = JSON.parse(fs.readFileSync(p, 'utf8'));
  const env = process.env;
  return {
    provider: env.STEER_PROVIDER || file.provider || '',
    model: env.STEER_MODEL || file.model || '',
    apiKey: env.STEER_API_KEY || file.apiKey || '',
    baseUrl: env.STEER_BASE_URL || file.baseUrl || '',
    jsonMode: (env.STEER_JSON_MODE || String(file.jsonMode ?? 'true')) !== 'false',
    timeoutMs: Number(env.STEER_TIMEOUT_MS || file.timeoutMs || 60000),
  };
}

export function isConfigured(cfg = loadConfig()) {
  return ['openai', 'anthropic'].includes(cfg.provider) && !!cfg.model;
}

class LlmError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function friendlyError(err) {
  const status = err?.status && err.status < 600 ? err.status : 500;
  const msg = String(err?.message || '');
  if (status === 429) return { status: 429, message: 'The AI is busy, try again in a few seconds.' };
  if (status === 401 || status === 403) return { status, message: 'AI authentication failed. Check the API key in config.json.' };
  if (status === 504) return { status: 504, message: 'The AI took too long to respond. Try again in a moment.' };
  if (status === 503 && /not configured|no model/i.test(msg)) return { status: 503, message: msg };
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|network/i.test(msg)) {
    return { status: 503, message: 'Could not reach the AI service. Check your connection and try again.' };
  }
  if (status >= 500 && status <= 503) return { status, message: 'The AI service is temporarily unavailable. Try again in a few seconds.' };
  return { status, message: 'The AI ran into a problem. Try again in a moment.' };
}

// Retries rate limits (429), waiting as long as the provider suggests.
async function post(url, headers, body, timeoutMs, attempt = 0) {
  try {
    return await postOnce(url, headers, body, timeoutMs);
  } catch (err) {
    if (err.status !== 429 || attempt >= 4) throw err;
    const hinted = Number((String(err.message).match(/try again in ([\d.]+)\s*(ms|s)/i) || [])[1]);
    const unit = (String(err.message).match(/try again in [\d.]+\s*(ms|s)/i) || [])[1];
    const waitMs = Number.isFinite(hinted) ? (unit === 'ms' ? hinted : hinted * 1000) + 500 : 5000 * (attempt + 1);
    console.log(`  rate limited; retrying in ${Math.round(waitMs / 100) / 10}s`);
    await new Promise((r) => setTimeout(r, waitMs));
    return post(url, headers, body, timeoutMs, attempt + 1);
  }
}

async function postOnce(url, headers, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: controller.signal });
    const text = await res.text();
    if (!res.ok) throw new LlmError(`Model API returned ${res.status}: ${text.slice(0, 400)}`, res.status);
    return JSON.parse(text);
  } catch (err) {
    if (err.name === 'AbortError') throw new LlmError(`Model API timed out after ${timeoutMs} ms`, 504);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// One completion. messages: [{role: 'user'|'assistant', content: string}]
// Returns { text, usage, ms }.
export async function complete({ system, messages, json = false, maxTokens = 2000 }, cfg = loadConfig()) {
  if (!isConfigured(cfg)) throw new LlmError('No model configured. Set provider and model in config.json.', 503);
  const started = Date.now();

  if (cfg.provider === 'anthropic') {
    const data = await post(
      `${(cfg.baseUrl || 'https://api.anthropic.com').replace(/\/$/, '')}/v1/messages`,
      { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
      { model: cfg.model, max_tokens: maxTokens, system, messages },
      cfg.timeoutMs,
    );
    if (data.stop_reason === 'refusal') throw new LlmError('The model declined this request.', 422);
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    return { text, usage: data.usage, ms: Date.now() - started };
  }

  // OpenAI-compatible
  const body = { model: cfg.model, messages: [{ role: 'system', content: system }, ...messages] };
  if (json && cfg.jsonMode) body.response_format = { type: 'json_object' };
  const data = await post(
    `${(cfg.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`,
    cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {},
    body,
    cfg.timeoutMs,
  );
  const text = data.choices?.[0]?.message?.content ?? '';
  return { text, usage: data.usage, ms: Date.now() - started };
}

// Pulls the first JSON object out of a model reply (tolerates code fences and chatter).
export function parseJson(text) {
  const cleaned = String(text).replace(/```(?:json)?/gi, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('No JSON object in model reply');
  return JSON.parse(cleaned.slice(start, end + 1));
}

// Asks for JSON and retries once if the reply doesn't parse.
export async function completeJson(request, cfg = loadConfig()) {
  const first = await complete({ ...request, json: true }, cfg);
  try {
    return { data: parseJson(first.text), ms: first.ms, usage: first.usage };
  } catch {
    const retry = await complete({
      ...request,
      json: true,
      messages: [...request.messages, { role: 'assistant', content: first.text }, { role: 'user', content: 'That was not valid JSON. Reply again with only the JSON object.' }],
    }, cfg);
    return { data: parseJson(retry.text), ms: first.ms + retry.ms, usage: retry.usage };
  }
}
