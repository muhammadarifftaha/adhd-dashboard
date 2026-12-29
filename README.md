# ADHD Dashboard

A self-hosted, gamified daily dashboard built to be the single starting point for a
workday. It's designed around how an ADHD brain actually works: low-friction capture,
a clear "what now?" view, and dopamine-positive feedback loops that make starting (and
finishing) tasks rewarding.

> **Status:** Pre-MVP. Authentication, account management, the widget dashboard,
> calendar, tasks, reminders and notifications are built; the remaining feature modules
> (habits, gamification) are next. Expect breaking changes.

## Features

### Built

- **Accounts & authentication** — email + password sign-in via [Better Auth](https://www.better-auth.com)
  with database-backed sessions, required email verification, and password reset.
- **Two-factor authentication** — optional TOTP (authenticator app); activation only
  completes after a code is verified, so a half-finished setup can't lock you out.
- **First-run admin setup** — role-based access via the admin plugin; the first account
  is provisioned through a guided setup flow (or the `prisma db seed` script).
- **Preferences** — opens as a modal over the dashboard (profile menu → App Preferences, or
  the settings link in a widget's header, which opens that widget's section). It covers 80% of
  the screen, with navigation on the left and the selected section on the right. Closing it, or
  moving to another section, asks before discarding unsaved changes. Opening `/preferences`
  directly (a typed address, a refresh) shows the same content as a full page. Every section is
  a stack of titled areas:
  - **General** — theme (system, light or dark), a 12-hour or 24-hour clock for the calendar and
    Today view, and resetting the dashboard layout.
  - **Tasks** — the labels of the four priority and four urgency levels (with a "Revert to
    default" for each), and your types and tags, each an editable list with its own Save.
  - **Calendar** — the first day of the week (Monday, Sunday or Saturday) and how long a new event
    lasts by default.
  - **Today** — how finely the day view's time grid snaps clicks (5, 10, 15 or 30 minutes).
  - **Reminders** — turn web push and desktop alerts on or off for the current device.
- **Account settings** — change email (with re-verification), username, and password,
  and toggle 2FA — all from the profile dropdown.
- **Profile** — editable display name and avatar, uploaded to self-hosted S3-compatible (Garage) object
  storage, with auto-generated initials as a fallback.
- **Widget dashboard** — a drag-and-resize grid of widgets that you can lock in place.
- **Calendar** — a "today" view with a 24-hour grid, all-day events and a now-line.
- **Tasks** — a to-do list with an optional deadline and an optional reminder.
  - **Rank by urgency and priority**, each with four levels (priority: Low, Medium, High,
    Maximum; urgency: Low, Medium, High, Urgent). You can change the label of every level
    in Preferences; that only changes what you see. Sort by a smart rank (urgency, then
    priority, then deadline), deadline, priority, urgency or newest.
  - **Types** (one per task) and **tags** (several per task), both yours to define and
    filterable. Add, edit and delete them in Preferences, with no task needed; a task's
    own form can still make one on the spot.
  - **Subtasks**, one level deep. Completing a parent completes its open subtasks.
  - **Links** between tasks: "blocks / is blocked by" (blocked tasks are flagged, and
    circular blocking is refused) or "related to".
  - A task's reminder is delivered like any other (see below), but is managed from the task.
- **Reminders** — schedule a reminder for a date and time; a background scanner
  delivers each one as an in-app notification (retried on failure, never sent twice).
- **Notifications** — a bell in the header opens an inbox that slides in from the
  right. Notifications also appear as browser notifications while the app is open.
- **Web push (optional)** — notifications can reach a device even when the app is
  closed. Implemented in-house (no push library) and off until you set the `VAPID_*`
  variables; see [Web push](#web-push-optional).
- **Installable app** — a web app manifest and icons let you add it to your Home Screen,
  which iPhone and iPad require before they allow web push.
- **Transactional email** — verification, password-reset, email-change, and
  username-changed messages, authored with [React Email](https://react.email) and
  delivered through [Resend](https://resend.com).

### Planned (MVP modules)

- **Quick Capture** — a frictionless braindump inbox so a thought never blocks the
  current task.
- **Today** — an at-a-glance agenda plus a daily **habit** tracker.
- **Gamification**
  - **XP & levels** earned by completing tasks and habits.
  - **Rewards shop** — spend earned points on rewards you define for yourself.
  - **Dopamine Menu** — a curated menu of healthy, energizing activities to reach for
    instead of doomscrolling.

## Tech stack

| Layer          | Choice                                                                       |
| -------------- | ---------------------------------------------------------------------------- |
| Framework      | [Next.js 16](https://nextjs.org) (App Router, React 19)                      |
| Language       | TypeScript                                                                   |
| Styling        | Tailwind CSS v4 + [shadcn/ui](https://ui.shadcn.com) (Base UI)               |
| Database       | PostgreSQL                                                                   |
| ORM            | [Prisma 7](https://www.prisma.io) (with the `pg` driver adapter)             |
| Auth           | [Better Auth](https://www.better-auth.com) (email + password, 2FA, sessions) |
| Object storage | [Garage](https://garagehq.deuxfleurs.fr) (S3-compatible), for avatars & uploads |
| Email          | [Resend](https://resend.com) + [React Email](https://react.email)            |
| Notifications  | In-app inbox, Notification API, and Web Push (RFC 8030/8291/8292, no library) |
| Testing        | Vitest (integration, against a throwaway Postgres DB) + Playwright (E2E)     |
| Deployment     | Docker Compose, self-hosted, exposed via Cloudflare Tunnel                   |

## Architecture

This project is designed to be **fully self-hosted on a personal homelab** — no
managed cloud services required. The intended runtime topology:

```text
                 Internet
                    │
            Cloudflare Tunnel
                    │
            ┌───────▼────────┐
            │  cloudflared   │   (sidecar, no inbound ports opened)
            └───────┬────────┘
                    │
            ┌───────▼────────┐        ┌──────────────┐
            │                │ ─────▶ │  PostgreSQL  │
            │  Next.js app   │        └──────────────┘
            │  (standalone)  │        ┌──────────────┐
            │                │ ─────▶ │  Garage (S3) │
            └────────────────┘        └──────────────┘
```

All services run in Docker Compose on the homelab; the only path in from the internet
is through the Cloudflare Tunnel, so no firewall ports need to be opened.

## Getting started (local development)

### Prerequisites

- [Node.js](https://nodejs.org) 22+
- [pnpm](https://pnpm.io) 10+ (this repo pins the version via `packageManager`)
- [Docker](https://www.docker.com) — `pnpm dev` starts PostgreSQL and Garage (S3) for you
  through `compose.yaml`. To use your own Postgres or S3 instead, point the variables in
  `.env` at them and run `pnpm next dev` directly.

### Setup

```bash
# 1. Install dependencies
pnpm install

# 2. Configure environment
cp .env.example .env
#    Then edit .env and fill in the empty values:
#      BETTER_AUTH_SECRET   openssl rand -base64 32
#      GARAGE_RPC_SECRET    openssl rand -hex 32
#      S3_ACCESS_KEY_ID     echo GK$(openssl rand -hex 12)
#      S3_SECRET_ACCESS_KEY openssl rand -hex 32

# 3. Start Postgres + Garage, then apply the schema and generate the Prisma client
pnpm db:up
pnpm db:migrate
pnpm prisma generate

# 4. Seed the dev admin (reads SEED_ADMIN_USERNAME / _EMAIL / _PASSWORD from .env)
pnpm db:seed

# 5. Start the dev server (also runs `pnpm db:up`, so step 3's first line is optional later)
pnpm dev
```

The app runs at [http://localhost:3000](http://localhost:3000). Sign in with the
seeded admin, or skip step 4 and use the first-run setup page.

The seed creates one pre-verified admin plus a few sample calendar events, and refuses
to run unless `DATABASE_URL` points at localhost.

> After changing `.env` or the Prisma schema, run `pnpm prisma generate` and restart
> `pnpm dev` — it caches the Prisma client between reloads.

### Common commands

| Command                           | What it does                                              |
| --------------------------------- | --------------------------------------------------------- |
| `pnpm dev`                        | Start Postgres + Garage, then the Next.js dev server      |
| `pnpm db:up` / `db:down`          | Start / stop the Postgres and Garage containers           |
| `pnpm db:reset`                   | Stop the containers **and delete their volumes** (data)   |
| `pnpm db:migrate` / `db:seed`     | Apply migrations / seed the dev admin                     |
| `pnpm storage:init`               | (Re)create the Garage bucket and key from `.env`          |
| `pnpm push:keys`                  | Generate a VAPID key pair for web push                    |
| `pnpm icons:generate`             | Regenerate the app icons in `public/icons/`               |
| `pnpm test`                       | Vitest integration tests (needs the Postgres container)   |
| `pnpm test:e2e`                   | Playwright end-to-end tests                               |
| `pnpm lint` / `pnpm build`        | Lint / production build                                   |

### Web push (optional)

Without any configuration you still get the in-app inbox and browser notifications while
the app is open. To also reach a device when the app is closed:

1. Run `pnpm push:keys` and put the output in `.env` as `VAPID_PUBLIC_KEY` and
   `VAPID_PRIVATE_KEY`. Keep the private key secret.
2. Set `VAPID_SUBJECT` to a contact address for the push services, e.g.
   `mailto:you@example.com`. It is sent to Google/Apple/Mozilla with every push.
3. Restart the server, open the bell, and choose **Enable** on each device.

Push needs HTTPS (or `localhost`). On iPhone and iPad, first use Share → **Add to Home
Screen** and open the app from the Home Screen icon — Safari only exposes push to
installed apps. Rotating the VAPID keys makes every device re-enable push.

### Environment variables

All configuration is via environment variables. See [`.env.example`](./.env.example)
for the full, documented list. `.env` is git-ignored; never commit real secrets.

## Project structure

```text
src/
  app/          # Next.js App Router routes, layouts, pages
  components/   # React components (ui/ holds shadcn primitives)
  emails/       # React Email templates for transactional mail
  lib/          # Shared utilities — db client, auth, storage, email, reminders, push
  hooks/        # Custom React hooks
public/         # Static files: service worker (sw.js), app icons
scripts/        # Garage bootstrap, VAPID key and icon generators
tests/          # integration/ (Vitest) and e2e/ (Playwright)
prisma/         # Prisma schema, migrations, seed script
compose.yaml    # Dev stack: PostgreSQL + Garage
```

Per-folder TypeScript path aliases are configured in `tsconfig.json`:

| Alias           | Path               |
| --------------- | ------------------ |
| `@/*`           | `src/*`            |
| `@app/*`        | `src/app/*`        |
| `@components/*` | `src/components/*` |
| `@lib/*`        | `src/lib/*`        |
| `@hooks/*`      | `src/hooks/*`      |

## Deployment

> Docker Compose and Cloudflare Tunnel configuration are planned and not yet committed.

The target deployment is a single `docker compose up` on the homelab that brings up the
Next.js app, PostgreSQL, and a `cloudflared` sidecar bound to a Cloudflare Tunnel. The
app will be built with Next.js [standalone output](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)
for a small production image.

## Contributing

This is a personal project shared openly. Issues and pull requests are welcome — please
open an issue to discuss substantial changes first.

## License

ADHD Dashboard is source-available under the
[Business Source License 1.1](./LICENSE).

- ✅ Free for personal use and self-hosted deployments
- ✅ Free to fork and modify for non-commercial purposes
- ❌ Commercial use, reselling, or offering as a hosted service requires a separate license

For commercial licensing inquiries, see [COMMERCIAL_LICENSE.md](./COMMERCIAL_LICENSE.md)
or contact <contact@muhammadarifftaha.dev>.

Contributions are welcome and subject to the [Contributor License Agreement](./CLA.md).
