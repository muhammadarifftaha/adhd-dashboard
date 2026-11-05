/**
 * Dev seed: creates a single, ready-to-use admin account (email-verified, so it
 * can sign in immediately) plus a few calendar events for today.
 *
 * Idempotent — the user is upserted by email and events by their fixed `uid`, so
 * it is safe to re-run. Re-running also resets the admin's password to the
 * configured value.
 *
 *   pnpm db:up        # ensure Postgres is running
 *   pnpm db:seed
 *
 * The admin's credentials are configurable via env (see .env.example):
 *   SEED_ADMIN_USERNAME / SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD
 * They are validated against the same rules as the /setup form.
 *
 * Refuses to run against any non-localhost DATABASE_URL or NODE_ENV=production.
 *
 * Note: because it creates an admin, the first-run /setup flow is skipped.
 *
 * Writes through Prisma directly (rather than importing src/lib/auth) so it runs
 * standalone under tsx without the `@/` alias or the email/auth env. Passwords are
 * hashed with Better Auth's own hasher, so normal sign-in works.
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";
import { PrismaClient } from "../src/generated/prisma/client";
import { generateInitials } from "../src/lib/initials";
import { signUpAdminSchema } from "../src/lib/schema/admin";

if (process.env.NODE_ENV === "production") {
  throw new Error("Refusing to seed dev credentials with NODE_ENV=production.");
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set. Configure .env before running.");
}

// The seed creates known-password accounts, so only ever run it against a local DB.
const dbHost = new URL(connectionString).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(dbHost)) {
  throw new Error(`Refusing to seed non-local database host "${dbHost}".`);
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const parsedAdmin = signUpAdminSchema.safeParse({
  name: "Admin",
  username: process.env.SEED_ADMIN_USERNAME ?? "admin",
  email: process.env.SEED_ADMIN_EMAIL ?? "admin@example.com",
  password: process.env.SEED_ADMIN_PASSWORD ?? "Admin123!",
  matchPassword: process.env.SEED_ADMIN_PASSWORD ?? "Admin123!",
});
if (!parsedAdmin.success) {
  const problems = parsedAdmin.error.issues.map((i) => `  - ${i.message}`).join("\n");
  throw new Error(`Invalid SEED_ADMIN_* values:\n${problems}`);
}
const ADMIN = parsedAdmin.data;

/** Today at the given local time, shifted by `dayOffset` days. */
function at(hour: number, minute = 0, dayOffset = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, minute, 0, 0);
  return d;
}

async function seedAdmin() {
  const data = {
    name: ADMIN.name,
    email: ADMIN.email,
    // Better Auth's username plugin stores `username` lowercased and keeps the
    // original casing in `displayUsername`.
    username: ADMIN.username.toLowerCase(),
    displayUsername: ADMIN.username,
    userInitials: generateInitials(ADMIN.name, ADMIN.username),
    role: "admin",
    emailVerified: true,
  };

  const user = await prisma.user.upsert({
    where: { email: ADMIN.email },
    update: data,
    create: { id: randomUUID(), ...data },
  });

  // Email/password credential lives on the `account` row (providerId "credential").
  const hash = await hashPassword(ADMIN.password);
  const account = await prisma.account.findFirst({
    where: { userId: user.id, providerId: "credential" },
  });
  if (account) {
    await prisma.account.update({ where: { id: account.id }, data: { password: hash } });
  } else {
    await prisma.account.create({
      data: {
        id: randomUUID(),
        accountId: user.id,
        providerId: "credential",
        userId: user.id,
        password: hash,
      },
    });
  }

  await prisma.userSettings.upsert({
    where: { id: user.id },
    update: {},
    create: { id: user.id, timezone: timeZone },
  });

  console.log(`  ✓ admin ${ADMIN.email}  (username: ${ADMIN.username})`);
  return user;
}

async function seedEvents(userId: string) {
  const events = [
    { key: "standup", summary: "Morning standup", start: at(9), end: at(9, 30), color: "blue" },
    {
      key: "focus",
      summary: "Deep work block",
      description: "Phone away. One task only.",
      start: at(10),
      end: at(12),
      color: "green",
    },
    {
      key: "lunch",
      summary: "Lunch & walk",
      location: "Outside",
      start: at(12, 30),
      end: at(13, 30),
    },
    {
      key: "review",
      summary: "Weekly review",
      start: at(16),
      end: at(16, 45),
      color: "purple",
    },
    {
      key: "birthday",
      summary: "Mum's birthday",
      start: at(0, 0, 1),
      end: at(0, 0, 2), // all-day: end is exclusive
      allDay: true,
    },
  ];

  for (const { key, ...e } of events) {
    const uid = `seed-${key}@adhd-dashboard`;
    await prisma.event.upsert({
      where: { uid },
      update: { ...e, timeZone, userId },
      create: { uid, ...e, timeZone, userId },
    });
  }
  console.log(`  ✓ ${events.length} events for the admin`);
}

async function main() {
  console.log("Seeding…");
  const admin = await seedAdmin();
  await seedEvents(admin.id);

  console.log(`\nSign in (dev only): ${ADMIN.username} / ${ADMIN.email}  →  ${ADMIN.password}`);
}

main()
  .catch((error) => {
    console.error("Seed failed:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
