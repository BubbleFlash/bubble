import sharp from "sharp";
import { allAnimatedPreviewWidths, animatedPreviewWidths, MAX_IMAGE_BYTES } from "@commune/shared";

const maxPixels = 60_000_000;
const maxRawPixels = 20_000_000;
const minDelay = 40;

/** Combine fast frames without changing the duration of a cycle or shortening a hold. */
function framePlan(delays: number[], gif: boolean) {
  const frames: number[] = [];
  const delay: number[] = [];
  for (const [index, duration] of delays.entries()) {
    // Browsers display GIF delays of zero or one centisecond as 100 ms.
    const ms = gif && duration < 20 ? 100 : duration;
    const last = delay.length - 1;
    if (last >= 0 && delay[last]! < minDelay && ms < minDelay) delay[last]! += ms;
    else {
      frames.push(index);
      delay.push(ms);
    }
  }
  return { frames, delay };
}

/** A derivative only. Never replace the original or flatten an animation. */
export async function animatedPreview(buffer: Buffer, target: number): Promise<Buffer | undefined> {
  if (!allAnimatedPreviewWidths.includes(target) || buffer.length > MAX_IMAGE_BYTES) return;
  const image = sharp(buffer, { animated: true, limitInputPixels: maxPixels });
  const meta = await image.metadata();
  const pages = meta.pages ?? 1;
  if ((meta.format !== "gif" && meta.format !== "webp") || !meta.pageHeight || pages < 2 || pages > 1000 ||
      meta.width * meta.height > maxPixels || meta.delay?.length !== pages) return;
  const avatar = animatedPreviewWidths.avatar.some(width => width === target);
  const side = Math.min(meta.width, meta.pageHeight);
  if (avatar && meta.width !== meta.pageHeight) {
    image.extract({ left: Math.floor((meta.width - side) / 2), top: Math.floor((meta.pageHeight - side) / 2),
      width: side, height: side });
  }

  const plan = framePlan(meta.delay, meta.format === "gif");
  const reduce = plan.frames.length > 1 && plan.frames.length < pages;
  const aspect = avatar ? 1 : meta.width / meta.pageHeight;
  const width = Math.min(target, avatar ? side : meta.width);
  const pixels = width * Math.max(1, Math.round(width / aspect)) * pages;
  // Limit the raw strip needed for temporal sampling. Never lower spatial quality to fit it.
  const sample = reduce && pixels <= maxRawPixels;
  image.resize({ width, withoutEnlargement: true }).timeout({ seconds: 12 });
  let encoder = image;
  if (sample) {
    // Resize composited frames first, then compact the selected RGBA frames in place.
    const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const pageHeight = info.height / pages;
    if (!Number.isInteger(pageHeight) || info.channels !== 4) return;
    const stride = info.width * pageHeight * 4;
    for (const [i, source] of plan.frames.entries()) {
      if (i !== source) data.copyWithin(i * stride, source * stride, (source + 1) * stride);
    }
    const length = plan.frames.length;
    encoder = sharp(data.subarray(0, length * stride), {
      raw: { channels: 4, width: info.width, height: pageHeight * length, pageHeight },
    });
  }
  const delay = sample ? plan.delay : meta.delay;
  const bytes = await encoder.webp({
    quality: 85, alphaQuality: 100, effort: 3, loop: meta.loop, delay,
  }).timeout({ seconds: 12 }).toBuffer();
  if (bytes.length >= buffer.length) return;
  // Encoders can merge identical frames. Reject an accidentally static result.
  const output = await sharp(bytes, { animated: true, limitInputPixels: maxPixels }).metadata();
  const duration = (times: number[]) => times.reduce((sum, ms) => sum + ms, 0);
  if ((output.pages ?? 1) < 2 || output.loop !== meta.loop || !output.delay ||
      duration(output.delay) !== duration(delay)) return;
  return bytes;
}
