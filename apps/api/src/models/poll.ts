import { Schema } from "mongoose";
import { POLL_QUESTION_MAX_LENGTH, POLL_OPTION_MAX_LENGTH, pollInputSchema } from "@commune/shared";

export const pollSchema = new Schema({
  question: { type: String, required: true, maxlength: POLL_QUESTION_MAX_LENGTH },
  options: { type: [{ type: String, maxlength: POLL_OPTION_MAX_LENGTH }], required: true },
  multiple: Boolean,
  anonymous: Boolean,
  allowRevote: Boolean,
  durationMinutes: Number,
  resultsVisibility: { type: String, enum: ["always", "afterVote", "afterClose"] },
  closesAt: Date,
  closedAt: Date,
}, { _id: false });

pollSchema.pre("validate", function () {
  if (!pollInputSchema.safeParse({ question: this.question, options: this.options }).success) {
    this.invalidate("options", "Invalid poll");
  }
});
