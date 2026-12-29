
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { Types } from "mongoose";
import request from "supertest";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPostSchema,
  fontUploadUrlSchema,
  imageDimensions,
  isAnimatedWebP,
  updateAppearanceSchema,
  updateProfileSchema,
  uploadUrlSchema,
} from "@commune/shared";

const storage = vi.hoisted(() => ({
  uploadObject: vi.fn(),
  getObjectMetadata: vi.fn(),
  getObject: vi.fn(),
  deleteObject: vi.fn(),
  createDownloadUrl: vi.fn(),
}));

vi.mock("../services/storageService.js", () => storage);

import { Post } from "../models/Post.js";
import { User } from "../models/User.js";
import { Community } from "../models/Community.js";
import { Wallpaper } from "../models/Wallpaper.js";
import { Comment } from "../models/Comment.js";
import { GameCatalog } from "../models/GameCatalog.js";
import { StoredImageDimensions } from "../models/StoredImageDimensions.js";
import { createApp } from "../app.js";
import { animatedPreview } from "../services/animatedPreview.js";
import { captureAnimatedPreview } from "../services/animatedPreviewQueue.js";
import { deleteUploadIfUnused } from "../services/uploadService.js";
import { env } from "../config/env.js";
import { detectImageType } from "../utils/images.js";
import { signAccessToken } from "../utils/tokens.js";
import { mockUser } from "./helpers.js";

const app = createApp();
const originalDelivery = { direct: env.S3_DIRECT_IMAGES, endpoint: env.S3_PUBLIC_ENDPOINT };

const auth = {
  Authorization: `Bearer ${signAccessToken("507f1f77bcf86cd799439011")}`,
};

// Minimal buffers that start with each format's real signature.
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32),
]);

const jpg = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(32),
]);

const gif = Buffer.concat([
  Buffer.from("GIF89a"),
  Buffer.alloc(32),
]);

const webp = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.alloc(4),
  Buffer.from("WEBP"),
  Buffer.alloc(16),
]);

beforeEach(() => {
  env.S3_DIRECT_IMAGES = false;
  mockUser({ role: "user", banned: false });
  vi.spyOn(Comment, "exists").mockResolvedValue(null);
});

afterEach(() => {
  env.S3_DIRECT_IMAGES = originalDelivery.direct;
  env.S3_PUBLIC_ENDPOINT = originalDelivery.endpoint;
  vi.clearAllMocks();
});

async function motionGif(delay: number[]) {
  const width = 400, pageHeight = 240, height = pageHeight * delay.length;
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const frame = Math.floor(y / pageHeight);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (x < 100) continue;
      pixels[i + (frame % 3)] = 150 + (x + y) % 100;
      pixels[i + 3] = 255;
    }
  }
  return sharp(pixels, { raw: { width, height, pageHeight, channels: 4 } }).gif({ delay, loop: 3 }).toBuffer();
}

describe("animated WebP uploads", () => {
  it("keeps the original and its geometry, and does not normalize millisecond delays as GIF delays", async () => {
    const image = await sharp(await motionGif([20, 20, 20, 120, 80]), { animated: true })
      .webp({ quality: 100, delay: [16, 16, 16, 120, 80], loop: 3 }).toBuffer();
    expect(isAnimatedWebP(image.subarray(0, 21))).toBe(true);
    const res = await request(app).post("/api/uploads?preview=post").set(auth)
      .attach("file", image, "animation.webp").expect(201);
    const url = res.body.url;
    expect(url).toMatch(/-p0-400-240-anim\.webp$/);
    expect(uploadUrlSchema.safeParse(url).success).toBe(true);
    expect(createPostSchema.safeParse({ content: "", imageUrls: [url] }).success).toBe(true);
    expect(imageDimensions(url)).toEqual({ width: 400, height: 240 });
    expect(storage.uploadObject.mock.calls[0]).toEqual([url.slice(1), image, "image/webp"]);
    if (image.length >= 8192) await vi.waitFor(() => expect(storage.getObjectMetadata).toHaveBeenCalled(), { timeout: 5000 });
    const preview = await animatedPreview(image, 96);
    expect(preview).toBeDefined();
    expect(await sharp(preview, { animated: true }).metadata()).toMatchObject({
      width: 96, pageHeight: 96, delay: [48, 120, 80], loop: 3, hasAlpha: true,
    });
  });

  it.each([["avatar", 10, 10], ["post", 18, 5]] as const)(
    "crops an animated WebP for %s with transparency, timing and loop intact", async (kind, width, height) => {
      const pixels = Buffer.alloc(36 * 20 * 2 * 4);
      for (let y = 0; y < 40; y++) for (let x = 18; x < 36; x++) {
        const offset = (y * 36 + x) * 4;
        pixels[offset + (y < 20 ? 0 : 1)] = 255;
        pixels[offset + 3] = 128;
      }
      const image = await sharp(pixels, { raw: { width: 36, height: 40, pageHeight: 20, channels: 4 } })
        .webp({ lossless: true, delay: [117, 83], loop: 3 }).toBuffer();
      const res = await request(app).post("/api/uploads?preview=" + kind).set(auth)
        .field("gifCrop", JSON.stringify({ x: 1, y: 0, zoom: 2 })).attach("file", image, "animation.webp").expect(201);
      expect(res.body.url).toMatch(/-anim\.webp$/);
      expect(updateProfileSchema.safeParse({ avatarUrl: res.body.url }).success).toBe(true);
      const [, bytes, type] = storage.uploadObject.mock.calls[0]!;
      expect(type).toBe("image/webp");
      const cropped = sharp(bytes, { animated: true });
      expect(await cropped.metadata()).toMatchObject({ width, pageHeight: height, pages: 2, delay: [117, 83], loop: 3 });
      const rgba = await cropped.raw().toBuffer();
      expect(rgba[0]).toBeGreaterThan(240);
      expect(rgba[3]).toBe(128);
      expect(rgba[width * height * 4 + 1]).toBeGreaterThan(240);
    },
  );

  it("keeps still WebP on the static path and rejects animation crops for it", async () => {
    const image = await sharp({ create: { width: 50, height: 20, channels: 4, background: "#ffffff66" } }).webp().toBuffer();
    expect(isAnimatedWebP(image)).toBe(false);
    await request(app).post("/api/uploads?preview=avatar").set(auth)
      .field("gifCrop", JSON.stringify({ x: 1, y: 0, zoom: 2 })).attach("file", image, "still.webp").expect(400);
    const res = await request(app).post("/api/uploads?preview=post").set(auth).attach("file", image, "still.webp").expect(201);
    expect(res.body.url).toMatch(/-p0-50-20\.webp$/);
  });
});

describe("animated GIF derivatives", () => {
  it("keeps the original and prepares distinct centre-cropped animated avatars in the background", async () => {
    const image = await motionGif([20, 20, 20, 20, 120, 80]);
    const res = await request(app).post("/api/uploads?preview=avatar").set(auth)
      .attach("file", image, "animation.gif").expect(201);
    const file = res.body.url.slice(9);
    expect(storage.uploadObject.mock.calls[0]).toEqual([`uploads/${file}`, image, "image/gif"]);
    await vi.waitFor(() => expect(storage.getObjectMetadata).toHaveBeenCalledWith("uploads/" + file), { timeout: 5000 });
    for (const [index, width] of [96, 192, 320].entries()) {
      const [key, bytes, type] = storage.uploadObject.mock.calls[index + 1]!;
      expect([key, type]).toEqual([`uploads/previews/${file}-${width}.webp`, "image/webp"]);
      expect(bytes.length).toBeLessThan(image.length);
      const decoded = sharp(bytes, { animated: true });
      const side = Math.min(240, width);
      expect(await decoded.metadata()).toMatchObject({
        width: side, pageHeight: side, pages: 4, delay: [40, 40, 120, 80], loop: 3, hasAlpha: true,
      });
      const raw = await decoded.ensureAlpha().raw().toBuffer();
      expect(raw[3]).toBe(0);
      // The centre square starts at x=80. The transparent strip is 20 px, not 100.
      expect(raw[Math.floor(side / 6) * 4 + 3]).toBe(255);
      expect(raw[Math.floor(side / 2) * 4]).toBeGreaterThan(120);
      expect(raw[(side * side + Math.floor(side / 2)) * 4 + 2]).toBeGreaterThan(120);
    }
  });

  it("serves legacy GIFs immediately, reuses the same stream and revalidates the generated variant", async () => {
    const image = await motionGif([120, 80, 60]);
    const file = "2".repeat(32) + "-p0-400-240.gif";
    const url = "/uploads/" + file;
    const key = `uploads/previews/${file}-640.webp`;
    vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    storage.getObject.mockRejectedValueOnce(Object.assign(new Error(), { name: "NoSuchKey" }))
      .mockResolvedValueOnce({ ContentLength: image.length, ContentType: "image/gif",
        Body: { transformToWebStream: () => Readable.toWeb(Readable.from([image.subarray(0, 512), image.subarray(512)])) } });
    const first = await request(app).get(url + "?w=640").expect(200);
    expect(first.body).toEqual(image);
    await vi.waitFor(() => expect(storage.getObjectMetadata).toHaveBeenCalledWith("uploads/" + file), { timeout: 5000 });
    expect(storage.getObject.mock.calls).toEqual([[key], ["uploads/" + file]]);
    const [stored, bytes] = storage.uploadObject.mock.calls[0]!;
    expect(stored).toBe(key);
    expect(await sharp(bytes, { animated: true }).metadata()).toMatchObject({
      width: 400, pageHeight: 240, pages: 3, loop: 3, delay: [120, 80, 60],
    });
    storage.getObject.mockResolvedValueOnce({ ContentLength: bytes.length, ContentType: "image/webp",
      Body: { transformToWebStream: () => Readable.toWeb(Readable.from([bytes])) } });
    const next = await request(app).get(url + "?w=640").set("If-None-Match", '"original"').expect(200);
    expect(storage.getObject).toHaveBeenLastCalledWith(key, '"original"');
    expect(next.body).toEqual(bytes);
    expect(storage.uploadObject).toHaveBeenCalledTimes(1);
  });

  it("never flattens a two-frame loop or accepts arbitrary target sizes", async () => {
    const bytes = await motionGif([20, 20]);
    expect(await animatedPreview(bytes, 420)).toBeUndefined();
    const result = await animatedPreview(bytes, 96);
    expect(await sharp(result, { animated: true }).metadata()).toMatchObject({ pages: 2, delay: [20, 20] });
  });

  it("shares one input across concurrent legacy sizes and releases an aborted stream", async () => {
    const bytes = await motionGif([100, 100, 100]);
    const file = "3".repeat(32) + ".gif";
    const aborted = captureAnimatedPreview(file, 96, bytes.length)!;
    for await (const chunk of aborted(Readable.from([bytes.subarray(0, 512)]))) expect(chunk.length).toBe(512);
    const capture = captureAnimatedPreview(file, 96, bytes.length)!;
    expect(captureAnimatedPreview(file, 192, bytes.length)).toBeUndefined();
    expect(captureAnimatedPreview(file, 96, bytes.length)).toBeUndefined();
    for await (const chunk of capture(Readable.from([bytes]))) expect(chunk).toBe(bytes);
    await vi.waitFor(() => expect(storage.getObjectMetadata).toHaveBeenCalledWith("uploads/" + file), { timeout: 5000 });
    expect(storage.uploadObject.mock.calls.map(([key]) => key)).toEqual(
      [96, 192].map(width => `uploads/previews/${file}-${width}.webp`),
    );
  });

  it("discards derivatives if the original disappeared while encoding", async () => {
    const image = await motionGif([100, 100, 100]);
    storage.getObjectMetadata.mockRejectedValueOnce(Object.assign(new Error(), { name: "NotFound" }));
    const res = await request(app).post("/api/uploads?preview=post").set(auth)
      .attach("file", image, "animation.gif").expect(201);
    const file = res.body.url.slice(9);
    await vi.waitFor(() => expect(storage.deleteObject.mock.calls).toEqual(
      [640, 1280].map(width => [`uploads/previews/${file}-${width}.webp`]),
    ), { timeout: 5000 });
  });

  it("deletes all possible GIF variants, including old paths without a manifest", async () => {
    for (const model of [Post, User, Community, Wallpaper, Comment, GameCatalog]) vi.spyOn(model, "exists").mockResolvedValue(null);
    vi.spyOn(StoredImageDimensions, "deleteOne").mockResolvedValue({ acknowledged: true, deletedCount: 1 });
    const file = "9".repeat(32) + ".gif";
    await deleteUploadIfUnused("/uploads/" + file, true);
    expect(storage.deleteObject.mock.calls).toEqual([
      ["uploads/" + file], ...[96, 192, 320, 640, 1280].map(width => [`uploads/previews/${file}-${width}.webp`]),
    ]);
  });
});

describe("detectImageType", () => {
  it("recognizes png, jpeg, gif and webp by their signatures", () => {
    expect(detectImageType(png)).toBe("png");
    expect(detectImageType(jpg)).toBe("jpg");
    expect(detectImageType(gif)).toBe("gif");
    expect(detectImageType(webp)).toBe("webp");
  });

  it("rejects text, html, svg and empty buffers", () => {
    expect(detectImageType(Buffer.from("hello world"))).toBeNull();
    expect(
      detectImageType(Buffer.from("<html><script>alert(1)</script></html>")),
    ).toBeNull();
    expect(
      detectImageType(
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      ),
    ).toBeNull();
    expect(detectImageType(Buffer.alloc(0))).toBeNull();
  });
});

describe("POST /api/uploads", () => {
  it("requires authentication", async () => {
    const res = await request(app)
      .post("/api/uploads")
      .attach("file", png, "a.png");

    expect(res.status).toBe(401);
  });

  it("returns 400 when no file is sent", async () => {
    const res = await request(app)
      .post("/api/uploads")
      .set(auth);

    expect(res.status).toBe(400);
  });

  it("rejects a non-image even if it is named .png", async () => {
    const res = await request(app)
      .post("/api/uploads")
      .set(auth)
      .attach("file", Buffer.from("not really an image"), {
        filename: "evil.png",
        contentType: "image/png",
      });

    expect(res.status).toBe(400);
    expect(storage.uploadObject).not.toHaveBeenCalled();
  });

  it("accepts a GIF larger than 4 MB up to the 10 MB limit", async () => {
    const image = Buffer.concat([gif, Buffer.alloc(10 * 1024 * 1024 - gif.length)]);
    const res = await request(app).post("/api/uploads").set(auth).attach("file", image, "large.gif");
    expect(res.status).toBe(201);
    expect(storage.uploadObject).toHaveBeenCalled();
  });

  it("announces dimensions of a GIF used in a post without creating a still preview", async () => {
    const image = await sharp({ create: { width: 73, height: 219, channels: 3, background: "teal" } }).gif().toBuffer();
    const res = await request(app).post("/api/uploads?preview=post").set(auth).attach("file", image, "post.gif").expect(201);
    expect(imageDimensions(res.body.url)).toEqual({ width: 73, height: 219 });
    expect(storage.uploadObject.mock.calls).toEqual([[res.body.url.slice(1), image, "image/gif"]]);
  });

  it.each([["avatar", 10, 10], ["post", 18, 5]] as const)(
    "crops an animated %s GIF without losing frames, timing or the selected region",
    async (kind, width, height) => {
      const pixels = Buffer.alloc(36 * 20 * 2 * 3);
      for (let y = 0; y < 40; y++) {
        for (let x = 18; x < 36; x++) pixels[(y * 36 + x) * 3 + (y < 20 ? 0 : 1)] = 255;
      }
      const image = await sharp(pixels, { raw: { width: 36, height: 40, pageHeight: 20, channels: 3 } })
        .gif({ delay: [120, 80], loop: 3 }).toBuffer();
      const res = await request(app).post("/api/uploads?preview=" + kind).set(auth)
        .field("gifCrop", JSON.stringify({ x: 1, y: 0, zoom: 2 })).attach("file", image, "animation.gif").expect(201);
      expect(res.body.url).toMatch(/\.gif$/);
      expect(storage.uploadObject).toHaveBeenCalledTimes(1);
      const [, bytes, type] = storage.uploadObject.mock.calls[0]!;
      expect(type).toBe("image/gif");
      const result = sharp(bytes, { animated: true });
      expect(await result.metadata()).toMatchObject({ width, pageHeight: height, pages: 2, delay: [120, 80], loop: 3 });
      const rgb = await result.removeAlpha().raw().toBuffer();
      expect([...rgb.subarray(0, 3)]).toEqual([255, 0, 0]);
      expect([...rgb.subarray(-3)]).toEqual([0, 255, 0]);
    },
  );

  it("rejects invalid animation crops without storing the original", async () => {
    for (const crop of ["invalid", '{"x":0,"y":1,"zoom":0}', '{"x":2,"y":1,"zoom":1}', '{"x":0,"y":1,"zoom":2}']) {
      await request(app).post("/api/uploads?preview=avatar").set(auth)
        .field("gifCrop", crop).attach("file", gif, "bad.gif").expect(400);
    }
    expect(storage.uploadObject).not.toHaveBeenCalled();
  });

  it("rejects files over 10 MB", async () => {
    const big = Buffer.concat([
      png,
      Buffer.alloc(10 * 1024 * 1024),
    ]);

    const res = await request(app)
      .post("/api/uploads")
      .set(auth)
      .attach("file", big, "big.png");

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/10 MB/);
    expect(storage.uploadObject).not.toHaveBeenCalled();
  });

  it("stores a valid image in S3 under a random name", async () => {
    const res = await request(app)
      .post("/api/uploads")
      .set(auth)
      .attach("file", png, "photo.png");

    expect(res.status).toBe(201);
    expect(uploadUrlSchema.safeParse(res.body.url).success).toBe(true);
    expect(res.body.url).toMatch(/^\/uploads\/[a-f0-9]{32}\.png$/);
    expect(res.body.url).not.toContain("photo");

    expect(storage.uploadObject).toHaveBeenCalledTimes(1);
    expect(storage.uploadObject).toHaveBeenCalledWith(
      expect.stringMatching(/^uploads\/[a-f0-9]{32}\.png$/),
      png,
      "image/png",
    );
  });

  it("serves an image from S3", async () => {
    vi.spyOn(Post, "exists").mockResolvedValueOnce(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValueOnce(null);
    storage.getObject.mockResolvedValue({
      Body: {
        transformToWebStream: () =>
          Readable.toWeb(Readable.from([png])),
      },
      ContentType: "image/png",
      ContentLength: png.length,
      ETag: '"image-v1"',
    });

    const res = await request(app).get(
      `/uploads/${"a".repeat(32)}.png`,
    );

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/image\/png/);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toBe("private, no-cache");
    expect(res.headers.etag).toBe('"image-v1"');
    expect(Buffer.compare(res.body, png)).toBe(0);

    expect(storage.getObject).toHaveBeenCalledWith(
      `uploads/${"a".repeat(32)}.png`,
    );
  });

  it("stores a smaller avatar while preserving the exact uploaded bytes", async () => {
    const original = await sharp({ create: { width: 512, height: 512, channels: 3, background: "#37658a" } })
      .jpeg({ quality: 100 }).toBuffer();
    const response = await request(app).post("/api/uploads?preview=avatar").set(auth)
      .attach("file", original, "avatar.jpg");
    expect(response.status).toBe(201);
    const match = /^\/uploads\/([a-f0-9]{32})-a3-512\.jpg$/.exec(response.body.url);
    expect(match).not.toBeNull();
    for (const [index, width] of [96, 192].entries()) {
      const [key, bytes, type] = storage.uploadObject.mock.calls[index + 1]!;
      expect(key).toBe(`uploads/previews/${response.body.url.split("/").at(-1)}-${width}.webp`);
      expect(type).toBe("image/webp");
      expect((await sharp(bytes).metadata()).width).toBe(width);
      expect(bytes.length).toBeLessThan(original.length);
    }
    expect(storage.uploadObject.mock.calls[0]).toEqual([response.body.url.slice(1), original, "image/jpeg"]);
  });

  it("keeps a legacy-style original if the optional decoder cannot generate previews", async () => {
    const response = await request(app).post("/api/uploads?preview=post").set(auth)
      .attach("file", png, "preview-failure.png");
    expect(response.status).toBe(201);
    expect(response.body.url).toMatch(/^\/uploads\/[a-f0-9]{32}\.png$/);
    expect(storage.uploadObject.mock.calls).toEqual([[response.body.url.slice(1), png, "image/png"]]);
  });

  it("publishes oriented dimensions for a post even when the original needs no preview", async () => {
    const original = await sharp({ create: { width: 120, height: 240, channels: 3, background: "#37658a" } })
      .jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const response = await request(app).post("/api/uploads?preview=post").set(auth)
      .attach("file", original, "rotated.jpg");
    expect(response.status).toBe(201);
    expect(response.body.url).toMatch(/^\/uploads\/[a-f0-9]{32}-p0-240-120\.jpg$/);
    expect(storage.uploadObject.mock.calls).toEqual([[response.body.url.slice(1), original, "image/jpeg"]]);
  });

  it("checks moderation on the original and conditionally serves the exact preview key", async () => {
    env.S3_DIRECT_IMAGES = true;
    env.S3_PUBLIC_ENDPOINT = "https://storage.example.test";
    const id = "c".repeat(32);
    const url = `/uploads/${id}-p3-1600.webp`;
    const post = vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    storage.getObject.mockRejectedValueOnce(Object.assign(new Error("Not modified"), { name: "NotModified" }));
    const response = await request(app).get(url + "?w=640&direct=1").set("If-None-Match", '"preview-v1"');
    expect(response.status).toBe(304);
    expect(response.headers["cache-control"]).toBe("private, no-cache");
    expect(post.mock.calls.at(-1)?.[0]).toMatchObject({
      $or: [{ $or: [{ imageUrl: url }, { imageUrls: url }] }, { deletionPendingImages: url }],
    });
    expect(storage.getObject).toHaveBeenCalledWith(`uploads/previews/${id}-p3-1600.webp-640.webp`, '"preview-v1"');
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });

  it("uses the original when a stored preview is missing", async () => {
    const id = "d".repeat(32);
    const url = `/uploads/${id}-a1-512.png`;
    vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    storage.getObject.mockRejectedValueOnce(Object.assign(new Error("Missing"), { name: "NoSuchKey" }));
    storage.getObject.mockResolvedValueOnce({
      Body: { transformToWebStream: () => Readable.toWeb(Readable.from([png])) }, ContentType: "image/png",
    });
    const response = await request(app).get(url + "?w=96");
    expect(response.status).toBe(200);
    expect(response.body).toEqual(png);
    expect(storage.getObject.mock.calls).toEqual([[`uploads/previews/${id}-a1-512.png-96.webp`], [url.slice(1)]]);
  });

  it("does not let a different manifest read a preview from the same random ID", async () => {
    const file = `${"d".repeat(32)}-p1-1600.webp`;
    const alias = file.replace("-p1-", "-p3-");
    vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    storage.getObject.mockImplementation(async (key: string) => {
      if (key === `uploads/previews/${file}-640.webp`) {
        return { Body: { transformToWebStream: () => Readable.toWeb(Readable.from([webp])) } };
      }
      throw Object.assign(new Error("Missing"), { name: "NoSuchKey" });
    });
    try {
      expect((await request(app).get(`/uploads/${alias}?w=640`)).status).toBe(404);
    } finally {
      storage.getObject.mockReset();
    }
  });

  it("deletes previews together with an unreferenced upload", async () => {
    const file = `${"d".repeat(32)}-a3-512.png`;
    for (const model of [Post, User, Community, Wallpaper, Comment]) {
      vi.spyOn(model, "exists").mockResolvedValue(null);
    }
    vi.spyOn(GameCatalog, "exists").mockResolvedValue(null);
    const cleanup = vi.spyOn(StoredImageDimensions, "deleteOne").mockResolvedValue({ acknowledged: true, deletedCount: 1 });
    await deleteUploadIfUnused(`/uploads/${file}`, true);
    expect(storage.deleteObject.mock.calls).toEqual([
      [`uploads/${file}`], [`uploads/previews/${file}-96.webp`], [`uploads/previews/${file}-192.webp`],
    ]);
    expect(cleanup).toHaveBeenCalledWith({ _id: `/uploads/${file}` });
  });

  it("revalidates cached bytes in storage without downloading them again", async () => {
    vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    storage.getObject.mockRejectedValueOnce(Object.assign(new Error("Not modified"), { $metadata: { httpStatusCode: 304 } }));
    const response = await request(app).get(`/uploads/${"a".repeat(32)}.png`).set("If-None-Match", '"image-v1"');
    expect(response.status).toBe(304);
    expect(response.text).toBe("");
    expect(response.headers["cache-control"]).toBe("private, no-cache");
    expect(storage.getObject).toHaveBeenCalledWith(`uploads/${"a".repeat(32)}.png`, '"image-v1"');
  });

  it("accepts a named NotModified response when a cached image is revalidated", async () => {
    vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    storage.getObject.mockRejectedValueOnce(Object.assign(new Error("Not modified"), { name: "NotModified" }));
    const response = await request(app).get(`/uploads/${"a".repeat(32)}.png`).set("If-None-Match", '"image-v1"');
    expect(response.status).toBe(304);
  });

  it("retries without the cache validator when storage rejects the conditional request", async () => {
    vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    storage.getObject.mockRejectedValueOnce(Object.assign(new Error("Invalid request"), { $metadata: { httpStatusCode: 400 } }));
    storage.getObject.mockResolvedValueOnce({
      Body: { transformToWebStream: () => Readable.toWeb(Readable.from([png])) },
      ContentType: "image/png",
      ETag: '"image-v2"',
    });
    const key = `uploads/${"a".repeat(32)}.png`;
    const response = await request(app).get(`/${key}`).set("If-None-Match", '"image-v1"');
    expect(response.status).toBe(200);
    expect(response.headers.etag).toBe('"image-v2"');
    expect(response.body).toEqual(png);
    expect(storage.getObject.mock.calls).toEqual([[key, '"image-v1"'], [key]]);
  });

  it.each([".png?direct=1", "-p1-1600.webp?w=640", ".gif?w=96", "-p0-400-240.gif?w=640", "-anim.webp?w=192"])("does not fetch a moderated image at %s", async suffix => {
    env.S3_DIRECT_IMAGES = true;
    env.S3_PUBLIC_ENDPOINT = "https://storage.example.test";
    vi.spyOn(Post, "exists").mockResolvedValueOnce({ _id: new Types.ObjectId() }).mockResolvedValueOnce(null);
    vi.spyOn(User, "exists").mockResolvedValueOnce(null);
    vi.spyOn(Community, "exists").mockResolvedValueOnce(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    storage.getObject.mockClear();

    const response = await request(app).get(`/uploads/${"a".repeat(32)}${suffix}`).set("If-None-Match", '"image-v1"');
    expect(response.status).toBe(404);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(storage.getObject).not.toHaveBeenCalled();
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });

  it("withholds images referenced only by a hidden comment", async () => {
    vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    vi.spyOn(User, "exists").mockResolvedValue(null);
    vi.spyOn(Community, "exists").mockResolvedValue(null);
    vi.spyOn(Comment, "exists").mockResolvedValueOnce({ _id: new Types.ObjectId() }).mockResolvedValueOnce(null);
    const response = await request(app).get(`/uploads/${"a".repeat(32)}.png`);
    expect(response.status).toBe(404);
    expect(storage.getObject).not.toHaveBeenCalled();
  });

  it("redirects opted-in images only after moderation checks and signs a short noncached URL", async () => {
    env.S3_DIRECT_IMAGES = true;
    env.S3_PUBLIC_ENDPOINT = "https://storage.example.test";
    const post = vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    storage.createDownloadUrl.mockResolvedValueOnce("https://storage.example.test/signed-image");
    const response = await request(app).get(`/uploads/${"a".repeat(32)}.png?direct=1`);
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe("https://storage.example.test/signed-image");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(storage.createDownloadUrl).toHaveBeenCalledWith(`uploads/${"a".repeat(32)}.png`, 60, undefined, "no-store");
    expect(post.mock.invocationCallOrder[0]).toBeLessThan(storage.createDownloadUrl.mock.invocationCallOrder[0]!);
    expect(storage.getObject).not.toHaveBeenCalled();
  });

  it.each(["disabled", "no public endpoint", "proxy fallback", "signing error"])("keeps the image proxy available: %s", async (mode) => {
    env.S3_DIRECT_IMAGES = mode !== "disabled";
    env.S3_PUBLIC_ENDPOINT = mode === "no public endpoint" ? undefined : "https://storage.example.test";
    vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    if (mode === "signing error") storage.createDownloadUrl.mockRejectedValueOnce(new Error("Signing unavailable"));
    storage.getObject.mockResolvedValueOnce({
      Body: { transformToWebStream: () => Readable.toWeb(Readable.from([png])) }, ContentType: "image/png",
    });
    const response = await request(app).get(`/uploads/${"a".repeat(32)}.png${mode === "proxy fallback" ? "" : "?direct=1"}`);
    expect(response.status).toBe(200);
    expect(Buffer.compare(response.body, png)).toBe(0);
    expect(storage.getObject).toHaveBeenCalledOnce();
    if (mode !== "signing error") expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });

  it("does not treat a deleted object as a cache hit", async () => {
    vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValue(null);
    storage.getObject.mockRejectedValueOnce(Object.assign(new Error("Missing"), { name: "NoSuchKey" }));
    const response = await request(app).get(`/uploads/${"a".repeat(32)}.png`).set("If-None-Match", '"image-v1"');
    expect(response.status).toBe(404);
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("does not serve a hidden wallpaper even if it is still selected as a background", async () => {
    vi.spyOn(Post, "exists").mockResolvedValue(null);
    vi.spyOn(Wallpaper, "exists").mockResolvedValueOnce({ _id: new Types.ObjectId() }).mockResolvedValueOnce(null);
    const user = vi.spyOn(User, "exists").mockResolvedValue(null);
    vi.spyOn(Community, "exists").mockResolvedValue(null);
    storage.getObject.mockClear();

    const response = await request(app).get(`/uploads/${"b".repeat(32)}.png`);
    expect(response.status).toBe(404);
    expect(storage.getObject).not.toHaveBeenCalled();
    expect(user).toHaveBeenCalledWith({ avatarUrl: `/uploads/${"b".repeat(32)}.png` });
  });

  it("does not read files outside the upload folder", async () => {
    const res = await request(app).get(
      "/uploads/..%2f..%2fpackage.json",
    );

    expect(res.status).not.toBe(200);
    expect(storage.getObject).not.toHaveBeenCalled();
  });
});

describe("shared schemas for images", () => {
  it("accepts only our own upload paths", () => {
    const good = `/uploads/${"a".repeat(32)}.png`;

    expect(uploadUrlSchema.safeParse(good).success).toBe(true);
    expect(
      uploadUrlSchema.safeParse("https://evil.example/x.png").success,
    ).toBe(false);
    expect(
      uploadUrlSchema.safeParse("/uploads/../secret.png").success,
    ).toBe(false);
    expect(
      uploadUrlSchema.safeParse(`/uploads/${"a".repeat(32)}.svg`).success,
    ).toBe(false);
  });

  it("allows an image-only post but rejects an empty one", () => {
    const imageUrl = `/uploads/${"b".repeat(32)}.jpg`;

    expect(
      createPostSchema.safeParse({ content: "", imageUrl }).success,
    ).toBe(true);
    expect(
      createPostSchema.safeParse({ content: "hi" }).success,
    ).toBe(true);
    expect(
      createPostSchema.safeParse({ content: "   " }).success,
    ).toBe(false);
  });

  it("lets a profile update send only an avatar, or null to remove it", () => {
    const avatarUrl = `/uploads/${"c".repeat(32)}.webp`;

    expect(
      updateProfileSchema.safeParse({ avatarUrl }).success,
    ).toBe(true);
    expect(
      updateProfileSchema.safeParse({ avatarUrl: null }).success,
    ).toBe(true);
    expect(updateProfileSchema.safeParse({}).success).toBe(true);
  });
});

describe("custom site fonts", () => {
  it("requires authentication and rejects non-font files", async () => {
    expect((await request(app).post("/api/uploads/font")).status).toBe(401);
    const response = await request(app).post("/api/uploads/font").set(auth).attach("file", png, "fake.ttf");
    expect(response.status).toBe(400);
    expect(storage.uploadObject).not.toHaveBeenCalled();
  });

  it("stores a WOFF2 with a font MIME type and account-scoped path", async () => {
    const font = readFileSync(new URL("../../../../node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2", import.meta.url));
    const response = await request(app).post("/api/uploads/font").set(auth).attach("file", font, "font.woff2");
    expect(response.status).toBe(201);
    expect(response.body.url).toMatch(/^\/uploads\/507f1f77bcf86cd799439011-[a-f0-9]{32}\.woff2$/);
    expect(storage.uploadObject).toHaveBeenCalledWith(response.body.url.slice(1), font, "font/woff2");
    expect(fontUploadUrlSchema.safeParse(response.body.url).success).toBe(true);
    expect(updateAppearanceSchema.safeParse({ appearance: { font: response.body.url } }).success).toBe(true);
    expect(updateAppearanceSchema.safeParse({ appearance: { font: "https://example.org/font.woff2" } }).success).toBe(false);
  });
});
