import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight, Camera, Check, CheckCircle2, Clock, Loader2, Send, X } from 'lucide-react';
import { checkFile, fileLabel, supabase, uploadFile } from './supabase';
import { Notice } from './shared';
import { timeLabel } from './time';

// A test WITHOUT a timer: every question is available, the student answers in any order, can change
// answers, and submits when ready. Each answer is saved as they go (so a refresh or a dropped connection
// loses nothing). Full screen, exits and the camera are handled by TestRunner around this.

const SAVE_TEXT_AFTER_MS = 1200;   // typing: save after a short pause
const SAVE_NUMBER_AFTER_MS = 700;

const fromServer = (q) => ({
  option: q.answer?.option ?? null,
  number: q.answer?.number != null ? String(q.answer.number) : '',
  text: q.answer?.text ?? '',
  files: q.answer?.files ?? [],
});
const isAnswered = (q, a) => (q.kind === 'mcq' ? a.option !== null : q.kind === 'number' ? a.number.trim() !== '' : a.text.trim() !== '' || a.files.length > 0);
const mmss = (ms) => { const t = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`; };

export default function UntimedTest({ view, test, rpc, onFinished, onPhotoPickStart, onPhotoPickEnd, questionImageUrl }) {
  const questions = view.questions;
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState(() => Object.fromEntries(questions.map((q) => [q.id, fromServer(q)])));
  const [status, setStatus] = useState({});    // question id → 'saving' | 'saved' | 'error'
  const [error, setError] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [now, setNow] = useState(Date.now());
  const timers = useRef({});
  const inFlight = useRef({});
  const dirty = useRef({});
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const finished = useRef(false);

  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);

  /** Saves one question's current answer. If it changes again while saving, it saves again afterwards. */
  const save = useCallback(async (qid) => {
    if (finished.current) return;
    clearTimeout(timers.current[qid]);
    if (inFlight.current[qid]) { dirty.current[qid] = true; return; }
    const q = questions.find((x) => x.id === qid);
    const a = answersRef.current[qid];
    let number = null;
    if (q.kind === 'number' && a.number.trim() !== '') {
      number = Number(a.number.trim().replace(',', '.'));
      if (Number.isNaN(number)) { setStatus((s) => ({ ...s, [qid]: 'error' })); setError('Please type a number, like 12 or -3.5'); return; }
    }
    inFlight.current[qid] = true;
    setStatus((s) => ({ ...s, [qid]: 'saving' }));
    try {
      const next = await rpc('test_answer', q.kind === 'written'
        ? { p_test: test.id, p_question: qid, p_text: a.text, p_files: a.files }
        : { p_test: test.id, p_question: qid, p_option: q.kind === 'mcq' ? a.option : null, p_number: q.kind === 'number' ? number : null });
      setStatus((s) => ({ ...s, [qid]: 'saved' }));
      setError('');
      if (next?.status === 'finished') { finished.current = true; onFinished(next); return; }
    } catch (err) {
      setStatus((s) => ({ ...s, [qid]: 'error' }));
      setError(`${err.message} Your answer is kept on this screen and will be saved again.`);
      timers.current[qid] = setTimeout(() => save(qid), 4000); // try again by itself
    } finally {
      inFlight.current[qid] = false;
      if (dirty.current[qid]) { dirty.current[qid] = false; save(qid); }
    }
  }, [questions, rpc, test.id, onFinished]);

  const change = (qid, patch, delay = 0) => {
    setAnswers((all) => ({ ...all, [qid]: { ...all[qid], ...patch } }));
    answersRef.current = { ...answersRef.current, [qid]: { ...answersRef.current[qid], ...patch } };
    setStatus((s) => ({ ...s, [qid]: 'pending' }));
    clearTimeout(timers.current[qid]);
    if (delay) timers.current[qid] = setTimeout(() => save(qid), delay); else save(qid);
  };

  /** Saves anything still waiting (before moving away or submitting). Resolves when nothing is in flight. */
  const flush = useCallback(async () => {
    for (const [qid, s] of Object.entries(status)) if (s === 'pending' || s === 'error') save(qid);
    for (let i = 0; i < 60 && Object.values(inFlight.current).some(Boolean); i++) await new Promise((r) => setTimeout(r, 100));
  }, [status, save]);

  const go = (i) => { flush(); setIndex(Math.max(0, Math.min(questions.length - 1, i))); setError(''); document.querySelector('.runner')?.scrollTo({ top: 0 }); };

  const addPhotos = async (qid, picked) => {
    const bad = picked.map(checkFile).find(Boolean);
    if (bad) { setError(bad); return; }
    const current = answersRef.current[qid].files;
    if (current.length + picked.length > 6) { setError('You can add up to 6 photos for one answer.'); return; }
    setUploading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const paths = [];
      for (const file of picked) paths.push(await uploadFile(`${session.user.id}/submissions/tests/${view.attempt_id}`, file));
      change(qid, { files: [...answersRef.current[qid].files, ...paths] });
    } catch (err) { setError(`Couldn’t upload the photo: ${err.message}`); } finally { setUploading(false); }
  };

  const answeredCount = questions.filter((q) => isAnswered(q, answers[q.id])).length;
  const unanswered = questions.filter((q) => !isAnswered(q, answers[q.id]));
  const closesAt = new Date(view.closes_at).getTime();
  const toClose = closesAt - now;
  const started = view.started_at ? new Date(view.started_at).getTime() : null;
  const anySaving = Object.values(status).some((s) => s === 'saving' || s === 'pending');

  const submit = useCallback(async () => {
    if (finished.current) return;
    setSubmitting(true); setError('');
    try {
      await flush();
      const next = await rpc('test_submit', { p_test: test.id });
      finished.current = true;
      onFinished(next);
    } catch (err) { setError(`Couldn’t submit: ${err.message} Your answers are saved; please try again.`); setSubmitting(false); }
  }, [flush, rpc, test.id, onFinished]);

  // The test window closes: hand it in automatically (the server does the same if this page is closed).
  useEffect(() => { if (toClose <= 0 && !finished.current && !submitting) submit(); }, [toClose <= 0]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => Object.values(timers.current).forEach(clearTimeout), []);

  const q = questions[index];
  const a = answers[q.id];
  const st = status[q.id];

  return <div className="runner-card runner-question untimed">
    <div className="q-top">
      <span className="q-count">Question {index + 1} of {questions.length} · {answeredCount} answered</span>
      {view.exits > 0 && <span className="q-exits"><AlertTriangle size={16}/>Left the test {view.exits}/{view.max_exits}</span>}
      <span className="ut-clock" title="This test has no time limit">
        <Clock size={16}/>No time limit{started ? ` · ${mmss(now - started)} spent` : ''}
      </span>
    </div>
    {toClose < 15 * 60000 && <p className={`ut-closing ${toClose < 5 * 60000 ? 'urgent' : ''}`}><AlertTriangle size={16}/>The test closes at {timeLabel(new Date(closesAt))} ({mmss(toClose)} left). Submit before then; it will hand itself in when it closes.</p>}

    <nav className="ut-grid" aria-label="Questions">
      {questions.map((x, i) => <button key={x.id} className={`ut-cell ${i === index ? 'current' : ''} ${isAnswered(x, answers[x.id]) ? 'done' : ''} ${status[x.id] === 'error' ? 'error' : ''}`}
        onClick={() => go(i)} aria-label={`Question ${i + 1}${isAnswered(x, answers[x.id]) ? ', answered' : ', not answered'}`} aria-current={i === index ? 'true' : undefined}>{i + 1}</button>)}
    </nav>

    <p className="q-prompt">{q.prompt}</p>
    {q.image_path && <img className="q-image" src={questionImageUrl(q.image_path)} alt="Diagram for this question" draggable="false"/>}

    {q.kind === 'mcq' && <div className="q-options" role="radiogroup" aria-label="Answers">
      {q.options.map((opt, i) => <button key={i} role="radio" aria-checked={a.option === i} className={a.option === i ? 'q-option selected' : 'q-option'}
        onClick={() => change(q.id, { option: i })}><span className="q-letter">{String.fromCharCode(65 + i)}</span>{opt}</button>)}
      {a.option !== null && <button className="link-btn ut-clear" onClick={() => change(q.id, { option: null })}>Clear my answer</button>}
    </div>}
    {q.kind === 'number' && <label className="q-number">Your answer
      <input inputMode="decimal" autoComplete="off" value={a.number} placeholder="Type a number"
        onChange={(e) => change(q.id, { number: e.target.value }, SAVE_NUMBER_AFTER_MS)} onBlur={() => save(q.id)}
        onKeyDown={(e) => { if (e.key === 'Enter') go(index + 1); }}/></label>}
    {q.kind === 'written' && <div className="q-written">
      <span className="badge badge-accent">{q.marks} mark{q.marks > 1 ? 's' : ''} · your teacher marks this</span>
      <label>Your answer <span className="optional">(type it, or add a photo of your working, or both)</span>
        <textarea rows={6} value={a.text} maxLength={5000} placeholder="Write your answer and working here…"
          onChange={(e) => change(q.id, { text: e.target.value }, SAVE_TEXT_AFTER_MS)} onBlur={() => save(q.id)}/></label>
      <label className={`file-pick ${uploading ? 'busy' : ''}`} onClick={onPhotoPickStart}>
        {uploading ? <Loader2 size={18} className="spin"/> : <Camera size={18}/>}{uploading ? 'Uploading…' : a.files.length ? 'Add another photo' : 'Take or add a photo of your working'}
        <input type="file" accept="image/*,application/pdf" multiple disabled={uploading} onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = '';
          onPhotoPickEnd();
          if (picked.length) addPhotos(q.id, picked);
        }}/>
      </label>
      {a.files.length > 0 && <ul className="photo-list">{a.files.map((f) => <li key={f}>{fileLabel(f)}
        <button type="button" className="icon-btn" onClick={() => change(q.id, { files: a.files.filter((x) => x !== f) })} aria-label={`Remove ${fileLabel(f)}`}><X size={14}/></button></li>)}</ul>}
    </div>}

    <p className={`ut-save ${st ?? ''}`} aria-live="polite">
      {st === 'saving' || st === 'pending' ? <><Loader2 size={14} className="spin"/>Saving…</>
        : st === 'saved' ? <><Check size={14}/>Saved</>
        : st === 'error' ? <><AlertTriangle size={14}/>Not saved yet, trying again…</>
        : isAnswered(q, a) ? <><Check size={14}/>Saved</> : 'Not answered yet'}
    </p>
    <Notice>{error}</Notice>

    <div className="q-actions ut-actions">
      <button className="btn btn-ghost" onClick={() => go(index - 1)} disabled={index === 0}><ArrowLeft size={18}/>Previous</button>
      {index < questions.length - 1
        ? <button className="btn btn-primary btn-big" onClick={() => go(index + 1)}>Next<ArrowRight size={19}/></button>
        : <button className="btn btn-primary btn-big" onClick={() => { flush(); setReviewing(true); }}>Review &amp; submit<Send size={18}/></button>}
    </div>
    {index < questions.length - 1 && <button className="link-btn ut-finish-early" onClick={() => { flush(); setReviewing(true); }}>I’ve finished: review &amp; submit</button>}

    {reviewing && <div className="runner-warning" role="alertdialog" aria-labelledby="ut-submit-title">
      <div className="runner-card runner-center">
        <span className="runner-icon"><Send size={28}/></span>
        <h2 id="ut-submit-title">Submit your test?</h2>
        <p>You’ve answered <strong>{answeredCount} of {questions.length}</strong> questions.</p>
        {unanswered.length > 0 && <>
          <p className="muted">Not answered yet (they get 0): {unanswered.map((x) => <button key={x.id} className="link-btn ut-jump" onClick={() => { setReviewing(false); go(questions.indexOf(x)); }}>Q{questions.indexOf(x) + 1}</button>)}</p>
        </>}
        <p className="muted small">After submitting you can’t change your answers.</p>
        <Notice>{error}</Notice>
        <div className="row">
          <button className="btn btn-ghost" onClick={() => setReviewing(false)} disabled={submitting}>Keep working</button>
          <button className="btn btn-primary btn-big" onClick={submit} disabled={submitting || uploading}>{submitting ? (anySaving ? 'Saving answers…' : 'Submitting…') : <><CheckCircle2 size={18}/>Submit test</>}</button>
        </div>
      </div>
    </div>}
  </div>;
}
