import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { ReadStream } from "node:fs";
import { Readable } from "node:stream";
import { env } from "../config/env.js";
import { s3Client, s3PresignClient } from "./s3Client.js";

export async function uploadObject(
  key: string,
  body: Buffer | ReadStream,
  contentType: string,
  size?: number,
): Promise<void> {
  await s3Client.send(
    new PutObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
      ContentLength: size,
    }),
  );
}

export async function getObject(key: string, ifNoneMatch?: string, ifMatch?: string) {
  return s3Client.send(
    new GetObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
      ...(ifNoneMatch ? { IfNoneMatch: ifNoneMatch } : {}),
      ...(ifMatch ? { IfMatch: ifMatch } : {}),
    }),
  );
}

export async function getObjectMetadata(key: string) {
  return s3Client.send(
    new HeadObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
    }),
  );
}

export async function readObjectPrefix(key: string, limit: number): Promise<Buffer | undefined> {
  const { Body, ContentLength } = await s3Client.send(new GetObjectCommand({
    Bucket: env.S3_BUCKET, Key: key, Range: `bytes=0-${limit - 1}`,
  }), { abortSignal: AbortSignal.timeout(15_000) });
  if (!(Body instanceof Readable)) return;
  if (ContentLength !== undefined && ContentLength > limit) {
    Body.destroy();
    return;
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of Body) {
    length += chunk.length;
    if (length > limit) break;
    chunks.push(chunk);
  }
  return length <= limit ? Buffer.concat(chunks, length) : undefined;
}

export async function deleteObject(key: string): Promise<void> {
  await s3Client.send(
    new DeleteObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
    }),
  );
}

/**
 * Создаёт временную форму для загрузки файла непосредственно в S3.
 *
 * Ограничение размера проверяется самим хранилищем,
 * а не только нашим API.
 */
export async function createUploadUrl(
  key: string,
  contentType: string,
  expiresIn = 600,
): Promise<string> {
  return getSignedUrl(
    s3PresignClient,
    new PutObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
      ContentType: contentType,
    }),
    { expiresIn },
  );
}

/**
 * Создаёт временную ссылку для воспроизведения аудио.
 */
export async function createDownloadUrl(
  key: string,
  expiresIn = 600,
  filename?: string,
  cacheControl?: string,
): Promise<string> {
  return getSignedUrl(
    s3PresignClient,
    new GetObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
      ...(cacheControl ? { ResponseCacheControl: cacheControl } : {}),
      ...(filename ? { ResponseContentDisposition: `attachment; filename="track"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}` } : {}),
    }),
    { expiresIn },
  );
}
