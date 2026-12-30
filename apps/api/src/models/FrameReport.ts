import { Schema, model } from "mongoose";
import { REPORT_REASONS, REPORT_STATUSES } from "@commune/shared";
import { moderationFields } from "./moderationFields.js";

const schema = new Schema({
  ...moderationFields,
  author: { type: Schema.Types.ObjectId, ref: "User", required: true },
  imageId: { type: String, required: true },
  reporter: { type: Schema.Types.ObjectId, ref: "User", required: true },
  reason: { type: String, enum: [...REPORT_REASONS], required: true },
  details: { type: String, default: "", maxlength: 300 },
  status: { type: String, enum: [...REPORT_STATUSES], default: "open" },
  decision: String,
  resolvedBy: { type: Schema.Types.ObjectId, ref: "User" },
  resolvedAt: Date,
}, { timestamps: { createdAt: true, updatedAt: false } });

schema.index({ imageId: 1, reporter: 1 }, { unique: true });
schema.index({ status: 1, _id: -1 });
export const FrameReport = model("FrameReport", schema);
