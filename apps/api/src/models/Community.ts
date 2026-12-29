import { Schema, model } from "mongoose";
import { communityRoleSchema } from "@commune/shared";

const communitySchema = new Schema(
  {
    // URL-safe, lowercase, unique: /c/<slug>
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    slugProtected: { type: Boolean, select: false },
    name: { type: String, required: true, trim: true, maxlength: 48 },
    description: { type: String, default: "", maxlength: 280 },
    avatarUrl: { type: String, default: null, index: true, sparse: true },
    bannerUrl: { type: String, index: true, sparse: true },
    pinnedPost: { type: Schema.Types.ObjectId, ref: "Post" },
    creator: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    // Keys are Membership ids, so rejoining never inherits a previous grant.
    managers: {
      type: Map,
      of: { type: String, enum: ["admin", "editor"] },
      default: undefined,
    },
    managerNotes: { type: Map, of: String, default: undefined },
    hiddenTeam: { type: [Schema.Types.ObjectId], default: undefined },
    permissions: {
      publish: { type: String, enum: communityRoleSchema.options },
      managePosts: { type: String, enum: communityRoleSchema.options },
      editAppearance: { type: String, enum: communityRoleSchema.options },
      manageBans: { type: String, enum: ["editor", "admin", "owner"] },
    },
    accessVersion: Number,
    departingMemberships: { type: [Schema.Types.ObjectId], default: undefined },
    // Kept in step with Membership rows (like likeCount on posts) so lists need no counting.
    memberCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);

// "Most popular first" lists.
communitySchema.index({ memberCount: -1, _id: -1 });

// Existing duplicate addresses must stay editable while new claims are protected.
const slugIndex = { slug: 1, slugProtected: 1 } as const;
const slugIndexOptions = {
  name: "unique_protected_community_slug",
  unique: true,
  partialFilterExpression: { slugProtected: true },
};
communitySchema.index(slugIndex, slugIndexOptions);

export const Community = model("Community", communitySchema);

let slugIndexReady: Promise<string> | undefined;

export function ensureCommunitySlugIndex() {
  slugIndexReady ??= Community.collection.createIndex(slugIndex, slugIndexOptions).catch((error: unknown) => {
    slugIndexReady = undefined;
    throw error;
  });
  return slugIndexReady;
}
