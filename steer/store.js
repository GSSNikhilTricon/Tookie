// Local database for Steer's document intake: one JSON file, zero dependencies.
// It keeps every application read from documents (what was uploaded, what was found, the checks,
// who approved it, and an event log) so it can be pulled up later by anyone. Lives in data/ (git-ignored).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
const file = path.join(dir, 'intakes.json');

function read() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { seq: 0, intakes: [] }; }
}
function write(db) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, file);
}

export function createIntake(rec, event) {
  const db = read();
  db.seq += 1;
  const now = new Date().toISOString();
  const intake = { id: `APP-${String(db.seq).padStart(4, '0')}`, createdAt: now, status: 'review', ...rec, events: [{ at: now, ...event }] };
  db.intakes.push(intake);
  write(db);
  return intake;
}

export const getIntake = (id) => read().intakes.find((i) => i.id === id) || null;
export const listIntakes = () => read().intakes.slice().reverse();

export function updateIntake(id, patch, event) {
  const db = read();
  const i = db.intakes.find((x) => x.id === id);
  if (!i) return null;
  Object.assign(i, patch);
  if (event) i.events.push({ at: new Date().toISOString(), ...event });
  write(db);
  return i;
}
