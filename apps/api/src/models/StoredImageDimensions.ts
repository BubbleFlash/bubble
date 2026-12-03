import { Schema, model } from "mongoose";
import type { ImageDimensions } from "@commune/shared";

type StoredImageDimensions = ImageDimensions & { _id: string };

// Upload URLs are immutable and identify the same object for every content reference.
export const StoredImageDimensions = model("StoredImageDimensions", new Schema<StoredImageDimensions>({
  _id: { type: String, required: true },
  width: { type: Number, required: true },
  height: { type: Number, required: true },
}));
