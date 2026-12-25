import { model, Schema } from "mongoose";

// Immutable captions can be copied into user projections without a join on every feed read.
export const Badge = model("Badge", new Schema({
  caption: { type: String, required: true, maxlength: 200 },
  deleting: { type: Boolean, select: false },
  icon: { type: Buffer, required: true, select: false },
}));
