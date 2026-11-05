import { mkdtemp, rm, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Exercises the filesystem driver (S3_ENDPOINT unset) against a throwaway dir.
let dir: string;
let storage: typeof import("@/lib/storage");

const read = async (key: string) => {
  const object = await storage.getObject(key);
  return {
    text: await new Response(object.body).text(),
    contentType: object.contentType,
  };
};

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "adhd-storage-"));
});

beforeEach(async () => {
  vi.stubEnv("S3_ENDPOINT", "");
  vi.stubEnv("STORAGE_DIR", dir);
  // The driver is cached on globalThis; drop it so each test rebuilds from env.
  delete (globalThis as { storageDriver?: unknown }).storageDriver;
  storage = await import("@/lib/storage");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe("filesystem storage driver", () => {
  it("round-trips bytes and content type", async () => {
    await storage.putObject("avatars/u1/a.png", Buffer.from("hello"), "image/png");
    expect(await read("avatars/u1/a.png")).toEqual({
      text: "hello",
      contentType: "image/png",
    });
  });

  it("overwrites an existing key", async () => {
    await storage.putObject("avatars/u2/a.png", Buffer.from("one"), "image/png");
    await storage.putObject("avatars/u2/a.png", Buffer.from("two"), "image/webp");
    expect(await read("avatars/u2/a.png")).toEqual({
      text: "two",
      contentType: "image/webp",
    });
  });

  it("throws NoSuchKey for a missing object", async () => {
    await expect(storage.getObject("avatars/nope/x.png")).rejects.toMatchObject({
      name: "NoSuchKey",
    });
  });

  it("deletes the object, and deleting a missing key is a no-op", async () => {
    await storage.putObject("avatars/u3/a.png", Buffer.from("x"), "image/png");
    await storage.deleteObject("avatars/u3/a.png");
    await expect(storage.getObject("avatars/u3/a.png")).rejects.toMatchObject({
      name: "NoSuchKey",
    });
    await expect(storage.deleteObject("avatars/u3/a.png")).resolves.toBeUndefined();
  });

  it.each([
    "../escape.txt",
    "avatars/../../escape.txt",
    "/etc/passwd",
    "avatars//double.png",
    "avatars/./x.png",
    "avatars\\win.png",
    "nul\0byte",
    "",
  ])("rejects unsafe key %j", async (key) => {
    await expect(storage.getObject(key)).rejects.toMatchObject({ name: "NoSuchKey" });
    await expect(
      storage.putObject(key, Buffer.from("x"), "text/plain"),
    ).rejects.toMatchObject({ name: "NoSuchKey" });
    // Nothing may be written outside the storage root.
    expect(await readdir(path.dirname(dir))).not.toContain("escape.txt");
  });
});
