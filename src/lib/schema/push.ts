/** Devices (browsers) one user can have subscribed to web push at once. */
export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 10;

/**
 * What the client needs to decide whether to offer web push: whether the server
 * is set up for it, and the public VAPID key the browser subscribes against.
 */
export type PushConfig = {
  enabled: boolean;
  publicKey: string | null;
};
