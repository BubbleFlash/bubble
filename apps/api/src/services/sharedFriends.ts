import { Types, type PipelineStage } from "mongoose";
import type { SocialPreviewDTO } from "@commune/shared";
import { Follow } from "../models/Follow.js";
import { Membership } from "../models/Membership.js";
import { User } from "../models/User.js";
import { usableAccountFilter } from "./restrictions.js";

type Target = { user: Types.ObjectId } | {
  community: Types.ObjectId;
  creator: Types.ObjectId;
  hiddenTeam?: Types.ObjectId[] | null;
  departingMemberships?: Types.ObjectId[] | null;
};

/** Match a single indexed edge per candidate, even with legacy duplicate follows. */
function follows(field: "follower" | "following", id: Types.ObjectId): PipelineStage[] {
  return [
    { $lookup: {
      from: Follow.collection.name, localField: "_id", foreignField: field, as: "edge",
      pipeline: [{ $match: { [field === "follower" ? "following" : "follower"]: id } }, { $limit: 1 }],
    } },
    { $match: { "edge.0": { $exists: true } } },
  ];
}

export async function sharedFriends(viewerId: string, target: Target) {
  const viewer = new Types.ObjectId(viewerId);
  // Start with the viewer's connections, never with the whole audience of a popular group.
  const pipeline: PipelineStage[] = [
    { $match: { follower: viewer, following: { $ne: viewer } } },
    { $group: { _id: "$following" } },
    ...follows("follower", viewer),
  ];
  if ("user" in target) {
    pipeline.push({ $match: { _id: { $ne: target.user } } },
      ...follows("following", target.user), ...follows("follower", target.user));
  } else {
    pipeline.push(
      { $match: { _id: { $nin: target.hiddenTeam ?? [] } } },
      { $lookup: {
        from: Membership.collection.name, localField: "_id", foreignField: "user", as: "membership",
        pipeline: [{ $match: { community: target.community, _id: { $nin: target.departingMemberships ?? [] } } }, { $limit: 1 }],
      } },
      { $match: { $or: [{ _id: target.creator }, { "membership.0": { $exists: true } }] } },
    );
  }
  const [result] = await Follow.aggregate<NonNullable<SocialPreviewDTO["shared"]>>([
    ...pipeline,
    { $lookup: {
      from: User.collection.name, localField: "_id", foreignField: "_id", as: "person",
      pipeline: [
        { $match: { ...usableAccountFilter(), ...("user" in target ? { friendsVisibility: { $ne: "only_me" } } : {}) } },
        { $project: { _id: 0, username: 1, displayName: 1, avatarUrl: 1 } },
      ],
    } },
    { $unwind: "$person" },
    { $facet: {
      friends: [{ $sort: { _id: 1 } }, { $limit: 3 }, { $replaceRoot: { newRoot: "$person" } }],
      totals: [{ $count: "count" }],
    } },
    { $project: { friends: 1, count: { $first: "$totals.count" } } },
  ]);
  return result?.count ? result : undefined;
}
