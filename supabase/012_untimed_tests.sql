-- Kulkarni Academy: tests WITHOUT a timer. The student sees all questions, answers in any order,
-- can change answers, and submits when ready. Full screen, exits and camera rules stay the same.
-- If the test's closing time arrives first, it is submitted automatically.
-- Run ONCE, after 011_phone_flag.sql. Paste into Supabase → SQL Editor → New query → Run.
--
-- Timed tests (the default) work exactly as before: every change below only applies when timed = false.

alter table public.papers add column if not exists timed boolean not null default true;
alter table public.tests add column if not exists timed boolean not null default true;

-- New finish reason: 'closed' (the test window ended before the student submitted).
do $$
declare c record;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.test_attempts'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%finish_reason%'
  loop
    execute format('alter table public.test_attempts drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.test_attempts add constraint test_attempts_finish_reason_check
  check (finish_reason in ('completed', 'exits', 'no_questions', 'closed'));

-- Finish an attempt: anything unanswered scores 0 (and needs no marking).
create or replace function public._test_finish(p_attempt uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.test_attempts where id = p_attempt and finished_at is not null) then return; end if;
  update public.attempt_answers set timed_out = true, is_correct = false, awarded = 0
    where attempt_id = p_attempt and answered_at is null;
  update public.test_attempts set finished_at = now(), finish_reason = p_reason where id = p_attempt;
  perform public._test_recompute(p_attempt);
end $$;
revoke execute on function public._test_finish(uuid, text) from public, anon, authenticated;

-- Untimed: all questions are set up at the start (each in its own shuffled order if shuffle is on).
-- Timed: unchanged — one question at a time.
create or replace function public._test_pick_next(p_attempt uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  a public.test_attempts%rowtype;
  t public.tests%rowtype;
  shuffle boolean;
  q public.questions%rowtype;
  perm smallint[];
  n int;
begin
  select * into a from public.test_attempts where id = p_attempt for update;
  select * into t from public.tests where id = a.test_id;
  select shuffle_questions into shuffle from public.papers where id = t.paper_id;
  if not t.timed then
    if a.asked_count > 0 or a.finished_at is not null then return; end if;   -- already set up
    insert into public.attempt_answers (attempt_id, question_id, position, difficulty, time_limit_seconds, option_order)
      select a.id, x.id, row_number() over (order by x.sort_key), x.difficulty, x.time_limit_seconds, x.perm
      from (select qq.id, qq.difficulty, qq.time_limit_seconds,
                   case when shuffle then random() else 0 end * 1e9 + qq.position * 1e3 as sort_key,
                   case when qq.kind = 'mcq' then (select array_agg(i::smallint order by random()) from generate_series(0, array_length(qq.options, 1) - 1) as i) end as perm
            from public.questions qq where qq.paper_id = t.paper_id and not qq.archived) x;
    get diagnostics n = row_count;
    if n = 0 then
      update public.test_attempts set finished_at = now(), finish_reason = 'no_questions' where id = a.id;
      return;
    end if;
    update public.test_attempts set asked_count = n,
      max_points = (select coalesce(sum(case when q2.kind = 'written' then q2.marks else 1 end), 0)
                    from public.attempt_answers x2 join public.questions q2 on q2.id = x2.question_id where x2.attempt_id = a.id)
      where id = a.id;
    return;
  end if;
  select qq.* into q from public.questions qq
    where qq.paper_id = t.paper_id and not qq.archived
      and not exists (select 1 from public.attempt_answers x where x.attempt_id = a.id and x.question_id = qq.id)
    order by case when shuffle then random() else 0 end, qq.position, qq.created_at, qq.id
    limit 1;
  if not found then
    update public.test_attempts
      set finished_at = now(), finish_reason = case when a.asked_count = 0 then 'no_questions' else 'completed' end
      where id = a.id;
    return;
  end if;
  if q.kind = 'mcq' then
    select array_agg(i::smallint order by random()) into perm from generate_series(0, array_length(q.options, 1) - 1) as i;
  end if;
  insert into public.attempt_answers (attempt_id, question_id, position, difficulty, time_limit_seconds, option_order)
    values (a.id, q.id, a.asked_count + 1, q.difficulty, q.time_limit_seconds, perm);
  update public.test_attempts set asked_count = asked_count + 1,
    max_points = max_points + case when q.kind = 'written' then q.marks else 1 end
    where id = a.id;
end $$;

-- The timer rule (time ran out → move on) only applies to timed tests.
create or replace function public._test_settle(p_attempt uuid)
returns void language plpgsql security definer set search_path = public as $$
declare cur public.attempt_answers%rowtype;
begin
  if exists (select 1 from public.test_attempts where id = p_attempt and finished_at is not null) then return; end if;
  if exists (select 1 from public.test_attempts x join public.tests t on t.id = x.test_id where x.id = p_attempt and not t.timed) then return; end if;
  select * into cur from public.attempt_answers
    where attempt_id = p_attempt and answered_at is null and not timed_out order by position desc limit 1;
  if found and now() > cur.asked_at + make_interval(secs => cur.time_limit_seconds + 3) then
    update public.attempt_answers set timed_out = true, is_correct = false, awarded = 0 where id = cur.id;
    perform public._test_recompute(p_attempt);
    perform public._test_pick_next(p_attempt);
  end if;
end $$;

-- What the student's screen shows. Untimed: every question with the student's OWN saved answer
-- (never the correct answer). Timed: unchanged.
create or replace function public._test_view(p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a public.test_attempts%rowtype;
  t public.tests%rowtype;
  cur public.attempt_answers%rowtype;
  q public.questions%rowtype;
  opts jsonb;
  total int;
begin
  select * into a from public.test_attempts where id = p_attempt;
  select * into t from public.tests where id = a.test_id;
  if not t.timed then
    if a.finished_at is null and now() > t.closes_at then
      perform public._test_finish(a.id, 'closed');
      select * into a from public.test_attempts where id = p_attempt;
    end if;
    if a.finished_at is null and a.asked_count = 0 then
      perform public._test_pick_next(a.id);
      select * into a from public.test_attempts where id = p_attempt;
    end if;
  elsif a.finished_at is null then
    select * into cur from public.attempt_answers
      where attempt_id = a.id and answered_at is null and not timed_out order by position desc limit 1;
    if not found then
      perform public._test_pick_next(a.id);
      select * into a from public.test_attempts where id = p_attempt;
      select * into cur from public.attempt_answers
        where attempt_id = a.id and answered_at is null and not timed_out order by position desc limit 1;
    end if;
  end if;
  select count(*) into total from public.questions where paper_id = t.paper_id and not archived;
  if a.finished_at is not null then
    return jsonb_build_object('status', 'finished', 'reason', a.finish_reason, 'points', a.points, 'max_points', a.max_points,
      'correct', a.correct_count, 'asked', a.asked_count, 'total', total, 'exits', a.exits, 'max_exits', t.max_exits,
      'pending_marks', a.pending_marks, 'review_at', t.closes_at, 'attempt_id', a.id);
  end if;
  if not t.timed then
    return jsonb_build_object('status', 'in_progress', 'mode', 'untimed', 'total', a.asked_count, 'attempt_id', a.id,
      'exits', a.exits, 'max_exits', t.max_exits, 'closes_at', t.closes_at, 'started_at', a.started_at,
      'answered', (select count(*) from public.attempt_answers where attempt_id = a.id and answered_at is not null),
      'questions', (select coalesce(jsonb_agg(jsonb_build_object(
          'id', q2.id, 'position', x.position, 'kind', q2.kind, 'prompt', q2.prompt, 'image_path', q2.image_path,
          'marks', case when q2.kind = 'written' then q2.marks end,
          'options', case when q2.kind = 'mcq' then (select jsonb_agg(q2.options[o + 1] order by ord) from unnest(x.option_order) with ordinality as u(o, ord)) end,
          'answer', case when x.answered_at is null then null else jsonb_build_object(
            'option', case when q2.kind = 'mcq' and x.given_option is not null
                           then (select (ord - 1)::int from unnest(x.option_order) with ordinality as u(o, ord) where o = x.given_option limit 1) end,
            'number', x.given_number, 'text', x.given_text, 'files', x.given_files) end
        ) order by x.position), '[]'::jsonb)
        from public.attempt_answers x join public.questions q2 on q2.id = x.question_id where x.attempt_id = a.id));
  end if;
  select * into q from public.questions where id = cur.question_id;
  if q.kind = 'mcq' then
    select jsonb_agg(q.options[o + 1] order by ord) into opts from unnest(cur.option_order) with ordinality as u(o, ord);
  end if;
  return jsonb_build_object('status', 'in_progress', 'position', cur.position, 'total', greatest(total, cur.position),
    'exits', a.exits, 'max_exits', t.max_exits, 'attempt_id', a.id,
    'question', jsonb_build_object('id', q.id, 'kind', q.kind, 'prompt', q.prompt, 'image_path', q.image_path,
      'options', opts, 'marks', case when q.kind = 'written' then q.marks end, 'time_limit', cur.time_limit_seconds,
      'seconds_left', greatest(0, cur.time_limit_seconds - extract(epoch from now() - cur.asked_at))::int));
end $$;
revoke execute on function public._test_view(uuid) from public, anon, authenticated;

-- Saving an answer. Untimed: save (or change, or clear) the answer to ANY question; nothing finishes.
-- Timed: unchanged (answer the current question, then the next one is chosen).
drop function if exists public.test_answer(uuid, uuid, int, numeric, text, text[]);
create or replace function public.test_answer(p_test uuid, p_question uuid, p_option int default null, p_number numeric default null,
                                              p_text text default null, p_files text[] default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a public.test_attempts%rowtype;
  t public.tests%rowtype;
  cur public.attempt_answers%rowtype;
  q public.questions%rowtype;
  orig smallint;
  ok boolean;
  files text[];
  answered boolean;
begin
  select * into a from public.test_attempts where test_id = p_test and student_id = auth.uid() for update;
  if not found then raise exception 'Start the test first.'; end if;
  if a.finished_at is not null then return public._test_view(a.id); end if;
  select * into t from public.tests where id = p_test;

  if not t.timed then
    if now() > t.closes_at then
      perform public._test_finish(a.id, 'closed');
      return public._test_view(a.id);
    end if;
    select * into cur from public.attempt_answers where attempt_id = a.id and question_id = p_question;
    if not found then return public._test_view(a.id); end if;
    select * into q from public.questions where id = cur.question_id;
    if q.kind = 'written' then
      select array_agg(f) into files from unnest(coalesce(p_files, '{}')) f
        where f like auth.uid()::text || '/submissions/%' and char_length(f) < 300;
      answered := coalesce(trim(p_text), '') <> '' or coalesce(array_length(files, 1), 0) > 0;
      update public.attempt_answers set answered_at = case when answered then now() end,
          given_text = nullif(left(trim(p_text), 5000), ''), given_files = files, timed_out = false,
          is_correct = null, awarded = null
        where id = cur.id;
    else
      if q.kind = 'mcq' then
        if p_option is not null and p_option between 0 and array_length(cur.option_order, 1) - 1 then
          orig := cur.option_order[p_option + 1];
        end if;
        answered := orig is not null;
        ok := answered and orig = q.correct_option;
      else
        answered := p_number is not null;
        ok := answered and abs(p_number - q.correct_number) <= q.tolerance;
      end if;
      update public.attempt_answers set answered_at = case when answered then now() end, given_option = orig,
          given_number = case when q.kind = 'number' then p_number end, timed_out = false,
          is_correct = case when answered then ok end
        where id = cur.id;
    end if;
    perform public._test_recompute(a.id);
    return public._test_view(a.id);
  end if;

  select * into cur from public.attempt_answers
    where attempt_id = a.id and answered_at is null and not timed_out order by position desc limit 1;
  -- Written answers get extra grace for the photo upload.
  if not found or cur.question_id <> p_question
     or now() > cur.asked_at + make_interval(secs => cur.time_limit_seconds + 3 + case when p_files is not null then 60 else 0 end) then
    perform public._test_settle(a.id);
    return public._test_view(a.id);
  end if;
  select * into q from public.questions where id = cur.question_id;
  if q.kind = 'written' then
    -- Only photos the student uploaded to their own folder are accepted.
    select array_agg(f) into files from unnest(coalesce(p_files, '{}')) f
      where f like auth.uid()::text || '/submissions/%' and char_length(f) < 300;
    answered := coalesce(trim(p_text), '') <> '' or coalesce(array_length(files, 1), 0) > 0;
    update public.attempt_answers set answered_at = now(), given_text = nullif(left(trim(p_text), 5000), ''),
        given_files = files, timed_out = not answered,
        is_correct = case when answered then null else false end, awarded = case when answered then null else 0 end
      where id = cur.id;
  else
    if q.kind = 'mcq' then
      if p_option is not null and p_option between 0 and array_length(cur.option_order, 1) - 1 then
        orig := cur.option_order[p_option + 1];
      end if;
      ok := orig is not null and orig = q.correct_option;
    else
      ok := p_number is not null and abs(p_number - q.correct_number) <= q.tolerance;
    end if;
    update public.attempt_answers set answered_at = now(), given_option = orig,
        given_number = case when q.kind = 'number' then p_number end, is_correct = ok,
        timed_out = (p_option is null and p_number is null)
      where id = cur.id;
  end if;
  perform public._test_recompute(a.id);
  perform public._test_pick_next(a.id);
  return public._test_view(a.id);
end $$;
revoke execute on function public.test_answer(uuid, uuid, int, numeric, text, text[]) from public, anon;
grant execute on function public.test_answer(uuid, uuid, int, numeric, text, text[]) to authenticated;

-- Untimed: the student submits when ready.
create or replace function public.test_submit(p_test uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.test_attempts%rowtype; t public.tests%rowtype;
begin
  select * into a from public.test_attempts where test_id = p_test and student_id = auth.uid() for update;
  if not found then raise exception 'Start the test first.'; end if;
  select * into t from public.tests where id = p_test;
  if a.finished_at is null and not t.timed then
    perform public._test_finish(a.id, case when now() > t.closes_at then 'closed' else 'completed' end);
  end if;
  return public._test_view(a.id);
end $$;
revoke execute on function public.test_submit(uuid) from public, anon;
grant execute on function public.test_submit(uuid) to authenticated;
