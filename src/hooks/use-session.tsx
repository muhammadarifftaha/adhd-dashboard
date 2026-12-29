import { useSyncExternalStore } from "react";

import { authClient } from "@/lib/auth-client";

const noopSubscribe = () => () => {};

/**
 * The signed-in user's session, for client components.
 *
 * The server can't know it while rendering, so it renders the pending state. The browser
 * may already have it by the time React takes over the page, and rendering it then would
 * not match the server's HTML: React would throw the page away and draw it again, losing
 * anything typed so far. So it stays pending until the page has been taken over.
 */
export function useSession() {
  const session = authClient.useSession();
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  return hydrated ? session : { ...session, data: null, isPending: true };
}
