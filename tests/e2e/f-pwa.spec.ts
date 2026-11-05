import { expect, test } from "@playwright/test";

import { ensureAdmin } from "./helpers";

// Installability, as a real browser sees it, with no session cookie. That is the
// point: browsers fetch the manifest and icons without credentials, so if the
// auth proxy gated them they would silently redirect to the sign-in page.
test.describe("installable app (manifest + icons)", () => {
  test.beforeAll(async ({ baseURL }) => {
    // An admin must exist or every page redirects to first-run setup.
    await ensureAdmin(baseURL!);
  });

  test("serves a valid manifest to signed-out visitors, without redirecting", async ({ request }) => {
    const response = await request.get("/manifest.webmanifest", { maxRedirects: 0 });

    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("json");
    const manifest = await response.json();
    expect(manifest).toMatchObject({
      name: "ADHD Dashboard",
      display: "standalone",
      start_url: "/",
      scope: "/",
    });
    expect(manifest.icons.length).toBeGreaterThanOrEqual(3);
  });

  test("serves every manifest icon as a PNG without a session", async ({ request }) => {
    const manifest = await (await request.get("/manifest.webmanifest")).json();

    for (const icon of manifest.icons as { src: string }[]) {
      const response = await request.get(icon.src, { maxRedirects: 0 });
      expect(response.status(), icon.src).toBe(200);
      expect(response.headers()["content-type"], icon.src).toContain("image/png");
    }
  });

  test("every page advertises the manifest, the iOS icon and the app name", async ({ page, request }) => {
    await page.goto("/auth/sign-in");

    await expect(page).toHaveTitle("ADHD Dashboard"); // no longer the create-next-app placeholder
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", /manifest\.webmanifest/);
    await expect(page.locator('meta[name="theme-color"]').first()).toHaveAttribute("content", /#/);
    await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute("content", "ADHD Dash");
    await expect(page.locator('meta[name$="web-app-capable"]').first()).toHaveAttribute("content", "yes");

    // The apple-touch-icon iOS uses for the Home Screen exists and is reachable signed-out.
    const touchIcon = page.locator('link[rel="apple-touch-icon"]');
    await expect(touchIcon).toHaveAttribute("sizes", "180x180");
    const href = (await touchIcon.getAttribute("href"))!;
    const response = await request.get(href, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("image/png");
  });
});
