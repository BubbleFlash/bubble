import { Schema, model } from "mongoose";

const schema = new Schema({
  _id: { type: String, default: "development-widget" },
  communitySlug: { type: String, default: "" },
  community: { type: Schema.Types.ObjectId, ref: "Community" },
});

export const DevelopmentWidgetSettings = model("DevelopmentWidgetSettings", schema);
