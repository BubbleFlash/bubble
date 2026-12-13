import type { Request, Response } from "express";
import { communitySlugSchema } from "@commune/shared";
import { z } from "zod";
import { Community } from "../models/Community.js";
import { DevelopmentWidgetSettings } from "../models/DevelopmentWidgetSettings.js";
import { Post } from "../models/Post.js";
import { publicPostFilter } from "../services/postAccess.js";
import { badRequest, notFound } from "../utils/errors.js";

async function selectedCommunity() {
  const row = await DevelopmentWidgetSettings.findById("development-widget").lean();
  if (row?.community) return Community.findById(row.community).select("slug").lean();
  return row?.communitySlug ? Community.findOne({ slug: row.communitySlug }).select("slug").lean() : null;
}

export async function keepDevelopmentWidgetCommunity(slug: string) {
  const legacySelection = { _id: "development-widget", communitySlug: slug, community: null };
  if (!await DevelopmentWidgetSettings.exists(legacySelection)) return;
  const community = await Community.findOne({ slug }).select("_id").lean();
  if (community) await DevelopmentWidgetSettings.updateOne(legacySelection, { $set: { community: community._id } });
}

export async function settings(_req: Request, res: Response) {
  const community = await selectedCommunity();
  res.json({ communitySlug: community?.slug ?? "" });
}

export async function update(req: Request, res: Response) {
  const input = z.object({ communitySlug: z.union([z.literal(""), communitySlugSchema]) }).strict().safeParse(req.body);
  if (!input.success) throw badRequest("Invalid community address");
  const { communitySlug } = input.data;
  const community = communitySlug ? await Community.exists({ slug: communitySlug }) : null;
  if (communitySlug && !community) throw notFound("Community not found");
  await DevelopmentWidgetSettings.findByIdAndUpdate("development-widget", {
    $set: { communitySlug, community: community?._id ?? null },
  }, { upsert: true });
  await settings(req, res);
}

export async function latest(_req: Request, res: Response) {
  const community = await selectedCommunity();
  const post = community ? await Post.findOne({ community: community._id, ...publicPostFilter }).select("content createdAt").sort({ createdAt: -1, _id: -1 }).lean() : null;
  res.json({ post: post ? { id: String(post._id), content: post.content.slice(0, 200), truncated: post.content.length > 200, createdAt: post.createdAt.toISOString() } : null });
}

export async function updates(_req: Request, res: Response) {
  const community = await selectedCommunity();
  const posts = community ? await Post.find({ community: community._id, ...publicPostFilter }).select("content createdAt").sort({ createdAt: -1, _id: -1 }).limit(5).lean() : [];
  res.json({ posts: posts.map((post) => ({ id: String(post._id), content: post.content.slice(0, 200), createdAt: post.createdAt.toISOString() })) });
}
