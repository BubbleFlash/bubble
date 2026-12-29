import type { Request, Response } from "express";
import { avatarFrameImageId, type ImagePreviewKind, type UploadResponse } from "@commune/shared";
import { User } from "../models/User.js";
import { getObject } from "../services/storageService.js";
import { frameKey } from "../services/avatarFrame.js";
import { confirmDirectUpload, createUploadTicket, saveFont, saveImage } from "../services/uploadService.js";
import { badRequest, notFound } from "../utils/errors.js";
import { detectImageType } from "../utils/images.js";

export async function storeUploadedImage(file: Request['file'], kind?: ImagePreviewKind) {
  if (!file) throw badRequest("No file uploaded");

  const ext = detectImageType(file.buffer);
  if (!ext) throw badRequest("Only PNG, JPEG, GIF and WebP images are allowed");

  return saveImage(file.buffer, ext, kind);
}

export async function upload(req: Request, res: Response) {
  const kind = req.query.preview;
  const body: UploadResponse = { url: await storeUploadedImage(req.file, kind === "post" || kind === "avatar" ? kind : undefined) };
  res.status(201).json(body);
}

/** POST /uploads/sign: how should this browser upload? (direct to storage, or through the API) */
export async function sign(_req: Request, res: Response) {
  res.set("Cache-Control", "no-store");
  res.json(createUploadTicket());
}

/** POST /uploads/complete: confirm a direct upload and get the reference to store on the post. */
export async function complete(req: Request, res: Response) {
  const { id, format } = req.body as { id: string; format: string };
  const body: UploadResponse = { url: await confirmDirectUpload(id, format) };
  res.status(201).json(body);
}

export async function avatarFrame(req: Request, res: Response) {
  const id = avatarFrameImageId.safeParse(req.params.id).data;
  if (!id || !await User.exists({ "avatarFrame.imageId": id, deletionExpiresAt: null, anonymizedAt: null })) {
    throw notFound();
  }
  const still = id.endsWith("-a") && req.query.still === "1";
  // A new upload always gets a fresh ID. Recheck the active reference before returning 304.
  res.set("Cache-Control", "private, no-cache").set("ETag", '"' + id + (still ? "-still" : "") + '"');
  if (req.fresh) return res.status(304).end();
  const { Body } = await getObject(frameKey(id, still)).catch((error: unknown) => {
    // The owner may have replaced the frame between the lookup and the storage read.
    if (error instanceof Error && (error.name === "NoSuchKey" || error.name === "NotFound")) throw notFound();
    throw error;
  });
  if (!Body) throw notFound();
  res.type("image/webp").send(Buffer.from(await Body.transformToByteArray()));
}

export async function uploadFont(req: Request, res: Response) {
  if (!req.file) throw badRequest("No file uploaded");
  const body: UploadResponse = { url: await saveFont(req.userId!, req.file.buffer) };
  res.status(201).json(body);
}
