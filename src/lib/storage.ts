import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
} from "@aws-sdk/client-s3";

// Two storage drivers behind one tiny interface (put / get / delete), chosen by
// whether S3_ENDPOINT is set:
//  - S3 (MinIO, AWS S3, R2, B2, ...): S3_ENDPOINT + credentials are required.
//  - Filesystem ("lite" mode): S3_ENDPOINT unset -> objects are plain files under
//    STORAGE_DIR (default ./.data/files). No extra container or dependency.
// Callers only ever see putObject / getObject / deleteObject.

export interface StoredObject {
  body: ReadableStream<Uint8Array>;
  contentType: string;
}

/** Thrown when an object does not exist. `name` matches S3's error code so callers can treat both drivers alike. */
class ObjectNotFoundError extends Error {
  override name = "NoSuchKey";
  constructor(key: string) {
    super(`Object not found: ${key}`);
  }
}

interface StorageDriver {
  put(key: string, body: Buffer | Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject>;
  delete(key: string): Promise<void>;
}

// ── Filesystem driver ──────────────────────────────────────────

const DEFAULT_CONTENT_TYPE = "application/octet-stream";

function createFsDriver(): StorageDriver {
  const root = path.resolve(process.env.STORAGE_DIR || ".data/files");
  const objectsDir = path.join(root, "objects");
  const metaDir = path.join(root, "meta");

  // SECURITY: keys can originate from a URL (/api/files/[...key]), so they must
  // never escape the storage root. Reject traversal outright rather than try to
  // sanitise it.
  function safeSegments(key: string): string[] {
    const segments = key.split("/");
    const bad =
      !key ||
      key.includes("\0") ||
      key.includes("\\") ||
      segments.some((s) => s === "" || s === "." || s === "..");
    if (bad) throw new ObjectNotFoundError(key);
    return segments;
  }

  function paths(key: string) {
    const segments = safeSegments(key);
    return {
      object: path.join(objectsDir, ...segments),
      meta: path.join(metaDir, ...segments) + ".json",
    };
  }

  // Write to a temp file then rename, so a reader never sees a half-written file.
  async function writeAtomic(file: string, data: Buffer | Uint8Array | string) {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, file);
  }

  return {
    async put(key, body, contentType) {
      const p = paths(key);
      await writeAtomic(p.object, body);
      await writeAtomic(p.meta, JSON.stringify({ contentType }));
    },

    async get(key) {
      const p = paths(key);
      let contentType = DEFAULT_CONTENT_TYPE;
      try {
        const meta = JSON.parse(await readFile(p.meta, "utf8")) as {
          contentType?: string;
        };
        contentType = meta.contentType || DEFAULT_CONTENT_TYPE;
      } catch {
        // Missing/corrupt sidecar: fall back to a generic type; the object read
        // below decides whether the object itself exists.
      }

      const stream = createReadStream(p.object);
      // createReadStream defers opening, so surface ENOENT here as a typed error
      // before handing a doomed stream to the caller.
      await new Promise<void>((resolve, reject) => {
        stream.once("open", () => resolve());
        stream.once("error", (error: NodeJS.ErrnoException) =>
          reject(error.code === "ENOENT" ? new ObjectNotFoundError(key) : error),
        );
      });
      return {
        body: Readable.toWeb(stream) as ReadableStream<Uint8Array>,
        contentType,
      };
    },

    async delete(key) {
      const p = paths(key);
      await Promise.all([rm(p.object, { force: true }), rm(p.meta, { force: true })]);
    },
  };
}

// ── S3 driver ──────────────────────────────────────────────────

function requireEnv(name: string): string {
  const value = process.env[name];
  // Fail fast on misconfiguration (same philosophy as auth.ts / db.ts): surface
  // it loudly rather than as a confusing runtime upload error.
  if (!value) throw new Error(`${name} is required when S3_ENDPOINT is set.`);
  return value;
}

function createS3Driver(endpoint: string): StorageDriver {
  const bucket = requireEnv("S3_BUCKET");
  // `forcePathStyle` is REQUIRED for MinIO and most self-hosted S3 servers: they
  // address buckets as `endpoint/bucket/key` rather than AWS's virtual-host style
  // `bucket.endpoint` (no per-bucket DNS).
  const s3 = new S3Client({
    endpoint,
    region: process.env.S3_REGION ?? "us-east-1",
    forcePathStyle: true,
    credentials: {
      accessKeyId: requireEnv("S3_ACCESS_KEY_ID"),
      secretAccessKey: requireEnv("S3_SECRET_ACCESS_KEY"),
    },
  });

  // Create the bucket on first use so a fresh volume works with no manual
  // setup. Cached after the first success so it costs one HeadBucket per process.
  let bucketReady = false;
  async function ensureBucket(): Promise<void> {
    if (bucketReady) return;
    try {
      await s3.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch {
      // Missing (or not yet visible) — create it. A racing create is harmless;
      // BucketAlreadyOwnedByYou is not an error we need to surface.
      try {
        await s3.send(new CreateBucketCommand({ Bucket: bucket }));
      } catch (error) {
        const name = (error as { name?: string })?.name;
        if (name !== "BucketAlreadyOwnedByYou" && name !== "BucketAlreadyExists") {
          throw error;
        }
      }
    }
    bucketReady = true;
  }

  return {
    async put(key, body, contentType) {
      await ensureBucket();
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
    },

    async get(key) {
      const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!object.Body) throw new ObjectNotFoundError(key);
      return {
        body: object.Body.transformToWebStream(),
        contentType: object.ContentType ?? DEFAULT_CONTENT_TYPE,
      };
    },

    async delete(key) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}

// ── Public API ─────────────────────────────────────────────────

// Built lazily and reused (also across Next.js hot reloads) so merely importing
// this module never throws on missing config.
const globalForStorage = globalThis as unknown as { storageDriver?: StorageDriver };

function driver(): StorageDriver {
  globalForStorage.storageDriver ??= process.env.S3_ENDPOINT
    ? createS3Driver(process.env.S3_ENDPOINT)
    : createFsDriver();
  return globalForStorage.storageDriver;
}

/** Store an object and return its key. */
export async function putObject(
  key: string,
  body: Buffer | Uint8Array,
  contentType: string,
): Promise<string> {
  await driver().put(key, body, contentType);
  return key;
}

/** Fetch an object as a web stream. Throws an error named `NoSuchKey` if absent. */
export async function getObject(key: string): Promise<StoredObject> {
  return driver().get(key);
}

/** Best-effort delete; safe to call for a key that may not exist. */
export async function deleteObject(key: string): Promise<void> {
  await driver().delete(key);
}
