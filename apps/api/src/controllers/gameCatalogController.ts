import { createHash, randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { mongo } from "mongoose";
import type { GameCatalogHelp, GameLink, GameLinkInput } from "@commune/shared";
import { GameCatalog } from "../models/GameCatalog.js";
import { conflict, notFound } from "../utils/errors.js";

const catalogId = "games";
const maxGames = 102;
const defaultHelpText = [
  "Здесь собраны браузерные игры, созданные пользователями Bubble.",
  "Чтобы предложить свою игру, обратитесь к модераторам Bubble. Укажите название, ссылку на игру и приложите логотип. Модераторы могут попросить дополнительные сведения, если они понадобятся для проверки.",
  "Перед публикацией в каталоге каждая игра проходит модерацию. В каталог добавляют игры, которые соответствуют правилам Bubble.",
].join("\n\n");
const starterGames: GameLink[] = [
  { id: "ghosty", name: "Гости", url: "https://ghosty-web.com.ru/", logoUrl: "/ghosty-game.webp" },
  {
    id: "bubble-chan",
    name: "Bubble-chan murble game",
    url: "https://neucorochen.github.io/bubbletianbubblegame/",
    logoUrl: "/bubble-chan-game.png",
  },
];

async function readCatalog() {
  const catalog = await GameCatalog.findById(catalogId).lean();
  const saved = (catalog?.items ?? []).map(({ id, name, url, logoUrl }): GameLink => ({
    id: id ?? createHash("sha256").update(url).digest("hex"),
    name,
    url,
    logoUrl: logoUrl ?? null,
  }));
  // Older documents contained only custom games. The first write saves the full list.
  return {
    revision: catalog?.revision,
    helpText: catalog?.helpText ?? defaultHelpText,
    items: catalog?.revision === undefined ? [...starterGames, ...saved] : saved,
  };
}

function requireUniqueUrl(items: GameLink[], game: GameLink) {
  if (items.some(({ id, url }) => id !== game.id && url === game.url)) {
    throw conflict("Эта ссылка уже есть в каталоге.");
  }
}

async function changeCatalog<T>(change: (items: GameLink[]) => T): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { revision, items } = await readCatalog();
    const result = change(items);
    try {
      const updated = await GameCatalog.updateOne(
        { _id: catalogId, revision: revision ?? { $exists: false } },
        { $set: { items, revision: (revision ?? 0) + 1 } },
        { upsert: revision === undefined, runValidators: true },
      );
      if (updated.modifiedCount || updated.upsertedCount) return result;
    } catch (error) {
      if (!(error instanceof mongo.MongoServerError) || error.code !== 11000) throw error;
      // Another writer created or migrated the singleton. Reapply to its latest state.
    }
  }
  throw conflict("Каталог был обновлён одновременно. Попробуйте ещё раз.");
}

function gameIndex(items: GameLink[], id: string | undefined) {
  const index = items.findIndex((game) => game.id === id);
  if (index < 0) throw notFound("Игра не найдена.");
  return index;
}

export async function list(_req: Request, res: Response) {
  const { items, helpText } = await readCatalog();
  res.set("Cache-Control", "no-store").json({ items, helpText });
}

export async function updateHelp(req: Request, res: Response) {
  const input: GameCatalogHelp = req.body;
  await GameCatalog.updateOne({ _id: catalogId }, { $set: input }, { upsert: true, runValidators: true });
  res.json(input);
}

export async function add(req: Request, res: Response) {
  const input: GameLinkInput = req.body;
  const game: GameLink = { ...input, id: randomUUID(), logoUrl: input.logoUrl ?? null };
  await changeCatalog((items) => {
    requireUniqueUrl(items, game);
    if (items.length >= maxGames) throw conflict("Достигнут лимит игр в каталоге.");
    items.push(game);
  });
  res.status(201).json(game);
}

export async function edit(req: Request, res: Response) {
  const input: GameLinkInput = req.body;
  const game = await changeCatalog((items) => {
    const index = gameIndex(items, req.params.id);
    const previous = items[index]!;
    const updated = { ...previous, ...input, logoUrl: input.logoUrl === undefined ? previous.logoUrl : input.logoUrl };
    requireUniqueUrl(items, updated);
    items[index] = updated;
    return updated;
  });
  res.json(game);
}

export async function remove(req: Request, res: Response) {
  await changeCatalog((items) => {
    items.splice(gameIndex(items, req.params.id), 1);
  });
  res.sendStatus(204);
}
