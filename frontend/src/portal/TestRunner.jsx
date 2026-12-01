import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, Camera, CheckCircle2, Clock, Maximize, ShieldCheck, Trophy, Video, X } from 'lucide-react';
import { checkFile, friendlyError, supabase, uploadFile } from './supabase';
import { Notice } from './shared';
import { dateTimeLabel } from './time';
import UntimedTest from './UntimedTest';

export const LEVELS = { 1: 'Easy', 2: 'Medium', 3: 'Hard' };
export const questionImageUrl = (path) => supabase.storage.from('question-images').getPublicUrl(path).data.publicUrl;

const canFullscreen = () => Boolean(document.documentElement.requestFullscreen);
const enterFullscreen = () => document.documentElement.requestFullscreen?.().catch(() => {});
const leaveFullscreen = () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(friendlyError(error.message));
  return data;
}

function Timer({ deadline, limit }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(id); }, []);
  const left = Math.max(0, Math.ceil((deadline - now) / 1000));
  const fraction = Math.max(0, Math.min(1, (deadline - now) / (limit * 1000)));
  return <div className={`q-timer ${left <= 10 ? 'urgent' : ''}`} role="timer" aria-label={`${left} seconds left`}>
    <Clock size={18}/><span>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span>
    <span className="q-timer-bar"><span style={{ transform: `scaleX(${fraction})` }}/></span>
  </div>;
}

const CONFETTI_COLOURS = ['#7155ba', '#f2b84b', '#4cb782', '#e8735a', '#5aa9e6', '#c9bce6'];
function Confetti() {
  // 40 little pieces falling once; skipped entirely for people who prefer less motion.
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null;
  return <div className="confetti" aria-hidden="true">{Array.from({ length: 40 }, (_, i) => <span key={i} style={{
    left: `${(i * 37) % 100}%`, background: CONFETTI_COLOURS[i % CONFETTI_COLOURS.length],
    animationDelay: `${(i % 10) * 0.12}s`, animationDuration: `${2.4 + (i % 5) * 0.35}s`, transform: `rotate(${i * 29}deg)`,
  }}/>)}</div>;
}

function Finished({ view, onClose, bestBefore = -1 }) {
  const pct = Number(view.max_points) ? Math.round((Number(view.points) / Number(view.max_points)) * 100) : 0;
  const settled = !view.pending_marks && view.reason !== 'no_questions';
  const celebrate = !settled ? null : pct === 100 ? 'Perfect score! Every answer right. 🎉' : bestBefore >= 0 && pct > bestBefore ? `Your best score yet, up from ${bestBefore}%! 🎉` : null;
  return <div className="runner-card runner-center">
    {celebrate && <Confetti/>}
    <span className="runner-icon"><Trophy size={30}/></span>
    <h1>{view.reason === 'no_questions' ? 'No questions available' : 'Test finished'}</h1>
    {celebrate && <p className="celebrate">{celebrate}</p>}
    {view.reason === 'exits' && <Notice>The test was submitted because you left it {view.exits} times.</Notice>}
    {view.reason === 'no_questions' ? <p className="muted">Your teacher hasn’t added questions for this test yet. Please let them know.</p> : <>
      {view.pending_marks > 0
        ? <><div className="runner-score"><strong>{pct}%</strong><span>so far: {view.pending_marks} written answer{view.pending_marks > 1 ? 's' : ''} still to be marked</span></div>
          <p className="muted">Your teacher will mark your written answers, so your final score can only go up from here.</p></>
        : <div className="runner-score"><strong>{pct}%</strong><span>{view.points} of {view.max_points} marks</span></div>}
      <p className="muted small">You can see the answers and explanations after {dateTimeLabel(view.review_at)}.</p>
    </>}
    <button className="btn btn-primary" onClick={onClose}>Back to the portal</button>
  </div>;
}

let alertCtx = null;
/** A short alert tone made in the browser (no sound file). Created on first use, after the student pressed Start. */
function playAlert(urgent) {
  try {
    alertCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (alertCtx.state === 'suspended') alertCtx.resume().catch(() => {});
    const now = alertCtx.currentTime;
    (urgent ? [[988, 0], [740, 0.18], [988, 0.36]] : [[880, 0], [660, 0.2]]).forEach(([freq, at]) => {
      const osc = alertCtx.createOscillator(), gain = alertCtx.createGain();
      osc.type = 'square'; osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + at);
      gain.gain.exponentialRampToValueAtTime(0.12, now + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.15);
      osc.connect(gain).connect(alertCtx.destination);
      osc.start(now + at); osc.stop(now + at + 0.16);
    });
  } catch { /* sound isn't essential: the on-screen warning still shows */ }
}

export default function TestRunner({ test, onClose, bestBefore = -1 }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState(null);
  const [numberAnswer, setNumberAnswer] = useState('');
  const [deadline, setDeadline] = useState(0);
  const [warning, setWarning] = useState(null);
  const [writtenText, setWrittenText] = useState('');
  const [photos, setPhotos] = useState([]);
  const [backToFullscreen, setBackToFullscreen] = useState(false);
  // Camera & microphone monitoring (only for tests where the teacher switched it on).
  const monitoring = Boolean(test.monitoring);
  const videoRef = useRef(null);
  const monitorRef = useRef(null);
  const runningRef = useRef(false);
  const [monitorStatus, setMonitorStatus] = useState(null); // { faces, warning, ready }
  const [seenFace, setSeenFace] = useState(false);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [consent, setConsent] = useState(false);
  const lastExit = useRef(0);
  const pickingUntil = useRef(0); // choosing a photo leaves the page on phones: that is not cheating
  const submitting = useRef(false);
  const retryAt = useRef(0); // after a failed automatic submit, wait before trying again
  const answerRef = useRef({ choice: null, number: '', text: '', photos: [] });
  answerRef.current = { choice, number: numberAnswer, text: writtenText, photos };

  const running = view?.status === 'in_progress';
  const untimed = view?.mode === 'untimed';          // no timer: all questions, submit when ready
  const untimedTest = test.timed === false;           // (before starting, from the test itself)
  const question = view?.question;

  const apply = useCallback((next) => {
    setView(next);
    setChoice(null);
    setNumberAnswer('');
    setWrittenText('');
    setPhotos([]);
    submitting.current = false;
    setError(''); // the answer went through: clear any connection message
    if (next?.status === 'in_progress' && next.question) setDeadline(Date.now() + next.question.seconds_left * 1000);
    if (next?.status === 'finished') { leaveFullscreen(); monitorRef.current?.stop(); monitorRef.current = null; }
  }, []);

  const startCamera = async () => {
    setCameraBusy(true); setError('');
    try {
      const { startMonitor } = await import('./monitor.js');
      monitorRef.current?.stop();
      monitorRef.current = await startMonitor({
        video: videoRef.current,
        onStatus: (status) => { setMonitorStatus(status); if (status.faces > 0 && status.steady) setSeenFace(true); },
        // Only report while the test is actually running (not while reading the rules).
        onFlag: (flag) => { if (runningRef.current) supabase.rpc('test_flag', { p_test: test.id, p_kind: flag.kind, p_seconds: flag.seconds }).then(() => {}, () => {}); },
      });
    } catch (err) {
      const { cameraErrorMessage } = await import('./monitor.js').catch(() => ({ cameraErrorMessage: (e) => e?.message }));
      setError(cameraErrorMessage(err));
    } finally { setCameraBusy(false); }
  };

  const start = async () => {
    setBusy(true); setError('');
    if (canFullscreen()) await enterFullscreen();
    try {
      const next = await rpc('test_start', { p_test: test.id });
      if (monitoring) supabase.rpc('test_monitoring_agree', { p_test: test.id }).then(() => {}, () => {});
      apply(next);
    } catch (err) { setError(err.message); leaveFullscreen(); } finally { setBusy(false); }
  };

  const submit = useCallback(async (timedOut = false) => {
    if (submitting.current || !question) return;
    const { choice: c, number: n, text, photos: files } = answerRef.current;
    if (question.kind === 'written') {
      if (!timedOut && !text.trim() && !files.length) { setError('Type your answer or add a photo of your working.'); return; }
      submitting.current = true; setBusy(true); if (!timedOut) setError(''); // automatic retries keep the message steady
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const paths = [];
        for (const file of files) paths.push(await uploadFile(`${session.user.id}/submissions/tests/${view.attempt_id}`, file));
        apply(await rpc('test_answer', { p_test: test.id, p_question: question.id, p_text: text, p_files: paths }));
      } catch (err) { setError(err.message); submitting.current = false; retryAt.current = Date.now() + 4000; } finally { setBusy(false); }
      return;
    }
    let parsed = null;
    if (question.kind === 'number' && n.trim() !== '') {
      parsed = Number(n.trim().replace(',', '.'));
      if (Number.isNaN(parsed)) { if (!timedOut) { setError('Please type a number, like 12 or -3.5'); return; } parsed = null; }
    }
    if (!timedOut && question.kind === 'mcq' && c === null) { setError('Choose an answer first.'); return; }
    submitting.current = true; setBusy(true); if (!timedOut) setError('');
    try {
      apply(await rpc('test_answer', { p_test: test.id, p_question: question.id, p_option: question.kind === 'mcq' ? c : null, p_number: parsed }));
    } catch (err) { setError(err.message); submitting.current = false; retryAt.current = Date.now() + 4000; } finally { setBusy(false); }
  }, [question, test.id, apply, view?.attempt_id]);

  // Time's up: send whatever is selected (or nothing).
  useEffect(() => {
    if (!running || untimed) return undefined;
    const id = setInterval(() => { if (Date.now() >= deadline && Date.now() >= retryAt.current) submit(true); }, 300);
    return () => clearInterval(id);
  }, [running, untimed, deadline, submit]);

  // Leaving full screen or switching tab/app counts as an exit.
  useEffect(() => {
    if (!running) return undefined;
    const record = async () => {
      if (Date.now() < pickingUntil.current) { if (canFullscreen() && !document.fullscreenElement) setBackToFullscreen(true); return; }
      if (Date.now() - lastExit.current < 2000) return;
      lastExit.current = Date.now();
      try {
        const next = await rpc('test_exit', { p_test: test.id });
        if (next.status === 'finished') { apply(next); setWarning(null); return; }
        setView((v) => ({ ...v, exits: next.exits }));
        setWarning({ exits: next.exits, max: next.max_exits });
      } catch { /* network hiccup: ignore */ }
    };
    const onVisibility = () => { if (document.hidden) record(); };
    const onFullscreen = () => { if (canFullscreen() && !document.fullscreenElement) record(); };
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => { document.removeEventListener('visibilitychange', onVisibility); document.removeEventListener('fullscreenchange', onFullscreen); };
  }, [running, test.id, apply]);

  useEffect(() => () => { leaveFullscreen(); monitorRef.current?.stop(); }, []);
  useEffect(() => { runningRef.current = running; }, [running]);
  // Phones auto-lock after ~30 s of no touching, which would count as leaving the test. Keep the screen on.
  useEffect(() => {
    if (!running || !navigator.wakeLock) return undefined;
    let lock = null;
    const grab = () => navigator.wakeLock.request('screen').then((l) => { lock = l; }).catch(() => {});
    const again = () => { if (document.visibilityState === 'visible') grab(); };
    grab();
    document.addEventListener('visibilitychange', again);
    return () => { document.removeEventListener('visibilitychange', again); lock?.release().catch(() => {}); };
  }, [running]);
  // Pressing Back or closing the tab mid-test asks first (the timer keeps running either way).
  useEffect(() => {
    if (!running) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);
  // Start downloading the face detector while the student reads the rules.
  useEffect(() => { if (monitoring) import('./monitor.js').then((m) => m.loadDetector()).catch(() => {}); }, [monitoring]);

  const close = () => { leaveFullscreen(); monitorRef.current?.stop(); monitorRef.current = null; onClose(); };
  const cameraReady = !monitoring || (monitorStatus?.ready && seenFace);
  const warningText = { phone: 'A phone is in view. Put it away now: this is recorded for your teacher.', no_face: 'We can’t see your face. Please stay in front of the camera.', multiple_faces: 'More than one person is in view. You must work on your own.', camera_off: 'Your camera has stopped. Please turn it back on.', talking: 'We can hear talking. Please work quietly on your own.' }[monitorStatus?.warning] ?? null;
  const block = (event) => event.preventDefault();

  // Sound + vibration the moment a warning starts, and again every 6 s while it lasts (so it can't be ignored).
  const activeWarning = monitoring && running && !warning ? monitorStatus?.warning ?? null : null;
  useEffect(() => {
    if (!activeWarning) return undefined;
    const alert = () => { playAlert(activeWarning === 'phone' || activeWarning === 'multiple_faces'); try { navigator.vibrate?.(activeWarning === 'phone' ? [200, 100, 200] : 200); } catch { /* not supported */ } };
    alert();
    const id = setInterval(alert, 6000);
    return () => clearInterval(id);
  }, [activeWarning]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div className="runner" onCopy={block} onCut={block} onContextMenu={block}>
    {!view && <div className="runner-card">
      <button className="icon-btn runner-close" onClick={close} aria-label="Close"><X size={20}/></button>
      <span className="runner-icon"><ShieldCheck size={30}/></span>
      <span className="eyebrow">{test.subject.toUpperCase()} TEST</span>
      <h1>{test.title}</h1>
      <ul className="rules">
        {untimedTest ? <>
          <li><strong>{test.question_count} question{test.question_count === 1 ? '' : 's'}, no time limit.</strong> Answer them in any order and change your answers as often as you like.</li>
          <li><strong>Your answers are saved as you go.</strong> When you’ve finished, press <strong>Submit test</strong>.</li>
          <li><strong>The test closes {dateTimeLabel(test.closes_at)}.</strong> If you haven’t submitted by then, it hands itself in.</li>
        </> : <>
          <li><strong>{test.question_count} question{test.question_count === 1 ? '' : 's'}</strong>, one at a time.</li>
          <li><strong>Every question has its own timer.</strong> When it runs out, your selected answer is sent automatically.</li>
          <li><strong>No going back</strong> to earlier questions.</li>
        </>}
        <li><strong>Stay on this screen.</strong> Leaving full screen or switching apps is recorded. After {test.max_exits} times, the test submits itself.</li>
        <li><strong>Written questions:</strong> type your answer and/or take a photo of your working. Adding a photo doesn’t count as leaving.</li>
        <li><strong>One attempt only.</strong> Work on your own, with paper and pencil ready.</li>
      </ul>
      {monitoring && <div className="monitor-setup">
        <strong><Video size={18}/> This test uses your camera and microphone</strong>
        <p className="small">They check that you’re working on your own: your face stays in view, nobody else is with you, and there’s no talking. <strong>Nothing is recorded or saved</strong> (no photos, no video, no sound). Your teacher only sees short notes like “face not visible for 20 seconds at question 4”. <a href="/privacy/" target="_blank" rel="noopener noreferrer">Privacy policy</a></p>
        <label className="inline-check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)}/>My parent or guardian knows this test uses the camera and microphone.</label>
        {!monitorStatus ? <button className="btn btn-ghost" onClick={startCamera} disabled={cameraBusy || !consent}><Camera size={17}/>{cameraBusy ? 'Starting camera…' : 'Turn on camera & microphone'}</button>
          : seenFace ? <p className="monitor-ok"><CheckCircle2 size={17}/> Camera ready. We can see you.</p>
          : <p className="monitor-wait">Looking for your face… sit in front of the camera with your face well lit.</p>}
      </div>}
      <Notice>{error}</Notice>
      <button className="btn btn-primary btn-wide btn-big" onClick={start} disabled={busy || !cameraReady}><Maximize size={19}/>{busy ? 'Starting…' : test.attempt ? 'Continue test' : 'Start test'}</button>
    </div>}

    {running && untimed && <UntimedTest key={view.attempt_id} view={view} test={test} rpc={rpc} onFinished={apply} questionImageUrl={questionImageUrl}
      onPhotoPickStart={() => { pickingUntil.current = Date.now() + 180000; monitorRef.current?.pause(180000); }}
      onPhotoPickEnd={() => { pickingUntil.current = Date.now() + 3000; monitorRef.current?.resume(); }}/>}

    {running && !untimed && <div className="runner-card runner-question">
      <div className="q-top">
        <span className="q-count">Question {view.position} of {view.total}</span>
        <Timer key={question.id} deadline={deadline} limit={question.time_limit}/>
      </div>
      <progress className="q-progress" value={view.position - 1} max={view.total}/>
      <p className="q-prompt">{question.prompt}</p>
      {question.image_path && <img className="q-image" src={questionImageUrl(question.image_path)} alt="Diagram for this question" draggable="false"/>}
      {question.kind === 'written' && <div className="q-written">
        <span className="badge badge-accent">{question.marks} mark{question.marks > 1 ? 's' : ''} · your teacher marks this</span>
        <label>Your answer <span className="optional">(type it, or add a photo of your working, or both)</span>
          <textarea rows={5} value={writtenText} onChange={(e) => setWrittenText(e.target.value)} maxLength={5000} placeholder="Write your answer and working here…"/></label>
        <label className="file-pick" onClick={() => { pickingUntil.current = Date.now() + 180000; monitorRef.current?.pause(180000); }}>
          <Camera size={18}/>{photos.length ? 'Add another photo' : 'Take or add a photo of your working'}
          <input type="file" accept="image/*,application/pdf" multiple onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            const bad = picked.map(checkFile).find(Boolean);
            if (bad) setError(bad); else setPhotos((list) => [...list, ...picked].slice(0, 6));
            e.target.value = '';
            pickingUntil.current = Date.now() + 3000;
            monitorRef.current?.resume();
          }}/>
        </label>
        {photos.length > 0 && <ul className="photo-list">{photos.map((f, i) => <li key={i}>{f.name}<button type="button" className="icon-btn" onClick={() => setPhotos((list) => list.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`}><X size={14}/></button></li>)}</ul>}
      </div>}
      {question.kind === 'written' ? null : question.kind === 'mcq'
        ? <div className="q-options" role="radiogroup" aria-label="Answers">{question.options.map((opt, i) => <button key={i} role="radio" aria-checked={choice === i} className={choice === i ? 'q-option selected' : 'q-option'} onClick={() => setChoice(i)} disabled={busy}><span className="q-letter">{String.fromCharCode(65 + i)}</span>{opt}</button>)}</div>
        : <label className="q-number">Your answer<input inputMode="decimal" autoComplete="off" value={numberAnswer} onChange={(e) => setNumberAnswer(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} placeholder="Type a number" autoFocus/></label>}
      <Notice>{error}</Notice>
      <div className="q-actions">
        {view.exits > 0 && <span className="q-exits"><AlertTriangle size={16}/>Left the test {view.exits}/{view.max_exits}</span>}
        <button className="btn btn-primary btn-big" onClick={() => submit()} disabled={busy}>{view.position === view.total ? 'Finish test' : 'Next question'}<ArrowRight size={19}/></button>
      </div>
    </div>}

    {view?.status === 'finished' && <Finished view={view} onClose={close} bestBefore={bestBefore}/>}

    {monitoring && <div className={`selfview ${view ? 'small' : 'large'} ${monitorStatus ? '' : 'off'} ${view?.status === 'finished' ? 'gone' : ''}`} aria-label="Your camera">
      <video ref={videoRef} muted playsInline autoPlay/>
      <span className={`selfview-dot ${monitorStatus?.warning ? 'warn' : 'ok'}`}>{monitorStatus ? (monitorStatus.warning ? '!' : '●') : ''}</span>
    </div>}
    {monitoring && running && warningText && !warning && <div className={`monitor-warning ${monitorStatus?.warning === 'phone' || monitorStatus?.warning === 'multiple_faces' ? 'serious' : ''}`} role="alert"><AlertTriangle size={18}/>{warningText}</div>}
    {monitoring && running && (monitorStatus?.warning === 'phone' || monitorStatus?.warning === 'multiple_faces') && !warning && <div className="monitor-edge" aria-hidden="true"/>}

    {backToFullscreen && running && !warning && <div className="runner-return">
      <button className="btn btn-primary" onClick={() => { setBackToFullscreen(false); enterFullscreen(); }}><Maximize size={17}/>Back to full screen</button>
    </div>}

    {warning && running && <div className="runner-warning" role="alertdialog" aria-labelledby="exit-warning-title">
      <div className="runner-card runner-center">
        <span className="runner-icon warn"><AlertTriangle size={30}/></span>
        <h2 id="exit-warning-title">You left the test ({warning.exits} of {warning.max})</h2>
        <p className="muted">{untimed ? 'Your test is still open.' : 'Your timer kept running.'} If you leave {warning.max - warning.exits} more time{warning.max - warning.exits === 1 ? '' : 's'}, the test will submit itself.</p>
        <button className="btn btn-primary btn-big" onClick={() => { setWarning(null); if (canFullscreen()) enterFullscreen(); }}><CheckCircle2 size={19}/>Back to my test</button>
      </div>
    </div>}
  </div>;
}
