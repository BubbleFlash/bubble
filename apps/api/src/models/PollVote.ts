import { Schema, model } from "mongoose";
import { POLL_MAX_OPTIONS } from "@commune/shared";

const schema = new Schema({
  // The primary key guarantees one vote per account even before secondary indexes are ready.
  _id: { type: String, required: true },
  kind: { type: String, enum: ["post", "message"], required: true },
  target: { type: Schema.Types.ObjectId, required: true },
  user: { type: Schema.Types.ObjectId, required: true },
  option: { type: Number, min: 0, max: POLL_MAX_OPTIONS - 1 },
  options: { type: [Number], default: undefined },
});
schema.index({ kind: 1, target: 1, _id: 1 });

export const PollVote = model("PollVote", schema);
