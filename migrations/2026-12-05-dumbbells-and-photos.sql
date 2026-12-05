-- Update for 2026-12-05: dumbbell exercises and machine photos.
-- Only ADDS things. Existing machines, people and workouts are not changed.
-- Safe to run more than once.

-- 1) Each "machine" can now also be a dumbbell exercise (no sticker, no QR).
alter table public.machines add column if not exists kind text not null default 'machine';
alter table public.machines drop constraint if exists machines_kind_check;
alter table public.machines add constraint machines_kind_check check (kind in ('machine', 'dumbbell'));

-- 2) A photo of the machine (for machines without a readable name).
alter table public.machines add column if not exists photo_path text check (char_length(photo_path) <= 200);

-- 3) Storage for the photos. Public bucket: photos of gym machines are not private, and
--    public links let iPhones cache them so the app stays quick on gym wifi.
--    File names are random, so nobody can browse or guess them.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('machine-photos', 'machine-photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Only signed-in members can upload, and only into this bucket.
drop policy if exists "machine photos upload" on storage.objects;
create policy "machine photos upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'machine-photos');
