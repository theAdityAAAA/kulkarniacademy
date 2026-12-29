-- Kulkarni Academy: tidy-up rules.
-- Run ONCE, after 012_untimed_tests.sql. Paste into Supabase → SQL Editor → New query → Run.
--
-- Test papers in the library that nobody uses are deleted automatically after 15 days.
-- "Used" means: given to a student (it has tests), or created / edited / given / un-given
-- in the last 15 days. A paper with student results is NEVER deleted automatically,
-- because deleting a paper deletes its results too.
-- (The deleting itself is done once a day by the website's backend, which also removes the
-- question pictures from storage. Students are deleted from the Profile tab, also via the backend.)

alter table public.papers add column if not exists last_used_at timestamptz not null default now();
-- Every paper that exists today gets a fresh 15 days from now.

-- Editing the paper itself (rename, timer, shuffle, camera switches) counts as using it.
create or replace function public._paper_touch_self() returns trigger
language plpgsql set search_path = public as $$
begin
  -- (unless last_used_at itself is being set, e.g. by the automatic tests)
  if new.last_used_at is not distinct from old.last_used_at then new.last_used_at := now(); end if;
  return new;
end $$;

drop trigger if exists papers_touch_self on public.papers;
create trigger papers_touch_self before update on public.papers
  for each row execute function public._paper_touch_self();

-- Adding, editing or removing a question, and giving or deleting a test, count too.
create or replace function public._paper_touch_from_child() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  pid uuid := case when tg_op = 'DELETE' then old.paper_id else new.paper_id end;
begin
  if pid is not null then
    update public.papers set last_used_at = now() where id = pid and last_used_at < now() - interval '1 minute';
  end if;
  return null;
end $$;
revoke all on function public._paper_touch_from_child() from public, anon, authenticated;

drop trigger if exists questions_touch_paper on public.questions;
create trigger questions_touch_paper after insert or update or delete on public.questions
  for each row execute function public._paper_touch_from_child();

drop trigger if exists tests_touch_paper on public.tests;
create trigger tests_touch_paper after insert or delete on public.tests
  for each row execute function public._paper_touch_from_child();

create index if not exists papers_last_used on public.papers (last_used_at);
