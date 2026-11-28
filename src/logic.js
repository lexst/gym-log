// Pure training logic: no storage, no UI. Covered by logic.test.js.

export function todayIso(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function fmtDate(iso, withYear = true) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return withYear ? `${d}.${m}.${y.slice(2)}` : `${d}.${m}`;
}

export function daysAgo(iso, now = new Date()) {
  const a = new Date(iso + 'T00:00:00');
  const b = new Date(todayIso(now) + 'T00:00:00');
  return Math.round((b - a) / 86400000);
}

export function parseNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.').trim());
  return Number.isFinite(n) ? n : null;
}

export function fmtNum(n) {
  if (n === null || n === undefined || n === '') return '';
  return String(Math.round(n * 100) / 100).replace('.', ',');
}

// Rest timer display: 95000 -> "1:35".
export function fmtClock(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

// Exercises done in another order than planned (machine busy). planPos is
// the planned place, saved when an exercise is first moved. Returns
// entry index -> { now, plan } (1-based) for the ones that moved.
export function moved(entries) {
  const planned = (entries || []).map((e, i) => ({ e, i })).filter((x) => x.e.planPos != null);
  const byPlan = [...planned].sort((a, b) => a.e.planPos - b.e.planPos);
  const out = {};
  planned.forEach((x, now) => {
    const plan = byPlan.indexOf(x);
    if (plan !== now) out[x.i] = { now: x.i + 1, plan: plan + 1 };
  });
  return out;
}

// Swap entry i with its neighbour (d = -1 up, +1 down), recording the
// planned order first so the change can be shown later.
export function moveEntry(entries, i, d) {
  const j = i + d;
  if (j < 0 || j >= entries.length) return entries;
  const known = entries.some((e) => e.planPos != null);
  const out = entries.map((e, k) => (known || e.extra ? e : { ...e, planPos: k }));
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

// Stretch interval pattern "30-10-30-10-30" -> [30, 10, 30, 10, 30] seconds.
// Even positions are stretching, odd ones rest.
export function parsePattern(text) {
  const out = String(text || '').split(/[^0-9]+/).filter(Boolean).map(Number).filter((n) => n > 0);
  return out.length ? out : null;
}

// Where an interval run is after ms: phase index and ms left in it.
export function phaseAt(pattern, ms) {
  let t = Math.max(0, ms);
  for (let i = 0; i < pattern.length; i++) {
    const len = pattern[i] * 1000;
    if (t < len) return { i, left: len - t, done: false };
    t -= len;
  }
  return { i: pattern.length - 1, left: 0, done: true };
}

// Warm-up set is about half the working weight, rounded down
// (65 -> 30, 120 -> 60). Light weights round down to whole kilos.
export function warmupWeight(w) {
  if (!w) return null;
  const half = w / 2;
  return half >= 20 ? Math.floor(half / 5) * 5 : Math.floor(half);
}

// Epley estimate of a one-rep max.
export function e1rm(weight, reps) {
  if (!weight || !reps) return 0;
  return reps === 1 ? weight : weight * (1 + reps / 30);
}

// One-arm/one-leg sets: the weaker side counts for progression.
export function combineSides(l, r) {
  if (l == null) return r ?? null;
  if (r == null) return l;
  return Math.min(l, r);
}

export function doneReps(entry) {
  return (entry.reps || []).filter((r) => r !== null && r !== undefined && r > 0);
}

// Per-set weights: entry.setW[i] overrides entry.weight for set i
// (null = same as the main weight).
export const setWeight = (entry, i) => entry.setW?.[i] ?? entry.weight;

// Logged sets as {w, r}, in order.
export function doneSets(entry) {
  return (entry.reps || [])
    .map((r, i) => ({ w: setWeight(entry, i), r }))
    .filter((x) => x.r !== null && x.r !== undefined && x.r > 0);
}

// Sets were done with different weights.
export function mixed(entry) {
  const ws = doneSets(entry).map((x) => x.w);
  return ws.some((w) => w !== ws[0]);
}

// Heaviest logged set (the main weight when nothing is logged yet).
export function topWeight(entry) {
  const ws = doneSets(entry).map((x) => x.w ?? 0);
  return ws.length ? Math.max(...ws) : entry.weight;
}

// "60 kg × 8/9", or "60 kg × 8 · 55 kg × 10" with different weights.
export function fmtSets(entry, suffix = '') {
  const sets = doneSets(entry);
  if (!sets.length) return '';
  if (!mixed(entry)) return `${fmtNum(sets[0].w)} kg${suffix} × ${sets.map((x) => x.r).join('/')}`;
  return sets.map((x) => `${fmtNum(x.w)} kg × ${x.r}`).join(' · ') + suffix;
}

export function hasData(entry) {
  return doneReps(entry).length > 0;
}

export function bestE1rm(entry) {
  return Math.max(0, ...doneSets(entry).map((x) => e1rm(x.w, x.r)));
}

// All finished sessions of one exercise, oldest first. With dayId, only
// sessions of that training day: reps depend on what came before the
// exercise, so Tag 1 is compared with Tag 1 only.
export function history(workouts, exId, dayId) {
  const out = [];
  for (const w of workouts) {
    if (!w.finished || (dayId && w.dayId !== dayId)) continue;
    for (const entry of w.entries || []) {
      if (entry.exId === exId && hasData(entry)) out.push({ date: w.date, workoutId: w.id, entry });
    }
  }
  return out.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
}

// Most recent session of an exercise before a given workout (by date).
export function previous(workouts, exId, current) {
  const h = history(workouts, exId, current?.dayId).filter(
    (x) => x.workoutId !== current?.id && (!current?.date || x.date <= current.date),
  );
  return h.length ? h[h.length - 1] : null;
}

// "Nächstes Mal erhöhen" may be ticked: top of the range in every set, or,
// without a range, every set logged.
export function canRaise(entry) {
  if (entry?.repMax) return topReached(entry);
  const sets = entry?.sets || entry?.reps?.length || 0;
  return sets > 0 && doneReps(entry).length >= sets;
}

// Every working set reached the top of the rep range.
export function topReached(entry) {
  const reps = doneReps(entry);
  const sets = entry.sets || entry.reps?.length || 0;
  return !!entry.repMax && reps.length > 0 && reps.length >= sets && reps.every((r) => r >= entry.repMax);
}

// Double progression: once every working set reached the top of the
// rep range, suggest adding one weight step.
// opts.dumbbells: the gym's dumbbells go 1 kg at a time up to 10 kg, then
// 2.5 kg. opts.hold: she chose to stay at this weight and add reps instead.
export function suggest(target, last, step = 2.5, opts = {}) {
  if (!last) return null;
  if (topReached({ ...last, sets: target.sets || last.reps?.length, repMax: target.repMax })) {
    if (opts.hold != null && opts.hold === topWeight(last)) return { weight: topWeight(last), up: false, held: true };
    return { weight: nextWeight(topWeight(last), 1, step, opts.dumbbells), up: true };
  }
  return { weight: topWeight(last), up: false };
}

// One step up (dir 1) or down (dir -1), on the dumbbell rack if dumbbells.
export function nextWeight(w, dir, step = 2.5, dumbbells = false) {
  const v = w || 0;
  if (!dumbbells) return Math.max(0, Math.round((v + dir * step) * 100) / 100);
  if (dir > 0) return v < 10 ? Math.floor(v) + 1 : (Math.floor(v / 2.5 + 1e-9) + 1) * 2.5;
  if (v <= 10) return Math.max(0, Math.ceil(v) - 1);
  return Math.max(10, (Math.ceil(v / 2.5 - 1e-9) - 1) * 2.5);
}

// Result vs. the previous session: 'up', 'same', 'down' or 'new'.
export function compare(entry, prev) {
  if (!hasData(entry)) return null;
  if (!prev) return 'new';
  // With different weights per set, compare the total load (kg × reps).
  if (mixed(entry) || mixed(prev)) {
    const load = (e) => doneSets(e).reduce((s, x) => s + (x.w || 0) * x.r, 0);
    const a = load(entry);
    const b = load(prev);
    return a > b + 1e-9 ? 'up' : a < b - 1e-9 ? 'down' : 'same';
  }
  if (topWeight(entry) > topWeight(prev)) return 'up';
  if (topWeight(entry) < topWeight(prev)) return 'down';
  const a = doneReps(entry).reduce((s, r) => s + r, 0);
  const b = doneReps(prev).reduce((s, r) => s + r, 0);
  return a > b ? 'up' : a < b ? 'down' : 'same';
}

// A personal record beats the best estimated 1RM of all earlier sessions.
export function isPr(workouts, entry, workout) {
  if (!hasData(entry)) return false;
  const earlier = history(workouts, entry.exId, workout.dayId).filter(
    (x) => x.workoutId !== workout.id && x.date <= workout.date,
  );
  if (!earlier.length) return false;
  const best = Math.max(...earlier.map((x) => bestE1rm(x.entry)));
  return bestE1rm(entry) > best + 1e-9;
}

// The day after the last finished one, in program order.
export function nextDayId(days, workouts) {
  if (!days.length) return null;
  const last = workouts
    .filter((w) => w.finished)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.startedAt || 0) - (a.startedAt || 0)))[0];
  if (!last) return days[0].id;
  const i = days.findIndex((d) => d.id === last.dayId);
  return days[(i + 1) % days.length].id;
}
