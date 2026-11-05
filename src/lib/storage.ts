import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
} from "@aws-sdk/client-s3";

// Fail fast on misconfiguration (same philosophy as auth.ts / db.ts): a missing
// endpoint or credential should surface loudly at startup, not as a confusing
// runtime upload error.
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required but was not set.`);
  return value;
}

const S3_ENDPOINT = requireEnv("S3_ENDPOINT");
const S3_ACCESS_KEY_ID = requireEnv("S3_ACCESS_KEY_ID");
const S3_SECRET_ACCESS_KEY = requireEnv("S3_SECRET_ACCESS_KEY");
const S3_BUCKET = requireEnv("S3_BUCKET");

// `forcePathStyle` is REQUIRED for Garage and most self-hosted S3 servers: they
// address buckets as `endpoint/bucket/key` rather than AWS's virtual-host style
// `bucket.endpoint` (no per-bucket DNS).
const s3 = new S3Client({
  endpoint: S3_ENDPOINT,
  region: process.env.S3_REGION ?? "us-east-1",
  forcePathStyle: true,
  credentials: {
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
  },
});

export interface StoredObject {
  body: ReadableStream<Uint8Array>;
  contentType: string;
}

/** Thrown when an object does not exist. `name` matches S3's error code. */
class ObjectNotFoundError extends Error {
  override name = "NoSuchKey";
  constructor(key: string) {
    super(`Object not found: ${key}`);
  }
}

// Create the bucket on first use so a fresh volume works with no manual setup.
// Cached after the first success so it costs one HeadBucket per process.
let bucketReady = false;
async function ensureBucket(): Promise<void> {
  if (bucketReady) return;
  try {
    await s3.send(new HeadBucketCommand({ Bucket: S3_BUCKET }));
  } catch {
    // Missing (or not yet visible) — create it. A racing create is harmless;
    // BucketAlreadyOwnedByYou is not an error we need to surface.
    try {
      await s3.send(new CreateBucketCommand({ Bucket: S3_BUCKET }));
    } catch (error) {
      const name = (error as { name?: string })?.name;
      if (name !== "BucketAlreadyOwnedByYou" && name !== "BucketAlreadyExists") {
        throw error;
      }
    }
  }
  bucketReady = true;
}

/** Store an object and return its key. */
export async function putObject(
  key: string,
  body: Buffer | Uint8Array,
  contentType: string,
): Promise<string> {
  await ensureBucket();
  await s3.send(
    new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
  return key;
}

/** Fetch an object as a web stream. Throws an error named `NoSuchKey` if absent. */
export async function getObject(key: string): Promise<StoredObject> {
  const object = await s3.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: key }));
  if (!object.Body) throw new ObjectNotFoundError(key);
  return {
    body: object.Body.transformToWebStream(),
    contentType: object.ContentType ?? "application/octet-stream",
  };
}

/** Best-effort delete; safe to call for a key that may not exist. */
export async function deleteObject(key: string): Promise<void> {
  await s3.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: key }));
}
