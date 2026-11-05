import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getPushConfig,
  removePushSubscription,
  savePushSubscription,
} from "@/components/push/actions";
import { generateVapidKeys, b64url } from "@/lib/push/crypto";
import { scanDueReminders } from "@/lib/reminders/scan";
import { MAX_PUSH_SUBSCRIPTIONS_PER_USER } from "@/lib/schema/push";

import { prisma } from "../helpers/db";
import { signedInUser } from "../helpers/factories";
import { setCookieHeader } from "../helpers/next-mock-store";
import { decryptPush, makeSubscription } from "../helpers/web-push-receiver";

const vapidKeys = generateVapidKeys();
const useVapidEnv = () => {
  vi.stubEnv("VAPID_PUBLIC_KEY", vapidKeys.publicKey);
  vi.stubEnv("VAPID_PRIVATE_KEY", vapidKeys.privateKey);
  vi.stubEnv("VAPID_SUBJECT", "mailto:admin@example.com");
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const cookies = new Map<string, string>();

async function signInAs(username: string) {
  const jar = await signedInUser({ email: `${username}@example.com`, username });
  cookies.set(username, jar.cookie());
  setCookieHeader(jar.cookie());
  return prisma.user.findUniqueOrThrow({ where: { email: `${username}@example.com` } });
}
const switchTo = (username: string) => setCookieHeader(cookies.get(username) ?? "");

const FCM = "https://fcm.googleapis.com/fcm/send";
const subscriptionInput = (id: string, keys = makeSubscription().keys) => ({
  endpoint: `${FCM}/${id}`,
  keys,
});

describe("getPushConfig", () => {
  it("is disabled when push isn't set up", async () => {
    await signInAs("ivy");
    vi.stubEnv("VAPID_PUBLIC_KEY", "");
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    vi.stubEnv("VAPID_SUBJECT", "");
    expect(await getPushConfig()).toEqual({ enabled: false, publicKey: null });
  });

  it("is enabled, with the public key only, when push is set up", async () => {
    await signInAs("ivy");
    useVapidEnv();
    const config = await getPushConfig();
    expect(config).toEqual({ enabled: true, publicKey: vapidKeys.publicKey });
    expect(JSON.stringify(config)).not.toContain(vapidKeys.privateKey); // never leaks the secret
  });

  it("is disabled, not an error, on a half-configured server", async () => {
    await signInAs("ivy");
    vi.stubEnv("VAPID_PUBLIC_KEY", vapidKeys.publicKey);
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    vi.stubEnv("VAPID_SUBJECT", "");
    expect(await getPushConfig()).toEqual({ enabled: false, publicKey: null });
  });

  it("is disabled without a session", async () => {
    useVapidEnv();
    setCookieHeader("");
    expect(await getPushConfig()).toEqual({ enabled: false, publicKey: null });
  });
});

describe("savePushSubscription", () => {
  it("refuses without a session", async () => {
    useVapidEnv();
    setCookieHeader("");
    expect(await savePushSubscription(subscriptionInput("a"))).toEqual({
      error: "You must be signed in.",
    });
  });

  it("refuses when push isn't set up on the server", async () => {
    await signInAs("ivy");
    vi.stubEnv("VAPID_PUBLIC_KEY", "");
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    vi.stubEnv("VAPID_SUBJECT", "");
    expect(await savePushSubscription(subscriptionInput("a"))).toEqual({
      error: "Push notifications aren't set up on this server.",
    });
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("stores a valid subscription for the signed-in user", async () => {
    useVapidEnv();
    const user = await signInAs("ivy");
    const input = subscriptionInput("device-1");

    expect(await savePushSubscription(input)).toBeUndefined();

    const rows = await prisma.pushSubscription.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: user.id,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
    });
  });

  it.each([
    ["no keys", { endpoint: `${FCM}/a` }],
    ["no endpoint", { keys: makeSubscription().keys }],
    ["an empty object", {}],
    ["null", null],
    ["a string", "subscribe me"],
    ["an oversized endpoint", { endpoint: `${FCM}/${"a".repeat(3000)}`, keys: makeSubscription().keys }],
  ])("rejects a malformed request: %s", async (_label, input) => {
    useVapidEnv();
    await signInAs("ivy");
    expect(await savePushSubscription(input)).toEqual({ error: "Invalid push subscription." });
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it.each([
    ["plain http", "http://fcm.googleapis.com/fcm/send/a"],
    ["an internal address (SSRF)", "https://169.254.169.254/latest/meta-data"],
    ["localhost", "https://localhost:3000/api"],
    ["an unrelated host", "https://example.com/push"],
    ["a lookalike host", "https://fcm.googleapis.com.evil.com/push"],
  ])("rejects an unsupported push service: %s", async (_label, endpoint) => {
    useVapidEnv();
    await signInAs("ivy");
    expect(await savePushSubscription({ endpoint, keys: makeSubscription().keys })).toEqual({
      error: "That push service isn't supported.",
    });
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("accepts a self-hosted gateway only once the operator has allowed its host", async () => {
    useVapidEnv();
    await signInAs("ivy");
    const input = { endpoint: "https://push.example.org/up/abc", keys: makeSubscription().keys };

    expect(await savePushSubscription(input)).toEqual({ error: "That push service isn't supported." });
    vi.stubEnv("PUSH_ALLOWED_HOSTS", "push.example.org");
    expect(await savePushSubscription(input)).toBeUndefined();
  });

  it("rejects keys that are malformed or not a point on the curve", async () => {
    useVapidEnv();
    await signInAs("ivy");
    const good = makeSubscription().keys;
    const offCurve = Buffer.alloc(65, 1);
    offCurve[0] = 0x04;

    for (const keys of [
      { ...good, auth: b64url.encode(Buffer.alloc(15)) }, // wrong auth length
      { ...good, p256dh: b64url.encode(Buffer.alloc(33, 2)) }, // wrong public key length
      { ...good, p256dh: b64url.encode(offCurve) }, // right shape, not on P-256
    ]) {
      expect(await savePushSubscription({ endpoint: `${FCM}/bad`, keys })).toEqual({
        error: "Invalid push subscription.",
      });
    }
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("re-saving the same endpoint updates its keys instead of adding a duplicate", async () => {
    useVapidEnv();
    await signInAs("ivy");
    const first = subscriptionInput("same-device");
    const second = subscriptionInput("same-device"); // same endpoint, rotated keys

    await savePushSubscription(first);
    await savePushSubscription(second);

    const rows = await prisma.pushSubscription.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].p256dh).toBe(second.keys.p256dh);
    expect(rows[0].auth).toBe(second.keys.auth);
  });

  it("caps the number of devices per user, but still lets an existing one refresh", async () => {
    useVapidEnv();
    const user = await signInAs("ivy");
    for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS_PER_USER; i++) {
      expect(await savePushSubscription(subscriptionInput(`d${i}`))).toBeUndefined();
    }

    expect(await savePushSubscription(subscriptionInput("one-too-many"))).toEqual({
      error: `You can enable push on at most ${MAX_PUSH_SUBSCRIPTIONS_PER_USER} devices.`,
    });
    // An already-registered device can still refresh its keys at the cap.
    expect(await savePushSubscription(subscriptionInput("d0"))).toBeUndefined();
    expect(await prisma.pushSubscription.count({ where: { userId: user.id } })).toBe(
      MAX_PUSH_SUBSCRIPTIONS_PER_USER,
    );
  });

  it("cannot be pushed past the cap by parallel requests", async () => {
    useVapidEnv();
    const user = await signInAs("ivy");

    await Promise.all(
      Array.from({ length: 40 }, (_, i) => savePushSubscription(subscriptionInput(`race-${i}`))),
    );

    expect(await prisma.pushSubscription.count({ where: { userId: user.id } })).toBe(
      MAX_PUSH_SUBSCRIPTIONS_PER_USER,
    );
  });

  it("moves a browser's subscription to whoever is signed in on it now", async () => {
    useVapidEnv();
    const ivy = await signInAs("ivy");
    const max = await signInAs("max"); // now acting as max, in the same browser
    const keys = makeSubscription().keys;

    switchTo("ivy");
    await savePushSubscription({ endpoint: `${FCM}/shared-browser`, keys });
    switchTo("max");
    await savePushSubscription({ endpoint: `${FCM}/shared-browser`, keys });

    expect(await prisma.pushSubscription.count({ where: { userId: ivy.id } })).toBe(0);
    expect(await prisma.pushSubscription.count({ where: { userId: max.id } })).toBe(1);
  });
});

describe("savePushSubscription: takeover protection", () => {
  const REFUSED = { error: "Could not enable push notifications. Please try again." };

  async function ivyOwnsAnEndpoint() {
    const ivy = await signInAs("ivy");
    await signInAs("max");
    const ivysKeys = makeSubscription().keys;
    switchTo("ivy");
    await savePushSubscription({ endpoint: `${FCM}/ivys-phone`, keys: ivysKeys });
    const intact = async () =>
      expect(
        await prisma.pushSubscription.findUniqueOrThrow({ where: { endpoint: `${FCM}/ivys-phone` } }),
      ).toMatchObject({ userId: ivy.id, p256dh: ivysKeys.p256dh, auth: ivysKeys.auth });
    switchTo("max");
    return { ivysKeys, intact };
  }

  it("refuses to give an endpoint to another account that doesn't hold its keys", async () => {
    useVapidEnv();
    const { intact } = await ivyOwnsAnEndpoint();

    // Max knows the endpoint (say it leaked) but not the keys, so submits his own.
    const result = await savePushSubscription({
      endpoint: `${FCM}/ivys-phone`,
      keys: makeSubscription().keys,
    });

    expect(result).toEqual(REFUSED);
    await intact(); // still Ivy's, with Ivy's keys: her device keeps getting pushes
  });

  it.each([
    ["only the public key matches", "p256dh"],
    ["only the auth secret matches", "auth"],
  ] as const)("refuses when %s", async (_label, matching) => {
    useVapidEnv();
    const { ivysKeys, intact } = await ivyOwnsAnEndpoint();
    const other = makeSubscription().keys;

    const result = await savePushSubscription({
      endpoint: `${FCM}/ivys-phone`,
      keys: { ...other, [matching]: ivysKeys[matching] },
    });

    expect(result).toEqual(REFUSED);
    await intact();
  });

  it("still hands the endpoint over when the browser itself resends the identical keys", async () => {
    useVapidEnv();
    const { ivysKeys } = await ivyOwnsAnEndpoint(); // now acting as max, in "ivy's" browser

    expect(await savePushSubscription({ endpoint: `${FCM}/ivys-phone`, keys: ivysKeys })).toBeUndefined();

    const max = await prisma.user.findUniqueOrThrow({ where: { email: "max@example.com" } });
    expect(
      (await prisma.pushSubscription.findUniqueOrThrow({ where: { endpoint: `${FCM}/ivys-phone` } })).userId,
    ).toBe(max.id);
  });

  it("the owner can still rotate their own keys", async () => {
    useVapidEnv();
    await ivyOwnsAnEndpoint();
    switchTo("ivy");
    const rotated = makeSubscription().keys;

    expect(await savePushSubscription({ endpoint: `${FCM}/ivys-phone`, keys: rotated })).toBeUndefined();
    expect(
      (await prisma.pushSubscription.findUniqueOrThrow({ where: { endpoint: `${FCM}/ivys-phone` } })).p256dh,
    ).toBe(rotated.p256dh);
  });
});

describe("removePushSubscription", () => {
  it("removes the caller's own subscription", async () => {
    useVapidEnv();
    await signInAs("ivy");
    const input = subscriptionInput("mine");
    await savePushSubscription(input);

    expect(await removePushSubscription(input.endpoint)).toBeUndefined();
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("cannot remove someone else's subscription", async () => {
    useVapidEnv();
    await signInAs("ivy");
    const input = subscriptionInput("ivys");
    await savePushSubscription(input);

    await signInAs("max");
    await removePushSubscription(input.endpoint);

    expect(await prisma.pushSubscription.count()).toBe(1);
  });

  it("is a harmless no-op for an endpoint that isn't registered", async () => {
    await signInAs("ivy");
    expect(await removePushSubscription(`${FCM}/never-registered`)).toBeUndefined();
  });

  it("refuses without a session", async () => {
    setCookieHeader("");
    expect(await removePushSubscription(`${FCM}/x`)).toEqual({ error: "You must be signed in." });
  });
});

describe("the reminder scan pushes the notifications it creates", () => {
  const dueReminder = (userId: string) =>
    prisma.reminder.create({
      data: {
        userId,
        title: "Call the dentist",
        body: "Ask about Tuesday",
        remindAt: new Date(Date.now() - 60_000),
      },
    });

  async function subscribedUser() {
    const user = await signInAs("ivy");
    const device = makeSubscription();
    await prisma.pushSubscription.create({
      data: { userId: user.id, endpoint: `${FCM}/ivy-phone`, ...device.keys },
    });
    return { user, device };
  }

  it("sends the notification, with its real id, to the user's subscribed devices", async () => {
    useVapidEnv();
    const { user, device } = await subscribedUser();
    await dueReminder(user.id);
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await scanDueReminders();

    expect(result).toMatchObject({ sent: 1, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: Uint8Array }];
    expect(url).toBe(`${FCM}/ivy-phone`);

    const notification = await prisma.notification.findFirstOrThrow({ where: { userId: user.id } });
    const payload = JSON.parse(
      decryptPush(Buffer.from(init.body), { uaPrivate: device.uaPrivate, ...device.keys }).toString(),
    );
    expect(payload).toEqual({
      id: notification.id, // the tag that merges this with the in-tab notification
      title: "Call the dentist",
      body: "Ask about Tuesday",
      url: "/?notifications=1",
    });
  });

  it("a failing push service never fails the reminder or loses the in-app notification", async () => {
    useVapidEnv();
    const { user } = await subscribedUser();
    const reminder = await dueReminder(user.id);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("push service unreachable"); }));

    const result = await scanDueReminders();

    expect(result).toEqual({ claimed: 1, sent: 1, retried: 0, failed: 0 });
    expect((await prisma.reminder.findUniqueOrThrow({ where: { id: reminder.id } })).status).toBe("SENT");
    expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(1);
    expect(await prisma.pushSubscription.count()).toBe(1); // a temporary failure keeps the device
  });

  it("removes a subscription the push service says is gone", async () => {
    useVapidEnv();
    const { user } = await subscribedUser();
    await dueReminder(user.id);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 410 })));

    await scanDueReminders();

    expect(await prisma.pushSubscription.count()).toBe(0);
    expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(1);
  });

  it("makes no push request when the user has no subscriptions", async () => {
    useVapidEnv();
    const user = await signInAs("ivy");
    await dueReminder(user.id);
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    await scanDueReminders();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("makes no push request when push isn't configured, even if a subscription row exists", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "");
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    vi.stubEnv("VAPID_SUBJECT", "");
    const { user } = await subscribedUser();
    await dueReminder(user.id);
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await scanDueReminders();

    expect(result).toMatchObject({ sent: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
