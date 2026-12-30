import { MAX_IMAGE_BYTES, animatedPreviewWidths, type ImagePreviewKind } from "@commune/shared";
import { logger } from "../config/logger.js";
import { animatedPreview } from "./animatedPreview.js";
import { imagePreviewKey } from "./imagePreviews.js";
import { deleteObject, getObjectMetadata, uploadObject } from "./storageService.js";

// One encode at a time. Bound both queued input and concurrent captures of legacy files.
const minimumSize = 8 * 1024;
const pending = new Map<string, Set<number>>();
const skipped = new Map<string, number>();
let reserved = 0;
let tail = Promise.resolve();

export function skipAnimatedPreview(file: string, width: number) {
  return (skipped.get(imagePreviewKey(file, width)) ?? 0) > Date.now();
}

function rememberMiss(key: string) {
  if (skipped.size >= 512) skipped.delete(skipped.keys().next().value!);
  skipped.set(key, Date.now() + 15 * 60_000);
}

async function generate(file: string, buffer: Buffer, targets: Set<number>) {
  const written: string[] = [];
  for (const width of targets) {
    const key = imagePreviewKey(file, width);
    try {
      const bytes = await animatedPreview(buffer, width);
      if (!bytes) {
        rememberMiss(key);
        continue;
      }
      await uploadObject(key, bytes, "image/webp");
      written.push(key);
    } catch (error) {
      rememberMiss(key);
      logger.warn({ err: error, width }, "Optional animated preview skipped");
    }
  }
  // An owner can delete the original while another API instance is encoding it.
  if (!written.length) return;
  try {
    await getObjectMetadata(`uploads/${file}`);
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
    if (status !== 404 && !(error instanceof Error && ["NoSuchKey", "NotFound"].includes(error.name))) throw error;
    await Promise.all(written.map(key => deleteObject(key)));
  }
}

function reserve(file: string, size: number, targets: readonly number[]) {
  if (size < minimumSize || size > MAX_IMAGE_BYTES) return;
  // A header and the profile can request different sizes of the same legacy
  // avatar together. Extend its pending work without retaining a second input.
  const existing = pending.get(file);
  if (existing) {
    for (const width of targets) existing.add(width);
    return;
  }
  if (pending.size >= 4 || reserved + size > 2 * MAX_IMAGE_BYTES) return;
  const widths = new Set(targets);
  reserved += size;
  pending.set(file, widths);
  const release = () => {
    reserved -= size;
    pending.delete(file);
  };
  return (buffer?: Buffer) => {
    if (!buffer) return release();
    tail = tail.then(() => generate(file, buffer, widths))
      .catch(error => logger.warn({ err: error }, "Animated preview cleanup failed"))
      .finally(release);
  };
}

export function prepareAnimatedPreviews(file: string, buffer: Buffer, kind: ImagePreviewKind) {
  reserve(file, buffer.length, animatedPreviewWidths[kind])?.(buffer);
}

/** Reuse the response bytes on a cold miss. No second storage GET or wait for encoding. */
export function captureAnimatedPreview(file: string, width: number, length: number | undefined) {
  if (!length || skipAnimatedPreview(file, width)) return;
  if (length < minimumSize) {
    rememberMiss(imagePreviewKey(file, width));
    return;
  }
  const submit = reserve(file, length, [width]);
  if (!submit) return;
  return async function* (stream: AsyncIterable<Uint8Array>) {
    const bytes = Buffer.allocUnsafe(length);
    let offset = 0;
    let complete = false;
    try {
      for await (const chunk of stream) {
        if (offset + chunk.length <= length) bytes.set(chunk, offset);
        offset += chunk.length;
        yield chunk;
      }
      complete = offset === length;
    } finally {
      submit(complete ? bytes : undefined);
    }
  };
}
