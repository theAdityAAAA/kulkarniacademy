import React, { useMemo, useState } from 'react';
import { ArrowLeft, CalendarClock, Check, ChevronDown, ClipboardList, Clock, Copy, FilePlus2, Lightbulb, Lock, Pencil, PenLine, RotateCcw, Send, Shuffle, Trash2, Upload, Video, X } from 'lucide-react';
import { firstOf, must, supabase } from './supabase';
import { Empty, FileLink, Notice, TEST_SUBJECTS, useAction } from './shared';
import { dateTimeLabel, dayLabel, timeLabel as timeOnly } from './time';

// Tests never given to a student are deleted automatically this many days after they were last
// created, edited or given (the backend's daily clean-up; see supabase/013_cleanup.sql).
const UNUSED_DAYS = 15;
const deletesOn = (paper) => (paper.last_used_at ? new Date(new Date(paper.last_used_at).getTime() + UNUSED_DAYS * 86400000) : null);
import { QuestionForm, QuestionRow } from './PaperQuestions';
import ImportQuestions from './ImportQuestions';

// A "test" (paper) owns its questions. Giving it to a student creates a row in `tests`.

const toInput = (date) => {
  const d = new Date(date); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
/** Groups each student's first attempt with its re-attempts: [[first, second, …], …] */
export const groupAttempts = (tests) => {
  const groups = new Map();
  for (const t of tests) { const key = t.retake_of ?? t.id; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(t); }
  return [...groups.values()];
};
const pct = (a) => (Number(a?.max_points) ? Math.round((Number(a.points) / Number(a.max_points)) * 100) : 0);

// ─── Create ────────────────────────────────────────────────────────────────
export function NewPaper({ students, onCreated, heading = 'New test', defaults = {} }) {
  const [form, setForm] = useState({ title: '', subject: 'Maths', grade: '', ...defaults });
  const { busy, error, run } = useAction();
  const grades = [...new Set(students.map((s) => s.grade).filter(Boolean))].sort();
  const set = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));
  const submit = (event) => {
    event.preventDefault();
    run(async () => {
      const row = must(await supabase.from('papers').insert({ title: form.title.trim(), subject: form.subject.trim(), grade: form.grade.trim() || null }).select().single());
      await onCreated(row.id);
    });
  };
  return <form className="card form" onSubmit={submit}>
    <h2 className="card-title"><FilePlus2 size={20}/>{heading}</h2>
    <p className="hint">Name it, then add its questions: type them, or upload a spreadsheet (CSV) or a PDF.</p>
    <label>Test name<input value={form.title} onChange={set('title')} required maxLength={150} placeholder="e.g. Fractions worksheet 3"/></label>
    <div className="grid-2">
      <label>Subject<input value={form.subject} onChange={set('subject')} list="paper-subjects" required maxLength={60}/></label>
      <label>Grade <span className="optional">(optional)</span><input value={form.grade} onChange={set('grade')} list="paper-grades" maxLength={60} placeholder="e.g. Year 9"/></label>
    </div>
    <datalist id="paper-subjects">{TEST_SUBJECTS.map((s) => <option key={s} value={s}/>)}</datalist>
    <datalist id="paper-grades">{grades.map((g) => <option key={g} value={g}/>)}</datalist>
    <Notice>{error}</Notice>
    <button className="btn btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create test and add questions'}</button>
  </form>;
}

// ─── Results ───────────────────────────────────────────────────────────────
function MarkWritten({ row, onMarked }) {
  const max = row.questions.marks;
  const [awarded, setAwarded] = useState(row.awarded ?? '');
  const [comment, setComment] = useState(row.teacher_comment ?? '');
  const { busy, error, run } = useAction();
  const save = (event) => {
    event.preventDefault();
    run(async () => {
      const { error: rpcError } = await supabase.rpc('mark_written', { p_answer: row.id, p_awarded: Number(awarded), p_comment: comment });
      if (rpcError) throw new Error(rpcError.message);
      await onMarked();
    });
  };
  return <form className="mark-written" onSubmit={save}>
    <label>Marks<span className="marks-input"><input type="number" min="0" max={max} step="0.5" value={awarded} onChange={(e) => setAwarded(e.target.value)} required/> / {max}</span></label>
    <label>Comment for the student <span className="optional">(optional)</span><input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} placeholder="e.g. Good method, check your units."/></label>
    <button className="btn btn-primary btn-small" disabled={busy}>{busy ? 'Saving…' : row.marked_at ? 'Update mark' : 'Save mark'}</button>
    {error && <span className="error-text">{error}</span>}
  </form>;
}

function AttemptDetail({ attempt, reload, timed = true }) {
  const [rows, setRows] = useState(null);
  const { error, run } = useAction();
  const load = () => run(async () => setRows(must(await supabase.from('attempt_answers').select('*, questions(prompt, kind, options, correct_option, correct_number, marks, explanation)').eq('attempt_id', attempt.id).order('position'))));
  React.useEffect(() => { load(); }, [attempt.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <Notice>{error}</Notice>;
  if (!rows) return <p className="muted small">Loading answers…</p>;
  const written = rows.filter((r) => r.questions.kind === 'written' && r.answered_at && !r.timed_out);
  return <div className="stack">
    {written.length > 0 && <div className="written-answers">
      <h4>Written answers to mark</h4>
      {written.map((r) => <div key={r.id} className={`written-answer ${r.marked_at ? 'marked' : 'pending'}`}>
        <p className="small"><strong>Q{r.position}.</strong> {r.questions.prompt}</p>
        {r.given_text && <p className="pre student-text">{r.given_text}</p>}
        {r.given_files?.length > 0 && <div className="file-list">{r.given_files.map((f) => <FileLink key={f} path={f}/>)}</div>}
        {r.questions.explanation && <details className="model-answer"><summary>Model answer / marking points</summary><p className="pre small">{r.questions.explanation}</p></details>}
        <MarkWritten row={r} onMarked={async () => { load(); await reload(); }}/>
      </div>)}
    </div>}
    <table className="answers-table">
      <thead><tr><th>#</th><th>Question</th><th>Answer</th><th>Time</th></tr></thead>
      <tbody>{rows.map((r) => {
        const q = r.questions;
        const given = q.kind === 'mcq' ? (r.given_option != null ? q.options[r.given_option] : null) : r.given_number;
        const correct = q.kind === 'mcq' ? q.options[q.correct_option] : q.correct_number;
        const secs = r.answered_at ? Math.round((new Date(r.answered_at) - new Date(r.asked_at)) / 1000) : null;
        const cell = q.kind === 'written'
          ? (r.timed_out ? <><X size={14}/> No answer</> : r.marked_at ? <>{Number(r.awarded)} / {q.marks} marks</> : <span className="badge badge-warn">To mark</span>)
          : r.is_correct == null ? <span className="muted">In progress</span>
          : r.is_correct ? <><Check size={14}/> {String(given)}</>
          : <><X size={14}/> {given == null ? (r.timed_out ? 'Time ran out' : '—') : String(given)}<br/><span className="muted small">Correct: {String(correct)}</span></>;
        return <tr key={r.id} className={q.kind === 'written' ? '' : r.is_correct ? 'right' : r.is_correct === false ? 'wrong' : ''}>
          <td>{r.position}</td>
          <td className="answers-prompt">{q.prompt}</td>
          <td>{cell}</td>
          <td>{!timed ? (r.answered_at ? 'answered' : '—') : secs != null ? `${secs}s / ${r.time_limit_seconds}s` : r.timed_out ? `— / ${r.time_limit_seconds}s` : ''}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

// ─── What to reteach ───────────────────────────────────────────────────────
function ReteachReport({ questions, tests }) {
  const [rows, setRows] = useState(null);
  const { error, run } = useAction();
  const attemptIds = tests.map((t) => firstOf(t.test_attempts)).filter((a) => a?.finished_at).map((a) => a.id);
  const key = attemptIds.join(',');
  React.useEffect(() => {
    if (!attemptIds.length) { setRows([]); return; }
    run(async () => setRows(must(await supabase.from('attempt_answers').select('question_id, is_correct, given_option, timed_out, awarded, answered_at').in('attempt_id', attemptIds))));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <Notice>{error}</Notice>;
  if (!rows) return <p className="muted small">Working it out…</p>;
  if (!attemptIds.length) return <p className="muted small">Appears once a student finishes this test.</p>;
  const stats = questions.map((q, i) => {
    const answers = rows.filter((r) => r.question_id === q.id && (r.is_correct !== null || r.timed_out));
    const wrong = answers.filter((r) => r.is_correct === false);
    let commonWrong = null;
    if (q.kind === 'mcq') {
      const counts = {};
      wrong.forEach((r) => { if (r.given_option != null) counts[r.given_option] = (counts[r.given_option] ?? 0) + 1; });
      const top = Object.entries(counts).sort((x, y) => y[1] - x[1])[0];
      if (top && top[1] > 1) commonWrong = `${top[1]} chose “${q.options[top[0]]}”`;
    }
    const timedOut = wrong.filter((r) => r.timed_out).length;
    return { q, n: i + 1, total: answers.length, wrong: wrong.length, rate: answers.length ? wrong.length / answers.length : 0, commonWrong, timedOut };
  }).filter((x) => x.total > 0);
  const tough = stats.filter((x) => x.rate >= 0.5).sort((x, y) => y.rate - x.rate || y.wrong - x.wrong);
  const shown = tough.length ? tough : [...stats].sort((x, y) => y.rate - x.rate).slice(0, 5).filter((x) => x.wrong > 0);
  const finished = attemptIds.length;
  const intro = tough.length
    ? `${tough.length} question${tough.length > 1 ? 's were' : ' was'} got wrong by half or more of them. Start the next class here:`
    : shown.length ? 'No question was missed by half the students. The ones missed most:' : 'Everyone got every question right. 🎉';
  return <div className="reteach">
    <p className="hint">{finished} student{finished > 1 ? 's' : ''} finished. {intro}</p>
    {shown.length > 0 && <ol className="reteach-list">{shown.map((x) => <li key={x.q.id}>
      <span className="reteach-rate" style={{ '--rate': `${Math.round(x.rate * 100)}%` }}><strong>{x.wrong}/{x.total}</strong> wrong</span>
      <span><strong>Q{x.n}.</strong> {x.q.prompt.length > 140 ? `${x.q.prompt.slice(0, 140)}…` : x.q.prompt}
        {(x.commonWrong || x.timedOut > 0) && <span className="muted small"> · {[x.commonWrong, x.timedOut ? `${x.timedOut} ran out of time` : null].filter(Boolean).join(' · ')}</span>}
        {x.q.topic && <span className="badge badge-muted">{x.q.topic}</span>}</span>
    </li>)}</ol>}
  </div>;
}

// ─── Camera & microphone monitoring ────────────────────────────────────────
const FLAG_LABEL = { phone: 'Phone seen in front of the camera', no_face: 'Face not visible', multiple_faces: 'More than one person in view', camera_off: 'Camera turned off', talking: 'Talking heard', mic_off: 'Microphone turned off' };
const flagCount = (a) => Object.values(a?.monitor_summary ?? {}).reduce((s, n) => s + Number(n || 0), 0);

function MonitorReport({ attempt }) {
  const [flags, setFlags] = useState(null);
  const { error, run } = useAction();
  React.useEffect(() => {
    run(async () => setFlags(must(await supabase.from('attempt_flags').select('kind, seconds, question_position, created_at').eq('attempt_id', attempt.id).order('created_at'))));
  }, [attempt.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = flagCount(attempt);
  const summary = Object.entries(attempt.monitor_summary ?? {}).filter(([, n]) => n > 0).map(([k, n]) => `${FLAG_LABEL[k] ?? k} ×${n}`).join(' · ');
  return <div className="monitor-report">
    <h4><Video size={16}/>Camera & microphone</h4>
    {!attempt.monitoring_agreed_at && !total ? <p className="muted small">Monitoring was not on for this attempt.</p>
      : !total ? <p className="small monitor-clean"><Check size={15}/> Camera and microphone were on the whole time. Nothing unusual.</p>
      : <>
        <p className="small"><strong>{total} flag{total > 1 ? 's' : ''}:</strong> {summary}</p>
        <Notice>{error}</Notice>
        {flags === null ? <p className="muted small">Loading…</p>
          : flags.length ? <ul className="flag-list">{flags.map((f, i) => <li key={i}>
              <span className="muted small">{timeOnly(f.created_at)}{f.question_position ? ` · Q${f.question_position}` : ''}</span>
              <span>{FLAG_LABEL[f.kind] ?? f.kind}{f.seconds ? ` for ${f.seconds} s` : ''}</span>
            </li>)}</ul>
          : <p className="muted small">The detailed times were deleted after 10 days.</p>}
        <p className="hint">Flags are hints, not proof: poor lighting or leaning back can hide a face, and family noise can sound like talking.</p>
      </>}
  </div>;
}

function attemptStatus(test, a, now) {
  const opens = new Date(test.opens_at).getTime(), closes = new Date(test.closes_at).getTime();
  if (a?.finished_at && a.pending_marks > 0) return <span className="badge badge-warn">{a.pending_marks} to mark</span>;
  if (a?.finished_at) return <span className="badge badge-success">{pct(a)}%</span>;
  if (a) return <span className="badge badge-accent">In progress</span>;
  if (now < opens) return <span className="badge badge-muted">Opens {dateTimeLabel(test.opens_at)}</span>;
  if (now > closes) return <span className="badge badge-warn">Missed</span>;
  return <span className="badge badge-muted">Not started</span>;
}

/** Pick an open/close window (your time). */
function WindowForm({ title, hint, submitLabel, busy, onSubmit, onCancel, days = 3 }) {
  const [opens, setOpens] = useState(toInput(Date.now()));
  const [closes, setCloses] = useState(toInput(Date.now() + days * 86400000));
  const [problem, setProblem] = useState('');
  const submit = (event) => {
    event.preventDefault();
    const o = new Date(opens), c = new Date(closes);
    if (!(c > o)) { setProblem('The closing time must be after the opening time.'); return; }
    if (c.getTime() < Date.now()) { setProblem('The closing time is in the past.'); return; }
    onSubmit(o, c);
  };
  return <form className="form inset window-form" onSubmit={submit}>
    <strong>{title}</strong>
    {hint && <p className="hint">{hint}</p>}
    <div className="grid-2">
      <label>Opens <span className="optional">(your time)</span><input type="datetime-local" value={opens} onChange={(e) => setOpens(e.target.value)} required/></label>
      <label>Closes<input type="datetime-local" value={closes} onChange={(e) => setCloses(e.target.value)} required/></label>
    </div>
    {problem && <p className="error-text">{problem}</p>}
    <div className="row"><button className="btn btn-primary btn-small" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button><button type="button" className="link-btn" onClick={onCancel}>Cancel</button></div>
  </form>;
}

/** One attempt inside a student's results. */
function AttemptBlock({ test, label, reload, now, latest }) {
  const { busy, error, run } = useAction();
  const a = firstOf(test.test_attempts);
  const reset = () => { if (confirm('Delete this attempt’s answers so the student can start it again? Use this for technical problems (e.g. their internet failed). To keep this score, use “Give another attempt” instead.')) run(async () => { must(await supabase.from('test_attempts').delete().eq('id', a.id)); await reload(); }); };
  return <div className={`attempt-block ${latest ? 'latest' : ''}`}>
    <div className="attempt-head"><strong>{label}</strong><span className="muted small">open {dateTimeLabel(test.opens_at)} → {dateTimeLabel(test.closes_at)}</span>{attemptStatus(test, a, now)}</div>
    {a?.finished_at && <div className="result-line">
      <strong>{pct(a)}%</strong>
      <span>{Number(a.points)} of {Number(a.max_points)} marks{a.pending_marks > 0 ? ` so far (${a.pending_marks} written answer${a.pending_marks > 1 ? 's' : ''} to mark)` : ''}</span>
      {a.finish_reason === 'exits' && <span className="badge badge-warn">Auto-submitted after {a.exits} exits</span>}
    </div>}
    {a && test.monitoring && <MonitorReport attempt={a}/>}
    {a && <AttemptDetail attempt={a} reload={reload} timed={test.timed !== false}/>}
    <Notice>{error}</Notice>
    {a && latest && <button className="link-btn" onClick={reset} disabled={busy}><RotateCcw size={15}/>Reset this attempt (technical problem)</button>}
  </div>;
}

/** All of one student's attempts at this test, newest first. */
export function ResultGroup({ tests, student, count, reload, now, title = null, startOpen = false, onOpenPaper = null }) {
  const [open, setOpen] = useState(startOpen);
  const [form, setForm] = useState(null); // 'again' | 'dates'
  const { busy, error, run } = useAction();
  const sorted = [...tests].sort((x, y) => x.attempt_no - y.attempt_no);
  const root = sorted[0], latest = sorted.at(-1);
  const la = firstOf(latest.test_attempts);
  const missed = !la && now > new Date(latest.closes_at).getTime();
  const earlier = sorted.slice(0, -1).map((t) => firstOf(t.test_attempts)).filter((a) => a?.finished_at);
  const flags = flagCount(la);
  const name = student?.full_name ?? 'this student';

  const giveAgain = (opens, closes) => run(async () => {
    must(await supabase.from('tests').insert({
      student_id: latest.student_id, paper_id: latest.paper_id, title: latest.title, subject: latest.subject, topics: latest.topics ?? [],
      grade: latest.grade, question_count: count, max_exits: latest.max_exits, monitoring: latest.monitoring ?? false, timed: latest.timed ?? true,
      opens_at: opens.toISOString(), closes_at: closes.toISOString(), attempt_no: latest.attempt_no + 1, retake_of: root.id,
    }));
    setForm(null); setOpen(true);
    await reload();
  });
  const changeDates = (opens, closes) => run(async () => {
    must(await supabase.from('tests').update({ opens_at: opens.toISOString(), closes_at: closes.toISOString() }).eq('id', latest.id));
    setForm(null);
    await reload();
  });
  const removeAll = () => { if (confirm(`Take this test away from ${name}? All ${sorted.length > 1 ? `${sorted.length} attempts and their results` : 'their results'} will be deleted.`)) run(async () => { must(await supabase.from('tests').delete().eq('id', root.id)); await reload(); }); };

  return <li className="hw-item">
    <button className="hw-summary" onClick={() => setOpen(!open)} aria-expanded={open}>
      <span className="hw-main"><strong>{title ?? student?.full_name ?? 'Removed student'}</strong>
        <span className="muted small">{sorted.length > 1 ? `Attempt ${latest.attempt_no}` : `open ${dateTimeLabel(latest.opens_at)} → ${dateTimeLabel(latest.closes_at)}`}
          {earlier.length > 0 && ` · earlier: ${earlier.map((a) => `${pct(a)}%`).join(', ')}`}</span></span>
      {la?.exits > 0 && <span className="badge badge-warn" title="Times the student left full screen or switched apps">Left {la.exits}×</span>}
      {flags > 0 && <span className="badge badge-warn" title="Camera & microphone flags"><Video size={12}/>{flags}</span>}
      {attemptStatus(latest, la, now)}
      <ChevronDown size={18} className={open ? 'chev open' : 'chev'}/>
    </button>
    {open && <div className="hw-detail">
      <div className="row">
        {la?.finished_at && <button className="btn btn-primary btn-small" onClick={() => setForm(form === 'again' ? null : 'again')}><RotateCcw size={15}/>Give another attempt</button>}
        {(!la || !la.finished_at) && <button className="btn btn-ghost btn-small" onClick={() => setForm(form === 'dates' ? null : 'dates')}><CalendarClock size={15}/>{missed ? 'Reopen (change dates)' : 'Change dates'}</button>}
        {onOpenPaper && <button className="btn btn-ghost btn-small" onClick={onOpenPaper}><ClipboardList size={15}/>See questions</button>}
        <button className="link-btn danger" onClick={removeAll} disabled={busy}><Trash2 size={15}/>Take test away</button>
      </div>
      {form === 'again' && <WindowForm title={`Attempt ${latest.attempt_no + 1} for ${name}`} submitLabel="Give another attempt" busy={busy} onSubmit={giveAgain} onCancel={() => setForm(null)}
        hint={`Same ${count} questions${latest.monitoring ? ', with camera monitoring' : ''}. Earlier attempts and scores are kept. While this attempt is open, ${name.split(' ')[0]} can’t see the earlier answers. Tip: tick “Shuffle order” on the test so the questions come in a new order.`}/>}
      {form === 'dates' && <WindowForm title={missed ? `Reopen for ${name}` : 'Change dates'} submitLabel="Save dates" busy={busy} onSubmit={changeDates} onCancel={() => setForm(null)}/>}
      <Notice>{error}</Notice>
      {[...sorted].reverse().map((t) => <AttemptBlock key={t.id} test={t} label={sorted.length > 1 ? `Attempt ${t.attempt_no}` : 'Result'} latest={t.id === latest.id} reload={reload} now={now}/>)}
    </div>}
  </li>;
}

// ─── Give to students ──────────────────────────────────────────────────────
function AssignForm({ paper, count, students, assigned, reload, fixedStudent = null }) {
  const [form, setForm] = useState({ studentIds: fixedStudent ? [fixedStudent.id] : [], opens: toInput(Date.now()), closes: toInput(Date.now() + 7 * 86400000) });
  const { busy, error, setError, run } = useAction();
  const [saved, setSaved] = useState('');
  const toggle = (id) => setForm((f) => ({ ...f, studentIds: f.studentIds.includes(id) ? f.studentIds.filter((x) => x !== id) : [...f.studentIds, id] }));
  const submit = (event) => {
    event.preventDefault();
    setSaved('');
    if (!form.studentIds.length) { setError('Tick at least one student.'); return; }
    const opens = new Date(form.opens), closes = new Date(form.closes);
    if (!(closes > opens)) { setError('The closing time must be after the opening time.'); return; }
    run(async () => {
      must(await supabase.from('tests').insert(form.studentIds.map((id) => ({
        student_id: id, paper_id: paper.id, title: paper.title, subject: paper.subject, topics: [], grade: paper.grade,
        question_count: count, opens_at: opens.toISOString(), closes_at: closes.toISOString(), max_exits: 3, monitoring: paper.monitoring ?? false,
        timed: paper.timed ?? true,
      }))));
      setSaved(`Given to ${fixedStudent ? fixedStudent.full_name.split(' ')[0] : `${form.studentIds.length} student${form.studentIds.length > 1 ? 's' : ''}`}. They’ll see it in their portal.`);
      if (!fixedStudent) setForm((f) => ({ ...f, studentIds: [] }));
      await reload();
    });
  };
  if (!count) return <p className="muted small">Add questions first, then you can give this test to students.</p>;
  if (!students.length) return <p className="muted small">Add a student in the Students tab first.</p>;
  if (fixedStudent && assigned.has(fixedStudent.id)) return <p className="muted small">{fixedStudent.full_name.split(' ')[0]} already has this test. To let them try again, open their result below and use <strong>Give another attempt</strong>.</p>;
  return <form className="form" onSubmit={submit}>
    {!fixedStudent && <fieldset className="checks"><legend>Students</legend>
      {students.map((s) => <label key={s.id} className={form.studentIds.includes(s.id) ? 'check checked' : 'check'}><input type="checkbox" checked={form.studentIds.includes(s.id)} onChange={() => toggle(s.id)}/>{s.full_name}{assigned.has(s.id) ? ' (has it already)' : ''}</label>)}
    </fieldset>}
    <div className="grid-2">
      <label>Opens <span className="optional">(your time)</span><input type="datetime-local" value={form.opens} onChange={(e) => setForm((f) => ({ ...f, opens: e.target.value }))} required/></label>
      <label>Closes <span className="optional">(answers shown after)</span><input type="datetime-local" value={form.closes} onChange={(e) => setForm((f) => ({ ...f, closes: e.target.value }))} required/></label>
    </div>
    <p className="hint">{paper.timed === false
      ? `All ${count} questions with no time limit: they answer in any order and submit when ready (or it hands itself in when the test closes).`
      : `All ${count} questions, one at a time with their timers.`} Leaving full screen 3 times submits the test.</p>
    <Notice>{error}</Notice>
    <Notice kind="success">{saved}</Notice>
    <button className="btn btn-primary" disabled={busy}><Send size={16}/>{busy ? 'Saving…' : fixedStudent ? `Give to ${fixedStudent.full_name.split(' ')[0]}` : 'Give test'}</button>
  </form>;
}

// ─── One test ──────────────────────────────────────────────────────────────
/** With `student`, this is opened from that student's workspace: giving and results are for them only. */
export function PaperView({ paper, questions, tests, students, reload, now, onBack, onOpen, student = null }) {
  const byId = useMemo(() => Object.fromEntries(students.map((s) => [s.id, s])), [students]);
  const [adding, setAdding] = useState('one'); // 'one' | 'file'
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState(null);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(paper.title);
  const [notice, setNotice] = useState('');
  const { busy, error, run } = useAction();
  const locked = tests.some((t) => firstOf(t.test_attempts));
  const nextPosition = (questions.at(-1)?.position ?? 0) + 1;
  const givenTo = new Set(tests.map((t) => t.student_id)).size;
  const shownTests = student ? tests.filter((t) => t.student_id === student.id) : tests;
  const firstName = student?.full_name.split(' ')[0];

  const move = (index, dir) => run(async () => {
    const a = questions[index], b = questions[index + dir];
    must(await supabase.from('questions').update({ position: b.position }).eq('id', a.id));
    must(await supabase.from('questions').update({ position: a.position }).eq('id', b.id));
    await reload();
  });
  const removeQuestion = (q, i) => { if (confirm(`Remove question ${i + 1}?`)) run(async () => { must(await supabase.from('questions').delete().eq('id', q.id)); await reload(); }); };
  const rename = (event) => { event.preventDefault(); run(async () => { must(await supabase.from('papers').update({ title: title.trim() }).eq('id', paper.id)); must(await supabase.from('tests').update({ title: title.trim() }).eq('paper_id', paper.id)); setRenaming(false); await reload(); }); };
  const duplicate = () => run(async () => {
    const copy = must(await supabase.from('papers').insert({ title: `${paper.title} (copy)`.slice(0, 150), subject: paper.subject, grade: paper.grade, shuffle_questions: paper.shuffle_questions ?? false, monitoring: paper.monitoring ?? false, timed: paper.timed ?? true }).select().single());
    if (questions.length) must(await supabase.from('questions').insert(questions.map(({ id, created_at, paper_id, ...q }) => ({ ...q, paper_id: copy.id }))));
    await reload();
    onOpen(copy.id);
  });
  const removePaper = () => { if (confirm(`Delete “${paper.title}”? Its ${questions.length} questions and all ${tests.length} student results will be deleted. This can’t be undone.`)) run(async () => { must(await supabase.from('papers').delete().eq('id', paper.id)); await reload(); onBack(); }); };

  // Once a test has questions, giving it is the main next step, so it goes first.
  // Tests are given from a student's workspace (Students → name → Tests); the library only explains that.
  const giveAndResults = <>
    {student ? <section className="card give-card" id="give-test">
      <h2 className="card-title"><Send size={20}/>Give this test to {firstName}</h2>
      <AssignForm paper={paper} count={questions.length} students={students} assigned={new Set(tests.map((t) => t.student_id))} reload={reload} fixedStudent={student}/>
    </section> : <p className="hint give-hint"><Send size={15}/> To give this test, open a student (<strong>Students</strong> → their name → <strong>Tests</strong> → <strong>Give a test</strong>) and pick it from “Tests you’ve made”.</p>}
    {!student && <section className="card">
      <h2 className="card-title"><Lightbulb size={20}/>What to reteach</h2>
      <ReteachReport questions={questions} tests={tests}/>
    </section>}
    <section className="card">
      <h2 className="card-title"><Check size={20}/>{student ? `${firstName}’s result` : 'Results'}</h2>
      {shownTests.length ? <ul className="hw-list">{groupAttempts(shownTests).map((g) => <ResultGroup key={g[0].id} tests={g} student={byId[g[0].student_id]} count={questions.length} reload={reload} now={now} startOpen={Boolean(student)}/>)}</ul>
        : <p className="muted small">{student ? `Not given to ${firstName} yet.` : 'Not given to anyone yet.'}</p>}
    </section>
  </>;
  const autoDelete = !tests.length && deletesOn(paper);

  return <div className="stack-lg">
    <div className="paper-head">
      <button className="link-btn" onClick={onBack}><ArrowLeft size={16}/>{student ? `${firstName}’s tests` : 'All tests'}</button>
      {renaming ? <form className="rename" onSubmit={rename}><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={150} required aria-label="Test name" autoFocus/><button className="btn btn-primary btn-small" disabled={busy}>Save</button><button type="button" className="link-btn" onClick={() => { setRenaming(false); setTitle(paper.title); }}>Cancel</button></form>
        : <h2 className="paper-title">{paper.title}<button className="icon-btn" onClick={() => setRenaming(true)} aria-label="Rename test" title="Rename"><PenLine size={16}/></button></h2>}
      <p className="muted">{paper.subject}{paper.grade ? ` · ${paper.grade}` : ''} · {questions.length} question{questions.length === 1 ? '' : 's'} · given to {givenTo} student{givenTo === 1 ? "" : "s"}</p>
      {autoDelete && <p className="hint auto-delete"><Clock size={15}/> Not given to anyone yet, so it will be deleted automatically after <strong>{dayLabel(autoDelete)}</strong>. Giving it to a student keeps it; editing it gives it another {UNUSED_DAYS} days.</p>}
      <div className="row">
        {student && questions.length > 0 && <button className="btn btn-primary btn-small" onClick={() => { const el = document.getElementById('give-test'); el?.scrollIntoView({ behavior: 'smooth', block: 'start' }); el?.querySelector('input')?.focus({ preventScroll: true }); }}><Send size={15}/>Give to {firstName}</button>}
        <label className="inline-check shuffle-toggle" title="Each student gets the questions in a different random order"><input type="checkbox" checked={paper.shuffle_questions ?? false} disabled={busy} onChange={(e) => run(async () => { must(await supabase.from('papers').update({ shuffle_questions: e.target.checked }).eq('id', paper.id)); await reload(); })}/><Shuffle size={15}/>Shuffle order for each student</label>
        <label className="inline-check shuffle-toggle" title="On: one question at a time, each with its own timer. Off: no time limit; students see all questions, answer in any order and submit when ready."><input type="checkbox" checked={paper.timed ?? true} disabled={busy} onChange={(e) => run(async () => {
          const timed = e.target.checked;
          must(await supabase.from('papers').update({ timed }).eq('id', paper.id));
          // Only tests nobody has started yet change; a test already in progress keeps its rules.
          const notStarted = tests.filter((t) => !firstOf(t.test_attempts)).map((t) => t.id);
          if (notStarted.length) must(await supabase.from('tests').update({ timed }).in('id', notStarted));
          await reload();
        })}/><Clock size={15}/>Timer for each question</label>
        <label className="inline-check shuffle-toggle" title="Students must turn on camera & microphone; nothing is recorded, only flags like ‘face not visible for 20 s’"><input type="checkbox" checked={paper.monitoring ?? false} disabled={busy} onChange={(e) => run(async () => { must(await supabase.from('papers').update({ monitoring: e.target.checked }).eq('id', paper.id)); must(await supabase.from('tests').update({ monitoring: e.target.checked }).eq('paper_id', paper.id)); await reload(); })}/><Video size={15}/>Camera & microphone monitoring</label>
        <button className="btn btn-ghost btn-small" onClick={duplicate} disabled={busy}><Copy size={15}/>Duplicate</button>
        {!student && <button className="btn btn-ghost btn-small danger-text" onClick={removePaper} disabled={busy}><Trash2 size={15}/>Delete test</button>}
      </div>
      <Notice>{error}</Notice>
      <Notice kind="success">{notice}</Notice>
    </div>

    <div className="split">
      <section className="card">
        <h2 className="card-title"><ClipboardList size={20}/>Questions ({questions.length})</h2>
        {locked && <Notice kind="success"><Lock size={15}/> Students have started this test, so its questions are locked to keep results fair. To change them, use <strong>Duplicate</strong> and edit the copy.</Notice>}
        {questions.length ? <ul className="qb-list">{questions.map((q, i) => <QuestionRow key={q.id} q={q} index={i} count={questions.length} locked={locked} busy={busy}
          onEdit={() => { setEditing({ ...q, index: i + 1 }); setAdding('one'); window.scrollTo({ top: 0, behavior: 'smooth' }); }} onMove={(dir) => move(i, dir)} onRemove={() => removeQuestion(q, i)}/>)}</ul>
          : <Empty icon={ClipboardList} title="No questions yet">Add them on the right: type them, or upload a spreadsheet or PDF.</Empty>}
      </section>
      <div className="stack">
        {questions.length > 0 && giveAndResults}
        {!locked && questions.length > 0 && !showAdd && !editing && <button className="btn btn-ghost" onClick={() => setShowAdd(true)}><Pencil size={16}/>Add more questions</button>}
        {!locked && (showAdd || editing || questions.length === 0) && <section className="card">
          {!editing && <div className="segmented-tabs" role="tablist" aria-label="How to add questions">
            <button role="tab" aria-selected={adding === 'one'} className={adding === 'one' ? 'active' : ''} onClick={() => setAdding('one')}><Pencil size={16}/>Type a question</button>
            <button role="tab" aria-selected={adding === 'file'} className={adding === 'file' ? 'active' : ''} onClick={() => setAdding('file')}><Upload size={16}/>Upload a file</button>
          </div>}
          {editing || adding === 'one'
            ? <QuestionForm key={editing?.id ?? `new-${nextPosition}`} paper={paper} editing={editing} nextPosition={nextPosition} reload={reload} onDone={() => setEditing(null)}/>
            : <ImportQuestions paper={paper} nextPosition={nextPosition} reload={reload} onDone={(msg) => { setNotice(msg); if (msg) { setAdding('one'); setShowAdd(false); window.scrollTo({ top: 0, behavior: 'smooth' }); } }}/>}
        </section>}
        {questions.length === 0 && giveAndResults}
      </div>
    </div>
  </div>;
}

// ─── All tests ─────────────────────────────────────────────────────────────
export default function TestPapers({ papers, questions, tests, students, reload, now, focus }) {
  const [openId, setOpenId] = useState(focus?.id ?? null);
  // Opened from “Needs your attention”: jump straight to that test.
  React.useEffect(() => { if (focus?.id) setOpenId(focus.id); }, [focus?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const paper = papers.find((p) => p.id === openId);
  const questionsOf = (id) => questions.filter((q) => q.paper_id === id && !q.archived).sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at));
  const testsOf = (id) => tests.filter((t) => t.paper_id === id);
  const open = (id) => { setOpenId(id); window.scrollTo({ top: 0 }); };

  if (paper) return <PaperView key={paper.id} paper={paper} questions={questionsOf(paper.id)} tests={testsOf(paper.id)} students={students} reload={reload} now={now} onBack={() => setOpenId(null)} onOpen={open}/>;

  return <div className="split">
    <NewPaper students={students} heading="New test for the library" onCreated={async (id) => { await reload(); open(id); }}/>
    <section className="card">
      <h2 className="card-title"><ClipboardList size={20}/>Your tests</h2>
      {papers.length ? <ul className="paper-list">{papers.map((p) => {
        const ts = groupAttempts(testsOf(p.id)).map((g) => g.sort((x, y) => x.attempt_no - y.attempt_no).at(-1));
        const done = ts.filter((t) => firstOf(t.test_attempts)?.finished_at);
        const avg = done.length ? Math.round(done.reduce((s, t) => s + pct(firstOf(t.test_attempts)), 0) / done.length) : null;
        return <li key={p.id}><button className="paper-card" onClick={() => open(p.id)}>
          <span className="paper-main"><strong>{p.title}</strong><span className="muted small">{p.subject}{p.grade ? ` · ${p.grade}` : ''} · {questionsOf(p.id).length} questions</span></span>
          <span className="paper-meta">{ts.length ? <><span>{done.length}/{ts.length} finished</span>{avg !== null && <span className="badge badge-success">avg {avg}%</span>}</> : <span className="badge badge-muted" title={deletesOn(p) ? `Unused tests are deleted automatically after ${UNUSED_DAYS} days` : undefined}>Not given yet{deletesOn(p) ? ` · deletes after ${dayLabel(deletesOn(p))}` : ''}</span>}</span>
        </button></li>;
      })}</ul> : <Empty icon={ClipboardList} title="No tests yet">Create your first test with the form.</Empty>}
    </section>
  </div>;
}
