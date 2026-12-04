import { parseArgs } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import mongoose from "mongoose";
import sharp from "sharp";
import { MAX_IMAGE_BYTES, type ImageDimensions } from "@commune/shared";
import { env } from "../config/env.js";
import { Comment } from "../models/Comment.js";
import { Post } from "../models/Post.js";
import { StoredImageDimensions } from "../models/StoredImageDimensions.js";
import { attachmentUrls, needsImageDimensions } from "../services/imageDimensions.js";
import { orientedImageDimensions } from "../services/imagePreviews.js";
import { readObjectPrefix } from "../services/storageService.js";
import { detectImageType } from "../utils/images.js";

async function readDimensions(url: string): Promise<ImageDimensions | undefined> {
  // Some files need more than the header for libvips to read metadata. Both reads
  // are bounded even when the object predates the current upload limit.
  for (const limit of [256 * 1024, MAX_IMAGE_BYTES]) {
    let bytes: Buffer | undefined;
    try { bytes = await readObjectPrefix(url.slice(1), limit); }
    catch (error) {
      if (["NoSuchKey", "NotFound", "InvalidRange"].includes((error as Error).name)) return;
      throw error;
    }
    if (!bytes || !detectImageType(bytes)) return;
    try {
      const metadata = await sharp(bytes, { limitInputPixels: 12_000_000 }).metadata();
      return orientedImageDimensions(metadata);
    } catch {
      if (bytes.length < limit) return;
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    help: { type: "boolean" }, apply: { type: "boolean" }, "dry-run": { type: "boolean" },
    collection: { type: "string", default: "posts" }, after: { type: "string" },
    limit: { type: "string", default: "50" }, "delay-ms": { type: "string", default: "500" },
  } });
  if (values.help) {
    console.log("backfill:image-dimensions -- [--dry-run | --apply] [--collection posts|comments] [--after ObjectId] [--limit 1..500] [--delay-ms 250..60000]");
    return;
  }
  const { apply, collection, after } = values;
  const limit = Number(values.limit);
  const delay = Number(values["delay-ms"]);
  if ((apply && values["dry-run"]) || !["posts", "comments"].includes(collection) ||
      (after !== undefined && !/^[a-f0-9]{24}$/i.test(after)) ||
      !Number.isInteger(limit) || limit < 1 || limit > 500 ||
      !Number.isInteger(delay) || delay < 250 || delay > 60_000) {
    console.error("Invalid arguments. See --help.");
    process.exitCode = 1;
    return;
  }

  let stopping = false;
  const stop = () => { stopping = true; };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let checkpoint = after;
  const stats = { checked: 0, alreadyKnown: 0, found: 0, unavailable: 0 };
  try {
    await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 8000, autoCreate: false, autoIndex: false });
    const filter = after ? { _id: { $gt: new mongoose.Types.ObjectId(after) } } : {};
    const rows = collection === "posts"
      ? await Post.find(filter).select("imageUrl imageUrls").sort({ _id: 1 }).limit(limit).lean()
      : await Comment.find(filter).select("imageUrls").sort({ _id: 1 }).limit(limit).lean();
    const seen = new Set<string>();
    for (const row of rows) {
      if (stopping) break;
      for (const url of new Set(attachmentUrls(row).filter(needsImageDimensions))) {
        if (stopping) break;
        if (seen.has(url) || await StoredImageDimensions.exists({ _id: url })) {
          stats.alreadyKnown++;
          continue;
        }
        const size = await readDimensions(url);
        seen.add(url);
        if (size) {
          if (apply) await StoredImageDimensions.updateOne({ _id: url }, { $setOnInsert: size }, { upsert: true });
          stats.found++;
        } else {
          stats.unavailable++;
          console.log(JSON.stringify({ unavailable: url, row: String(row._id) }));
        }
        if (!stopping) await wait(delay);
      }
      if (stopping) break;
      checkpoint = String(row._id);
      stats.checked++;
    }
  } finally {
    console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", collection, resumeAfter: checkpoint ?? null, stopped: stopping, ...stats }));
    await mongoose.disconnect();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.name : "Backfill error");
  process.exitCode = 1;
});
