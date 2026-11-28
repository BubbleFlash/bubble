import { Schema, model } from "mongoose";
import { GAME_CATALOG_HELP_MAX_LENGTH } from "@commune/shared";

const game = new Schema({
  id: String,
  name: { type: String, required: true },
  url: { type: String, required: true },
  logoUrl: { type: String, default: null },
}, { _id: false });

export const GameCatalog = model("GameCatalog", new Schema({
  _id: String,
  revision: Number,
  helpText: { type: String, maxlength: GAME_CATALOG_HELP_MAX_LENGTH },
  items: { type: [game], default: [] },
}));
