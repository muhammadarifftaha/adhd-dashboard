/**
 * Which push-service endpoints this server is willing to POST to.
 *
 * SECURITY: a subscription's endpoint is a URL chosen by the client, and the
 * server later makes an authenticated request to it. Without a check, any user
 * could register `http://169.254.169.254/…` or an internal service and have the
 * server call it (SSRF). So only https endpoints on known push services are
 * accepted, on the default port, with no embedded credentials.
 *
 * Self-hosted push gateways (e.g. a UnifiedPush server) can be allowed by listing
 * their host in PUSH_ALLOWED_HOSTS (comma-separated; a host matches itself and
 * its subdomains).
 */

// Host suffixes of the push services the major browsers use. A suffix matches the
// host itself and any subdomain of it (on a dot boundary).
const BUILT_IN_HOSTS = [
  "fcm.googleapis.com", // Chrome, Edge, Brave, Opera, Android
  "push.services.mozilla.com", // Firefox (updates.push.services.mozilla.com)
  "push.apple.com", // Safari (web.push.apple.com)
  "notify.windows.com", // Windows Notification Service (legacy Edge)
];

function extraHosts(): string[] {
  return (process.env.PUSH_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

const matchesHost = (hostname: string, suffix: string) =>
  hostname === suffix || hostname.endsWith(`.${suffix}`);

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }

  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;

  const hostname = url.hostname.toLowerCase();
  if (BUILT_IN_HOSTS.some((suffix) => matchesHost(hostname, suffix))) {
    // Built-in services are only ever reached on the default HTTPS port.
    return url.port === "";
  }
  // An operator-approved gateway: they chose the host, so allow their port too.
  return extraHosts().some((suffix) => matchesHost(hostname, suffix));
}
