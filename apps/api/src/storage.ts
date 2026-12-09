import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  CopyObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

let cachedClient: S3Client | undefined;

function client() {
  if (cachedClient) return cachedClient;
  const endpoint = process.env.OBJECT_STORAGE_ENDPOINT;
  cachedClient = new S3Client({
    region: process.env.OBJECT_STORAGE_REGION ?? (endpoint ? "auto" : "us-east-1"),
    ...(endpoint ? { endpoint } : {}),
    forcePathStyle: process.env.OBJECT_STORAGE_FORCE_PATH_STYLE === "true",
    ...(process.env.OBJECT_STORAGE_ACCESS_KEY_ID && process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY
      ? {
          credentials: {
            accessKeyId: process.env.OBJECT_STORAGE_ACCESS_KEY_ID,
            secretAccessKey: process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY,
          },
        }
      : {}),
  });
  return cachedClient;
}

function requireBucket() {
  const bucket = process.env.OBJECT_STORAGE_BUCKET;
  if (!bucket) throw new Error("OBJECT_STORAGE_BUCKET is required for CSV object storage.");
  return bucket;
}

export function isCsvObjectKey(value: string) {
  return /^staging\/csv\/[0-9a-f-]{36}\.csv$/i.test(value);
}

export async function createCsvUploadUrl(fileSize: number) {
  const objectKey = `staging/csv/${randomUUID()}.csv`;
  const command = new PutObjectCommand({
    Bucket: requireBucket(),
    Key: objectKey,
    ContentType: "text/csv",
    ContentLength: fileSize,
  });
  const url = await getSignedUrl(client(), command, { expiresIn: 300 });
  return { objectKey, url };
}

export async function getCsvObjectSize(objectKey: string) {
  const result = await client().send(new HeadObjectCommand({ Bucket: requireBucket(), Key: objectKey }));
  return result.ContentLength ?? 0;
}

export async function openCsvObject(objectKey: string) {
  const result = await client().send(new GetObjectCommand({ Bucket: requireBucket(), Key: objectKey }));
  if (!result.Body) throw new Error("Uploaded CSV object has no content.");
  return result.Body as Readable;
}

export async function promoteCsvObject(stagingKey: string, campaignId: string) {
  const bucket = requireBucket();
  const objectKey = `campaigns/${campaignId}/source.csv`;
  const source = `${encodeURIComponent(bucket)}/${stagingKey.split("/").map(encodeURIComponent).join("/")}`;
  await client().send(new CopyObjectCommand({ Bucket: bucket, Key: objectKey, CopySource: source }));
  return objectKey;
}

export async function deleteCsvObject(objectKey: string) {
  await client().send(new DeleteObjectCommand({ Bucket: requireBucket(), Key: objectKey }));
}
