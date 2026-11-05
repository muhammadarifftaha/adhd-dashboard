import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import manifest from "@/app/manifest";
import { config as proxyConfig } from "@/proxy";

const root = process.cwd();

/** Real pixel size and colour type from a PNG's IHDR header (so the file is verified, not just named). */
function readPng(file: string) {
  const bytes = readFileSync(file);
  const signature = bytes.subarray(0, 8).toString("hex");
  return {
    isPng: signature === "89504e470d0a1a0a",
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    // 2 = RGB (no transparency), 6 = RGBA
    colorType: bytes[25],
  };
}

describe("web app manifest", () => {
  const m = manifest();

  it("describes an installable standalone app (what iOS needs for Home Screen + web push)", () => {
    expect(m.name).toBe("ADHD Dashboard");
    expect(m.short_name).toBeTruthy();
    expect(m.short_name!.length).toBeLessThanOrEqual(12); // iOS truncates longer labels
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/");
    expect(m.scope).toBe("/");
    expect(m.id).toBe("/");
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("declares the icon set installability needs: 192 + 512 'any' and a 512 maskable", () => {
    const icons = m.icons ?? [];
    const has = (sizes: string, purpose: string) =>
      icons.some((i) => i.sizes === sizes && i.purpose === purpose);
    expect(has("192x192", "any")).toBe(true);
    expect(has("512x512", "any")).toBe(true);
    expect(has("512x512", "maskable")).toBe(true);
  });

  it("every declared icon is a real PNG file with exactly the pixel size it claims", () => {
    for (const icon of m.icons ?? []) {
      const file = path.join(root, "public", icon.src);
      expect(existsSync(file), `${icon.src} exists`).toBe(true);

      const png = readPng(file);
      const [w, h] = icon.sizes!.split("x").map(Number);
      expect(png.isPng, `${icon.src} is a PNG`).toBe(true);
      expect([png.width, png.height], `${icon.src} size`).toEqual([w, h]);
      expect(icon.type).toBe("image/png");
    }
  });

  it("the maskable icon is full-bleed (no transparency), so the OS can crop it safely", () => {
    const maskable = m.icons!.find((i) => i.purpose === "maskable")!;
    expect(readPng(path.join(root, "public", maskable.src)).colorType).toBe(2);
  });

  it("the 'any' icons keep their transparent rounded corners", () => {
    for (const icon of m.icons!.filter((i) => i.purpose === "any")) {
      expect(readPng(path.join(root, "public", icon.src)).colorType, icon.src).toBe(6);
    }
  });
});

describe("iOS Home Screen icon", () => {
  const file = path.join(root, "src/app/apple-icon.png");

  it("is a 180x180 PNG (Next turns src/app/apple-icon.png into the apple-touch-icon link)", () => {
    expect(existsSync(file)).toBe(true);
    const png = readPng(file);
    expect(png.isPng).toBe(true);
    expect([png.width, png.height]).toEqual([180, 180]);
  });

  it("has no transparency: iOS would paint transparent pixels black", () => {
    expect(readPng(file).colorType).toBe(2);
  });
});

describe("auth proxy matcher", () => {
  // The proxy gates everything its matcher matches. Browsers fetch the service
  // worker and the manifest WITHOUT cookies, and refuse a service worker behind a
  // redirect, so these must be outside the gate while real pages stay inside it.
  const [pattern] = proxyConfig.matcher;
  const gated = (pathname: string) => new RegExp(`^${pattern}$`).test(pathname);

  it.each(["/sw.js", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png", "/apple-icon.png", "/favicon.ico", "/_next/static/chunks/app.js", "/api/auth/get-session"])(
    "does not gate %s",
    (pathname) => {
      expect(gated(pathname)).toBe(false);
    },
  );

  it.each(["/", "/account", "/admin", "/setup", "/auth/sign-in", "/swx.js", "/manifest.webmanifest.html", "/sw.json"])(
    "still gates %s",
    (pathname) => {
      expect(gated(pathname)).toBe(true);
    },
  );
});
