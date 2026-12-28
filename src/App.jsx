import { useEffect, useRef, useState } from 'react';
import * as store from './store.js';
import { useStore, uid } from './store.js';
import * as L from './logic.js';
import { supabase, syncNow, onStatus, status as initialStatus } from './sync.js';
import { GROUP_ORDER } from './catalog.js';

// --- data helpers -----------------------------------------------------------

const days = () => store.all('day').sort((a, b) => (a.order || 0) - (b.order || 0));
const exercises = () => store.all('exercise').sort((a, b) => a.name.localeCompare(b.name));
const workouts = () => store.all('workout');
const exName = (id) => store.get('exercise', id)?.name || 'Übung';
const exGroup = (id) => store.get('exercise', id)?.group || '';
const dayName = (id) => store.get('day', id)?.name || '';
const activeWorkout = () => workouts().find((w) => !w.finished);
const NO_GROUP = 'Ohne Gruppe';
const groupOf = (e) => e.group?.trim() || NO_GROUP;
const groupRank = (g) => (g === NO_GROUP ? 1e9 : GROUP_ORDER.indexOf(g) === -1 ? 1e6 : GROUP_ORDER.indexOf(g));
const groups = () => [...new Set(exercises().map(groupOf))].sort((a, b) => groupRank(a) - groupRank(b) || a.localeCompare(b));

// [[group, items]] in group order; key(item) gives the exercise.
function byGroup(items, key = (x) => x) {
  const map = new Map();
  for (const it of items) {
    const g = groupOf(key(it));
    if (!map.has(g)) map.set(g, []);
    map.get(g).push(it);
  }
  return groups().filter((g) => map.has(g)).map((g) => [g, map.get(g)]);
}

const RESULT = { up: ['↑', 'up'], same: ['=', 'same'], down: ['↓', 'down'], new: ['•', 'new'] };
const RESULT_TITLE = { up: 'Fortschritt', same: 'Wie letztes Mal', down: 'Schlechter', new: 'Erstes Mal' };

function agoText(iso) {
  const n = L.daysAgo(iso);
  return n === 0 ? 'heute' : n === 1 ? 'gestern' : `vor ${n} Tagen`;
}

function targetText(t) {
  if (!t.repMin) return `${t.sets} Sätze`;
  return `${t.sets}×${t.repMin}${t.repMax && t.repMax !== t.repMin ? '–' + t.repMax : ''}`;
}

// Dumbbell rack steps: set per exercise, on by default for "... mit KH".
const isDumbbell = (exId) => {
  const e = store.get('exercise', exId);
  if (!e) return false;
  return e.dumbbells ?? /\bKH\b|Kurzhantel/i.test(e.name);
};
const progOpts = (exId) => ({ dumbbells: isDumbbell(exId), hold: store.get('exercise', exId)?.hold ?? null });

const firstText = (ws, exId, wid) => (L.history(ws, exId).some((x) => x.workoutId !== wid) ? 'Erstes Mal an diesem Tag' : 'Erstes Mal');

// What the next session of a planned exercise starts with. Compared with
// the same day only; the first time on a day, take the last weight from
// any day as a starting point.
// The set behind the best estimated 1RM, as "60×8".
const bestSet = (e) => {
  const b = L.doneSets(e).reduce((m, x) => (!m || L.e1rm(x.w, x.r) > L.e1rm(m.w, m.r) ? x : m), null);
  return b ? `${L.fmtNum(b.w)}×${b.r}` : '';
};

// A note from last time on this day is shown as a reminder next time.
function PrevNote({ text }) {
  return (
    <div className="prev-note small">
      <span className="prev-note-label">Notiz vom letzten Mal</span>
      {text.trim()}
    </div>
  );
}

function plannedStart(it, ws, dayId) {
  const prev = L.previous(ws, it.exId, { date: '9999-12-31', dayId });
  const sug = upSuggestion(it.exId, prev?.entry, it.step) || L.suggest(it, prev?.entry, it.step, progOpts(it.exId));
  const any = prev || L.previous(ws, it.exId, { date: '9999-12-31' });
  return { prev, weight: sug?.weight ?? any?.entry.weight ?? null, up: !!sug?.up, held: !!sug?.held, marked: !!sug?.marked };
}

// "Nächstes Mal erhöhen" ticked last time: go up one step, unless she has
// since chosen to hold that weight.
function upSuggestion(exId, last, step) {
  if (!last?.nextUp || last.weight == null || !L.canRaise(last)) return null;
  if (store.get('exercise', exId)?.hold === L.topWeight(last)) return null;
  return { weight: L.nextWeight(L.topWeight(last), 1, step || 2.5, isDumbbell(exId)), up: true, marked: true };
}

function startWorkout(day) {
  const ws = workouts();
  const entries = day.items.map((it) => {
    const { weight, marked, up, prev } = plannedStart(it, ws, day.id);
    // Different weights per set last time: start with the same pattern,
    // unless the weight goes up.
    const pe = prev?.entry;
    const setW = pe && L.mixed(pe) && !up ? Array.from({ length: it.sets }, (_, i) => L.setWeight(pe, i)) : null;
    const ex = store.get('exercise', it.exId);
    if (marked && ex?.hold != null) store.put('exercise', { ...ex, hold: null });
    return {
      exId: it.exId,
      unilateral: !!store.get('exercise', it.exId)?.unilateral,
      sets: it.sets,
      repMin: it.repMin,
      repMax: it.repMax,
      step: it.step,
      weight,
      setW,
      reps: Array(it.sets).fill(null),
      warmup: it.warmup ? { weight: L.warmupWeight(weight), reps: null, done: false } : null,
      note: '',
    };
  });
  return store.put('workout', { id: uid(), dayId: day.id, date: L.todayIso(), entries, note: '', finished: false, startedAt: Date.now() });
}

// --- small inputs -------------------------------------------------------------

function NumField({ value, onChange, placeholder, className = '', ariaLabel }) {
  const [draft, setDraft] = useState(value === null || value === undefined ? '' : L.fmtNum(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(value === null || value === undefined ? '' : L.fmtNum(value));
  }, [value]);
  return (
    <input
      className={'num ' + className}
      inputMode="decimal"
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={draft}
      onFocus={(e) => {
        focused.current = true;
        e.target.select();
      }}
      onBlur={() => {
        focused.current = false;
        setDraft(value === null || value === undefined ? '' : L.fmtNum(value));
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = L.parseNum(e.target.value);
        if (e.target.value === '' || n !== null) onChange(n);
      }}
    />
  );
}

function Stepper({ value, onChange, step = 2.5, dumbbells = false, placeholder, ariaLabel }) {
  const bump = (d) => onChange(L.nextWeight(value, d, step, dumbbells));
  return (
    <div className="stepper">
      <button type="button" onClick={() => bump(-1)} aria-label="Weniger">−</button>
      <NumField value={value} onChange={onChange} placeholder={placeholder} ariaLabel={ariaLabel} />
      <button type="button" onClick={() => bump(1)} aria-label="Mehr">+</button>
    </div>
  );
}

function Header({ title, onBack, right }) {
  return (
    <header className="top">
      {onBack ? (
        <button className="back" onClick={onBack} aria-label="Zurück">‹</button>
      ) : (
        <span className="back-space" />
      )}
      <h1>{title}</h1>
      <div className="top-right">{right}</div>
    </header>
  );
}

// soft: a workout after a break or illness shows declines in grey, not red.
function ResultBadge({ r, pr, top, soft }) {
  if (!r) return null;
  const [sym, cls] = RESULT[r];
  return (
    <span className="badges">
      {top && (
        <span className="res reached" title="Oberes Ende in allen Sätzen erreicht">
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </span>
      )}
      <span className={'res ' + cls + (soft && r === 'down' ? ' soft' : '')} title={RESULT_TITLE[r]}>{sym}</span>
      {pr && <span className="pr" title="Persönlicher Rekord">PR</span>}
    </span>
  );
}

// --- home ---------------------------------------------------------------------

function Home({ go }) {
  const ds = days();
  const ws = workouts();
  const active = activeWorkout();
  const nextId = L.nextDayId(ds.filter((d) => d.items.length), ws);

  return (
    <>
      <Header title="Training" />
      <main className="pad">
        {active && (
          <button className="card active-card" onClick={() => go('workout', { id: active.id })}>
            <div className="muted small">Training läuft</div>
            <div className="big">{dayName(active.dayId)} · {L.fmtDate(active.date)}</div>
            <div className="small">Weiter ›</div>
          </button>
        )}
        <h2>Trainingstage</h2>
        {ds.map((d) => {
          const last = ws.filter((w) => w.finished && w.dayId === d.id).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
          return (
            <button
              key={d.id}
              className={'card day-card' + (d.id === nextId && !active ? ' next' : '')}
              onClick={() => go('preview', { dayId: d.id })}
            >
              <div className="row between">
                <div className="big">{d.name}</div>
                {d.id === nextId && !active && <span className="chip">als Nächstes</span>}
              </div>
              <div className="muted small">
                {d.items.length ? `${d.items.length} Übungen · ` : 'Keine Übungen · '}
                {last ? `zuletzt ${L.fmtDate(last.date)} (${agoText(last.date)})` : 'noch nie'}
              </div>
            </button>
          );
        })}
        <h2>Sonstiges</h2>
        <button className="card list-card" onClick={() => go('stretch')}>
          <div className="big">Dehnen</div>
          <div className="muted small">Intervall-Timer, z. B. 30-10-30-10-30</div>
        </button>
      </main>
    </>
  );
}

// --- day preview --------------------------------------------------------------

function DayPreview({ dayId, back, go, replace }) {
  const d = store.get('day', dayId);
  if (!d) return <><Header title="Tag" onBack={back} /></>;
  const ws = workouts();
  const active = activeWorkout();
  const start = () => replace('workout', { id: startWorkout(d).id });

  return (
    <>
      <Header title={d.name} onBack={back} />
      <main className="pad">
        {!d.items.length && <p className="muted center">Noch keine Übungen für diesen Tag.</p>}
        {d.items.map((it, i) => {
          const { prev, weight, up, held, marked } = plannedStart(it, ws, d.id);
          return (
            <section className="card preview" key={i}>
              <div className="muted small">{exGroup(it.exId)}</div>
              <div className="row between">
                <div className="big">{exName(it.exId)}</div>
                <span className="chip">{targetText(it)}</span>
              </div>
              <div className="small muted">
                {prev
                  ? `Letztes Mal ${L.fmtDate(prev.date, false)}: ${L.fmtSets(prev.entry)}`
                  : firstText(ws, it.exId)}
              </div>
              {prev?.entry.note?.trim() && <PrevNote text={prev.entry.note} />}
              {weight != null && (
                <div className={'small ' + (up ? 'good' : '')}>
                  Heute: {L.fmtNum(weight)} kg{up ? ' ↑' : ''}{marked ? ' · markiert' : ''}{held ? ' · Gewicht halten, Wdh. steigern' : ''}
                  {it.warmup ? ` · Aufwärmen ${L.fmtNum(L.warmupWeight(weight))} kg` : ''}
                </div>
              )}
            </section>
          );
        })}
        <button className="link center-block" onClick={() => go('day', { dayId: d.id })}>Plan bearbeiten</button>
        <div className="cta">
          {active ? (
            <>
              <p className="muted small center">Beende zuerst das laufende Training ({dayName(active.dayId)}).</p>
              <button className="btn primary" onClick={() => replace('workout', { id: active.id })}>
                Laufendes Training öffnen
              </button>
            </>
          ) : (
            <button className="btn primary" disabled={!d.items.length} onClick={start}>
              Training starten
            </button>
          )}
        </div>
      </main>
    </>
  );
}

// --- workout ------------------------------------------------------------------

function EntryCard({ w, entry, index, update, removeEntry, move, ws }) {
  const prev = L.previous(ws, entry.exId, w)?.entry;
  const sug = upSuggestion(entry.exId, prev, entry.step) || L.suggest(entry, prev, entry.step, progOpts(entry.exId));
  const upWhy = sug?.marked ? 'Letztes Mal markiert: erhöhen' : 'Letztes Mal oberes Ende erreicht';
  const ex = store.get('exercise', entry.exId);
  // Stay at the last weight and add reps; the hint stops until she lifts more.
  const withWeight = (weight) => ({
    weight,
    warmup: entry.warmup && !entry.warmup.done ? { ...entry.warmup, weight: L.warmupWeight(weight) } : entry.warmup,
  });
  const hold = () => {
    if (ex) store.put('exercise', { ...ex, hold: L.topWeight(prev) });
    set(withWeight(L.topWeight(prev)));
  };
  const unhold = () => {
    if (ex) store.put('exercise', { ...ex, hold: null });
    set(withWeight(L.nextWeight(L.topWeight(prev), 1, entry.step, isDumbbell(entry.exId))));
  };
  // Judge the result only once every set is logged, not halfway through.
  const r = w.finished || entry.reps.every((x) => x != null) ? L.compare(entry, prev) : null;
  const pr = w.finished && L.isPr(ws, entry, w);
  const set = (patch) => update(index, { ...entry, ...patch });
  const setRep = (i, v) => {
    const reps = [...entry.reps];
    reps[i] = v;
    set({ reps });
  };
  const setW = (i, v) => {
    const a = Array.from({ length: entry.reps.length }, (_, k) => entry.setW?.[k] ?? null);
    a[i] = v;
    set({ setW: a });
  };
  const perSet = !!entry.setW;
  const sides = entry.side || { L: [...entry.reps], R: [...entry.reps] };
  const setSide = (i, k, v) => {
    const side = { L: [...sides.L], R: [...sides.R] };
    side[k][i] = v;
    const reps = [...entry.reps];
    reps[i] = L.combineSides(side.L[i], side.R[i]);
    set({ side, reps });
  };
  const resize = (n) => {
    const fit = (a) => Array.from({ length: n }, (_, i) => a[i] ?? null);
    set({ reps: fit(entry.reps), ...(entry.setW ? { setW: fit(entry.setW) } : {}), ...(entry.side ? { side: { L: fit(entry.side.L), R: fit(entry.side.R) } } : {}) });
  };
  const toggleSides = () => {
    const on = !entry.unilateral;
    const ex = store.get('exercise', entry.exId);
    if (ex) store.put('exercise', { ...ex, unilateral: on });
    set({ unilateral: on, side: on ? { L: [...entry.reps], R: [...entry.reps] } : null });
  };
  const perSide = (e) => (e?.unilateral ? ' je Seite' : '');
  const target = entry.repMin ? targetText(entry) : `${entry.reps.length} Sätze`;

  return (
    <section className="card entry">
      <div className="row between">
        <div>
          <div className="muted small">
            {exGroup(entry.exId)}
            {L.moved(w.entries)[index] && <span className="moved"> · als Nr. {index + 1} (Plan: {L.moved(w.entries)[index].plan})</span>}
          </div>
          <div className="big">{exName(entry.exId)}</div>
        </div>
        <ResultBadge r={r} pr={pr} top={r && L.topReached(entry)} soft={w.pause} />
      </div>
      <div className="meta small">
        <span className="chip">{target}</span>
        {prev ? (
          <span className="muted">
            Letztes Mal: {L.fmtSets(prev, perSide(prev))}
          </span>
        ) : (
          <span className="muted">{firstText(ws, entry.exId, w.id)}</span>
        )}
      </div>
      {prev?.note?.trim() && <PrevNote text={prev.note} />}
      {sug?.up && entry.weight !== sug.weight && !w.finished && (
        <div className="hint">
          <button className="hint-main" onClick={() => set({ weight: sug.weight })}>
            {upWhy} – {L.fmtNum(sug.weight)} kg versuchen?
          </button>
          <button className="hint-alt" onClick={hold}>Nein, Wdh. steigern</button>
        </div>
      )}
      {sug?.up && entry.weight === sug.weight && !L.hasData(entry) && (
        <div className="hint ok">
          {sug.marked ? '↑ Gewicht erhöht, wie letztes Mal markiert' : '↑ Gewicht erhöht: letztes Mal oberes Ende erreicht'}
          <button className="hint-alt" onClick={hold}>Lieber {L.fmtNum(L.topWeight(prev))} kg halten, Wdh. steigern</button>
        </div>
      )}
      {sug?.held && !w.finished && (
        <div className="hint held">
          Gewicht {L.fmtNum(L.topWeight(prev))} kg gehalten – Wiederholungen steigern
          <button className="hint-alt" onClick={unhold}>Doch erhöhen</button>
        </div>
      )}

      <div className="field">
        <label>{entry.unilateral ? 'Gewicht je Seite, kg' : 'Gewicht, kg'}</label>
        <Stepper value={entry.weight} step={entry.step || 2.5} dumbbells={isDumbbell(entry.exId)} onChange={(v) => set({ weight: v })} ariaLabel="Arbeitsgewicht" />
      </div>

      {entry.warmup && (
        <div className="set-row warm">
          <span className="set-label">Aufwärmen</span>
          <NumField className="w-sm" value={entry.warmup.weight} onChange={(v) => set({ warmup: { ...entry.warmup, weight: v } })} ariaLabel="Aufwärmgewicht" />
          <span className="muted small">kg ×</span>
          <NumField className="w-sm" value={entry.warmup.reps} placeholder="—" onChange={(v) => set({ warmup: { ...entry.warmup, reps: v, done: v != null } })} ariaLabel="Aufwärm-Wiederholungen" />
          <button
            className={'tick' + (entry.warmup.done ? ' on' : '')}
            onClick={() => set({ warmup: { ...entry.warmup, done: !entry.warmup.done } })}
            aria-label="Aufwärmen erledigt"
          >
            ✓
          </button>
        </div>
      )}

      {entry.reps.map((rep, i) => (
        <div className="set-row" key={i}>
          <span className="set-label">Satz {i + 1}</span>
          {perSet && (
            <span className="set-w">
              <NumField
                className="w-sm"
                value={entry.setW[i]}
                placeholder={L.fmtNum(entry.weight) || '—'}
                onChange={(v) => setW(i, v)}
                ariaLabel={`Gewicht, Satz ${i + 1}`}
              />
              <span className="muted small">kg</span>
            </span>
          )}
          {entry.unilateral ? (
            ['L', 'R'].map((k) => (
              <span className="side" key={k}>
                <span className="muted small">{k}</span>
                <NumField
                  className="w-sm"
                  value={sides[k][i]}
                  placeholder={(prev?.side?.[k]?.[i] ?? prev?.reps?.[i]) != null ? String(prev?.side?.[k]?.[i] ?? prev.reps[i]) : '—'}
                  onChange={(v) => setSide(i, k, v)}
                  ariaLabel={`Wiederholungen ${k === 'L' ? 'links' : 'rechts'}, Satz ${i + 1}`}
                />
              </span>
            ))
          ) : (
            <>
              <NumField
                className="w-md"
                value={rep}
                placeholder={prev?.reps?.[i] != null ? String(prev.reps[i]) : '—'}
                onChange={(v) => setRep(i, v)}
                ariaLabel={`Wiederholungen, Satz ${i + 1}`}
              />
              <span className="muted small">Wdh.</span>
            </>
          )}
          {rep != null && entry.repMax && (
            <span className={'small ' + (rep >= entry.repMax ? 'good' : rep < entry.repMin && !w.pause ? 'bad' : 'muted')}>
              {rep >= entry.repMax ? 'oben' : rep < entry.repMin ? 'zu wenig' : ''}
            </span>
          )}
        </div>
      ))}
      <div className="row gap">
        <button className="link small" onClick={() => resize(entry.reps.length + 1)}>+ Satz</button>
        {entry.reps.length > 1 && (
          <button className="link small" onClick={() => resize(entry.reps.length - 1)}>− Satz</button>
        )}
        <button className="link small" onClick={() => set({ setW: perSet ? null : Array(entry.reps.length).fill(null) })}>
          {perSet ? 'ein Gewicht' : 'Gewicht je Satz'}
        </button>
        <button className="link small" onClick={toggleSides}>{entry.unilateral ? 'beidseitig' : 'links/rechts'}</button>
        {!entry.warmup && (
          <button className="link small" onClick={() => set({ warmup: { weight: L.warmupWeight(entry.weight), reps: null, done: false } })}>
            + Aufwärmen
          </button>
        )}
        {index > 0 && <button className="link small" onClick={() => move(index, -1)} aria-label="Nach oben">↑ hoch</button>}
        {index < w.entries.length - 1 && <button className="link small" onClick={() => move(index, 1)} aria-label="Nach unten">↓ runter</button>}
        {entry.extra && (
          <button className="link small danger" onClick={() => removeEntry(index)}>entfernen</button>
        )}
      </div>
      <textarea
        className="note"
        rows={1}
        placeholder="Notiz – erscheint nächstes Mal"
        value={entry.note || ''}
        onChange={(e) => set({ note: e.target.value })}
      />
      <label className={'check next-up' + (L.canRaise(entry) ? '' : ' off')}>
        <input
          type="checkbox"
          disabled={!L.canRaise(entry)}
          checked={!!entry.nextUp && L.canRaise(entry)}
          onChange={(e) => set({ nextUp: e.target.checked })}
        />
        <span>
          Nächstes Mal erhöhen
          {!L.canRaise(entry) && <span className="muted small"> – erst, wenn {entry.repMax ? 'alle Sätze oben sind' : 'alle Sätze eingetragen sind'}</span>}
        </span>
      </label>
    </section>
  );
}

// Pick an exercise: first a muscle group, then the exercise; search covers all.
function AddExercise({ onAdd, onClose }) {
  const [q, setQ] = useState('');
  const [group, setGroup] = useState(null);
  const query = q.trim().toLowerCase();
  const list = exercises().filter(
    (e) => (!group || groupOf(e) === group) && (!query || (e.name + ' ' + e.group).toLowerCase().includes(query)),
  );
  const create = () => {
    const e = store.put('exercise', { id: uid(), name: q.trim(), group: group && group !== NO_GROUP ? group : '' });
    onAdd(e.id);
  };
  return (
    <div className="sheet" onClick={onClose}>
      <div className="sheet-body" onClick={(e) => e.stopPropagation()}>
        <div className="row between">
          <h2>Übung hinzufügen</h2>
          <button className="link" onClick={onClose}>Schließen</button>
        </div>
        <input className="text" placeholder="Suchen oder neuer Name" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="chips">
          <button className={'chip-btn' + (!group ? ' on' : '')} onClick={() => setGroup(null)}>Alle</button>
          {groups().map((g) => (
            <button key={g} className={'chip-btn' + (group === g ? ' on' : '')} onClick={() => setGroup(g)}>{g}</button>
          ))}
        </div>
        <div className="list">
          {byGroup(list).map(([g, items]) => (
            <div key={g}>
              {!group && <div className="list-head">{g}</div>}
              {items.map((e) => (
                <button key={e.id} className="list-item" onClick={() => onAdd(e.id)}>{e.name}</button>
              ))}
            </div>
          ))}
          {!list.length && !q.trim() && <p className="muted small">Keine Übungen in dieser Gruppe.</p>}
          {q.trim() && !exercises().some((e) => e.name.toLowerCase() === query) && (
            <button className="list-item" onClick={create}>
              + Neu: „{q.trim()}“{group && group !== NO_GROUP ? ` in ${group}` : ''}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Workout({ id, back }) {
  const w = store.get('workout', id);
  const [adding, setAdding] = useState(false);
  if (!w) return <><Header title="Training" onBack={back} /><main className="pad muted">Training gelöscht.</main></>;
  const ws = workouts();
  const save = (patch) => store.put('workout', { ...w, ...patch });
  const update = (i, entry) => {
    const entries = [...w.entries];
    entries[i] = entry;
    save({ entries });
  };
  const removeEntry = (i) => save({ entries: w.entries.filter((_, j) => j !== i) });
  // Only this workout; the day's plan stays as it is.
  const move = (i, d) => save({ entries: L.moveEntry(w.entries, i, d) });
  const addEntry = (exId) => {
    const prev = (L.previous(ws, exId, w) || L.previous(ws, exId, { date: w.date }))?.entry;
    save({
      entries: [
        ...w.entries,
        {
          exId,
          extra: true,
          unilateral: !!store.get('exercise', exId)?.unilateral,
          sets: prev?.reps?.length || 1,
          repMin: prev?.repMin || null,
          repMax: prev?.repMax || null,
          step: prev?.step || 2.5,
          weight: prev ? L.topWeight(prev) : null,
          reps: Array(prev?.reps?.length || 1).fill(null),
          warmup: null,
          note: '',
        },
      ],
    });
    setAdding(false);
  };
  const finish = () => {
    save({ finished: true, finishedAt: Date.now() });
    back();
  };
  const del = () => {
    if (confirm('Dieses Training löschen?')) {
      store.remove('workout', w.id);
      back();
    }
  };
  const doneCount = w.entries.filter(L.hasData).length;

  return (
    <>
      <Header
        title={`${dayName(w.dayId)}`}
        onBack={back}
        right={<input type="date" className="date" value={w.date} onChange={(e) => e.target.value && save({ date: e.target.value })} />}
      />
      <main className={'pad' + (w.finished ? '' : ' with-timer')}>
        {w.entries.map((e, i) => (
          <EntryCard key={`${e.exId}-${i}`} w={w} entry={e} index={i} update={update} removeEntry={removeEntry} move={move} ws={ws} />
        ))}
        <button className="btn ghost" onClick={() => setAdding(true)}>+ Übung</button>
        <textarea className="note big-note" rows={2} placeholder="Notiz zum Training" value={w.note || ''} onChange={(e) => save({ note: e.target.value })} />
        <label className="check pause">
          <input type="checkbox" checked={!!w.pause} onChange={(e) => save({ pause: e.target.checked })} />
          <span>
            Nach Pause oder Krankheit
            <span className="muted small"> – Rückgänge grau statt rot</span>
          </span>
        </label>
        {!w.finished ? (
          <button className="btn primary" onClick={finish}>
            Training beenden ({doneCount}/{w.entries.length})
          </button>
        ) : (
          <button className="btn" onClick={() => save({ finished: false })}>Wieder öffnen</button>
        )}
        <button className="link danger center-block" onClick={del}>Training löschen</button>
      </main>
      {!w.finished && <RestTimer />}
      {adding && <AddExercise onAdd={addEntry} onClose={() => setAdding(false)} />}
    </>
  );
}

// --- rest timer -----------------------------------------------------------------
// Started by hand and counts up, so a longer break (changing weights) needs
// no stopping. Kept per device; times come from timestamps, so the clock is
// right again after the app was in the background.

const TIMER_KEY = 'gymlog:timer';
const loadTimer = () => {
  try {
    return JSON.parse(localStorage.getItem(TIMER_KEY));
  } catch {
    return null;
  }
};
const saveTimer = (t) => {
  try {
    if (t) localStorage.setItem(TIMER_KEY, JSON.stringify(t));
    else localStorage.removeItem(TIMER_KEY);
  } catch {}
};

// Optional: also start the iPhone's own timer through a Shortcut, which
// rings even when this app is in the background. Per device.
const PREFS_KEY = 'gymlog:prefs';
const loadPrefs = () => {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY)) || {};
  } catch {
    return {};
  }
};
const savePrefs = (p) => {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {}
};
// iOS does not pass URL input from a web app to a Shortcut. Either the
// seconds go through the clipboard to one Shortcut ("Pause"), or there is
// one Shortcut per duration with the time set inside ("Pause 90").
const shortcutName = (prefix, sec) => `${prefix} ${sec}`;
const runUrl = (name) => `shortcuts://run-shortcut?name=${encodeURIComponent(name)}`;
function runShortcut(prefs, sec) {
  const prefix = prefs.shortcutName || 'Pause';
  if (prefs.shortcutMode === 'fixed') {
    window.location.href = runUrl(shortcutName(prefix, sec));
    return;
  }
  // Start the write inside the tap, then switch apps right away.
  try {
    navigator.clipboard?.writeText(String(sec)).catch(() => {});
  } catch {}
  window.location.href = runUrl(prefix);
}

let audio;
function unlockAudio() {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    audio.resume?.();
  } catch {}
}
function beep(tones = [[0, 880], [0.25, 880], [0.5, 1175]]) {
  try {
    if (!audio) return;
    for (const [at, f] of tones) {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.25, audio.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + at + 0.2);
      o.connect(g).connect(audio.destination);
      o.start(audio.currentTime + at);
      o.stop(audio.currentTime + at + 0.2);
    }
    navigator.vibrate?.([200, 100, 200]);
  } catch {}
}

function RestTimer() {
  const [t, setT] = useState(loadTimer);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!t) return;
    const id = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, [t]);
  const elapsed = t ? Date.now() - t.start : 0;
  const done = t && elapsed >= t.target;
  useEffect(() => {
    if (done && !t.beeped) {
      beep();
      const next = { ...t, beeped: true };
      saveTimer(next);
      setT(next);
    }
  }, [done]);
  const update = (next) => {
    saveTimer(next);
    setT(next);
  };
  const prefs = loadPrefs();
  const start = (sec) => {
    // With the iPhone timer on, it alone counts: no clock in the app.
    if (prefs.shortcut) {
      runShortcut(prefs, sec);
      return;
    }
    unlockAudio();
    update({ start: Date.now(), target: sec * 1000 });
  };

  if (!t || prefs.shortcut) {
    return (
      <div className="timer">
        <span className="muted small">{prefs.shortcut ? 'Pause · iPhone-Timer' : 'Pause'}</span>
        <button className="chip-btn" onClick={() => start(90)}>1:30</button>
        <button className="chip-btn" onClick={() => start(180)}>3:00</button>
      </div>
    );
  }
  return (
    <div className={'timer running' + (done ? ' done' : '')}>
      <div className="timer-clock">
        <span className="timer-time">{L.fmtClock(elapsed)}</span>
        <span className="small">{done ? 'Pause vorbei' : `von ${L.fmtClock(t.target)}`}</span>
      </div>
      <div className="timer-bar"><i style={{ width: `${Math.min(100, (elapsed / t.target) * 100)}%` }} /></div>
      <button className="chip-btn" onClick={() => update({ ...t, target: t.target + 30000, beeped: elapsed >= t.target + 30000 })}>+30 s</button>
      <button className="chip-btn" onClick={() => update(null)}>Stopp</button>
    </div>
  );
}

// --- stretching ---------------------------------------------------------------
// Interval timer: "30-10-30-10-30" = stretch 30 s, rest 10 s, ... Patterns are
// synced; the screen is kept on while it runs, since iOS pauses web apps in
// the background.

const DEFAULT_PATTERNS = ['30-10-30-10-30'];
const stretchDoc = () => store.get('setting', 'stretch') || { id: 'stretch', patterns: DEFAULT_PATTERNS };

function useWakeLock(on) {
  useEffect(() => {
    if (!on || !navigator.wakeLock) return;
    let lock;
    let alive = true;
    const req = () => navigator.wakeLock.request('screen').then((l) => { if (alive) lock = l; else l.release(); }).catch(() => {});
    req();
    const vis = () => document.visibilityState === 'visible' && req();
    document.addEventListener('visibilitychange', vis);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', vis);
      lock?.release().catch(() => {});
    };
  }, [on]);
}

function Stretch({ back }) {
  const doc = stretchDoc();
  const [run, setRun] = useState(null); // { pattern, start, pausedAt, pausedTotal }
  const [, tick] = useState(0);
  const [draft, setDraft] = useState('');
  const lastPhase = useRef(null);
  useWakeLock(!!run && !run.pausedAt);
  useEffect(() => {
    if (!run) return;
    const id = setInterval(() => tick((n) => n + 1), 200);
    return () => clearInterval(id);
  }, [run]);

  const now = run?.pausedAt || Date.now();
  const ph = run ? L.phaseAt(run.pattern, now - run.start - run.pausedTotal) : null;
  useEffect(() => {
    if (!ph) return;
    const key = ph.done ? 'done' : ph.i;
    if (lastPhase.current !== null && lastPhase.current !== key) {
      if (ph.done) beep([[0, 1175], [0.25, 1175], [0.5, 1568]]);
      else if (ph.i % 2) beep([[0, 660]]);
      else beep([[0, 880], [0.2, 1175]]);
    }
    lastPhase.current = key;
  });

  const save = (patterns) => store.put('setting', { ...doc, patterns });
  const add = () => {
    const p = L.parsePattern(draft);
    if (!p) return;
    const text = p.join('-');
    if (!doc.patterns.includes(text)) save([...doc.patterns, text]);
    setDraft('');
  };
  const start = (text) => {
    unlockAudio();
    lastPhase.current = null;
    setRun({ pattern: L.parsePattern(text), text, start: Date.now(), pausedAt: null, pausedTotal: 0 });
  };
  const pause = () => setRun({ ...run, pausedAt: Date.now() });
  const resume = () => setRun({ ...run, pausedAt: null, pausedTotal: run.pausedTotal + Date.now() - run.pausedAt });

  if (run) {
    const sets = Math.ceil(run.pattern.length / 2);
    const rest = ph.i % 2 === 1;
    const len = run.pattern[ph.i] * 1000;
    return (
      <>
        <Header title="Dehnen" onBack={() => setRun(null)} />
        <main className="pad">
          <section className={'card stretch-run' + (ph.done ? ' done' : rest ? ' rest' : '')}>
            <div className="muted">{run.text}</div>
            <div className="stretch-phase">{ph.done ? 'Fertig' : rest ? 'Pause' : `Dehnen ${ph.i / 2 + 1}/${sets}`}</div>
            <div className="stretch-time">{ph.done ? '✓' : Math.ceil(ph.left / 1000)}</div>
            <div className="timer-bar"><i style={{ width: `${ph.done ? 100 : ((len - ph.left) / len) * 100}%` }} /></div>
            {!ph.done && ph.i + 1 < run.pattern.length && (
              <div className="small muted">Danach: {ph.i % 2 ? 'Dehnen' : 'Pause'} {run.pattern[ph.i + 1]} s</div>
            )}
          </section>
          {ph.done ? (
            <button className="btn primary" onClick={() => start(run.text)}>Nochmal</button>
          ) : run.pausedAt ? (
            <button className="btn primary" onClick={resume}>Weiter</button>
          ) : (
            <button className="btn" onClick={pause}>Anhalten</button>
          )}
          <button className="btn" onClick={() => setRun(null)}>{ph.done ? 'Zurück' : 'Stopp'}</button>
        </main>
      </>
    );
  }

  return (
    <>
      <Header title="Dehnen" onBack={back} />
      <main className="pad">
        <p className="muted small">Sekunden Dehnen und Pause im Wechsel. Der Bildschirm bleibt an, solange der Timer läuft.</p>
        {doc.patterns.map((t) => (
          <div key={t} className="card row between">
            <button className="stretch-start" onClick={() => start(t)}>
              <span className="big">{t}</span>
              <span className="muted small"> · {L.fmtClock(L.parsePattern(t).reduce((a, b) => a + b, 0) * 1000)}</span>
            </button>
            <button className="btn primary stretch-go" onClick={() => start(t)}>Start</button>
            {doc.patterns.length > 1 && (
              <button className="link danger" aria-label={`${t} löschen`} onClick={() => save(doc.patterns.filter((x) => x !== t))}>✕</button>
            )}
          </div>
        ))}
        <div className="row gap stretch-add">
          <input className="text" style={{ flex: 1, width: 'auto', minWidth: 0, margin: 0 }} placeholder="z. B. 45-15-45" value={draft} onChange={(e) => setDraft(e.target.value)} inputMode="numeric" />
          <button className="btn" style={{ margin: 0, flex: '0 0 auto' }} onClick={add} disabled={!L.parsePattern(draft)}>Hinzufügen</button>
        </div>
      </main>
    </>
  );
}

// --- history ------------------------------------------------------------------

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

// Month grid of training days; the colour shows which Tag it was.
function Calendar({ ws, go }) {
  const today = L.todayIso();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [y, m] = month.split('-').map(Number);
  const shift = (n) => {
    const d = new Date(y, m - 1 + n, 1);
    setMonth(L.todayIso(d).slice(0, 7));
  };
  const dayIndex = Object.fromEntries(days().map((d, i) => [d.id, i]));
  const byDate = {};
  for (const w of ws) if (w.date.startsWith(month)) (byDate[w.date] ||= []).push(w);
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const count = new Date(y, m, 0).getDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];
  const total = Object.values(byDate).reduce((n, l) => n + l.length, 0);
  return (
    <section className="card cal">
      <div className="row between">
        <button className="icon" onClick={() => shift(-1)} aria-label="Vorheriger Monat">‹</button>
        <div className="big">{MONTHS[m - 1]} {y}</div>
        <button className="icon" onClick={() => shift(1)} aria-label="Nächster Monat">›</button>
      </div>
      <div className="cal-grid">
        {WEEKDAYS.map((d) => <div key={d} className="cal-wd">{d}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={i} />;
          const iso = `${month}-${String(d).padStart(2, '0')}`;
          const list = byDate[iso];
          const w = list?.[0];
          const cls = 'cal-day' + (w ? ` on t${(dayIndex[w.dayId] ?? 0) % 3}` : '') + (iso === today ? ' today' : '');
          return w ? (
            <button key={i} className={cls} onClick={() => go('workout', { id: w.id })} aria-label={`${L.fmtDate(iso)}: ${list.map((x) => dayName(x.dayId)).join(', ')}`}>
              <span>{d}</span>
              <span className="cal-tag">{list.map((x) => dayName(x.dayId).replace(/^Tag\s*/, 'T')).join('+')}</span>
            </button>
          ) : (
            <div key={i} className={cls}><span>{d}</span></div>
          );
        })}
      </div>
      <div className="muted small center">
        {total ? `${total} ${total === 1 ? 'Training' : 'Trainings'} im ${MONTHS[m - 1]}` : `Keine Trainings im ${MONTHS[m - 1]}`}
      </div>
    </section>
  );
}

function HistoryView({ go }) {
  const all = workouts();
  const ws = all.filter((w) => w.finished).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return (
    <>
      <Header title="Verlauf" />
      <main className="pad">
        <Calendar ws={all} go={go} />
        {!ws.length && <p className="muted center">Noch keine abgeschlossenen Trainings.</p>}
        {ws.map((w) => (
          <button key={w.id} className="card hist" onClick={() => go('workout', { id: w.id })}>
            <div className="row between">
              <div className="big">{dayName(w.dayId)} · {L.fmtDate(w.date)}</div>
              {w.pause && <span className="chip">nach Pause</span>}
            </div>
            {w.entries.map((e, i) => [e, i]).filter(([e]) => L.hasData(e)).map(([e, i]) => {
              const prev = L.previous(all, e.exId, w)?.entry;
              const mv = L.moved(w.entries)[i];
              return (
                <div key={i} className="hist-line small">
                  <span className="hist-name">{exName(e.exId)}</span>
                  {mv && <span className="moved" title={`Plan: Nr. ${mv.plan}`}>Nr. {mv.now}</span>}
                  <span className="muted">{L.fmtSets(e)}</span>
                  <ResultBadge r={L.compare(e, prev)} pr={L.isPr(all, e, w)} top={L.topReached(e)} soft={w.pause} />
                </div>
              );
            })}
            {w.note && <div className="muted small hist-note">{w.note}</div>}
          </button>
        ))}
      </main>
    </>
  );
}

// --- progress -----------------------------------------------------------------

function Chart({ points }) {
  // points: [{x: label, y1: weight, y2: e1rm}]
  if (points.length < 2) return <p className="muted small">Das Diagramm erscheint nach zwei Trainings.</p>;
  const W = 340, H = 180, P = { l: 34, r: 10, t: 12, b: 24 };
  const ys = points.flatMap((p) => [p.y1, p.y2]);
  let lo = Math.min(...ys), hi = Math.max(...ys);
  const pad = Math.max(1, (hi - lo) * 0.1);
  lo = Math.max(0, lo - pad);
  hi = hi + pad;
  const x = (i) => P.l + (i * (W - P.l - P.r)) / (points.length - 1);
  const y = (v) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  const line = (k) => points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join('');
  const ticks = [lo, (lo + hi) / 2, hi];
  const labelEvery = Math.ceil(points.length / 5);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Fortschrittsdiagramm">
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} className="grid" />
          <text x={P.l - 6} y={y(t) + 4} className="axis" textAnchor="end">{Math.round(t)}</text>
        </g>
      ))}
      {points.map((p, i) =>
        i % labelEvery === 0 || i === points.length - 1 ? (
          <text key={i} x={x(i)} y={H - 6} className="axis" textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}>{p.x}</text>
        ) : null,
      )}
      <path d={line('y2')} className="l2" />
      <path d={line('y1')} className="l1" />
      {points.map((p, i) => (
        <circle key={i} cx={x(i)} cy={y(p.y1)} r="3.5" className="d1" />
      ))}
    </svg>
  );
}

function ProgressList({ go }) {
  const ws = workouts();
  const list = exercises()
    .map((e) => ({ e, h: L.history(ws, e.id) }))
    .filter((x) => x.h.length);
  return (
    <>
      <Header title="Fortschritt" />
      <main className="pad">
        {!list.length && <p className="muted center">Daten erscheinen nach dem ersten Training.</p>}
        {byGroup(list, (x) => x.e).map(([g, items]) => (
          <div key={g}>
            <h2>{g}</h2>
            {items.map(({ e, h }) => {
              const last = h[h.length - 1];
              const diff = L.topWeight(last.entry) - L.topWeight(h[0].entry);
              return (
                <button key={e.id} className="card list-card" onClick={() => go('exercise', { exId: e.id })}>
                  <div className="row between">
                    <div className="big">{e.name}</div>
                    <div className="right">
                      <div className="big">{L.fmtNum(L.topWeight(last.entry))} kg</div>
                      <div className={'small ' + (diff > 0 ? 'good' : 'muted')}>
                        {h.length > 1 ? (diff > 0 ? '+' : '') + L.fmtNum(diff) + ' kg' : 'neu'}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        ))}
      </main>
    </>
  );
}

function ExerciseProgress({ exId, back, go }) {
  const ws = workouts();
  const h = L.history(ws, exId);
  const best = h.reduce((b, x) => (L.bestE1rm(x.entry) > (b ? L.bestE1rm(b.entry) : 0) ? x : b), null);
  const maxW = h.reduce((b, x) => (!b || L.topWeight(x.entry) > L.topWeight(b.entry) ? x : b), null);
  const points = h.map((x) => ({ x: L.fmtDate(x.date, false), y1: L.topWeight(x.entry), y2: Math.round(L.bestE1rm(x.entry) * 10) / 10 }));
  return (
    <>
      <Header title={exName(exId)} onBack={back} />
      <main className="pad">
        <div className="stats">
          <div className="stat">
            <div className="muted small">Max. Gewicht</div>
            <div className="big">{maxW ? L.fmtNum(L.topWeight(maxW.entry)) : '—'} kg</div>
            <div className="muted small">{maxW ? L.fmtDate(maxW.date) : ''}</div>
          </div>
          <div className="stat">
            <div className="muted small">Rekord (≈1RM)</div>
            <div className="big">{best ? L.fmtNum(Math.round(L.bestE1rm(best.entry) * 10) / 10) : '—'} kg</div>
            <div className="muted small">{best ? bestSet(best.entry) : ''}</div>
          </div>
          <div className="stat">
            <div className="muted small">Trainings</div>
            <div className="big">{h.length}</div>
          </div>
        </div>
        <div className="card">
          <Chart points={points} />
          <div className="legend small">
            <span><i className="sw s1" />Arbeitsgewicht</span>
            <span><i className="sw s2" />≈1RM</span>
          </div>
        </div>
        <h2>Alle Trainings</h2>
        {[...h].reverse().map((x) => {
          const wk = store.get('workout', x.workoutId);
          const prev = L.previous(ws, exId, wk)?.entry;
          const mv = wk && L.moved(wk.entries)[wk.entries.indexOf(x.entry)];
          return (
            <button key={x.workoutId} className="card hist" onClick={() => go('workout', { id: x.workoutId })}>
              <div className="hist-line">
                <span className="hist-name">
                  {L.fmtDate(x.date)} <span className="muted small">{dayName(wk?.dayId)}</span>
                  {mv && <span className="moved small"> · als Nr. {mv.now} (Plan: {mv.plan})</span>}
                </span>
                <span>{L.fmtSets(x.entry)}</span>
                <ResultBadge r={L.compare(x.entry, prev)} top={L.topReached(x.entry)} soft={wk?.pause} />
              </div>
              {x.entry.note && <div className="muted small hist-note">{x.entry.note}</div>}
            </button>
          );
        })}
      </main>
    </>
  );
}

// --- program ------------------------------------------------------------------

function ProgramView({ go }) {
  const ds = days();
  const addDay = () => {
    const d = store.put('day', { id: uid(), name: `Tag ${ds.length + 1}`, order: (ds.at(-1)?.order || 0) + 1, items: [] });
    go('day', { dayId: d.id });
  };
  return (
    <>
      <Header title="Plan" />
      <main className="pad">
        {ds.map((d) => (
          <button key={d.id} className="card list-card" onClick={() => go('day', { dayId: d.id })}>
            <div className="big">{d.name}</div>
            <div className="muted small">{d.items.map((it) => exName(it.exId)).join(' · ') || 'Leer'}</div>
          </button>
        ))}
        <button className="btn ghost" onClick={addDay}>+ Tag</button>
        <button className="btn ghost" onClick={() => go('exercises')}>Übungen nach Muskelgruppen</button>
      </main>
    </>
  );
}

function DayEditor({ dayId, back }) {
  const d = store.get('day', dayId);
  const [adding, setAdding] = useState(false);
  if (!d) return <><Header title="Tag" onBack={back} /></>;
  const save = (patch) => store.put('day', { ...d, ...patch });
  const setItem = (i, patch) => save({ items: d.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  const move = (i, dir) => {
    const items = [...d.items];
    const j = i + dir;
    if (j < 0 || j >= items.length) return;
    [items[i], items[j]] = [items[j], items[i]];
    save({ items });
  };
  return (
    <>
      <Header title={d.name} onBack={back} />
      <main className="pad">
        <div className="field">
          <label>Name des Tages</label>
          <input className="text" value={d.name} onChange={(e) => save({ name: e.target.value })} />
        </div>
        {d.items.map((it, i) => (
          <section className="card" key={i}>
            <div className="row between">
              <div>
                <div className="muted small">{exGroup(it.exId)}</div>
                <div className="big">{exName(it.exId)}</div>
              </div>
              <div className="row">
                <button className="icon" onClick={() => move(i, -1)} aria-label="Nach oben">↑</button>
                <button className="icon" onClick={() => move(i, 1)} aria-label="Nach unten">↓</button>
              </div>
            </div>
            <div className="grid4">
              <div className="field">
                <label>Sätze</label>
                <NumField value={it.sets} onChange={(v) => v && setItem(i, { sets: v })} />
              </div>
              <div className="field">
                <label>Wdh. von</label>
                <NumField value={it.repMin} onChange={(v) => setItem(i, { repMin: v })} />
              </div>
              <div className="field">
                <label>bis</label>
                <NumField value={it.repMax} onChange={(v) => setItem(i, { repMax: v })} />
              </div>
              <div className="field">
                <label>Schritt, kg</label>
                <NumField value={it.step} onChange={(v) => setItem(i, { step: v })} />
              </div>
            </div>
            <div className="row between">
              <label className="check">
                <input type="checkbox" checked={!!it.warmup} onChange={(e) => setItem(i, { warmup: e.target.checked })} /> Aufwärmsatz
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={!!store.get('exercise', it.exId)?.unilateral}
                  onChange={(e) => {
                    const ex = store.get('exercise', it.exId);
                    if (ex) store.put('exercise', { ...ex, unilateral: e.target.checked });
                  }}
                />{' '}
                Links/rechts
              </label>
              <button className="link small danger" onClick={() => save({ items: d.items.filter((_, j) => j !== i) })}>Entfernen</button>
            </div>
          </section>
        ))}
        <button className="btn ghost" onClick={() => setAdding(true)}>+ Übung</button>
        <button
          className="link danger center-block"
          onClick={() => {
            if (confirm(`„${d.name}“ aus dem Plan löschen? Der Trainingsverlauf bleibt erhalten.`)) {
              store.remove('day', d.id);
              back();
            }
          }}
        >
          Tag löschen
        </button>
      </main>
      {adding && (
        <AddExercise
          onClose={() => setAdding(false)}
          onAdd={(exId) => {
            save({ items: [...d.items, { exId, sets: 2, repMin: 8, repMax: 10, warmup: true, step: 2.5 }] });
            setAdding(false);
          }}
        />
      )}
    </>
  );
}

function ExercisesEditor({ back }) {
  useStore();
  const gs = groups().filter((g) => g !== NO_GROUP);
  return (
    <>
      <Header title="Übungen" onBack={back} />
      <main className="pad">
        <datalist id="groups">
          {gs.map((g) => <option key={g} value={g} />)}
        </datalist>
        {byGroup(exercises()).map(([g, items]) => (
          <div key={g}>
            <h2>{g}</h2>
            {items.map((e) => (
              <section className="card" key={e.id}>
                <div className="field">
                  <label>Name</label>
                  <input className="text" value={e.name} onChange={(ev) => store.put('exercise', { ...e, name: ev.target.value })} />
                </div>
                <div className="field">
                  <label>Muskelgruppe</label>
                  <input className="text" list="groups" value={e.group} onChange={(ev) => store.put('exercise', { ...e, group: ev.target.value })} />
                </div>
                <label className="check">
                  <input type="checkbox" checked={!!e.unilateral} onChange={(ev) => store.put('exercise', { ...e, unilateral: ev.target.checked })} /> Links und rechts getrennt
                </label>
                <label className="check">
                  <input type="checkbox" checked={isDumbbell(e.id)} onChange={(ev) => store.put('exercise', { ...e, dumbbells: ev.target.checked })} /> Kurzhanteln (bis 10 kg in 1-kg-Schritten, dann 2,5 kg)
                </label>
                {e.hold != null && (
                  <label className="check">
                    <input type="checkbox" checked onChange={() => store.put('exercise', { ...e, hold: null })} /> Gewicht {L.fmtNum(e.hold)} kg halten
                  </label>
                )}
              </section>
            ))}
          </div>
        ))}
        <button className="btn ghost" onClick={() => store.put('exercise', { id: uid(), name: 'Neue Übung', group: '' })}>
          + Übung
        </button>
      </main>
    </>
  );
}

// --- settings -----------------------------------------------------------------

function useSyncStatus() {
  const [s, setS] = useState(initialStatus);
  useEffect(() => onStatus(setS), []);
  return s;
}

function SyncBox() {
  const s = useSyncStatus();
  const [session, setSession] = useState(null);
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, sess) => setSession(sess));
    return () => data.subscription.unsubscribe();
  }, []);

  if (!supabase) return <p className="muted small">Synchronisierung ist nicht eingerichtet: Die Daten liegen nur auf diesem Gerät.</p>;

  if (!session) {
    const signIn = async () => {
      setMsg('');
      const { error } = await supabase.auth.signInWithPassword({ email, password: pw });
      if (error) setMsg(error.message);
    };
    const signUp = async () => {
      setMsg('');
      const { error, data } = await supabase.auth.signUp({ email, password: pw, options: { emailRedirectTo: location.origin + location.pathname } });
      if (error) setMsg(error.message);
      else if (!data.session) setMsg('Bitte bestätige deine E-Mail und melde dich dann an.');
    };
    return (
      <div>
        <p className="muted small">Melde dich an, damit deine Trainings zwischen Handy und Computer synchronisiert werden.</p>
        <input className="text" type="email" autoComplete="email" placeholder="E-Mail" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input className="text" type="password" autoComplete="current-password" placeholder="Passwort" value={pw} onChange={(e) => setPw(e.target.value)} />
        <div className="row gap">
          <button className="btn primary" onClick={signIn}>Anmelden</button>
          <button className="btn" onClick={signUp}>Registrieren</button>
        </div>
        {msg && <p className="small bad">{msg}</p>}
      </div>
    );
  }

  const label = {
    idle: 'Wartet',
    syncing: 'Synchronisiere…',
    ok: `Synchronisiert${s.at ? ' um ' + s.at.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : ''}`,
    offline: 'Offline: wird synchronisiert, sobald Internet da ist',
    error: 'Fehler: ' + s.error,
    'signed-out': 'Nicht angemeldet',
  }[s.state];
  return (
    <div>
      <p className="small">{session.user.email}</p>
      <p className={'small ' + (s.state === 'error' ? 'bad' : 'muted')}>{label}</p>
      <div className="row gap">
        <button className="btn" onClick={syncNow}>Jetzt synchronisieren</button>
        <button className="btn ghost" onClick={() => supabase.auth.signOut()}>Abmelden</button>
      </div>
    </div>
  );
}

function TimerSettings() {
  const [p, setP] = useState(loadPrefs);
  const set = (patch) => {
    const next = { ...p, ...patch };
    savePrefs(next);
    setP(next);
  };
  const name = p.shortcutName || 'Pause';
  const fixed = p.shortcutMode === 'fixed';
  return (
    <section className="card">
      <h2>Pause-Timer</h2>
      <label className="check">
        <input type="checkbox" checked={!!p.shortcut} onChange={(e) => set({ shortcut: e.target.checked })} />
        <span>iPhone-Timer mitstarten (klingelt auch im Hintergrund)</span>
      </label>
      {p.shortcut && (
        <>
          <div className="chips">
            <button className={'chip-btn' + (fixed ? '' : ' on')} onClick={() => set({ shortcutMode: 'clipboard' })}>Ein Kurzbefehl</button>
            <button className={'chip-btn' + (fixed ? ' on' : '')} onClick={() => set({ shortcutMode: 'fixed' })}>Zwei Kurzbefehle</button>
          </div>
          <div className="field">
            <label>Name des Kurzbefehls{fixed ? ' (ohne Sekunden)' : ''}</label>
            <input className="text" value={name} onChange={(e) => set({ shortcutName: e.target.value })} />
          </div>
          {fixed ? (
            <ol className="small muted steps">
              <li>App „Kurzbefehle“ öffnen → „+“.</li>
              <li>Aktion „Timer starten“ hinzufügen, Dauer 90 Sekunden.</li>
              <li>Den Kurzbefehl „{shortcutName(name, 90)}“ nennen.</li>
              <li>Genauso „{shortcutName(name, 180)}“ mit 180 Sekunden (3 Minuten).</li>
            </ol>
          ) : (
            <ol className="small muted steps">
              <li>App „Kurzbefehle“ öffnen → „+“.</li>
              <li>Aktion „Zwischenablage abrufen“.</li>
              <li>Aktion „Zahlen aus Zwischenablage abrufen“.</li>
              <li>Aktion „Timer starten“: Dauer „Zahlen“, Einheit „Sekunden“.</li>
              <li>Den Kurzbefehl „{name}“ nennen. Die Pausenzeit wird dafür in die Zwischenablage kopiert.</li>
            </ol>
          )}
          <div className="row gap">
            {fixed ? (
              <>
                <button className="btn" onClick={() => runShortcut(p, 90)}>Test 1:30</button>
                <button className="btn" onClick={() => runShortcut(p, 180)}>Test 3:00</button>
              </>
            ) : (
              <button className="btn" onClick={() => runShortcut(p, 10)}>Testen (10 Sekunden)</button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function Settings() {
  const fileRef = useRef();
  const [msg, setMsg] = useState('');
  const download = () => {
    const blob = new Blob([store.exportJson()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `gym-log-${L.todayIso()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const upload = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const n = store.importJson(await f.text());
      setMsg(`Einträge geladen: ${n}`);
    } catch (err) {
      setMsg('Datei konnte nicht gelesen werden: ' + err.message);
    }
    e.target.value = '';
  };
  return (
    <>
      <Header title="Mehr" />
      <main className="pad">
        <section className="card">
          <h2>Synchronisierung</h2>
          <SyncBox />
        </section>
        <TimerSettings />
        <section className="card">
          <h2>Sicherung</h2>
          <div className="row gap">
            <button className="btn" onClick={download}>Herunterladen</button>
            <button className="btn" onClick={() => fileRef.current.click()}>Hochladen</button>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={upload} />
          </div>
          {msg && <p className="small muted">{msg}</p>}
        </section>
        <p className="muted small center">
          iPhone: Safari → „Teilen“ → „Zum Home-Bildschirm“, um es wie eine App zu öffnen.
        </p>
      </main>
    </>
  );
}

// --- shell --------------------------------------------------------------------

const TABS = [
  ['home', 'Training', '🏋️'],
  ['history', 'Verlauf', '🗓️'],
  ['progress', 'Fortschritt', '📈'],
  ['program', 'Plan', '📋'],
  ['more', 'Mehr', '⚙️'],
];

export default function App() {
  useStore();
  const [tab, setTab] = useState('home');
  const [stack, setStack] = useState([]);
  const go = (name, params = {}) => {
    setStack((s) => [...s, { name, params }]);
    window.scrollTo(0, 0);
  };
  // Swap the current screen (preview -> started workout), so Back goes home.
  const replace = (name, params = {}) => {
    setStack((s) => [...s.slice(0, -1), { name, params }]);
    window.scrollTo(0, 0);
  };
  const back = () => setStack((s) => s.slice(0, -1));
  const top = stack[stack.length - 1];

  let view;
  if (top?.name === 'workout') view = <Workout id={top.params.id} back={back} />;
  else if (top?.name === 'preview') view = <DayPreview dayId={top.params.dayId} back={back} go={go} replace={replace} />;
  else if (top?.name === 'exercise') view = <ExerciseProgress exId={top.params.exId} back={back} go={go} />;
  else if (top?.name === 'day') view = <DayEditor dayId={top.params.dayId} back={back} />;
  else if (top?.name === 'exercises') view = <ExercisesEditor back={back} />;
  else if (top?.name === 'stretch') view = <Stretch back={back} />;
  else if (tab === 'home') view = <Home go={go} />;
  else if (tab === 'history') view = <HistoryView go={go} />;
  else if (tab === 'progress') view = <ProgressList go={go} />;
  else if (tab === 'program') view = <ProgramView go={go} />;
  else view = <Settings />;

  return (
    <div className="app">
      {view}
      <nav className="tabs">
        {TABS.map(([id, label, icon]) => (
          <button
            key={id}
            className={tab === id && !top ? 'on' : ''}
            onClick={() => {
              setTab(id);
              setStack([]);
              window.scrollTo(0, 0);
            }}
          >
            <span className="ti">{icon}</span>
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
