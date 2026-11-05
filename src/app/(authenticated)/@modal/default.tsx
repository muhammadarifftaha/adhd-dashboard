// The @modal slot has nothing to show unless a modal route is being intercepted.
// Without this fallback, every other page would 404 on a full page load.
export default function Default() {
  return null;
}
