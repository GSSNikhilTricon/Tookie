/* Steer widget: chat panel + workflow runner.
 *
 * Add to any page with one tag:
 *   <script src="http://localhost:4400/steer.js" defer></script>
 *
 * The runner executes workflow docs (JSON) step by step. Its progress lives in
 * sessionStorage, so a step that loads a new page is resumed on that page.
 * It never performs a step marked "irreversible": it highlights it and waits
 * for the user to click.
 */
(() => {
  'use strict';
  if (window.__steerLoaded) return;
  window.__steerLoaded = true;

  const BASE = new URL(document.currentScript.src).origin;
  const STEP_DELAY = 450;          // pause between steps so people can follow along
  const FIND_TIMEOUT = 8000;       // how long to wait for an element or URL
  const KEY = { run: 'steer.run', chat: 'steer.chat', open: 'steer.open', wide: 'steer.wide', pos: 'steer.pos', size: 'steer.size', user: 'steer.user', program: 'steer.program', pins: 'steer.pins' };
  const USERS = [{ name: 'Emily Chen', role: 'employee' }, { name: 'Raj Patel', role: 'employee' }, { name: 'Marcus Reed', role: 'employee' }, { name: 'Laura Brennan', role: 'owner' }];

  // ---------- storage ----------
  const load = (k, fallback = null) => {
    try { return JSON.parse(sessionStorage.getItem(k)) ?? fallback; } catch { return fallback; }
  };
  const save = (k, v) => { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };
  const loadL = (k, fallback = null) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
  const saveL = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- templates and dates ----------
  function isoDate(d) { return d.toISOString().slice(0, 10); }
  // "+7d" = 7 days from today, "+3wd" = 3 weekdays from today (for examples)
  function resolveRelative(value) {
    if (typeof value !== 'string') return value;
    const m = value.match(/^\+(\d+)(d|wd)$/);
    if (!m) return value;
    const d = new Date();
    let n = Number(m[1]);
    if (m[2] === 'd') { d.setDate(d.getDate() + n); return isoDate(d); }
    while (n > 0) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) n--; }
    return isoDate(d);
  }
  function resolveParams(params) {
    const out = {};
    for (const [k, v] of Object.entries(params || {})) {
      out[k] = Array.isArray(v) ? v.map((row) => (typeof row === 'object' ? { ...row } : row)) : resolveRelative(v);
    }
    return out;
  }
  function fillTemplate(text, ctx) {
    return String(text ?? '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, path) => {
      const value = path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
      return value == null ? '' : String(value);
    });
  }

  // Turns a workflow doc + values into a flat list of concrete steps.
  function expandSteps(workflow, params) {
    const out = [];
    const add = (step, ctx) => {
      const s = { ...step };
      for (const key of ['target', 'value', 'to', 'label', 'failMessage', 'fileName']) if (s[key] != null) s[key] = fillTemplate(s[key], ctx);
      if (s.optional && !String(s.value ?? '').trim()) return; // optional step with no value: skip
      out.push(s);
    };
    for (const step of workflow.steps) {
      if (step.repeat) {
        const items = params[step.repeat] || [];
        items.forEach((item, index) => {
          for (const sub of step.steps) {
            if (sub.onlyIfIndexAbove != null && index <= sub.onlyIfIndexAbove) continue;
            add(sub, { ...params, item, index, number: index + 1 });
          }
        });
      } else {
        add(step, params);
      }
    }
    return out;
  }

  // ---------- DOM helpers for the host page ----------
  const isVisible = (el) => !!el && (el.offsetParent !== null || el.getClientRects().length > 0);

  async function find(selector, timeout = FIND_TIMEOUT) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const el = [...document.querySelectorAll(selector)].find(isVisible);
      if (el) return el;
      await sleep(150);
    }
    return null;
  }

  async function waitUntil(check, timeout = FIND_TIMEOUT) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (check()) return true;
      await sleep(150);
    }
    return check();
  }

  function highlight(el, color = '#1f5eff') {
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const prev = el.style.outline;
    el.style.outline = `3px solid ${color}`;
    el.style.outlineOffset = '2px';
    setTimeout(() => { el.style.outline = prev; }, 1200);
  }

  function setNativeValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function matchOption(select, wanted) {
    const w = String(wanted).trim().toLowerCase();
    const opts = [...select.options].filter((o) => o.value !== '');
    return opts.find((o) => o.value.toLowerCase() === w)
      || opts.find((o) => o.text.trim().toLowerCase() === w)
      || opts.find((o) => o.text.trim().toLowerCase().startsWith(w))
      || null;
  }

  // Error boxes the host app shows (Acme Lending uses .alert.error).
  function visibleAppError() {
    const el = [...document.querySelectorAll('.alert.error, [role="alert"].error')].find((e) => !e.hidden && isVisible(e));
    return el ? el.innerText.trim().slice(0, 400) : null;
  }

  // ---------- runner ----------
  class StepFailure extends Error {}

  async function perform(step) {
    switch (step.action) {
      case 'navigate':
        location.assign(step.to);
        await sleep(10000); // page unloads; the next page resumes the run
        return;
      case 'waitFor':
        return;
      case 'fill': {
        const el = await find(step.target);
        if (!el) throw new StepFailure(step.failMessage || `Couldn't find the field for "${step.label}" (${step.target}).`);
        highlight(el);
        el.focus();
        setNativeValue(el, step.value);
        return;
      }
      case 'select': {
        const el = await find(step.target);
        if (!el) throw new StepFailure(step.failMessage || `Couldn't find the dropdown for "${step.label}" (${step.target}).`);
        const option = matchOption(el, step.value);
        if (!option) {
          const choices = [...el.options].filter((o) => o.value).map((o) => o.text).join(', ');
          throw new StepFailure(`"${step.value}" isn't an option here. Options: ${choices}.`);
        }
        highlight(el);
        el.value = option.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      case 'check': {
        // value "false" unticks; anything else ticks
        const el = await find(step.target);
        if (!el) throw new StepFailure(step.failMessage || `Couldn't find the checkbox for "${step.label}" (${step.target}).`);
        const want = String(step.value ?? 'true').toLowerCase() !== 'false';
        highlight(el);
        if (el.checked !== want) el.click();
        return;
      }
      case 'upload': {
        // Attaches a small placeholder file so file inputs can be tested without real documents.
        const el = await find(step.target);
        if (!el) throw new StepFailure(step.failMessage || `Couldn't find the file field for "${step.label}" (${step.target}).`);
        const name = step.fileName || 'document.pdf';
        const transfer = new DataTransfer();
        transfer.items.add(new File([`Placeholder for ${name}, attached by Steer.`], name, { type: name.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream' }));
        highlight(el.closest('label') || el);
        el.files = transfer.files;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      case 'click':
      case 'clickFirst': {
        const el = await find(step.target);
        if (!el) throw new StepFailure(step.failMessage || `Couldn't find "${step.label}" (${step.target}).`);
        if (el.disabled) throw new StepFailure(`"${step.label}" is disabled on this page.`);
        highlight(el);
        await sleep(250);
        el.click();
        return;
      }
      case 'check': {
        const el = await find(step.target);
        if (!el) throw new StepFailure(step.failMessage || `Couldn't find "${step.label}" (${step.target}).`);
        highlight(el);
        const wanted = step.value === false || step.value === 'no' || step.value === 'false' ? false : true;
        if (el.checked !== wanted) {
          el.checked = wanted;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.dispatchEvent(new Event('click', { bubbles: true }));
        }
        return;
      }
      case 'upload': {
        const el = await find(step.target);
        if (!el) throw new StepFailure(step.failMessage || `Couldn't find upload input "${step.label}" (${step.target}).`);
        highlight(el);
        const fileName = step.value || 'document.pdf';
        try {
          const file = new File(['placeholder'], fileName, { type: 'application/pdf' });
          const dt = new DataTransfer();
          dt.items.add(file);
          el.files = dt.files;
        } catch {
          Object.defineProperty(el, 'files', { value: [{ name: fileName }], configurable: true });
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(300);
        return;
      }
      default:
        throw new StepFailure(`Unknown step action "${step.action}".`);
    }
  }

  // Checks that a step did what it should. Runs on the same page, or on the
  // next page if the step navigated.
  async function verify(step) {
    if (step.action === 'navigate') {
      const ok = await waitUntil(() => location.pathname === new URL(step.to, location.origin).pathname);
      if (!ok) throw new StepFailure(`Expected to be on ${step.to}, but the page is ${location.pathname}.`);
    }
    if (step.action === 'waitFor') {
      const el = await find(step.target);
      if (!el) throw new StepFailure(step.failMessage || `"${step.label}" didn't appear (${step.target}).`);
    }
    if (step.action === 'fill' || step.action === 'select') {
      const el = await find(step.target, 2000);
      const expected = step.action === 'select' ? matchOption(el, step.value)?.value : step.value;
      if (!el || el.value !== expected) throw new StepFailure(`"${step.label}" didn't keep its value (got "${el ? el.value : 'nothing'}").`);
    }
    if (step.action === 'check') {
      const el = await find(step.target, 2000);
      const wanted = step.value === false || step.value === 'no' || step.value === 'false' ? false : true;
      if (!el || el.checked !== wanted) throw new StepFailure(`"${step.label}" was not checked.`);
    }
    const ex = step.expect || {};
    if (ex.urlMatches) {
      const re = new RegExp(ex.urlMatches);
      const ok = await waitUntil(() => re.test(location.pathname));
      if (!ok) throw new StepFailure(step.failMessage || visibleAppError() || `Expected the page to change after "${step.label}", but it stayed on ${location.pathname}.`);
    }
    if (ex.visible) {
      const el = await find(ex.visible);
      if (!el) throw new StepFailure(step.failMessage || `Expected ${ex.visible} to appear after "${step.label}".`);
    }
    await sleep(150);
    const appError = visibleAppError();
    if (appError) throw new StepFailure(`The app reported a problem: ${appError}`);
  }

  function logStep(run, index, status, message) {
    run.log[index] = { status, message: message || '' };
  }

  async function runLoop() {
    let run = load(KEY.run);
    while (run && run.status === 'running') {
      if (run.index >= run.steps.length) {
        run.status = 'done';
        break;
      }
      const step = run.steps[run.index];

      if (step.irreversible) {
        const el = await find(step.target);
        if (!el) {
          run.status = 'failed';
          logStep(run, run.index, 'failed', `Couldn't find "${step.label}" (${step.target}).`);
          break;
        }
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.style.outline = '3px solid #e8a300';
        el.style.outlineOffset = '3px';
        run.status = 'awaiting_user';
        logStep(run, run.index, 'awaiting', `Review the page, then click "${el.innerText.trim() || step.label}" yourself.`);
        save(KEY.run, run);
        // Never cover the button the person has to click: collapse the panel if it overlaps.
        await sleep(400);
        const a = el.getBoundingClientRect();
        const b = panel.getBoundingClientRect();
        if (!panel.hidden && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) {
          panel.hidden = true;
          save(KEY.open, false);
        }
        render();
        el.addEventListener('click', () => {
          const r = load(KEY.run);
          if (!r || r.status !== 'awaiting_user') return;
          r.status = 'submitted';
          logStep(r, r.index, 'done', 'Clicked by you.');
          save(KEY.run, r);
          render();
        }, { once: true });
        return;
      }

      try {
        if (run.phase !== 'doing') {
          run.phase = 'doing';
          logStep(run, run.index, 'running');
          save(KEY.run, run);
          render();
          await perform(step);
        }
        await verify(step);
        logStep(run, run.index, 'done');
        run.index += 1;
        run.phase = 'ready';
        save(KEY.run, run);
        render();
        await sleep(STEP_DELAY);
      } catch (err) {
        run.status = 'failed';
        logStep(run, run.index, 'failed', err instanceof StepFailure ? err.message : `Unexpected error: ${err.message}`);
        break;
      }
      run = load(KEY.run); // the user may have pressed Stop
    }
    if (run) save(KEY.run, run);
    render();
  }

  // ---------- chat-mode runner ----------
  function getPathValue(obj, path) {
    if (!obj || !path) return undefined;
    return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
  }

  function interpolate(template, ctx) {
    if (typeof template === 'string') {
      return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, path) => {
        const v = getPathValue(ctx, path);
        return v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
      });
    }
    if (Array.isArray(template)) return template.map((item) => interpolate(item, ctx));
    if (template && typeof template === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(template)) {
        if (typeof v === 'string' && v.startsWith('{{') && v.endsWith('}}')) {
          const key = v.slice(2, -2).trim();
          out[k] = getPathValue(ctx, key) ?? interpolate(v, ctx);
        } else {
          out[k] = interpolate(v, ctx);
        }
      }
      return out;
    }
    return template;
  }

  async function runApiWorkflow(workflow, params) {
    const ctx = { ...resolveParams(params) };
    const hostOrigin = location.origin;
    const fetchHost = async (method, path, body) => {
      const res = await fetch(`${hostOrigin}${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || `API ${method} ${path} failed (${res.status})`);
      return data;
    };

    const doFind = (findRule) => {
      const list = getPathValue(ctx, findRule.from) || [];
      const match = list.find((item) => {
        for (const [k, expectedPattern] of Object.entries(findRule.where || {})) {
          const expected = interpolate(expectedPattern, ctx).trim().toLowerCase();
          const actual = String(getPathValue(item, k) || '').trim().toLowerCase();
          if (!actual.includes(expected) && !expected.includes(actual)) return false;
        }
        return true;
      });
      if (!match) throw new Error(`No loan found matching "${interpolate(Object.values(findRule.where || {})[0] || '', ctx)}".`);
      ctx[findRule.as] = match;
    };

    if (workflow.find) doFind(workflow.find);

    for (const call of workflow.calls || []) {
      if (call.find) {
        doFind(call.find);
        continue;
      }
      if (call.onlyIf && !interpolate(call.onlyIf, ctx).trim()) continue;
      const url = interpolate(call.path, ctx);
      const body = call.body ? interpolate(call.body, ctx) : undefined;
      const res = await fetchHost(call.method || 'GET', url, body);
      if (call.as) ctx[call.as] = res;
    }

    if (workflow.verify) {
      const verifyUrl = interpolate(workflow.verify.path, ctx);
      const res = await fetchHost(workflow.verify.method || 'GET', verifyUrl);
      if (workflow.verify.as) ctx[workflow.verify.as] = res;
    }

    return renderApiResult(workflow, ctx, params);
  }

  function renderApiResult(workflow, ctx, params) {
    const show = workflow.show || {};
    const title = show.title ? interpolate(show.title, ctx) : workflow.name;
    let content = '';

    if (show.card) {
      const cardObj = getPathValue(ctx, show.card);
      if (cardObj) {
        const rows = (show.fields || []).map((f) => {
          let val = interpolate(f.value, ctx);
          if (f.pill) val = `<span class="status ${['Paid', 'Satisfied', 'Approved', 'Clear to close', 'Funded'].includes(val) ? 'done' : 'running'}">${esc(val)}</span>`;
          return `<dt>${esc(f.label)}</dt><dd>${val}</dd>`;
        }).join('');
        content = `<dl class="kv">${rows}</dl>`;
      }
    } else if (show.table) {
      let rawData = getPathValue(ctx, show.table);
      let list = [];
      if (rawData && typeof rawData === 'object' && !Array.isArray(rawData)) {
        list = Object.entries(rawData).map(([category, amount]) => ({ category, amount }));
      } else if (Array.isArray(rawData)) {
        list = rawData;
      }
      if (show.filter) {
        list = list.filter((item) => {
          for (const [k, v] of Object.entries(show.filter)) {
            if (String(item[k]).toLowerCase() !== String(v).toLowerCase()) return false;
          }
          return true;
        });
      }
      if (!list.length) {
        content = `<div style="color:#5d6878;font-size:13px">${esc(show.emptyMessage || 'No records found.')}</div>`;
      } else {
        const cols = show.columns || [];
        const ths = cols.map((c) => `<th>${esc(c.label)}</th>`).join('');
        const trs = list.slice(0, 10).map((row) => {
          const tds = cols.map((c) => {
            let val = getPathValue(row, c.key) ?? '';
            if (c.money) val = (typeof val === 'number' || !isNaN(Number(val))) && String(val).trim() !== '' ? `$${Math.round(Number(val)).toLocaleString('en-US')}` : val;
            if (c.pill) val = `<span class="status ${['Paid', 'Satisfied', 'Approved', 'Clear to close', 'Funded'].includes(val) ? 'done' : 'running'}">${esc(val)}</span>`;
            else val = esc(val);
            return `<td>${val}</td>`;
          }).join('');
          return `<tr>${tds}</tr>`;
        }).join('');
        const countNote = list.length > 10 ? `<div style="font-size:11px;color:#5d6878;margin-top:4px">Showing 10 of ${list.length} records</div>` : '';
        content = `<table class="wf-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>${countNote}`;
      }
    }

    const showPageBtn = workflow.steps && workflow.steps.length
      ? `<div style="margin-top:10px;padding-top:8px;border-top:1px solid #eef0f3"><button class="b" data-show-page="${esc(workflow.id)}" data-proposal-params='${esc(JSON.stringify(params))}'>Show me on the page</button></div>`
      : '';

    return `<div class="card result-card"><h4>${esc(title)}</h4>${content}${showPageBtn}</div>`;
  }

  function startRun(workflow, params) {
    const resolved = resolveParams(params);
    const steps = expandSteps(workflow, resolved);
    save(KEY.run, { workflowId: workflow.id, name: workflow.name, params: resolved, steps, index: 0, phase: 'ready', status: 'running', log: [], startedAt: Date.now() });
    render();
    runLoop();
  }

  // ---------- chat mode: API runner ----------
  // Runs a workflow's `calls` against the host app's own API (same origin, so
  // the user's session and permissions apply). Nothing navigates. A write is
  // only reported as done once its `verify` calls read the change back.
  const getPath = (obj, p) => String(p || '').split('.').filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), obj);
  function fillDeep(v, ctx) {
    if (typeof v === 'string') {
      const whole = v.match(/^\{\{\s*([\w.]+)\s*\}\}$/); // keep non-string values intact
      if (whole) { const x = getPath(ctx, whole[1]); return x == null ? '' : x; }
      return fillTemplate(v, ctx);
    }
    if (Array.isArray(v)) return v.map((x) => fillDeep(x, ctx));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillDeep(x, ctx)]));
    return v;
  }
  const norm = (s) => String(s ?? '').trim().toLowerCase();
  // Exact (case-insensitive) matches first; otherwise "contains", so "Priya" finds "Priya Shah".
  function matchWhere(list, where, ctx) {
    const conds = Object.entries(fillDeep(where, ctx)).filter(([, v]) => norm(v) !== '');
    const exact = list.filter((r) => conds.every(([p, v]) => norm(getPath(r, p)) === norm(v)));
    if (exact.length) return exact;
    return list.filter((r) => conds.every(([p, v]) => norm(getPath(r, p)).includes(norm(v))));
  }

  // Aggregation for dashboards: group a list and compute count/sum/avg/min/max,
  // all in code (the model never does arithmetic). Spec:
  // { from, unwind?, where?, groupBy?, metrics: { name: { op, path?, where? } }, sort?, as }
  const num = (v) => { const n = Number(String(v ?? '').replace(/[$,]/g, '')); return isNaN(n) ? 0 : n; };
  const keep = (rows, where) => {
    const conds = Object.entries(where || {}).filter(([, v]) => norm(v) !== '' && norm(v) !== 'all');
    return rows.filter((r) => conds.every(([p, v]) => [].concat(v).some((x) => norm(getPath(r, p)) === norm(x))));
  };
  function aggregate(spec, ctx) {
    let rows = getPath(ctx, spec.from);
    if (!Array.isArray(rows)) throw new CallFailure(`Expected a list at "${spec.from}".`);
    if (spec.unwind) rows = rows.flatMap((p) => (getPath(p, spec.unwind) || []).map((c) => ({ ...c, parent: p })));
    rows = keep(rows, fillDeep(spec.where || {}, ctx));
    const calc = (list) => Object.fromEntries(Object.entries(spec.metrics || { count: { op: 'count' } }).map(([name, m]) => {
      const sub = keep(list, fillDeep(m.where || {}, ctx));
      const vals = sub.map((r) => num(getPath(r, m.path)));
      const v = m.op === 'sum' ? vals.reduce((a, b) => a + b, 0)
        : m.op === 'avg' ? (vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0)
        : m.op === 'min' ? (vals.length ? Math.min(...vals) : 0)
        : m.op === 'max' ? (vals.length ? Math.max(...vals) : 0)
        : sub.length;
      return [name, v];
    }));
    const total = calc(rows);
    const used = Object.values(fillDeep(spec.where || {}, ctx)).map((v) => String(v ?? '').trim()).filter((v) => v && norm(v) !== 'all');
    ctx[spec.as + 'Filters'] = used.length ? ' · ' + used.join(', ') : '';
    if (!spec.groupBy) return total;
    // groupBy is a path, or { on: "{{param}}", paths: { Label: path } } so the user can pick the breakdown
    const g = spec.groupBy;
    if (typeof g === 'object') ctx[spec.as + 'By'] = Object.keys(g.paths).find((k) => norm(k) === norm(fillTemplate(g.on, ctx))) || Object.keys(g.paths)[0];
    const by = typeof g === 'string' ? fillTemplate(g, ctx) : (g.paths[Object.keys(g.paths).find((k) => norm(k) === norm(fillTemplate(g.on, ctx)))] || Object.values(g.paths)[0]);
    const groups = new Map();
    for (const r of rows) { const k = String(getPath(r, by) ?? '—') || '—'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    const pickMap = (o) => (o && typeof o === 'object' ? (o.paths[Object.keys(o.paths).find((k) => norm(k) === norm(fillTemplate(o.on, ctx)))] || Object.values(o.paths)[0]) : o);
    const sortKey = pickMap(spec.sort) || Object.keys(spec.metrics || { count: 1 })[0];
    const out = [...groups].map(([group, list]) => ({ group, ...calc(list) })).sort((a, b) => b[sortKey] - a[sortKey]);
    out.total = total;
    return out;
  }

  class CallFailure extends Error {}
  class ChoiceNeeded extends Error {}

  async function appCall(method, path, body) {
    let res;
    try {
      res = await fetch(path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    } catch (e) { throw new CallFailure(`Couldn't reach the app (${method} ${path}).`); }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const details = data && Array.isArray(data.errors) ? ' ' + data.errors.map((e) => (typeof e === 'string' ? e : e.message || JSON.stringify(e))).join(' ') : '';
      throw new CallFailure(`The app said: ${(data && data.message) || `${res.status} ${res.statusText}`}${details}`);
    }
    return data;
  }

  async function runItems(items, ctx, live) {
    for (const item of items || []) {
      const entry = { label: fillTemplate(item.label || (item.aggregate ? `Summarize ${item.aggregate.as}` : item.find ? `Find ${item.find.as}` : `${item.method} ${item.path}`), ctx), status: 'running' };
      live.log.push(entry);
      renderSoon();
      try {
        if (item.aggregate) {
          const res = aggregate(item.aggregate, ctx);
          ctx[item.aggregate.as] = res;
          if (Array.isArray(res)) ctx[item.aggregate.as + 'Total'] = res.total;
        } else if (item.find) {
          const f = item.find;
          const list = getPath(ctx, f.from);
          if (!Array.isArray(list)) throw new CallFailure(`Expected a list at "${f.from}".`);
          const picked = ctx.__pick && ctx.__pick[f.as];
          let matches = picked ? list.filter((r) => String(r.id) === String(picked)) : matchWhere(list, f.where || {}, ctx);
          if (!matches.length) throw new CallFailure(fillTemplate(f.failMessage, ctx) || `Nothing matched in ${f.from}.`);
          if (matches.length > 1) {
            throw Object.assign(new ChoiceNeeded(`More than one match. Which one did you mean?`), {
              as: f.as,
              options: matches.slice(0, 8).map((r) => ({ id: r.id, label: f.option ? fillTemplate(f.option, r) : String(r.id) })),
            });
          }
          ctx[f.as] = matches[0];
        } else {
          const method = (item.method || 'GET').toUpperCase();
          const path = fillTemplate(item.path, ctx);
          const body = item.body ? fillDeep(item.body, ctx) : undefined;
          const data = await appCall(method, path, body);
          if (item.as) ctx[item.as] = data;
        }
        entry.status = 'done';
      } catch (err) {
        entry.status = err instanceof ChoiceNeeded ? 'done' : 'failed'; // the reason is shown once, under the steps
        throw err;
      } finally {
        renderSoon();
      }
    }
  }

  function formatValue(v, format) {
    if (v == null || v === '') return '';
    if (format === 'money' && !isNaN(Number(v))) return '$' + Number(v).toLocaleString('en-US');
    if (format === 'date' && !isNaN(Date.parse(v))) return String(v).slice(0, 10);
    if (Array.isArray(v)) return v.length + ' items';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  }

  // Turns the `show` spec into plain data (stored in the chat, rendered by resultCard).
  function buildResult(wf, ctx) {
    const show = wf.show || {};
    const title = fillTemplate(show.title || wf.name, ctx).replace(/^All /, '').trim().replace(/^./, (c) => c.toUpperCase());
    const link = show.link ? fillTemplate(show.link, ctx) : '';
    const tiles = (show.tiles || []).map((t) => ({ label: fillTemplate(t.label, ctx), value: formatValue(t.template ? fillTemplate(t.template, ctx) : getPath(ctx, t.path), t.format) || '0' }));
    if (show.table) {
      let rows = getPath(ctx, show.table);
      if (!Array.isArray(rows)) rows = [];
      const filter = Object.entries(fillDeep(show.filter || {}, ctx)).filter(([, v]) => norm(v) && norm(v) !== 'all');
      rows = rows.filter((r) => filter.every(([p, v]) => norm(getPath(r, p)) === norm(v)));
      const columns = (show.columns || []).map((c) => (typeof c === 'string' ? { label: c, path: c } : c));
      return {
        type: 'table', title, link, tiles,
        empty: fillTemplate(show.empty || 'Nothing to show.', ctx).replace(/\s+/g, ' '),
        columns: columns.map((c) => ({ label: fillTemplate(c.label, ctx), pill: !!c.pill, bar: c.bar ? Math.max(1, ...rows.map((r) => num(getPath(r, c.path)))) : 0 })),
        raw: rows.map((r) => columns.map((c) => (c.bar ? num(getPath(r, c.path)) : 0))),
        rows: rows.map((r) => columns.map((c) => formatValue(c.template ? fillTemplate(c.template, r) : getPath(r, c.path), c.format))),
      };
    }
    if (show.card) {
      const rec = getPath(ctx, show.card) || {};
      return {
        type: 'card', title, link,
        fields: (show.fields || []).map((fd) => {
          const src = fd.from === 'root' ? ctx : rec;
          return { label: fd.label, pill: !!fd.pill, value: formatValue(fd.template ? fillTemplate(fd.template, src) : getPath(src, fd.path), fd.format) };
        }).filter((fd) => fd.value !== ''),
      };
    }
    return { type: 'card', title, link, tiles, fields: [] };
  }

  const renderSoon = () => render();
  let apiRun = null; // the call run currently in progress (live view)
  async function startApiRun(workflow, params, pick) {
    const resolved = resolveParams(params);
    const ctx = { ...resolved, __pick: pick || {} };
    apiRun = { name: workflow.name, kind: workflow.kind || 'write', log: [] };
    render();
    const entry = { role: 'apirun', workflowId: workflow.id, params: resolved, name: workflow.name, kind: apiRun.kind };
    try {
      await runItems(workflow.calls, ctx, apiRun);
      if (workflow.verify) {
        try {
          await runItems(workflow.verify.calls, ctx, apiRun);
        } catch (err) {
          throw new CallFailure(`The change was sent, but I couldn't confirm it by reading it back: ${err.message} Check the page before trying again.`);
        }
      }
      entry.status = 'done';
      entry.result = buildResult(workflow, ctx);
    } catch (err) {
      if (err instanceof ChoiceNeeded) {
        entry.status = 'choose';
        entry.message = err.message;
        entry.choice = { as: err.as, options: err.options, pick: pick || {} };
      } else {
        entry.status = 'failed';
        entry.message = err instanceof CallFailure ? err.message : `Unexpected error: ${err.message}`;
      }
    }
    entry.log = apiRun.log;
    apiRun = null;
    pushChat(entry);
  }

  // Re-runs a read workflow without touching the chat (used by pinned dashboards).
  async function runRead(workflow, params) {
    const ctx = { ...resolveParams(params), __pick: {} };
    await runItems(workflow.calls, ctx, { log: [] });
    return buildResult(workflow, ctx);
  }

  // ---------- pinned dashboards ----------
  // A pin stores only the workflow id and its params, never the data,
  // so every view of the dashboard is fetched live.
  const pins = () => loadL(KEY.pins, []);
  const pinKey = (id, params) => id + ':' + JSON.stringify(params || {});
  let showDash = false;
  const dashData = {}; // pin id -> { status, result, message, at }
  async function refreshPin(p) {
    const wf = workflows.find((w) => w.id === p.workflowId);
    if (!wf) { dashData[p.id] = { status: 'failed', message: 'This workflow no longer exists.' }; return render(); }
    dashData[p.id] = { ...(dashData[p.id] || {}), status: 'loading' };
    render();
    try {
      dashData[p.id] = { status: 'done', result: await runRead(wf, p.params), at: new Date().toISOString() };
    } catch (err) {
      dashData[p.id] = { status: 'failed', message: err.message };
    }
    render();
  }
  const refreshAll = () => Promise.all(pins().map(refreshPin));
  function dashView() {
    const list = pins();
    const head = `<div class="dhead"><div><h3>My dashboard</h3><div class="mini">Live from Acme. Pin any chart from the chat to add it here.</div></div>
      <div class="row">${list.length ? '<button class="b" id="dashRefresh">Refresh all</button>' : ''}<button class="b" id="dashClose">Back to chat</button></div></div>`;
    if (!list.length) return head + `<div class="card"><div class="mini">Nothing pinned yet. Ask something like "pipeline by program" or "who has the most open conditions", then click Pin on the result.</div></div>`;
    const cards = list.map((p) => {
      const d = dashData[p.id] || { status: 'loading' };
      const tools = `<div class="ptools"><button class="b s" data-prefresh="${esc(p.id)}" title="Refresh">↻</button><button class="b s" data-unpin="${esc(p.id)}" title="Remove from dashboard">✕</button></div>`;
      if (!d.result) {
        const msg = d.status === 'failed' ? `<div class="mini err">Couldn't load: ${esc(d.message)}</div>` : '<div class="mini">Loading…</div>';
        return `<div class="card result"><div class="top"><h4>${esc(p.title)}</h4>${tools}</div>${msg}</div>`;
      }
      const when = d.status === 'loading' ? 'Refreshing…' : d.status === 'failed' ? `Refresh failed: ${esc(d.message)}` : `Updated ${ago(d.at)}`;
      return resultCard(d.result).replace('</h4>', `</h4>${tools}`).replace(/<\/div>$/, `<div class="mini" style="margin-top:4px">${when}</div></div>`);
    }).join('');
    return head + `<div class="dash">${cards}</div>`;
  }
  function openDash(on) {
    showDash = on;
    $('dashBtn').classList.toggle('active', on);
    if (on) { setWide(true); refreshAll(); }
    render();
  }

  // ---------- backend ----------
  async function api(path, body) {
    const res = await fetch(`${BASE}${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.message || `Request failed (${res.status})`), { data, status: res.status });
    return data;
  }
  let workflows = [];
  let intakeBusy = false;
  let programs = [];
  let apps = [];
  let tray = [];            // files waiting to be read (in memory only)
  let trayOpen = false;
  const curUser = () => load(KEY.user) || USERS[0];
  const refreshApps = () => api('/api/intakes').then((l) => { apps = l; render(); }).catch(() => {});
  const ago = (t) => { const m = Math.round((Date.now() - new Date(t)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

  function trayCard() {
    const sel = load(KEY.program) || 'bridge';
    const prog = programs.find((p) => p.id === sel) || programs[0];
    const choices = programs.map((p) => `<label class="mini" style="display:flex;gap:6px;align-items:flex-start;margin:4px 0;${p.available ? '' : 'opacity:.5'}"><input type="radio" name="prog" data-prog="${esc(p.id)}" ${p.id === sel ? 'checked' : ''} ${p.available ? '' : 'disabled'}><span><b>${esc(p.name)}</b>${p.available ? '' : ' (coming soon)'}<br><span style="color:#5d6878">${esc(p.blurb || '')}</span></span></label>`).join('');
    const hint = prog && prog.documents && prog.documents.length ? `<div style="font-size:12px;color:#5d6878;margin:6px 0">Documents I look for: ${prog.documents.map(esc).join(', ')}.</div>` : '';
    const list = tray.map((f, i) => `<div class="wf"><span>${esc(f.name)}</span><button class="b" data-tray-rm="${i}">Remove</button></div>`).join('') || '<div style="font-size:12px;color:#5d6878">No files yet.</div>';
    return `<div class="card"><h4>New loan from documents</h4><div style="font-size:12px;color:#5d6878;margin-bottom:4px">1. Which loan program?</div>${choices || 'Loading programs…'}${hint}
      <div style="font-size:12px;color:#5d6878;margin:8px 0 4px">2. Add documents (one at a time or several together)</div>${list}
      <div class="row" style="margin-top:8px"><button class="b" data-tray-add="1">Add files</button><button class="b p" data-tray-go="1" ${tray.length && !intakeBusy ? '' : 'disabled'}>Read ${tray.length || ''} document${tray.length === 1 ? '' : 's'}</button><button class="b" data-tray-close="1">Close</button></div></div>`;
  }
  function appsSection() {
    const rows = apps.slice(0, 8).map((a) => `<div class="wf"><span><b>${esc(a.id)}</b> ${esc(a.borrower || 'Unknown')} · ${esc(a.programName || '')}<br><span style="font-size:11px;color:#5d6878">${esc(a.status)}${a.flags ? ` · ${a.flags} flag${a.flags === 1 ? '' : 's'}` : ''} · ${esc((a.createdBy || {}).name || '')} · ${ago(a.createdAt)}</span></span>${a.status === 'review' ? `<button class="b" data-app-open="${esc(a.id)}">Open</button>` : ''}</div>`).join('');
    return `<details><summary>Saved applications (${apps.length})</summary>${rows || '<div style="font-size:12px;color:#5d6878">None yet.</div>'}</details>`;
  }
  function addToTray(list) {
    const files = [...list];
    const bad = files.filter((f) => !/\.(pdf|txt|md)$/i.test(f.name));
    if (bad.length) pushChat({ role: 'note', text: `I can read .pdf, .txt and .md documents (not ${bad.map((f) => f.name).join(', ')}). Scans and photos need OCR, which isn't set up yet.` });
    for (const f of files) if (!bad.includes(f) && !tray.some((t) => t.name === f.name)) tray.push(f);
    trayOpen = true; render();
  }

  // ---------- UI (shadow DOM keeps our styles away from the host page) ----------
  const host = document.createElement('div');
  host.id = 'steer-host';
  document.documentElement.appendChild(host);
  const root = host.attachShadow({ mode: 'open' });

  // A modal <dialog> sits in the browser's top layer and makes the rest of the
  // page inert, which would leave the panel visible but unclickable. While a
  // modal is open, live inside it; move back out when it closes.
  function placeHost() {
    const modal = [...document.querySelectorAll('dialog[open]')].reverse().find((d) => {
      try { return d.matches(':modal'); } catch { return false; }
    });
    const target = modal || document.documentElement;
    if (host.parentNode !== target) target.appendChild(host);
  }
  new MutationObserver(placeHost).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; font-family: Inter, "Segoe UI", system-ui, sans-serif; }
      .fab-wrap { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; display: flex; flex-direction: column; align-items: center; user-select: none; }
      .fab-parabola-svg { width: 96px; height: 26px; margin-bottom: -2px; overflow: visible; cursor: pointer; transition: transform 0.2s ease; }
      .fab-wrap:hover .fab-parabola-svg { transform: translateY(-2px); }
      .fab-parabola-text { font-size: 11px; font-weight: 700; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; letter-spacing: 1.2px; fill: #111827; paint-order: stroke fill; stroke: #ffffff; stroke-width: 3px; stroke-linejoin: round; text-transform: uppercase; }
      .panel.dark ~ .fab-wrap .fab-parabola-text { fill: #f9fafb; stroke: #0f1117; }
      .fab { position: relative; width: 56px; height: 56px; padding: 0; background: #fff; border: 2px solid #111827; border-radius: 50%; cursor: pointer; box-shadow: 0 8px 24px rgba(0,0,0,.25); display: flex; align-items: center; justify-content: center; overflow: visible; transition: transform 0.2s; }
      .fab:hover { transform: scale(1.05); }
      .fab img { width: 100%; height: 100%; object-fit: cover; border-radius: 50%; display: block; }
      .fab-badge { position: absolute; top: -2px; right: -2px; width: 14px; height: 14px; border-radius: 50%; border: 2px solid #fff; background: #1f5eff; }
      .fab-badge.await { background: #d97706; }
      .fab-badge[hidden] { display: none; }
      .panel { position: fixed; right: 20px; bottom: 76px; z-index: 2147483000; width: 400px; max-width: calc(100vw - 40px); height: min(640px, calc(100vh - 110px)); background: #fff; color: #1c2430; border-radius: 14px; box-shadow: 0 20px 60px rgba(0,0,0,.3); display: flex; flex-direction: column; overflow: hidden; font-size: 14px; border: 1px solid #dde1e7; }
      .panel[hidden] { display: none; }
      header { background: #ffffff; color: #0f172a; border-bottom: 1px solid #e2e8f0; padding: 12px 16px; display: flex; justify-content: space-between; align-items: center; cursor: grab; user-select: none; touch-action: none; }
      header.dragging { cursor: grabbing; }
      .hdr-left { display: flex; align-items: center; gap: 10px; }
      .hdr-avatar { width: 32px; height: 32px; border-radius: 50%; overflow: hidden; background: #fff; border: 1.5px solid #e2e8f0; display: flex; align-items: center; justify-content: center; flex-shrink: 0; box-shadow: 0 1px 2px rgba(0,0,0,0.05); }
      .hdr-avatar img { width: 100%; height: 100%; object-fit: cover; }
      .hdr-info b { font-size: 15px; font-weight: 600; color: #0f172a; display: block; line-height: 1.2; }
      header .hbtns { display: flex; gap: 6px; align-items: center; }
      header select#who { background: #f8fafc; color: #334155; border: 1px solid #cbd5e1; border-radius: 6px; padding: 4px 6px; font-size: 12px; max-width: 120px; outline: none; }
      header .b { background: #f8fafc; color: #334155; border: 1px solid #cbd5e1; border-radius: 6px; padding: 5px 9px; font-size: 12px; cursor: pointer; transition: all .15s; }
      header .b:hover { background: #f1f5f9; color: #0f172a; border-color: #94a3b8; }
      header .b.active { background: #2563eb; border-color: #2563eb; color: #fff; }
      header .b.icon-btn { width: 28px; height: 28px; padding: 0; display: flex; align-items: center; justify-content: center; border-radius: 50%; font-size: 13px; color: #64748b; }
      header .b.icon-btn:hover { background: #f1f5f9; color: #0f172a; }
      header .b.icon-btn#close:hover { background: #fee2e2; color: #ef4444; border-color: #fca5a5; }
      .body { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; background: #f7f8fa; }
      
      .msg-bot-row { display: flex; align-items: flex-start; gap: 8px; max-width: 95%; align-self: flex-start; }
      .penguin-avatar { width: 28px; height: 28px; border-radius: 50%; background: #fff; border: 1px solid #dde1e7; flex-shrink: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; margin-top: 2px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
      .penguin-avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
      .msg { padding: 9px 12px; border-radius: 10px; max-width: 92%; line-height: 1.45; white-space: pre-wrap; word-break: break-word; font-size: 14px; }
      .msg.user { background: #1e293b; color: #fff; align-self: flex-end; border-radius: 14px 14px 3px 14px; }
      .msg.bot { background: #fff; border: 1px solid #e3e6eb; color: #1c2430; align-self: flex-start; flex: 1; }
      .msg.note { background: #fff6e0; color: #6b4a00; border: 1px solid #fde68a; border-radius: 10px; align-self: stretch; font-size: 13px; }
      .typing { display: flex; gap: 4px; padding: 8px 12px; background: #fff; border: 1px solid #e3e6eb; border-radius: 10px; }
      .typing span { width: 7px; height: 7px; border-radius: 50%; background: #98a1ae; animation: steer-dot 1s infinite ease-in-out; }
      .typing span:nth-child(2) { animation-delay: .15s; } .typing span:nth-child(3) { animation-delay: .3s; }
      @keyframes steer-dot { 0%, 80%, 100% { opacity: .3; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }
      button:disabled, input:disabled, textarea:disabled { opacity: .6; cursor: progress; }
      .sources { margin-top: 8px; border-top: 1px solid #eef0f3; padding-top: 6px; font-size: 12px; color: #5d6878; }
      .sources q { display: block; margin: 4px 0 0; font-style: italic; }
      .card { background: #fff; border: 1px solid #dde1e7; border-radius: 10px; padding: 12px; color: #1c2430; }
      .card h4 { margin: 0 0 8px; font-size: 14px; color: #1c2430; }
      .kv { display: grid; grid-template-columns: 120px 1fr; gap: 4px 10px; font-size: 13px; margin-bottom: 10px; }
      .kv dt { color: #5d6878; } .kv dd { margin: 0; font-weight: 500; color: #1c2430; }
      .row { display: flex; gap: 8px; flex-wrap: wrap; }
      button.b { border: 1px solid #dde1e7; background: #fff; border-radius: 8px; padding: 7px 12px; font-weight: 600; cursor: pointer; font-size: 13px; color: #1c2430; }
      button.b:hover { background: #f3f4f6; }
      button.p { background: #1f5eff; border-color: #1f5eff; color: #fff; }
      button.p:hover { background: #1749cc; }
      button.d { color: #c62f2f; }
      .steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
      .steps li { display: flex; gap: 8px; align-items: flex-start; }
      .steps .i { width: 18px; text-align: center; flex: none; color: #5d6878; }
      .steps .m { color: #c62f2f; font-size: 12px; margin-top: 2px; }
      .steps .m.a { color: #8a5a00; }
      .steps li.pending { color: #98a1ae; }
      .steps li.running { font-weight: 600; color: #1f5eff; }
      .steps li.done .i { color: #1f8a4c; }
      footer { border-top: 1px solid #e3e6eb; padding: 10px; display: flex; align-items: flex-end; gap: 8px; background: #fff; }
      footer textarea { flex: 1; min-width: 0; border: 1px solid #dde1e7; border-radius: 8px; padding: 9px 11px; font-size: 14px; font-family: inherit; line-height: 1.35; resize: none; overflow-y: hidden; min-height: 38px; max-height: 140px; box-sizing: border-box; background: #fff; color: #1c2430; }
      footer textarea::placeholder { font-size: 13px; color: #8a94a6; }
      #mic { flex: none; padding: 7px 10px; font-size: 15px; line-height: 1; }
      #mic.listening { background: #fdecec; border-color: #c62f2f; color: #c62f2f; animation: steer-pulse 1.2s infinite; }
      @keyframes steer-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(198,47,47,.35); } 50% { box-shadow: 0 0 0 6px rgba(198,47,47,0); } }
      details { font-size: 13px; }
      summary { cursor: pointer; font-weight: 600; color: #5d6878; }
      .wf { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 0; border-bottom: 1px solid #eef0f3; }
      .status { font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: #eef1f5; }
      .status.done, .status.submitted { background: #e7f6ed; color: #1f8a4c; }
      .status.failed { background: #fdecec; color: #c62f2f; }
      .status.awaiting_user { background: #fff6e0; color: #8a5a00; }
      .status.running { background: #e8eeff; color: #1f5eff; }
      .panel.wide { left: 0 !important; top: 0 !important; right: 0 !important; bottom: 0 !important; width: 100vw !important; max-width: 100vw !important; height: 100vh !important; border-radius: 0; }
      .resizer { position: absolute; z-index: 5; touch-action: none; }
      .resizer.n { top: 0; left: 8px; right: 8px; height: 6px; cursor: ns-resize; }
      .resizer.s { bottom: 0; left: 8px; right: 8px; height: 6px; cursor: ns-resize; }
      .resizer.e { top: 8px; bottom: 8px; right: 0; width: 6px; cursor: ew-resize; }
      .resizer.w { top: 8px; bottom: 8px; left: 0; width: 6px; cursor: ew-resize; }
      .resizer.nw { top: 0; left: 0; width: 10px; height: 10px; cursor: nwse-resize; }
      .resizer.ne { top: 0; right: 0; width: 10px; height: 10px; cursor: nesw-resize; }
      .resizer.sw { bottom: 0; left: 0; width: 10px; height: 10px; cursor: nesw-resize; }
      .resizer.se { bottom: 0; right: 0; width: 10px; height: 10px; cursor: nwse-resize; }
      .panel.wide .resizer { display: none; }
      .result { align-self: stretch; }
      .result .top { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
      .result h4 { margin: 0; }
      .tw { overflow-x: auto; border: 1px solid #eef0f3; border-radius: 8px; }
      table.t { width: 100%; border-collapse: collapse; font-size: 12.5px; }
      table.t th { text-align: left; background: #f3f5f8; color: #5d6878; font-weight: 600; padding: 6px 8px; white-space: nowrap; }
      table.t td { padding: 6px 8px; border-top: 1px solid #eef0f3; vertical-align: top; color: #1c2430; }
      .dhead { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; margin-bottom: 12px; }
      .dhead h3 { margin: 0 0 2px; font-size: 16px; }
      .dash { display: grid; grid-template-columns: repeat(auto-fill, minmax(380px, 1fr)); gap: 12px; align-items: start; }
      .dash .card { margin: 0; }
      .ptools { display: flex; gap: 4px; }
      .b.s { padding: 2px 8px; font-size: 12px; }
      .result .top h4 { flex: 1; }
      .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 8px; margin-bottom: 10px; }
      .tile { border: 1px solid #e3e7ee; border-radius: 8px; padding: 8px 10px; background: #fafbfc; }
      .tile .tv { font-size: 17px; font-weight: 700; } .tile .tl { font-size: 11px; color: #5d6878; margin-top: 2px; }
      .bar { position: relative; min-width: 90px; height: 18px; background: #eef1f5; border-radius: 4px; overflow: hidden; }
      .bar span { position: absolute; inset: 0 auto 0 0; background: #c9d8f5; }
      .bar em { position: relative; font-style: normal; font-size: 12px; padding-left: 6px; line-height: 18px; }
      .more { font-size: 12px; color: #5d6878; margin-top: 6px; }
      .pill { display: inline-block; font-size: 11.5px; font-weight: 600; padding: 1px 8px; border-radius: 999px; background: #eef1f5; color: #3b4552; white-space: nowrap; }
      .pill.open, .pill.submitted, .pill.pending, .pill.under-review { background: #fff6e0; color: #8a5a00; }
      .pill.satisfied, .pill.paid, .pill.funded, .pill.approved, .pill.cleared { background: #e7f6ed; color: #1f8a4c; }
      .pill.rejected, .pill.declined, .pill.overdue { background: #fdecec; color: #c62f2f; }
      a.lnk { font-size: 12.5px; color: #1f5eff; font-weight: 600; text-decoration: none; white-space: nowrap; }
      .mini { font-size: 12px; color: #5d6878; }
      .mini.err { color: #c62f2f; font-size: 13px; }
      button.b:disabled { opacity: .5; cursor: default; }
      .field { margin-bottom: 10px; }
      .field label { font-size: 12px; color: #5d6878; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
      .field input, .field select { width: 100%; margin-top: 3px; border: 1px solid #dde1e7; border-radius: 6px; padding: 6px 8px; font-size: 13px; background: #fff; }
      .field.warn input, .field.warn select { border-color: #e0a100; background: #fffaf0; }
      .field.miss input, .field.miss select { border-color: #c62f2f; background: #fff6f6; }
      .quote { font-size: 11px; color: #5d6878; font-style: italic; margin-top: 3px; }
      .tag { font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 999px; background: #eef1f5; color: #5d6878; white-space: nowrap; }
      .tag.ok { background: #e7f6ed; color: #1f8a4c; } .tag.warn { background: #fff6e0; color: #8a5a00; } .tag.miss { background: #fdecec; color: #c62f2f; }
      .panel.drop { outline: 3px dashed #1f5eff; outline-offset: -6px; }
      .chk { border: 1px solid #e3e6eb; border-left-width: 4px; border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; background: #fff; }
      .chk.fail { border-left-color: #c62f2f; background: #fff8f8; } .chk.pass { border-left-color: #1f8a4c; } .chk.unknown { border-left-color: #e0a100; }
      .gl { font-size: 12px; background: #f7f8fa; border-radius: 6px; padding: 8px; margin-top: 4px; line-height: 1.5; }
      .gl mark, .chk mark { background: #ffe58a; padding: 0 2px; border-radius: 2px; }
      .chk summary { font-size: 12px; margin-top: 4px; }

      /* Reference style: luminous thinking orb */
      .thinking-row { display: flex; align-items: flex-start; gap: 12px; align-self: flex-start; max-width: 95%; margin-top: 2px; }
      .thinking-orb { position: relative; width: 30px; height: 30px; flex-shrink: 0; margin-top: 2px; }
      .orb-layer { position: absolute; border-radius: 50%; animation: orb-breathe 2.6s ease-in-out infinite alternate; }
      .orb-1 { width: 22px; height: 22px; top: 0; left: 0; background: radial-gradient(circle at 35% 35%, rgba(59,130,246,0.9), rgba(99,102,241,0.5) 50%, rgba(147,197,253,0.15) 80%, transparent 100%); box-shadow: 0 0 10px rgba(99, 102, 241, 0.35); }
      .orb-2 { width: 20px; height: 20px; bottom: 0; right: 0; background: radial-gradient(circle at 40% 40%, rgba(139,92,246,0.85), rgba(217,70,239,0.45) 50%, rgba(192,132,252,0.1) 80%, transparent 100%); box-shadow: 0 0 10px rgba(217, 70, 239, 0.3); animation-delay: -0.9s; }
      .orb-3 { width: 18px; height: 18px; top: 4px; left: 6px; background: radial-gradient(circle at 45% 45%, rgba(14,165,233,0.9), rgba(99,102,241,0.3) 60%, transparent 100%); animation-delay: -1.8s; }
      @keyframes orb-breathe { 0% { transform: scale(0.9) translate(0, 0); opacity: 0.8; } 100% { transform: scale(1.1) translate(1px, -1px); opacity: 1; } }
      .thinking-meta { flex: 1; }
      .thinking-title { font-size: 14px; font-weight: 600; color: #0f172a; line-height: 1.4; }
      .thread-line { margin-left: 6px; padding-left: 14px; border-left: 1.5px solid #cbd5e1; margin-top: 6px; }
      .thinking-sub { font-size: 13px; color: #64748b; line-height: 1.45; }

      /* Reference style: modern pill input container */
      footer { border-top: 1px solid #e2e8f0; padding: 10px 14px; display: flex; align-items: center; background: #fff; }
      .input-pill { display: flex; flex: 1; align-items: center; background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 28px; padding: 4px 6px 4px 10px; gap: 6px; transition: border-color .2s, box-shadow .2s; }
      .input-pill:focus-within { border-color: #94a3b8; background: #fff; box-shadow: 0 0 0 3px rgba(15, 23, 42, 0.05); }
      .input-pill textarea { flex: 1; min-width: 0; background: transparent; border: none; color: #0f172a; font-size: 14px; font-family: inherit; line-height: 1.35; resize: none; overflow-y: hidden; min-height: 24px; max-height: 120px; padding: 5px 0; outline: none; }
      .input-pill textarea::placeholder { font-size: 13.5px; color: #94a3b8; }
      .attach-btn, .mic-btn { background: transparent; border: none; color: #64748b; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 6px; border-radius: 50%; font-size: 14px; line-height: 1; }
      .attach-btn:hover, .mic-btn:hover { color: #0f172a; }
      .mic-btn.listening { color: #ef4444; animation: steer-pulse 1.2s infinite; }
      .send-btn { width: 32px; height: 32px; border-radius: 50%; background: #0f172a; border: none; color: #fff; cursor: pointer; display: flex; align-items: center; justify-content: center; flex-shrink: 0; transition: background .15s; }
      .send-btn:hover:not(:disabled) { background: #2563eb; }
      .send-btn:disabled { opacity: .4; cursor: not-allowed; }

      /* ---------- Dark mode overrides (active when toggled from navbar) ---------- */
      .panel.dark { background: #0f1115; color: #e5e7eb; border-color: rgba(255,255,255,0.08); box-shadow: 0 24px 64px rgba(0,0,0,.65); }
      .panel.dark header { background: #14171e; border-bottom: 1px solid rgba(255,255,255,0.08); color: #f1f5f9; }
      .panel.dark .hdr-avatar { background: #1c202a; border-color: rgba(255,255,255,0.15); }
      .panel.dark .hdr-info b { color: #f1f5f9; }
      .panel.dark header select#who { background: #1c202a; color: #e2e6ee; border-color: rgba(255,255,255,0.15); }
      .panel.dark header .b { background: rgba(255,255,255,0.05); border-color: rgba(255,255,255,0.12); color: #c0c6d2; }
      .panel.dark header .b:hover { background: #282e3c; color: #fff; border-color: rgba(255,255,255,0.25); }
      .panel.dark header .b.active { background: #2563eb; border-color: #2563eb; color: #fff; }
      .panel.dark header .b.icon-btn { color: #94a3b8; }
      .panel.dark header .b.icon-btn:hover { color: #fff; }
      .panel.dark header .b.icon-btn#close:hover { background: rgba(239, 68, 68, 0.2); color: #fca5a5; border-color: rgba(239, 68, 68, 0.4); }
      .panel.dark .body { background: #0f1115; }
      .panel.dark .penguin-avatar { background: #1c202a; border-color: rgba(255,255,255,0.15); }
      .panel.dark .msg.bot { color: #e2e6ee; }
      .panel.dark .msg.user { background: #21252f; border: 1px solid rgba(255,255,255,0.08); color: #f4f5f8; }
      .panel.dark .msg.note { background: rgba(234, 179, 8, 0.12); border-color: rgba(234, 179, 8, 0.3); color: #fde047; }
      .panel.dark footer { background: #0f1115; border-color: rgba(255,255,255,0.06); }
      .panel.dark .input-pill { background: #181a22; border-color: rgba(255,255,255,0.1); }
      .panel.dark .input-pill textarea { color: #fff; }
      .panel.dark .input-pill textarea::placeholder { color: #6c7382; }
      .panel.dark .attach-btn, .panel.dark .mic-btn { color: #8b92a2; }
      .panel.dark .attach-btn:hover, .panel.dark .mic-btn:hover { color: #fff; }
      .panel.dark .send-btn { background: #2563eb; color: #fff; }
      .panel.dark .card { background: #161820; border-color: rgba(255,255,255,0.08); color: #e2e6ee; }
      .panel.dark .card h4 { color: #fff; }
      .panel.dark .kv dt { color: #8a92a2; }
      .panel.dark .kv dd { color: #f1f3f7; }
      .panel.dark button.b { background: #20242e; border-color: rgba(255,255,255,0.12); color: #e5e9f0; }
      .panel.dark button.b:hover { background: #2b313e; }
      .panel.dark button.p { background: #2563eb; border-color: #2563eb; color: #fff; }
      .panel.dark button.d { color: #f87171; border-color: rgba(248, 113, 113, 0.3); }
      .panel.dark .tw { border-color: rgba(255,255,255,0.08); }
      .panel.dark table.t th { background: #1c1f29; color: #8a92a2; }
      .panel.dark table.t td { border-top-color: rgba(255,255,255,0.06); color: #d8dde6; }
      .panel.dark .pill { background: rgba(255,255,255,0.08); color: #c4c9d4; }
      .panel.dark .pill.open, .panel.dark .pill.submitted, .panel.dark .pill.pending, .panel.dark .pill.under-review { background: rgba(234, 179, 8, 0.15); color: #fde047; }
      .panel.dark .pill.satisfied, .panel.dark .pill.paid, .panel.dark .pill.funded, .panel.dark .pill.approved, .panel.dark .pill.cleared { background: rgba(34, 197, 94, 0.15); color: #86efac; }
      .panel.dark .pill.rejected, .panel.dark .pill.declined, .panel.dark .pill.overdue { background: rgba(239, 68, 68, 0.15); color: #fca5a5; }
      .panel.dark a.lnk { color: #60a5fa; }
      .panel.dark .thinking-title { color: #f1f3f7; }
      .panel.dark .thread-line { border-left-color: rgba(255, 255, 255, 0.15); }
      .panel.dark .thinking-sub { color: rgba(255, 255, 255, 0.45); }
    </style>
    <div class="fab-wrap" id="fabWrap">
      <svg class="fab-parabola-svg" id="fabArc" viewBox="0 0 110 32" aria-hidden="true">
        <path id="parabolaPath" d="M 6,30 Q 55,2 104,30" fill="none" />
        <text class="fab-parabola-text">
          <textPath href="#parabolaPath" startOffset="50%" text-anchor="middle">
            Ask Tookie
          </textPath>
        </text>
      </svg>
      <button class="fab" id="fab" title="Ask Tookie" aria-label="Open Ask Tookie"><img src="${BASE}/tookie-icon.png" alt="Tookie"><span class="fab-badge" id="fabBadge" hidden></span></button>
    </div>
    <section class="panel" id="panel" hidden>
      <div class="resizer n" data-dir="n"></div><div class="resizer s" data-dir="s"></div>
      <div class="resizer e" data-dir="e"></div><div class="resizer w" data-dir="w"></div>
      <div class="resizer nw" data-dir="nw"></div><div class="resizer ne" data-dir="ne"></div>
      <div class="resizer sw" data-dir="sw"></div><div class="resizer se" data-dir="se"></div>
      <header>
        <div class="hdr-left">
          <div class="hdr-avatar"><img src="${BASE}/tookie-icon.png" alt="🐧"></div>
          <div class="hdr-info"><b>Tookie</b></div>
        </div>
        <div class="hbtns">
          <select id="who" title="Sign in as (demo)"></select>
          <button class="b icon-btn" id="refreshBtn" title="Reset chat / reconnect">↻</button>
          <button class="b icon-btn" id="dashBtn" title="My dashboard" aria-label="My dashboard"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="20" x2="20" y2="20"/><rect x="6" y="11" width="3" height="6"/><rect x="11" y="7" width="3" height="10"/><rect x="16" y="13" width="3" height="4"/></svg></button>
          <button class="b" id="wfBtn" title="Test workflows">Workflows</button>
          <button class="b icon-btn" id="wide" title="Maximize">⤢</button>
          <button class="b icon-btn" id="close" title="Close">✕</button>
        </div>
      </header>
      <div class="body" id="body"></div>
      <footer>
        <div class="input-pill">
          <button class="attach-btn" id="attach" title="Upload documents to start a loan">📎</button>
          <input type="file" id="files" accept=".pdf,.txt,.md" multiple hidden>
          <textarea id="input" rows="1" placeholder="Ask Tookie…"></textarea>
          <button class="mic-btn" id="mic" title="Speak your message" aria-label="Speak your message">🎤</button>
          <button class="send-btn" id="send" title="Send" aria-label="Send">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
          </button>
        </div>
      </footer>
    </section>`;

  const $ = (id) => root.getElementById(id);
  const panel = $('panel');

  function updateTheme() {
    let isDark = false;
    try {
      isDark = document.documentElement.getAttribute('data-theme') === 'dark'
        || document.documentElement.classList.contains('dark')
        || localStorage.getItem('acme.theme') === 'dark';
    } catch {}
    panel.classList.toggle('dark', !!isDark);
  }
  window.addEventListener('themechange', updateTheme);
  window.addEventListener('storage', (e) => { if (e.key === 'acme.theme') updateTheme(); });
  new MutationObserver(updateTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  updateTheme();

  const header = panel.querySelector('header');
  const clampPos = (left, top) => ({
    left: Math.min(Math.max(8, left), Math.max(8, window.innerWidth - panel.offsetWidth - 8)),
    top: Math.min(Math.max(8, top), Math.max(8, window.innerHeight - panel.offsetHeight - 8)),
  });
  const applyPos = (pos) => {
    if (!pos) {
      panel.style.left = '';
      panel.style.top = '';
      panel.style.right = '';
      panel.style.bottom = '';
      return;
    }
    const { left, top } = panel.hidden ? pos : clampPos(pos.left, pos.top);
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  };
  const savedPos = () => load(KEY.pos);
  const savedSize = () => load(KEY.size);
  const applySize = (size) => {
    if (!size) {
      panel.style.width = '';
      panel.style.height = '';
      return;
    }
    panel.style.width = `${Math.min(Math.max(320, size.width), window.innerWidth - 16)}px`;
    panel.style.height = `${Math.min(Math.max(300, size.height), window.innerHeight - 16)}px`;
  };
  const togglePanel = () => {
    panel.hidden = !panel.hidden;
    save(KEY.open, !panel.hidden);
    if (!panel.hidden) {
      if (savedSize()) applySize(savedSize());
      if (savedPos()) applyPos(savedPos());
    }
    render();
  };
  $('fab').addEventListener('click', togglePanel);
  if ($('fabArc')) $('fabArc').addEventListener('click', togglePanel);
  $('close').addEventListener('click', () => { panel.hidden = true; save(KEY.open, false); });
  if (load(KEY.open)) { panel.hidden = false; applySize(savedSize()); applyPos(savedPos()); }
  const setWide = (on) => {
    panel.classList.toggle('wide', on);
    $('wide').textContent = on ? '⤡' : '⤢';
    $('wide').title = on ? 'Restore size' : 'Maximize';
    save(KEY.wide, on);
    if (!on && !panel.hidden) {
      applySize(savedSize());
      applyPos(savedPos());
    }
  };
  $('dashBtn').addEventListener('click', () => openDash(!showDash));
  $('wide').addEventListener('click', () => setWide(!panel.classList.contains('wide')));
  setWide(!!load(KEY.wide));
  let showWorkflows = false;
  $('wfBtn').addEventListener('click', () => {
    showWorkflows = !showWorkflows;
    $('wfBtn').classList.toggle('active', showWorkflows);
    render();
  });

  let drag = null;
  header.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, select, input, textarea, a, label') || panel.classList.contains('wide')) return;
    const rect = panel.getBoundingClientRect();
    drag = { startX: e.clientX, startY: e.clientY, origLeft: rect.left, origTop: rect.top };
    header.classList.add('dragging');
    header.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  header.addEventListener('pointermove', (e) => {
    if (!drag) return;
    applyPos({ left: drag.origLeft + (e.clientX - drag.startX), top: drag.origTop + (e.clientY - drag.startY) });
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    header.classList.remove('dragging');
    const rect = panel.getBoundingClientRect();
    save(KEY.pos, { left: Math.round(rect.left), top: Math.round(rect.top) });
  };
  header.addEventListener('pointerup', endDrag);
  header.addEventListener('pointercancel', endDrag);
  header.addEventListener('dblclick', (e) => {
    if (e.target.closest('button, select, input, textarea, a, label') || panel.classList.contains('wide')) return;
    sessionStorage.removeItem(KEY.pos);
    sessionStorage.removeItem(KEY.size);
    applySize(null);
    applyPos(null);
  });

  let resize = null;
  panel.querySelectorAll('.resizer').forEach((handle) => {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || panel.classList.contains('wide')) return;
      const rect = panel.getBoundingClientRect();
      resize = { dir: handle.dataset.dir, startX: e.clientX, startY: e.clientY, rect };
      handle.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    handle.addEventListener('pointermove', (e) => {
      if (!resize) return;
      const { dir, startX, startY, rect } = resize;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const minW = 320, minH = 300, maxW = window.innerWidth - 16, maxH = window.innerHeight - 16;
      let left = rect.left, top = rect.top, width = rect.width, height = rect.height;

      if (dir.includes('e')) width = Math.min(Math.max(minW, rect.width + dx), window.innerWidth - rect.left - 8);
      if (dir.includes('s')) height = Math.min(Math.max(minH, rect.height + dy), window.innerHeight - rect.top - 8);
      if (dir.includes('w')) {
        const nextW = Math.min(Math.max(minW, rect.width - dx), rect.right - 8);
        left = rect.right - nextW;
        width = nextW;
      }
      if (dir.includes('n')) {
        const nextH = Math.min(Math.max(minH, rect.height - dy), rect.bottom - 8);
        top = rect.bottom - nextH;
        height = nextH;
      }
      width = Math.min(width, maxW);
      height = Math.min(height, maxH);
      panel.style.left = `${Math.round(left)}px`;
      panel.style.top = `${Math.round(top)}px`;
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      panel.style.width = `${Math.round(width)}px`;
      panel.style.height = `${Math.round(height)}px`;
    });
    const endResize = () => {
      if (!resize) return;
      resize = null;
      const rect = panel.getBoundingClientRect();
      save(KEY.pos, { left: Math.round(rect.left), top: Math.round(rect.top) });
      save(KEY.size, { width: Math.round(rect.width), height: Math.round(rect.height) });
    };
    handle.addEventListener('pointerup', endResize);
    handle.addEventListener('pointercancel', endResize);
  });

  window.addEventListener('resize', () => {
    if (!panel.hidden && !panel.classList.contains('wide')) {
      if (savedSize()) applySize(savedSize());
      if (savedPos()) applyPos(savedPos());
    }
  });

  // chat: [{role:'user'|'bot'|'note', text, sources?, proposal?}]
  const chat = () => load(KEY.chat, []);
  const pushChat = (entry) => { const c = chat(); c.push(entry); save(KEY.chat, c); render(); };

  function previewCard(workflow, params, proposalIndex) {
    const resolved = resolveParams(params);
    const rows = workflow.params.map((p) => {
      let v = resolved[p.name];
      if (Array.isArray(v)) v = v.map((r) => Object.values(r).filter(Boolean).join(' ')).join('; ');
      return v ? `<dt>${esc(p.name)}</dt><dd>${esc(v)}</dd>` : '';
    }).join('');
    const chatMode = !!workflow.calls;
    const hasSteps = !!(workflow.steps && workflow.steps.length);
    const isRead = workflow.kind === 'read';
    const buttons = isRead
      ? `<button class="b p" data-run="${proposalIndex}">Get it</button><button class="b" data-dismiss="${proposalIndex}">Cancel</button>`
      : chatMode
      ?`<button class="b p" data-run="${proposalIndex}">Do it</button>${hasSteps ? `<button class="b" data-page="${proposalIndex}">Show me on the page</button>` : ''}<button class="b" data-dismiss="${proposalIndex}">Cancel</button>`
      : `<button class="b p" data-page="${proposalIndex}">Run it</button><button class="b" data-dismiss="${proposalIndex}">Cancel</button>`;
    const note = isRead
      ? 'Read only: this fetches data and changes nothing.'
      : chatMode
      ?`Nothing changes until you click Do it. I'll make the change through Acme's API as you, then read it back to confirm.${hasSteps ? ' Or I can fill in the page and let you click Save.' : ''}`
      : `I'll stop before the final save or submit so you can check it.`;
    return `<div class="card"><h4>${esc(workflow.name)}</h4><dl class="kv">${rows}</dl>
      <div class="row">${buttons}</div>
      <div class="mini" style="margin-top:6px">${note}</div></div>`;
  }

  const MAX_ROWS = 10;
  const pill = (v) => `<span class="pill ${esc(norm(v).replace(/\s+/g, '-'))}">${esc(v)}</span>`;
  function resultCard(r) {
    const link = r.link ? `<a class="lnk" href="${esc(r.link)}">Open in Acme ↗</a>` : '';
    let content = r.tiles && r.tiles.length ? `<div class="tiles">${r.tiles.map((t) => `<div class="tile"><div class="tv">${esc(t.value)}</div><div class="tl">${esc(t.label)}</div></div>`).join('')}</div>` : '';
    const cell = (row, ri, v, i) => {
      const c = r.columns[i];
      if (c.pill && v) return pill(v);
      if (c.bar) return `<div class="bar"><span style="width:${Math.round((r.raw[ri][i] / c.bar) * 100)}%"></span><em>${esc(v)}</em></div>`;
      return esc(v);
    };
    if (r.type === 'table') {
      if (!r.rows.length) content += `<div class="mini">${esc(r.empty)}</div>`;
      else {
        const head = r.columns.map((c) => `<th>${esc(c.label)}</th>`).join('');
        const body = r.rows.slice(0, MAX_ROWS).map((row, ri) => `<tr>${row.map((v, i) => `<td>${cell(row, ri, v, i)}</td>`).join('')}</tr>`).join('');
        content += `<div class="tw"><table class="t"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
          <div class="more">${r.rows.length > MAX_ROWS ? `Showing ${MAX_ROWS} of ${r.rows.length}. ` : `${r.rows.length} ${r.rows.length === 1 ? 'row' : 'rows'}.`}</div>`;
      }
    } else {
      if (r.fields.length) content += `<dl class="kv" style="margin:0">${r.fields.map((f) => `<dt>${esc(f.label)}</dt><dd>${f.pill ? pill(f.value) : esc(f.value)}</dd>`).join('')}</dl>`;
    }
    return `<div class="card result"><div class="top"><h4>${esc(r.title)}</h4>${link}</div>${content}</div>`;
  }

  function callSteps(log) {
    const icon = { done: '✓', running: '⟳', failed: '✗' };
    return `<ul class="steps">${log.map((s) => `<li class="${s.status}"><span class="i">${icon[s.status] || '○'}</span><span>${esc(s.label)}${s.message ? `<div class="m">${esc(s.message)}</div>` : ''}</span></li>`).join('')}</ul>`;
  }

  function apiRunEntry(m, i) {
    if (m.status === 'done') {
      let card = resultCard(m.result);
      if (m.kind === 'read' && m.result.type === 'table') {
        const pinned = pins().some((p) => p.key === pinKey(m.workflowId, m.params));
        card = card.replace('</h4>', `</h4><button class="b s pinb" data-pin="${i}" ${pinned ? 'disabled' : ''}>${pinned ? 'Pinned ✓' : '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-1px;margin-right:4px"><path d="M9 4h6l-1 6 3 3H7l3-3z"/><line x1="12" y1="13" x2="12" y2="20"/></svg>Pin'}</button>`);
      }
      return card;
    }
    if (m.status === 'choose') {
      return `<div class="card"><h4>${esc(m.name)}</h4><div style="margin-bottom:8px">${esc(m.message)}</div>
        <div class="row">${m.choice.options.map((o, k) => `<button class="b" data-pick="${i}:${k}" ${m.choice.used ? 'disabled' : ''}>${esc(o.label)}</button>`).join('')}</div></div>`;
    }
    return `<div class="card"><div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px"><h4 style="margin:0">${esc(m.name)}</h4><span class="status failed">Stopped</span></div>
      ${callSteps(m.log)}<div class="mini err" style="margin-top:8px">${esc(m.message)}${m.kind === 'read' ? '' : ' Nothing was reported as done.'}</div></div>`;
  }

  // Review card for values read from uploaded documents. Nothing runs until the person approves.
  function guidelineHtml(c) {
    const g = c.guideline;
    if (!g) return '<div class="mini">The guideline text for this check was not found in the knowledge docs (it may have been edited).</div>';
    const i = g.context.indexOf(g.quote);
    const text = i < 0 ? `<mark>${esc(g.context)}</mark>` : `${esc(g.context.slice(0, i))}<mark>${esc(g.quote)}</mark>${esc(g.context.slice(i + g.quote.length))}`;
    return `<details><summary>Guideline: ${esc(g.title)}${g.section ? ` › ${esc(g.section)}` : ''}</summary><div class="gl">${text}</div></details>`;
  }

  function checksSection(intake) {
    const checks = intake.checks || [];
    if (!checks.length) return '';
    const order = { fail: 0, unknown: 1, pass: 2 };
    const label = { fail: 'Flag', unknown: "Can't check", pass: 'OK' };
    const cls = { fail: 'miss', unknown: 'warn', pass: 'ok' };
    const rows = [...checks].sort((x, y) => order[x.status] - order[y.status]).map((c) => {
      const calc = c.inputs.length ? `${c.inputs.map((i) => `${esc(i.label)} ${esc(i.value)}`).join(' · ')} → <b>${esc(c.result)}</b> (needs ${esc(c.requirement)})` : '';
      return `<div class="chk ${c.status}"><div class="row" style="align-items:center;gap:6px"><span class="tag ${cls[c.status]}">${label[c.status]}</span><b>${esc(c.label)}</b></div>
        <div class="mini">Formula: ${esc(c.formula)}</div>${calc ? `<div class="mini">${calc}</div>` : ''}${c.message ? `<div class="mini ${c.status === 'fail' ? 'err' : ''}">${esc(c.message)}</div>` : ''}${guidelineHtml(c)}</div>`;
    }).join('');
    return `<h4 style="margin:12px 0 6px">Checked against the guidelines</h4>${rows}`;
  }

  function factsSection(intake) {
    const facts = Object.values(intake.facts || {});
    if (!facts.length) return '';
    return `<details style="margin-top:10px"><summary>Also read from the documents (${facts.length})</summary>${facts.map((f) =>
      `<div class="mini" style="margin-top:4px"><b>${esc(f.label)}:</b> ${esc(f.value)} <span class="tag ${f.status === 'verified' ? 'ok' : 'warn'}">${f.status === 'verified' ? 'Verified' : 'Check this'}</span>${f.title ? ` — ${esc(f.title)}` : ''}</div>`).join('')}</details>`;
  }

  function intakeCard(wf, intake, idx) {
    const fields = wf.params.filter((p) => p.type !== 'list');
    const blank = (p) => !String(intake.params[p.name] ?? '').trim();
    const missing = fields.filter((p) => p.required && blank(p)).length;
    const check = fields.filter((p) => !blank(p) && !(intake.edited || {})[p.name] && intake.evidence && intake.evidence[p.name] && intake.evidence[p.name].status !== 'verified').length;
    const fails = (intake.checks || []).filter((c) => c.status === 'fail').length;
    const needAck = fails > 0 && !intake.ack;
    const rows = fields.map((p) => {
      const v = intake.params[p.name] ?? '';
      const ev = intake.evidence && intake.evidence[p.name];
      const edited = (intake.edited || {})[p.name];
      let state = '', tag = '';
      if (blank(p)) { state = p.required ? 'miss' : ''; tag = p.required ? '<span class="tag miss">Missing</span>' : '<span class="tag">Optional</span>'; }
      else if (edited) tag = '<span class="tag">Edited by you</span>';
      else if (ev && ev.status === 'verified') tag = '<span class="tag ok">Verified</span>';
      else { state = 'warn'; tag = '<span class="tag warn">Check this</span>'; }
      const attrs = `data-intake="${idx}" data-name="${esc(p.name)}"`;
      const input = p.type === 'choice'
        ? `<select ${attrs}><option value=""></option>${p.options.map((o) => `<option value="${esc(o)}" ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
        : `<input ${attrs} type="${p.type === 'date' ? 'date' : 'text'}" value="${esc(v)}">`;
      const quote = !edited && ev && ev.quote ? `<div class="quote">“${esc(ev.quote)}”${ev.title ? ` — ${esc(ev.title)}` : ''}</div>` : '';
      return `<div class="field ${state}"><label><span>${esc(p.description || p.name)}</span>${tag}</label>${input}${quote}</div>`;
    }).join('');
    const problems = (intake.problems || []).length ? `<div class="msg note" style="max-width:100%;margin-bottom:8px">${intake.problems.map(esc).join('. ')}</div>` : '';
    const hint = missing ? `Fill in the ${missing} missing field${missing === 1 ? '' : 's'} to continue.`
      : fails ? `${fails} guideline flag${fails === 1 ? '' : 's'} below. Review them before approving.`
      : check ? `${check} field${check === 1 ? ' is' : 's are'} marked "Check this": compare with the quote.` : 'Everything was found in the documents and meets the guidelines.';
    const ack = fails ? `<label class="mini" style="display:flex;gap:6px;align-items:flex-start;margin:8px 0"><input type="checkbox" data-ack="${idx}" ${intake.ack ? 'checked' : ''}> I've reviewed the flagged items and want to continue.</label>` : '';
    return `<div class="card"><h4>${esc(wf.name)}: review before anything is filled</h4>${problems}${rows}${checksSection(intake)}${factsSection(intake)}
      <div style="font-size:12px;color:#5d6878;margin:8px 0 4px">${hint}</div>${ack}
      <div class="row"><button class="b p" data-approve="${idx}" ${missing || needAck ? 'disabled' : ''}>Approve and fill the app</button><button class="b" data-intake-cancel="${idx}">Cancel</button></div>
      <div style="font-size:12px;color:#5d6878;margin-top:6px">Nothing is created until you approve. I'll still stop before the final Submit so you can check it.</div></div>`;
  }

  function toBase64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async function uploadDocs() {
    const files = tray.slice();
    if (!files.length) return;
    const programId = load(KEY.program) || 'bridge';
    const prog = programs.find((p) => p.id === programId);
    pushChat({ role: 'note', text: `Uploaded for ${prog ? prog.name : programId}: ${files.map((f) => f.name).join(', ')}` });
    intakeBusy = true; render();
    try {
      const payload = await Promise.all(files.map(async (f) => (/\.pdf$/i.test(f.name) ? { name: f.name, base64: toBase64(await f.arrayBuffer()) } : { name: f.name, text: await f.text() })));
      const r = await api('/api/extract', { programId, user: curUser(), files: payload });
      tray = []; trayOpen = false;
      pushChat({ role: 'note', text: r.summary, intake: r });
      refreshApps();
    } catch (err) {
      pushChat({ role: 'note', text: err.status === 503 ? `${err.message}` : `I couldn't read those documents: ${err.message}` });
    } finally { intakeBusy = false; render(); }
  }

  function runCard(run) {
    const icon = { done: '✓', running: '⟳', failed: '✗', awaiting: '⏸' };
    const items = run.steps.map((s, i) => {
      const log = run.log[i];
      const st = log ? log.status : 'pending';
      return `<li class="${st}"><span class="i">${icon[st] || '○'}</span><span>${esc(s.label || s.action)}${log && log.message ? `<div class="m ${st === 'awaiting' ? 'a' : ''}">${esc(log.message)}</div>` : ''}</span></li>`;
    }).join('');
    const label = { running: 'Running', failed: 'Stopped', awaiting_user: 'Waiting for you', submitted: 'Done', done: 'Done', stopped: 'Cancelled' }[run.status] || run.status;
    return `<div class="card"><div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
        <h4 style="margin:0">${esc(run.name)}</h4><span class="status ${run.status}">${label}</span></div>
      <ul class="steps">${items}</ul>
      <div class="row" style="margin-top:10px">${run.status === 'running' ? '<button class="b d" id="stopRun">Stop</button>' : '<button class="b" id="clearRun">Clear</button>'}</div></div>`;
  }

  function render() {
    const current = load(KEY.run);
    const badge = $('fabBadge');
    const isAwait = current && current.status === 'awaiting_user';
    const isRun = current && current.status === 'running';
    badge.hidden = !isAwait && !isRun;
    badge.classList.toggle('await', !!isAwait);
    $('fab').title = isAwait ? 'Tookie · your turn' : isRun ? 'Tookie · working…' : 'Open Tookie';
    if (panel.hidden) return;
    const body = $('body');
    if (showDash) { body.innerHTML = dashView(); return; }
    const prevTop = body.scrollTop;
    const atBottom = body.scrollHeight - prevTop - body.clientHeight < 60;
    const run = load(KEY.run);
    const parts = chat().map((m, i) => {
      if (m.role === 'apirun') return apiRunEntry(m, i);
      if (m.proposal) {
        const wf = workflows.find((w) => w.id === m.proposal.workflowId);
        if (!wf) return '';
        const botText = m.text ? `<div class="msg-bot-row"><div class="penguin-avatar"><img src="${BASE}/tookie-icon.png" alt="🐧"></div><div class="msg bot">${esc(m.text)}</div></div>` : '';
        return botText + (m.proposal.used ? '' : previewCard(wf, m.proposal.params, i));
      }
      if (m.intake) {
        const wf = workflows.find((w) => w.id === m.intake.workflowId);
        if (!wf) return '';
        return (m.text ? `<div class="msg note">${esc(m.text)}</div>` : '') + (m.intake.used ? '' : intakeCard(wf, m.intake, i));
      }
      const sources = m.sources && m.sources.length
        ? `<div class="sources">Sources:${m.sources.map((s) => `<q>${esc(s.quote)}</q>— ${esc(s.title)}`).join('')}</div>` : '';
      if (m.role === 'bot') {
        return `<div class="msg-bot-row"><div class="penguin-avatar"><img src="${BASE}/tookie-icon.png" alt="🐧"></div><div class="msg bot">${esc(m.text)}${sources}</div></div>`;
      }
      return `<div class="msg ${m.role}">${esc(m.text)}${sources}</div>`;
    });
    if (thinking) {
      parts.push(`
        <div class="thinking-row">
          <div class="thinking-orb">
            <div class="orb-layer orb-1"></div>
            <div class="orb-layer orb-2"></div>
            <div class="orb-layer orb-3"></div>
          </div>
          <div class="thinking-meta">
            <div class="thinking-title">Thinking…</div>
            <div class="thread-line">
              <div class="thinking-sub">Consulting credit policy & guidelines…</div>
            </div>
          </div>
        </div>
      `);
    }
    if (serverError) parts.push(`<div class="msg note">${esc(serverError)}</div>`);
    if (apiRun) parts.push(`<div class="card"><div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px"><h4 style="margin:0">${esc(apiRun.name)}</h4><span class="status running">Working</span></div>${callSteps(apiRun.log)}</div>`);
    if (run) parts.push(runCard(run));
    if (trayOpen) parts.push(trayCard());
    if (intakeBusy) parts.push('<div class="msg note">Reading your documents…</div>');
    parts.push(appsSection());
    if (showWorkflows) {
      parts.push(`<div class="card"><div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px"><h4 style="margin:0">Workflows (no AI needed)</h4><button class="b" id="closeWf">Close</button></div>
        ${workflows.map((w) => `<div class="wf"><span>${esc(w.name)}</span><button class="b" data-example="${esc(w.id)}">Preview</button></div>`).join('') || '<div>Loading workflows…</div>'}
      </div>`);
    }
    body.innerHTML = parts.join('');
    body.scrollTop = atBottom ? body.scrollHeight : prevTop;
  }

  $('body').addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.id === 'dashClose') return openDash(false);
    if (t.id === 'dashRefresh') return refreshAll();
    if (t.dataset.prefresh) { const p = pins().find((x) => x.id === t.dataset.prefresh); if (p) refreshPin(p); return; }
    if (t.dataset.unpin) { saveL(KEY.pins, pins().filter((x) => x.id !== t.dataset.unpin)); delete dashData[t.dataset.unpin]; render(); return; }
    if (t.dataset.pin != null) {
      const m = chat()[Number(t.dataset.pin)];
      const key = pinKey(m.workflowId, m.params);
      if (!pins().some((p) => p.key === key)) saveL(KEY.pins, [...pins(), { id: 'p' + Date.now().toString(36), key, workflowId: m.workflowId, params: m.params, title: m.result.title }]);
      pushChat({ role: 'note', text: `Pinned "${m.result.title}" to your dashboard.` });
      return;
    }
    if (t.id === 'closeWf') {
      showWorkflows = false;
      $('wfBtn').classList.remove('active');
      render();
      return;
    }
    if (t.dataset.showPage != null) {
      const wf = workflows.find((w) => w.id === t.dataset.showPage);
      const p = JSON.parse(t.dataset.proposalParams || '{}');
      if (wf) startRun(wf, p);
      return;
    }
    if (t.dataset.example) {
      const wf = workflows.find((w) => w.id === t.dataset.example);
      showWorkflows = false;
      $('wfBtn').classList.remove('active');
      pushChat({ role: 'bot', text: `Example run of "${wf.name}":`, proposal: { workflowId: wf.id, params: wf.example } });
      return;
    }
    if (t.dataset.run != null || t.dataset.page != null) {
      if (apiRun) return;
      const c = chat();
      const m = c[Number(t.dataset.run ?? t.dataset.page)];
      m.proposal.used = true;
      save(KEY.chat, c);
      const wf = workflows.find((w) => w.id === m.proposal.workflowId);
      if (t.dataset.run != null && wf.calls) startApiRun(wf, m.proposal.params);
      else startRun(wf, m.proposal.params);
    }
    if (t.dataset.pick) {
      if (apiRun) return;
      const [i, k] = t.dataset.pick.split(':').map(Number);
      const c = chat();
      const m = c[i];
      if (m.choice.used) return;
      m.choice.used = true;
      save(KEY.chat, c);
      const opt = m.choice.options[k];
      pushChat({ role: 'user', text: opt.label });
      startApiRun(workflows.find((w) => w.id === m.workflowId), m.params, { ...m.choice.pick, [m.choice.as]: opt.id });
    }
    if (t.dataset.dismiss != null) {
      const c = chat();
      c[Number(t.dataset.dismiss)].proposal.used = true;
      c.push({ role: 'note', text: 'Cancelled. Nothing was changed.' });
      save(KEY.chat, c);
      render();
      return;
    }
    if (t.dataset.trayAdd != null) { $('files').click(); return; }
    if (t.dataset.trayGo != null) { uploadDocs(); return; }
    if (t.dataset.trayClose != null) { trayOpen = false; tray = []; render(); return; }
    if (t.dataset.trayRm != null) { tray.splice(Number(t.dataset.trayRm), 1); render(); return; }
    if (t.dataset.appOpen != null) {
      api(`/api/intakes/${t.dataset.appOpen}`).then((rec) => {
        const intake = { ...rec, params: rec.finalParams || rec.params, workflowId: rec.workflowId };
        pushChat({ role: 'note', text: `Opened ${rec.id} (${rec.programName || ''}).`, intake });
      }).catch((err) => pushChat({ role: 'note', text: `Couldn't open it: ${err.message}` }));
      return;
    }
    if (t.dataset.approve != null) {
      if (apiRun) return;
      const c = chat();
      const m = c[Number(t.dataset.approve)];
      const wf = workflows.find((w) => w.id === m.intake.workflowId);
      t.disabled = true;
      (async () => {
        let params = m.intake.params;
        if (m.intake.intakeId || m.intake.id) {
          try {
            const r = await api(`/api/intakes/${m.intake.intakeId || m.intake.id}/approve`, { params, ack: !!m.intake.ack, user: curUser() });
            params = r.params || params;
          } catch (err) { t.disabled = false; return pushChat({ role: 'note', text: `Not approved: ${err.message}` }); }
        }
        m.intake.used = true;
        save(KEY.chat, c);
        refreshApps();
        if (wf.calls && !(wf.steps && wf.steps.length)) startApiRun(wf, params);
        else startRun(wf, params);
      })();
      return;
    }
    if (t.dataset.intakeCancel != null) {
      const c = chat();
      const it = c[Number(t.dataset.intakeCancel)].intake;
      it.used = true;
      if (it.intakeId || it.id) api(`/api/intakes/${it.intakeId || it.id}/cancel`, { user: curUser() }).then(refreshApps).catch(() => {});
      c.push({ role: 'note', text: 'Cancelled. Nothing was created.' });
      save(KEY.chat, c);
      render();
    }
    if (t.id === 'stopRun') {
      const r = load(KEY.run);
      if (r) { r.status = 'stopped'; save(KEY.run, r); render(); }
      return;
    }
    if (t.id === 'clearRun') { sessionStorage.removeItem(KEY.run); render(); return; }
  });

  let thinking = false;
  let serverError = '';
  let rec = null;
  let listening = false;
  const defaultPlaceholder = $('input').placeholder;

  function setListening(on) {
    listening = on;
    const mic = $('mic');
    mic.classList.toggle('listening', on);
    mic.title = on ? 'Stop listening' : 'Speak your message';
    $('input').placeholder = on ? 'Listening… speak now' : defaultPlaceholder;
  }

  function setThinking(on) {
    thinking = on;
    if (on && listening && rec) rec.stop();
    $('send').disabled = on;
    $('input').disabled = on;
    $('mic').disabled = on;
    render();
    if (!on) $('input').focus();
  }

  function autoSize() {
    const el = $('input');
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
    el.style.overflowY = el.scrollHeight > 140 ? 'auto' : 'hidden';
  }
  $('input').addEventListener('input', autoSize);

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    $('mic').hidden = true;
  } else {
    $('mic').addEventListener('click', () => {
      if (thinking) return;
      if (listening && rec) { rec.stop(); return; }
      const baseText = $('input').value.trim();
      rec = new SpeechRecognition();
      rec.lang = 'en-US';
      rec.interimResults = true;
      rec.continuous = false;
      rec.onresult = (e) => {
        const spoken = [...e.results].map((r) => r[0].transcript).join('').trim();
        $('input').value = baseText ? `${baseText} ${spoken}` : spoken;
        autoSize();
      };
      rec.onerror = (e) => {
        if (e.error === 'aborted') return;
        const msgs = {
          'not-allowed': 'Microphone access was blocked. Allow mic permission in your browser.',
          'service-not-allowed': 'Microphone access was blocked. Allow mic permission in your browser.',
          'no-speech': 'No speech detected. Try again.',
          network: 'Speech recognition hit a network error.',
        };
        pushChat({ role: 'note', text: msgs[e.error] || `Voice input error: ${e.error}` });
      };
      rec.onend = () => {
        setListening(false);
        rec = null;
        if (!thinking) $('input').focus();
      };
      try {
        rec.start();
        setListening(true);
      } catch (err) {
        setListening(false);
        rec = null;
        pushChat({ role: 'note', text: `Couldn't start voice input: ${err.message}` });
      }
    });
  }

  async function send() {
    if (listening && rec) rec.stop();
    if (showDash && $('input').value.trim()) openDash(false);
    const input = $('input');
    const text = input.value.trim();
    if (!text || thinking) return;
    input.value = '';
    autoSize();
    pushChat({ role: 'user', text });
    setThinking(true);
    const history = chat().filter((m) => m.role === 'user' || m.role === 'bot').map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', text: m.text || '' }));
    try {
      const r = await api('/api/chat', { messages: history, page: location.pathname, role: curUser().role });
      if (r.answer) pushChat({ role: 'bot', text: r.answer.text, sources: r.answer.sources });
      if (r.action && r.action.missing.length) pushChat({ role: 'bot', text: r.action.question });
      else if (r.action) {
        const wf = workflows.find((w) => w.id === r.action.workflowId);
        // Reads with everything known run straight away: nothing changes, so no preview.
        if (wf && wf.calls && (wf.kind || r.action.kind) === 'read') await startApiRun(wf, r.action.params);
        else pushChat({ role: 'bot', text: r.action.summary || 'Here is what I will do:', proposal: { workflowId: r.action.workflowId, params: r.action.params } });
      }
      if (!r.answer && !r.action) pushChat({ role: 'bot', text: r.reply || "I'm not sure how to help with that." });
    } catch (err) {
      pushChat({ role: 'note', text: err.status === 503 ? `${err.message} You can still use "Workflows" at the top.` : `Something went wrong: ${err.message}` });
    } finally {
      setThinking(false);
    }
  }
  // Edits in the review card are saved as you leave each field (keeps scroll position).
  $('body').addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.ack != null) {
      const c = chat();
      c[Number(t.dataset.ack)].intake.ack = t.checked;
      save(KEY.chat, c);
      const top = $('body').scrollTop;
      render();
      $('body').scrollTop = top;
      return;
    }
    if (t.dataset.intake == null) return;
    const c = chat();
    const m = c[Number(t.dataset.intake)];
    m.intake.params[t.dataset.name] = t.value.trim();
    m.intake.edited = { ...(m.intake.edited || {}), [t.dataset.name]: true };
    save(KEY.chat, c);
    const top = $('body').scrollTop;
    render();
    $('body').scrollTop = top;
  });
  $('attach').addEventListener('click', () => $('files').click());
  $('files').addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; addToTray(f); });
  $('body').addEventListener('change', (e) => { if (e.target.dataset.prog) { save(KEY.program, e.target.dataset.prog); render(); } });
  panel.addEventListener('dragover', (e) => { e.preventDefault(); panel.classList.add('drop'); });
  panel.addEventListener('dragleave', () => panel.classList.remove('drop'));
  panel.addEventListener('drop', (e) => { e.preventDefault(); panel.classList.remove('drop'); addToTray(e.dataTransfer.files); });
  const whoSel = $('who');
  whoSel.innerHTML = USERS.map((u) => `<option value="${u.name}">${u.name} (${u.role})</option>`).join('');
  whoSel.value = curUser().name;
  whoSel.addEventListener('change', () => { save(KEY.user, USERS.find((u) => u.name === whoSel.value)); refreshApps(); });
  api('/api/programs').then((l) => { programs = l; render(); }).catch(() => {});
  refreshApps();
  $('send').addEventListener('click', send);
  $('input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });

  function cleanConnectionErrors() {
    const c = chat().filter((m) => !(m.role === 'note' && /^Can't reach the (?:Steer|Tookie) server at /.test(m.text || '')));
    if (c.length !== chat().length) save(KEY.chat, c);
  }

  function fetchWorkflows(retryCount = 0) {
    return api('/api/workflows')
      .then((list) => {
        workflows = list;
        serverError = '';
        cleanConnectionErrors();
        render();
      })
      .catch(() => {
        if (retryCount < 2) {
          setTimeout(() => fetchWorkflows(retryCount + 1), 1500);
        } else {
          serverError = `Can't reach the Tookie server at ${BASE}. Ensure 'node steer/server.js' is running.`;
          render();
        }
      });
  }

  $('refreshBtn').addEventListener('click', () => {
    cleanConnectionErrors();
    serverError = '';
    fetchWorkflows(0);
  });
  $('refreshBtn').addEventListener('dblclick', () => {
    save(KEY.chat, []);
    serverError = '';
    fetchWorkflows(0);
  });

  // ---------- start ----------
  cleanConnectionErrors();
  fetchWorkflows();
  const resume = () => setTimeout(() => {
    const run = load(KEY.run);
    if (run && run.status === 'running') { if (load(KEY.open) !== false) panel.hidden = false; render(); runLoop(); }
    if (run && run.status === 'awaiting_user') { run.status = 'running'; save(KEY.run, run); runLoop(); }
  }, 300);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', resume); else resume();
})();
