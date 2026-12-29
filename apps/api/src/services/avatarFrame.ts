import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { FRAME_FORMATS, MAX_FRAME_BYTES, MAX_FRAME_PAGES, MAX_FRAME_SIDE } from "@commune/shared";
import { logger } from "../config/logger.js";
import { AppError, badRequest } from "../utils/errors.js";
import { detectImageType } from "../utils/images.js";
import { deleteObject, uploadObject } from "./storageService.js";

export const frameKey = (id: string, still = false) => `avatar-frames/${id}${still ? "-still" : ""}.webp`;

export async function deleteFrameImage(id?: string | null) {
  if (!id) return;
  try {
    await Promise.all([deleteObject(frameKey(id)), id.endsWith("-a") && deleteObject(frameKey(id, true))]);
  } catch (err) {
    logger.warn({ err }, "Could not delete detached avatar frame");
  }
}

let active = 0;

// Decode only after checking the header. Keep the rendered pixels bounded even for long animations.
export async function prepareFrame(bytes: Buffer) {
  if (bytes.length > MAX_FRAME_BYTES) throw badRequest("Максимальный размер рамки — 5 МБ.");
  const type = detectImageType(bytes);
  if (!FRAME_FORMATS.some(format => format === "image/" + type) || (type === "png" && bytes.includes("acTL"))) {
    throw badRequest("Выберите статичный PNG, WebP или GIF.");
  }
  if (active >= 2) throw new AppError(503, "Обработка рамок занята. Попробуйте ещё раз.");
  active++;
  try {
    const limitInputPixels = MAX_FRAME_SIDE ** 2 * MAX_FRAME_PAGES;
    const image = sharp(bytes, { animated: true, limitInputPixels, failOn: "warning" });
    const meta = await image.metadata();
    const pages = meta.pages ?? 1;
    if (pages > MAX_FRAME_PAGES || meta.width !== (meta.pageHeight ?? meta.height) || meta.width > MAX_FRAME_SIDE) {
      throw badRequest("Нужна квадратная рамка до 1024 × 1024 пикселей и до 100 кадров.");
    }
    if (!meta.hasAlpha) throw badRequest("У рамки должен быть прозрачный фон.");
    const webp = await image.resize({ width: 144, withoutEnlargement: true }).webp({ quality: 90 }).toBuffer();
    const { data, info } = await sharp(webp, { animated: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const stride = info.width ** 2 * info.channels;
    let visible = false;
    for (let start = 0; start < data.length; start += stride) {
      let transparent = false;
      for (let i = start + info.channels - 1; i < start + stride; i += info.channels) {
        if (data[i]! < 255) transparent = true;
        if (data[i]! > 0) visible = true;
      }
      if (!transparent) throw badRequest("У каждого кадра должен быть прозрачный фон.");
    }
    if (!visible) throw badRequest("Рамка полностью прозрачна.");
    const still = pages > 1 ? await sharp(webp).webp({ quality: 90 }).toBuffer() : undefined;
    return { webp, still };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw badRequest("Не удалось прочитать рамку. Проверьте формат, размеры и количество кадров.");
  } finally {
    active--;
  }
}

export async function saveFrameImage(bytes: Buffer) {
  const { webp, still } = await prepareFrame(bytes);
  const id = randomBytes(16).toString("hex") + (still ? "-a" : "");
  try {
    await uploadObject(frameKey(id), webp, "image/webp");
    if (still) await uploadObject(frameKey(id, true), still, "image/webp");
    return id;
  } catch (error) {
    await deleteFrameImage(id);
    throw error;
  }
}
