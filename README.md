# Math Gym

Math Gym is a timed practice site with student accounts and a progress dashboard. Quiz prompts come only from the 499 entries in the uploaded question PDF; the bank is extracted into [`public/question-bank.js`](./public/question-bank.js), and each round shuffles those source questions without adding generated ones. The local development server uses SQLite. Vercel serves the static pages and runs the API as a serverless function backed by Supabase, so account and round data persist across function instances.

## Project layout

- `public/` — browser pages, styles, and scripts
- `api/` — Vercel serverless API route
- `lib/` — shared API implementation
- `supabase/` — database schema and auth triggers
- `assets/` — original uploaded question PDF (kept in GitHub, excluded from Vercel deployment)
- `test/` — automated tests

## Run locally

1. Install Node.js 24.x.
2. Run `npm start`.
3. Open `http://localhost:3000`.

Local data is stored in `data/quicksum.sqlite`. Set `DATA_DIR` to use another directory, or `PORT` to change the local server port. The local database is intentionally ignored by Git so student records are not uploaded.

## Deploy to Vercel with Supabase

1. Use your existing Supabase project, or create a separate one for Math Gym.
2. In its SQL Editor, run [`supabase/schema.sql`](./supabase/schema.sql). The tables are prefixed `math_gym_` to avoid colliding with other apps in the project.
3. Add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to the Vercel project's environment variables. The API uses Supabase Auth for shared student accounts and the service-role key only in server-side code; never expose the service-role key in browser code or a `NEXT_PUBLIC_` variable.
4. Deploy the project to Vercel. The API function is in `api/[...path].js`; the static site is in `public/`.

Vercel sign-ups and logins use the existing Supabase Auth project, so password-based accounts are shared with the other site. Math Gym profiles and round history are kept in separate `math_gym_` tables. The local SQLite database remains separate; local accounts stay in `data/quicksum.sqlite`. Each round retains the grade selected when it was played.
