import type { Request, Response } from "express";
import { z } from "zod";
import { siteDefaults } from "../content/siteDefaults.js";
import { SiteContent } from "../models/SiteContent.js";
import { SiteTeamSettings } from "../models/SiteTeamSettings.js";
import { User } from "../models/User.js";
import { accountRestriction } from "../services/restrictions.js";
import { badRequest, conflict } from "../utils/errors.js";
import { isPlusActive } from "../utils/plan.js";
import {
  SITE_TEAM_DEFAULT_ORDER,
  SITE_TEAM_DEFAULT_TITLES,
  SITE_TEAM_DEFAULT_NOTE,
  SITE_TEAM_NOTE_MAX_LENGTH,
  SITE_TEAM_MANUAL_GROUPS,
  SITE_TEAM_CONTRIBUTION_MAX_LENGTH,
  usernameSchema,
  type PublicSiteTeamDTO,
  type SiteTeamGroup,
  type SiteTeamLayout,
  type SiteTeamEditorParticipant,
  type SiteTeamSettingsDTO,
} from "@commune/shared";

const fields = { rules: z.string().trim().min(1).max(30000), benefits: z.string().trim().min(1).max(30000), principles: z.string().trim().min(1).max(30000), about: z.string().trim().min(1).max(30000) };
const schema = z.object(fields).strict();
// Older descriptions embedded a second, static team list. Team membership now comes from accounts.
const withoutLegacyTeam = (text: string) => text.replace(/(^|\n)Наша команда\r?\n[\s\S]*?(?=\nПрисоединяйся к разработке(?:\r?\n|$))/, "$1");

export async function getContent(_req: Request, res: Response) {
  const content = await SiteContent.findById("site-content").lean();
  res.set("Cache-Control", "no-store").json({
    rules: content?.rules ?? siteDefaults.rules,
    benefits: content?.benefits ?? siteDefaults.benefits,
    principles: content?.principles ?? siteDefaults.principles,
    about: withoutLegacyTeam(content?.about ?? siteDefaults.about),
  });
}

export async function updateContent(req: Request, res: Response) {
  const input = schema.safeParse(req.body);
  if (!input.success) throw badRequest("Invalid input");
  const updated = { ...input.data, about: withoutLegacyTeam(input.data.about) };
  await SiteContent.findByIdAndUpdate("site-content", { $set: updated }, { upsert: true, runValidators: true });
  res.set("Cache-Control", "no-store").json(updated);
}

type ManualGroup = (typeof SITE_TEAM_MANUAL_GROUPS)[number];

function manualGroups<T>(map: (key: ManualGroup) => T) {
  return Object.fromEntries(SITE_TEAM_MANUAL_GROUPS.map((key) => [key, map(key)])) as Record<ManualGroup, T>;
}

function teamLayout(config: {
  order?: string[] | null;
  titles?: Partial<Record<SiteTeamGroup, string | null>> | null;
  note?: string | null;
} | null): SiteTeamLayout {
  const savedOrder = (config?.order ?? []).filter((key): key is SiteTeamGroup => SITE_TEAM_DEFAULT_ORDER.includes(key as SiteTeamGroup));
  const titles: SiteTeamLayout["titles"] = { ...SITE_TEAM_DEFAULT_TITLES };
  for (const key of SITE_TEAM_DEFAULT_ORDER) {
    const savedTitle = config?.titles?.[key];
    if (savedTitle) titles[key] = savedTitle;
  }
  return { order: [...new Set([...savedOrder, ...SITE_TEAM_DEFAULT_ORDER])], titles, note: config?.note ?? SITE_TEAM_DEFAULT_NOTE };
}

const automaticGroups = { admin: "administrators", moderator: "moderators", juniorModerator: "juniorModerators" } as const;
const teamGroup = z.enum(SITE_TEAM_DEFAULT_ORDER);
const isTeamGroup = (key: string): key is SiteTeamGroup => teamGroup.safeParse(key).success;
type RosterRow = SiteTeamEditorParticipant & { accountId: string; displayName: string };

async function loadTeam() {
  const config = await SiteTeamSettings.findById("site-team").lean();
  const layout = teamLayout(config);
  const manual = manualGroups((key) => config?.[key] ?? []);
  const ids = [...Object.values(manual).flat(), ...(config?.participants?.map((row) => row.user) ?? [])];
  const users = await User.find({
    $or: [
      { role: { $in: Object.keys(automaticGroups) }, deletionExpiresAt: null, anonymizedAt: null },
      { _id: { $in: ids } },
    ],
  }).select("username displayName avatarUrl avatarFrame nicknameBadge plusUntil role banned accountRestriction deletionExpiresAt anonymizedAt")
    .sort({ username: 1, _id: 1 }).lean();
  const byId = new Map(users.map((user) => [String(user._id), user]));
  const roster = new Map<string, RosterRow>();
  const makeRow = (user: typeof users[number]): RosterRow => ({
    accountId: String(user._id),
    username: user.username,
    displayName: user.displayName || user.username,
    automaticRole: user.role && user.role !== "user" ? automaticGroups[user.role] : undefined,
    primaryRole: null,
    additionalRoles: [],
    contribution: "",
    hidden: false,
  });

  if (config?.participants) {
    for (const saved of config.participants) {
      const accountId = String(saved.user);
      const user = byId.get(accountId);
      if (!user || roster.has(accountId)) continue;
      const primaryRole = saved.primaryRole ?? "";
      roster.set(accountId, {
        ...makeRow(user),
        primaryRole: isTeamGroup(primaryRole) ? primaryRole : null,
        additionalRoles: (saved.additionalRoles ?? []).filter(isTeamGroup),
        contribution: saved.contribution ?? "",
        hidden: saved.hidden ?? false,
      });
    }
  } else {
    // The first saved category sets the primary role for accounts in several old lists.
    for (const key of layout.order) {
      if (!(key in manual)) continue;
      for (const id of manual[key as ManualGroup]) {
        const accountId = String(id);
        const user = byId.get(accountId);
        if (!user) continue;
        const row = roster.get(accountId);
        if (row && row.primaryRole !== key && !row.additionalRoles.includes(key)) row.additionalRoles.push(key);
        if (!row) roster.set(accountId, { ...makeRow(user), primaryRole: key });
      }
    }
  }
  for (const user of users) {
    const row = makeRow(user);
    if (row.automaticRole && !roster.has(row.accountId)) roster.set(row.accountId, row);
  }
  return { layout, manual, byId, participants: [...roster.values()] };
}

export async function team(_req: Request, res: Response<PublicSiteTeamDTO>) {
  const { layout, participants, byId } = await loadTeam();
  const groups = Object.fromEntries(SITE_TEAM_DEFAULT_ORDER.map((key): [SiteTeamGroup, PublicSiteTeamDTO["members"]] =>
    [key, []],
  )) as PublicSiteTeamDTO["groups"];
  const members: PublicSiteTeamDTO["members"] = [];
  for (const participant of participants) {
    const primaryRole = participant.primaryRole ?? participant.automaticRole;
    const user = byId.get(participant.accountId);
    if (!primaryRole || participant.hidden || !user || user.deletionExpiresAt || user.anonymizedAt || accountRestriction(user)) continue;
    const additionalRoles = new Set(participant.additionalRoles);
    if (participant.automaticRole) additionalRoles.add(participant.automaticRole);
    additionalRoles.delete(primaryRole);
    const member = {
      id: participant.accountId,
      username: user.username,
      displayName: participant.displayName,
      avatarUrl: user.avatarUrl ?? null,
      avatarFrame: user.avatarFrame,
      nicknameBadge: user.nicknameBadge ?? undefined,
      role: user.role,
      plus: isPlusActive(user.plusUntil),
      additionalRoles: [...additionalRoles],
      contribution: participant.contribution,
    };
    groups[primaryRole].push(member);
    if (participant.automaticRole) members.push(member);
  }
  res.json({ ...layout, members, groups });
}

const members = z.array(usernameSchema).max(50);
const teamLayoutInput = {
  order: z.array(teamGroup).length(SITE_TEAM_DEFAULT_ORDER.length)
    .refine((order) => new Set(order).size === SITE_TEAM_DEFAULT_ORDER.length).optional(),
  titles: z.record(teamGroup, z.string().trim().min(1).max(80)).optional(),
  note: z.string().trim().max(SITE_TEAM_NOTE_MAX_LENGTH).optional(),
};
const legacyTeamSchema = z.strictObject({
  developers: members,
  artists: members,
  testers: members,
  founders: members.optional(),
  acknowledgements: members.optional(),
  ...teamLayoutInput,
});
const rosterSchema = z.strictObject({
  ...teamLayoutInput,
  participants: z.array(z.strictObject({
    accountId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
    username: z.string().trim().min(1).max(64),
    primaryRole: teamGroup.nullable(),
    additionalRoles: z.array(teamGroup).max(SITE_TEAM_DEFAULT_ORDER.length),
    contribution: z.string().max(SITE_TEAM_CONTRIBUTION_MAX_LENGTH).trim(),
    hidden: z.boolean(),
  }).refine((row) => Boolean(row.accountId) || usernameSchema.safeParse(row.username).success)).max(1000),
});

export async function getTeamSettings(_req: Request, res: Response<SiteTeamSettingsDTO>) {
  const { layout, manual, byId, participants } = await loadTeam();
  const legacyLists = manualGroups((key) => manual[key].flatMap((id) => {
    const user = byId.get(String(id));
    return user ? [user.username] : [];
  }));
  res.set("Cache-Control", "no-store").json({ ...layout, ...legacyLists, participants });
}

export async function updateTeamSettings(req: Request, res: Response) {
  const rosterInput = rosterSchema.safeParse(req.body);
  if (rosterInput.success) {
    const { participants, order, titles, note } = rosterInput.data;
    const names = participants.filter((row) => !row.accountId).map((row) => row.username.toLowerCase());
    const ids = participants.flatMap((row) => row.accountId ? [row.accountId] : []);
    const users = await User.find({ $or: [
      { _id: { $in: ids } },
      { username: { $in: names }, deletionExpiresAt: null, anonymizedAt: null },
    ] }).collation({ locale: "en", strength: 2 }).select("username deletionExpiresAt anonymizedAt").lean();
    const byId = new Map(users.map((user) => [String(user._id), user]));
    const byName = new Map<string, typeof users[number] | null>();
    for (const user of users) {
      if (user.deletionExpiresAt || user.anonymizedAt) continue;
      const name = user.username.toLowerCase();
      byName.set(name, byName.has(name) ? null : user);
    }
    const savedIds = new Set<string>();
    const saved = participants.map(({ accountId, username, primaryRole, additionalRoles, contribution, hidden }) => {
      const user = accountId ? byId.get(accountId.toLowerCase()) : byName.get(username.toLowerCase());
      if (!user) throw badRequest(`Не найден однозначный аккаунт: ${username}`);
      const key = String(user._id);
      if (savedIds.has(key)) throw badRequest(`Участник указан несколько раз: ${user.username}`);
      savedIds.add(key);
      return {
        user: user._id, primaryRole, contribution, hidden,
        additionalRoles: [...new Set(additionalRoles)].filter((role) => role !== primaryRole),
      };
    });
    await SiteTeamSettings.findByIdAndUpdate("site-team", { $set: {
      participants: saved, ...(order && { order }), ...(titles && { titles }), ...(note !== undefined && { note }),
    } }, { upsert: true, runValidators: true });
    await getTeamSettings(req, res);
    return;
  }

  const input = legacyTeamSchema.safeParse(req.body);
  if (!input.success) throw badRequest("Invalid input");
  const lists = SITE_TEAM_MANUAL_GROUPS.flatMap((key) => {
    const list = input.data[key];
    return list ? [[key, list] as const] : [];
  });
  const names = [...new Set(lists.flatMap(([, list]) => list.map((name) => name.toLowerCase())))];
  const users = await User.find({ username: { $in: names }, deletionExpiresAt: null, anonymizedAt: null }).collation({ locale: "en", strength: 2 }).select("username").lean();
  const found = new Map(users.map((user) => [user.username.toLowerCase(), user._id]));
  const missing = names.filter((name) => !found.has(name));
  if (missing.length) throw badRequest(`Не найдены аккаунты: ${missing.join(", ")}`);
  const group = (list: string[]) => [...new Set(list.map((name) => name.toLowerCase()))].map((name) => found.get(name)!);
  const { order, titles, note } = input.data;
  try {
    await SiteTeamSettings.findOneAndUpdate({ _id: "site-team", participants: { $exists: false } }, { $set: {
      ...Object.fromEntries(lists.map(([key, list]) => [key, group(list)])),
      ...(order && { order }),
      ...(titles && { titles }),
      ...(note !== undefined && { note }),
    } }, { upsert: true, runValidators: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === 11000)
      throw conflict("Refresh the team settings before saving");
    throw error;
  }
  await getTeamSettings(req, res);
}
