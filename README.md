# Strength Tracker

A small web app for a group of friends to log their gym lifts and watch each other get stronger.
It runs in the iPhone's browser and can be added to the home screen like a normal app.

## What it does

- Sign in with email and password.
- Scan the red GoodLife sticker on a machine (or type its 3-digit number). The first scan of a machine
  asks for its name; after that the whole group gets it automatically.
- Log weight (lb), sets and reps for each visit. Sets and reps are dropdowns; after saving, the form stays on screen with a "Saved" note so the next set is quick.
- **Gyms**: GoodLife sticker numbers and QR codes differ per club, so each machine belongs to a gym (GoodLife location). Everyone picks the gym they're at on Home (or Me), and can add a new location from the same dropdown. Dumbbell exercises are shared by all gyms; stats count every gym.
- Home also has a dropdown to pick any machine at your gym or any dumbbell exercise.
- Fix a logged entry with **Edit** (or remove it with **Delete**). Only your own entries.
- **Dumbbells**: free-weight exercises with no sticker. Weight is logged per dumbbell ("25 lb each").
- **Machine photos**: take a photo of a machine (handy when its name isn't on it). Photos are stored in the Supabase Storage bucket `machine-photos`.
- See a chart of everyone's weight over time on each machine, plus a plain-language "are you improving" summary.
  Improvement compares estimated strength (weight and reps combined, Epley formula), so more reps at the same weight counts.
- A Group page shows each person's progress.
- A Stats page with two tabs:
  - **My progress**: strength trend (100 = where you started), weekly streak, gym days and pounds lifted per week, change per machine, personal records.
  - **Group**: everyone's strength trend on one chart, leaderboards (strength gain, gym days, streak), and group totals per week.

## How it's built

- Plain HTML, CSS and JavaScript. No build step: the files in this folder are the whole app.
- Hosting: GitHub Pages (free).
- Sign-in and database: Supabase free tier. `supabase-setup.sql` creates the tables and security rules
  (only signed-in members can see data; you can only change your own entries).
- Libraries are copied into `vendor/`: supabase-js 2.119.2 and jsQR 1.4.0 (QR reading from the camera).

## Setup (one time)

1. Create a Supabase project, open **SQL Editor**, paste `supabase-setup.sql`, and run it. (Existing projects: run the files in `migrations/` instead; each is safe to run more than once.)
2. In Supabase, **Authentication › Sign In / Providers › Email**: turn off **Confirm email** (so friends can sign up without waiting for an email).
3. Copy the **Project URL** and **anon public key** from **Project Settings › API** into `config.js`.
4. In GitHub, **Settings › Pages**: deploy from the `main` branch, root folder.
5. Once everyone has an account, you can turn off **Allow new users to sign up** in Supabase so strangers can't join.

## Notes

- Supabase pauses free projects after about a week with no activity. Open the Supabase dashboard and click **Restore** if that happens.
- The white Hoist sticker QR is a generic link shared by many machines, so the app ignores it and asks for the red GoodLife sticker.
