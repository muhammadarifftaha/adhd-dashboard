import { encryptPayload, vapidAuthorization, type RecipientKeys, type VapidConfig } from "./crypto";

export type PushTarget = RecipientKeys & { endpoint: string };

export type PushSendOptions = {
  /** Seconds the push service should hold the message if the device is offline. Default 24h. */
  ttl?: number;
  /** RFC 8030 §5.3. Time-sensitive messages like reminders use "high". */
  urgency?: "very-low" | "low" | "normal" | "high";
  /** Abort the request after this long. Default 10s, so one slow service can't stall a scan. */
  timeoutMs?: number;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
};

export type PushSendResult = {
  /** The push service's HTTP status (201 Created on success). */
  status: number;
  ok: boolean;
  /** 404/410: the subscription no longer exists and should be deleted. */
  gone: boolean;
};

/**
 * Encrypt `payload` for one subscription and deliver it through its push service
 * (RFC 8030). Resolves with the HTTP outcome; rejects on a network error or
 * timeout. Interpreting the status (prune on `gone`, retry on 5xx…) is the caller's job.
 *
 * The caller must already have checked the endpoint with `isAllowedPushEndpoint`.
 * Redirects are never followed, so an allowed host can't bounce us elsewhere.
 */
export async function sendWebPush(
  target: PushTarget,
  payload: string,
  vapid: VapidConfig,
  options: PushSendOptions = {},
): Promise<PushSendResult> {
  const body = encryptPayload(Buffer.from(payload), target);

  const response = await (options.fetchImpl ?? fetch)(target.endpoint, {
    method: "POST",
    headers: {
      Authorization: vapidAuthorization(target.endpoint, vapid),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(options.ttl ?? 24 * 60 * 60),
      Urgency: options.urgency ?? "high",
    },
    body: new Uint8Array(body),
    redirect: "error",
    signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
  });

  // We don't use the response body, but drain it so the connection can be reused.
  await response.arrayBuffer().catch(() => undefined);

  return {
    status: response.status,
    ok: response.status >= 200 && response.status < 300,
    gone: response.status === 404 || response.status === 410,
  };
}
