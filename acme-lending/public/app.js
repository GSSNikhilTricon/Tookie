'use strict';

// Shared browser helpers for every Acme Lending page.
// The new-loan wizard itself is defined in loan-schema.js and rendered by wizard.html.

const params = new URLSearchParams(location.search);

// ---------- formatting ----------

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toNum(value) {
  const n = Number(String(value ?? '').replace(/[,$\s%]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function formatUsd(value) {
  if (value === '' || value == null) return '—';
  const n = Number(String(value).replace(/[,$\s]/g, ''));
  if (!Number.isFinite(n)) return '—';
  return '$' + Math.round(n).toLocaleString('en-US');
}

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function statusPill(status) {
  const cls = {
    Approved: 'good', 'Clear to close': 'good', Funded: 'good', Paid: 'good', Satisfied: 'good',
    'Under review': 'warn', 'Pending approval': 'warn', Open: 'warn',
    Submitted: 'info',
    Rejected: 'bad',
  }[status] || '';
  return `<span class="pill ${cls}">${escapeHtml(status)}</span>`;
}

function optionsHtml(list, selected, placeholder = 'Select…') {
  return `<option value="">${placeholder}</option>` + (list || []).map((item) => {
    const value = typeof item === 'object' ? item.value : item;
    const label = typeof item === 'object' ? item.label : item;
    return `<option value="${escapeHtml(value)}"${String(value) === String(selected ?? '') ? ' selected' : ''}>${escapeHtml(label)}</option>`;
  }).join('');
}

// ---------- API ----------

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

// ---------- theme ----------

function setTheme(theme) {
  if (theme === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.classList.add('dark');
  } else {
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.classList.remove('dark');
  }
  try { localStorage.setItem('acme.theme', theme); } catch {}
  window.dispatchEvent(new CustomEvent('themechange', { detail: { theme } }));
}

function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('acme.theme'); } catch {}
  if (saved === 'dark') {
    setTheme('dark');
  } else {
    setTheme('light');
  }
}
initTheme();

// ---------- layout ----------

function renderHeader(active) {
  const el = document.getElementById('app-header');
  if (!el) return;
  const link = (href, key, text) =>
    `<a href="${href}" data-testid="nav-${key}"${active === key ? ' aria-current="page"' : ''}>${text}</a>`;
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  el.innerHTML = `
    <a class="brand" href="/loans" data-testid="brand"><span class="logo">A</span>Acme Lending</a>
    <nav class="app-nav" aria-label="Main">
      ${link('/loans', 'loans', 'Loans')}
      ${link('/loans/new/program', 'new', 'New loan')}
      ${link('/settings', 'settings', 'Settings')}
      <button class="theme-toggle" id="theme-toggle" type="button" title="Switch between dark and light mode" aria-label="Switch between dark and light mode">
        <span class="theme-icon">${isDark ? '☀️' : '🌙'}</span>
        <span class="theme-label">${isDark ? 'Light mode' : 'Dark mode'}</span>
      </button>
    </nav>`;

  const btn = document.getElementById('theme-toggle');
  if (btn) {
    btn.onclick = () => {
      const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      setTheme(next);
      renderHeader(active);
    };
  }
}

function renderStepper(steps, currentKey, elId = 'stepper') {
  const el = document.getElementById(elId);
  if (!el) return;
  const currentIndex = steps.findIndex((s) => s.key === currentKey);
  el.innerHTML = `<ol class="stepper" aria-label="Steps">${steps.map((s, i) => {
    const state = i < currentIndex ? ' class="done"' : '';
    const current = i === currentIndex ? ' aria-current="step"' : '';
    return `<li${state}${current} data-testid="step-${s.key}"><span class="num">${i < currentIndex ? '✓' : i + 1}</span>${s.label}</li>`;
  }).join('')}</ol>`;
}

function showAlert(id, kind, html) {
  const el = document.getElementById(id);
  if (!el) return;
  el.className = `alert ${kind}`;
  el.innerHTML = html;
  el.hidden = false;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function hideAlert(id) {
  const el = document.getElementById(id);
  if (el) el.hidden = true;
}

// Demo control: renaming the loan amount field simulates a UI change, so Steer
// can show that it stops safely when a recorded field is no longer found.
async function applySettings() {
  const settings = await api('GET', '/api/settings');
  if (settings.renameLoanAmount) {
    const input = document.getElementById('loanAmount');
    const label = document.querySelector('label[for="loanAmount"]');
    if (input) {
      input.id = 'requestedAmount';
      input.name = 'requestedAmount';
      input.dataset.testid = 'requested-amount';
    }
    if (label) {
      label.htmlFor = 'requestedAmount';
      label.textContent = 'Requested amount (USD)';
    }
  }
  return settings;
}

// ---------- repeating rows (used by the draw request) ----------

// rowHtml(index, values, canRemove) returns one row; read(rowEl) returns its values.
function rowList({ list, addButton, min = 1, max = 3, rowHtml, read, onChange }) {
  let rows = [];
  const readAll = () => [...list.querySelectorAll('[data-row]')].map(read);
  const changed = () => onChange && onChange(readAll());
  const render = () => {
    list.innerHTML = rows.map((r, i) => rowHtml(i, r, rows.length > min)).join('');
    list.querySelectorAll('[data-remove]').forEach((button) => {
      button.addEventListener('click', () => {
        rows = readAll();
        rows.splice(Number(button.dataset.remove), 1);
        render();
      });
    });
    list.querySelectorAll('input, select, textarea').forEach((el) => {
      el.addEventListener('input', changed);
      el.addEventListener('change', changed);
    });
    addButton.disabled = rows.length >= max;
    changed();
  };
  addButton.addEventListener('click', () => {
    rows = readAll();
    if (rows.length < max) {
      rows.push({});
      render();
    }
  });
  return {
    set(values) {
      rows = values && values.length ? values.map((v) => ({ ...v })) : Array.from({ length: min }, () => ({}));
      render();
    },
    get: readAll,
  };
}

// ---------- loan pages ----------

function loanIdFromPath() {
  return location.pathname.split('/')[2];
}

async function loadLoan() {
  return api('GET', `/api/loans/${loanIdFromPath()}`);
}

function renderLoanHeader(loan, activeTab) {
  const el = document.getElementById('loan-header');
  if (!el) return;
  const open = loan.conditions.filter((c) => c.status !== 'Satisfied').length;
  const tab = (key, href, text) =>
    `<a href="${href}" data-testid="tab-${key}"${activeTab === key ? ' aria-current="page"' : ''}>${text}</a>`;
  const showDraws = loan.program.loanProgram === 'Fix and flip';
  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1 data-testid="loan-id">${loan.id} · ${escapeHtml(loan.borrower.borrowerName)}</h1>
        <p class="muted">${escapeHtml(loan.program.loanProgram)} · ${escapeHtml(loan.program.purpose)} · ${formatUsd(loan.terms.loanAmount)} · ${escapeHtml(`${loan.property.address}, ${loan.property.city}, ${loan.property.state}`)}</p>
      </div>
      <div data-testid="loan-status">${statusPill(loan.status)}</div>
    </div>
    <nav class="tabs" aria-label="Loan sections">
      ${tab('overview', `/loans/${loan.id}`, 'Overview')}
      ${tab('conditions', `/loans/${loan.id}/conditions`, `Conditions${open ? ` <span class="count">${open} open</span>` : ''}`)}
      ${showDraws ? tab('draws', `/loans/${loan.id}/draws`, 'Draws') : ''}
    </nav>`;
}

function loanNotFound(err) {
  const main = document.querySelector('main');
  main.innerHTML = `<section class="card"><h1>Loan not found</h1><p class="muted">${escapeHtml(err.message)}</p><a href="/loans">Back to loans</a></section>`;
}
