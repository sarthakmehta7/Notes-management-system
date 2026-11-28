# SLIET Notes Portal — Professional Edition

A professional college notes-management portal branded for **Sant Longowal Institute of Engineering & Technology (SLIET), Longowal**.

## What's new

- SLIET-branded academic portal interface
- College-style sidebar and header
- Semester-wise note organization
- Subject catalogue and subject cards
- Branch/semester profile fields
- Search by title, subject, uploader
- PDF/image preview
- Admin dashboard
- Production PostgreSQL support
- Supabase Storage support for cloud files
- Local SQLite/local uploads remain available for development
- Private cloud bucket architecture

## Production architecture

**PostgreSQL:** Supabase Postgres

**File storage:** Supabase Storage (`notes` bucket)

**Application:** Node.js + Express

**Authentication:** Student email and password; administrator email/password

The recommended production setup keeps file binaries outside PostgreSQL. Supabase Storage is designed for files and integrates with Postgres access policies. See the official docs:
- https://supabase.com/docs/guides/storage/quickstart
- https://supabase.com/docs/reference/javascript/file-buckets-upload

## Local development

1. Install Node.js 20 LTS or newer. On Windows, Node.js 20 LTS is recommended for the smoothest native SQLite installation.
2. Run:

   npm install

3. Copy `.env.example` to `.env`.
4. Leave `DATABASE_URL` blank for local SQLite.
   The database defaults to `data/notes.db`; set `SQLITE_PATH` to use another file.
5. Leave Supabase variables blank for local disk storage.
6. Students can register and sign in with an email address and password; no SMTP or email service is needed.
7. Set `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `SESSION_SECRET` to private values in `.env`.
8. Start:

   npm start

9. Open `http://localhost:3000`.

## Production setup

### 1. Supabase project

Create a Supabase project.

### 2. Database

Open Supabase SQL Editor and run:

`supabase/schema.sql`

### 3. Storage

Create a **private** bucket named:

`notes`

Do not put the service role key in browser JavaScript.

### 4. Environment variables

Set:

- `DATABASE_URL`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `SUPABASE_BUCKET=notes`
- `SESSION_SECRET`
- admin credentials

When `DATABASE_URL` is present, the app uses PostgreSQL. When it is absent, it uses SQLite.

When Supabase variables are present, uploads are stored in the cloud bucket. Otherwise they are stored in `uploads/`.

### 5. Deployment

The app can be deployed to a Node-compatible host such as Render, Railway, Fly.io, or a VPS.

For production:
- use HTTPS
- when TLS terminates at a reverse proxy, forward `X-Forwarded-Proto`; production trusts one proxy so secure session cookies work behind it
- use a strong random session secret
- keep Supabase service role key server-side
- use a private Storage bucket
- use signed URLs for highly sensitive material
- add rate limiting and malware scanning before public launch
- use a persistent session store instead of the default in-memory Express session

## Important note about the SLIET branding

The project uses the SLIET name and a clean SLIET monogram in the interface. For an official institutional deployment, replace the monogram asset with the institute-approved logo from the official SLIET logo/download page and follow the institute's branding permissions.

## Main files

- `server.js` — application backend
- `public/index.html` — portal UI
- `public/styles.css` — professional UI
- `public/app.js` — frontend logic
- `supabase/schema.sql` — PostgreSQL schema
- `.env.example` — configuration template

## Student and administrator features

Students create accounts using a password (hashed before storage) and can organize notes by subject, semester, category, and tags; search
and filter the notes they can access; preview and download supported attachments; mark
favorites; set study reminders; archive and restore their uploads; share notes by email
with view or edit permission; and inspect or restore note metadata versions. Visibility
can be private, limited to classmates in the same branch and semester, or available to
all students. Shared recipients need a registered account using the shared email address.

Administrators can review verified-student, note, download, storage, category, and
activity statistics; inspect accounts and notes; and remove accounts or notes. Admin
access uses the configured `ADMIN_EMAIL` and `ADMIN_PASSWORD`. The application has no
faculty account or faculty role.

Accounts created by the earlier email-code version do not have a password. An
administrator must remove those accounts before students can register them again with a
password; removing an account also removes that student's notes.
