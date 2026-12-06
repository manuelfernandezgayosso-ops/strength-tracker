-- Strength Tracker: database setup
-- Paste this whole file into Supabase > SQL Editor > New query, then click "Run".
-- It is safe to run more than once.

-- People in the group (one row per signed-in person)
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  created_at timestamptz not null default now()
);

-- Gym machines, shared by the whole group
create table if not exists public.machines (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  number text unique check (number ~ '^[0-9]{1,4}$'),   -- the number on the red GoodLife sticker, e.g. 071
  qr_code text unique,                                   -- whatever text the GoodLife sticker QR contains
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

-- One row per person, per machine, per visit
create table if not exists public.entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  machine_id uuid not null references public.machines (id) on delete cascade,
  performed_on date not null default current_date,
  weight_lbs numeric(6,1) not null check (weight_lbs >= 0 and weight_lbs <= 2000),
  sets smallint not null check (sets between 1 and 20),
  reps smallint not null check (reps between 1 and 100),
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now()
);

create index if not exists entries_machine_idx on public.entries (machine_id, performed_on);
create index if not exists entries_user_idx on public.entries (user_id, performed_on);

-- Security: only signed-in people can see anything; everyone sees everyone's data;
-- you can only add, change or delete your own entries.
alter table public.profiles enable row level security;
alter table public.machines enable row level security;
alter table public.entries  enable row level security;

drop policy if exists "profiles read"   on public.profiles;
drop policy if exists "profiles insert" on public.profiles;
drop policy if exists "profiles update" on public.profiles;
create policy "profiles read"   on public.profiles for select to authenticated using (true);
create policy "profiles insert" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "profiles update" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "machines read"   on public.machines;
drop policy if exists "machines insert" on public.machines;
drop policy if exists "machines update" on public.machines;
create policy "machines read"   on public.machines for select to authenticated using (true);
create policy "machines insert" on public.machines for insert to authenticated with check (created_by = auth.uid());
create policy "machines update" on public.machines for update to authenticated using (true) with check (true);

drop policy if exists "entries read"   on public.entries;
drop policy if exists "entries insert" on public.entries;
drop policy if exists "entries update" on public.entries;
drop policy if exists "entries delete" on public.entries;
create policy "entries read"   on public.entries for select to authenticated using (true);
create policy "entries insert" on public.entries for insert to authenticated with check (user_id = auth.uid());
create policy "entries update" on public.entries for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "entries delete" on public.entries for delete to authenticated using (user_id = auth.uid());

-- Let signed-in users reach these tables through the app (the rules above still apply).
grant usage on schema public to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update on public.machines to authenticated;
grant select, insert, update, delete on public.entries to authenticated;
revoke all on public.profiles, public.machines, public.entries from anon;

-- Added 2026-12-05 (also in migrations/2026-12-05-dumbbells-and-photos.sql):
-- dumbbell exercises and machine photos.
alter table public.machines add column if not exists kind text not null default 'machine';
alter table public.machines drop constraint if exists machines_kind_check;
alter table public.machines add constraint machines_kind_check check (kind in ('machine', 'dumbbell'));
alter table public.machines add column if not exists photo_path text check (char_length(photo_path) <= 200);
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('machine-photos', 'machine-photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "machine photos upload" on storage.objects;
create policy "machine photos upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'machine-photos');

-- Added 2026-12-06 (also in migrations/2026-12-06-gyms.sql): GoodLife locations (gyms).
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
