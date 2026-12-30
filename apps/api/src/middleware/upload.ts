import type { RequestHandler } from "express";
import multer from "multer";
import { MAX_FRAME_BYTES, MAX_FONT_BYTES, MAX_IMAGE_BYTES } from "@commune/shared";
import { badRequest } from "../utils/errors.js";

// Files are held in memory (max 10 MB) so their real type can be checked before anything
// is written to disk.
const parser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES + 1, files: 1 },
}).single("file");

const frameParser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FRAME_BYTES + 1, files: 1, fields: 1, fieldSize: 10 * 1024 },
}).single("file");

// The image and appearance changes are applied in a single profile write.
export const parseFrameUpload: RequestHandler = (req, res, next) => {
  frameParser(req, res, (error: unknown) => {
    if (error || !req.file || typeof req.body?.settings !== "string") {
      return next(badRequest("Выберите файл рамки до 5 МБ."));
    }
    try {
      req.body = JSON.parse(req.body.settings);
    } catch {
      return next(badRequest("Некорректные настройки рамки."));
    }
    next();
  });
};

const fontParser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FONT_BYTES, files: 1, fields: 0 },
}).single("file");

/** Parses one multipart "file" field into req.file and turns multer errors into 400s. */
export const parseImageUpload: RequestHandler = (req, res, next) => {
  parser(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const message =
        err.code === "LIMIT_FILE_SIZE" ? "Image must be 10 MB or smaller" : "Invalid upload";
      return next(badRequest(message));
    }
    next(err);
  });
};

export const parseFontUpload: RequestHandler = (req, res, next) => {
  fontParser(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      return next(badRequest(error.code === "LIMIT_FILE_SIZE" ? "Font must be 2 MB or smaller" : "Invalid upload"));
    }
    next(error);
  });
};
