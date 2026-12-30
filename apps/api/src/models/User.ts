import { DISPLAY_NAME_MAX_LENGTH, MAX_FRAME_OFFSET, MAX_FRAME_SCALE, MIN_FRAME_SCALE, musicSettingsSchema, profileFields, SITE_ROLES } from "@commune/shared";
import { moderationFields } from "./moderationFields.js";
import { Schema, model } from "mongoose";
import type { InferSchemaType } from "mongoose";

const badgeSchema = new Schema({
  id: { type: String, required: true },
  caption: { type: String, required: true },
}, { _id: false });

const userSchema = new Schema(
  {
    username: { type: String, required: true, trim: true, minlength: 3, maxlength: 24 },
    registrationUsernameProtected: { type: Boolean, select: false },
    email: { type: String, required: true, lowercase: true, trim: true, unique: true },
    passwordHash: { type: String, required: true, select: false },
    displayName: { type: String, trim: true, maxlength: DISPLAY_NAME_MAX_LENGTH },
    bio: { type: String, default: "", maxlength: 160 },
    bannerUrl: { type: String, index: true, sparse: true },
    details: {
      type: new Schema({
        birthday: { type: new Schema({ date: String, showYear: Boolean }, { _id: false }) },
        extra: { type: [new Schema({ label: String, text: String, section: String }, { _id: false })], default: undefined },
        fields: Object.fromEntries(Object.keys(profileFields).map(field => [field, { type: String, maxlength: 300 }])),
        links: [new Schema({ service: String, label: String, url: String }, { _id: false })],
      }, { _id: false, minimize: false }),
      select: false,
    },
    profileStatus: { type: new Schema({ text: { type: String, required: true }, expiresAt: Date }, { _id: false }), select: false },
    showNowPlaying: { type: Boolean, default: true },
    badges: { type: [badgeSchema], default: undefined, select: false },
    hiddenBadgeIds: { type: [String], default: undefined, select: false },
    nicknameBadge: { type: badgeSchema, default: undefined },
    pinnedPost: { type: Schema.Types.ObjectId, ref: "Post" },
    mutedUsers: { type: [Schema.Types.ObjectId], default: undefined },
    mutedCommunities: { type: [Schema.Types.ObjectId], default: undefined },
    avatarUrl: { type: String, default: null, index: true, sparse: true },
    avatarFrame: {
      type: new Schema({
        imageId: { type: String },
        placement: {
          type: new Schema({
            scale: { type: Number, required: true, min: MIN_FRAME_SCALE, max: MAX_FRAME_SCALE },
            x: { type: Number, required: true, min: -MAX_FRAME_OFFSET, max: MAX_FRAME_OFFSET },
            y: { type: Number, required: true, min: -MAX_FRAME_OFFSET, max: MAX_FRAME_OFFSET },
          }, { _id: false }),
          default: undefined,
        },
        effect: { type: String, enum: ["none", "glow", "pulse"], required: true },
        color: { type: String, required: true, match: /^#[0-9a-f]{6}$/ },
        intensity: { type: Number, required: true, min: 1, max: 5 },
      }, { _id: false }),
      default: undefined,
    },
    shareProfileAppearance: { type: Boolean },
    hideProfileFonts: { type: Boolean },
    profileAppearanceVisibility: { type: String, enum: ["everyone", "friends", "only_me"] },
    appearance: {
      backgroundUrl: { type: String, index: true, sparse: true },
      primaryColor: { type: String },
      accentColor: { type: String },
      windowOpacity: { type: Number },
      font: { type: String },
    },
    ...moderationFields,
    moderationRevision: { type: Number, default: 0 },
    sessionVersion: { type: Number, default: 0 },
    credentialsChangedAt: Date,
    deletionExpiresAt: { type: Date, index: true, sparse: true },
    anonymizedAt: Date,
    deletionCleanupPending: { type: Boolean, index: true, sparse: true },
    pendingEmail: {
      type: new Schema({
        address: { type: String, required: true },
        tokenHash: { type: String, required: true },
        expiresAt: { type: Date, required: true },
        sessionVersion: { type: Number, required: true },
      }, { _id: false }),
      default: undefined,
    },
    accountRestriction: { reason: String, until: Date },
    publishingRestriction: { reason: String, until: Date },
    role: { type: String, enum: [...SITE_ROLES], default: "user" },
    banned: { type: Boolean, default: false },
    friendsVisibility: {
      type: String,
      enum: ["everyone", "friends", "only_me"],
      default: "everyone",
    },
    // Google account id ("sub"). Unset for password-only accounts, so the unique index is sparse.
    googleId: { type: String, unique: true, sparse: true },
    // Commune Plus access runs until this moment. Set by the payment webhook and checked
    // against the clock, so access ends on time even if a cancellation webhook is missed.
    plusUntil: { type: Date, default: null },
    emailVerified: { type: Boolean, default: false },
    registrationPending: { type: Boolean, default: false },
    // Which push notifications this person wants (they can still be turned off per device).
    pushMessages: { type: Boolean, default: true },
    pushSocial: { type: Boolean, default: true },
    notificationPreferences: {
      follow: { visible: Boolean, sound: Boolean },
      like: { visible: Boolean, sound: Boolean },
      comment: { visible: Boolean, sound: Boolean },
      repost: { visible: Boolean, sound: Boolean },
    },
    musicLibraryVisibility: { type: String, enum: musicSettingsSchema.shape.visibility.options, default: "everyone" },
    // Brute-force protection: consecutive wrong passwords, and the end of a temporary lock.
    failedLogins: { type: Number, default: 0, select: false },
    lockUntil: { type: Date, default: null, select: false },
  },
  { timestamps: true },
);

export const usernameCollation = { locale: "en", strength: 2 };
const registrationUsernameIndex = { username: 1, registrationUsernameProtected: 1 } as const;
const registrationUsernameIndexOptions = {
  name: "unique_registered_username",
  unique: true,
  collation: usernameCollation,
  partialFilterExpression: { registrationUsernameProtected: true },
};

// The partial index can be built even when older accounts already share a username.
userSchema.index({ "avatarFrame.imageId": 1 }, { sparse: true });
userSchema.index({ "badges.id": 1 }, { sparse: true });
userSchema.index(registrationUsernameIndex, registrationUsernameIndexOptions);
userSchema.index({ username: 1 }, { unique: true, collation: usernameCollation });
userSchema.index({ "pendingEmail.tokenHash": 1 }, { unique: true, sparse: true });

export type UserDoc = InferSchemaType<typeof userSchema>;
export const User = model("User", userSchema);

export function usernameTaken(username: string, exceptId?: string) {
  return User.exists({ username, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).collation(usernameCollation);
}

let indexReady: Promise<string> | undefined;

export function ensureRegistrationUsernameIndex() {
  indexReady ??= User.collection.createIndex(registrationUsernameIndex, registrationUsernameIndexOptions).catch((error: unknown) => {
    indexReady = undefined;
    throw error;
  });
  return indexReady;
}
