import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { MAX_FRAME_BYTES } from "@commune/shared";
import { prepareFrame } from "../services/avatarFrame.js";

function drawing(side: number, pages = 1) {
  const pixels = Buffer.alloc(side * side * pages * 4);
  for (let i = 0; i < pages; i++) {
    const start = i * side * side * 4;
    for (let x = 0; x < side; x++) {
      pixels[start + x * 4 + i % 2] = 255;
      pixels[start + x * 4 + 3] = 255;
    }
  }
  return sharp(pixels, { raw: { width: side, height: side * pages, pageHeight: side, channels: 4 } });
}

describe("avatar frame processing", () => {
  it.each(["gif", "webp"] as const)("preserves animation and a still for %s", async format => {
    const source = await drawing(180, 3)[format]({ delay: [80, 120, 160] }).toBuffer();
    const { webp, still } = await prepareFrame(source);
    expect(await sharp(webp, { animated: true }).metadata()).toMatchObject({
      format: "webp", width: 144, pageHeight: 144, pages: 3, delay: [80, 120, 160], hasAlpha: true,
    });
    expect(await sharp(still).metadata()).toMatchObject({ width: 144, height: 144 });
  });

  it("accepts static PNG and WebP and the frame count boundary", async () => {
    for (const source of [await drawing(1024).png().toBuffer(), await drawing(64).webp().toBuffer()]) {
      const result = await prepareFrame(source);
      expect(result.still).toBeUndefined();
      expect((await sharp(result.webp).metadata()).hasAlpha).toBe(true);
    }
    await expect(prepareFrame(await drawing(8, 100).gif().toBuffer())).resolves.toHaveProperty("still");
    await expect(prepareFrame(await drawing(8, 101).webp().toBuffer())).rejects.toMatchObject({ status: 400 });
  });

  it("rejects unsafe, oversized, malformed, opaque, empty or non-square inputs", async () => {
    for (const source of [
      Buffer.from("<svg/>"), Buffer.from("GIF89a"), Buffer.alloc(MAX_FRAME_BYTES + 1),
      await drawing(16).jpeg().toBuffer(),
      await drawing(1025).png().toBuffer(),
      await drawing(64).resize(64, 32).png().toBuffer(),
      await sharp({ create: { width: 16, height: 16, channels: 4, background: "red" } }).png().toBuffer(),
      await sharp({ create: { width: 16, height: 16, channels: 4, background: "#00000000" } }).png().toBuffer(),
    ]) await expect(prepareFrame(source)).rejects.toMatchObject({ status: 400 });
  });
});
