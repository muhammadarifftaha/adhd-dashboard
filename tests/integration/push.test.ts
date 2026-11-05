import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { generateVapidKeys, type VapidConfig } from "@/lib/push/crypto";
import { getVapidConfig, isPushConfigured } from "@/lib/push/config";
import { isAllowedPushEndpoint } from "@/lib/push/endpoints";
import { pushNotificationToUser } from "@/lib/push/notify";
import { sendWebPush } from "@/lib/push/send";

import { prisma } from "../helpers/db";
import { signedInUser } from "../helpers/factories";
import { decryptPush, makeSubscription } from "../helpers/web-push-receiver";

const vapidKeys = generateVapidKeys();
const SUBJECT = "mailto:admin@example.com";
const vapid: VapidConfig = { subject: SUBJECT, ...vapidKeys };

const useVapidEnv = () => {
  vi.stubEnv("VAPID_PUBLIC_KEY", vapidKeys.publicKey);
  vi.stubEnv("VAPID_PRIVATE_KEY", vapidKeys.privateKey);
  vi.stubEnv("VAPID_SUBJECT", SUBJECT);
};

afterEach(() => vi.unstubAllEnvs());

describe("isAllowedPushEndpoint (SSRF guard)", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc123",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/QGxx",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
    "https://FCM.GoogleAPIs.com/fcm/send/abc", // host names are case-insensitive
  ])("allows the real push service %s", (endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(true);
  });

  it.each([
    ["plain http", "http://fcm.googleapis.com/fcm/send/abc"],
    ["an internal IP", "https://169.254.169.254/latest/meta-data"],
    ["localhost", "https://localhost/push"],
    ["a loopback IP", "https://127.0.0.1/push"],
    ["a private IP", "https://10.0.0.5/push"],
    ["an unrelated host", "https://example.com/push"],
    ["a lookalike suffix", "https://fcm.googleapis.com.evil.com/push"],
    ["a lookalike prefix", "https://evilfcm.googleapis.com/push"],
    ["the bare parent domain", "https://googleapis.com/push"],
    ["embedded credentials", "https://user:pass@fcm.googleapis.com/push"],
    ["a non-default port", "https://fcm.googleapis.com:8443/push"],
    ["a non-URL", "not a url"],
    ["an empty string", ""],
    ["a javascript: URL", "javascript:alert(1)"],
  ])("rejects %s", (_label, endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(false);
  });

  describe("operator allowlist (PUSH_ALLOWED_HOSTS)", () => {
    it("is empty by default: self-hosted gateways are not allowed", () => {
      expect(isAllowedPushEndpoint("https://push.example.org/up/abc")).toBe(false);
    });

    it("allows a listed host and its subdomains, on any port, but still only over https", () => {
      vi.stubEnv("PUSH_ALLOWED_HOSTS", " Push.Example.org , other.test ");
      expect(isAllowedPushEndpoint("https://push.example.org/up/abc")).toBe(true);
      expect(isAllowedPushEndpoint("https://eu.push.example.org:8443/up/abc")).toBe(true);
      expect(isAllowedPushEndpoint("https://other.test/x")).toBe(true);
      expect(isAllowedPushEndpoint("http://push.example.org/up/abc")).toBe(false);
      expect(isAllowedPushEndpoint("https://push.example.org.evil.com/x")).toBe(false);
      expect(isAllowedPushEndpoint("https://example.org/x")).toBe(false);
    });
  });
});

describe("getVapidConfig", () => {
  it("is off (null) when none of the variables are set", () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "");
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    vi.stubEnv("VAPID_SUBJECT", "");
    expect(getVapidConfig()).toBeNull();
    expect(isPushConfigured()).toBe(false);
  });

  it("returns the config when fully set", () => {
    useVapidEnv();
    expect(getVapidConfig()).toEqual(vapid);
    expect(isPushConfigured()).toBe(true);
  });

  it("fails loudly, naming what's missing, when only some variables are set", () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", vapidKeys.publicKey);
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    vi.stubEnv("VAPID_SUBJECT", "");
    expect(() => getVapidConfig()).toThrow(/VAPID_PRIVATE_KEY, VAPID_SUBJECT/);
  });

  it("rejects a subject that is not a mailto: address or https URL", () => {
    useVapidEnv();
    vi.stubEnv("VAPID_SUBJECT", "admin@example.com");
    expect(() => getVapidConfig()).toThrow(/VAPID_SUBJECT/);
  });

  it("rejects keys of the wrong size", () => {
    useVapidEnv();
    vi.stubEnv("VAPID_PRIVATE_KEY", "c2hvcnQ");
    expect(() => getVapidConfig()).toThrow(/VAPID_PRIVATE_KEY/);
    useVapidEnv();
    vi.stubEnv("VAPID_PUBLIC_KEY", "c2hvcnQ");
    expect(() => getVapidConfig()).toThrow(/VAPID_PUBLIC_KEY/);
  });
});

describe("sendWebPush against a real local HTTP server", () => {
  type Captured = { headers: IncomingHttpHeaders; body: Buffer; url: string };
  let server: Server | undefined;

  /** A stand-in push service: records the request and replies with `respond`. */
  async function pushService(
    respond: (res: import("node:http").ServerResponse) => void,
  ): Promise<{ endpoint: string; requests: Captured[] }> {
    const requests: Captured[] = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        requests.push({ headers: req.headers, body: Buffer.concat(chunks), url: req.url ?? "" });
        respond(res);
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return { endpoint: `http://127.0.0.1:${port}/push/abc123`, requests };
  }

  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  it("POSTs an encrypted, VAPID-authenticated message that the receiver can decrypt", async () => {
    const { endpoint, requests } = await pushService((res) => res.writeHead(201).end());
    const sub = makeSubscription();
    const message = JSON.stringify({ id: "n1", title: "Call the dentist", body: "Ask about Tuesday" });

    const result = await sendWebPush({ endpoint, ...sub.keys }, message, vapid);

    expect(result).toEqual({ status: 201, ok: true, gone: false });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request.url).toBe("/push/abc123");
    expect(request.headers["content-encoding"]).toBe("aes128gcm");
    expect(request.headers["content-type"]).toBe("application/octet-stream");
    expect(request.headers.ttl).toBe("86400");
    expect(request.headers.urgency).toBe("high");
    expect(request.headers.authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    expect(request.headers.authorization).toContain(`k=${vapid.publicKey}`);

    // The service sees only ciphertext; the receiver recovers the message.
    expect(request.body.toString()).not.toContain("Call the dentist");
    expect(decryptPush(request.body, { uaPrivate: sub.uaPrivate, ...sub.keys }).toString()).toBe(message);
  });

  it("honours a custom ttl and urgency", async () => {
    const { endpoint, requests } = await pushService((res) => res.writeHead(201).end());
    await sendWebPush({ endpoint, ...makeSubscription().keys }, "{}", vapid, {
      ttl: 60,
      urgency: "low",
    });
    expect(requests[0].headers.ttl).toBe("60");
    expect(requests[0].headers.urgency).toBe("low");
  });

  it.each([
    [404, { ok: false, gone: true }],
    [410, { ok: false, gone: true }],
    [429, { ok: false, gone: false }],
    [500, { ok: false, gone: false }],
    [403, { ok: false, gone: false }],
  ])("reports status %i as %j", async (status, expected) => {
    const { endpoint } = await pushService((res) => res.writeHead(status).end());
    const result = await sendWebPush({ endpoint, ...makeSubscription().keys }, "{}", vapid);
    expect(result).toEqual({ status, ...expected });
  });

  it("never follows a redirect (an allowed host can't bounce us to another one)", async () => {
    const { endpoint, requests } = await pushService((res) =>
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data" }).end(),
    );
    await expect(
      sendWebPush({ endpoint, ...makeSubscription().keys }, "{}", vapid),
    ).rejects.toThrow();
    expect(requests).toHaveLength(1); // only the original request was made
  });

  it("gives up on a push service that never answers", async () => {
    const { endpoint } = await pushService(() => {
      /* never respond */
    });
    await expect(
      sendWebPush({ endpoint, ...makeSubscription().keys }, "{}", vapid, { timeoutMs: 150 }),
    ).rejects.toThrow();
  });

  it("rejects, without sending anything, when the subscription keys are invalid", async () => {
    const { endpoint, requests } = await pushService((res) => res.writeHead(201).end());
    await expect(
      sendWebPush({ endpoint, p256dh: "AAAA", auth: "AAAA" }, "{}", vapid),
    ).rejects.toThrow(/Invalid push subscription key/);
    expect(requests).toHaveLength(0);
  });
});

describe("pushNotificationToUser", () => {
  const FCM = "https://fcm.googleapis.com/fcm/send";
  const note = { id: "notif_1", title: "Call the dentist", body: "Ask about Tuesday" };
  const created = (status: number) => new Response(null, { status });

  async function userWithSubscriptions(count: number, username = "ivy") {
    await signedInUser({ email: `${username}@example.com`, username });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: `${username}@example.com` } });
    const subs = [];
    for (let i = 0; i < count; i++) {
      const keys = makeSubscription();
      const row = await prisma.pushSubscription.create({
        data: { userId: user.id, endpoint: `${FCM}/${username}-${i}`, ...keys.keys },
      });
      subs.push({ row, keys });
    }
    return { user, subs };
  }

  it("pushes to every one of the user's devices, each encrypted to its own keys", async () => {
    useVapidEnv();
    const { user, subs } = await userWithSubscriptions(2);
    const fetchImpl = vi.fn(async () => created(201));

    const result = await pushNotificationToUser(user.id, note, { fetchImpl });

    expect(result).toEqual({ sent: 2, pruned: 0, failed: 0 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const { row, keys } of subs) {
      const calls = fetchImpl.mock.calls as unknown as [string, { body: Uint8Array }][];
      const call = calls.find(([url]) => url === row.endpoint)!;
      const body = Buffer.from(call[1].body);
      const payload = JSON.parse(
        decryptPush(body, { uaPrivate: keys.uaPrivate, ...keys.keys }).toString(),
      );
      // The service worker's contract: id (also the tag), title, body, and where a click goes.
      expect(payload).toEqual({
        id: "notif_1",
        title: "Call the dentist",
        body: "Ask about Tuesday",
        url: "/?notifications=1",
      });
    }
    // Delivery bookkeeping.
    const rows = await prisma.pushSubscription.findMany({ where: { userId: user.id } });
    expect(rows.every((r) => r.lastSuccessAt !== null)).toBe(true);
  });

  it("deletes a subscription the push service reports gone (404/410), and only that one", async () => {
    useVapidEnv();
    const { user, subs } = await userWithSubscriptions(3);
    const statusFor: Record<string, number> = {
      [subs[0].row.endpoint]: 410,
      [subs[1].row.endpoint]: 404,
      [subs[2].row.endpoint]: 201,
    };
    const fetchImpl = vi.fn(async (url: string) => created(statusFor[url]));

    const result = await pushNotificationToUser(user.id, note, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({ sent: 1, pruned: 2, failed: 0 });
    const left = await prisma.pushSubscription.findMany({ where: { userId: user.id } });
    expect(left.map((r) => r.id)).toEqual([subs[2].row.id]);
  });

  it("keeps the subscription when the failure is temporary (5xx, rejection, network error)", async () => {
    useVapidEnv();
    const { user, subs } = await userWithSubscriptions(3);
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === subs[0].row.endpoint) return created(503);
      if (url === subs[1].row.endpoint) return created(403);
      throw new Error("ECONNRESET");
    });

    const result = await pushNotificationToUser(user.id, note, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({ sent: 0, pruned: 0, failed: 3 });
    expect(await prisma.pushSubscription.count({ where: { userId: user.id } })).toBe(3);
  });

  it("one failing device doesn't stop delivery to the others", async () => {
    useVapidEnv();
    const { user, subs } = await userWithSubscriptions(2);
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === subs[0].row.endpoint) throw new Error("boom");
      return created(201);
    });

    const result = await pushNotificationToUser(user.id, note, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toEqual({ sent: 1, pruned: 0, failed: 1 });
  });

  it("never sends to an endpoint that is no longer allowed, and removes it", async () => {
    useVapidEnv();
    const { user } = await userWithSubscriptions(0);
    await prisma.pushSubscription.create({
      data: { userId: user.id, endpoint: "https://169.254.169.254/steal", ...makeSubscription().keys },
    });
    const fetchImpl = vi.fn(async () => created(201));

    const result = await pushNotificationToUser(user.id, note, { fetchImpl });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result).toEqual({ sent: 0, pruned: 1, failed: 0 });
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("only touches the target user's subscriptions", async () => {
    useVapidEnv();
    const ivy = await userWithSubscriptions(1, "ivy");
    await userWithSubscriptions(2, "max");
    const fetchImpl = vi.fn(async () => created(201));

    await pushNotificationToUser(ivy.user.id, note, { fetchImpl });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((fetchImpl.mock.calls as unknown as [string][])[0][0]).toBe(ivy.subs[0].row.endpoint);
  });

  it("does nothing when push isn't configured", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "");
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    vi.stubEnv("VAPID_SUBJECT", "");
    const { user } = await userWithSubscriptions(1);
    const fetchImpl = vi.fn(async () => created(201));

    expect(await pushNotificationToUser(user.id, note, { fetchImpl })).toEqual({
      sent: 0,
      pruned: 0,
      failed: 0,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not throw on a half-configured server, and sends nothing", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", vapidKeys.publicKey);
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    vi.stubEnv("VAPID_SUBJECT", "");
    const { user } = await userWithSubscriptions(1);
    const fetchImpl = vi.fn(async () => created(201));

    await expect(pushNotificationToUser(user.id, note, { fetchImpl })).resolves.toBeDefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("clips very long text so the payload always fits a push message", async () => {
    useVapidEnv();
    const { user, subs } = await userWithSubscriptions(1);
    const fetchImpl = vi.fn(async () => created(201));

    // 600 four-byte emoji in the body would be 2400 bytes; clipped to 500 chars.
    await pushNotificationToUser(
      user.id,
      { id: "n", title: "T".repeat(500), body: "😀".repeat(600) },
      { fetchImpl },
    );

    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, { body: Uint8Array }];
    const payload = JSON.parse(
      decryptPush(Buffer.from(init.body), { uaPrivate: subs[0].keys.uaPrivate, ...subs[0].keys.keys }).toString(),
    );
    expect(Array.from(payload.title)).toHaveLength(200);
    expect(Array.from(payload.body)).toHaveLength(500);
  });
});
