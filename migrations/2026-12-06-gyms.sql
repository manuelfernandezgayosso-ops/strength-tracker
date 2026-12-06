-- Update for 2026-12-06: GoodLife locations (gyms).
-- Sticker numbers and QR codes are different at every GoodLife club, so each machine now
-- belongs to one gym, and each person picks the gym they're at.
-- Only ADDS things. Existing people and workouts are not changed.
-- Safe to run more than once.

-- 1) The list of gyms (GoodLife locations), shared by the group.
create table if not exists public.gyms (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(name) between 1 and 80),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.gyms enable row level security;
drop policy if exists "gyms read"   on public.gyms;
drop policy if exists "gyms insert" on public.gyms;
drop policy if exists "gyms update" on public.gyms;
create policy "gyms read"   on public.gyms for select to authenticated using (true);
create policy "gyms insert" on public.gyms for insert to authenticated with check (created_by = auth.uid());
create policy "gyms update" on public.gyms for update to authenticated using (true) with check (true);
grant select, insert, update on public.gyms to authenticated;
revoke all on public.gyms from anon;

-- 2) Each machine belongs to a gym (dumbbell exercises don't: they're the same everywhere),
--    and each person remembers the gym they're using.
alter table public.machines add column if not exists gym_id uuid references public.gyms (id) on delete set null;
alter table public.profiles add column if not exists gym_id uuid references public.gyms (id) on delete set null;

-- 3) Sticker number 071 can now exist once per gym instead of once overall. Same for the QR.
alter table public.machines drop constraint if exists machines_number_key;
alter table public.machines drop constraint if exists machines_qr_code_key;
create unique index if not exists machines_gym_number_uq on public.machines (gym_id, number);
create unique index if not exists machines_gym_qr_uq on public.machines (gym_id, qr_code);

-- 4) The machines added so far all come from the gym you've been using.
--    This creates that gym once, named "My GoodLife gym" (rename it in the app: Me › Gym),
--    and puts the existing machines and everyone's profile in it.
insert into public.gyms (name)
select 'My GoodLife gym' where not exists (select 1 from public.gyms);
update public.machines set gym_id = (select id from public.gyms order by created_at limit 1)
  where gym_id is null and kind = 'machine';
update public.profiles set gym_id = (select id from public.gyms order by created_at limit 1)
  where gym_id is null;
