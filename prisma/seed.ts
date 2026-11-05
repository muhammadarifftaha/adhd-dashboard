/**
 * Dev seed: creates a ready-to-use admin and a regular user (both email-verified,
 * so they can sign in immediately) plus a few calendar events for today.
 *
 * Idempotent — users are upserted by email and events by their fixed `uid`, so
 * it is safe to re-run. Re-running also resets the seeded users' passwords to
 * the configured values.
 *
 *   pnpm db:up        # ensure Postgres is running
 *   pnpm db:seed
 *
 * Credentials are dev-only defaults, overridable via env:
 *   SEED_ADMIN_PASSWORD / SEED_USER_PASSWORD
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

if (process.env.NODE_ENV === "production") {
  throw new Error("Refusing to seed dev credentials with NODE_ENV=production.");
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set. Configure .env before running.");
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const SEED_USERS = [
  {
    role: "admin",
    name: "Admin User",
    username: "admin",
    email: "admin@example.com",
    password: process.env.SEED_ADMIN_PASSWORD ?? "Admin123!",
  },
  {
    role: "user",
    name: "Demo User",
    username: "demo",
    email: "demo@example.com",
    password: process.env.SEED_USER_PASSWORD ?? "Demo1234!",
  },
] as const;

/** Today at the given local time, shifted by `dayOffset` days. */
function at(hour: number, minute = 0, dayOffset = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, minute, 0, 0);
  return d;
}

async function seedUser(seed: (typeof SEED_USERS)[number]) {
  const { password, ...profile } = seed;
  const data = {
    name: profile.name,
    email: profile.email,
    username: profile.username,
    displayUsername: profile.username,
    userInitials: generateInitials(profile.name, profile.username),
    role: profile.role,
    emailVerified: true,
  };

  const user = await prisma.user.upsert({
    where: { email: profile.email },
    update: data,
    create: { id: randomUUID(), ...data },
  });

  // Email/password credential lives on the `account` row (providerId "credential").
  const hash = await hashPassword(password);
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

  console.log(`  ✓ ${profile.role.padEnd(5)} ${profile.email}  (username: ${profile.username})`);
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
  console.log(`  ✓ ${events.length} events for the demo user`);
}

async function main() {
  console.log("Seeding…");
  const [, demo] = await Promise.all(SEED_USERS.map(seedUser));
  await seedEvents(demo.id);

  console.log("\nSign in with (dev only):");
  for (const u of SEED_USERS) {
    console.log(`  ${u.username} / ${u.email}  →  ${u.password}`);
  }
}

main()
  .catch((error) => {
    console.error("Seed failed:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
