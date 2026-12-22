import { Schema, model } from "mongoose";

const userBlockSchema = new Schema({
  _id: { type: String, required: true },
  blocker: { type: Schema.Types.ObjectId, required: true },
  blocked: { type: Schema.Types.ObjectId, required: true },
}, { timestamps: true });
userBlockSchema.index({ blocker: 1, blocked: 1 });
userBlockSchema.index({ blocked: 1, blocker: 1 });
export const UserBlock = model("UserBlock", userBlockSchema);

const communityBanSchema = new Schema({
  _id: { type: String, required: true },
  community: { type: Schema.Types.ObjectId, required: true },
  user: { type: Schema.Types.ObjectId, required: true },
  actor: { type: Schema.Types.ObjectId, required: true },
  until: { type: Date, default: null },
  reason: String,
  pendingRemoval: Boolean,
}, { timestamps: true });
communityBanSchema.index({ community: 1, until: 1 });
communityBanSchema.index({ user: 1, community: 1 });
export const CommunityBan = model("CommunityBan", communityBanSchema);
