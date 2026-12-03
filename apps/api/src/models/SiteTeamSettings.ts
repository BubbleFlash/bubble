import { Schema, model } from "mongoose";
import { SITE_TEAM_CONTRIBUTION_MAX_LENGTH, SITE_TEAM_DEFAULT_ORDER, SITE_TEAM_NOTE_MAX_LENGTH, type SiteTeamGroup } from "@commune/shared";

const memberList = { type: [{ type: Schema.Types.ObjectId, ref: "User" }], default: [] };
const titleFields = Object.fromEntries(SITE_TEAM_DEFAULT_ORDER.map((key) => [key, String])) as Record<SiteTeamGroup, StringConstructor>;
const titlesSchema = new Schema(titleFields, { _id: false });
const participantSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true },
  primaryRole: { type: String, enum: SITE_TEAM_DEFAULT_ORDER, default: null },
  additionalRoles: { type: [String], enum: SITE_TEAM_DEFAULT_ORDER, default: [] },
  contribution: { type: String, maxlength: SITE_TEAM_CONTRIBUTION_MAX_LENGTH, default: "" },
  hidden: { type: Boolean, default: false },
}, { _id: false });

const schema = new Schema({
  _id: { type: String, default: "site-team" },
  developers: memberList,
  artists: memberList,
  testers: memberList,
  founders: memberList,
  acknowledgements: memberList,
  participants: { type: [participantSchema], default: undefined },
  order: { type: [String], enum: SITE_TEAM_DEFAULT_ORDER, default: undefined },
  titles: { type: titlesSchema, default: undefined },
  note: { type: String, maxlength: SITE_TEAM_NOTE_MAX_LENGTH },
}, { timestamps: true });

export const SiteTeamSettings = model("SiteTeamSettings", schema);
