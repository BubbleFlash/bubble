import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { DEFAULT_COMMUNITY_PERMISSIONS, POLL_MAX_OPTIONS, SITE_TEAM_DEFAULT_NOTE, SITE_TEAM_DEFAULT_ORDER, SITE_TEAM_DEFAULT_TITLES, rateLimitDefaults, type RateLimitSettingsDTO, type SiteTeamSettingsDTO } from "@commune/shared";
import type { AccountUser, ClientNetworkEvent, CommentDTO, CreateCommentInput, MetricsReport, MusicUploadJob, NetworkReport, NotificationDTO, NotificationNewEvent, PostDTO, ReadNotificationsInput, UserSummaryDTO } from "@commune/shared";

const createdAt = "2026-11-17T00:00:00Z";
const viewer: AccountUser = {
  id: "viewer",
  username: "viewer",
  bio: "",
  avatarUrl: null,
  role: "user",
  plus: false,
  emailVerified: true,
  createdAt,
};
const posts: PostDTO[] = Array.from({ length: 60 }, (_, index) => ({
  id: `fixture-${index}`,
  author: { id: "author", username: "author", avatarUrl: null, plus: false },
  content: `Тестовая запись ${index} https://example.test/${index}`,
  createdAt,
  likeCount: 0,
  likedByMe: false,
  commentCount: 0,
  repostCount: 0,
  imageUrl: null,
  community: null,
  musicAttachments: [
    {
      id: `track-${index}`,
      title: "Тестовый трек",
      artist: "Исполнитель",
      duration: 120,
      unavailable: false,
    },
  ],
}));

async function installFixtures(
  page: Page,
  origin: string,
  firstRefresh?: "offline" | "rate-limited" | "unavailable",
  events?: ClientNetworkEvent[],
) {
  let refreshes = 0;
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();

    const path = url.pathname.slice("/api".length);
    if (path === "/auth/refresh") {
      refreshes++;
      if (refreshes === 1 && firstRefresh === "offline") return route.abort("internetdisconnected");
      if (refreshes === 1 && firstRefresh === "unavailable") return route.fulfill({ status: 503, json: {} });
      if (refreshes === 1 && firstRefresh === "rate-limited") {
        return route.fulfill({ status: 429, headers: { "Retry-After": "3", "X-RateLimit-Limiter": "refresh-account",
          "CF-Ray": "0123456789abcdef-FRA", "X-Request-Id": "54" } });
      }
      return route.fulfill({ json: { accessToken: "fixture", user: viewer } });
    }
    if (path === "/client-network") {
      events?.push(...route.request().postDataJSON().events as ClientNetworkEvent[]);
      return route.fulfill({ status: 204 });
    }
    if (path === "/posts") return route.fulfill({ json: { items: posts, nextCursor: null } });
    if (path === "/public/posts") return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === "/profile-presence") return route.fulfill({ json: { online: ["author"] } });
    if (path === "/site-content") return route.fulfill({ json: {
      about: "Bubble — независимая социальная сеть.", benefits: "", principles: "", rules: "",
    } });
    if (path === "/site-team") return route.fulfill({ json: { groups: {
      developers: [], artists: [], testers: [], moderators: [], administrators: [],
    } } });
    if (path === "/music/picker") return route.fulfill({ json: { tracks: [], nextCursor: null } });
    if (path === "/music/uploads") return route.fulfill({ json: [] });
    if (path === "/posts/fixture-0") return route.fulfill({ json: posts[0] });
    if (path === "/music/library/status") return route.fulfill({ json: { ids: [] } });
    if (path === "/link-preview") return route.fulfill({ json: { preview: null } });
    if (path === "/moderation/notices")
      return route.fulfill({ json: { warnings: [], publishing: null } });
    if (path.endsWith("/unread-count")) return route.fulfill({ json: { count: 0 } });
    if (path === "/news" || path === "/posts/fixture-0/comments")
      return route.fulfill({ json: [] });
    if (path === "/posts/fixture-0/view") return route.fulfill({ status: 204 });
    return route.fulfill({ status: 404, json: { error: "Missing local fixture" } });
  });
  return () => refreshes;
}

test("polls can be composed and voted on in posts and messages", async ({ page, browserName }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const postId = "poll-post";
  const messageId = "poll-message";
  const conversation = { id: "poll-thread", other: posts[0]!.author, lastMessage: null, lastMessageAt: createdAt, unread: 0, seenByOther: true };
  const targetDate = new Date();
  targetDate.setDate(targetDate.getDate() + 2);
  targetDate.setHours(18, 45, 0, 0);
  const dateLabel = targetDate.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
  const closesAt = targetDate.toISOString();
  const draft = { question: "Что выбрать?", options: ["Чай", "Кофе"], closesAt, resultsVisibility: "afterVote" as const };
  const empty = { closesAt, question: draft.question, options: draft.options.map(text => ({ text, votes: 0, percent: 0 })), totalVotes: 0, myVote: null, resultsVisibility: draft.resultsVisibility, resultsVisible: true };
  const voted = { ...empty, options: [{ text: "Чай", votes: 0, percent: 0 }, { text: "Кофе", votes: 1, percent: 100 }], totalVotes: 1, myVote: 1, resultsVisible: true };
  let savedPost: PostDTO | undefined;
  let savedMessage: import("@commune/shared").MessageDTO | undefined;
  let supportsPolls = false;
  let legacyWrites = 0;
  await page.route(/\/api\/posts(?:\?.*)?$/, (route) => {
    if (route.request().method() === "POST") {
      legacyWrites++;
      return route.fulfill({ status: 201, json: { ...posts[0], content: route.request().postDataJSON().content } });
    }
    return route.fulfill({ json: { items: savedPost ? [savedPost] : [], nextCursor: null } });
  });
  await page.route("**/api/posts/poll", (route) => {
    if (!supportsPolls) return route.fulfill({ status: 404, json: { error: "Route not found: POST /api/posts/poll" } });
    expect(route.request().postDataJSON()).toMatchObject({ content: "123", poll: draft, adult: true, visibility: "friends" });
    savedPost = { ...posts[0]!, id: postId, content: "123", musicAttachments: [], poll: empty };
    return route.fulfill({ status: 201, json: savedPost });
  });
  await page.route(`**/api/posts/${postId}/poll/vote`, (route) => {
    if (route.request().method() === "DELETE") {
      savedPost = { ...savedPost!, poll: empty };
      return route.fulfill({ json: empty });
    }
    expect(route.request().postDataJSON()).toEqual({ options: [1] });
    savedPost = { ...savedPost!, poll: voted };
    return route.fulfill({ json: voted });
  });
  await page.route("**/api/messages", (route) => route.fulfill({ json: [conversation] }));
  await page.route("**/api/messages/poll-thread", (route) => {
    if (route.request().method() === "POST") {
      legacyWrites++;
      return route.fulfill({ status: 201, json: { id: messageId, conversationId: conversation.id, senderId: viewer.id, text: route.request().postDataJSON().text, createdAt } });
    }
    return route.fulfill({ json: { conversation, items: savedMessage ? [savedMessage] : [], nextCursor: null } });
  });
  await page.route("**/api/messages/poll-thread/poll", (route) => {
    if (!supportsPolls) return route.fulfill({ status: 404, json: { error: "Route not found: POST /api/messages/poll-thread/poll" } });
    expect(route.request().postDataJSON()).toMatchObject({ text: "123", poll: draft });
    savedMessage = { id: messageId, conversationId: conversation.id, senderId: viewer.id, text: "123", createdAt, poll: empty };
    return route.fulfill({ status: 201, json: savedMessage });
  });
  await page.route(`**/api/messages/poll-thread/items/${messageId}/poll/vote`, (route) => {
    if (route.request().method() === "DELETE") {
      savedMessage = { ...savedMessage!, poll: empty };
      return route.fulfill({ json: empty });
    }
    expect(route.request().postDataJSON()).toEqual({ options: [1] });
    savedMessage = { ...savedMessage!, poll: voted };
    return route.fulfill({ json: voted });
  });
  await page.route("**/api/messages/poll-thread/read", (route) => route.fulfill({ status: 204 }));

  const verifyModalFrame = async (dialog: Locator) => {
    await expect(dialog.locator(":scope > .aero-dialog-frame__titlebar")).toHaveCSS("height", "26px");
    const titlebar = (await dialog.locator(":scope > .aero-dialog-frame__titlebar").boundingBox())!;
    const title = (await dialog.locator(":scope > .aero-dialog-frame__titlebar h2").boundingBox())!;
    expect(Math.abs(title.y + title.height / 2 - titlebar.y - titlebar.height / 2)).toBeLessThan(2);
  };
  const fillPoll = async () => {
    const modal = page.getByRole("dialog", { name: "Создание опроса" });
    await expect(modal).toBeVisible();
    await verifyModalFrame(modal);
    await expect(modal.getByRole("checkbox", { name: "Скрыть результаты от участников до завершения" })).not.toBeChecked();
    const modalBounds = await modal.boundingBox();
    await modal.getByRole("textbox", { name: "Вопрос" }).fill(draft.question);
    const addAnswer = modal.getByRole("textbox", { name: "Добавить ответ", exact: true });
    await expect(addAnswer).toHaveCount(1);
    await expect(modal.locator(".poll-editor__option input")).toHaveCount(1);
    await modal.getByRole("textbox", { name: "Вопрос" }).press("Enter");
    await expect(addAnswer).toBeFocused();
    await addAnswer.fill(draft.options[0]!);
    await modal.getByRole("textbox", { name: "Вариант 1", exact: true }).press("Enter");
    await expect(addAnswer).toBeFocused();
    const attach = modal.getByRole("button", { name: "Прикрепить опрос" });
    await expect(attach).toBeDisabled();
    await expect(addAnswer).toHaveCount(1);
    await addAnswer.fill(draft.options[0]!);
    await expect(attach).toBeEnabled();
    await modal.getByRole("textbox", { name: "Вариант 2", exact: true }).fill(draft.options[1]!);
    await modal.getByRole("textbox", { name: "Вариант 2", exact: true }).press("Enter");
    await expect(addAnswer).toBeFocused();
    await addAnswer.press("Enter");
    await expect(modal).toBeVisible();
    await addAnswer.fill("Лишний ответ");
    await expect(modal.locator(".poll-editor__option input")).toHaveCount(4);
    await modal.getByRole("textbox", { name: "Вариант 3", exact: true }).clear();
    await modal.getByRole("textbox", { name: "Вопрос" }).focus();
    await expect(modal.locator(".poll-editor__option input")).toHaveCount(3);
    await expect(addAnswer).toHaveCount(1);
    await modal.getByRole("button", { name: /Завершение опроса/ }).click();
    const deadlineDialog = page.getByRole("dialog", { name: "Завершение опроса", exact: true });
    await verifyModalFrame(deadlineDialog);
    const saveDeadline = deadlineDialog.getByRole("button", { name: "Сохранить" });
    await expect(saveDeadline).toBeInViewport({ ratio: 1 });
    await expect(deadlineDialog.getByRole("button", { name: "Без срока" })).toBeInViewport({ ratio: 1 });
    const editorHeight = await modal.locator(".poll-editor").evaluate(el => el.scrollHeight);
    await deadlineDialog.getByRole("button", { name: "Выбрать дату" }).click();
    const calendar = page.getByRole("dialog", { name: "Календарь" });
    await expect(calendar).toBeVisible();
    await verifyModalFrame(calendar);
    expect(await modal.locator(".poll-editor").evaluate(el => el.scrollHeight)).toBe(editorHeight);
    const calendarBounds = await calendar.boundingBox();
    for (let month = 0; month < 3; month++) {
      await calendar.getByRole("button", { name: "Следующий месяц" }).click();
      expect(await calendar.boundingBox()).toEqual(calendarBounds);
    }
    for (let month = 0; month < 3; month++) {
      await calendar.getByRole("button", { name: "Предыдущий месяц" }).click();
      expect(await calendar.boundingBox()).toEqual(calendarBounds);
    }
    const now = new Date();
    const todayLabel = now.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
    const today = calendar.getByRole("button", { name: todayLabel, exact: true });
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterdayLabel = yesterday.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
    const pastDay = calendar.getByRole("button", { name: yesterdayLabel, exact: true });
    if (await pastDay.count()) {
      await expect(pastDay).toBeDisabled();
      await expect(pastDay).toHaveCSS("opacity", "0.45");
      await expect(pastDay).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
    const previousMonth = calendar.getByRole("button", { name: "Предыдущий месяц" });
    if (await previousMonth.isDisabled()) {
      await expect(previousMonth).toHaveCSS("opacity", "0.45");
      await expect(previousMonth).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
    if (await today.count() && await today.isEnabled() && now.getHours() > 0) {
      await today.click();
      const hourField = deadlineDialog.getByRole("spinbutton", { name: "Часы" });
      await hourField.fill("00");
      await deadlineDialog.getByRole("spinbutton", { name: "Минуты" }).fill("00");
      await expect(saveDeadline).toBeDisabled();
      await hourField.press("ArrowDown");
      await expect(hourField).toHaveValue("23");
      await expect(saveDeadline).toBeEnabled();
      await deadlineDialog.getByRole("button", { name: "Выбрать дату" }).click();
    }
    const day = calendar.getByRole("button", { name: dateLabel, exact: true });
    if (!await day.count()) await calendar.getByRole("button", { name: "Следующий месяц" }).click();
    await day.click();
    await expect(calendar).toHaveCount(0);
    const hourField = deadlineDialog.getByRole("spinbutton", { name: "Часы" });
    const minuteField = deadlineDialog.getByRole("spinbutton", { name: "Минуты" });
    await hourField.fill("00");
    await minuteField.fill("35");
    await hourField.hover();
    await page.mouse.wheel(0, 100);
    await expect(hourField).toHaveValue("23");
    await expect(minuteField).toHaveValue("35");
    await page.mouse.wheel(0, -100);
    await expect(hourField).toHaveValue("00");
    await expect(minuteField).toHaveValue("35");
    await hourField.fill("23");
    await minuteField.fill("55");
    await minuteField.press("ArrowUp");
    await expect(hourField).toHaveValue("00");
    await expect(minuteField).toHaveValue("05");
    await minuteField.press("ArrowDown");
    await expect(hourField).toHaveValue("23");
    await expect(minuteField).toHaveValue("55");
    await hourField.fill("17");
    await minuteField.fill("35");
    await hourField.hover();
    await page.mouse.wheel(0, -100);
    await expect(hourField).toHaveValue("18");
    await minuteField.hover();
    await page.mouse.wheel(0, -100);
    await expect(minuteField).toHaveValue("45");
    await minuteField.press("ArrowDown");
    await expect(minuteField).toHaveValue("35");
    await minuteField.press("ArrowUp");
    await expect(minuteField).toHaveValue("45");
    if (browserName === "chromium" && (page.viewportSize()?.width ?? 1280) < 600) {
      await minuteField.scrollIntoViewIfNeeded();
      const box = (await minuteField.boundingBox())!;
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const session = await page.context().newCDPSession(page);
      try {
        await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + 32 }] });
        await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect(minuteField).toHaveValue("35");
        await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - 32 }] });
        await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect(minuteField).toHaveValue("45");
      } finally { await session.detach(); }
    }
    await saveDeadline.click();
    await expect(deadlineDialog).toHaveCount(0);
    expect(await modal.boundingBox()).toEqual(modalBounds);
    await expect(attach).toBeEnabled();
    await attach.click();
    await expect(modal).toHaveCount(0);
    await expect(page.locator(".poll-attachment")).toContainText(draft.question);
  };
  const verifyDraft = async () => {
    await page.getByRole("button", { name: "Редактировать опрос" }).click();
    const modal = page.getByRole("dialog", { name: "Редактирование опроса" });
    await expect(modal.getByRole("textbox", { name: "Вопрос" })).toHaveValue(draft.question);
    await modal.getByRole("button", { name: /Завершение опроса/ }).click();
    const deadlineDialog = page.getByRole("dialog", { name: "Завершение опроса", exact: true });
    await expect(deadlineDialog.getByRole("button", { name: "Выбрать дату" })).toHaveAttribute("title", dateLabel);
    await expect(deadlineDialog.getByRole("spinbutton", { name: "Часы" })).toHaveValue("18");
    await expect(deadlineDialog.getByRole("spinbutton", { name: "Минуты" })).toHaveValue("45");
    await deadlineDialog.getByRole("button", { name: "Выбрать дату" }).click();
    await expect(page.getByRole("dialog", { name: "Календарь" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Календарь" })).toHaveCount(0);
    await expect(deadlineDialog).toBeVisible();
    await deadlineDialog.getByRole("button", { name: "Без срока" }).click();
    await expect(modal.getByRole("button", { name: /Завершение опроса/ })).toContainText("Без срока");
    await modal.getByRole("textbox", { name: "Вопрос" }).fill("Несохранённое изменение");
    await modal.getByRole("button", { name: "Отмена" }).click();
    await expect(page.locator(".poll-attachment")).toContainText(draft.question);
  };
  const vote = async (card: Locator) => {
    await expect(card).toContainText(draft.question);
    await expect(card.locator(".poll-card__stats")).toHaveCount(2);
    await expect(card.locator(".poll-card__option-label > span").first()).toHaveCSS("-webkit-text-stroke-color", "rgba(0, 0, 0, 0)");
    await expect(card.getByRole("button", { name: /Кофе/ })).toContainText("0%");
    await card.getByRole("button", { name: /Кофе/ }).locator(".aero-progress").click({ position: { x: 2, y: 2 } });
    await expect(card.getByRole("button", { name: /Кофе/ })).toHaveAttribute("aria-pressed", "true");
    await expect(card.getByRole("button", { name: /Кофе/ })).toContainText("100%");
    expect(await card.locator(".poll-card__option[data-selected] .poll-card__option-label > span").evaluate(label => {
      const range = document.createRange();
      range.selectNodeContents(label);
      return range.getClientRects().length;
    })).toBe(1);
    await expect(card.getByRole("button", { name: /Чай/ })).toContainText("0%");
    await expect(card.getByRole("button", { name: /Чай/ })).toBeDisabled();
    await card.getByRole("button", { name: "Действия с опросом" }).click();
    await card.getByRole("button", { name: "Отменить голос" }).click();
    await expect(card.getByRole("button", { name: /Кофе/ })).toBeEnabled();
    await card.getByRole("button", { name: /Кофе/ }).click();
    await expect(card.getByRole("button", { name: /Кофе/ })).toHaveAttribute("aria-pressed", "true");
  };
  await page.goto(origin);
  await page.getByRole("textbox", { name: "Написать запись" }).fill("123");
  const addPoll = page.getByRole("button", { name: "Опрос", exact: true });
  const pollButtonBox = await addPoll.boundingBox();
  const audience = page.getByRole("button", { name: "Видимость записи: Для всех" });
  const visibilityBox = await audience.boundingBox();
  await expect(addPoll).toHaveText("");
  await expect(page.locator(".composer-row > *")).toHaveCount(1);
  expect(pollButtonBox).not.toBeNull();
  expect(visibilityBox).not.toBeNull();
  expect(pollButtonBox!.x + pollButtonBox!.width <= visibilityBox!.x || pollButtonBox!.y + pollButtonBox!.height <= visibilityBox!.y).toBe(true);
  await audience.click();
  const menu = page.getByRole("group", { name: "Видимость записи" });
  expect((await menu.boundingBox())!.x).toBeCloseTo(visibilityBox!.x, 0);
  await menu.getByText("Только друзья", { exact: true }).click();
  await menu.getByText("18+", { exact: true }).click();
  await expect(menu.getByRole("checkbox", { name: "Только друзья" })).toBeChecked();
  await expect(menu.getByRole("checkbox", { name: "Фото 18+" })).toBeChecked();
  await page.getByRole("button", { name: "Видимость записи: Друзья · 18+" }).click();
  await expect(menu).toHaveCount(0);
  await addPoll.click();
  const firstModal = page.getByRole("dialog", { name: "Создание опроса" });
  await firstModal.getByRole("textbox", { name: "Вопрос" }).fill("Отменённый опрос");
  const firstBounds = await firstModal.boundingBox();
  for (let count = 1; count <= POLL_MAX_OPTIONS; count++) await firstModal.getByRole("textbox", { name: "Добавить ответ", exact: true }).fill(`Ответ ${count}`);
  await expect(firstModal.getByRole("textbox", { name: "Добавить ответ", exact: true })).toHaveCount(0);
  await firstModal.getByRole("checkbox", { name: "Скрыть результаты от участников до завершения" }).check();
  await expect(firstModal.getByRole("checkbox", { name: "Скрыть результаты от участников до завершения" })).toBeChecked();
  const modalScrollbar = await firstModal.locator(".poll-editor").evaluate(el => CSS.supports("selector(::-webkit-scrollbar)") ? getComputedStyle(el, "::-webkit-scrollbar-thumb").backgroundImage : getComputedStyle(el).scrollbarColor);
  expect(modalScrollbar).not.toBe("none");
  expect(modalScrollbar).not.toBe("auto");
  const width = await firstModal.locator(".poll-editor").evaluate(el => CSS.supports("selector(::-webkit-scrollbar)") ? getComputedStyle(el, "::-webkit-scrollbar").width : undefined);
  if (width !== undefined) expect(width).toBe("16px");
  expect(await firstModal.boundingBox()).toEqual(firstBounds);
  await expect(firstModal.getByRole("button", { name: "Отмена" })).toBeInViewport();
  await expect(firstModal.getByRole("button", { name: "Прикрепить опрос" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(firstModal).toHaveCount(0);
  await expect(page.locator(".poll-attachment")).toHaveCount(0);
  await addPoll.click();
  await fillPoll();
  const publish = page.getByRole("button", { name: "Опубликовать" });
  const attachment = page.locator(".composer > .poll-attachment");
  await expect(attachment).toHaveCSS("margin-top", "8px");
  await expect(attachment).toHaveCSS("margin-bottom", "8px");
  await publish.click();
  await expect(page.getByText("Сервер пока не поддерживает опросы. Обновите API и повторите отправку.")).toBeVisible();
  await verifyDraft();
  await expect(page.getByRole("textbox", { name: "Написать запись" })).toHaveValue("123");
  expect(legacyWrites).toBe(0);
  supportsPolls = true;
  await publish.click();
  await expect(page.getByRole("button", { name: "Видимость записи: Для всех" })).toBeVisible();
  const post = page.locator(`[data-post-id="${postId}"]`).getByRole("region", { name: "Опрос" });
  await vote(post);

  supportsPolls = false;
  await page.goto(`${origin}/messages/poll-thread`);
  const messageDraft = page.getByRole("textbox", { name: "Сообщение", exact: true });
  await messageDraft.fill(Array.from({ length: 40 }, (_, index) => `Строка ${index}`).join("\n"));
  await expect.poll(() => messageDraft.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await expect(messageDraft).toHaveCSS("scrollbar-width", "none");
  await messageDraft.press("Control+Home");
  await messageDraft.hover();
  await page.mouse.wheel(0, 100);
  await expect.poll(() => messageDraft.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await messageDraft.fill("123");
  await page.getByRole("button", { name: "Вложения" }).click();
  await page.getByRole("button", { name: "Опрос", exact: true }).click();
  await fillPoll();
  const send = page.getByRole("button", { name: "Отправить" });
  await send.click();
  await expect(page.getByText("Сервер пока не поддерживает опросы. Обновите API и повторите отправку.")).toBeVisible();
  await verifyDraft();
  await expect(page.getByRole("textbox", { name: "Сообщение", exact: true })).toHaveValue("123");
  expect(legacyWrites).toBe(0);
  supportsPolls = true;
  await send.click();
  const message = page.locator(`#message-${messageId}`).getByRole("region", { name: "Опрос" });
  await vote(message);
});

test("poll author receives updated results without voting", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: { accessToken: "fixture", user: { ...viewer, appearance: { accentColor: "#000000" } } } }));
  let totalVotes = 0;
  let closed = false;
  let changed: (() => void) | undefined;
  await page.route(/\/api\/posts(?:\?.*)?$/, route => route.fulfill({ json: {
    items: [{ ...posts[0], author: viewer, poll: {
      question: "Опрос автора", options: [{ text: "Да", votes: totalVotes, percent: totalVotes ? 100 : 0 }, { text: "Нет", votes: 0, percent: 0 }],
      totalVotes, myVote: null, myVotes: [], canClose: !closed, canVote: !closed, closed, resultsVisibility: "afterClose", resultsVisible: true,
    } }], nextCursor: null,
  } }));
  await page.routeWebSocket("**/socket.io/?**", socket => {
    socket.onMessage(message => {
      if (String(message).startsWith("40")) {
        socket.send('40{"sid":"fixture"}');
        changed = () => socket.send('42["poll:changed",{"postId":"fixture-0"}]');
      }
    });
    socket.send('0{"sid":"fixture","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}');
  });
  await page.goto(origin);
  const poll = page.locator('[data-post-id="fixture-0"]').getByRole("region", { name: "Опрос" });
  const answer = poll.getByRole("button", { name: /Да/ });
  await expect(answer).toContainText("0%");
  await expect(poll.getByText("До завершения результаты видите только вы", { exact: false })).toBeVisible();
  await expect.poll(() => Boolean(changed)).toBe(true);
  totalVotes = 1;
  changed!();
  await expect(answer).toContainText("100%");
  const bar = answer.locator(".aero-progress");
  const bounds = (await answer.boundingBox())!;
  const barBounds = (await bar.boundingBox())!;
  expect(barBounds.height).toBeCloseTo(bounds.height - 2, 0);
  expect(barBounds.width).toBeCloseTo(bounds.width - 2, 0);
  const fill = bar.locator(".aero-progress__fill");
  expect((await fill.boundingBox())!.width).toBeCloseTo(barBounds.width, 0);
  expect(await fill.evaluate(el => getComputedStyle(el).getPropertyValue("--poll-scale-accent").trim())).toBe("#000000");
  const label = answer.locator(".poll-card__option-label > span");
  await expect(label).toHaveCSS("-webkit-text-stroke-width", "1.6px");
  await expect(label).not.toHaveCSS("-webkit-text-stroke-color", "rgba(0, 0, 0, 0)");
  await expect(label).not.toHaveCSS("text-shadow", "none");
  await expect(answer).toHaveAttribute("aria-pressed", "false");
  await expect(answer).toBeEnabled();
  closed = true;
  changed!();
  await expect(poll.getByText("До завершения результаты видите только вы", { exact: false })).toHaveCount(0);
  await expect(answer).toBeDisabled();
});


test("open poll voters appear in a stable modal grouped into answer tabs", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const postId = "open-poll-voters";
  const conversation = { id: "voter-thread", other: posts[0]!.author, lastMessage: null, lastMessageAt: createdAt, unread: 0, seenByOther: true };
  const names = ["Чай", "Кофе", "Вода", ...Array.from({ length: 7 }, (_, index) => `Вариант ${index + 4}`)];
  const poll = { question: "Напитки", options: names.map((text, index) => ({ text, votes: index === 0 ? 51 : index === 1 ? 2 : 0, percent: 0 })),
    totalVotes: 52, myVote: null, anonymous: false, resultsVisibility: "always" as const, resultsVisible: true, canViewVoters: true };
  const posted = { ...posts[0]!, id: postId, musicAttachments: [], poll };
  const message = { id: "voter-message", conversationId: conversation.id, senderId: viewer.id, text: "", createdAt, poll };
  const tea = Array.from({ length: 51 }, (_, index) => ({
    id: `tea-${index}`, username: `tea_voter_${index}`, displayName: index === 0 ? "Мария" : `Гость ${index}`,
    avatarUrl: index === 0 ? "/fixture-voter-avatar.svg" : null, options: index === 0 ? [0, 1] : [0],
  }));
  const coffee = [tea[0]!, { id: "coffee-1", username: "coffee_voter", displayName: "Алексей", avatarUrl: null, options: [1] }];
  const requests: { path: string; option: string | null; after: string | null }[] = [];
  await page.route("**/fixture-voter-avatar.svg*", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#438ac0"/></svg>' }));
  await page.route(/\/api\/posts(?:\?.*)?$/, route => route.fulfill({ json: { items: [posted], nextCursor: null } }));
  await page.route("**/api/messages", route => route.fulfill({ json: [conversation] }));
  await page.route("**/api/messages/voter-thread", route => route.fulfill({ json: { conversation, items: [message], nextCursor: null } }));
  await page.route("**/api/messages/voter-thread/read", route => route.fulfill({ status: 204 }));
  await page.route(url => url.pathname.endsWith("/poll/voters"), route => {
    const url = new URL(route.request().url());
    const option = url.searchParams.get("option");
    const after = url.searchParams.get("after");
    requests.push({ path: url.pathname, option, after });
    const items = option === "0" ? after ? tea.slice(50) : tea.slice(0, 50) : option === "1" ? coffee : [];
    return route.fulfill({ json: { items, nextCursor: option === "0" && !after ? "tea-50" : null } });
  });

  async function open(card: Locator) {
    await card.getByRole("button", { name: "Действия с опросом" }).click();
    await card.getByRole("button", { name: "Посмотреть голоса" }).click();
    const modal = page.getByRole("dialog", { name: "Проголосовавшие" });
    await expect(modal).toBeVisible();
    await expect(modal.locator(":scope > .aero-dialog-frame__titlebar")).toHaveCSS("height", "26px");
    await expect(modal.getByRole("tab", { name: "Чай" })).toHaveAttribute("aria-selected", "true");
    return modal;
  }
  await page.goto(origin);
  const card = page.locator(`[data-post-id="${postId}"]`).getByRole("region", { name: "Опрос" });
  const modal = await open(card);
  const bounds = await modal.boundingBox();
  const panel = modal.getByRole("tabpanel");
  await expect(panel.getByRole("link", { name: "Мария", exact: true })).toHaveAttribute("href", "/u/tea_voter_0");
  await expect(panel.getByRole("link", { name: "Мария", exact: true }).locator("img.avatar")).toHaveCount(1);
  await panel.getByRole("link", { name: "Мария", exact: true }).hover();
  await expect(panel.getByRole("link", { name: "Мария", exact: true })).toHaveCSS("background-image", "none");
  await expect(panel.getByRole("link", { name: "Мария", exact: true })).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(panel.getByRole("link", { name: "Гость 1", exact: true }).locator(".avatar-fallback")).toHaveCount(1);
  await expect(panel.getByRole("link")).toHaveCount(50);
  await expect(panel).toHaveCSS("overflow-y", "auto");
  await expect.poll(() => panel.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  const closeButton = modal.getByRole("button", { name: "Закрыть", exact: true });
  const footerBounds = await closeButton.boundingBox();
  const tabsBounds = await modal.getByRole("tablist").boundingBox();
  await panel.hover();
  await page.mouse.wheel(0, 400);
  await expect.poll(() => panel.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await modal.boundingBox()).toEqual(bounds);
  expect(await closeButton.boundingBox()).toEqual(footerBounds);
  expect(await modal.getByRole("tablist").boundingBox()).toEqual(tabsBounds);
  const scrollbarWidth = await panel.evaluate(el => CSS.supports("selector(::-webkit-scrollbar)") ? getComputedStyle(el, "::-webkit-scrollbar").width : undefined);
  if (scrollbarWidth !== undefined) expect(scrollbarWidth).toBe("16px");
  await modal.getByRole("button", { name: "Показать ещё" }).click();
  await expect(panel.getByRole("link")).toHaveCount(51);
  await panel.getByRole("link", { name: "Гость 50", exact: true }).scrollIntoViewIfNeeded();
  await expect(panel.getByRole("link", { name: "Гость 50", exact: true })).toBeInViewport();
  expect(await closeButton.boundingBox()).toEqual(footerBounds);
  expect(requests.some(req => req.option === "0" && req.after === "tea-50")).toBe(true);
  await modal.getByRole("tab", { name: "Кофе" }).click();
  await expect(panel.getByRole("link")).toHaveCount(2);
  await expect.poll(() => panel.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  await expect(panel.getByRole("link", { name: "Мария" })).toBeVisible();
  await expect(panel.getByRole("link", { name: "Алексей" })).toBeVisible();
  await expect(panel.getByRole("link", { name: "Гость 1", exact: true })).toHaveCount(0);
  expect(await modal.boundingBox()).toEqual(bounds);
  await modal.getByRole("tab", { name: "Кофе" }).press("End");
  await expect(modal.getByRole("tab", { name: "Вариант 10" })).toHaveAttribute("aria-selected", "true");
  await expect(panel).toContainText("За этот вариант пока никто не проголосовал.");
  expect(await modal.boundingBox()).toEqual(bounds);
  await modal.getByRole("tab", { name: "Вариант 10" }).press("Home");
  await expect(modal.getByRole("tab", { name: "Чай" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(card).toBeVisible();

  await page.goto(origin + "/messages/voter-thread");
  const messageModal = await open(page.locator("#message-voter-message").getByRole("region", { name: "Опрос" }));
  await messageModal.getByRole("tab", { name: "Кофе" }).click();
  await expect(messageModal.getByRole("link", { name: "Алексей" })).toBeVisible();
  expect(requests.some(req => req.path === "/api/messages/voter-thread/items/voter-message/poll/voters" && req.option === "1")).toBe(true);
  await messageModal.getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(messageModal).toHaveCount(0);
});

async function moveCaretToEnd(field: Locator) {
  await field.evaluate((element: HTMLTextAreaElement) => {
    element.setSelectionRange(element.value.length, element.value.length);
  });
}

test("wallpaper author can remove a recent background and the control expires", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.clock.install();
  const deadline = Date.now() + 60_000;
  const wallpaper = { imageUrl: "/bubble-background.jpg", author: "viewer", mine: true, likeCount: 0, liked: false, favorite: true, usedByFriends: false };
  let items = [
    { ...wallpaper, id: "delete", name: "Удаляемый фон", deleteUntil: deadline },
    { ...wallpaper, id: "expire", name: "Фон с истекающим сроком", deleteUntil: deadline },
    { ...wallpaper, id: "foreign", name: "Чужой фон", author: "friend", mine: false },
  ];
  await page.route("**/api/wallpapers**", async (route) => {
    if (route.request().method() === "DELETE") {
      expect(new URL(route.request().url()).pathname).toBe("/api/wallpapers/delete");
      items = items.filter((item) => item.id !== "delete");
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: { items, totalPages: 1 } });
  });
  await page.goto(`${origin}/settings`);
  await page.getByRole("tab", { name: "Визуал" }).click();
  const remove = (name: string) => page.locator(".wallpaper-tile").filter({ hasText: name }).getByRole("button", { name: "Удалить фон из каталога" });
  await expect(remove("Удаляемый фон")).toBeVisible();
  await expect(remove("Чужой фон")).toHaveCount(0);
  await page.getByRole("button", { name: "Мастерская фонов" }).click();
  const workshop = page.getByRole("dialog", { name: "Мастерская фонов" });
  await workshop.getByRole("button", { name: "Загрузить фон" }).click();
  await page.getByLabel("Название фона").fill("Удаляемый фон");
  await page.getByLabel("Изображение", { exact: true }).setInputFiles("apps/web/public/icons/icon-512.png");
  await page.getByRole("button", { name: "Загрузить в каталог" }).click();
  await expect(workshop.getByText("Фон опубликован")).toBeVisible();
  await expect(workshop.getByRole("button", { name: "Удалить фон из каталога" })).toHaveCount(2);
  page.once("dialog", (dialog) => void dialog.accept());
  await workshop.locator(".wallpaper-tile").filter({ hasText: "Удаляемый фон" }).getByRole("button", { name: "Удалить фон из каталога" }).click();
  await expect(workshop.getByText("Удаляемый фон")).toHaveCount(0);
  await expect(workshop.getByText("Фон удалён из каталога")).toBeVisible();
  await expect(workshop.getByText("Фон опубликован")).toHaveCount(0);
  await page.clock.fastForward(61_000);
  await expect(workshop.getByRole("button", { name: "Удалить фон из каталога" })).toHaveCount(0);
  await expect(workshop.getByText("Фон с истекающим сроком")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Удаляемый фон")).toHaveCount(0);
  await expect(remove("Фон с истекающим сроком")).toHaveCount(0);
});

test("single photo is centered and clipped in personal and community posts", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const imageUrl = "/test-single-photo.svg";
  await page.route(`**${imageUrl}`, route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900"><rect width="100%" height="100%" fill="purple"/></svg>',
  }));
  const group = { id: "group", slug: "group", name: "Тестовое сообщество", createdAt, description: "",
    memberCount: 1, joinedByMe: true, myRole: "owner", permissions: DEFAULT_COMMUNITY_PERMISSIONS,
    actions: { publish: true, editAppearance: true, manageMembers: true } };
  const post = { ...posts[0]!, musicAttachments: [] };
  await page.route("**/api/posts?**", route => route.fulfill({
    json: { items: [{ ...post, imageUrls: [imageUrl], imageDimensions: { [imageUrl]: { width: 600, height: 900 } } }], nextCursor: null },
  }));
  await page.route("**/api/communities/group", route => route.fulfill({ json: group }));
  await page.route("**/api/communities/group/team", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/communities/group/posts", route => route.fulfill({
    json: { items: [{ ...post, imageUrl, community: group }], nextCursor: null },
  }));

  for (const path of ["/", "/c/group"]) {
    await page.goto(origin + path);
    const gallery = page.locator('[data-post-id="fixture-0"] .image-gallery--1');
    const image = gallery.locator("img");
    const photo = gallery.getByRole("button", { name: "Открыть изображение 1 из 1" });
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalHeight)).toBe(900);
    await expect.poll(() => photo.evaluate((button) => {
      const { width, height, x } = button.getBoundingClientRect();
      const gallery = button.parentElement!.getBoundingClientRect();
      return Math.abs(x + width / 2 - (gallery.x + gallery.width / 2)) < 1 &&
        Math.abs(width / height - 2 / 3) < 0.01;
    })).toBe(true);
    await expect(photo).toHaveCSS("border-top-right-radius", "8px");
    await expect(photo).toHaveCSS("overflow", "hidden");
    await photo.click();
    await expect(page.getByRole("dialog", { name: "Просмотр изображения" })).toBeVisible();
  }
});

test("portrait photos are fitted and rounded in grids and carousels", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const photos = Array.from({ length: 8 }, (_, index) => `/fixture-portrait/${index}.svg`);
  const sizes = photos.map((_, index) => index % 2 ? { width: 600, height: 300 } : { width: 480, height: 900 });
  // The first photo has metadata, the rest exercise stored attachments without sizes.
  const imageDimensions = { [photos[0]!]: sizes[0]! };
  await page.route("**/fixture-portrait/*.svg", route => {
    const matched = new URL(route.request().url()).pathname;
    const { width, height } = sizes[photos.indexOf(matched)]!;
    return route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="purple"/></svg>`,
    });
  });
  await page.route("**/api/posts?*", route => route.fulfill({
    json: { items: [2, 3, 4, 8].map((count) => ({
      ...posts[0]!, id: `portrait-${count}`, imageUrls: photos.slice(0, count), imageDimensions, musicAttachments: [],
    })), nextCursor: null },
  }));
  await page.goto(origin);

  const expectFit = async (item: Locator) => {
    const image = item.locator("img");
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => {
      const { width, height, x, y } = img.getBoundingClientRect();
      const frame = img.parentElement!.getBoundingClientRect();
      const cell = img.closest("button")!.getBoundingClientRect();
      const scale = Math.min(frame.width / img.naturalWidth, frame.height / img.naturalHeight);
      return img.naturalWidth > 0 &&
        Math.abs(width - img.naturalWidth * scale) < 1 && Math.abs(height - img.naturalHeight * scale) < 1 &&
        Math.abs(x + width / 2 - cell.x - cell.width / 2) < 1 &&
        Math.abs(y + height / 2 - frame.y - frame.height / 2) < 1;
    })).toBe(true);
    await expect(image).toHaveCSS("border-top-right-radius", "8px");
    await expect(image).toHaveCSS("border-bottom-right-radius", "8px");
  };

  const mobile = page.viewportSize()!.width <= 600;
  for (const count of [2, 3, 4, 8]) {
    const gallery = page.locator(`[data-post-id="portrait-${count}"] .image-gallery`);
    await gallery.scrollIntoViewIfNeeded();
    const items = gallery.locator(".image-gallery__item:not([hidden])");
    const carousel = count === 8 || (mobile && count >= 3);
    await expect(items).toHaveCount(carousel ? 1 : count);
    await expectFit(items.first());
    if (carousel) {
      const height = (await gallery.boundingBox())!.height;
      for (const index of [1, 2]) {
        await gallery.getByRole("button", { name: "Следующее фото" }).click();
        await expect(gallery.locator(".image-gallery__count")).toHaveText(`${index + 1} / ${count}`);
        await expectFit(items.first());
        expect((await gallery.boundingBox())!.height).toBeCloseTo(height, 1);
      }
    } else {
      for (const item of (await items.all()).slice(1)) await expectFit(item);
    }
  }
});

test("306 mobile drawer uses the desktop icons and opens friends and communities", async ({ page }) => {
  test.skip(page.viewportSize()!.width > 1100, "Mobile drawer only");
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.goto(origin);
  const drawer = page.getByRole("dialog", { name: "Меню" });
  for (const [label, path, icon] of [
    ["Друзья", "/friends", "friends"], ["Группы", "/communities", "communities"],
  ]) {
    await page.locator(".bottom-menu-toggle").click();
    const link = drawer.getByRole("link", { name: label, exact: true });
    await expect.soft(link.locator("img")).toHaveAttribute("src", `/icons/navigation/${icon}.webp`, { timeout: 1000 });
    if (page.viewportSize()!.width <= 400) {
      await expect(link).toHaveCSS("min-height", "36px");
      await expect(drawer.locator(".drawer-info-links")).toHaveCSS("border-top-width", "1px");
      await drawer.getByRole("button", { name: "Выйти", exact: true }).scrollIntoViewIfNeeded();
      await expect(drawer.getByRole("button", { name: "Выйти", exact: true })).toBeInViewport();
    }
    await link.click();
    await expect(page).toHaveURL(origin + path);
    await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible();
  }
});

test("306 landscape photo galleries fit the actual photos in posts", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const photos = Array.from({ length: 5 }, (_, i) => `/fixture-landscape/${i}.svg`);
  const sizes = photos.map((_, i) => ({ width: 900, height: i % 2 ? 300 : 450 }));
  const imageDimensions = Object.fromEntries(photos.map((url, i) => [url, sizes[i]!]));
  const landscapePost = { ...posts[0]!, id: "landscape-2", imageUrls: photos.slice(0, 2), imageDimensions, musicAttachments: [] };
  const release = Promise.withResolvers<void>();
  await page.route("**/fixture-landscape/*.svg", async route => {
    await release.promise;
    const { width, height } = imageDimensions[new URL(route.request().url()).pathname]!;
    return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>` });
  });
  await page.route("**/api/posts?*", route => route.fulfill({ json: {
    items: [1, 2, 3, 4, 5].map(count => ({ ...posts[0]!, id: `landscape-${count}`, imageUrls: photos.slice(0, count), imageDimensions, musicAttachments: [] }))
      .concat([{ ...posts[0]!, id: "landscape-legacy", imageUrls: photos.slice(0, 2), imageDimensions: {}, musicAttachments: [] }]), nextCursor: null,
  } }));
  const group = { id: "group", slug: "group", name: "Тестовое сообщество", createdAt, description: "",
    memberCount: 1, joinedByMe: true, myRole: "owner", permissions: DEFAULT_COMMUNITY_PERMISSIONS,
    actions: { publish: true, editAppearance: true, manageMembers: true } };
  await page.route("**/api/posts/landscape-2", route => route.fulfill({ json: landscapePost }));
  await page.route("**/api/communities/group", route => route.fulfill({ json: group }));
  await page.route("**/api/communities/group/team", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/communities/group/posts", route => route.fulfill({ json: { items: [{ ...landscapePost, community: group }], nextCursor: null } }));
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  const twoPhotos = page.locator('[data-post-id="landscape-2"] .image-gallery');
  let reservedHeight: number;
  try {
    await twoPhotos.scrollIntoViewIfNeeded();
    const bounds = (await twoPhotos.boundingBox())!;
    reservedHeight = bounds.height;
    expect(reservedHeight).toBeCloseTo((bounds.width - 4) / 5, 0);
  } finally {
    release.resolve();
  }

  for (const [id, count] of [["1", 1], ["2", 2], ["3", 3], ["4", 4], ["5", 5], ["legacy", 2]] as const) {
    const gallery = page.locator(`[data-post-id="landscape-${id}"] .image-gallery`);
    await gallery.scrollIntoViewIfNeeded();
    const images = gallery.locator(".image-gallery__item:not([hidden]) img");
    const carousel = count >= (page.viewportSize()!.width <= 600 ? 3 : 5);
    await expect(images).toHaveCount(carousel ? 1 : count);
    for (const image of await images.all()) {
      await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(900);
      await expect(image.locator("..")).not.toHaveClass(/gallery-image--waiting/);
      await expect.poll(() => image.evaluate(img => img.parentElement!.getBoundingClientRect().height - img.getBoundingClientRect().height)).toBeLessThan(2);
    }
    const bounds = (await gallery.boundingBox())!;
    if (id === "2") expect(bounds.height).toBeCloseTo(reservedHeight, 0);
    if (carousel) {
      await gallery.getByRole("button", { name: "Следующее фото" }).click();
      await expect(gallery.locator(".image-gallery__count")).toHaveText(`2 / ${count}`);
      await expect.poll(() => images.first().evaluate(img => img.parentElement!.getBoundingClientRect().height - img.getBoundingClientRect().height)).toBeLessThan(2);
      expect((await gallery.boundingBox())!.height).toBeCloseTo(bounds.height, 0);
      await gallery.getByRole("button", { name: "Предыдущее фото" }).click();
      await expect(gallery.locator(".image-gallery__count")).toHaveText(`1 / ${count}`);
    } else if (count > 1) {
      const expectedHeight = count === 4 ? (bounds.width - 4) / 5 * 2 + 4 : count === 3 ? (bounds.width + 0.8) / 3.2 : (bounds.width - 4) / 5;
      expect(bounds.height).toBeCloseTo(expectedHeight, 0);
    }
    await gallery.getByRole("button", { name: `Открыть изображение 1 из ${count}` }).click();
    await expect(page.getByRole("dialog", { name: "Просмотр изображения" })).toBeVisible();
    await page.keyboard.press("Escape");
  }
  const initialViewport = page.viewportSize()!;
  const threePhotos = page.locator('[data-post-id="landscape-3"] .image-gallery');
  // WebKit can exclude the styled scrollbar from the media-query width.
  const mediaGutter = await page.evaluate(() => matchMedia(`(width: ${innerWidth}px)`).matches ? 0 : innerWidth - document.documentElement.clientWidth);
  for (const width of [600, 601]) {
    await page.setViewportSize({ width: width + mediaGutter, height: initialViewport.height });
    await threePhotos.scrollIntoViewIfNeeded();
    await expect.poll(() => page.evaluate(size => matchMedia(`(width: ${size}px)`).matches, width)).toBe(true);
    await expect(threePhotos.locator(".image-gallery__item:not([hidden])")).toHaveCount(width === 600 ? 1 : 3);
    const bounds = (await threePhotos.boundingBox())!;
    expect(bounds.height).toBeCloseTo(width === 600 ? bounds.width / 3 : (bounds.width + 0.8) / 3.2, 0);
  }
  await page.setViewportSize(initialViewport);
  for (const path of ["/posts/landscape-2", "/c/group"]) {
    await page.goto(origin + path);
    const gallery = page.locator('[data-post-id="landscape-2"] .image-gallery');
    await expect(gallery).toBeVisible();
    const { width, height } = (await gallery.boundingBox())!;
    expect(height).toBeCloseTo((width - 4) / 5, 0);
  }
});

test("306 group header keeps the title readable with image controls and larger text", async ({ page }) => {
  test.skip(page.viewportSize()!.width > 1100, "Narrow group header only");
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const group = { id: "header-group", slug: "header-group", name: "Очень длинное название любимой тестовой группы", createdAt, description: "",
    memberCount: 123, joinedByMe: true, myRole: "admin", permissions: DEFAULT_COMMUNITY_PERMISSIONS,
    actions: { publish: true, editAppearance: true, manageMembers: true } };
  await page.route("**/api/communities/header-group", route => route.fulfill({ json: group }));
  await page.route("**/api/communities/header-group/team", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/communities/header-group/posts", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  for (const width of [320, 360, 480, 481]) {
    await page.setViewportSize({ width, height: 850 });
    await page.goto(`${origin}/c/header-group`);
    const title = page.getByRole("heading", { name: group.name, exact: true });
    const buttons = page.locator(".community-head__actions button");
    await expect(title).toBeVisible();
    await expect(buttons).toHaveCount(4);
    const normalSize = await title.evaluate(element => parseFloat(getComputedStyle(element).fontSize));
    for (const fontSize of ["100%", "150%"]) {
      await page.evaluate(size => { document.documentElement.style.fontSize = size; }, fontSize);
      expect.soft((await title.boundingBox())!.width, `${width}px at ${fontSize} text`).toBeGreaterThanOrEqual(100);
      expect.soft(await title.evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const bounds = element.closest(".community-head")!.getBoundingClientRect();
        return [...range.getClientRects()].every(line => line.left >= bounds.left - 1 && line.right <= bounds.right + 1);
      })).toBe(true);
      const boxes = await Promise.all((await buttons.all()).map(button => button.boundingBox()));
      for (const box of boxes) {
        expect.soft(box!.width).toBeGreaterThanOrEqual(44);
        expect.soft(box!.height).toBeGreaterThanOrEqual(44);
        expect.soft(box!.x).toBeGreaterThanOrEqual(0);
        expect.soft(box!.x + box!.width).toBeLessThanOrEqual(width);
      }
      for (let i = 1; i < boxes.length; i++) {
        const previous = boxes[i - 1]!, current = boxes[i]!;
        expect.soft(current.x >= previous.x + previous.width || current.y >= previous.y + previous.height).toBe(true);
      }
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    expect.soft(await title.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThan(normalSize);
    await page.getByRole("button", { name: "Управление группой", exact: true }).click();
    await expect(page.locator(".community-management")).toBeVisible();
  }
});

test("302 a replaced status survives the previous deadline and a timed status expires", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  let status: { text: string; expiresAt: string | null } | undefined;
  await page.route("**/api/users/viewer", route => route.fulfill({ json: { ...viewer, status } }));
  await page.route("**/api/users/me", route => {
    const next = route.request().postDataJSON().status;
    status = next && { text: next.text, expiresAt: next.minutes ? new Date(Date.now() + 1500).toISOString() : null };
    return route.fulfill({ json: viewer });
  });
  await page.goto(origin + "/u/viewer");
  const input = page.getByLabel("Текст статуса");
  const save = page.getByRole("button", { name: "Сохранить", exact: true });
  const edit = page.getByRole("button", { name: "Изменить статус" });
  const add = page.getByRole("button", { name: "Добавить статус" });
  await add.click();
  await input.fill("🎧 Первый");
  await page.getByLabel("Снять статус").selectOption("30");
  await save.click();
  await expect(edit).toHaveText("🎧 Первый");
  const deadline = Date.parse(status!.expiresAt!);
  await edit.click();
  await input.fill("Второй");
  await save.click();
  await expect.poll(() => Date.now()).toBeGreaterThan(deadline);
  await expect(edit).toHaveText("Второй");
  await edit.click();
  await page.getByLabel("Снять статус").selectOption("60");
  await save.click();
  await expect(edit).toHaveText("Второй");
  await expect(add).toBeVisible();
});

test("desktop social preview on authors, groups and comments, never on touch", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const community = { id: "club", slug: "club", name: "Путешествия" };
  const shared = { count: 4, friends: [
    { username: "alice", displayName: "Алиса" }, { username: "boris", displayName: "Борис" },
    { username: "anna", displayName: "Анна" },
  ] };
  let requests = 0;
  let follows = 0;
  let removed = 0;
  let joins = 0;
  let leaves = 0;
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.routeWebSocket("**/socket.io/?**", socket => {
    socket.onMessage(message => {
      if (String(message).startsWith("40")) socket.send('40{"sid":"fixture"}');
      if (message === '42["music:watch","author","hover"]') {
        const track = { ...posts[0]!.musicAttachments[0], artist: "Луна", title: "Огни города" };
        socket.send("42" + JSON.stringify(["music:playing", { ownerId: "author", track }]));
      }
    });
    socket.send('0{"sid":"fixture","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}');
  });
  await page.route(/\/api\/posts(?:\?.*)?$/, route => route.fulfill({ json: { items: [
    { ...posts[0], musicAttachments: [], commentCount: 1 },
    { ...posts[1], musicAttachments: [], community },
  ], nextCursor: null } }));
  await page.route("**/api/posts/fixture-0/comments", route => route.fulfill({ json: [{
    id: "comment", postId: "fixture-0", author: { ...viewer, id: "sasha", username: "sasha" },
    createdAt, content: "Здорово!", likeCount: 0, likedByMe: false,
  }] }));
  await page.route("**/api/users/*/preview", route => {
    requests++;
    const author = route.request().url().includes("/author/");
    return route.fulfill({ json: {
      handle: author ? "author" : "sasha", name: author ? "Марина" : "Саша",
      userId: author ? "author" : "sasha", bannerUrl: "/bubble-background.jpg",
      badges: [{ id: "cat", caption: "Кот" }], nicknameBadge: { id: "moon", caption: "Луна" },
      status: { text: "На прогулке", expiresAt: null },
      description: "Фотографирую города и путешествую по России.", shared,
      relationship: author ? (follows ? "sent" : "none") : (removed ? "incoming" : "friends"),
    } });
  });
  await page.route("**/api/communities/club/preview", route => {
    requests++;
    return route.fulfill({ json: { name: community.name, handle: "club", description: "Походы выходного дня", shared, joinedByMe: joins > leaves, canLeave: joins > leaves } });
  });
  await page.route("**/api/communities/club/join", route => {
    if (route.request().method() === "DELETE") leaves++;
    else if (route.request().method() === "POST") joins++;
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/users/sasha/follow", route => {
    expect(route.request().method()).toBe("DELETE");
    removed++;
    return route.fulfill({ json: { ...viewer, username: "sasha", followedByMe: false, followsMe: true } });
  });
  await page.route("**/api/users/author/follow", route => {
    expect(route.request().method()).toBe("PUT");
    follows++;
    return route.fulfill({ json: { ...posts[0]!.author, followedByMe: true, followsMe: false } });
  });
  await page.goto(origin);
  const first = page.locator('[data-post-id="fixture-0"]');
  const link = first.locator(".user-link");
  const card = page.locator(".social-hover");
  await expect(link).toBeVisible();
  expect(requests).toBe(0);
  await link.hover();
  if (page.viewportSize()!.width < 768) {
    await page.waitForTimeout(500);
    await expect(card).toHaveCount(0);
    expect(requests).toBe(0);
    await link.tap();
    await expect(page).toHaveURL(origin + "/u/author");
    return;
  }
  await expect(card).toContainText("@author");
  await expect(card).toContainText("Общие друзья (4): Алиса, Борис, Анна и ещё 1");
  await expect(card.locator(".social-hover-banner img")).toBeVisible();
  await expect(card.locator(".profile-status")).toHaveText("На прогулке");
  await expect(card.locator(".badge-icon")).toHaveCount(2);
  await expect(card.locator(".online-status")).toHaveAttribute("data-online", "true");
  await expect(card.locator(".profile-playing")).toContainText("Луна — Огни города");
  await expect(card).toHaveCSS("transition-duration", "0.08s, 0.08s");
  await card.hover();
  await page.waitForTimeout(300);
  await expect(card).toBeInViewport({ ratio: 1 });
  await card.getByRole("button", { name: "Добавить в друзья" }).click();
  await expect(card.getByRole("button", { name: "Заявка отправлена" })).toBeDisabled();
  expect(follows).toBe(1);
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await page.locator('[data-post-id="fixture-1"] .profile-avatar-link').hover();
  await expect(card).toContainText("@club");
  await expect(card).toContainText("Из ваших друзей подписаны");
  await expect(card.getByRole("link", { name: "Написать сообщение" })).toHaveCount(0);
  await card.getByRole("button", { name: "Вступить в группу" }).click();
  await card.getByRole("button", { name: "Выйти из группы" }).click();
  expect(joins).toBe(1);
  await card.getByRole("button", { name: "Подтвердить выход" }).click();
  await expect(card.getByRole("button", { name: "Вступить в группу" })).toBeEnabled();
  expect(leaves).toBe(1);
  await page.mouse.move(2, 2);
  await expect(card).toHaveCount(0);
  await first.getByRole("button", { name: /комментар/i }).click();
  await first.locator(".inline-comment .repost-comment-meta a").hover();
  await expect(card).toContainText("@sasha");
  const remove = card.getByRole("button", { name: "Удалить из друзей" });
  await expect(remove).toBeVisible();
  await expect(card.getByRole("link", { name: "Написать сообщение" })).toHaveAttribute("href", "/messages?to=sasha");
  await remove.click();
  await card.getByRole("button", { name: "Отмена" }).click();
  await expect(remove).toBeEnabled();
  expect(removed).toBe(0);
  await remove.click();
  await card.getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(card.getByRole("button", { name: "Добавить в ответ" })).toBeVisible();
  expect(removed).toBe(1);
  await card.locator(".social-hover-name").click();
  await expect(page).toHaveURL(origin + "/u/sasha");
  await expect(card).toHaveCount(0);
});

test("302 banner meets the card edges and now playing keeps its size", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const profile = { ...viewer, id: "author", username: "author", displayName: "Марина", bio: "Фотографирую город",
    bannerUrl: "/bubble-background.jpg", status: { text: "📷 На прогулке", expiresAt: null } };
  const tracks = ["Ночь", "Огни города", "Парк"].map((title, i) => ({ ...posts[i]!.musicAttachments[0], artist: "Луна", title }));
  await page.route("**/api/users/author", route => route.fulfill({ json: profile }));
  await page.route("**/api/users/author/music", route => route.fulfill({ json: { status: "visible", tracks } }));
  await page.route("**/api/users/author/posts*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/users/author/friends/access", route => route.fulfill({ json: { canView: false } }));
  const watch = Promise.withResolvers<(title: string | null) => void>();
  await page.routeWebSocket("**/socket.io/?**", socket => {
    socket.onMessage(message => {
      if (String(message).startsWith("40")) socket.send('40{"sid":"fixture"}');
      if (message === '42["music:watch","author"]') watch.resolve(title => {
        const track = title ? { ...tracks[0], title } : null;
        socket.send("42" + JSON.stringify(["music:playing", { ownerId: "author", track }]));
      });
    });
    socket.send('0{"sid":"fixture","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}');
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(origin + "/u/author");
  await expect(page.locator(".profile-status")).toHaveText(profile.status.text);
  await expect(page.locator(".profile-music .music-page__track")).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready);
  const card = (await page.locator(".user-profile").boundingBox())!;
  const banner = (await page.locator(".profile-banner").boundingBox())!;
  const overlay = await page.locator(".user-profile .profile-top").evaluate(el => getComputedStyle(el, "::before").backgroundImage);
  expect(overlay).toBe("none");
  const avatar = (await page.locator(".user-profile .avatar").boundingBox())!;
  const status = (await page.locator(".profile-status").boundingBox())!;
  const name = (await page.locator(".profile-name").boundingBox())!;
  const username = page.locator(".profile-username");
  await expect(username).toHaveText("@author");
  expect(banner.x - card.x).toBeCloseTo(1);
  expect(banner.y - card.y).toBeCloseTo(1);
  expect(card.width - banner.width).toBeCloseTo(2);
  expect(avatar.y + avatar.height / 2).toBeCloseTo(banner.y + banner.height);
  expect(status.y).toBeGreaterThanOrEqual(banner.y);
  expect(status.y + status.height).toBeLessThanOrEqual(banner.y + banner.height);
  expect(status.x).toBeGreaterThan(avatar.x + avatar.width);
  expect(name.x).toBeGreaterThan(avatar.x + avatar.width);
  expect(name.y).toBeGreaterThanOrEqual(banner.y + banner.height);
  expect(name.y).toBeLessThan(avatar.y + avatar.height);
  expect((await username.boundingBox())!.y).toBeGreaterThanOrEqual(name.y + name.height);
  await expect(page.locator(".profile-top")).not.toContainText("Дата регистрации");
  const toggle = page.locator(".profile-about-toggle");
  const color = await toggle.locator("strong").evaluate(el => getComputedStyle(el).color);
  await toggle.hover();
  await expect(toggle.locator("strong")).toHaveCSS("color", color);
  await toggle.click();
  await expect(page.locator(".profile-expanded dt", { hasText: "Дата регистрации" })).toBeVisible();
  await expect(page.locator(".profile-expanded")).toContainText(new Date(profile.createdAt).toLocaleDateString("ru-RU"));
  await toggle.click();
  const header = page.locator(".profile-music__header");
  const idle = await header.boundingBox();
  const play = await watch.promise;
  play("Ночь");
  const playing = header.getByRole("button", { name: /Сейчас играет/ });
  await expect(playing).toHaveAttribute("title", "Луна — Ночь");
  await expect(playing).toHaveText("Луна — Ночь");
  const titleMotion = () => playing.locator(".profile-playing__name > span").evaluate(el => el.getAnimations().length);
  expect(await titleMotion()).toBe(0);
  expect(idle!.height).toBeLessThanOrEqual(32);
  const short = await playing.boundingBox();
  const bar = playing.locator(".profile-playing__wave i").first();
  await expect(bar).toHaveCSS("animation-name", "profile-wave");
  const long = "Очень длинное название ".repeat(6);
  play(long);
  await expect(playing).toHaveAttribute("title", "Луна — " + long);
  await expect.poll(titleMotion).toBe(1);
  expect(await playing.boundingBox()).toEqual(short);
  expect(await header.boundingBox()).toEqual(idle);
  expect(await playing.locator(".profile-playing__name").evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(bar).toHaveCSS("animation-name", "none");
  await expect.poll(titleMotion).toBe(0);
  play(null);
  await expect(playing).toHaveCount(0);
  expect(await header.boundingBox()).toEqual(idle);
});

test("302 only selected tabs use the header gradient and mobile navigation keeps its underline", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, appearance: { primaryColor: "#e91e63" } },
  } }));
  await page.goto(origin);
  const tabs = page.getByRole("tablist", { name: "Лента" });
  await expect(tabs).toBeVisible();
  const gradient = await page.locator(".header").evaluate(el => getComputedStyle(el).backgroundImage);
  for (const name of ["Подписки", "Все записи"]) {
    const tab = tabs.getByRole("tab", { name, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(tab).toHaveCSS("background-image", gradient);
    await expect(tabs.locator('[aria-selected="false"]')).not.toHaveCSS("background-image", gradient);
  }
  if (page.viewportSize()!.width < 768) {
    const active = page.locator(".bottom-nav .tab-link.active");
    await expect(active).toHaveCSS("background-image", "none");
    expect(await active.evaluate(el => getComputedStyle(el, "::before").height)).toBe("3px");
  }
});

async function expectCenteredPeople(card: Locator) {
  await expect(card.locator(".friend-preview").first()).toBeVisible();
  const gaps = await card.evaluate(panel => {
    const bottom = panel.getBoundingClientRect().bottom - parseFloat(getComputedStyle(panel).borderBottomWidth);
    const heading = panel.querySelector(".profile-friends-heading")!.getBoundingClientRect();
    const avatars = Array.from(panel.querySelectorAll(".friend-preview .avatar"), el => el.getBoundingClientRect().top);
    const captions = Array.from(panel.querySelectorAll(".friend-preview > :last-child"), el => el.getBoundingClientRect().bottom);
    return { top: Math.min(...avatars) - heading.bottom, bottom: bottom - Math.max(...captions) };
  });
  expect(gaps.top).toBeGreaterThan(0);
  expect(Math.abs(gaps.top - gaps.bottom)).toBeLessThan(1);
}

async function expectBannerTooltip(header: Locator) {
  const button = header.getByRole("button", { name: "Загрузить баннер" });
  const tip = header.locator(".profile-banner-add .profile-action-tooltip");
  await expect(tip).toHaveText("Загрузить баннер");
  await expect(button).not.toHaveAttribute("title");
  if (await button.evaluate(() => matchMedia("(any-hover: hover)").matches)) {
    await button.hover();
    await expect(tip).toBeInViewport({ ratio: 1 });
    await expect(tip).toBeVisible();
    expect((await tip.boundingBox())!.x).toBeGreaterThanOrEqual((await button.boundingBox())!.x - 1);
  } else {
    const chooser = header.page().waitForEvent("filechooser");
    await button.tap();
    await (await chooser).setFiles([]);
    await expect(tip).toBeHidden();
  }
}

test("302 profiles without banners keep About flush and show a banner upload tooltip", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  for (const username of ["viewer", "author"]) {
    await page.route("**/api/users/" + username, route => route.fulfill({
      json: { ...viewer, username, id: username, bannerUrl: null, bio: "Описание ".repeat(18) },
    }));
    await page.goto(origin + "/u/" + username);
    const header = page.locator(".user-profile");
    const about = header.locator(".profile-about-toggle");
    await expect(about).toBeVisible();
    if (username === "viewer") await expectBannerTooltip(header);
    for (const expanded of [false, true]) {
      const box = (await header.boundingBox())!;
      const bar = (await about.boundingBox())!;
      expect(bar.x).toBeCloseTo(box.x + 1, 0);
      expect(bar.width).toBeCloseTo(box.width - 2, 0);
      if (expanded) {
        const content = (await header.locator(".profile-expanded").boundingBox())!;
        expect(content.y).toBeGreaterThanOrEqual(bar.y + bar.height);
      }
      await about.click();
    }
    await expect(about).toHaveAttribute("aria-expanded", "false");
  }
});

test("302 group images crop independently, retain edits and respect visitor permissions", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const group = { slug: "hiking", id: "hiking", name: "В горы", description: "Дневник походов", createdAt, memberCount: 2,
    joinedByMe: true, myRole: "owner", permissions: DEFAULT_COMMUNITY_PERMISSIONS,
    actions: { publish: true, editAppearance: true, manageMembers: true } };
  const writes: unknown[] = [];
  await page.route("**/api/communities/hiking", route => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON();
      writes.push(body);
      Object.assign(group, body);
    }
    return route.fulfill({ json: group });
  });
  await page.route("**/api/communities/hiking/team", route => route.fulfill({ json: { items: [
    { ...viewer, role: "owner", note: "Организатор" },
  ], nextCursor: null } }));
  await page.route("**/api/communities/hiking/posts*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/uploads?*", route => route.fulfill({ json: {
    url: route.request().url().includes("preview=post") ? "/bubble-background.jpg" : "/favicon-v4.png",
  } }));
  await page.goto(origin + "/c/hiking");
  const header = page.locator(".community-head");
  await expectBannerTooltip(header);
  for (const banner of [true, false]) {
    const choose = page.waitForEvent("filechooser");
    await header.getByRole("button", { name: banner ? "Загрузить баннер" : "Изменить фото группы" }).click();
    await (await choose).setFiles("apps/web/public/favicon-v4.png");
    const dialog = page.locator(".avatar-crop");
    await dialog.getByRole("slider").press("ArrowRight");
    await dialog.getByRole("button", { name: banner ? "Сохранить баннер" : "Сохранить фото" }).click();
    await expect(dialog).toHaveCount(0);
  }
  expect(writes).toEqual([{ bannerUrl: "/bubble-background.jpg" }, { avatarUrl: "/favicon-v4.png" }]);
  await page.reload();
  await expect(header.locator(".avatar")).toHaveAttribute("src", "/favicon-v4.png");
  await expect(header.locator(".profile-avatar-open")).toHaveCount(0);
  const replace = page.waitForEvent("filechooser");
  await header.getByRole("button", { name: "Изменить фото группы" }).click();
  await (await replace).setFiles([]);
  await expect(page.getByRole("dialog", { name: "Просмотр изображения" })).toBeHidden();
  await expect(header.locator(".profile-banner")).toBeVisible();
  const pencil = header.locator(".profile-banner-pencil");
  await expect(pencil).toHaveCSS("background-image", "none");
  await expect(pencil).toHaveCSS("border-top-style", "none");
  await expect(pencil).toHaveCSS("color", "rgb(255, 255, 255)");
  const photo = (await header.locator(".avatar").boundingBox())!;
  const banner = (await header.locator(".profile-banner").boundingBox())!;
  expect(photo.y + photo.height / 2).toBeCloseTo(banner.y + banner.height);
  await expect(header.locator(".profile-status, .badge-icon, .online-status")).toHaveCount(0);
  await expect(page.locator(".community-team__person")).toContainText("Организатор");
  await expectCenteredPeople(page.locator(".community-team-panel"));
  await header.getByRole("button", { name: "Редактировать группу" }).click();
  const editor = page.locator(".profile-editor");
  await editor.getByLabel("Описание группы").fill("Походы по выходным");
  await editor.getByRole("tab", { name: "Оформление" }).click();
  await editor.getByRole("button", { name: "Удалить баннер" }).click();
  await editor.getByRole("button", { name: "Сохранить группу" }).click();
  await expect(editor).toHaveCount(0);
  expect(writes[2]).toEqual({ description: "Походы по выходным", bannerUrl: null });
  await expect(header.locator(".profile-banner")).toHaveCount(0);
  const about = header.getByRole("button", { name: "О группе" });
  const bounds = (await header.boundingBox())!;
  const collapsed = (await about.boundingBox())!;
  expect(collapsed.x).toBeCloseTo(bounds.x + 1, 0);
  expect(collapsed.width).toBeCloseTo(bounds.width - 2, 0);
  expect(collapsed.y + collapsed.height).toBeCloseTo(bounds.y + bounds.height - 1, 0);
  await about.click();
  const expanded = (await about.boundingBox())!;
  expect(expanded.width).toEqual(collapsed.width);
  const description = (await header.locator(".profile-bio").boundingBox())!;
  expect(description.y - expanded.y - expanded.height).toBeGreaterThanOrEqual(8);
  await expect(header.locator(".profile-expanded")).toContainText("Дата создания");
  await about.click();
  await expect(about).toContainText("Походы по выходным");
  Object.assign(group, { myRole: "member", bannerUrl: "/bubble-background.jpg", actions: { publish: false, editAppearance: false, manageMembers: false } });
  await page.reload();
  await expect(header.locator(".profile-banner")).toBeVisible();
  await expect(header.locator('input[type="file"], .profile-avatar-edit, .profile-banner-edit')).toHaveCount(0);
  await expect(header.getByRole("button", { name: "Выйти из группы" })).toBeVisible();
  await expect(header.getByRole("button", { name: "О группе", exact: false })).toContainText("Походы по выходным");
});

test("302 profile headings, menu and confirmations follow the header theme", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const mobile = page.viewportSize()!.width < 768;
  const profile = { ...viewer, displayName: "Люми", bannerUrl: "/bubble-background.jpg", avatarUrl: "/favicon-v4.png",
    status: { text: "В горах до воскресенья 🏔️", expiresAt: null },
    badges: [{ id: "demo", caption: "Значок" }, { id: "second", caption: "Значок 2" }] };
  let primaryColor: string | undefined;
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, appearance: { primaryColor } },
  } }));
  await page.route("**/api/badges/*/icon", route => route.fulfill({ path: "apps/web/public/favicon-v3.png" }));
  await page.route("**/api/users/viewer", route => route.fulfill({ json: profile }));
  await page.route("**/api/users/viewer/friends/access", route => route.fulfill({ json: { canView: true, count: 1 } }));
  await page.route("**/api/users/viewer/friends?*", route => route.fulfill({ json: { items: [{ ...viewer, id: "friend", username: "friend" }], nextCursor: null } }));
  await page.route("**/api/users/viewer/music", route => route.fulfill({ json: { status: "visible", tracks: [] } }));
  await page.route("**/api/users/viewer/posts*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  let previous = "none";
  for (const color of [undefined, "#00bd71"]) {
    primaryColor = color;
    await page.goto(origin + "/u/viewer");
    await expect(page.locator("a.profile-friends-heading")).toBeVisible();
    const gradient = await page.locator(".header").evaluate(el => getComputedStyle(el).backgroundImage);
    expect(gradient).not.toBe(previous);
    previous = gradient;
    for (const selector of [".profile-about-toggle", ".profile-music__header", ".profile-friends-heading",
      ...(mobile ? [] : [".left-nav .side-link.active", ".right-rail .telegram-widget strong", ".right-rail .telegram-widget__link"])]) {
      await expect(page.locator(selector)).toHaveCSS("background-image", gradient);
    }
    await page.locator(".composer textarea").first().fill("Проверка");
    await expect(page.locator(".composer-footer > .btn").last()).toHaveCSS("background-image", gradient);
    await page.getByRole("button", { name: "Редактировать профиль" }).click();
    const dialog = page.locator(".profile-editor");
    await expect(dialog.getByRole("button", { name: "Сохранить профиль" })).toHaveCSS("background-image", gradient);
    await expect(dialog.getByRole("button", { name: "Отмена" })).not.toHaveCSS("background-image", gradient);
    await dialog.getByLabel("Местоимение").selectOption("Она");
    await dialog.getByRole("button", { name: "Отмена" }).click();
    await expect(page.getByRole("button", { name: "Сохранить", exact: true })).toHaveCSS("background-image", gradient);
    await expect(page.getByRole("button", { name: "Выйти без сохранения" })).not.toHaveCSS("background-image", gradient);
  }
});

test("302 owner avatar straddles the cover with badges and a long status", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const profile = { ...viewer, bannerUrl: "/bubble-background.jpg", badges: [{ id: "first", caption: "Значок" }],
    status: { text: "Длинный статус ".repeat(8), expiresAt: null } };
  await page.route("**/api/users/viewer", route => route.fulfill({ json: profile }));
  await page.goto(origin + "/u/viewer");
  const header = page.locator(".user-profile .profile-top");
  await expect(header.locator(".profile-badges")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 650, 651, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    if (width <= 650) {
      const badges = (await header.locator(".profile-badges").boundingBox())!;
      const photo = (await header.locator(".avatar").boundingBox())!;
      expect(badges.y - photo.y - photo.height).toBeGreaterThanOrEqual(10);
      const actions = (await header.locator(":scope > .row").boundingBox())!;
      const about = (await page.locator(".profile-about-toggle").boundingBox())!;
      const spacing = actions.y - badges.y - badges.height;
      expect(spacing).toBeCloseTo(10);
      const border = await header.evaluate(el => parseFloat(getComputedStyle(el).borderBottomWidth));
      expect(about.y - actions.y - actions.height - border).toBeCloseTo(spacing);
    }
    const cover = (await header.locator(".profile-banner").boundingBox())!;
    const avatar = (await header.locator(".avatar").boundingBox())!;
    const status = (await header.locator(".profile-status").boundingBox())!;
    const name = (await header.locator(".profile-name").boundingBox())!;
    expect(avatar.y + avatar.height / 2).toBeCloseTo(cover.y + cover.height);
    expect(status.y).toBeGreaterThanOrEqual(cover.y);
    expect(status.y + status.height).toBeLessThanOrEqual(cover.y + cover.height);
    expect(name.x).toBeGreaterThan(avatar.x + avatar.width);
    expect(name.y).toBeGreaterThanOrEqual(status.y + status.height);
    expect(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
});

test("302 profile contacts and interests use compact cards and preserve new fields", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const profile = { ...viewer, details: { fields: {}, links: [] } };
  await page.route("**/api/users/viewer", route => route.fulfill({ json: profile }));
  await page.route("**/api/users/me", route => {
    Object.assign(profile, route.request().postDataJSON());
    return route.fulfill({ json: viewer });
  });
  await page.goto(origin + "/u/viewer");
  await page.getByRole("button", { name: "Редактировать профиль" }).click();
  const dialog = page.locator(".profile-editor");
  await dialog.getByRole("tab", { name: "Контакты" }).click();
  const add = dialog.getByRole("button", { name: "Добавить ссылку" });
  await expect(add).toHaveCSS("border-top-style", "dashed");
  for (const [service, url] of [["Telegram", "https://t.me/test"], ["YouTube", "https://youtube.com/@test"], ["site", "https://example.org/"]] as const) {
    await add.click();
    const card = dialog.locator(".profile-link-row").last();
    const address = card.getByLabel("Адрес ссылки");
    await expect(address).toBeFocused();
    await card.getByLabel("Площадка").selectOption(service);
    await address.fill(url);
    const inputs = await card.locator("input").evaluateAll(items => items.map(el => el.getBoundingClientRect()));
    expect(inputs[1]!.top).toBeGreaterThan(inputs[0]!.bottom);
  }
  await dialog.getByLabel("Подпись ссылки").fill("Сайт");
  await dialog.getByRole("button", { name: "Удалить ссылку 2" }).click();
  await expect(dialog.getByLabel("Площадка").last()).toHaveValue("site");
  const panel = dialog.getByRole("tabpanel");
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole("tab", { name: "Интересы" }).click();
  await expect(panel.locator(".profile-field-label")).toHaveText([
    "О моих интересах", "Музыка", "Игры", "Фильмы", "ТВ-шоу", "Книги", "Аниме", "Любимые цитаты", "Другие предпочтения",
  ]);
  await expect(panel.locator(".profile-field-label svg")).toHaveCount(8);
  const fields = await panel.locator("textarea").evaluateAll(items => items.map(el => el.getBoundingClientRect()));
  for (const i of [1, 3, 5]) {
    expect(fields[i]!.top).toEqual(fields[i + 1]!.top);
    expect(fields[i]!.right).toBeLessThan(fields[i + 1]!.left);
  }
  for (const i of [0, 7, 8]) expect(fields[i]!.width).toBeGreaterThan(fields[1]!.width * 2);
  await dialog.getByLabel("Аниме").fill("Врата Штайна");
  await dialog.getByLabel("Другие предпочтения").fill("Чай");
  await dialog.getByRole("button", { name: "Сохранить профиль" }).click();
  await expect(dialog).toHaveCount(0);
  expect(profile.details).toMatchObject({
    fields: { anime: "Врата Штайна", other: "Чай" },
    links: [{ service: "Telegram", url: "https://t.me/test" }, { service: "site", url: "https://example.org/", label: "Сайт" }],
  });
  await page.locator(".profile-about-toggle").click();
  await expect(page.locator(".profile-expanded")).toContainText("Врата Штайна");
});

test("302 profile editor keeps drafts and actions across sections and validates hidden fields", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const profile = { ...viewer, details: { fields: { relationship: "лор" }, links: [] } };
  let saves = 0;
  await page.route("**/api/users/viewer", route => route.fulfill({ json: profile }));
  await page.route("**/api/users/me", route => {
    saves++;
    const draft = route.request().postDataJSON();
    if (saves === 1) expect(draft.details.fields).toMatchObject({ pronoun: "Она", relationship: "Замужем" });
    else expect(draft.details.fields).not.toHaveProperty("relationship");
    expect(draft.details).toMatchObject({
      fields: { city: "Омск", quotes: "Цитата" },
      birthday: { date: "2000-02-29", showYear: false },
      extra: [{ label: "Спорт", text: "Теннис", section: "contacts" }],
    });
    Object.assign(profile, draft);
    return route.fulfill({ json: viewer });
  });
  await page.goto(origin + "/u/viewer");
  const open = page.getByRole("button", { name: "Редактировать профиль" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Редактировать профиль" });
  const tab = (name: string) => dialog.getByRole("tab", { name, exact: true });
  const save = dialog.getByRole("button", { name: "Сохранить профиль" });
  const frame = (await dialog.boundingBox())!;
  const bar = (await dialog.locator("header").boundingBox())!;
  const title = (await dialog.locator("h2").boundingBox())!;
  expect(bar.height).toBe(26);
  expect(Math.abs(title.y + title.height / 2 - bar.y - 13)).toBeLessThan(2);
  expect((await dialog.locator(".aero-window-close button").boundingBox())!.y - frame.y).toBeLessThan(3);
  const footer = await save.boundingBox();
  const relationship = dialog.getByLabel("Семейное положение");
  await expect(relationship).toHaveValue("");
  await expect(relationship).not.toContainText("лор");
  await dialog.getByLabel("Местоимение").selectOption("Он");
  await relationship.selectOption("Женат");
  await dialog.getByLabel("Местоимение").selectOption("Она");
  await expect(relationship).toHaveValue("Замужем");
  await expect(relationship).not.toContainText("Женат");
  await dialog.getByLabel("День рождения").fill("2000-02-29");
  await tab("Основное").press("ArrowRight");
  await dialog.getByLabel("Город").fill("Омск");
  await tab("Интересы").click();
  const quotes = dialog.getByLabel("Любимые цитаты");
  const empty = (await quotes.boundingBox())!.height;
  await quotes.fill("Первая строка\n".repeat(16));
  await expect(quotes).toHaveCSS("resize", "none");
  await expect(quotes).toHaveCSS("box-shadow", "none");
  await expect(quotes).toHaveCSS("outline-style", "none");
  expect((await quotes.boundingBox())!.height).toBeGreaterThan(empty);
  expect((await quotes.boundingBox())!.height).toBeLessThanOrEqual(160);
  await quotes.fill("Цитата");
  await tab("Дополнительно").click();
  const add = dialog.getByRole("button", { name: "Добавить поле" });
  for (let i = 0; i < 7; i++) await add.click();
  await expect(add).toHaveCount(0);
  expect(await dialog.boundingBox()).toEqual(frame);
  expect(await save.boundingBox()).toEqual(footer);
  await expect(save).toBeInViewport();
  await tab("Оформление").click();
  await save.click();
  await expect(tab("Дополнительно")).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByRole("alert")).toBeVisible();
  expect(saves).toBe(0);
  for (let i = 7; i > 1; i--) await dialog.getByRole("button", { name: "Удалить поле " + i }).click();
  await dialog.getByLabel("Название").fill("Спорт");
  await dialog.getByLabel("Текст").fill("Теннис");
  await dialog.getByLabel("Отображение").selectOption("contacts");
  const prompt = page.getByRole("dialog", { name: "Несохранённые изменения" });
  await page.keyboard.press("Escape");
  await prompt.getByRole("button", { name: "Остаться" }).click();
  await expect(dialog.getByLabel("Текст")).toHaveValue("Теннис");
  await dialog.getByRole("button", { name: "Закрыть редактирование" }).click();
  await prompt.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator(".profile-about-toggle").click();
  const about = page.locator(".profile-expanded");
  await expect(about).toContainText("29 февраля");
  await expect(about).not.toContainText("2000");
  await expect(about.locator("section").filter({ hasText: "Контактная информация" })).toContainText("Теннис");
  await expect(about).toContainText("Цитата");
  await open.click();
  await expect(dialog.getByLabel("День рождения")).toHaveValue("2000-02-29");
  await dialog.getByLabel("Семейное положение").selectOption("Встречаюсь");
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await prompt.getByRole("button", { name: "Выйти без сохранения" }).click();
  await expect(about).toContainText("Замужем");
  expect(saves).toBe(1);
  await open.click();
  await dialog.getByLabel("Семейное положение").selectOption("");
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(about).not.toContainText("Семейное положение");
  expect(saves).toBe(2);
});

const animatedWebP = Buffer.from("UklGRtYAAABXRUJQVlA4WAoAAAACAAAAHwAADwAAQU5JTQYAAAD/////AABBTk1GVAAAAAAAAAAAAB8AAA8AAHgAAAJWUDggPAAAADADAJ0BKiAAEAA+bSyRRaQioZgEAEAGxKALsugH4AAIRQAA/vCbQ/+QXLC65Gv/yA/5Af8gP/4+C7MAAEFOTUZOAAAAAAAAAAAAHwAADwAAUAAAAFZQOCA2AAAAdAIAnQEqIAAQAD5tLJFFgwCAAADYlADsAAIGwAD++R3b//5Af/5Af/5Af/yA//4hd7IDAAAA", "base64");

for (const format of ["GIF", "WebP"]) test(`302 banner and avatar send the original animated ${format} and selected crop`, async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const profile = { ...viewer, bannerUrl: "/bubble-background.jpg", avatarFrame: { effect: "pulse", color: "#1177cc", intensity: 3 } };
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: { accessToken: "fixture", user: profile } }));
  await page.route("**/api/users/viewer", route => route.fulfill({ json: profile }));
  await page.route("**/api/uploads?*", route => route.fulfill({ json: { url: "/uploads/" + "a".repeat(32) + (format === "GIF" ? ".gif" : "-anim.webp") } }));
  await page.route("**/api/users/me", route => route.fulfill({ json: profile }));
  await page.goto(origin + "/u/viewer");
  const header = page.locator(".user-profile .profile-top");
  const banner = header.getByRole("button", { name: "Изменить баннер" });
  await banner.hover({ position: { x: 20, y: 12 } });
  await expect(banner).toHaveCSS("opacity", "1");
  await expect(banner.locator(".profile-banner-pencil")).toBeVisible();
  const dot = (await header.locator(".online-status").boundingBox())!;
  const avatar = header.locator(".avatar");
  expect(dot.width).toBeCloseTo((await avatar.boundingBox())!.width * .18, 0);
  await expect(avatar).toHaveCSS("outline-color", "rgb(17, 119, 204)");
  // WebKit's intercepted request omits binary multipart sections. Inspect the
  // actual FormData passed to XHR before the browser serializes it.
  await page.evaluate(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      if (body instanceof FormData && body.has("file")) Object.assign(window, { lastImageUpload: body });
      return send.call(this, body);
    };
  });
  const animation = format === "GIF" ? Buffer.from("R0lGODlhFAAKAIAAAExpcQAAACH/C05FVFNDQVBFMi4wAwECAAAh+QQFDAAAACwAAAAAFAAKAAACDIyPqcvtD6OctNrrCgAh+QQFCAAAACwAAAAAFAAKAIBMaXHm5uYCDIyPqcvtD6OctNrrCgA7", "base64") : animatedWebP;
  for (const isBanner of [true, false]) {
    const chooser = page.waitForEvent("filechooser");
    if (isBanner) await banner.click({ position: { x: 20, y: 12 } });
    else await header.getByRole("button", { name: "Изменить фото профиля" }).click();
    await (await chooser).setFiles({ buffer: animation, mimeType: "image/" + format.toLowerCase(), name: "animation." + format.toLowerCase() });
    const dialog = page.getByRole("dialog", { name: isBanner ? "Кадрировать баннер" : "Кадрировать фото" });
    const frame = dialog.locator(".avatar-crop-frame");
    const box = (await frame.boundingBox())!;
    expect(box.width / box.height).toBeCloseTo(isBanner ? 3.6 : 1, 1);
    await expect(dialog.getByRole("slider")).toBeEnabled();
    const zoom = dialog.getByRole("slider");
    await expect(zoom).toHaveValue("0");
    await expect(zoom).toHaveCSS("padding-left", "0px");
    await zoom.press("End");
    await expect(dialog.locator("output")).toHaveText("100%");
    await zoom.press("Home");
    if (page.viewportSize()!.width > 768) {
      await frame.hover();
      await page.mouse.wheel(0, -100);
      await expect.poll(async () => Number(await zoom.inputValue())).toBeGreaterThan(0);
      await zoom.hover();
      await page.mouse.wheel(0, 200);
      await expect(zoom).toHaveValue("0");
    }
    await zoom.press("ArrowRight");
    await frame.press("ArrowUp");
    const upload = page.waitForRequest("**/api/uploads?*");
    const save = page.waitForRequest(req => req.method() === "PATCH" && req.url().endsWith("/users/me"));
    await dialog.getByRole("button", { name: isBanner ? "Сохранить баннер" : "Сохранить фото" }).click();
    const req = await upload;
    expect(req.url()).toContain(isBanner ? "preview=post" : "preview=avatar");
    const sent = await page.evaluate(async () => {
      const form = (window as Window & { lastImageUpload?: FormData }).lastImageUpload!;
      const file = form.get("file") as File;
      return { bytes: [...new Uint8Array(await file.arrayBuffer())], crop: JSON.parse(String(form.get("gifCrop"))) };
    });
    expect(Buffer.from(sent.bytes)).toEqual(animation);
    expect(sent.crop).toMatchObject({ zoom: 1.03, y: .54 });
    expect((await save).postDataJSON()).toHaveProperty(isBanner ? "bannerUrl" : "avatarUrl");
    await expect(dialog).toHaveCount(0);
  }
});

test("302 emoji menu stays opaque with transparent panels", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, appearance: { windowOpacity: 60 } },
  } }));
  await page.goto(origin);
  await expect(page.locator(".aero-home[data-custom-opacity]")).toBeVisible();
  await page.locator(".composer .emoji-input-button").click();
  const panel = page.getByRole("region", { name: "Панель эмодзи" });
  await expect(panel.locator(".chat-emoji__grid button").first()).toBeVisible();
  await expect(panel).toHaveCSS("background-color", /^rgb\(\d+, \d+, \d+\)$/);
});

test("302 animated previews stop offscreen and the viewer still opens the original GIF", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const avatarUrl = "/uploads/" + "a".repeat(32) + ".gif";
  const bannerUrl = "/uploads/" + "b".repeat(32) + "-p0-1200-333-anim.webp";
  const requests: string[] = [];
  const preview = animatedWebP;
  const original = Buffer.from("R0lGODlhFAAKAIAAAExpcQAAACH/C05FVFNDQVBFMi4wAwECAAAh+QQFDAAAACwAAAAAFAAKAAACDIyPqcvtD6OctNrrCgAh+QQFCAAAACwAAAAAFAAKAIBMaXHm5uYCDIyPqcvtD6OctNrrCgA7", "base64");
  await page.route(url => url.pathname === avatarUrl || url.pathname === bannerUrl, route => {
    const url = new URL(route.request().url());
    requests.push(url.pathname + url.search);
    return route.fulfill(url.searchParams.has("w") ? { body: preview, contentType: "image/webp" }
      : { body: original, contentType: "image/gif" });
  });
  await page.route("**/api/users/author", route => route.fulfill({ json: {
    ...viewer, username: "author", id: "author", avatarUrl, bannerUrl, avatarFrame: { effect: "pulse", color: "#1177cc", intensity: 3 },
  } }));
  await page.route("**/api/users/author/posts*", route => route.fulfill({ json: { items: posts.slice(0, 15), nextCursor: null } }));
  await page.goto(origin + "/u/author");
  const header = page.locator(".user-profile .profile-top");
  const avatar = header.locator("img.avatar");
  const banner = header.locator("img.profile-banner");
  const source = (image: Locator) => image.evaluate((img: HTMLImageElement) => img.naturalWidth && img.currentSrc);
  await expect.poll(() => source(avatar)).toMatch(/\.gif\?w=(96|192|320)$/);
  await expect.poll(() => source(banner)).toMatch(/-anim\.webp\?w=(640|1280)$/);
  await expect(header.locator("[data-pulse-halo]")).toHaveCount(1);
  const height = await header.evaluate(el => el.clientHeight);
  await page.evaluate(() => window.scrollTo({ top: 1600, behavior: "instant" }));
  await expect(avatar).not.toHaveAttribute("srcset", /.+/);
  await expect(banner).not.toHaveAttribute("srcset", /.+/);
  await expect(header.locator("[data-pulse-halo]")).toHaveCount(0);
  expect(await header.evaluate(el => el.clientHeight)).toBe(height);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect.poll(() => source(avatar)).toContain("?w=");
  await expect.poll(() => source(banner)).toContain("?w=");
  expect(requests.every(url => url.includes("?w="))).toBe(true);
  await avatar.click();
  const full = page.locator("dialog.image-viewer img");
  await expect.poll(() => source(full)).toContain(avatarUrl + "?direct=1");
  await expect(full).not.toHaveAttribute("srcset", /.+/);
  await page.getByRole("button", { name: "Закрыть просмотр" }).click();
  await expect(avatar).toBeVisible();
});

test("302 profile photos open only for visitors and editable avatars choose a file", async ({ page }, info) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const avatarUrl = "/uploads/" + "a".repeat(32) + "-a3-512.webp";
  await page.route(url => url.pathname === avatarUrl, route => route.fulfill({ path: "apps/web/public/favicon-v4.png" }));
  await page.route("**/api/users/viewer", route => route.fulfill({ json: { ...viewer, avatarUrl, bannerUrl: "/bubble-background.jpg" } }));
  await page.route("**/api/users/author", route => route.fulfill({ json: { ...viewer, username: "author", id: "author", avatarUrl } }));
  await page.route("**/api/communities/other", route => route.fulfill({ json: {
    id: "other", slug: "other", name: "Походы", avatarUrl, description: "", createdAt, memberCount: 1,
    joinedByMe: true, myRole: "member", permissions: DEFAULT_COMMUNITY_PERMISSIONS,
    actions: { publish: false, editAppearance: false, manageMembers: false },
  } }));
  await page.route("**/api/communities/other/team*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/communities/other/posts*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  const header = page.locator(".user-profile .profile-top");
  const open = header.getByRole("button", { name: "Открыть аватарку" });
  const camera = header.getByRole("button", { name: "Изменить фото профиля" });
  const dialog = page.getByRole("dialog", { name: "Просмотр изображения" });
  for (const path of ["/u/author", "/c/other"]) {
    await page.goto(origin + path);
    await expect(header.locator(".profile-avatar-choose")).toHaveCount(0);
    await expect(header.locator("dialog.image-viewer")).toHaveCount(0);
    const photo = open.locator("img.avatar");
    await expect(photo).toBeVisible();
    await expect(photo).toHaveAttribute("srcset", /\?w=/);
    if (info.project.use.hasTouch) await photo.tap();
    else await photo.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(".image-viewer__fit")).not.toHaveCSS("text-shadow", "none");
    const original = dialog.locator("img");
    await expect(original).toHaveAttribute("src", avatarUrl + "?direct=1");
    await expect(original).not.toHaveAttribute("srcset", /.+/);
    await expect.poll(() => original.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    await dialog.getByRole("button", { name: "Исходный размер" }).click();
    await expect(dialog.getByRole("button", { name: "Вместить" })).toBeVisible();
    await dialog.getByRole("button", { name: "Закрыть просмотр" }).click();
    await expect(dialog).toBeHidden();
    await open.press("Enter");
    await expect(dialog.getByRole("button", { name: "Исходный размер" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    await expect(header.locator("dialog.image-viewer")).toHaveCount(0);
  }
  await page.goto(origin + "/u/viewer");
  await expect(camera.locator("img.avatar")).toBeVisible();
  await expect(open).toHaveCount(0);
  const choose = page.waitForEvent("filechooser");
  if (info.project.use.hasTouch) await camera.tap();
  else await camera.click();
  await (await choose).setFiles("apps/web/public/favicon-v4.png");
  await expect(page.getByRole("dialog", { name: "Кадрировать фото" })).toBeVisible();
  await expect(dialog).toBeHidden();
});

test("302 avatar crop supports keyboard zoom and discarding an unsaved photo", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/users/viewer", route => route.fulfill({ json: viewer }));
  let uploads = 0;
  await page.route("**/api/uploads?*", route => { uploads++; return route.abort(); });
  await page.goto(origin + "/");
  await page.locator('a[href="/u/viewer"]:visible').first().click();
  const choose = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Изменить фото профиля" }).click();
  await (await choose).setFiles("apps/web/public/bubble-background.jpg");
  const crop = page.getByRole("dialog", { name: "Кадрировать фото" });
  const slider = crop.getByRole("slider");
  await expect(slider).toBeEnabled();
  const area = crop.locator(".avatar-crop-frame");
  await expect(area).toHaveCSS("border-radius", "0px");
  const photo = area.locator("img");
  const original = (await photo.boundingBox())!;
  await slider.press("ArrowRight");
  await expect.poll(async () => (await photo.boundingBox())!.width).toBeGreaterThan(original.width);
  const x = (await photo.boundingBox())!.x;
  await area.press("ArrowLeft");
  expect((await photo.boundingBox())!.x).toBeLessThan(x);
  await crop.getByRole("button", { name: "Сбросить" }).click();
  await expect(slider).toHaveValue("0");
  await expect(crop.getByRole("button", { name: "Сохранить фото" })).toBeInViewport();
  await page.mouse.click(2, 2);
  const exit = page.getByRole("dialog", { name: "Несохранённые изменения" });
  await exit.getByRole("button", { name: "Выйти без сохранения" }).click();
  await expect(crop).toHaveCount(0);

  await page.getByRole("button", { name: "Редактировать профиль" }).click();
  await page.getByRole("tab", { name: "Оформление" }).click();
  const nested = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Изменить фото", exact: true }).click();
  await (await nested).setFiles("apps/web/public/bubble-background.jpg");
  await expect(slider).toBeEnabled();
  await page.goBack();
  await exit.getByRole("button", { name: "Сохранить" }).click();
  await expect(crop).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Кадрировать" })).toBeVisible();
  await page.goBack();
  await exit.getByRole("button", { name: "Остаться" }).click();
  await expect(page.getByRole("button", { name: "Кадрировать" })).toBeVisible();
  expect(uploads).toBe(0);
});

test("302 changing just the nickname badge refreshes the header and profile", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const badge = { id: "demo", caption: "Звезда" };
  let selected = false;
  const account = () => ({ ...viewer, nicknameBadge: selected ? badge : undefined });
  await page.route("**/api/badges/demo/icon", route => route.fulfill({ path: "apps/web/public/favicon-v3.png" }));
  await page.route("**/api/users/viewer", route => route.fulfill({ json: { ...account(), badges: [badge] } }));
  await page.route("**/api/users/viewer/friends/access", route => route.fulfill({ json: { canView: false } }));
  await page.route("**/api/users/viewer/music", route => route.fulfill({ json: { status: "hidden" } }));
  await page.route("**/api/users/viewer/posts*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/users/me", route => {
    selected = route.request().postDataJSON().badgeSettings.nickname === badge.id;
    return route.fulfill({ json: account() });
  });
  await page.goto(origin + "/u/viewer");
  for (const add of [true, false]) {
    await page.getByRole("button", { name: "Редактировать профиль" }).click();
    const editor = page.locator(".profile-editor");
    await editor.getByRole("tab", { name: "Значки" }).click();
    await editor.locator(".badge-select-trigger").click();
    await editor.locator(".badge-select-option").nth(add ? 1 : 0).click();
    await editor.getByRole("button", { name: "Сохранить профиль" }).click();
    await expect(editor).toHaveCount(0);
    await expect(page.locator(".user-profile .profile-name .badge-icon")).toHaveCount(add ? 1 : 0);
    await expect(page.locator(".nav-profile-name .badge-icon")).toHaveCount(add ? 1 : 0);
  }
});

test("302 navigating between cached profiles keeps exactly one avatar and the correct controls", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const mobile = page.viewportSize()!.width < 768;
  if (mobile) await page.setViewportSize({ width: 320, height: 640 });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const people = [
    { ...viewer, displayName: "Моя страница", avatarUrl: "/favicon-v3.png" },
    { ...viewer, id: "lumi", username: "lumi", displayName: "Люми", avatarUrl: "/favicon-v4.png" },
    { ...viewer, id: "mint", username: "mint", displayName: "Мята", avatarUrl: null },
  ];
  for (const person of people) {
    const path = "**/api/users/" + person.username;
    const items = people.filter(p => p !== person);
    const covered = person.username !== "mint";
    await page.route(path, route => route.fulfill({ json: {
      ...person, bannerUrl: covered ? "/bubble-background.jpg" : null,
      status: covered ? { text: "Статус " + person.displayName, expiresAt: null } : undefined,
      followedByMe: true, followsMe: true, online: person.id === viewer.id,
      badges: covered ? [{ id: "demo", caption: "Значок" }] : [],
    } }));
    await page.route(path + "/posts*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
    await page.route(path + "/friends/access", route => route.fulfill({ json: { canView: true, count: items.length } }));
    await page.route(path + "/friends?*", route => route.fulfill({ json: { items, nextCursor: null } }));
    await page.route(path + "/music", route => route.fulfill({ json: { status: "visible", tracks: [] } }));
  }
  await page.route("**/api/badges/demo/icon", route => route.fulfill({ path: "apps/web/public/favicon-v3.png" }));
  const header = page.locator(".user-profile .profile-top");
  const check = async (index: number) => {
    const user = people[index]!;
    await expect(header.locator(".profile-username")).toHaveText("@" + user.username);
    await expect(header.locator(".avatar")).toHaveCount(1, { timeout: 2000 });
    await expect(header.getByRole("button", { name: "Открыть аватарку" })).toHaveCount(index !== 0 && user.avatarUrl ? 1 : 0);
    if (user.avatarUrl) await expect(header.locator(".avatar")).toHaveAttribute("src", user.avatarUrl);
    else await expect(header.locator(".avatar")).toHaveText("М");
    await expect(header.locator(".profile-avatar-choose, .profile-banner-choose")).toHaveCount(index === 0 ? 2 : 0);
    await expect(header.locator(".profile-status")).toHaveCount(index === 2 ? 0 : 1);
    if (index !== 2) await expect(header.locator(".profile-status")).toHaveText("Статус " + user.displayName);
    await expect(header.locator(".online-status")).toHaveAttribute("data-online", String(index === 0));
    await expect(header.locator(".row .profile-action")).toHaveCount(index === 0 ? 1 : 3);
    await expect(page.locator(".profile-about-toggle")).toHaveAttribute("aria-expanded", "false");
    expect(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect(page.locator(".profile-friends-heading")).toHaveAttribute("href", index ? "/friends/" + user.username : "/friends");
  };
  const visit = async (index: number) => {
    const link = page.locator('.friend-preview[href="/u/' + people[index]!.username + '"]');
    if (mobile) await link.tap();
    else await link.click();
    await check(index);
  };
  await page.goto(origin + "/u/viewer");
  await check(0);
  await expectCenteredPeople(page.locator(".profile-friends-preview"));
  await visit(1);
  await visit(0);
  await page.locator(".profile-about-toggle").click();
  await visit(1);
  await visit(2);
  await page.goBack();
  await check(1);
  await page.goBack();
  await check(0);
  await page.goForward();
  await check(1);
  expect(errors).toEqual([]);
});

test("302 delayed friends keep the profile stable while details expand below the header", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const items = Array.from({ length: 6 }, (_, index) => ({ id: String(index), username: "friend" + index, online: true,
    displayName: "ОченьДлинноеИмя" + index, avatarUrl: "/bubble-background.jpg" }));
  const profile = { ...viewer, bio: "Длинное описание ".repeat(9), bannerUrl: "/bubble-background.jpg",
    details: { fields: { games: "Шахматы", anime: "" }, links: [
      { service: "Telegram", url: "https://t.me/example" },
      { service: "site", label: "Портфолио", url: "https://example.org/work" },
    ] } };
  const tracks = [0, 1, 2].map(n => ({ ...posts[n]!.musicAttachments[0], artist: "Очень длинное имя исполнителя" }));
  for (const username of ["viewer", "author"]) {
    const ready = Promise.withResolvers<void>();
    await page.route("**/api/users/" + username, route => route.fulfill({ json: { ...profile, username, id: username } }));
    await page.route("**/api/users/" + username + "/music", route => route.fulfill({ json: { status: "visible", tracks } }));
    await page.route("**/api/users/" + username + "/posts*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
    await page.route("**/api/users/" + username + "/friends/access", async route => {
      await ready.promise;
      await route.fulfill({ json: { canView: true, count: 7 } });
    });
    await page.route("**/api/users/" + username + "/friends?*", route => route.fulfill({ json: { items, nextCursor: null } }));
    await page.goto(origin + "/u/" + username);
    const panels = page.locator(".profile-panels");
    await expect(panels.locator(".music-page__track")).toHaveCount(3);
    await expect(panels.getByText("Загрузка друзей…")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const before = (await panels.boundingBox())!;
    ready.resolve();
    await expect(panels.locator(".friend-preview")).toHaveCount(6);
    await panels.locator(".friend-preview img.avatar").evaluateAll(nodes => Promise.all(nodes.map(img => (img as HTMLImageElement).decode())));
    await expectCenteredPeople(panels.locator(".profile-friends-preview"));
    const after = (await panels.boundingBox())!;
    expect(Math.abs(after.height - before.height)).toBeLessThan(1);
    expect(Math.abs(after.y - before.y)).toBeLessThan(1);
    expect(await panels.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    const toggle = page.getByRole("button", { name: /О себе/ });
    await toggle.click();
    await expect(page.getByText("Шахматы")).toBeVisible();
    await expect(page.getByText("Аниме")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /example.*Telegram/ })).toHaveAttribute("href", "https://t.me/example");
    await expect(page.getByRole("link", { name: /Портфолио/ })).toHaveAttribute("href", "https://example.org/work");
    expect((await panels.boundingBox())!.y).toBeGreaterThan(after.y);
    await toggle.click();
    await expect(page.getByText("Шахматы")).toHaveCount(0);
  }
});

test("profile header fits a narrow screen without shrinking the avatar", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const badges = Array.from({ length: 7 }, (_, index) => ({ id: `badge-${index}`, caption: `Значок ${index}` }));
  const profile = { ...viewer, username: "qa_junior_fe7ac4", displayName: "QA Junior Moderator", badges, nicknameBadge: badges[0], hiddenBadgeIds: [], followedByMe: false, followsMe: false, banned: false };
  await page.route(`**/api/users/${profile.username}`, route => route.fulfill({ json: profile }));
  await page.route(`**/api/users/${profile.username}/posts*`, route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/users/author", route => route.fulfill({ json: { ...profile, id: "author", username: "author", badges: [], nicknameBadge: undefined } }));
  await page.route("**/api/users/author/posts*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  for (const width of [320, 390, 600]) {
    await page.setViewportSize({ width, height: 850 });
    await page.goto(`${origin}/u/${profile.username}`);
    const header = page.locator(".user-profile .profile-top");
    const title = header.getByRole("heading", { level: 1 });
    const avatar = header.locator(".avatar");
    const edit = header.getByRole("button", { name: "Редактировать профиль" });
    await expect(title).toBeVisible();
    await expect(edit).toBeVisible();
    expect((await avatar.boundingBox())!.width).toBeCloseTo(88, 3);
    expect((await avatar.boundingBox())!.height).toBeCloseTo(88, 3);
    const identity = header.locator(".profile-id");
    const bounds = (await identity.boundingBox())!;
    const editBounds = (await edit.boundingBox())!;
    expect(editBounds.y).toBeGreaterThanOrEqual(bounds.y + bounds.height - 1);
    expect((await title.boundingBox())!.width).toBeGreaterThanOrEqual(100);
    expect(await header.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await edit.click();
    const editor = page.getByRole("dialog", { name: "Редактировать профиль" });
    await expect(editor.getByRole("textbox", { name: "Отображаемый ник" })).toBeVisible();
    await editor.getByRole("tab", { name: "Значки" }).click();
    await expect(editor.locator(".badge-line").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => editor.getByRole("tabpanel").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);
    expect((await avatar.boundingBox())!.width).toBeCloseTo(88, 3);
    await page.goto(`${origin}/u/author`);
    const actions = header.locator(".row .profile-action");
    await expect(actions).toHaveCount(3);
    expect((await avatar.boundingBox())!.width).toBeCloseTo(88, 3);
    expect((await actions.first().boundingBox())!.y).toBeGreaterThanOrEqual((await identity.boundingBox())!.y + (await identity.boundingBox())!.height - 1);
    expect(await header.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  }
});

test("321 group information expands separately from the team with or without a description", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  let description = "";
  await page.route("**/api/communities/compact-header", route => route.fulfill({ json: {
    id: "compact-header", slug: "compact-header", name: "Очень длинное название любимой тестовой группы", createdAt,
    description, memberCount: 123, joinedByMe: true, myRole: "admin", permissions: DEFAULT_COMMUNITY_PERMISSIONS,
    actions: { publish: true, editAppearance: true, manageMembers: true },
  } }));
  await page.route(/\/api\/communities\/compact-header\/(team|posts)(\?.*)?$/, route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/communities/compact-header/team*", route => route.fulfill({ json: {
    items: [{ id: "manager", username: "manager", displayName: "Тестовый управляющий", role: "admin", avatarUrl: null }], nextCursor: null,
  } }));
  const compact = page.viewportSize()!.width < 600;
  if (compact) await page.setViewportSize({ width: 360, height: 640 });

  for (const value of ["", "  \n ", "Описание тестовой группы"]) {
    description = value;
    await page.goto(`${origin}/c/compact-header`);
    const header = page.locator(".community-head");
    const team = page.getByRole("region", { name: "Управляющие группы" });
    await expect(team).toBeVisible();
    await expect(header.locator(".community-team")).toHaveCount(0);
    const about = header.locator(".profile-about-toggle");
    await expect(about).toHaveAttribute("aria-expanded", "false");
    await about.click();
    await expect(header.locator(".profile-expanded")).toContainText("Дата создания");
    if (value.trim()) await expect(header.locator(".profile-bio")).toHaveText(value);
    else await expect(header.locator(".profile-bio")).toHaveCount(0);
    await about.click();
    await expect(header.locator(".profile-expanded")).toHaveCount(0);
    await expect(team.getByRole("link", { name: /Тестовый управляющий/ })).toBeVisible();
  }
  await expect(page.getByRole("link", { name: /Тестовый управляющий/ })).toBeVisible();
  if (compact) {
    const nav = page.getByRole("navigation", { name: "Вкладки" });
    for (const [label, path] of [["Профиль", `/u/${viewer.username}`], ["Лента", "/"]]) {
      await nav.getByRole("link", { name: label, exact: true }).click();
      await expect(page).toHaveURL(origin + path);
      await expect(page.getByRole("banner").locator(".header-logo img")).toHaveCSS("width", "44px");
      await expect(page.getByRole("banner").getByRole("link", { name: "Поиск" }).locator("img")).toHaveCSS("width", "28px");
      await expect(nav.getByRole("link", { name: "Уведомления" }).locator("img")).toHaveCSS("width", "31px");
    }
    await expect(page.locator(".aero-window-chrome > .aero-titlebar")).toBeVisible();
    const header = page.getByRole("banner");
    const logo = header.getByRole("link", { name: "На главную Bubble" });
    const notifications = header.getByRole("button", { name: "Уведомления" });
    const search = header.getByRole("link", { name: "Поиск" });
    await expect(logo).toHaveText("");
    await expect(logo.locator("img")).toHaveCSS("width", "44px");
    await expect(notifications.locator("img")).toHaveCSS("width", "28px");
    await expect(search.locator("img")).toHaveCSS("width", "28px");
    expect(await header.evaluate(element => {
      const { left, right, width } = element.getBoundingClientRect();
      const logo = element.querySelector(".brand")!.getBoundingClientRect();
      const actions = element.querySelector(".header-actions")!.getBoundingClientRect();
      return logo.right < left + width / 2 && actions.left > left + width / 2 && actions.right <= right;
    })).toBe(true);
    await expect(nav).toHaveCSS("border-top-left-radius", "0px");
    await expect(nav).toHaveCSS("border-top-right-radius", "0px");
    await expect(nav.getByRole("link", { name: "Сообщения" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Уведомления" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Уведомления" }).locator("img")).toHaveCSS("width", "31px");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  }
});

test("back to top stays above the growing reply form", async ({ page }, info) => {
  test.skip(!info.project.use.hasTouch);
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const comments: CommentDTO[] = Array.from({ length: 20 }, (_, i) => ({
    id: `comment-${i}`, postId: "fixture-0", author: viewer, content: `Комментарий ${i}`,
    parentId: null, likeCount: 0, likedByMe: false, createdAt,
  }));
  let sent: CreateCommentInput | undefined;
  await page.route("**/api/posts/fixture-0/comments", route => {
    if (route.request().method() === "POST") {
      sent = route.request().postDataJSON() as CreateCommentInput;
      return route.fulfill({ status: 201, json: { ...comments[0], id: "new", ...sent } });
    }
    return route.fulfill({ json: comments });
  });
  await page.goto(`${origin}/posts/fixture-0`);
  const form = page.locator(".inline-comments > form");
  const arrow = page.getByRole("button", { name: "Вернуться к началу" });
  const scrollToEnd = () => page.evaluate(() => {
    const scroller = document.querySelector("[data-aero-contained-scroll] > .aero-window") ?? document.scrollingElement!;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: "instant" });
  });
  const aboveForm = async () => {
    const [button, composer] = await Promise.all([arrow.boundingBox(), form.boundingBox()]);
    return Boolean(button && composer && button.y + button.height <= composer.y);
  };
  await expect(page.locator(".inline-comment")).toHaveCount(20);
  await scrollToEnd();
  await expect(arrow).toBeVisible();
  await expect.poll(aboveForm).toBe(true);
  await page.locator(".inline-comment").last().getByRole("button", { name: "Ответить" }).click();
  const field = page.getByRole("textbox", { name: "Написать ответ" });
  const initialHeight = (await field.boundingBox())!.height;
  await field.fill("Строка ответа\n".repeat(12));
  await expect.poll(async () => (await field.boundingBox())!.height).toBeGreaterThan(initialHeight);
  await scrollToEnd();
  await expect.poll(aboveForm).toBe(true);
  await form.getByRole("button", { name: "Отправить" }).click();
  await expect.poll(() => sent?.parentId).toBe(comments.at(-1)!.id);
});

test("admin edits the selected group address or profile ID when public addresses collide", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, role: "admin" },
  } }));
  const groups = [
    { id: "group-original", slug: "same_group", name: "Первая группа", owner: null },
    { id: "group-duplicate", slug: "same_group", name: "Вторая группа", owner: null },
  ];
  await page.route("**/api/admin/communities", route => route.fulfill({ json: { items: groups, nextCursor: null } }));
  await page.route("**/api/admin/communities/group-duplicate/slug", async route => {
    const body = route.request().postDataJSON();
    expect(body.previous).toBe("same_group");
    if (body.slug === "occupied") return route.fulfill({ status: 409, json: { error: "That community address is already taken" } });
    expect(body.slug).toBe("fixed_group");
    groups[1]!.slug = body.slug;
    return route.fulfill({ json: { slug: body.slug } });
  });
  const accounts = ["profile-original", "profile-duplicate"].map(_id => ({ _id, username: "same_user", role: "user" }));
  await page.route("**/api/moderation/users", route => route.fulfill({ json: { items: accounts, nextCursor: null } }));
  await page.route("**/api/moderation/users/profile-duplicate", route => route.fulfill({ json: accounts[1] }));
  await page.route("**/api/admin/users/profile-duplicate/username", route => {
    expect(route.request().postDataJSON()).toEqual({ previous: "same_user", username: "fixed_user" });
    accounts[1]!.username = "fixed_user";
    return route.fulfill({ json: { username: "fixed_user" } });
  });
  await page.goto(`${origin}/moderation`);
  await page.getByRole("button", { name: "Адреса групп" }).click();
  const group = page.locator("article").filter({ hasText: "group-duplicate" });
  await group.getByRole("button", { name: "Изменить адрес группы" }).click();
  await group.getByRole("textbox").fill("occupied");
  await group.getByRole("button", { name: "Сохранить" }).click();
  await expect(group.getByRole("alert")).toHaveText("Этот адрес группы уже занят.");
  await group.getByRole("textbox").fill("fixed_group");
  await group.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByRole("link", { name: "/c/fixed_group" })).toHaveAttribute("href", "/c/fixed_group");
  await expect(page.locator("article").filter({ hasText: "group-original" })).toContainText("/c/same_group");

  await page.getByRole("button", { name: "Пользователи", exact: true }).click();
  await page.locator("article").filter({ hasText: "profile-duplicate" }).getByRole("button", { name: /same_user/ }).click();
  await page.getByRole("button", { name: "Изменить ID профиля" }).click();
  await page.getByRole("textbox", { name: "Новый ID профиля" }).fill("fixed_user");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.locator(".moderation-person")).toContainText("@fixed_user");
});

test("community directory loads more than 30 groups on scroll and keeps filters separate", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const groups = Array.from({ length: 65 }, (_, index) => ({
    id: `group-${index + 1}`, slug: `group_${index + 1}`, name: `Тестовая группа ${index + 1}`,
    avatarUrl: null, memberCount: 1,
  }));
  const requests: string[] = [];
  await page.route(/\/api\/communities(?:\?|$)/, (route) => {
    const query = new URL(route.request().url()).searchParams;
    const offset = Number(query.get("cursor") ?? 0);
    const filter = query.has("mine") ? "mine" : query.has("owned") ? "owned" : query.get("q") || "all";
    requests.push(`${filter}:${offset}`);
    const results = filter === "mine" ? groups.slice(0, 31) : filter === "owned" ? groups.slice(63) :
      filter === "all" ? groups : groups.filter(group => group.name.endsWith(` ${filter}`));
    return route.fulfill({ json: { items: results.slice(offset, offset + 30), nextCursor: offset + 30 < results.length ? String(offset + 30) : null } });
  });
  await page.goto(`${origin}/communities`);
  const items = page.locator(".community-result");
  await expect(items).toHaveCount(30);
  await items.last().scrollIntoViewIfNeeded();
  await expect(items).toHaveCount(31);

  await page.getByRole("tab", { name: "Все группы" }).click();
  await expect(items).toHaveCount(30);
  await items.last().scrollIntoViewIfNeeded();
  await expect(items).toHaveCount(60);
  await items.last().scrollIntoViewIfNeeded();
  await expect(items).toHaveCount(65);
  await expect(page.getByRole("button", { name: "Показать ещё" })).toHaveCount(0);

  const search = page.getByRole("searchbox", { name: "Найти группу" });
  await search.fill("65");
  await expect(items).toHaveCount(1);
  await expect(items.first()).toHaveAttribute("href", "/c/group_65");
  await search.clear();
  await page.getByRole("tab", { name: "Мои" }).click();
  await expect(items).toHaveCount(2);
  expect(requests).toEqual(expect.arrayContaining(["mine:0", "mine:30", "all:0", "all:30", "all:60", "65:0", "owned:0"]));
});

test("desktop Beta logo and browser-local snowfall", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${origin}/settings`);

  const desktop = page.viewportSize()!.width > 1100;
  const logo = page.getByRole("link", { name: "На главную Bubble" }).locator("img");
  const expectedLogo = desktop ? "/bubble-header-beta-holiday.webp" : "/icons/icon-192-holiday.png";
  await expect.poll(() => logo.evaluate((image: HTMLImageElement) =>
    image.complete && image.naturalWidth > 0 && new URL(image.currentSrc).pathname,
  )).toBe(expectedLogo);

  const snowfall = page.locator(".site-snowfall");
  const checkbox = page.getByRole("checkbox", { name: "Показывать снегопад в этом браузере" });
  await expect(checkbox).not.toBeChecked();
  await expect(snowfall).toHaveCount(0);
  await checkbox.check();
  await expect(snowfall).toBeVisible();
  await page.reload();
  await expect(checkbox).toBeChecked();
  await expect(snowfall).toHaveAttribute("aria-hidden", "true");
  await expect(snowfall).toHaveCSS("pointer-events", "none");
  await expect(snowfall.locator(".site-snowflake:visible")).toHaveCount(desktop ? 18 : 9);
  await expect(snowfall.locator(".site-snowflake").first()).toHaveCSS("animation-name", "site-snowfall-fall");

  await page.getByRole("tab", { name: "Приватность" }).click();
  await expect(page.getByRole("tab", { name: "Приватность" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Визуал" }).click();
  await checkbox.uncheck();
  await expect(snowfall).toHaveCount(0);
  await page.reload();
  await expect(checkbox).not.toBeChecked();
  await expect(snowfall).toHaveCount(0);

  await checkbox.check();
  await expect(snowfall).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(snowfall).toBeHidden();
});

test("open hashtag search from posts, comments and messages", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const post = { ...posts[0]!, content: "#Тест_1 https://example.test/p#fragment" };
  await page.route(/\/api\/posts(?:\?.*)?$/, (route) => route.fulfill({ json: { items: [post], nextCursor: null } }));
  await page.route("**/api/posts/fixture-0/comments", (route) => route.fulfill({ json: [{
    id: "comment", postId: post.id, author: viewer, createdAt, content: "(#Комментарий)", likeCount: 0, likedByMe: false,
  }] }));
  const conversation = { id: "thread", other: post.author, lastMessage: null, lastMessageAt: createdAt, unread: 0, seenByOther: true };
  await page.route("**/api/messages", (route) => route.fulfill({ json: [conversation] }));
  await page.route(/\/api\/messages\/thread(?:\?.*)?$/, (route) => route.fulfill({ json: {
    conversation, items: [{ id: "message", conversationId: "thread", senderId: viewer.id, text: "😀 #Сообщение", createdAt }],
    nextCursor: null,
  } }));
  await page.route(/\/api\/search\/(?:posts|users)\?/, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  const layout = page.getByRole("tab", { name: "Записи" });
  async function checkTag(tag: string) {
    const request = page.waitForRequest((req) => {
      const url = new URL(req.url());
      return url.pathname === "/api/search/posts" && url.searchParams.get("q") === tag;
    });
    await page.getByRole("link", { name: tag, exact: true }).click();
    await request;
    await expect(layout).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("heading", { name: new RegExp(tag) })).toBeVisible();
  }

  await page.goto(origin);
  await expect(page.getByRole("link", { name: "https://example.test/p#fragment", exact: true })).toHaveAttribute("target", "_blank");
  await checkTag("#Тест_1");
  await page.goBack();
  await page.locator('[data-post-id="fixture-0"]').getByRole("button", { name: /комментар/i }).click();
  await checkTag("#Комментарий");
  await page.goto(`${origin}/messages/thread`);
  await expect(page.locator(".bubble")).toContainText("😀 #Сообщение");
  await checkTag("#Сообщение");
});

test("comment repost shows photos and music in the feed and messages", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const author = posts[0]!.author;
  const imageUrls = ["/quote-photo/one.svg", "/quote-photo/two.svg"];
  const quote = {
    kind: "comment" as const, author, createdAt, content: "", adult: true, postId: "original", commentId: "quoted",
    imageUrls, musicAttachments: [{ id: "quoted-track", title: "Трек из комментария", artist: "Автор", duration: 60, unavailable: false as const }],
  };
  await page.route("**/quote-photo/*.svg", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="540"><rect width="100%" height="100%" fill="purple"/></svg>',
  }));
  await page.route("**/api/posts?*", route => route.fulfill({ json: {
    items: [{ ...posts[0]!, content: "", musicAttachments: [], repost: quote }], nextCursor: null,
  } }));
  const conversation = { id: "thread", other: author, lastMessage: null, lastMessageAt: createdAt, unread: 0, seenByOther: true };
  await page.route("**/api/messages", route => route.fulfill({ json: [conversation] }));
  await page.route(/\/api\/messages\/thread(?:\?.*)?$/, route => route.fulfill({ json: {
    conversation, items: [{ id: "message", conversationId: "thread", senderId: viewer.id, text: "", createdAt, hasRepost: true, repost: quote }], nextCursor: null,
  } }));

  for (const path of ["/", "/messages/thread"]) {
    await page.goto(origin + path);
    const card = page.getByLabel("Цитата комментария");
    await expect(card.getByText("Трек из комментария")).toBeVisible();
    if (path === "/") await expect(card.locator(".online-status")).toHaveCount(0);
    else await expect(card.locator(".online-status")).toHaveAttribute("data-online", "true");
    await expect(card.getByRole("link", { name: /Комментарий ·/ })).toHaveAttribute("href", "/posts/original?comment=quoted#comment-quoted");
    await expect(card.getByRole("button", { name: "Открыть изображение 1 из 2" })).toHaveCount(0);
    await card.getByRole("button", { name: /Запись 18\+/ }).click();
    await card.getByRole("button", { name: "Открыть изображение 1 из 2" }).click();
    const dialog = page.getByRole("dialog", { name: "Просмотр изображения" });
    await expect(dialog).toBeVisible();
    await expect.poll(() => dialog.locator("img").evaluate((image: HTMLImageElement) => image.naturalHeight)).toBe(540);
  }
});

test("refresh hashtag results after publication, tab clicks and repeated searches", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const tag = "#Новинка";
  const old = { ...posts[0]!, content: `Старая запись ${tag}` };
  const published = { ...old, id: "just-published", author: viewer, content: `Новая запись ${tag}` };
  let feed = [old];
  const requests: string[] = [];
  let people: UserSummaryDTO[] = [];
  await page.route(/\/api\/posts(?:\?.*)?$/, (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON().content).toBe(published.content);
      feed = [published, old];
      return route.fulfill({ status: 201, json: published });
    }
    return route.fulfill({ json: { items: feed, nextCursor: null } });
  });
  await page.route(/\/api\/search\/(posts|users)\?/, (route) => {
    const url = new URL(route.request().url());
    const section = url.pathname.endsWith("/posts") ? "posts" : "users";
    expect(url.searchParams.get("q")).toBe(tag);
    requests.push(section);
    return route.fulfill({ json: { items: section === "posts" ? feed : people, nextCursor: null } });
  });
  await page.goto(origin);
  await page.getByRole("link", { name: tag, exact: true }).click();
  await expect(page.getByText(old.content)).toBeVisible();
  expect(requests).toEqual(["posts"]);

  await page.goBack();
  await page.getByRole("textbox", { name: "Написать запись" }).fill(published.content);
  await page.getByRole("button", { name: "Опубликовать", exact: true }).click();
  await page.locator('[data-post-id="just-published"]').getByRole("link", { name: tag, exact: true }).click();
  await expect(page.getByText(published.content)).toBeVisible();
  expect(requests).toEqual(["posts", "posts"]);

  const usersTab = page.getByRole("tab", { name: "Люди" });
  const postsTab = page.getByRole("tab", { name: "Записи" });
  await usersTab.click();
  await expect(page.getByText(/Пользователи не найдены/)).toBeVisible();
  people = [{ ...viewer, displayName: "Обновлённый профиль" }];
  await usersTab.click();
  await expect(page.getByText("Обновлённый профиль")).toBeVisible();
  await postsTab.click();
  await expect(page.getByText(published.content)).toBeVisible();
  feed = [old];
  await postsTab.click();
  await expect(page.getByText(published.content)).toHaveCount(0);
  await expect(page.getByText(old.content)).toBeVisible();
  expect(requests).toEqual(["posts", "posts", "users", "users", "posts", "posts"]);

  if (page.viewportSize()!.width > 1100) {
    feed = [published, old];
    const search = page.getByRole("searchbox", { name: "Поиск людей и записей" });
    await expect(search).toHaveValue(tag);
    await search.press("Enter");
    await expect(page.getByText(published.content)).toBeVisible();
    await expect(postsTab).toHaveAttribute("aria-selected", "true");
    expect(requests.at(-1)).toBe("posts");
    expect(requests).toHaveLength(7);
  }
});

test("pin old posts from a post menu, a repost preview and the development widget", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const original = posts[1]!;
  const featured = posts[2]!;
  const post: PostDTO = { ...posts[0]!, visibility: "friends", createdAt: "2020-01-01T00:00:00Z", repost: {
    kind: "post", postId: original.id, author: original.author, content: original.content, createdAt: original.createdAt,
    imageUrls: [], musicAttachments: [],
  } };
  let postId: string | null = null;
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, role: "admin" },
  } }));
  await page.route("**/api/admin/feed-pin", (route) => route.fulfill({ json: { postId } }));
  await page.route(/\/api\/admin\/feed-pin\/fixture-\d+$/, (route) => {
    postId = route.request().method() === "PUT" ? new URL(route.request().url()).pathname.split("/").pop()! : null;
    return route.fulfill({ status: 204 });
  });
  await page.route(`**/api/posts/${post.id}`, (route) => route.fulfill({ json: post }));
  await page.route("**/api/development-widget", (route) => route.fulfill({ json: {
    post: { id: featured.id, content: featured.content, createdAt: featured.createdAt, truncated: false },
  } }));
  await page.route(/\/api\/posts\?feed=all$/, (route) => route.fulfill({
    json: { items: [{ ...featured, pinned: postId === featured.id, canPin: true }], nextCursor: null },
  }));
  await page.goto(`${origin}/posts/${post.id}`);

  const pin = "Закрепить в ленте «Все записи»";
  const unpin = "Открепить из ленты «Все записи»";
  const menu = page.getByRole("button", { name: "Действия с записью" });
  await menu.click();
  await page.getByRole("menuitem", { name: pin }).click();
  await expect.poll(() => postId).toBe(post.id);
  await menu.click();
  await expect(page.getByRole("menuitem", { name: unpin })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("complementary", { name: "Исходная запись" }).getByRole("button", { name: pin }).click();
  await expect.poll(() => postId).toBe(original.id);
  await page.goto(`${origin}/about`);
  const action = page.getByText("Дневник разработки", { exact: true }).locator("..").getByRole("button", { name: pin });
  await action.click();
  await expect.poll(() => postId).toBe(featured.id);
  await page.goto(origin);
  await page.getByRole("tab", { name: "Все записи" }).click();
  const pinned = page.locator(`[data-post-id="${featured.id}"]`);
  await expect(pinned.getByText("Закреплено", { exact: true })).toBeVisible();
  await pinned.getByRole("button", { name: "Действия с записью" }).click();
  await page.getByRole("menuitem", { name: unpin }).click();
  await expect.poll(() => postId).toBeNull();
  await expect(pinned.getByText("Закреплено", { exact: true })).toHaveCount(0);
});

test("show the publishing restriction in place of the post composer", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const restriction = { kind: "publishing", reason: "Проверка ограничения", until: null };
  let restricted = true;
  await page.route("**/api/moderation/notices", (route) => route.fulfill({
    json: { warnings: [], publishing: restricted ? restriction : null },
  }));
  await page.route("**/api/posts", (route) => route.fulfill({
    status: 403, json: { error: "Publishing is restricted", restriction },
  }));
  const notice = page.getByText("Публикации запрещены · Проверка ограничения · бессрочно");
  const composer = page.getByRole("textbox", { name: "Написать запись" });
  await page.goto(origin);
  await expect(notice).toBeVisible();
  await expect(composer).toHaveCount(0);
  restricted = false;
  await page.reload();
  await expect(composer).toBeVisible();
  await composer.fill("Публикация из уже открытой формы");
  await page.getByRole("button", { name: "Опубликовать", exact: true }).click();
  await expect(notice).toBeVisible();
  await expect(composer).toHaveCount(0);
});

test("expand the list of personal moderation warnings", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const reasons = ["Последнее предупреждение", "Предыдущее предупреждение", "Первое предупреждение"];
  await page.route("**/api/moderation/notices", (route) => route.fulfill({ json: {
    warnings: reasons.map((reason, index) => ({ _id: String(index), reason, time: createdAt })),
    publishing: null,
  } }));
  await page.goto(origin);
  const warnings = page.locator(".moderation-notices");
  await expect(warnings.getByRole("status")).toContainText(reasons[0]!);
  await expect(warnings.getByText(reasons[1]!, { exact: false })).toBeHidden();
  await warnings.getByText("Все предупреждения (3)", { exact: true }).click();
  const entries = warnings.getByRole("listitem");
  await expect(entries).toHaveCount(3);
  for (const [index, reason] of reasons.entries()) {
    await expect(entries.nth(index)).toContainText(reason);
    await expect(entries.nth(index).locator("time")).toHaveAttribute("datetime", createdAt);
  }
});

test("326 moderator creates, grants, revokes and deletes a badge", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const target = { _id: "a1b2c3d4e5f6789012345678", username: "author", role: "user" };
  const badge = { id: "a1b2c3d4e5f6789012345679", caption: "Значок QA" };
  let catalog: typeof badge[] = [];
  let owned: typeof badge[] = [];
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: { accessToken: "fixture", user: { ...viewer, role: "moderator" } } }));
  await page.route(/\/api\/moderation\/reports\?/, route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route(/\/api\/moderation\/users(?:\?|$)/, route => route.fulfill({ json: { items: [target], nextCursor: null } }));
  await page.route(`**/api/moderation/users/${target._id}`, route => route.fulfill({ json: target }));
  await page.route(/\/api\/moderation\/badges(?:\?|$)/, route => {
    if (route.request().method() === "POST") {
      expect(route.request().postData()).toContain(badge.caption);
      catalog = [badge];
      return route.fulfill({ status: 201, json: badge });
    }
    return route.fulfill({ json: { items: catalog, nextCursor: null } });
  });
  await page.route(`**/api/moderation/badges/${badge.id}`, route => {
    expect(route.request().method()).toBe("DELETE");
    catalog = [];
    return route.fulfill({ status: 204 });
  });
  await page.route(`**/api/moderation/users/${target._id}/badges`, route => route.fulfill({ json: owned }));
  await page.route(`**/api/moderation/users/${target._id}/badges/${badge.id}`, route => {
    owned = route.request().method() === "PUT" ? [badge] : [];
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${origin}/moderation`);
  await page.getByRole("button", { name: "Значки", exact: true }).click();
  await page.getByLabel("Подпись значка").fill(badge.caption);
  const usersTab = page.locator(".moderation-tabs .tab").filter({ hasText: "Пользователи" });
  await expect(usersTab).toBeVisible();
  expect(await usersTab.evaluate(tab => {
    const text = document.createRange();
    text.selectNodeContents(tab);
    return text.getClientRects().length;
  })).toBe(1);
  await page.getByLabel("Иконка", { exact: true }).setInputFiles({
    name: "badge.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII=", "base64"),
  });
  await page.getByRole("button", { name: "Создать значок" }).click();
  await expect(page.getByText("Значок создан.")).toBeVisible();
  await expect(page.locator(".badge-line")).toContainText(badge.caption);
  await page.getByRole("button", { name: "Пользователи", exact: true }).click();
  await page.getByRole("button", { name: "author · @author" }).click();
  await page.locator(".moderation-card").getByRole("button", { name: "Значки", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Значки · @author" });
  await expect(dialog).toBeVisible();
  const initialBounds = await dialog.boundingBox();
  await dialog.getByRole("button", { name: "Выдать", exact: true }).click();
  await dialog.getByRole("button", { name: "Выданные (1)" }).click();
  await expect(dialog.locator(".badge-line")).toContainText(badge.caption);
  page.once("dialog", prompt => prompt.accept());
  await dialog.getByRole("button", { name: "Снять" }).click();
  await expect(dialog.getByText("У пользователя пока нет значков.")).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(initialBounds);
  await dialog.getByRole("button", { name: "Закрыть значки" }).click();
  await page.getByRole("navigation", { name: "Панель модерации" }).getByRole("button", { name: "Значки", exact: true }).click();
  page.once("dialog", prompt => prompt.accept());
  await page.getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(page.getByText("Пока нет значков.")).toBeVisible();
});

test("open junior moderation, hide a reported post and apply and lift a publishing restriction", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const target = { _id: "a1b2c3d4e5f6789012345678", username: "author", role: "user" };
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, role: "juniorModerator" },
  } }));
  const reportId = "a1b2c3d4e5f6789012345679";
  const dismissedId = "a1b2c3d4e5f6789012345680";
  const commentId = "a1b2c3d4e5f6789012345681";
  const wallpaperId = "a1b2c3d4e5f6789012345682";
  let hidden = false;
  await page.route(/\/api\/moderation\/reports\?/, (route) => {
    const query = new URL(route.request().url()).searchParams;
    const reports = [{
      _id: reportId, kind: "post", post: "fixture-0", reason: "spam", status: "open", author: target, canOpenPost: !hidden,
      target: { _id: "fixture-0", content: "Запись по жалобе", moderationState: hidden ? "hidden" : "published", moderationReviewPending: hidden },
    }, {
      _id: dismissedId, kind: "post", post: "fixture-dismissed", reason: "spam", status: "dismissed", author: target,
      reporter: { username: viewer.username }, decision: "Нарушение не обнаружено",
      target: { _id: "fixture-dismissed", content: "Отклонённая запись", moderationState: "published" },
    }, {
      _id: commentId, kind: "comment", post: "fixture-comment", reason: "spam", status: "resolved", author: target,
      decision: "Комментарий проверен", target: { _id: "fixture-comment", content: "Проверенный комментарий", moderationState: "hidden" },
    }, {
      _id: wallpaperId, kind: "wallpaper", post: "fixture-wallpaper", reason: "spam", status: "resolved", author: target,
      decision: "Фон скрыт", target: { _id: "fixture-wallpaper", name: "Фон по жалобе", imageUrl: "/uploads/fixture.png", moderationState: "hidden" },
    }, {
      _id: "a1b2c3d4e5f6789012345683", kind: "comment", post: "fixture-open-comment", reason: "spam", status: "open", author: target,
      target: { _id: "fixture-open-comment", content: "Открытый комментарий", moderationState: "published" },
    }];
    return route.fulfill({ json: { items: reports.filter(report =>
      (query.get("kind") === "all" || query.get("kind") === report.kind) &&
      (query.get("status") === "all" || query.get("status") === report.status) &&
      (!query.has("report") || query.get("report") === report._id)), nextCursor: null } });
  });
  await page.route(`**/api/moderation/content/wallpaper/fixture-wallpaper/images/0?report=${wallpaperId}`, route => route.fulfill({
    contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="blue"/></svg>',
  }));
  await page.route("**/api/moderation/content/post/fixture-0", (route) => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ state: "hidden", reportId });
    hidden = true;
    return route.fulfill({ status: 204 });
  });
  await page.route(/\/api\/moderation\/users(?:\?|$)/, (route) => route.fulfill({ json: { items: [target], nextCursor: null } }));
  let publishingRestriction: { reason: string; until: null } | null = null;
  await page.route(`**/api/moderation/users/${target._id}`, (route) => route.fulfill({
    json: { ...target, publishingRestriction, canLiftPublishing: Boolean(publishingRestriction) },
  }));
  const measures: object[] = [];
  await page.route(`**/api/moderation/users/${target._id}/measures`, (route) => {
    const body = route.request().postDataJSON();
    measures.push(body);
    publishingRestriction = body.action === "permanentPublishing" ? { reason: body.reason, until: null } : null;
    return route.fulfill({ status: 204 });
  });

  await page.goto(origin);
  if (page.viewportSize()!.width <= 1100) await page.getByRole("button", { name: "Открыть меню" }).click();
  await page.getByRole("link", { name: "Модерация", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Панель модерации" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Журнал", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Контент", exact: true })).toHaveCount(0);
  const typeFilter = page.getByRole("combobox", { name: "Тип", exact: true });
  const statusFilter = page.getByRole("combobox", { name: "Статус", exact: true });
  await expect(typeFilter).toHaveValue("all");
  await expect(statusFilter).toHaveValue("open");
  await expect(page.getByText("Открытый комментарий")).toBeVisible();
  await expect(page.getByRole("button", { name: "Скрыть до проверки" })).toHaveCount(2);
  await page.getByRole("link", { name: "Открыть запись" }).click();
  await expect(page).toHaveURL(`${origin}/posts/fixture-0`);
  await expect(page.getByText("Тестовая запись 0", { exact: false })).toBeVisible();
  await page.goBack();
  await statusFilter.selectOption("dismissed");
  await expect(page.getByText("Отклонённая запись")).toBeVisible();
  await expect(page.getByText("Решение · Нарушение не обнаружено")).toBeVisible();
  await expect(page.getByText("Отклонённая", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Скрыть до проверки" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Отклонить", exact: true })).toHaveCount(0);
  await typeFilter.selectOption("comment");
  await expect(page.getByText("Жалоб в этом разделе нет.")).toBeVisible();
  await statusFilter.selectOption("resolved");
  await expect(page.getByText("Решение · Комментарий проверен")).toBeVisible();
  await typeFilter.selectOption("wallpaper");
  await expect(page.getByText("Решение · Фон скрыт")).toBeVisible();
  await expect(page.getByRole("button", { name: "Открыть изображение 1 из 1" })).toBeVisible();
  await expect(page.getByText("Не удалось загрузить вложения.")).toHaveCount(0);
  await typeFilter.selectOption("all");
  await statusFilter.selectOption("all");
  await expect(page.getByText("Отклонённая запись")).toBeVisible();
  await expect(page.getByText("Проверенный комментарий")).toBeVisible();
  await expect(page.getByText("Открытый комментарий")).toBeVisible();
  await expect(page.getByRole("button", { name: "Скрыть до проверки" })).toHaveCount(2);
  await page.goto(`${origin}/moderation?kind=comment&report=${commentId}`);
  await expect(page.getByText("Решение · Комментарий проверен")).toBeVisible();
  await expect(page.getByText("Отклонённая запись")).toHaveCount(0);
  await page.getByRole("button", { name: "Все жалобы" }).click();
  await page.getByRole("article").filter({ hasText: "Запись по жалобе" }).getByRole("button", { name: "Скрыть до проверки" }).click();
  const hideDialog = page.getByRole("dialog", { name: "Скрыть до проверки" });
  await hideDialog.getByLabel("Причина").selectOption({ index: 1 });
  await hideDialog.getByRole("button", { name: "Подтвердить" }).click();
  await expect(page.getByText("Материал скрыт младшим модератором и ожидает проверки.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Открыть запись" })).toHaveCount(0);
  await page.getByRole("button", { name: "Пользователи", exact: true }).click();
  await page.getByRole("button", { name: "author · @author" }).click();
  await expect(page.getByRole("button", { name: "Временная блокировка", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Запрет публикаций бессрочно", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Запрет публикаций бессрочно" });
  const reasons = dialog.getByLabel("Причина");
  await reasons.selectOption({ index: 1 });
  const reason = await reasons.inputValue();
  await dialog.getByRole("button", { name: "Подтвердить" }).click();
  await expect.poll(() => measures).toEqual([{ action: "permanentPublishing", reason }]);
  const lift = page.getByRole("button", { name: "Снять запрет публикаций", exact: true });
  await lift.click();
  const liftDialog = page.getByRole("dialog", { name: "Снять запрет публикаций" });
  await liftDialog.getByLabel("Причина").selectOption("Пересмотр решения");
  await liftDialog.getByRole("button", { name: "Подтвердить" }).click();
  await expect.poll(() => measures[1]).toEqual({ action: "liftPublishing", reason: "Пересмотр решения" });
  await expect(lift).toHaveCount(0);
});

test("hide a post as junior moderator from its card without reporting it", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, role: "juniorModerator" },
  } }));
  let hidden = false;
  await page.route("**/api/posts/fixture-0", route => hidden
    ? route.fulfill({ status: 404, json: { error: "Post not found" } })
    : route.fulfill({ json: { ...posts[0], canHideForReview: true } }));
  await page.route("**/api/moderation/content/post/fixture-0", route => {
    expect(route.request().postDataJSON()).toEqual({ state: "hidden", reason: "Спам" });
    hidden = true;
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/moderation/reports?**", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/moderation/history", route => route.fulfill({ json: {
    items: hidden ? [{ kind: "post", target: "fixture-0", actorName: viewer.username,
      event: { _id: "hide-event", actor: viewer.id, actorRole: "juniorModerator", action: "hidden", reason: "Спам", time: createdAt } }] : [],
    nextCursor: null,
  } }));
  await page.route("**/api/moderation/content?kind=post&target=fixture-0", route => route.fulfill({ json: {
    items: [{ _id: "fixture-0", kind: "post", content: "Скрытая запись на проверке", moderationState: "hidden",
      moderationReviewPending: true, hiddenReason: "Спам", imageUrl: "/uploads/fixture.png" }], nextCursor: null,
  } }));
  await page.route("**/api/moderation/content/post/fixture-0/images/0", route => route.fulfill({
    contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="blue"/></svg>',
  }));
  await page.goto(`${origin}/posts/fixture-0`);
  await page.getByRole("button", { name: "Действия с записью" }).click();
  await page.getByRole("menuitem", { name: "Скрыть запись до проверки" }).click();
  const dialog = page.getByRole("dialog", { name: "Скрыть запись до проверки" });
  await dialog.getByLabel("Причина").selectOption("Спам");
  await dialog.getByRole("button", { name: "Скрыть", exact: true }).click();
  await expect(page.getByText("Запись не найдена.")).toBeVisible();
  await expect(page.locator('[data-post-id="fixture-0"]')).toHaveCount(0);
  await page.goto(`${origin}/moderation`);
  await page.getByRole("button", { name: "Журнал", exact: true }).click();
  await expect(page.getByText("Скрытие", { exact: true })).toBeVisible();
  await expect(page.getByText("Спам", { exact: true })).toBeVisible();
  await expect(page.getByText("Запись · fixture-0")).toBeVisible();
  await page.getByRole("button", { name: "Посмотреть запись" }).click();
  await expect(page.getByText("Скрытая запись на проверке")).toBeVisible();
  await expect(page.getByText("Ожидает проверки")).toBeVisible();
  await expect(page.getByRole("button", { name: "Открыть изображение 1 из 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Восстановить" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Подтвердить скрытие" })).toHaveCount(0);
  await page.getByRole("button", { name: "Свернуть просмотр" }).click();
  await expect(page.getByText("Скрытая запись на проверке")).toHaveCount(0);
});

test("hide comments and wallpapers directly as junior and senior moderators", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  const expectThemedDialog = async (dialog: Locator) => {
    await expect(dialog.getByRole("combobox")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(dialog.getByRole("button", { name: "Отмена" })).toHaveCSS("border-radius", "6px");
    await expect(dialog.getByRole("button", { name: "Отмена" })).toHaveCSS("background-image", /gradient/);
    await expect(dialog.getByRole("button", { name: "Скрыть", exact: true })).toBeDisabled();
    await dialog.getByRole("combobox").selectOption("other");
    await expect(dialog.getByLabel("Укажите причину")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  };
  for (const role of ["juniorModerator", "moderator", "admin", "user"] as const) {
    await page.unrouteAll({ behavior: "wait" });
    await installFixtures(page, origin);
    await page.route("**/api/auth/refresh", route => route.fulfill({ json: { accessToken: "fixture", user: { ...viewer, role } } }));
    let commentHidden = false;
    let wallpaperHidden = false;
    let ownWallpaperHidden = false;
    await page.route("**/api/posts/fixture-0/comments**", route => route.fulfill({ json: commentHidden ? [] : [{
      id: "comment-319", postId: "fixture-0", content: "Комментарий на проверку", author: posts[0].author,
      createdAt, likeCount: 0, likedByMe: false, replyCount: 0, canHideForReview: true,
    }] }));
    await page.route("**/api/wallpapers?**", route => route.fulfill({ json: {
      items: [
        ...(wallpaperHidden ? [] : [{ id: "wallpaper-319", imageUrl: "/test-wallpaper.png", name: "Фон на проверку", author: "author", mine: false, liked: false, favorite: true, likeCount: 0, canHide: role !== "user" }]),
        { id: "staff-wallpaper", imageUrl: "/staff.png", name: "Фон модератора", author: "staff", mine: false, liked: false, favorite: true, likeCount: 0, canHide: role === "admin" || role === "moderator" },
        { id: "admin-wallpaper", imageUrl: "/admin.png", name: "Фон администратора", author: "admin", mine: false, liked: false, favorite: true, likeCount: 0, canHide: role === "admin" },
        ...(ownWallpaperHidden ? [] : [{ id: "own-wallpaper", imageUrl: "/own.png", name: "Собственный фон", author: viewer.username, mine: true, liked: false, favorite: true, likeCount: 0, canHide: role !== "user" }]),
      ], totalPages: 1,
    } }));
    await page.route("**/api/moderation/content/comment/comment-319", route => {
      expect(route.request().postDataJSON()).toEqual({ state: "hidden", reason: "Спам" }); commentHidden = true; return route.fulfill({ status: 204 });
    });
    await page.route("**/api/moderation/content/wallpaper/wallpaper-319", route => {
      expect(route.request().postDataJSON()).toEqual({ state: "hidden", reason: "Спам" }); wallpaperHidden = true; return route.fulfill({ status: 204 });
    });
    await page.route("**/api/moderation/content/wallpaper/own-wallpaper", route => {
      expect(role).not.toBe("user");
      expect(route.request().postDataJSON()).toEqual({ state: "hidden", reason: "Спам" });
      ownWallpaperHidden = true;
      return route.fulfill({ status: 204 });
    });
    const suffix = role === "juniorModerator" ? " до проверки" : "";
    if (role === "user") {
      await page.goto(`${origin}/settings`);
      await page.getByRole("tab", { name: "Визуал" }).click();
      const favoriteTile = page.locator(".wallpaper-tile").filter({ hasText: "Фон на проверку" });
      await expect(favoriteTile.getByRole("button", { name: "Пожаловаться на фон" })).toBeEnabled();
      await expect(favoriteTile.getByRole("button", { name: /Скрыть фон|Скрытие недоступно/ })).toHaveCount(0);
      await page.getByRole("button", { name: "Мастерская фонов" }).click();
      const workshop = page.getByRole("dialog", { name: "Мастерская фонов" });
      await expect(workshop.getByRole("button", { name: "Пожаловаться на фон" })).toHaveCount(4);
      await expect(workshop.getByRole("button", { name: /Скрыть фон|Скрытие недоступно/ })).toHaveCount(0);
      continue;
    }
    await page.goto(`${origin}/posts/fixture-0`);
    await page.getByRole("button", { name: `Скрыть комментарий${suffix}` }).click();
    let dialog = page.getByRole("dialog", { name: `Скрыть комментарий${suffix}` });
    await expectThemedDialog(dialog);
    await dialog.getByLabel("Причина").selectOption("Спам");
    await dialog.getByRole("button", { name: "Скрыть", exact: true }).click();
    await expect(page.getByText("Комментарий на проверку")).toHaveCount(0);
    await page.goto(`${origin}/settings`);
    await page.getByRole("tab", { name: "Визуал" }).click();
    const wallpaperTile = page.locator(".wallpaper-tile").filter({ hasText: "Фон на проверку" });
    await expect(wallpaperTile.locator(".wallpaper-tile-actions").getByRole("button", { name: `Скрыть фон${suffix}` })).toBeEnabled();
    await page.getByRole("button", { name: "Мастерская фонов" }).click();
    const workshop = page.getByRole("dialog", { name: "Мастерская фонов" });
    const ownTile = workshop.locator(".wallpaper-tile").filter({ hasText: "Собственный фон" });
    {
      await expect(ownTile.getByRole("button", { name: `Скрыть фон${suffix}` })).toBeEnabled();
      await ownTile.getByRole("button", { name: `Скрыть фон${suffix}` }).click();
      const ownDialog = page.getByRole("dialog", { name: `Скрыть фон${suffix}` });
      await ownDialog.getByLabel("Причина").selectOption("Спам");
      await ownDialog.getByRole("button", { name: "Скрыть", exact: true }).click();
      await expect(ownTile).toHaveCount(0);
    }
    const catalogTile = workshop.locator(".wallpaper-tile").filter({ hasText: "Фон на проверку" });
    const hideWallpaper = catalogTile.locator(".wallpaper-tile-actions").getByRole("button", { name: `Скрыть фон${suffix}` });
    await expect(hideWallpaper).toBeEnabled();
    await expect(hideWallpaper).toHaveText("");
    await expect(hideWallpaper).toHaveCSS("height", "18px");
    await expect(hideWallpaper).toHaveCSS("width", await catalogTile.getByRole("button", { name: "Пожаловаться на фон" }).evaluate(button => getComputedStyle(button).width));
    const staffTile = workshop.locator(".wallpaper-tile").filter({ hasText: "Фон модератора" });
    if (role === "juniorModerator") {
      await expect(staffTile.getByRole("button", { name: "Скрытие недоступно" })).toBeDisabled();
      await expect(staffTile.getByRole("button", { name: "Пожаловаться на фон" })).toBeEnabled();
    } else await expect(staffTile.getByRole("button", { name: "Скрыть фон" })).toBeEnabled();
    const adminTile = workshop.locator(".wallpaper-tile").filter({ hasText: "Фон администратора" });
    if (role === "admin") await expect(adminTile.getByRole("button", { name: "Скрыть фон" })).toBeEnabled();
    else await expect(adminTile.getByRole("button", { name: "Скрытие недоступно" })).toBeDisabled();
    await hideWallpaper.click();
    dialog = page.getByRole("dialog", { name: `Скрыть фон${suffix}` });
    await expectThemedDialog(dialog);
    await dialog.getByLabel("Причина").selectOption("Спам");
    await dialog.getByRole("button", { name: "Скрыть", exact: true }).click();
    await expect(page.getByText("Фон на проверку")).toHaveCount(0);
  }
});

test("show the public user ID for a restriction in the moderation journal", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, role: "moderator" },
  } }));
  const target = "a1b2c3d4e5f6789012345678";
  const postId = "a1b2c3d4e5f6789012345679";
  await page.route("**/api/moderation/history", (route) => route.fulfill({ json: {
    items: [{
      kind: "user", target, targetUsername: "wAs", actorName: "viewer",
      event: { _id: "event", action: "publishing", reason: "Спам", time: createdAt },
    }, {
      kind: "post", target: postId, actorName: "junior",
      event: { _id: "hide-event", action: "hidden", reason: "Спам", time: createdAt },
    }], nextCursor: null,
  } }));
  await page.route(`**/api/moderation/content?kind=post&target=${postId}`, route => route.fulfill({ json: {
    items: [{ _id: postId, kind: "post", content: "Запись для проверки старшим составом", moderationState: "hidden",
      moderationReviewPending: true, hiddenReason: "Спам" }], nextCursor: null,
  } }));
  await page.goto(`${origin}/moderation`);
  await page.getByRole("button", { name: "Журнал", exact: true }).click();
  const entry = page.getByRole("article").filter({ hasText: "Запрет публикаций" });
  await expect(entry.getByRole("link", { name: "@wAs", exact: true })).toHaveAttribute("href", "/u/wAs");
  await expect(entry).toContainText("@viewer");
  await expect(entry).not.toContainText(target);
  await page.getByRole("button", { name: "Посмотреть запись" }).click();
  await expect(page.getByText("Запись для проверки старшим составом")).toBeVisible();
  await expect(page.getByText("Причина скрытия · Спам")).toBeVisible();
  await expect(page.getByRole("button", { name: "Подтвердить скрытие" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Восстановить" })).toBeVisible();
});

test("open the junior hide review queue from the flag and confirm a hide", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, role: "moderator" },
  } }));
  const postId = "a1b2c3d4e5f6789012345678";
  const reviewEventId = "a1b2c3d4e5f6789012345679";
  let pending = true;
  await page.route("**/api/moderation/reports?**", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/moderation/review-count", route => route.fulfill({ json: { count: pending ? 1 : 0 } }));
  await page.route("**/api/moderation/content?review=pending", route => route.fulfill({ json: {
    items: pending ? [{ _id: postId, kind: "post", content: "Скрытая запись на проверку", moderationState: "hidden",
      moderationReviewPending: true, hiddenReason: "Спам", reviewEventId,
      author: { _id: "author-id", username: "author", displayName: "Автор тестовой записи" },
      hiddenBy: { username: "junior", displayName: "Тестовый младший модератор" } }] : [], nextCursor: null,
  } }));
  await page.route(`**/api/moderation/content/post/${postId}`, route => {
    expect(route.request().postDataJSON()).toEqual({ state: "hidden", reason: "Спам", reviewEventId });
    pending = false;
    return route.fulfill({ status: 204 });
  });
  await page.goto(origin);
  const flag = page.getByRole("button", { name: "Жалобы пользователей" });
  await expect(flag).toHaveAttribute("aria-description", "Материалов на проверке: 1");
  await flag.click();
  await page.getByRole("link", { name: "Материалы на проверке · 1" }).click();
  await expect(page).toHaveURL(`${origin}/moderation?tab=review`);
  await page.reload();
  await expect(page.getByRole("button", { name: "На проверке" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Скрытая запись на проверку")).toBeVisible();
  const author = page.getByRole("link", { name: "Автор тестовой записи" });
  const hider = page.getByRole("link", { name: "Тестовый младший модератор" });
  await expect(author).toHaveAttribute("href", "/u/author");
  await expect(hider).toHaveAttribute("href", "/u/junior");
  await hider.click();
  await expect(page).toHaveURL(`${origin}/u/junior`);
  await page.goBack();
  await author.click();
  await expect(page).toHaveURL(`${origin}/u/author`);
  await page.goBack();
  await page.getByRole("button", { name: "Подтвердить скрытие" }).click();
  const dialog = page.getByRole("dialog", { name: "Подтвердить скрытие" });
  await dialog.getByLabel("Причина").selectOption("Спам");
  await dialog.getByRole("button", { name: "Подтвердить" }).click();
  await expect(page.getByText("Нет материалов, ожидающих проверки.")).toBeVisible();
  await expect(flag).not.toHaveAttribute("aria-description", /Материалов на проверке/);
  await flag.click();
  await expect(page.getByRole("link", { name: /Материалы на проверке/ })).toHaveCount(0);
});

test("manage the team roster and show unique themed cards on About", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  let primaryColor = "";
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, role: "admin", appearance: { primaryColor: primaryColor || undefined } },
  } }));
  let settings: SiteTeamSettingsDTO = {
    order: SITE_TEAM_DEFAULT_ORDER, titles: { ...SITE_TEAM_DEFAULT_TITLES },
    note: SITE_TEAM_DEFAULT_NOTE,
    developers: [], artists: [], testers: [], founders: [], acknowledgements: [],
    participants: [{
      username: "junior", automaticRole: "juniorModerators", primaryRole: null, additionalRoles: [], contribution: "", hidden: false,
    }, {
      username: "thanks", primaryRole: "acknowledgements", additionalRoles: ["artists"], contribution: "Помощь с оформлением", hidden: false,
    }],
  };
  await page.route("**/api/admin/site-team", (route) => {
    if (route.request().method() === "PUT") {
      const input: SiteTeamSettingsDTO = route.request().postDataJSON();
      settings = { ...settings, ...input, participants: input.participants?.map((row) =>
        row.username === "junior" ? { ...row, automaticRole: "juniorModerators" } : row) };
    }
    return route.fulfill({ json: settings });
  });
  await page.route(/\/api\/site-team$/, (route) => {
    const groups = Object.fromEntries(settings.order.map((key) => [key, settings.participants!
      .filter((row) => !row.hidden && (row.primaryRole ?? row.automaticRole) === key)
      .map((row) => ({
        username: row.username, displayName: row.username, avatarUrl: null, plus: row.username === "author",
        contribution: row.contribution, additionalRoles: [...row.additionalRoles, ...(row.automaticRole && row.automaticRole !== key ? [row.automaticRole] : [])],
      })),
    ]));
    return route.fulfill({ json: { order: settings.order, titles: settings.titles, note: settings.note, groups } });
  });

  await page.goto(`${origin}/moderation`);
  await page.getByRole("button", { name: "Тексты", exact: true }).click();
  const add = page.getByRole("group", { name: "Добавить участника", exact: true });
  for (const username of ["author", "helper", "viewer", "discard"]) {
    await add.getByLabel("ID профиля").fill(username);
    await add.getByRole("button", { name: "Добавить участника" }).click();
  }
  await page.getByRole("button", { name: "Удалить @discard из команды" }).click();
  await page.getByRole("button", { name: "Скрыть @viewer" }).click();
  const author = page.getByRole("group", { name: "@author", exact: true });
  await author.getByText("Дополнительные роли", { exact: true }).click();
  await author.getByRole("checkbox", { name: "Тестировщики" }).check();
  await author.getByRole("checkbox", { name: "Особая благодарность" }).check();
  const contribution = author.getByLabel("Вклад в проект");
  await expect(contribution).toHaveAttribute("maxlength", "150");
  await contribution.fill("Проверено более 50 задач.");
  await page.getByRole("group", { name: "@junior", exact: true }).getByLabel("Основная роль").selectOption("developers");
  await page.getByRole("button", { name: "Поднять @helper" }).click();

  const founders = page.getByRole("group", { name: "Основатель проекта", exact: true });
  await founders.getByLabel("Название блока").fill("У истоков Bubble");
  await founders.getByRole("button", { name: "Опустить блок «Основатель проекта»" }).click();
  const note = page.getByLabel("Подпись под списком команды");
  await expect(note).toHaveValue(SITE_TEAM_DEFAULT_NOTE);
  await note.fill("Хотите добавить себя в список? Напишите администраторам.");
  await page.getByRole("button", { name: "Сохранить команду" }).click();
  await expect(page.getByText("Команда сохранена.")).toBeVisible();
  expect(settings.order.slice(0, 2)).toEqual(["developers", "founders"]);
  expect(settings.participants?.map((row) => row.username)).toEqual(["junior", "thanks", "helper", "author", "viewer"]);

  await page.goto(`${origin}/about`);
  const team = page.locator(".project-team");
  await expect(team.getByRole("heading", { level: 3 }).first()).toHaveText("Разработчики");
  await expect(team.getByRole("heading", { level: 3 }).nth(1)).toHaveText("У истоков Bubble");
  await expect(team.getByText("4 участника", { exact: true })).toHaveCount(0);
  await expect(team.locator(":scope > :last-child")).toHaveText(
    "Хотите добавить себя в список? Напишите администраторам.",
  );
  const grid = team.locator(".project-team__cards").first();
  const cards = grid.locator(".project-team__card");
  await expect(cards).toHaveCount(3);
  await expect(cards.first().getByRole("link", { name: "junior", exact: true })).toHaveAttribute("href", "/u/junior");
  await expect(cards.first().getByText("Младшие модераторы", { exact: true })).toBeVisible();
  await expect(cards.first().locator(".avatar")).toHaveCSS("width", "38px");
  await expect(cards.first().locator(".project-team__contribution")).toHaveCount(0);
  await expect.poll(async () => (await cards.first().boundingBox())!.height).toBeLessThan((await cards.last().boundingBox())!.height);
  await expect(cards.last().getByText("Проверено более 50 задач.")).toBeVisible();
  await expect(cards.last().getByText("Тестировщики", { exact: true })).toBeVisible();
  await expect(cards.last().getByText("Особая благодарность", { exact: true })).toBeVisible();
  await expect(cards.last().locator(".plus-badge")).toBeVisible();
  const acknowledgement = team.locator(".project-team__group--acknowledgements .project-team__card");
  await expect(acknowledgement.locator(".project-team__member .project-team__contribution")).toHaveText("Помощь с оформлением");
  await expect(acknowledgement.locator(".project-team__contribution")).toHaveCSS("border-top-width", "0px");
  await expect(acknowledgement.locator(".project-team__badges")).toHaveCount(0);
  await expect(team.getByRole("link", { name: "viewer", exact: true })).toHaveCount(0);
  const columns = () => grid.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length);
  const desktop = page.viewportSize()!.width > 1100;
  await expect.poll(columns).toBe(desktop ? 2 : 1);
  if (desktop) {
    await page.setViewportSize({ width: 540, height: 850 });
    await expect.poll(columns).toBe(2);
  }

  const getBackground = () => cards.first().evaluate((element) => getComputedStyle(element).backgroundColor);
  const defaultBackground = await getBackground();
  primaryColor = "#a33770";
  await page.reload();
  await expect(page.locator(".aero-home")).toHaveAttribute("data-custom-primary", "true");
  await expect.poll(getBackground).not.toBe(defaultBackground);
  await expect(cards).toHaveCount(3);
});

test("open the games catalog from member navigation and publish a link as moderator", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", (route) => route.fulfill({
    json: { accessToken: "fixture", user: { ...viewer, role: "moderator" } },
  }));
  const items = [{ id: "ghosty", name: "Гости", url: "https://ghosty-web.com.ru/", logoUrl: "/ghosty-game.webp" }];
  let helpText = "Чтобы добавить игру, обратитесь к модераторам.";
  const logo = `/uploads/${"a".repeat(32)}.gif`;
  const image = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  await page.route("**/api/games", (route) => route.fulfill({ json: { items, helpText } }));
  await page.route("**/api/moderation/games/help", (route) => {
    expect(route.request().method()).toBe("PUT");
    ({ helpText } = route.request().postDataJSON());
    return route.fulfill({ json: { helpText } });
  });
  await page.route((url) => url.pathname === "/api/uploads", (route) => route.fulfill({ status: 201, json: { url: logo } }));
  await page.route(`**${logo}*`, (route) => route.fulfill({ contentType: "image/gif", body: image }));
  await page.route("**/api/moderation/games", (route) => {
    const input = route.request().postDataJSON();
    expect(input).toEqual({ name: "Новая игра", url: "https://games.example.test/play" });
    const added = { ...input, id: "new-game", logoUrl: null };
    items.push(added);
    return route.fulfill({ status: 201, json: added });
  });
  await page.route("**/api/moderation/games/new-game", (route) => {
    const index = items.findIndex(({ id }) => id === "new-game");
    if (route.request().method() === "DELETE") {
      items.splice(index, 1);
      return route.fulfill({ status: 204 });
    }
    const input = route.request().postDataJSON();
    expect(input).toEqual({ name: "Игра после правки", url: "https://games.example.test/play", logoUrl: logo });
    items[index] = { ...items[index], ...input };
    return route.fulfill({ json: items[index] });
  });

  await page.goto(origin);
  const menu = page.getByRole("button", { name: "Открыть меню" });
  const mobile = page.viewportSize()!.width <= 1100;
  const openGames = async () => {
    if (mobile) await menu.click();
    const trigger = page.getByRole("button", { name: "Игры", exact: true });
    await expect(trigger.locator("img")).toHaveAttribute("src", "/icons/navigation/games.webp");
    await trigger.click();
  };
  await openGames();
  const dialog = page.getByRole("dialog", { name: "Игры пользователей Bubble" });
  const frameGeometry = (modal: Locator) => modal.evaluate((element) => {
    const frame = element.getBoundingClientRect();
    const title = element.querySelector("h2")!.getBoundingClientRect();
    const button = element.querySelector(".aero-window-close button")!.getBoundingClientRect();
    const header = element.querySelector("header")!.getBoundingClientRect();
    return {
      titleLeft: title.left - frame.left,
      titleTop: title.top - frame.top,
      titleHeight: title.height,
      headerHeight: header.height,
      closeTop: button.top - frame.top,
      closeRight: frame.right - button.right,
      radius: getComputedStyle(element).borderRadius,
    };
  });
  const ghosty = dialog.getByRole("link", { name: "Гости" });
  await expect(ghosty).toHaveAttribute("href", "https://ghosty-web.com.ru/");
  await expect(ghosty).toHaveAttribute("target", "_blank");
  await expect.poll(() => ghosty.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const gamesFrame = await frameGeometry(dialog);
  expect(gamesFrame).toMatchObject({ headerHeight: 26, titleTop: 5, titleHeight: 18 });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(mobile ? menu : page.getByRole("button", { name: "Игры", exact: true })).toBeFocused();

  await page.goto(`${origin}/music`);
  await page.getByRole("button", { name: "Загрузить музыку" }).click();
  const upload = page.getByRole("dialog", { name: "Загрузить музыку" });
  expect(await frameGeometry(upload)).toEqual(gamesFrame);
  await upload.getByRole("button", { name: "Закрыть окно загрузки" }).click();
  await expect(upload).toBeHidden();

  await page.goto(`${origin}/moderation`);
  await page.getByRole("button", { name: "Игры", exact: true }).click();
  const helpEditor = page.getByLabel("Текст справки раздела");
  await expect(helpEditor).toHaveValue(helpText);
  await helpEditor.fill("Обновлённая справка о модерации игр.");
  await page.getByRole("button", { name: "Сохранить справку" }).click();
  await expect(page.getByText("Справка сохранена.")).toBeVisible();
  await page.getByLabel("Название игры").fill("Новая игра");
  await page.getByLabel("Ссылка на игру").fill("https://games.example.test/play");
  await page.getByRole("button", { name: "Добавить игру" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Игра добавлена" })).toBeVisible();
  await page.getByRole("button", { name: "Редактировать «Новая игра»" }).click();
  await page.getByLabel("Название игры").fill("Игра после правки");
  await page.getByLabel("Загрузить логотип").setInputFiles({ name: "logo.gif", mimeType: "image/gif", buffer: image });
  await page.getByRole("button", { name: "Сохранить изменения" }).click();
  await expect(page.getByText("Изменения сохранены.")).toBeVisible();
  await page.goto(origin);
  await openGames();
  const helpButton = dialog.getByRole("button", { name: "О разделе игр" });
  await expect(helpButton).toHaveText("?");
  await helpButton.click();
  const help = page.getByRole("dialog", { name: "О разделе игр" });
  await expect(help.getByText(helpText)).toBeVisible();
  await help.getByRole("button", { name: "Закрыть справку" }).click();
  await expect(help).toBeHidden();
  await expect(helpButton).toBeFocused();
  const updated = dialog.getByRole("link", { name: "Игра после правки" });
  await expect(updated).toHaveAttribute("href", "https://games.example.test/play");
  await expect.poll(() => updated.locator("img").evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);
  await dialog.getByRole("button", { name: "Закрыть каталог игр" }).click();
  await expect(dialog).toBeHidden();
  await page.goto(`${origin}/moderation`);
  await page.getByRole("button", { name: "Игры", exact: true }).click();
  const remove = page.getByRole("button", { name: "Удалить «Игра после правки»" });
  page.once("dialog", (confirmation) => confirmation.dismiss());
  await remove.click();
  await expect(remove).toBeVisible();
  page.once("dialog", (confirmation) => confirmation.accept());
  await remove.click();
  await expect(page.getByText("Игра удалена.")).toBeVisible();
  await expect(remove).toHaveCount(0);
});

test("open the games catalog as a guest from navigation only", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ status: 401, json: { error: "No session" } }));
  await page.route("**/api/games", (route) => route.fulfill({ json: {
    items: [{ id: "bubble-chan", name: "Bubble-chan murble game", url: "https://neucorochen.github.io/bubbletianbubblegame/", logoUrl: "/bubble-chan-game.png" }],
    helpText: "Правила добавления игр.\n".repeat(100),
  } }));
  const trigger = page.getByRole("button", { name: "Игры", exact: true });
  await page.goto(origin);
  await expect(page.getByLabel("Электронная почта")).toBeVisible();
  await expect(trigger).toHaveCount(0);
  await page.goto(`${origin}/news`);
  if (page.viewportSize()!.width <= 1100) {
    await page.getByRole("button", { name: "Открыть меню" }).click();
  }
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Игры пользователей Bubble" });
  const game = dialog.getByRole("link", { name: "Bubble-chan murble game" });
  await expect(game).toHaveAttribute("href", "https://neucorochen.github.io/bubbletianbubblegame/");
  await expect(game).toHaveAttribute("rel", "noopener noreferrer");
  await expect.poll(() => game.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const close = dialog.getByRole("button", { name: "Закрыть каталог игр" });
  await expect(close).toHaveCSS("border-bottom-left-radius", "0px");
  await expect(close).toHaveCSS("border-bottom-right-radius", "4px");
  await dialog.getByRole("button", { name: "О разделе игр" }).click();
  const help = page.getByRole("dialog", { name: "О разделе игр" });
  await expect(help.getByRole("button", { name: "Закрыть справку" })).toHaveCSS("border-bottom-left-radius", "4px");
  const region = help.getByRole("region", { name: "Правила добавления игр" });
  await expect(region).toHaveCSS("overflow-y", "auto");
  expect(await region.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await region.press("End");
  await expect.poll(() => region.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("button", { name: "О разделе игр" })).toBeFocused();
});

test("one chime across tabs for each realtime delivery", async ({ context }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  const tabs = await Promise.all([context.newPage(), context.newPage(), context.newPage()]);
  const send: Array<(packet: string) => void> = [];
  for (const [index, tab] of tabs.entries()) {
    await installFixtures(tab, origin);
    await tab.addInitScript(() => {
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        start.apply(this, args);
        document.documentElement.dataset.chimes = String(Number(document.documentElement.dataset.chimes ?? 0) + 1);
      };
    });
    let deliver: ((packet: string) => void) | undefined;
    await tab.routeWebSocket("**/socket.io/**", (socket) => {
        socket.onMessage((data) => {
          if (String(data).startsWith("40")) {
            socket.send('40{"sid":"fixture"}');
            deliver = packet => socket.send(packet);
          }
        });
        socket.send('0{"sid":"fixture","upgrades":[],"pingInterval":60000,"pingTimeout":60000,"maxPayload":100000}');
    });
    await tab.goto(origin);
    await expect(tab.getByRole("tablist")).toBeVisible();
    if (index > 0) await tab.keyboard.press("Shift");
    await expect.poll(() => Boolean(deliver)).toBe(true);
    send.push(deliver!);
  }
  const counts = () => Promise.all(tabs.filter(tab => !tab.isClosed()).map(tab =>
    tab.evaluate(() => Number(document.documentElement.dataset.chimes ?? 0))));
  const total = async () => (await counts()).reduce((a, b) => a + b, 0);
  const notification = '42' + JSON.stringify(["notification:new", { notification: {
    id: "shared-like", createdAt, type: "like", actor: posts[0]!.author, postId: posts[0]!.id,
  } }]);
  send.forEach(deliver => deliver(notification));
  await expect.poll(total).toBe(1);
  const played = await counts();
  expect(played[0]).toBe(0);
  const winner = played.indexOf(1);
  await tabs[winner]!.close();
  const survivor = winner === 1 ? 2 : 1;
  await tabs[survivor]!.waitForTimeout(1000);
  send[survivor]!(notification);
  const message = '42' + JSON.stringify(["message:new", { message: {
    id: "shared-message", conversationId: "chat", senderId: "sender", createdAt,
  } }]);
  await tabs[survivor]!.waitForTimeout(1000);
  expect(await total()).toBe(0);
  send[0]!(message);
  send[survivor]!(message);
  await expect.poll(total).toBe(1);
});

test("post like follows rapid taps, reconciles failed writes and keeps the feed in place", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const received: string[] = [];
  const release: Array<(status: number) => void> = [];
  await page.route("**/api/posts/fixture-0/like", async route => {
    const method = route.request().method();
    received.push(method);
    const status = await new Promise<number>(resolve => release.push(resolve));
    await route.fulfill({ status, json: status === 200
      ? { ...posts[0], likeCount: Number(method === "PUT"), likedByMe: method === "PUT" }
      : { error: "Отказ" } });
  });
  await page.goto(origin);
  const card = page.locator('[data-post-id="fixture-0"]');
  const heart = card.locator(".post-actions button[aria-pressed]").first();
  await heart.click();
  await expect(heart).toHaveAttribute("aria-label", "Нравится · 1");
  await expect.poll(() => received.length).toBe(1);
  await heart.click();
  await expect(heart).toHaveAttribute("aria-pressed", "false");
  expect(received).toEqual(["PUT"]);
  release[0]!(200);
  await expect.poll(() => received.length).toBe(2);
  await expect(heart).toHaveAttribute("aria-label", "Нравится · 0");
  release[1]!(403);
  await expect(card.getByRole("alert")).toBeVisible();
  await expect(heart).toHaveAttribute("aria-label", "Нравится · 1");
  await expect(heart).toHaveAttribute("aria-pressed", "true");
  expect(received).toEqual(["PUT", "DELETE"]);
});

test("comment like updates before the response, queues rapid taps and avoids rereading the discussion", async ({ page }, info) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const post = { ...posts.at(-1)!, commentCount: 2, musicAttachments: [] };
  const comment: CommentDTO = {
    id: "like-target", postId: post.id, parentId: null, author: post.author, createdAt,
    content: "Комментарий в глубине ленты", likeCount: 4, likedByMe: false, replyCount: 1,
  };
  const reply: CommentDTO = { ...comment, id: "reply", parentId: comment.id, content: "Ответ", likeCount: 2, replyCount: 0 };
  let discussionReads = 0;
  let recoveryReads = 0;
  const received: string[] = [];
  const release: Array<(status: number) => void> = [];
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items: [...posts.slice(0, -1), post], nextCursor: null } }));
  await page.route(`**/api/posts/${post.id}/comments`, route => {
    discussionReads++;
    return route.fulfill({ json: [comment, reply] });
  });
  await page.route(url => url.pathname === `/api/posts/${post.id}/comments` && url.searchParams.get("comment") === comment.id, route => {
    recoveryReads++;
    return route.fulfill({ json: [{ ...comment, likeCount: 6 }, reply] });
  });
  await page.route(new RegExp(`/api/posts/${post.id}/comments/${comment.id}/like(?:\\?|$)`), async route => {
    received.push(route.request().method());
    const status = await new Promise<number>(resolve => release.push(resolve));
    if (status === 204) return route.fulfill({ status });
    await route.fulfill({ status, json: status === 200 ? { likedByMe: true, likeCount: 7 } : { error: "Отказ" } });
  });
  await page.goto(origin);
  await expect(page.locator(".feed-window")).toBeAttached();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const card = page.locator(`[data-post-id="${post.id}"]`);
  await card.getByRole("button", { name: "2 комментария" }).click();
  const heart = card.locator(".inline-comment").filter({ hasText: comment.content }).getByRole("button", { name: /Нравится/ });
  const replyHeart = card.locator(".inline-comment--reply .comment-like");
  const press = () => info.project.use.hasTouch ? heart.tap() : heart.click();
  await expect(heart).toHaveAttribute("aria-label", "Нравится · 4");
  try {
    await press();
    await expect.poll(() => received.length).toBe(1);
    await expect(heart).toHaveAttribute("aria-label", "Нравится · 5", { timeout: 1000 });
    await expect(heart).toHaveAttribute("aria-pressed", "true");
    const scroll = await page.evaluate(() => window.scrollY);
    await press();
    await expect(heart).toHaveAttribute("aria-pressed", "false");
    expect(received).toEqual(["PUT"]);
    release[0]!(200);
    await expect.poll(() => received.length).toBe(2);
    await expect(heart).toHaveAttribute("aria-pressed", "false");
    expect(Math.abs(await page.evaluate(() => window.scrollY) - scroll)).toBeLessThanOrEqual(2);
    release[1]!(403);
    await expect(card.getByRole("alert")).toBeVisible();
    await expect(heart).toHaveAttribute("aria-pressed", "true");
    await expect(heart).toHaveAttribute("aria-label", "Нравится · 7");
    await expect(replyHeart).toHaveAttribute("aria-label", "Нравится · 2");
    expect(received).toEqual(["PUT", "DELETE"]);
    expect(discussionReads).toBe(1);
    expect(recoveryReads).toBe(0);
    await press();
    await expect(heart).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => received.length).toBe(3);
    release[2]!(503);
    await expect.poll(() => recoveryReads).toBe(1);
    await expect(heart).toHaveAttribute("aria-label", "Нравится · 6");
    await expect(heart).toHaveAttribute("aria-pressed", "false");
    expect(discussionReads).toBe(1);
    await press();
    await expect.poll(() => received.length).toBe(4);
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      window.scrollTo(0, 0);
    });
    await expect(card).toHaveCount(0);
    const saved = page.waitForResponse(response => response.url().endsWith("/like?reaction=1") && response.status() === 204);
    release[3]!(204);
    await saved;
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(heart).toHaveAttribute("aria-label", "Нравится · 7");
    await expect(heart).toHaveAttribute("aria-pressed", "true");
    expect(discussionReads).toBe(1);
  } finally {
    release.forEach(resolve => resolve(403));
  }
});

test("a touch like shows its pressed color without leaving a hover highlight", async ({ page }, info) => {
  test.skip(!info.project.use.hasTouch);
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/posts/fixture-0/like", route => route.fulfill({
    json: { ...posts[0], likedByMe: true, likeCount: 1 },
  }));
  await page.goto(origin);
  const button = page.locator('[data-post-id="fixture-0"] .post-actions button[aria-pressed]').first();
  const idle = await button.evaluate(el => getComputedStyle(el).backgroundColor);
  await button.tap();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(button.locator("svg")).toHaveCSS("color", "rgb(177, 36, 64)");
  await expect(button).toHaveCSS("background-color", idle);
  await expect(button).toHaveCSS("background-image", "none");
});

test("feed gallery preserves its height while preparing the next slide", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const photos = Array.from({ length: 5 }, (_, index) => `/fixture-gallery/${index}.svg`);
  const requested: string[] = [];
  let releaseNext = () => {};
  const nextPhoto = new Promise<void>(resolve => { releaseNext = resolve; });
  await page.route("**/fixture-gallery/*.svg", async route => {
    const path = new URL(route.request().url()).pathname;
    requested.push(path);
    if (path === photos[1]) await nextPhoto;
    if (path === photos[2]) return route.fulfill({ status: 404 });
    const height = path === photos[1] ? 480 : 180;
    return route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>`,
    });
  });
  await page.route("**/api/posts?*", route => route.fulfill({
    json: { items: [{ ...posts[0], imageUrls: photos }], nextCursor: null },
  }));
  await page.goto(origin);
  const gallery = page.locator('[data-post-id="fixture-0"] .image-gallery--carousel');
  const active = gallery.locator(".image-gallery__item:not([hidden]) img");
  await expect.poll(() => active.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(480);
  const size = await active.boundingBox();
  expect(size!.height / size!.width).toBeCloseTo(180 / 480, 2);
  await expect.poll(() => new Set(requested).size).toBe(3);
  expect(new Set(requested)).toEqual(new Set([photos[0], photos[1], photos[4]]));
  try {
    await gallery.getByRole("button", { name: "Следующее фото" }).click();
    await expect(gallery.getByRole("status", { name: "Загрузка изображения" })).toBeVisible();
    await expect(active).toHaveAttribute("src", photos[0]!);
    expect((await active.boundingBox())!.height).toBeCloseTo(size!.height, 0);
    await gallery.getByRole("button", { name: "Предыдущее фото" }).click();
    await expect(gallery.getByRole("status", { name: "Загрузка изображения" })).toBeHidden();
    await gallery.getByRole("button", { name: "Следующее фото" }).click();
  } finally {
    releaseNext();
  }
  await expect.poll(() => active.evaluate((image: HTMLImageElement) => image.naturalHeight)).toBe(480);
  await expect(gallery.locator(".image-gallery__count")).toHaveText("2 / 5");
  await gallery.getByRole("button", { name: "Открыть изображение 2 из 5" }).click();
  await expect(page.getByRole("dialog", { name: "Просмотр изображения" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Просмотр изображения" })).toBeHidden();
  await gallery.getByRole("button", { name: "Следующее фото" }).click();
  await expect(gallery.getByRole("status").filter({ hasText: "Не удалось загрузить изображение" })).toBeVisible();
  await expect(active).toHaveAttribute("src", photos[1]!);
  await gallery.getByRole("button", { name: "Следующее фото" }).click();
  await expect(gallery.locator(".image-gallery__count")).toHaveText("4 / 5");
});

test("feed uses responsive photo and avatar URLs and the gallery opens the original", async ({ page }, info) => {
  test.skip(!info.project.use.hasTouch);
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const avatarUrl = `/uploads/${"a".repeat(32)}-a3-512.webp`;
  const photo = `/uploads/${"b".repeat(32)}-p3-1600.webp`;
  const damaged = `/uploads/${"c".repeat(32)}-p1-1600.webp`;
  const animated = `/uploads/${"4".repeat(32)}.gif`;
  const brokenGifPreview = `/uploads/${"5".repeat(32)}.gif`;
  const photos = [photo, damaged, `/uploads/${"1".repeat(32)}.webp`, animated, brokenGifPreview];
  await page.route("**/api/posts?*", route => route.fulfill({
    json: { items: [{ ...posts[0]!, author: { ...posts[0]!.author, avatarUrl }, imageUrls: photos }], nextCursor: null },
  }));
  await page.route(url => url.pathname.startsWith("/uploads/"), route => {
    const url = new URL(route.request().url());
    if ((url.pathname === damaged || url.pathname === brokenGifPreview) && url.searchParams.has("w")) {
      return route.fulfill({ contentType: "image/webp", body: "invalid WebP" });
    }
    const width = Number(url.searchParams.get("w")) || 1600;
    return route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width / 2}"><rect width="100%" height="100%" fill="teal"/></svg>`,
    });
  });
  await page.goto(origin);
  const card = page.locator('[data-post-id="fixture-0"]');
  const avatar = card.locator("img.avatar");
  const gallery = card.locator(".image-gallery--carousel");
  await expect.poll(() => avatar.evaluate((img: HTMLImageElement) => img.currentSrc)).toContain(avatarUrl + "?w=96");
  const displayed = gallery.locator(".image-gallery__item:not([hidden]) img");
  await expect.poll(() => displayed.evaluate((img: HTMLImageElement) => img.currentSrc)).toContain(photo + "?w=640");
  await gallery.getByRole("button", { name: "Открыть изображение 1 из 5" }).click();
  const original = card.locator("dialog.image-viewer img");
  await expect.poll(() => original.evaluate((img: HTMLImageElement) => img.currentSrc)).toContain(photo + "?direct=1");
  await expect(original).not.toHaveAttribute("srcset", /.+/);
  await page.keyboard.press("Escape");
  await gallery.getByRole("button", { name: "Следующее фото" }).click();
  await expect(gallery.locator(".image-gallery__count")).toHaveText("2 / 5");
  await expect.poll(() => displayed.evaluate((img: HTMLImageElement) => img.currentSrc)).toBe(origin + damaged);
  await gallery.getByRole("button", { name: "Следующее фото" }).click();
  await expect(gallery.locator(".image-gallery__count")).toHaveText("3 / 5");
  await expect.poll(() => displayed.evaluate((img: HTMLImageElement) => img.currentSrc)).toContain(photos[2]! + "?direct=1");
  await gallery.getByRole("button", { name: "Следующее фото" }).click();
  await expect.poll(() => displayed.evaluate((img: HTMLImageElement) => img.currentSrc)).toContain(animated + "?w=640");
  await gallery.getByRole("button", { name: "Следующее фото" }).click();
  await expect.poll(() => displayed.evaluate((img: HTMLImageElement) => img.currentSrc)).toBe(origin + brokenGifPreview);
});

test("302 preview a font file and keep settings responsive", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.goto(origin + "/settings");
  await page.getByLabel("Загрузить свой шрифт").setInputFiles("apps/web/public/fonts/Coiny-Regular.ttf");
  await expect(page.locator(".appearance-font-preview")).toHaveCSS("font-family", /BubbleFontPreview/);
  await page.getByLabel("Основной шрифт").selectOption("georgia");
  await expect(page.locator(".appearance-font-preview")).toHaveCSS("font-family", /Georgia/);
});

test("19 avatar frames stay visible beside the sliders on a short phone screen", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await page.setViewportSize({ width: 312, height: 484 });
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, emailVerified: false },
  } }));
  await page.goto(origin + "/settings");
  const section = page.locator('[aria-labelledby="frame-title"]');
  const upload = section.getByRole("button", { name: "Загрузить рамку" });
  await upload.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await section.locator('input[type="file"]').setInputFiles({
    name: "frame.gif", mimeType: "image/gif",
    buffer: Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"),
  });
  const image = section.locator(".avatar-frame-image img");
  await expect(image).toBeVisible();
  await section.getByRole("slider", { name: "Масштаб" }).fill("150");
  await section.getByRole("slider", { name: "По горизонтали" }).fill("10");
  await section.getByRole("slider", { name: "По вертикали" }).fill("-10");
  await expect.poll(() => section.evaluate(el => {
    const top = document.querySelector(".settings-tabs")!.getBoundingClientRect().bottom;
    const bottom = document.querySelector(".bottom-nav")!.getBoundingClientRect().top;
    const controls = el.querySelectorAll(".avatar-frame-image, input[type=range]");
    return controls.length === 4 && [...controls].every(node => {
      const box = node.getBoundingClientRect();
      return box.top >= top && box.bottom <= bottom && box.left >= 0 && box.right <= innerWidth;
    });
  })).toBe(true);
  await section.getByText("По краям", { exact: true }).click();
  await expect(section.getByRole("slider", { name: "Масштаб" })).toHaveValue("100");
});

test("19 avatar frames preview, persist, respect reduced motion and hide presence in the feed", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const imageId = "a".repeat(32) + "-a";
  const pulse = { effect: "pulse", color: "#1177cc", intensity: 3 } as const;
  let avatarFrame: AccountUser["avatarFrame"] | null = pulse;
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, avatarFrame },
  } }));
  await page.route("**/api/users/me/appearance/frame", route => {
    expect(route.request().headers()["content-type"]).toContain("multipart/form-data");
    avatarFrame = { ...pulse, imageId };
    return route.fulfill({ json: { avatarFrame } });
  });
  await page.route("**/api/users/me/appearance", route => {
    avatarFrame = route.request().postDataJSON().avatarFrame;
    return route.fulfill({ json: { avatarFrame } });
  });
  const png = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d")!;
    context.strokeRect(1, 1, 62, 62);
    return canvas.toDataURL().split(",")[1]!;
  }), "base64");
  await page.route("**/api/avatar-frames/**", route => route.fulfill({ contentType: "image/png", body: png }));
  await page.goto(origin + "/settings");
  const section = page.locator('[aria-labelledby="frame-title"]');
  const input = section.locator('input[type="file"]');
  const frame = section.locator(".avatar-frame-image img");
  const save = page.getByRole("button", { name: "Сохранить настройки" });
  await expect(section.locator(".avatar")).toHaveAttribute("data-frame", "pulse");
  await expect(section.locator(".avatar")).toHaveCSS("border-radius", "0px");
  const preview = section.locator(".appearance-avatar-preview");
  const scale = section.getByRole("slider", { name: "Масштаб" });
  const dimensions = (target: Locator) => target.evaluate(el => {
    const base = el.querySelector(".avatar")!.getBoundingClientRect();
    const layer = el.querySelector(".avatar-frame-image")!.getBoundingClientRect();
    return {
      scale: Math.round(100 * layer.width / base.width),
      height: Math.round(100 * layer.height / base.height),
      x: Math.round(100 * (layer.left - base.left + (layer.width - base.width) / 2) / base.width) || 0,
      y: Math.round(100 * (layer.top - base.top + (layer.height - base.height) / 2) / base.height) || 0,
    };
  });
  await input.setInputFiles({ name: "invalid.jpg", mimeType: "image/jpeg", buffer: png });
  await expect(section.getByRole("alert")).toBeVisible();
  await expect(save).toBeDisabled();
  const select = async () => {
    await input.setInputFiles({ name: "frame.png", mimeType: "image/png", buffer: png });
    await expect(scale).toBeVisible();
    await expect(preview).toBeInViewport({ ratio: 0.95 });
    await expect(frame).toHaveAttribute("src", /^blob:/);
    expect(avatarFrame).toEqual(pulse);
  };
  await select();
  await expect(section.getByRole("button", { name: "С выступом" })).toHaveCount(0);
  await scale.fill("125");
  expect(await dimensions(section)).toEqual({ scale: 125, height: 125, x: 0, y: 0 });
  await preview.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const box = await preview.boundingBox();
  if (!box) throw new Error("Missing frame preview");
  await page.mouse.move(box.x + 95, box.y + 95);
  await page.mouse.down();
  await page.mouse.move(box.x + 140, box.y + 50, { steps: 4 });
  await page.mouse.up();
  expect(await dimensions(section)).toEqual({ scale: 125, height: 125, x: 10, y: -10 });
  await section.getByText("По краям", { exact: true }).click();
  expect(await dimensions(section)).toEqual({ scale: 100, height: 100, x: 0, y: 0 });
  await section.getByText("Отменить примерку").click();
  await expect(frame).toHaveCount(0);
  await select();
  await save.click();
  await expect(save).toBeDisabled();
  await page.reload();
  await preview.scrollIntoViewIfNeeded();
  await expect(frame).toHaveAttribute("src", new RegExp(imageId + "$"));
  await scale.press("End");
  await section.getByRole("slider", { name: "По горизонтали" }).press("ArrowLeft");
  await section.getByRole("slider", { name: "По вертикали" }).press("ArrowRight");
  const placement = { scale: 150, x: -1, y: 1 };
  await save.click();
  await expect(save).toBeDisabled();
  await page.reload();
  await preview.scrollIntoViewIfNeeded();
  await expect(frame).toBeVisible();
  expect(await dimensions(section)).toEqual({ ...placement, height: placement.scale });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(() => frame.evaluate(el => (el as HTMLImageElement).currentSrc)).toContain("?still=1");
  await section.getByText("Снять рамку").click();
  await save.click();
  await expect.poll(() => avatarFrame).toBeNull();

  const author = { ...posts[0]!.author, avatarFrame: { ...pulse, imageId, placement }, online: true };
  await page.route("**/api/posts?*", route => route.fulfill({ json: {
    items: [{ ...posts[0]!, author }], nextCursor: null,
  } }));
  await page.goto(origin);
  const link = page.locator("article.feed-post .profile-avatar-link").first();
  await expect(link.locator(".avatar-frame-image img")).toBeVisible();
  expect(await dimensions(link)).toEqual({ ...placement, height: placement.scale });
  const spacing = await link.evaluate(el => {
    const post = el.closest("article")!;
    const frame = el.querySelector(".avatar-frame-image")!.getBoundingClientRect();
    const meta = post.querySelector(".post-meta")!.getBoundingClientRect();
    const reserved = el.getBoundingClientRect();
    return {
      gap: meta.left - frame.right,
      expectedGap: parseFloat(getComputedStyle(post).columnGap),
      overflow: Math.max(reserved.left - frame.left, reserved.top - frame.top,
        frame.right - reserved.right, frame.bottom - reserved.bottom),
    };
  });
  expect(spacing.gap).toBeCloseTo(spacing.expectedGap, 0);
  expect(spacing.overflow).toBeLessThan(0.1);
  await expect(link.locator(".avatar-frame-image")).toHaveCSS("pointer-events", "none");
  await expect(link.locator(".online-status")).toHaveCount(0);
  await page.route("**/api/users/author", route => route.fulfill({ json: {
    ...viewer, ...author, bannerUrl: "/bubble-background.jpg",
  } }));
  await link.click();
  await expect(page).toHaveURL(origin + "/u/author");
  const header = page.locator(".user-profile .profile-top");
  await expect(header.locator(".avatar-frame-image img")).toBeVisible();
  await expect(header.locator(".avatar")).toHaveCSS("border-radius", "0px");
  await expect(header.locator(".online-status")).toHaveAttribute("data-online", "true");
  await expect(page.getByRole("button", { name: "Пожаловаться на рамку" })).toBeVisible();
  expect(await dimensions(header)).toEqual({ ...placement, height: placement.scale });
  const gap = await header.evaluate(el => {
    const frame = el.querySelector(".avatar-frame-image")!.getBoundingClientRect();
    const name = el.querySelector(".profile-identity")!.getBoundingClientRect();
    return name.left - frame.right - parseFloat(getComputedStyle(el).columnGap);
  });
  expect(gap).toBeCloseTo(0, 0);
});

test("save and apply the viewer's profile font preference", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  let hideProfileFonts: boolean | undefined;
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, appearance: { font: "consolas" }, hideProfileFonts },
  } }));
  await page.route("**/api/users/me/appearance", (route) => {
    ({ hideProfileFonts } = route.request().postDataJSON());
    return route.fulfill({ json: { hideProfileFonts } });
  });
  await page.route("**/api/users/author", (route) => route.fulfill({ json: {
    ...posts[0]!.author, createdAt, followerCount: 0, followingCount: 0,
    profileAppearance: { font: "georgia", primaryColor: "#71368a" },
  } }));

  const shell = page.locator(".aero-home");
  const profile = `${origin}/u/author`;
  const settings = `${origin}/settings`;
  const checkbox = page.getByRole("checkbox", { name: "Отключать авторские шрифты в чужих профилях" });
  const save = page.getByRole("button", { name: "Сохранить настройки" });
  await page.goto(profile);
  await expect(shell).toHaveCSS("--aero-site-font", /Georgia/);
  await page.locator('a[href="/"]:visible').first().click();
  await expect(shell).toHaveCSS("--aero-site-font", /Consolas/);
  await page.goBack();
  await expect(shell).toHaveCSS("--aero-site-font", /Georgia/);

  await page.goto(settings);
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await save.click();
  await expect.poll(() => hideProfileFonts).toBe(true);
  await expect(save).toBeDisabled();

  await page.goto(profile);
  await expect(shell).toHaveCSS("--aero-chosen-primary", "#71368a");
  await expect(shell).toHaveCSS("--aero-site-font", /Consolas/);
  await page.goto(settings);
  await expect(checkbox).toBeChecked();
  await checkbox.uncheck();
  await save.click();
  await expect.poll(() => hideProfileFonts).toBe(false);
  await expect(save).toBeDisabled();

  await page.goto(profile);
  await expect(shell).toHaveCSS("--aero-site-font", /Georgia/);
});

test("mobile chat keeps the composer active above the keyboard through consecutive sends", async ({ page }) => {
  test.skip(page.viewportSize()!.width > 600);
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Linux; Android 15) Mobile" });
  });
  await installFixtures(page, origin);
  const conversation = { id: "thread", other: posts[0]!.author, lastMessage: null, lastMessageAt: createdAt, unread: 0 };
  const release = Promise.withResolvers<void>();
  const sent: string[] = [];
  await page.route("**/api/messages", route => route.fulfill({ json: [conversation] }));
  await page.route("**/api/messages/thread", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { conversation, items: [], nextCursor: null } });
    const { text } = route.request().postDataJSON();
    const id = `message-${sent.push(text)}`;
    await release.promise;
    return route.fulfill({ status: 201, json: { id, conversationId: "thread", senderId: viewer.id, text, createdAt } });
  });
  await page.goto(`${origin}/messages/thread`);
  const field = page.getByRole("textbox", { name: "Сообщение", exact: true });
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute("inputmode", "none");
  await field.tap();
  await expect(field).toHaveAttribute("inputmode", "text");
  await expect(field).toBeFocused();
  const bottom = await page.evaluate(() => {
    const height = innerHeight - 300;
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { configurable: true, get: () => height });
    viewport.dispatchEvent(new Event("resize"));
    return viewport.offsetTop + height;
  });
  await page.keyboard.type("Typing above the keyboard");
  await expect(field).toHaveValue("Typing above the keyboard");
  await expect.poll(async () => {
    const box = await field.boundingBox();
    return box ? box.y + box.height : Infinity;
  }).toBeLessThan(bottom);
  await field.evaluate(input => input.addEventListener("blur", () => { input.dataset.focusLost = "true"; }));
  const send = page.getByRole("button", { name: "Отправить", exact: true });
  await send.tap();
  try {
    await expect.poll(() => sent).toEqual(["Typing above the keyboard"]);
    await expect(send).toBeDisabled();
    await expect(field).toBeEditable();
    await expect(field).toBeFocused();
    await expect(field).not.toHaveAttribute("data-focus-lost", "true");
  } finally {
    release.resolve();
  }
  await expect(field).toHaveValue("");
  await page.keyboard.type("Second message");
  await send.tap();
  await expect.poll(() => sent).toEqual(["Typing above the keyboard", "Second message"]);
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();
  await expect(field).not.toHaveAttribute("data-focus-lost", "true");
  await expect(field).toHaveAttribute("inputmode", "text");
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "height");
    viewport.dispatchEvent(new Event("resize"));
  });
  await expect(page.locator(".chat-thread")).toHaveCSS("--chat-visible-height", "");
  await page.getByRole("link", { name: "К списку переписок" }).tap();
  await expect(field).toHaveCount(0);
});

test("message composer is focused on opening a conversation and after sending", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const conversation = { id: "thread", other: posts[0]!.author, lastMessage: null, lastMessageAt: createdAt, unread: 0, seenByOther: true };
  await page.route("**/api/messages", route => route.fulfill({ json: [conversation] }));
  const newConversation = { ...conversation, id: "new-thread", other: { ...conversation.other, username: "new_friend" } };
  await page.route("**/api/messages/with/new_friend", route => {
    const { text, clientMessageId } = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: {
      conversationId: newConversation.id,
      message: { id: "first", conversationId: newConversation.id, senderId: viewer.id, text, clientMessageId, createdAt },
    } });
  });
  await page.route("**/api/messages/new-thread", route => route.fulfill({ json: { conversation: newConversation, items: [], nextCursor: null } }));
  const release = Promise.withResolvers<void>();
  const posted: string[] = [];
  await page.route("**/api/messages/thread", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { conversation, items: [], nextCursor: null } });
    const { text, clientMessageId } = route.request().postDataJSON();
    posted.push(text);
    if (posted.length > 1) return route.fulfill({ status: 400, json: { error: "Invalid input" } });
    await release.promise;
    return route.fulfill({ status: 201, json: { id: "message", conversationId: "thread", senderId: viewer.id, text, clientMessageId, createdAt } });
  });
  await page.goto(`${origin}/messages`);
  const link = page.getByRole("region", { name: "Переписки", exact: true }).getByRole("link", { name: /author/ });
  await link.click();
  const field = page.getByRole("textbox", { name: "Сообщение", exact: true });
  const send = page.getByRole("button", { name: "Отправить", exact: true });
  await expect(field).toBeFocused();
  await page.keyboard.type("First message");
  await send.click();
  try {
    await expect.poll(() => posted).toEqual(["First message"]);
    await expect(field).toBeFocused();
    await expect(field).not.toBeEditable();
  } finally {
    release.resolve();
  }
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();
  await page.keyboard.type("Second message");
  await expect(field).toHaveValue("Second message");
  await send.click();
  await expect(page.getByText("Проверьте введённые данные.")).toBeVisible();
  await expect(field).toHaveValue("Second message");
  await expect(field).toBeFocused();

  await page.goBack();
  await expect(page).toHaveURL(`${origin}/messages`);
  await link.click();
  await expect(field).toBeFocused();
  await page.keyboard.type("Opened again");
  await expect(field).toHaveValue("Opened again");

  await page.goto(`${origin}/messages?to=new_friend`);
  await expect(field).toBeFocused();
  await page.keyboard.type("First contact");
  await send.click();
  await expect(page).toHaveURL(`${origin}/messages/new-thread`);
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();
});

test("155 message image viewer allows the native context menu", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const conversation = { id: "photo-thread", other: posts[0]!.author, lastMessage: null, lastMessageAt: createdAt, unread: 0, seenByOther: true };
  const message = { id: "photo-message", conversationId: conversation.id, senderId: conversation.other.id, text: "Фото", createdAt, imageIds: ["photo-id"] };
  await page.route("**/api/messages", route => route.fulfill({ json: [conversation] }));
  await page.route(/\/api\/messages\/photo-thread(?:\?.*)?$/, route => route.fulfill({ json: { conversation, items: [message], nextCursor: null } }));
  await page.route("**/api/messages/photo-thread/read", route => route.fulfill({ status: 204 }));
  await page.route("**/api/messages/images/photo-id", route => route.fulfill({ json: { url: "/message-photo.svg" } }));
  await page.route("**/message-photo.svg", route => route.fulfill({
    contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="480"><rect width="100%" height="100%" fill="teal"/></svg>',
  }));
  await page.goto(`${origin}/messages/${conversation.id}`);

  const thumbnail = page.getByRole("button", { name: "Открыть изображение 1 из 1" });
  const menu = page.locator(".message-context-menu");
  await thumbnail.click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Ответить" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Переслать" })).toBeVisible();
  const download = page.waitForEvent("download");
  await menu.getByRole("menuitem", { name: "Сохранить изображение" }).click();
  expect(await (await download).failure()).toBeNull();
  await expect(menu).toHaveCount(0);

  await thumbnail.click();
  const viewerDialog = page.getByRole("dialog", { name: "Просмотр изображения" });
  const image = viewerDialog.locator("img");
  await expect(viewerDialog).toBeVisible();
  await expect(image).toHaveJSProperty("naturalWidth", 720);
  for (const originalSize of [false, true]) {
    if (originalSize) await viewerDialog.getByRole("button", { name: "Исходный размер" }).click();
    await image.evaluate(element => {
      element.removeAttribute("data-contextmenu-prevented");
      element.addEventListener("contextmenu", event => {
        setTimeout(() => element.setAttribute("data-contextmenu-prevented", String(event.defaultPrevented)), 0);
      }, { once: true });
    });
    await image.click({ button: "right" });
    await expect(image).toHaveAttribute("data-contextmenu-prevented", "false");
    await expect(menu).toHaveCount(0);
  }
  await page.mouse.click(2, 2, { button: "right" });
  await expect(viewerDialog).toBeVisible();
  await expect(menu).toHaveCount(0);
  await viewerDialog.getByRole("button", { name: "Вместить", exact: true }).press("Shift+F10");
  await expect(menu).toHaveCount(0);
  await image.dispatchEvent("pointerdown", { pointerType: "touch", pointerId: 1, isPrimary: true, button: 0 });
  await page.waitForTimeout(600);
  await image.dispatchEvent("pointerup", { pointerType: "touch", pointerId: 1, isPrimary: true, button: 0 });
  await expect(menu).toHaveCount(0);
  await viewerDialog.getByRole("button", { name: "Закрыть просмотр" }).click();
  await expect(viewerDialog).toBeHidden();
  await thumbnail.click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Ответить" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Переслать" })).toBeVisible();
});

test("155 forwarded sender opens the public profile and chat placeholder stays on one line", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.setViewportSize({ width: 320, height: 640 });
  const conversation = { id: "forward-thread", other: posts[0]!.author, lastMessage: null, lastMessageAt: createdAt, unread: 0, seenByOther: true };
  const userId = "a1b2c3d4e5f6789012345678";
  const username = "qa_junior_fe7ac4";
  const items = [
    { id: "forwarded", conversationId: conversation.id, senderId: conversation.other.id, text: "Пересланное сообщение", createdAt, forwardedFrom: { userId, username } },
    { id: "legacy-forwarded", conversationId: conversation.id, senderId: viewer.id, text: "Старое сообщение", createdAt },
  ];
  await page.addInitScript(nick => localStorage.setItem("bubble_forward_map_forward-thread", JSON.stringify({ "legacy-forwarded": `Тест (@${nick})` })), username);
  await page.route("**/api/messages", route => route.fulfill({ json: [conversation] }));
  await page.route("**/api/messages/forward-thread", route => route.fulfill({ json: { conversation, items, nextCursor: null } }));
  await page.route("**/api/messages/forward-thread/read", route => route.fulfill({ status: 204 }));
  await page.route(`**/api/users/${username}`, route => route.fulfill({ json: { ...viewer, id: userId, username, displayName: "Проверяемый пользователь" } }));
  await page.route(`**/api/users/${username}/posts*`, route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.goto(`${origin}/messages/forward-thread`);
  const field = page.getByRole("textbox", { name: "Сообщение", exact: true });
  await expect(field).toBeVisible();
  expect(await field.evaluate(element => ({ whiteSpace: getComputedStyle(element).whiteSpace, textOverflow: getComputedStyle(element).textOverflow }))).toEqual({ whiteSpace: "nowrap", textOverflow: "ellipsis" });
  const links = page.getByRole("link", { name: `Переслано от ${username}` });
  await expect(links).toHaveCount(2);
  await expect(links.first()).toHaveAttribute("href", `/u/${username}`);
  await expect(links.last()).toHaveAttribute("href", `/u/${username}`);
  expect(await links.evaluateAll(labels => labels.every(label =>
    getComputedStyle(label).color === getComputedStyle(label.closest(".bubble")!).color
  ))).toBe(true);
  await links.first().click();
  await expect(page).toHaveURL(`${origin}/u/${username}`);
  await expect(page.getByText("Проверяемый пользователь", { exact: true }).first()).toBeVisible();
});

test("155 forwarding keeps a received photo and the quoted comment", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const author = posts[0]!.author;
  const conversation = { id: "thread", other: author, lastMessage: null, lastMessageAt: createdAt, unread: 0 };
  const item = {
    id: "original", conversationId: "thread", senderId: author.id, text: "", createdAt,
    imageIds: ["photo"], hasRepost: true,
    repost: { kind: "comment", author, createdAt, content: "Comment", postId: "post", commentId: "quoted" },
  };
  await page.route("**/api/messages", route => route.fulfill({ json: [conversation] }));
  await page.route(/\/api\/messages\/thread(?:\?.*)?$/, route => route.fulfill({ json:
    route.request().method() === "POST" ? { ...item, id: "copy" } : { conversation, items: [item], nextCursor: null },
  }));
  await page.route("**/api/messages/thread/read", route => route.fulfill({ status: 204 }));
  await page.goto(origin + "/messages/thread");
  await page.locator("#message-original .bubble-menu-button").click();
  await page.getByRole("menuitem", { name: "Переслать" }).click();
  const request = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/api/messages/thread"));
  await page.locator(".chat-forward-modal__list button").first().click();
  expect((await request).postDataJSON()).toMatchObject({
    forwardMessageId: "original", imageIds: ["photo"], repost: { post: "post", comment: "quoted" },
  });
});

test("155 message action button opens the same menu as right click", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const conversation = { id: "menu-thread", other: posts[0]!.author, lastMessage: null, lastMessageAt: createdAt, unread: 0, seenByOther: false, unreadByOther: 1 };
  const base = { conversationId: conversation.id, createdAt };
  const items = [
    { ...base, id: "incoming", senderId: conversation.other.id, text: "Привет" },
    { ...base, id: "outgoing", senderId: viewer.id, text: "Длинное сообщение ".repeat(12) },
    { ...base, id: "poll", senderId: viewer.id, text: "", poll: {
      question: "Что выбрать?", options: [{ text: "Чай", votes: 0, percent: 0 }, { text: "Кофе", votes: 0, percent: 0 }],
      totalVotes: 0, myVote: null, resultsVisibility: "afterVote", resultsVisible: true,
    } },
  ];
  await page.route("**/api/messages", route => route.fulfill({ json: [conversation] }));
  await page.route(/\/api\/messages\/menu-thread(?:\?.*)?$/, route => route.fulfill({ json: { conversation, items, nextCursor: null } }));
  await page.route("**/api/messages/menu-thread/read", route => route.fulfill({ status: 204 }));
  await page.goto(`${origin}/messages/${conversation.id}`);

  const menu = page.locator(".message-context-menu");
  const incoming = page.locator("#message-incoming");
  const outgoing = page.locator("#message-outgoing");
  const poll = page.locator("#message-poll");
  await expect(outgoing.getByRole("img", { name: "Прочитано" })).toBeVisible();
  await expect(poll.getByRole("img", { name: "Отправлено" })).toBeVisible();
  await expect(incoming.locator(".bubble-time")).toHaveText(/\d+ .+, \d{2}:\d{2}/);
  const action = (row: Locator) => row.getByRole("button", { name: "Действия с сообщением", exact: true });
  const openActions = async (row: Locator) => {
    const button = action(row);
    if (page.viewportSize()!.width <= 600) await button.tap();
    else await button.click();
  };
  await expect(page.getByRole("button", { name: "Действия с сообщением", exact: true })).toHaveCount(3);
  for (const row of [incoming, outgoing, poll]) {
    const button = action(row);
    await expect(button).toBeVisible();
    const bubble = row.locator(".bubble");
    expect(await bubble.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const trigger = element.querySelector(".bubble-menu-button")!.getBoundingClientRect();
      const padding = parseFloat(getComputedStyle(element).paddingRight);
      return trigger.top >= bounds.top && trigger.top - bounds.top <= 6 &&
        trigger.right <= bounds.right && bounds.right - trigger.right <= 6 &&
        bounds.right - padding <= trigger.left;
    })).toBe(true);
  }

  const incomingActions = ["Ответить", "Переслать"];
  const ownActions = [...incomingActions, "Редактировать", "Удалить"];
  if (page.viewportSize()!.width > 600) {
    await incoming.getByText("Привет", { exact: true }).click({ button: "right" });
    await expect(menu.getByRole("menuitem")).toHaveText(incomingActions);
    await page.keyboard.press("Escape");
  }
  await openActions(incoming);
  await expect(menu.getByRole("menuitem")).toHaveText(incomingActions);
  const menuBounds = (await menu.boundingBox())!;
  const triggerBounds = (await action(incoming).boundingBox())!;
  expect(Math.abs(menuBounds.x + menuBounds.width - Math.max(triggerBounds.x + triggerBounds.width, 8 + menuBounds.width))).toBeLessThan(2);
  await expect(action(incoming)).toHaveAttribute("aria-expanded", "true");
  await openActions(incoming);
  await expect(menu).toHaveCount(0);
  await expect(action(incoming)).toHaveAttribute("aria-expanded", "false");

  await openActions(incoming);
  await menu.getByRole("menuitem", { name: "Ответить" }).click();
  await expect(page.locator(".chat-reply-bar")).toContainText("Привет");
  await page.getByRole("button", { name: "Отменить ответ" }).click();
  await openActions(incoming);
  await menu.getByRole("menuitem", { name: "Переслать" }).click();
  const forward = page.getByRole("dialog", { name: "Переслать сообщение" });
  await expect(forward).toBeVisible();
  expect(await forward.evaluate(dialog => {
    const rect = dialog.getBoundingClientRect();
    const body = dialog.querySelector(".aero-dialog-frame__body")!;
    return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight &&
      body.scrollWidth <= body.clientWidth && dialog.matches("dialog[open]");
  })).toBe(true);
  await forward.getByRole("button", { name: "Закрыть", exact: true }).click();

  await openActions(outgoing);
  await expect(menu.getByRole("menuitem")).toHaveText(ownActions);
  await openActions(poll);
  await expect(menu.getByRole("menuitem")).toHaveText(["Ответить", "Редактировать", "Удалить"]);
  await expect(action(outgoing)).toHaveAttribute("aria-expanded", "false");
  await openActions(outgoing);
  await menu.getByRole("menuitem", { name: "Редактировать" }).click();
  await expect(outgoing.getByRole("textbox", { name: "Текст сообщения" })).toBeVisible();
  await expect(action(outgoing)).toHaveCount(0);
  await outgoing.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(action(outgoing)).toBeVisible();
});

test("74 conversation mute persists, expires and reports failed changes", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  let mutedUntil: string | null = null;
  let fail = false;
  const conversation = { id: "mute-thread", other: posts[0]!.author, lastMessage: null, lastMessageAt: createdAt, unread: 2, seenByOther: true };
  const other = { ...conversation, id: "other-thread", other: { ...conversation.other, id: "someone", username: "someone" }, mutedUntil: null };
  await page.route("**/api/messages", route => route.fulfill({ json: [{ ...conversation, mutedUntil }, other] }));
  await page.route("**/api/messages/mute-thread", route => route.fulfill({ json: { conversation: { ...conversation, mutedUntil }, items: [], nextCursor: null } }));
  await page.route("**/api/messages/mute-thread/read", route => route.fulfill({ status: 204 }));
  await page.route("**/api/messages/mute-thread/mute", route => {
    if (fail) return route.fulfill({ status: 500, json: { error: "Could not save" } });
    mutedUntil = route.request().postDataJSON().mutedUntil;
    return route.fulfill({ status: 204 });
  });
  await page.addInitScript(() => localStorage.setItem("bubble_mute_mute-thread", "9999-12-31T23:59:59.000Z"));
  await page.goto(`${origin}/messages/mute-thread`);
  const settings = page.getByTitle("Настройки уведомлений");
  const enable = page.getByRole("button", { name: "Включить уведомления" });
  await settings.click();
  await expect(enable).toHaveCount(0);
  const start = Date.now();
  await page.getByRole("button", { name: "Выключить на 1 день" }).click();
  await expect.poll(() => mutedUntil !== null).toBe(true);
  expect(Math.abs(Date.parse(mutedUntil!) - start - 86400000)).toBeLessThan(10000);
  await page.reload();
  await settings.click();
  await expect(enable).toBeVisible();
  await enable.click();
  await expect.poll(() => mutedUntil).toBe(null);
  await settings.click();
  await expect(enable).toHaveCount(0);
  fail = true;
  await page.getByRole("button", { name: "Выключить на 1 час" }).click();
  await expect(page.locator(".error[role=alert]")).toBeVisible();
  expect(mutedUntil).toBe(null);

  mutedUntil = new Date(Date.now() + 5000).toISOString();
  await page.goto(`${origin}/messages`);
  const list = page.getByRole("region", { name: "Переписки", exact: true });
  const muteIcon = list.getByRole("link", { name: /author/ }).locator('[aria-label="Уведомления выключены"]');
  await expect(muteIcon).toBeVisible();
  await expect(list.getByRole("link", { name: /someone/ }).locator('[aria-label="Уведомления выключены"]')).toHaveCount(0);
  await expect(muteIcon).toHaveCount(0, { timeout: 10000 });
});

for (const platform of ["desktop", "Android", "iPhone", "iPadOS"] as const) {
  test(`edit and submit posts, comments and messages with the ${platform} keyboard`, async ({ page }) => {
    const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
    if (platform !== "desktop") {
      await page.addInitScript((platform) => {
        if (platform === "Android") {
          Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Linux; Android 15) Mobile" });
        } else if (platform === "iPhone") {
          Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile" });
        } else {
          Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" });
          Object.defineProperty(navigator, "platform", { value: "MacIntel" });
          Object.defineProperty(navigator, "maxTouchPoints", { value: 5 });
        }
      }, platform);
    }
    await installFixtures(page, origin);
    const published: string[] = [];
    await page.route(/\/api\/posts(?:\?.*)?$/, (route) => {
      if (route.request().method() === "GET") return route.fallback();
      const { content } = route.request().postDataJSON();
      published.push(content);
      return route.fulfill({ status: 201, json: { ...posts[0], content } });
    });
    const comments: CommentDTO[] = [];
    const commentWrites: string[] = [];
    await page.route("**/api/posts/fixture-0/comments", (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: comments });
      const { content, parentId }: CreateCommentInput = route.request().postDataJSON();
      commentWrites.push(content);
      const comment: CommentDTO = {
        id: `comment-${comments.length}`, postId: "fixture-0", author: viewer, createdAt,
        content, parentId: parentId ?? null, likeCount: 0, likedByMe: false, replyCount: 0,
      };
      comments.push(comment);
      return route.fulfill({ status: 201, json: comment });
    });
    const sent: string[] = [];
    const conversation = { id: "thread", other: posts[0]!.author, lastMessage: null, lastMessageAt: createdAt, unread: 0, seenByOther: true };
    await page.route("**/api/messages", (route) => route.fulfill({ json: [conversation] }));
    await page.route("**/api/messages/thread", (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: { conversation, items: [], nextCursor: null } });
      const { text, clientMessageId } = route.request().postDataJSON();
      sent.push(text);
      return route.fulfill({ status: 201, json: { id: "message", conversationId: "thread", senderId: viewer.id, text, clientMessageId, createdAt } });
    });

    async function checkDraft(field: Locator, submit: Locator, writes: string[], prefix = "") {
      const previousWrites = writes.length;
      await field.click();
      await expect(field).toBeFocused();
      if (prefix) await moveCaretToEnd(field);
      await field.pressSequentially("first line");
      const firstLine = `${prefix}first line`;
      await expect(field).toHaveValue(firstLine);
      await field.press(platform === "desktop" ? "Shift+Enter" : "Enter");
      await expect(field).toHaveValue(`${firstLine}\n`);
      await field.pressSequentially("second line");
      const multiline = `${firstLine}\nsecond line`;
      await expect(field).toHaveValue(multiline);
      expect(writes).toHaveLength(previousWrites);
      if (platform === "desktop") await field.press("Enter");
      else await submit.click();
      await expect(field).toHaveValue("");
      expect(writes.slice(previousWrites)).toEqual([multiline]);
    }

    await page.goto(origin);
    const card = page.locator(".feed-post").first();
    await expect(card).toBeVisible();
    await checkDraft(page.getByRole("textbox", { name: "Написать запись" }), page.getByRole("button", { name: "Опубликовать" }), published);
    await card.getByRole("button", { name: "0 комментариев" }).click();
    const comment = card.getByRole("textbox", { name: "Написать комментарий" });
    const sendComment = card.getByRole("button", { name: "Отправить", exact: true });
    await expect(comment).toHaveAttribute("enterkeyhint", platform === "desktop" ? "send" : "enter");
    await checkDraft(comment, sendComment, commentWrites);
    await card.getByRole("button", { name: "Ответить", exact: true }).click();
    const replyField = card.getByRole("textbox", { name: /^Написать (ответ|комментарий)$/ });
    await expect(replyField).toHaveAccessibleName("Написать ответ");
    await checkDraft(replyField, sendComment, commentWrites, `${viewer.username}, `);
    await expect(replyField).toHaveAccessibleName("Написать комментарий");
    expect(comments[1]?.parentId).toBe(comments[0]?.id);
    await page.goto(`${origin}/messages/thread`);
    await checkDraft(page.getByRole("textbox", { name: "Сообщение" }), page.getByRole("button", { name: "Отправить", exact: true }), sent);
  });
}

test("publish a multiline comment and retry a pasted photo in a multiline reply", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const comments: CommentDTO[] = [];
  const published: CreateCommentInput[] = [];
  await page.route("**/api/posts/fixture-0/comments", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: comments });
    const input: CreateCommentInput = route.request().postDataJSON();
    published.push(input);
    const comment: CommentDTO = {
      id: `comment-${comments.length}`, postId: "fixture-0", author: viewer, createdAt,
      content: input.content, imageUrls: input.imageUrls, parentId: input.parentId ?? null,
      likeCount: 0, likedByMe: false, replyCount: 0,
    };
    comments.push(comment);
    return route.fulfill({ status: 201, json: comment });
  });
  const photo = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  const url = `/uploads/${"a".repeat(32)}.gif`;
  let attempts = 0;
  await page.route(url => url.pathname === "/api/uploads", (route) => ++attempts === 1
    ? route.fulfill({ status: 503, json: { error: "Service unavailable" } })
    : route.fulfill({ status: 201, json: { url } }));
  await page.route(`**${url}*`, (route) => route.fulfill({ contentType: "image/gif", body: Buffer.from(photo, "base64") }));

  await page.goto(origin);
  const card = page.locator(".feed-post").first();
  await card.getByRole("button", { name: "0 комментариев" }).click();
  const draft = card.getByRole("textbox", { name: "Написать комментарий" });
  await draft.fill("Комментарий");
  await moveCaretToEnd(draft);
  await draft.press("Shift+Enter");
  await draft.pressSequentially("second line");
  await expect(draft).toHaveValue("Комментарий\nsecond line");
  expect(published).toHaveLength(0);
  await draft.press("Enter");
  const comment = card.locator(".inline-comment p");
  await expect(comment).toHaveJSProperty("textContent", "Комментарий\nsecond line");
  await expect(comment).toHaveCSS("white-space", "pre-wrap");

  await page.goto(`${origin}/posts/fixture-0`);
  await page.getByRole("button", { name: "Ответить", exact: true }).click();
  const reply = page.getByRole("textbox", { name: "Написать ответ" });
  await expect(reply).toBeFocused();
  await reply.fill("Ответ");
  await moveCaretToEnd(reply);
  await reply.press("Shift+Enter");
  await reply.pressSequentially("with photo");
  await reply.evaluate((field, photo) => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(photo), (character) => character.charCodeAt(0));
    data.items.add(new File([bytes], "photo.gif", { type: "image/gif" }));
    const paste = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    // Firefox creates an empty DataTransfer for script-created clipboard events.
    Object.defineProperty(paste, "clipboardData", { value: data });
    field.dispatchEvent(paste);
  }, photo);
  const preview = page.getByRole("img", { name: "Предпросмотр вложения" });
  await expect(preview).toBeVisible();
  await expect(preview).toHaveJSProperty("naturalWidth", 1);
  await expect(page.getByRole("alert")).toContainText("Не удалось выполнить запрос (код 503).");
  const send = page.getByRole("button", { name: "Отправить", exact: true });
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(send).toBeEnabled();
  await expect(reply).toHaveValue("Ответ\nwith photo");
  await send.click();

  const replyRow = page.locator(".inline-comment--reply");
  await expect(replyRow.locator("p").first()).toHaveJSProperty("textContent", "Ответ\nwith photo");
  await expect(replyRow.getByRole("img", { name: /Изображение комментария/ })).toBeVisible();
  await expect(preview).toHaveCount(0);
  expect(attempts).toBe(2);
  expect(published).toEqual([
    expect.objectContaining({ content: "Комментарий\nsecond line" }),
    expect.objectContaining({ content: "Ответ\nwith photo", parentId: comments[0]!.id, imageUrls: [url] }),
  ]);
});

test("comment attachment menu follows the configured theme on the feed and post page", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, appearance: { primaryColor: "#e19a63" } },
  } }));
  for (const path of ["/", "/posts/fixture-0"]) {
    await page.goto(origin + path);
    if (path === "/") await page.locator(".feed-post").first().getByRole("button", { name: "0 комментариев" }).click();
    if (page.viewportSize()!.width <= 400) {
      const card = page.locator('[data-post-id="fixture-0"]');
      const comments = page.getByRole("region", { name: "Комментарии" });
      await expect(card).toHaveCSS("padding-top", "8px");
      await expect(comments).toHaveCSS("border-top-width", "1px");
      const field = comments.getByRole("textbox", { name: "Написать комментарий" });
      const send = comments.getByRole("button", { name: "Отправить", exact: true });
      await expect(send).toHaveCSS("height", "44px");
      await expect(field).toHaveCSS("min-height", "44px");
      const [input, button] = await Promise.all([field.boundingBox(), send.boundingBox()]);
      expect(button!.x).toBeGreaterThanOrEqual(input!.x + input!.width);
    }
    const toggle = page.getByRole("button", { name: "Вложения", exact: true });
    await toggle.click();
    const menu = page.locator(".comment-attachment-menu");
    const photo = menu.getByRole("button", { name: "Фото" });
    await expect(photo).toBeVisible();
    await expect(menu.getByRole("button", { name: "Музыка" })).toBeVisible();
    expect(await menu.evaluate(el => getComputedStyle(el).getPropertyValue("--aero-chosen-primary").trim())).toBe("#e19a63");
    const themedBackground = await menu.evaluate(el => getComputedStyle(el).backgroundImage);
    await page.locator(".aero-home").evaluate(el => el.style.setProperty("--aero-chosen-primary", "#349af4"));
    await expect(menu).not.toHaveCSS("background-image", themedBackground);
    const [anchor, popup] = await Promise.all([toggle.boundingBox(), menu.boundingBox()]);
    expect(Math.abs(anchor!.y - (popup!.y + popup!.height) - 4)).toBeLessThan(2);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
});

test("music picker scrollbar and active track follow the configured theme", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await installMusicFixture(page, origin);
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, appearance: { primaryColor: "#bc76a4" } },
  } }));
  const tracks = posts.map(post => post.musicAttachments[0]!);
  await page.route(url => url.pathname === "/api/music/picker", route => route.fulfill({
    json: { tracks, nextCursor: null },
  }));
  await page.goto(origin);
  await page.getByRole("textbox", { name: "Написать запись" }).click();
  await page.getByRole("button", { name: "Прикрепить музыку", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Выбрать музыку" });
  const scroller = picker.getByLabel("Список музыки");
  await expect(scroller).toBeVisible();
  await picker.getByRole("button", { name: "Воспроизвести Тестовый трек", exact: true }).first().click();
  const playing = picker.locator(".music-page__track--playing");
  await expect(playing.getByRole("button", { name: "Пауза Тестовый трек" })).toBeVisible();

  const scrollbarColors = (element: Element) => CSS.supports("selector(::-webkit-scrollbar)")
    ? [getComputedStyle(element, "::-webkit-scrollbar-track").backgroundColor,
       getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundImage]
    : [getComputedStyle(element).scrollbarColor];
  const scrollbarBefore = await scroller.evaluate(scrollbarColors);
  expect(scrollbarBefore).not.toContain("auto");
  const rowBefore = await playing.evaluate(element => getComputedStyle(element).backgroundImage);
  await page.locator(".aero-home").evaluate(element => element.style.setProperty("--aero-chosen-primary", "#349af4"));
  const scrollbarAfter = await scroller.evaluate(scrollbarColors);
  scrollbarBefore.forEach((color, index) => expect(scrollbarAfter[index]).not.toBe(color));
  await expect(playing).not.toHaveCSS("background-image", rowBefore);
});

test("294 frequent emoji keep their positions for repeated taps until reopening", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.goto(origin);
  const input = page.getByRole("textbox", { name: "Написать запись" });
  await expect(input).toBeVisible();
  await page.evaluate(() => localStorage.setItem("bubble.emoji-usage.viewer", JSON.stringify({ "😀": 3, "🫧": 2 })));
  const toggle = page.locator(".composer .emoji-input-button");
  const panel = page.getByRole("region", { name: "Панель эмодзи" });
  const frequent = panel.locator(".chat-emoji__results section:first-child button");
  await toggle.click();
  await expect(frequent).toHaveText(["😀", "🫧"]);
  const target = frequent.nth(1);
  const box = await target.boundingBox();
  for (let count = 1; count <= 3; count++) {
    await target.click();
    await expect(input).toHaveValue("🫧".repeat(count));
    await expect(frequent).toHaveText(["😀", "🫧"]);
    expect(await target.boundingBox()).toEqual(box);
  }
  await panel.locator(".chat-emoji__results section:nth-child(2) button").nth(1).click();
  await expect(frequent).toHaveText(["😀", "🫧"]);
  await panel.getByRole("button", { name: "Закрыть эмодзи" }).click();
  await toggle.click();
  await expect(frequent).toHaveText(["🫧", "😀", "😃"]);
});

test("294 repeated taps in chat stay on the same emoji across a line wrap", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const other = { ...posts[0]!.author, displayName: "Автор 👩🏽‍🚀" };
  const conversation = { id: "thread", other, lastMessage: null, lastMessageAt: createdAt, unread: 0 };
  await page.route("**/api/messages", route => route.fulfill({ json: [conversation] }));
  await page.route(/\/api\/messages\/thread(?:\?.*)?$/, route => route.fulfill({ json: {
    conversation, items: [], nextCursor: null,
  } }));
  const touch = page.viewportSize()!.width < 600;
  if (touch) await page.setViewportSize({ width: 324, height: 601 });
  await page.goto(origin + "/messages/thread");
  const input = page.locator(".chat-form textarea");
  await expect(input).toBeVisible();
  await page.evaluate(() => localStorage.setItem("bubble.emoji-usage.viewer", JSON.stringify({ "❤️": 3 })));
  const toggle = page.locator(".chat-emoji-toggle");
  await toggle.click();
  const panel = page.locator(".chat-emoji");
  const heart = panel.locator(".chat-emoji__results section:first-child button").first();
  await expect(heart).toHaveText("❤️");
  const bounds = (await heart.boundingBox())!;
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
  const height = (await input.boundingBox())!.height;
  const count = touch ? 10 : await input.evaluate(field =>
    Math.ceil(field.clientWidth / parseFloat(getComputedStyle(field).fontSize)) + 2);
  // Locator clicks would follow the moving button and hide the regression.
  for (let i = 0; i < count; i++) {
    if (touch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  }
  await expect(input).toHaveValue("❤️".repeat(count));
  expect(await heart.boundingBox()).toEqual(bounds);
  expect(await input.evaluate(field => field.scrollHeight > field.clientHeight)).toBe(true);
  await panel.getByRole("button", { name: "Закрыть эмодзи" }).click();
  if (await page.evaluate(() => CSS.supports("field-sizing", "content"))) {
    await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(height);
  }
  await input.fill("");
  await expect.poll(async () => (await input.boundingBox())!.height).toBeCloseTo(height, 0);
});

test("294 attaching a comment photo preserves the draft and position on a stale paginated feed", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  let reads = 0;
  await page.route("**/api/posts?*", route => {
    reads++;
    const next = new URL(route.request().url()).searchParams.has("cursor");
    const items = posts.slice(next ? 12 : 0, next ? 24 : 12).map(post => ({
      ...post, content: "Запись " + post.id, musicAttachments: [],
    }));
    return route.fulfill({ json: { items, nextCursor: next ? null : "more" } });
  });
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  const url = `/uploads/${"b".repeat(32)}.gif`;
  const upload = Promise.withResolvers<void>();
  await page.route(url => url.pathname === "/api/uploads", async route => {
    await upload.promise;
    await route.fulfill({ status: 201, json: { url } });
  });
  await page.route(`**${url}*`, route => route.fulfill({ contentType: "image/gif", body: gif }));
  const comments: CommentDTO[] = [];
  await page.route("**/api/posts/fixture-15/comments", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: comments });
    const input: CreateCommentInput = route.request().postDataJSON();
    const comment = { id: "new", postId: "fixture-15", author: viewer, createdAt, content: input.content,
      imageUrls: input.imageUrls, parentId: null, likeCount: 0, likedByMe: false, replyCount: 0 };
    comments.push(comment);
    return route.fulfill({ status: 201, json: { ...comment, postCommentCount: 1 } });
  });
  const connected = () => page.waitForEvent("websocket", socket => socket.url().includes("transport=websocket"))
    .then(socket => socket.waitForEvent("framereceived", frame => String(frame.payload).startsWith("40{")));
  await Promise.all([connected(), page.goto(origin)]);
  await expect(page.locator(".feed-post").first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => reads).toBe(2);
  const card = page.locator('[data-post-id="fixture-15"]');
  await card.scrollIntoViewIfNeeded();
  await card.getByRole("button", { name: "0 комментариев" }).click();
  const draft = card.locator(".comment-input-field textarea");
  await draft.fill("Фото 🫧");
  await card.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.waitForTimeout(300);
  const y = async () => (await card.boundingBox())!.y;
  const before = await y();
  await card.locator(".comment-attachment-toggle").click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator(".comment-attachment-menu").getByRole("button", { name: "Фото" }).click();
  const file = await chooser;
  // Exceed both the 30s feed freshness window and the 45s socket heartbeat.
  // Wait for the resync during upload, even on a very fast machine.
  const reconnected = connected();
  await page.clock.setFixedTime(new Date(Date.now() + 60_000));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  try {
    await file.setFiles({ name: "test.gif", mimeType: "image/gif", buffer: gif });
    await expect(card.locator(".image-preview")).toBeVisible();
    await reconnected;
    await expect(draft).toHaveValue("Фото 🫧");
    expect(Math.abs(await y() - before)).toBeLessThan(2);
    expect(reads).toBe(2);
  } finally { upload.resolve(); }
  const submit = card.getByRole("button", { name: "Отправить", exact: true });
  await expect(submit).toBeEnabled();
  await expect(draft).toHaveValue("Фото 🫧");
  expect(Math.abs(await y() - before)).toBeLessThan(2);
  await submit.click();
  await expect(card.locator(".inline-comment p")).toHaveText("Фото 🫧");
  await expect(card.getByRole("button", { name: "1 комментарий" })).toBeVisible();
  expect(comments[0]?.imageUrls).toEqual([url]);
  await expect.poll(async () => Math.abs(await y() - before)).toBeLessThan(2);
  expect(reads).toBe(2);
});


test("294 emoji order, native text editing and shared rendering across surfaces", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const sample = "123 #* 👩🏽‍🚀❤️🇷🇺1️⃣🙂‍↔️👨‍👩‍👧‍👦🫨";
  const author = { ...posts[0]!.author, displayName: "Автор 👩🏽‍🚀" };
  const post = { ...posts[0]!, author, content: sample, commentCount: 1 };
  await page.route("**/api/users/author", route => route.fulfill({ json: { ...author, createdAt, bio: "" } }));
  await page.route("**/api/users/author/posts*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  const lastMessage = { text: sample, senderId: post.author.id, createdAt };
  const conversation = { id: "thread", other: post.author, lastMessage, lastMessageAt: createdAt, unread: 0 };
  await page.route(/\/api\/posts(?:\?.*)?$/, route => route.fulfill({ json: { items: [post], nextCursor: null } }));
  await page.route("**/api/posts/fixture-0/comments", route => route.fulfill({ json: [{
    id: "comment", postId: post.id, author, createdAt, content: sample, likeCount: 0, likedByMe: false,
  }] }));
  await page.route("**/api/messages", route => route.fulfill({ json: [conversation] }));
  await page.route(/\/api\/messages\/thread(?:\?.*)?$/, route => route.fulfill({ json: {
    conversation, items: [{ id: "message", conversationId: "thread", ...lastMessage }], nextCursor: null,
  } }));
  await page.route("**/api/notifications?**", route => route.fulfill({ json: {
    items: [{ id: "like", type: "like", actor: { ...post.author, displayName: "Автор 🫨" }, createdAt, read: true, postId: post.id }],
    nextCursor: null,
  } }));
  await page.goto(origin);
  const entry = page.getByRole("textbox", { name: "Написать запись" });
  await entry.fill("до после");
  await entry.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(2, 3));
  await page.getByRole("button", { name: "Выбрать эмодзи" }).first().click();
  const panel = page.getByRole("region", { name: "Панель эмодзи" });
  const buttons = panel.locator(".chat-emoji__grid button");
  await expect(buttons).toHaveCount(1932);
  await expect(panel.locator("h3")).toHaveText([
    "Часто используемые", "Люди", "Природа", "Еда и напитки", "Виды деятельности",
    "Путешествия", "Объекты", "Символы", "Флаги",
  ]);
  const values = await buttons.allTextContents();
  expect(new Set(values).size).toBe(values.length);
  expect(values.slice(0, 9).join("")).toBe("😀😃😄😁😆🥹😅😂🤣");
  expect(await panel.locator(".chat-emoji__grid").evaluateAll(grids =>
    grids.map(grid => grid.firstElementChild?.textContent))).toEqual(["😀", "🐶", "🍏", "⚽", "🚗", "⌚", "🩷", "🏳️"]);
  const font = await buttons.first().evaluate(button => getComputedStyle(button).fontFamily);
  expect(font).toMatch(/^"?Bubble Emoji/);
  const checkFont = async (target: Locator) => {
    await expect(target).toHaveCSS("font-family", font);
    await expect(target).not.toHaveCSS("color", "rgba(0, 0, 0, 0)");
  };
  await checkFont(entry);
  // A fallback font can display tofu or break a sequence into separate glyphs
  // even when getComputedStyle lists the correct family.
  const failed = await buttons.evaluateAll(async nodes => {
    await document.fonts.ready;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 48;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.font = "32px " + getComputedStyle(nodes[0]!).fontFamily;
    return nodes.map(node => node.textContent!).filter(value => {
      if (Math.abs(ctx.measureText(value).width - 32) > 0.1) return true;
      ctx.clearRect(0, 0, 48, 48);
      ctx.fillText(value, 4, 36);
      // A black fallback box has no non-black RGB pixels.
      return !ctx.getImageData(0, 0, 48, 48).data.some((channel, i) => i % 4 !== 3 && channel > 0);
    });
  });
  expect(failed).toEqual([]);
  await panel.getByRole("searchbox").fill("пузыри");
  await buttons.filter({ hasText: "🫧" }).first().click();
  await expect(entry).toHaveValue("до🫧после");
  await panel.getByRole("button", { name: "Закрыть эмодзи" }).click();
  const body = page.locator(".post-body").first();
  await checkFont(body);
  await checkFont(page.locator(".feed-post .user-link").first());
  await expect(body).toHaveText(sample);
  expect(await body.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  })).toBe(sample);
  await page.locator('[data-post-id="fixture-0"]').getByRole("button", { name: /комментар/i }).click();
  await checkFont(page.locator(".inline-comment p").first());
  await checkFont(page.locator(".repost-comment-meta a").first());
  await checkFont(page.locator(".comment-input-field textarea").first());
  await checkFont(page.locator(".comment-input-sizer").first());
  await page.locator(".repost-comment-meta a").first().click();
  const name = page.locator(".profile-name");
  await expect(name).toContainText(author.displayName);
  await expect(name).toHaveCSS("font-family", /^"?Bubble Emoji/);
  // Opening a recipient who already has a thread redirects to that thread.
  await page.route("**/api/users/newcontact", route => route.fulfill({ json: {
    ...author, id: "newcontact", username: "newcontact", createdAt, bio: "",
  } }));
  await page.goto(origin + "/messages?to=newcontact");
  await expect(page.locator(".chat-head > strong")).toContainText(author.displayName);
  await checkFont(page.locator(".chat-head > strong"));
  await checkFont(page.locator(".chat-messages > .muted.center"));
  await page.goto(origin + "/messages");
  await checkFont(page.locator(".convo-main strong").first());
  await checkFont(page.locator(".convo-last").first());
  await expect(page.locator(".convo-last").first()).toHaveText(sample);
  await page.goto(origin + "/messages/thread");
  await checkFont(page.locator(".chat-head .person-text strong"));
  await checkFont(page.locator(".bubble").first());
  await expect(page.locator(".bubble").first()).toContainText(sample);
  const message = page.locator(".chat-form textarea");
  await message.fill(sample);
  await checkFont(message);
  await expect(message).toHaveValue(sample);
  await page.goto(origin + "/notifications");
  await checkFont(page.locator(".notification-actor").first());
  await expect(page.locator(".notification-actor").first()).toContainText("Автор 🫨");
});


test("emoji picker loading uses its final layout until the font is ready", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const allowModule = Promise.withResolvers<void>();
  const allowFont = Promise.withResolvers<void>();
  const fontRequested = Promise.withResolvers<void>();
  await page.route(/\/assets\/EmojiPicker-[^/]+\.js$/, async route => { await allowModule.promise; await route.continue(); });
  await page.route(/\/assets\/twemoji-[^/]+\.woff2$/, async route => { fontRequested.resolve(); await allowFont.promise; await route.continue(); });
  await page.goto(origin);
  const entry = page.getByRole("textbox", { name: "Написать запись" });
  await entry.fill("Текст");
  await page.getByRole("button", { name: "Выбрать эмодзи" }).click();
  const panel = page.getByRole("region", { name: "Панель эмодзи" });
  try {
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("aria-busy", "true");
    await expect(panel.locator(".chat-emoji__loading-cell")).toHaveCount(120);
    const loadingBounds = await panel.boundingBox();
    allowModule.resolve();
    await fontRequested.promise;
    await expect(panel).toHaveAttribute("aria-busy", "true");
    expect(await panel.boundingBox()).toEqual(loadingBounds);
    await expect(panel.getByRole("button", { name: "Закрыть эмодзи" })).toBeVisible();
    allowFont.resolve();
    await expect(panel.getByRole("searchbox", { name: "Поиск эмодзи" })).toBeVisible();
    await expect(panel).not.toHaveAttribute("aria-busy", "true");
    expect(await panel.boundingBox()).toEqual(loadingBounds);
    await panel.locator(".chat-emoji__grid button").first().click();
    await expect(entry).toHaveValue("Текст😀");
  } finally { allowModule.resolve(); allowFont.resolve(); }
});

test("profile distinguishes personal blocks from site bans by role and icon", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  let role: AccountUser["role"] = "user";
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: { accessToken: "fixture", user: { ...viewer, role } } }));
  await page.route("**/api/users/author", route => route.fulfill({ json: { ...posts[0]!.author, role: "user", bio: "", createdAt, followedByMe: false, followsMe: false, blockedByMe: false, banned: false } }));
  await page.route("**/api/users/author/posts*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.goto(origin + "/u/author");
  const block = page.getByRole("button", { name: "Заблокировать пользователя", exact: true });
  await expect(block).toBeVisible();
  await expect(page.getByRole("button", { name: "Забанить пользователя" })).toHaveCount(0);
  role = "admin";
  await page.reload();
  const personal = page.getByRole("button", { name: "Заблокировать для себя" });
  const ban = page.getByRole("button", { name: "Забанить пользователя" });
  await expect(personal).toBeVisible();
  await expect(ban).toBeVisible();
  expect(await personal.locator("svg path").getAttribute("d")).not.toBe(await ban.locator("svg path").getAttribute("d"));
  role = "moderator";
  await page.reload();
  await expect(personal).toBeVisible();
  await expect(ban).toHaveCount(0);
});

test("grow post and comment drafts and restore their initial height", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.goto(origin);
  const card = page.locator(".feed-post").first();
  await expect(card).toBeVisible();
  const post = page.getByRole("textbox", { name: "Написать запись" });
  const height = async (field: Locator) => (await field.boundingBox())!.height;
  const postHeight = await height(post);
  const text = Array.from({ length: 8 }, (_, index) => `Line ${index + 1}`).join("\n");
  await post.click();
  await post.fill(text);
  await expect.poll(() => height(post)).toBeGreaterThan(postHeight);
  await post.fill(Array.from({ length: 60 }, (_, index) => `Строка ${index}`).join("\n"));
  await expect.poll(() => post.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await expect(post).toHaveCSS("scrollbar-width", "none");
  await post.press("Control+Home");
  await post.hover();
  await page.mouse.wheel(0, 100);
  await expect.poll(() => post.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const frame = page.locator(".composer .image-drop-field");
  const frameStyle = await frame.evaluate(el => {
    const style = getComputedStyle(el, "::after");
    return [style.position, style.inset, style.borderRightWidth, style.borderRightColor, style.pointerEvents];
  });
  expect(frameStyle.slice(0, 3)).toEqual(["absolute", "0px", "1px"]);
  expect(frameStyle[3]).not.toBe("rgba(0, 0, 0, 0)");
  expect(frameStyle[4]).toBe("none");
  const wheelScroll = await post.evaluate(el => el.scrollTop);
  await post.press("Control+End");
  await expect.poll(() => post.evaluate(el => el.scrollTop)).toBeGreaterThan(wheelScroll);
  await expect.poll(() => post.evaluate(el => (el as HTMLTextAreaElement).selectionEnd === (el as HTMLTextAreaElement).value.length)).toBe(true);
  await expect.poll(() => frame.evaluate(el => getComputedStyle(el, "::after").borderRightColor)).toBe(frameStyle[3]);
  await post.fill("\n".repeat(60));
  await expect.poll(() => post.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  const frameBounds = await frame.boundingBox();
  await post.press("Control+Home");
  await post.hover();
  await page.mouse.wheel(0, 100);
  await expect.poll(() => post.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await frame.boundingBox()).toEqual(frameBounds);
  await expect.poll(() => frame.evaluate(el => getComputedStyle(el, "::after").borderRightColor)).toBe(frameStyle[3]);
  await post.fill("");
  await expect.poll(() => height(post)).toBe(postHeight);

  await card.getByRole("button", { name: "0 комментариев" }).click();
  const comment = card.getByRole("textbox", { name: "Написать комментарий" });
  const send = card.getByRole("button", { name: "Отправить", exact: true });
  await expect(send).toHaveCSS("height", "44px");
  const commentHeight = await height(send);
  await expect.poll(() => height(comment)).toBe(commentHeight);
  await expect(comment).toHaveCSS("resize", "none");
  await expect(send.locator("svg path")).toHaveAttribute("d", "M2.01 21 23 12 2.01 3 2 10l15 2-15 2z");
  await comment.click();
  await comment.pressSequentially("Line 1");
  await comment.press("Shift+Enter");
  await expect.poll(() => height(comment)).toBeGreaterThan(commentHeight);
  await comment.fill(text.repeat(5));
  await expect.poll(() => comment.evaluate((field) => field.scrollHeight > field.clientHeight)).toBe(true);
  await comment.fill("");
  await expect.poll(() => height(comment)).toBe(commentHeight);
  await expect(send).toBeDisabled();
});

test("keep long group names within search results, group headers and reposts", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  const name = "Ш".repeat(48);
  const group = { id: "long-group", slug: "long-group", name, createdAt, description: "",
    memberCount: 1, joinedByMe: true, myRole: "owner", permissions: DEFAULT_COMMUNITY_PERMISSIONS,
    actions: { publish: true, editAppearance: true, manageMembers: true } };
  const post: PostDTO = { ...posts[0]!, community: group, musicAttachments: [], repost: {
    kind: "post", postId: "original", community: group, author: posts[0]!.author,
    content: "Исходная запись", imageUrls: [], musicAttachments: [], createdAt,
  } };
  const pageOfPosts = { items: [post], nextCursor: null };
  await installFixtures(page, origin);
  await page.route(/\/api\/communities(\?.*)?$/, (route) => route.fulfill({ json: [group] }));
  await page.route("**/api/communities/long-group", (route) => route.fulfill({ json: group }));
  await page.route("**/api/communities/long-group/team", (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/communities/long-group/posts", (route) => route.fulfill({ json: pageOfPosts }));
  await page.route(/\/api\/posts(\?.*)?$/, (route) => route.fulfill({ json: pageOfPosts }));
  await page.route("**/api/posts/fixture-0", (route) => route.fulfill({ json: post }));
  const conversation = { id: "thread", other: { ...post.author, bio: "" }, lastMessage: null, lastMessageAt: createdAt, unread: 0, seenByOther: true };
  await page.route("**/api/messages", (route) => route.fulfill({ json: [conversation] }));
  await page.route("**/api/messages/thread", (route) => route.fulfill({ json: {
    conversation, nextCursor: null, items: [{ id: "message", conversationId: "thread", senderId: post.author.id,
      text: "", repost: post.repost, createdAt }],
  } }));

  async function expectNameToFit(container: Locator) {
    const title = container.getByText(name, { exact: true });
    await expect(title).toBeVisible();
    expect(await title.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const bounds = element.closest(".community-result, .community-head, .community-management__summary, .post-meta, .repost-card__header, button, article")!.getBoundingClientRect();
      return Array.from(range.getClientRects()).every((line) => line.left >= bounds.left - 1 && line.right <= bounds.right + 1);
    })).toBe(true);
  }

  await page.goto(`${origin}/communities`);
  await page.getByRole("tab", { name: "Все группы" }).click();
  await page.getByRole("searchbox", { name: "Найти группу" }).fill(name.slice(0, 10));
  await expectNameToFit(page.locator(".community-result"));

  await page.locator(".community-result").click();
  await expectNameToFit(page.locator(".community-head"));
  const actionButtons = page.locator(".community-head__actions button");
  await expect(actionButtons).toHaveCount(3);
  expect((await actionButtons.nth(0).boundingBox())?.y).toBe((await actionButtons.nth(1).boundingBox())?.y);
  await page.getByRole("button", { name: "Управление группой", exact: true }).click();
  await expectNameToFit(page.locator(".community-management__summary"));

  await page.goto(origin);
  await expectNameToFit(page.locator(".feed-post .post-meta"));
  await page.goto(`${origin}/posts/fixture-0`);
  await expectNameToFit(page.locator(".post-meta"));
  await expectNameToFit(page.locator(".repost-card__header"));
  await page.getByRole("button", { name: /^Поделиться записью/ }).click();
  await page.getByRole("radio", { name: "Группа", exact: true }).check();
  const groupPicker = page.getByRole("button", { name: "Группа", exact: true });
  await groupPicker.click();
  const option = page.getByRole("option", { name, exact: true });
  await expectNameToFit(option);
  await option.click();
  await expectNameToFit(page.locator(".repost-select__control"));

  await page.goto(`${origin}/messages/thread`);
  await expectNameToFit(page.locator(".chat .repost-card__header"));

  await page.route("**/api/auth/refresh", (route) => route.fulfill({ status: 401, json: { error: "No session" } }));
  await page.route("**/api/public/posts/fixture-0", (route) => route.fulfill({ json: { ...post, repost: undefined } }));
  await page.goto(`${origin}/posts/fixture-0`);
  await expectNameToFit(page.locator("article.post"));
});

test("refresh the registration captcha after rejection and keep the form fields", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ status: 401, json: { error: "No session" } }));
  let issued = 0;
  await page.route("**/api/auth/register/captcha", (route) => {
    const id = (++issued).toString(16).padStart(48, "0");
    const image = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="64"/>').toString("base64");
    return route.fulfill({ json: { required: true, id, image } });
  });
  await page.route("**/api/auth/register", async (route) => {
    expect(route.request().postDataJSON().captcha).toEqual({ id: "2".padStart(48, "0"), answer: "123456" });
    await route.fulfill({ status: 400, json: { error: "Invalid or expired captcha" } });
  });
  await page.goto(`${origin}/register`);
  const account = page.getByLabel("ID профиля");
  const email = page.getByLabel("Электронная почта");
  const password = page.getByLabel("Пароль", { exact: true });
  const code = page.getByLabel("Код с картинки");
  await expect(page.getByRole("img", { name: "Картинка с проверочным кодом" })).toBeVisible();
  await account.fill("bubble_tester");
  await email.fill("bubble_tester@example.invalid");
  await password.fill("fixture-password");
  await code.fill("555555");
  await page.getByRole("button", { name: "Обновить картинку" }).click();
  await expect(code).toHaveValue("");
  await code.fill("123456");
  await page.getByRole("button", { name: "Создать аккаунт", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Код неверный или устарел" })).toBeVisible();
  await expect(code).toHaveValue("");
  await expect(account).toHaveValue("bubble_tester");
  await expect(email).toHaveValue("bubble_tester@example.invalid");
  await expect(password).toHaveValue("fixture-password");
  expect(issued).toBe(3);
});

test("show confirmation instructions after registration from the guest tab", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ status: 401, json: { error: "No session" } }));
  await page.route("**/api/auth/register/captcha", (route) => route.fulfill({ json: {
    required: true, id: "a".repeat(48), image: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
  } }));
  await page.route("**/api/auth/register", (route) => route.fulfill({ status: 201, json: { verificationRequired: true } }));
  await page.goto(`${origin}/login`);
  await page.getByRole("tab", { name: "Регистрация" }).click();
  await page.getByLabel("ID профиля").fill("bubble_tester");
  await page.getByLabel("Электронная почта").fill("test@example.invalid");
  await page.getByLabel("Пароль", { exact: true }).fill("fixture-password");
  await page.getByLabel("Код с картинки").fill("123456");
  const picture = page.getByRole("img", { name: "Картинка с проверочным кодом" });
  const button = page.getByRole("button", { name: "Обновить картинку" });
  const pictureBox = await picture.boundingBox();
  const buttonBox = await button.boundingBox();
  expect(buttonBox!.x).toBeGreaterThanOrEqual(pictureBox!.x + pictureBox!.width);
  await page.getByRole("button", { name: "Создать аккаунт", exact: true }).click();
  await expect(page.getByText("Проверьте почту")).toBeVisible();
  await expect(page.getByText("test@example.invalid")).toBeVisible();
  await expect(page.getByText(/перейдите по ссылке/)).toBeVisible();
  await expect(page.getByText("test@example.invalid")).toHaveCSS("display", "inline");
  await expect(page.getByRole("link", { name: "Перейти ко входу" })).toHaveCount(0);
});

test("keep the publication draft and display Retry-After on a 429", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/posts", (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 429, headers: { "Retry-After": "90042" }, json: { error: "Too many requests, slow down." } })
    : route.fallback());
  await page.goto(origin);
  const draft = page.getByRole("textbox", { name: "Написать запись" });
  await draft.fill("Черновик публикации");
  await page.getByRole("button", { name: "Опубликовать", exact: true }).click();
  await expect(page.getByText("Слишком много запросов. Повторите через 25 ч 42 с.")).toBeVisible();
  await expect(draft).toHaveValue("Черновик публикации");
});

test("save an account rule in hours and switch registration captcha independently", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ json: { accessToken: "fixture", user: { ...viewer, role: "admin" } } }));
  const settings: RateLimitSettingsDTO = {
    enabled: false,
    captchaEnabled: false,
    rules: Object.fromEntries(Object.entries(rateLimitDefaults).map(([name, rule]) => [name, { ...rule, enabled: true }])) as RateLimitSettingsDTO["rules"],
  };
  await page.route("**/api/admin/rate-limits", (route) => route.fulfill({ json: settings }));
  await page.route("**/api/admin/rate-limits/post-create", (route) => {
    const rule = route.request().postDataJSON();
    expect(rule).toEqual({ enabled: false, limit: 7, windowSeconds: 7200 });
    settings.rules["post-create"] = rule;
    return route.fulfill({ json: rule });
  });
  await page.route("**/api/admin/rate-limits/captcha", (route) => {
    expect(route.request().postDataJSON()).toEqual({ enabled: true });
    settings.captchaEnabled = true;
    return route.fulfill({ json: { captchaEnabled: true } });
  });
  await page.goto(`${origin}/moderation`);
  await page.getByRole("button", { name: "Лимиты", exact: true }).click();
  await page.getByLabel("Использовать это правило").uncheck();
  await page.getByLabel("Действий за период").fill("7");
  await page.getByLabel("Единица периода").selectOption("hours");
  await page.getByLabel("Период", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Сохранить правило" }).click();
  await expect(page.getByText("Правило сохранено.")).toBeVisible();
  await page.getByRole("button", { name: "Включить капчу" }).click();
  await expect(page.getByText("Капча включена.")).toBeVisible();
  await expect(page.getByText("Общие лимиты API выключены.")).toBeVisible();
});

test("scroll the feed, open comments and follow a post link", async ({ page }, info) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const runtimeErrors: string[] = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  await page.route("**/api/posts/fixture-0/comments", route => route.fulfill({ json: [{
    id: "reply", postId: "fixture-0", author: viewer, createdAt, content: "Мой ответ", likeCount: 0, likedByMe: false,
  }] }));
  await page.route("**/api/posts/fixture-1/comments", route => route.fulfill({ json: [] }));
  let presenceRequests = 0;
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/profile-presence") presenceRequests++;
  });
  const started = performance.now();
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  const cards = page.locator("article.feed-post");
  await expect(page.locator(".feed-window")).toHaveAttribute("data-feed-count", String(posts.length));
  const first = cards.and(page.locator('[data-post-id="fixture-0"]'));
  await expect(first).toBeVisible();
  await expect(cards.locator(".online-status")).toHaveCount(0);
  const feedReadyMs = Math.round(performance.now() - started);

  const scroll = await page.evaluate(async () => {
    const intervals: number[] = [];
    const start = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
    let previous = start;
    const initialY = window.scrollY;
    await new Promise<void>((resolve) => {
      function frame(now: number) {
        intervals.push(now - previous);
        previous = now;
        window.scrollTo(0, initialY + Math.min(now - start, 1500) * 2);
        if (now - start < 1500) requestAnimationFrame(frame);
        else resolve();
      }
      requestAnimationFrame(frame);
    });
    intervals.sort((a, b) => a - b);
    return {
      distancePx: window.scrollY - initialY,
      frameCallbacks: intervals.length,
      p95FrameIntervalMs: intervals[Math.ceil(intervals.length * 0.95) - 1],
      worstFrameIntervalMs: intervals.at(-1),
    };
  });
  expect(scroll.distancePx).toBeGreaterThan(1000);
  if (info.project.name.startsWith("firefox")) {
    const chrome = page.locator(".aero-window-chrome");
    await expect(chrome).toHaveCSS("position", "sticky");
    expect(await chrome.evaluate((node) => {
      const bottom = node.getBoundingClientRect().bottom;
      const left = node.getBoundingClientRect().left;
      return node.contains(document.elementFromPoint(left + 2, bottom - 2));
    })).toBe(true);
    await expect(page.locator(".aero-window > .shell")).toHaveCSS("clip-path", "none");
  }
  await page.evaluate(() => window.scrollTo(0, 0));

  const commentsStarted = performance.now();
  await first.getByRole("button", { name: "0 комментариев" }).click();
  await expect(first.getByText("Мой ответ")).toBeVisible();
  await expect(first.locator(".inline-comment .online-status")).toHaveCount(0);
  const commentsReadyMs = Math.round(performance.now() - commentsStarted);

  const emptyCard = cards.and(page.locator('[data-post-id="fixture-1"]'));
  await emptyCard.getByRole("button", { name: "0 комментариев" }).click();
  await expect(emptyCard.locator(".inline-comments textarea")).toBeVisible();
  const empty = emptyCard.getByText("Комментариев пока нет.");
  if (info.project.use.hasTouch) {
    // The compact layout hides the empty-state line above the input.
    await expect(empty).toBeAttached();
    await expect(empty).toBeHidden();
  } else await expect(empty).toBeVisible();

  expect(presenceRequests).toBe(0);
  const postStarted = performance.now();
  await first.getByRole("link", { name: /^Открыть публикацию/ }).click();
  await expect(page).toHaveURL(`${origin}/posts/fixture-0`);
  await expect(page.getByRole("link", { name: /Вернуться к ленте/ })).toBeVisible();
  await expect(page.getByText(/^Тестовая запись 0/)).toBeVisible();
  await expect(page.locator(".inline-comment .online-status")).toHaveAttribute("data-online", "true");
  const indicator = page.locator("article.post-head .profile-avatar-link").getByRole("img", { name: "Онлайн" });
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveCSS("position", "absolute");
  expect(await indicator.evaluate((dot) => {
    const parent = dot.parentElement!.getBoundingClientRect();
    const child = dot.getBoundingClientRect();
    return child.x > parent.x + parent.width / 2 && child.y > parent.y + parent.height / 2;
  })).toBe(true);
  await info.attach("feed-timings", {
    body: JSON.stringify({
      feedReadyMs,
      scroll,
      commentsReadyMs,
      postReadyMs: Math.round(performance.now() - postStarted),
    }),
    contentType: "application/json",
  });
  expect(runtimeErrors).toEqual([]);
});

test("scroll deep in the feed without restyling the entire desktop shell", async ({ page }, info) => {
  test.skip(info.project.use.hasTouch);
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.addInitScript(() => {
    const metrics = { textMeasurements: 0 };
    Object.assign(window, { deepFeedMetrics: metrics });
    // PostText checks overflow in a ResizeObserver, after layout.
    const height = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")!;
    Object.defineProperty(Element.prototype, "scrollHeight", {
      ...height,
      get(this: Element) {
        if (this.classList.contains("post-body")) metrics.textMeasurements++;
        return height.get!.call(this);
      },
    });
  });
  const longFeed = Array.from({ length: 240 }, (_, index) => ({
    ...posts[index % posts.length]!,
    id: `long-fixture-${index}`,
    author: {
      ...posts[0]!.author,
      avatarUrl: index % 2 ? "/bubble-logo.png" : null,
      avatarFrame: { effect: "pulse", color: "#1177cc", intensity: 3 },
    },
    content: index === 239 ? "Строка записи\n".repeat(15) + "Конец длинной записи" : `Тестовая запись ${index}`,
    musicAttachments: [],
  }));
  await page.route("**/api/posts?*", route => route.fulfill({
    json: { items: longFeed, nextCursor: null },
  }));
  await page.goto(origin);
  await expect(page.locator(".feed-window")).toHaveAttribute("data-feed-count", String(longFeed.length));
  await expect.poll(() => page.locator("article.feed-post").count()).toBeLessThan(30);
  const probe = await page.evaluate(async () => {
    const metrics = (window as Window & { deepFeedMetrics: { textMeasurements: number } }).deepFeedMetrics;
    const initialMeasurements = metrics.textMeasurements;
    const shell = document.querySelector<HTMLElement>(".aero-window > .shell")!;
    const tabs = document.querySelector<HTMLElement>(".feed-tabs")!;
    const chrome = document.querySelector<HTMLElement>(".aero-window-chrome")!;
    let writes = 0;
    const observer = new MutationObserver(records => { writes += records.length; });
    observer.observe(shell, { attributes: true, attributeFilter: ["style"] });
    const samples = [];
    try {
      for (const fraction of [0.1, 0.75]) {
        window.scrollTo(0, document.documentElement.scrollHeight * fraction);
        const initialY = window.scrollY;
        const intervals: number[] = [];
        await new Promise<void>(resolve => {
          let start = 0;
          let previous = 0;
          function step(now: number) {
            if (previous) intervals.push(now - previous);
            previous = now;
            start ||= now;
            window.scrollTo(0, initialY + (now - start) * 2);
            if (now - start < 1000) requestAnimationFrame(step);
            else resolve();
          }
          requestAnimationFrame(step);
        });
        intervals.sort((a, b) => a - b);
        samples.push({ y: window.scrollY, frames: intervals.length, p95: intervals[Math.ceil(intervals.length * 0.95) - 1] });
      }
      return {
        writes,
        samples,
        initialMeasurements,
        textMeasurements: metrics.textMeasurements,
        stuck: tabs.dataset.stuck,
        aligned: Math.abs(tabs.getBoundingClientRect().top - chrome.getBoundingClientRect().bottom) < 2,
      };
    } finally {
      observer.disconnect();
    }
  });
  await info.attach("deep-feed-timings", { body: JSON.stringify(probe), contentType: "application/json" });
  expect(probe.samples[1]!.y).toBeGreaterThan(probe.samples[0]!.y);
  expect(probe.samples[1]!.frames).toBeGreaterThan(20);
  expect(probe.writes).toBe(0);
  expect(probe.textMeasurements).toBeLessThan(longFeed.length / 2);
  expect(probe.textMeasurements).toBeGreaterThan(0);
  expect(probe.stuck).toBe("true");
  expect(probe.aligned).toBe(true);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = page.locator('[data-post-id="long-fixture-239"]');
  await last.scrollIntoViewIfNeeded();
  // Drive the real pointer in both directions. The hover surface must fade while
  // the label, icon and hit target stay fully opaque.
  const hoverSamples = [];
  for (const control of [page.locator(".left-nav .side-link:not(.active)").first(),
    last.locator(".post-like"), last.locator(".post-actions button").nth(1),
    page.getByRole("button", { name: "Уведомления", exact: true }), page.locator(".header .nav-profile"),
    page.locator(".aero-window-chrome .aero-window-close"),
    page.getByRole("button", { name: "Выйти", exact: true }).first()]) {
    await page.mouse.move(0, 0);
    for (const entering of [true, false]) {
      await control.evaluate((el, enter) => {
        el.removeAttribute("data-hover-sample");
        el.addEventListener(enter ? "pointerenter" : "pointerleave", () => {
          const values: number[] = [];
          const times: number[] = [];
          function sample(t: number) {
            times.push(t);
            values.push(Number(getComputedStyle(el, "::before").opacity));
            if (t - times[0]! < 240) requestAnimationFrame(sample);
            else el.setAttribute("data-hover-sample", JSON.stringify({ values, times }));
          }
          requestAnimationFrame(sample);
        }, { once: true });
      }, entering);
      if (entering) await control.hover();
      else await page.mouse.move(0, 0);
      await expect(control).toHaveAttribute("data-hover-sample", /values/);
      const sample = JSON.parse((await control.getAttribute("data-hover-sample"))!);
      hoverSamples.push(sample);
      expect(sample.values.some((v: number) => v > 0 && v < 1)).toBe(true);
      expect(sample.values.at(-1)).toBe(entering ? 1 : 0);
      await expect(control).toHaveCSS("opacity", "1");
    }
  }
  await info.attach("deep-hover", { body: JSON.stringify(hoverSamples), contentType: "application/json" });
  await expect(last.locator(".avatar-presence")).toHaveAttribute("data-pulse-halo", "true");
  await expect(page.locator("article.feed-post").first().locator(".avatar-presence")).not.toHaveAttribute("data-pulse-halo", "true");
  expect(await page.locator(".feed-post [data-pulse-halo]").count()).toBeLessThan(20);
  const halo = last.locator(".avatar-pulse");
  expect(await halo.evaluate(el => getComputedStyle(el, "::before").animationName)).toBe("avatar-glow-pulse");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => document.fonts.ready);
  await expect(last).toBeInViewport();
  await expect.poll(() => halo.evaluate(el => getComputedStyle(el, "::before").animationName)).toBe("none");
  expect(await last.locator(".post-like").evaluate(el => getComputedStyle(el, "::before").transitionDuration)).toBe("0s");
  await last.getByRole("button", { name: "Читать далее…" }).click();
  await expect(last.getByText("Конец длинной записи", { exact: false })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator("article.feed-post").first().locator(".avatar-presence")).toHaveAttribute("data-pulse-halo", "true");
  await expect(page.getByRole("tablist", { name: "Лента" })).not.toHaveAttribute("data-stuck", "true");
});

test("type a comment at both ends of a long desktop feed", async ({ page }, info) => {
  test.skip(info.project.use.hasTouch);
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const items = Array.from({ length: 240 }, (_, i) => ({ ...posts[0], id: `typing-${i}`, musicAttachments: [] }));
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items, nextCursor: null } }));
  await page.route("**/api/posts/typing-*/comments*", route => route.fulfill({ json: [] }));
  await page.goto(origin);
  for (const index of [0, 239]) {
    if (index) await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const card = page.locator(`[data-post-id="typing-${index}"]`);
    await card.getByRole("button", { name: "0 комментариев" }).click();
    const field = card.getByRole("textbox", { name: "Написать комментарий" });
    await field.click();
    const measurements = await field.evaluateHandle(el => {
      const frames: number[] = [];
      let writes = 0;
      const observer = new MutationObserver(records => { writes += records.length; });
      observer.observe(el, { attributes: true, attributeFilter: ["style"] });
      el.addEventListener("keydown", event => {
        const start = event.timeStamp;
        requestAnimationFrame(() => frames.push(performance.now() - start));
      });
      return () => { observer.disconnect(); return { frames, writes }; };
    });
    const text = "Typing a comment with a real keyboard";
    await field.pressSequentially(text);
    await expect(field).toHaveValue(text);
    await field.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    const sample = await measurements.evaluate(read => read());
    await info.attach(`typing-${index}`, { body: JSON.stringify(sample), contentType: "application/json" });
    expect(sample.writes).toBe(0);
    expect(sample.frames).toHaveLength(text.length);
    await measurements.dispose();
  }
});

test("windowed feed keeps an unmeasured legacy photo stable and anchors a stopped reader", async ({ page }, info) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const photo = "/anchor-test/portrait.svg";
  const release = Promise.withResolvers<void>();
  const items = Array.from({ length: 60 }, (_, index) => ({
    ...posts[0]!, id: `anchor-${index}`, content: `Запись ${index}`, musicAttachments: [],
    imageUrls: index === 8 ? [photo] : [],
  }));
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items, nextCursor: null } }));
  await page.route("**/anchor-test/portrait.svg", async route => {
    await release.promise;
    await route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="700"><rect width="100%" height="100%" fill="teal"/></svg>' });
  });
  await page.goto(origin);
  const row = page.locator('[data-feed-row="anchor-9"]');
  await expect(page.locator(".feed-window")).toBeAttached();
  await page.evaluate(() => window.scrollTo(0, 1300));
  await expect(row).toBeAttached();
  await row.evaluate(element => window.scrollBy(0, element.getBoundingClientRect().top + 8));
  const portrait = page.locator(`[src$="${photo}"]`);
  await expect(portrait).toBeAttached();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const samples = row.evaluate(element => new Promise<{ y: number; height: number; scroll: number }[]>(resolve => {
    const data: { y: number; height: number; scroll: number }[] = [];
    function sample() {
      data.push({ y: element.getBoundingClientRect().top, height: element.previousElementSibling!.getBoundingClientRect().height, scroll: window.scrollY });
      if (data.length < 45) requestAnimationFrame(sample);
      else resolve(data);
    }
    requestAnimationFrame(sample);
  }));
  await page.waitForTimeout(100);
  release.resolve();
  await expect(portrait).toHaveJSProperty("complete", true);
  const frames = await samples;
  await info.attach("stationary-anchor", { body: JSON.stringify({ anchor: "anchor-9", frames }), contentType: "application/json" });
  expect(Math.max(...frames.map(frame => frame.height)) - Math.min(...frames.map(frame => frame.height))).toBeLessThan(0.5);
  expect(Math.max(...frames.map(frame => Math.abs(frame.y - frames[0]!.y)))).toBeLessThanOrEqual(2);
  const legacy = page.locator('[data-feed-row="anchor-8"]');
  const gallery = legacy.locator(".image-gallery");
  const reserved = (await gallery.boundingBox())!.height;
  const y = (await row.boundingBox())!.y;
  await legacy.locator(".post").evaluate(element => { (element as HTMLElement).style.paddingBottom = "152px"; });
  await expect.poll(async () => (await legacy.boundingBox())!.height).toBeGreaterThan(frames[0]!.height + 100);
  expect(Math.abs((await row.boundingBox())!.y - y)).toBeLessThanOrEqual(2);
  const following = page.locator('[data-feed-row="anchor-10"]');
  await row.evaluate(element => {
    const tabs = document.querySelector(".feed-tabs")!.getBoundingClientRect();
    window.scrollBy(0, element.getBoundingClientRect().top - tabs.bottom + 55);
  });
  await expect(following).toBeAttached();
  const beforeReverse = (await following.boundingBox())!.y;
  const rowBefore = (await row.boundingBox())!.height;
  await row.evaluate(element => {
    window.scrollBy(0, -12);
    element.querySelector<HTMLElement>(".post")!.style.paddingBottom = "92px";
  });
  await expect.poll(async () => (await row.boundingBox())!.height - rowBefore).toBeGreaterThan(60);
  expect(Math.abs((await following.boundingBox())!.y - beforeReverse - 12)).toBeLessThanOrEqual(2);
  const position = await page.evaluate(() => window.scrollY);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(legacy).toHaveCount(0);
  await page.evaluate(y => window.scrollTo(0, y), position);
  await expect.poll(async () => (await gallery.boundingBox())?.height ?? 0).toBeCloseTo(reserved, 0);
});

test("windowed feed reserves photo dimensions and keeps media behind sticky controls", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const photo = `/uploads/${"a".repeat(32)}-p0-300-700.png`;
  const oldPhoto = `/uploads/${"b".repeat(32)}.png`;
  const release = Promise.withResolvers<void>();
  const items = Array.from({ length: 60 }, (_, index) => ({
    ...posts[0]!, id: `reserved-${index}`, content: `Запись ${index}`, musicAttachments: [],
    imageUrls: index === 0 ? [photo] : index === 4 ? [oldPhoto] : [],
    imageDimensions: index === 4 ? { [oldPhoto]: { width: 300, height: 700 } } : undefined,
  }));
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items, nextCursor: null } }));
  await page.route(url => url.pathname === photo || url.pathname === oldPhoto, async route => {
    await release.promise;
    await route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="700"><rect width="100%" height="100%" fill="teal"/></svg>' });
  });
  await page.goto(origin);
  const row = page.locator('[data-feed-row="reserved-0"]');
  const gallery = row.locator(".image-gallery");
  await expect(gallery).toBeVisible();
  await expect.poll(async () => (await gallery.boundingBox())!.height).toBeCloseTo(540, 0);
  await gallery.evaluate(element => window.scrollBy(0, element.getBoundingClientRect().top + 20));
  const picture = gallery.locator("img");
  await expect(picture).toBeAttached();
  const before = (await row.boundingBox())!.height;
  release.resolve();
  await expect(picture).toHaveJSProperty("naturalHeight", 700);
  await expect(row.locator(".gallery-image--waiting")).toHaveCount(0);
  expect((await row.boundingBox())!.height).toBeCloseTo(before, 0);
  await expect.poll(() => gallery.evaluate(element => {
    const tabs = document.querySelector(".feed-tabs")!.getBoundingClientRect();
    const { left, width, top, bottom } = element.getBoundingClientRect();
    const y = (tabs.top + tabs.bottom) / 2;
    return top < y && y < bottom && Boolean(document.elementFromPoint(left + width / 2, y)?.closest(".feed-tabs"));
  })).toBe(true);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(row).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(async () => (await gallery.boundingBox())!.height).toBeCloseTo(540, 0);
  expect((await row.boundingBox())!.height).toBeCloseTo(before, 0);
  const later = page.locator('[data-feed-row="reserved-4"] .image-gallery');
  await page.evaluate(() => window.scrollTo(0, 750));
  await expect.poll(async () => (await later.boundingBox())?.height ?? 0).toBeCloseTo(540, 0);
  if (page.viewportSize()!.width <= 1100) {
    await expect(later).toBeAttached();
    await later.evaluate(element => {
      const dock = document.querySelector(".bottom-nav")!.getBoundingClientRect();
      const { top, height } = element.getBoundingClientRect();
      window.scrollBy(0, top + height / 2 - dock.top);
    });
    await expect.poll(() => later.evaluate(element => {
      const dock = document.querySelector(".bottom-nav")!.getBoundingClientRect();
      const { left, width, top, bottom } = element.getBoundingClientRect();
      const y = (dock.top + dock.bottom) / 2;
      return top < y && y < bottom && Boolean(document.elementFromPoint(left + width / 2, y)?.closest(".bottom-nav"));
    })).toBe(true);
  }
});

test("windowed feed keeps the anchor during continuous scroll and reversal", async ({ page, context, browserName }, info) => {
  test.skip(browserName !== "chromium", "CDP scroll gestures");
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const items = Array.from({ length: 60 }, (_, index) => {
    const height = [120, 330, 700][index % 3];
    const image = index % 2 ? `/uploads/${index.toString(16).padStart(32, "0")}-p0-300-${height}.png` : `/anchor-test/${index}-${height}.svg`;
    return { ...posts[0]!, id: `continuous-${index}`, content: `Запись ${index}`, musicAttachments: [], imageUrls: [image] };
  });
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items, nextCursor: null } }));
  await page.route(/\/(?:anchor-test|uploads)\//, async route => {
    // Let cold images finish at different points in an active gesture.
    const height = Number(/-(\d+)\./.exec(new URL(route.request().url()).pathname)?.[1]);
    await new Promise(resolve => setTimeout(resolve, height));
    await route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>` });
  });
  await page.goto(origin);
  await expect(page.locator(".feed-window")).toBeAttached();
  await page.evaluate(() => window.scrollTo(0, 1000));
  const viewport = page.viewportSize()!;
  const cdp = await context.newCDPSession(page);
  await page.evaluate(() => {
    const scrollTo = Element.prototype.scrollTo;
    const samples: { anchor?: string; scroll: number; correction: number; residual: number; mounted: number }[] = [];
    let anchor: HTMLElement | null = null;
    let previousY = 0;
    let previousScroll = window.scrollY;
    let correction = 0;
    let frame = 0;
    Element.prototype.scrollTo = function (...args: [ScrollToOptions]) {
      const before = window.scrollY;
      scrollTo.apply(this, args);
      if (this === document.scrollingElement) correction += window.scrollY - before;
    };
    const observe = () => {
      const scroll = window.scrollY;
      const residual = anchor?.isConnected ? anchor.getBoundingClientRect().top - previousY + (scroll - previousScroll) - correction : 0;
      const rows = [...document.querySelectorAll<HTMLElement>(".feed-window-row")];
      samples.push({ anchor: anchor?.dataset.feedRow, scroll, correction, residual, mounted: rows.length });
      anchor = rows.find(row => {
        const { top, bottom } = row.getBoundingClientRect();
        return top <= 0 && bottom > 0;
      }) ?? null;
      previousY = anchor?.getBoundingClientRect().top ?? 0;
      previousScroll = scroll;
      correction = 0;
      frame = requestAnimationFrame(observe);
    };
    frame = requestAnimationFrame(observe);
    Object.assign(window, { stopFeedProbe: () => {
      cancelAnimationFrame(frame);
      Element.prototype.scrollTo = scrollTo;
      return samples;
    } });
  });
  for (const [distance, speed] of [[-850, 500], [850, 500], [-500, 240], [500, 240]]) {
    await cdp.send("Input.synthesizeScrollGesture", { x: viewport.width / 2, y: viewport.height / 2, yDistance: distance, speed, gestureSourceType: "mouse", preventFling: true });
    await page.waitForTimeout(100);
  }
  const samples = await page.evaluate(() => (window as unknown as { stopFeedProbe: () => { anchor?: string; scroll: number; correction: number; residual: number; mounted: number }[] }).stopFeedProbe());
  await info.attach("continuous-anchors", { body: JSON.stringify(samples), contentType: "application/json" });
  expect(samples.filter(sample => sample.anchor).length).toBeGreaterThan(30);
  expect(Math.max(...samples.map(sample => sample.scroll)) - Math.min(...samples.map(sample => sample.scroll))).toBeGreaterThan(400);
  expect(Math.max(...samples.map(sample => Math.abs(sample.residual)))).toBeLessThanOrEqual(2);
});

test("windowed feed keeps focus, drafts, slides and history across deep scroll", async ({ page }, info) => {
  test.setTimeout(70_000);
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.addInitScript(() => {
    const Original = window.ResizeObserver;
    const metrics = { targets: 0 };
    Object.assign(window, { feedObserverMetrics: metrics });
    window.ResizeObserver = class extends Original {
      private tracked = new Set<Element>();
      observe(target: Element, options?: ResizeObserverOptions) {
        if (target.matches(".feed-window, .feed-window-row__content") && !this.tracked.has(target)) {
          this.tracked.add(target);
          metrics.targets++;
        }
        super.observe(target, options);
      }
      unobserve(target: Element) {
        if (this.tracked.delete(target)) metrics.targets--;
        super.unobserve(target);
      }
      disconnect() {
        metrics.targets -= this.tracked.size;
        this.tracked.clear();
        super.disconnect();
      }
    };
  });
  const pictures = Array.from({ length: 5 }, (_, index) => `/window-photos/${index}.svg`);
  const items = Array.from({ length: 240 }, (_, index) => ({
    ...posts[0]!, id: `window-${index}`, musicAttachments: [],
    content: index === 0 ? "Длинный текст\n".repeat(17) + "Последняя строка" : `Запись ${index}`,
    imageUrls: index === 0 ? pictures : [],
  }));
  let commentsReads = 0;
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items, nextCursor: null } }));
  await page.route("**/api/posts/window-0/comments*", route => {
    commentsReads++;
    return route.fulfill({ json: [] });
  });
  await page.route("**/api/posts/window-239", route => route.fulfill({ json: items[239] }));
  await page.route("**/api/users/author", route => route.fulfill({ json: { ...posts[0]!.author, createdAt, bio: "" } }));
  await page.route("**/api/users/author/posts*", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/window-photos/*.svg", route => {
    const portrait = route.request().url().endsWith("/1.svg");
    return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="${portrait ? 350 : 180}"><rect width="100%" height="100%" fill="teal"/></svg>` });
  });
  await page.goto(origin);
  const first = page.locator('[data-post-id="window-0"]');
  const tail = page.locator('[data-post-id="window-239"]');
  const cards = page.locator(".feed-window article.feed-post");
  const end = () => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const top = () => page.evaluate(() => window.scrollTo(0, 0));
  await first.getByRole("button", { name: "Читать далее…" }).click();
  const gallery = first.locator(".image-gallery--carousel");
  await gallery.getByRole("button", { name: "Следующее фото" }).click();
  await expect(gallery.locator(".image-gallery__count")).toHaveText("2 / 5");
  await first.getByRole("button", { name: "0 комментариев" }).click();
  const field = first.getByRole("textbox", { name: "Написать комментарий" });
  await field.fill("Черновик переживает прокрутку");
  await expect(field).toBeFocused();
  await end();
  await expect(tail).toBeAttached();
  await info.attach("tail-geometry-before", { body: JSON.stringify(await tail.evaluate(row => ({
    top: row.getBoundingClientRect().top, bottom: row.getBoundingClientRect().bottom,
    viewport: window.innerHeight, offset: window.scrollY, scrollHeight: document.documentElement.scrollHeight,
  }))), contentType: "application/json" });
  await expect(tail).toBeInViewport();
  await expect(field).toBeFocused();
  await expect.poll(() => cards.count()).toBeLessThan(32);
  await field.blur();
  await expect(first).toHaveCount(0);
  await top();
  await expect(first.getByText("Последняя строка", { exact: false })).toBeVisible();
  await expect(gallery.locator(".image-gallery__count")).toHaveText("2 / 5");
  await expect(field).toHaveValue("Черновик переживает прокрутку");
  expect(commentsReads).toBe(1);

  await end();
  await tail.scrollIntoViewIfNeeded();
  const position = () => tail.evaluate(row => row.getBoundingClientRect().top);
  const before = await position();
  await tail.getByRole("link", { name: /^Открыть публикацию/ }).click();
  await expect(page).toHaveURL(/\/posts\/window-239$/);
  await expect.poll(() => page.evaluate(() =>
    (window as Window & { feedObserverMetrics: { targets: number } }).feedObserverMetrics.targets,
  )).toBe(0);
  await page.getByRole("link", { name: /Вернуться к ленте/ }).click();
  await expect(page).toHaveURL(origin + "/");
  await expect.poll(async () => (await tail.count()) ? Math.abs(await position() - before) : 1000).toBeLessThan(28);
  const beforeProfile = await position();
  await tail.getByRole("link", { name: /^Открыть профиль/ }).click();
  await expect(page).toHaveURL(/\/u\/author$/);
  await page.goBack();
  await expect.poll(async () => (await tail.count()) ? Math.abs(await position() - beforeProfile) : 1000).toBeLessThan(28);
  await info.attach("windowed-feed-mounted", { body: String(await cards.count()), contentType: "text/plain" });
});

test("windowed feed opens text and comments below the reader", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const items = Array.from({ length: 240 }, (_, index) => ({
    ...posts[0]!, id: `disclosure-${index}`, musicAttachments: [],
    content: "Строка длинной записи.\n".repeat(26),
  }));
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items, nextCursor: null } }));
  const pending = new Map<string, () => void>();
  await page.route("**/api/posts/disclosure-*/comments*", async route => {
    const id = new URL(route.request().url()).pathname.split("/")[3]!;
    await new Promise<void>(resolve => pending.set(id, resolve));
    const comments = Array.from({ length: 5 }, (_, index) => ({
      id: `${id}-comment-${index}`, postId: id, author: posts[0]!.author,
      content: `Ответ ${index}`, createdAt, likeCount: 0, likedByMe: false,
    }));
    await route.fulfill({ json: comments });
  });
  await page.goto(origin);
  const feed = page.locator('.feed-window[data-feed-count="240"]');
  await expect(feed).toBeAttached();
  const settle = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  ));
  const y = async (target: Locator) => (await target.boundingBox())!.y;

  for (const tail of [false, true]) {
    await page.evaluate(tail => window.scrollTo(0, document.documentElement.scrollHeight / (tail ? 1 : 2)), tail);
    await settle();
    const id = tail ? "disclosure-239" : await feed.evaluate(list => {
      const tabsBottom = document.querySelector(".feed-tabs")!.getBoundingClientRect().bottom;
      return [...list.querySelectorAll<HTMLElement>("article[data-post-id]")].find(card => {
        const top = card.getBoundingClientRect().top;
        return top >= tabsBottom && top < window.innerHeight;
      })?.dataset.postId;
    });
    expect(id).toBeDefined();
    const card = feed.locator(`[data-post-id="${id}"]`);
    await expect(card).toBeAttached();
    if (!tail) {
      await card.evaluate(element => window.scrollBy(0, element.getBoundingClientRect().top - 50));
      await settle();
    }

    const body = card.locator(".post-body");
    const readMore = card.getByRole("button", { name: "Читать далее…" });
    await readMore.scrollIntoViewIfNeeded();
    await settle();
    const textTop = await y(body);
    const collapsedHeight = (await body.boundingBox())!.height;
    const row = card.locator("xpath=ancestor::div[@data-feed-row]");
    const collapsedRowHeight = (await row.boundingBox())!.height;
    await readMore.click();
    await expect.poll(async () => (await body.boundingBox())!.height).toBeGreaterThan(collapsedHeight + 50);
    await settle();
    expect(Math.abs(await y(body) - textTop)).toBeLessThanOrEqual(2);
    await card.getByRole("button", { name: "Свернуть" }).click();
    await expect.poll(async () => (await row.boundingBox())!.height).toBeCloseTo(collapsedRowHeight, 0);

    const comments = card.getByRole("button", { name: "0 комментариев" });
    await comments.evaluate((element, tail) => {
      if (tail) window.scrollTo(0, document.documentElement.scrollHeight);
      else element.scrollIntoView({ block: "center", behavior: "instant" });
    }, tail);
    await settle();
    const buttonTop = await y(comments);
    await comments.click();
    await expect(card.getByText("Загрузка комментариев…")).toBeAttached();
    await expect.poll(() => pending.has(id!)).toBe(true);
    expect(Math.abs(await y(comments) - buttonTop)).toBeLessThanOrEqual(2);
    pending.get(id!)!();
    await expect(card.getByText("Ответ 4", { exact: true })).toBeVisible();
    await settle();
    expect(Math.abs(await y(comments) - buttonTop)).toBeLessThanOrEqual(2);
    expect(await y(card.getByRole("region", { name: "Комментарии" }))).toBeGreaterThan(buttonTop);
    await comments.click();
    await expect(comments).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => feed.locator("article").count()).toBeLessThan(32);
  }
});

test("post text clamps native lines and retains controls across remount", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const items = Array.from({ length: 60 }, (_, index) => ({
    ...posts[0]!, id: `cut-${index}`, musicAttachments: [],
    content: index === 0
      ? "Первая строка 👩‍💻 https://example.test/visible\n" + "Длинная строка для обрезки\n".repeat(12) + "Последняя строка https://example.test/hidden"
      : index === 1 ? "Короткий текст 👩‍💻" : "Переносы сохранены. ".repeat(20),
  }));
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items, nextCursor: null } }));
  await page.goto(origin);
  const first = page.locator('[data-post-id="cut-0"]');
  const short = page.locator('[data-post-id="cut-1"]');
  const body = first.locator("p.post-body");
  const expand = first.getByRole("button", { name: "Читать далее…" });
  await expect(expand).toBeVisible();
  expect(await expand.evaluate(el => el.previousElementSibling?.matches("p.post-body"))).toBe(true);
  await expect(short.getByRole("button", { name: "Читать далее…" })).toHaveCount(0);
  await expect(body.getByRole("link", { name: "https://example.test/visible" })).toHaveAttribute("tabindex", "0");
  const hidden = body.getByRole("link", { name: "https://example.test/hidden" });
  await expect(hidden).toHaveAttribute("tabindex", "-1");
  const collapsedHeight = (await body.boundingBox())!.height;
  await expand.click();
  const collapse = first.getByRole("button", { name: "Свернуть" });
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await expect(hidden).not.toHaveAttribute("tabindex");
  expect((await body.boundingBox())!.height).toBeGreaterThan(collapsedHeight);
  await collapse.blur();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(first).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(collapse).toBeVisible();
  await collapse.click();
  await expect(expand).toBeVisible();
  await expect.poll(async () => (await body.boundingBox())!.height).toBe(collapsedHeight);
  await expect(body).toContainText("Первая строка 👩‍💻");

  const wrapping = page.locator('[data-post-id="cut-2"]');
  const wrapBody = wrapping.locator("p.post-body");
  const wrapButton = wrapping.getByRole("button", { name: "Читать далее…" });
  await wrapBody.evaluate(el => { el.style.width = "1000px"; });
  await expect(wrapButton).toHaveCount(0);
  await wrapBody.evaluate(el => { el.style.width = "100px"; });
  await expect(wrapButton).toBeVisible();
});
test("windowed feed covers the viewport during a fast touch scroll", async ({ page, context, browserName }, info) => {
  test.skip(browserName !== "chromium" || !info.project.use.hasTouch);
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const items = Array.from({ length: 240 }, (_, index) => ({
    ...posts[0]!, id: `touch-${index}`, musicAttachments: [],
    content: "Тестовая запись для быстрого свайпа. ".repeat(index % 10 + 1),
  }));
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items, nextCursor: null } }));
  await page.goto(origin);
  await expect(page.locator(".feed-window")).toHaveAttribute("data-feed-count", "240");
  await page.evaluate(() => window.scrollTo(0, 800));
  const cdp = await context.newCDPSession(page);
  try {
    const start = await page.evaluate(() => window.scrollY);
    const samples = page.evaluate(async () => {
      const positions: Array<{ y: number; covered: boolean }> = [];
      const start = performance.now();
      while (performance.now() - start < 1100) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const viewportMiddle = innerHeight / 2;
        const rows = [...document.querySelectorAll(".feed-window-row")];
        positions.push({ y: scrollY, covered: rows.some(row => {
          const box = row.getBoundingClientRect();
          return box.top <= viewportMiddle && box.bottom >= viewportMiddle;
        }) });
      }
      return positions;
    });
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: y === undefined ? [] : [{ x: 45, y }] });
    await touch("touchStart", 710);
    for (const y of [660, 600, 520, 430, 330, 230, 125]) await touch("touchMove", y);
    await touch("touchEnd");
    const positions = await samples;
    await info.attach("touch-coverage", { body: JSON.stringify(positions), contentType: "application/json" });
    expect(await page.evaluate(() => scrollY) - start).toBeGreaterThan(500);
    expect(positions.filter((point, index) => !point.covered && index > 0 && !positions[index - 1]!.covered)).toEqual([]);
    const shell = page.locator(".aero-window > .shell");
    await expect(shell).toHaveCSS("clip-path", "none");
    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    await expect(shell).not.toHaveCSS("clip-path", "none");
    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await expect(shell).toHaveCSS("clip-path", "none");
  } finally {
    await cdp.detach();
  }
});

test("windowed feed keeps the global audio player across row eviction", async ({ page, browserName }) => {
  test.skip(browserName === "firefox", "The WAV fixture uses Chromium playback");
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await installMusicFixture(page, origin);
  const items = Array.from({ length: 240 }, (_, index) => ({
    ...posts[0]!, id: `audio-window-${index}`,
    content: `Запись ${index}`, musicAttachments: index === 0 ? posts[0]!.musicAttachments : [],
  }));
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items, nextCursor: null } }));
  await page.goto(origin);
  const source = page.locator('[data-post-id="audio-window-0"]');
  const trigger = source.getByRole("button", { name: /^Воспроизвести Тестовый трек/ });
  await trigger.click();
  const player = page.getByRole("region", { name: "Музыкальный плеер" });
  await expect(player).toBeVisible();
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  await expect(source).toHaveCount(0);
  const expand = player.getByRole("button", { name: "Развернуть плеер" });
  if (await expand.isVisible()) await expand.click();
  await expect(player.getByRole("button", { name: "Пауза", exact: true })).toBeVisible();
  await expect.poll(() => player.getByRole("slider", { name: "Позиция воспроизведения" }).inputValue().then(Number)).toBeGreaterThan(0);
});

test("windowed feed retains an engaged video iframe offscreen", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const items = Array.from({ length: 240 }, (_, index) => ({
    ...posts[0]!, id: `video-window-${index}`, content: index ? `Запись ${index}` : "https://youtu.be/abcdefghijk",
    musicAttachments: [],
  }));
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items, nextCursor: null } }));
  let videos = 0;
  const release = Promise.withResolvers<void>();
  await page.route("https://www.youtube-nocookie.com/embed/**", route => {
    videos++;
    return release.promise.then(() => route.fulfill({ contentType: "text/html", body: '<button type="button">Play fixture</button>' }));
  });
  await page.goto(origin);
  const frame = page.frameLocator('iframe[title="Видео YouTube"]');
  const slot = page.locator('[data-feed-row="video-window-0"] .link-preview--video');
  await expect(slot).toBeVisible();
  const reserved = (await slot.boundingBox())!.height;
  expect(Math.round(reserved * 100) / 100).toBeGreaterThanOrEqual(202);
  release.resolve();
  await frame.getByRole("button", { name: "Play fixture" }).click();
  expect((await slot.boundingBox())!.height).toBeCloseTo(reserved, 1);
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  await page.locator('[data-post-id="video-window-0"] .post-like').focus();
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  await expect(page.locator('[data-post-id="video-window-239"]')).toBeInViewport();
  await expect(frame.getByRole("button", { name: "Play fixture" })).toBeAttached();
  expect(videos).toBe(1);
});

test("windowed feed keeps attachment slots through gallery changes and preview errors", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const pictures = Array.from({ length: 5 }, (_, index) => `/uploads/${String(index + 1).repeat(32)}-p0-300-${index === 0 ? 700 : 120}.png`);
  const items = [
    { ...posts[0]!, id: "carousel-geometry", imageUrls: pictures, content: "https://example.test/article", musicAttachments: [] },
    { ...posts[0]!, id: "video-error", imageUrls: [], content: "https://youtu.be/abcdefghijk", musicAttachments: [] },
  ];
  await page.route("**/api/posts?*", route => route.fulfill({ json: { items, nextCursor: null } }));
  const release = Promise.withResolvers<void>();
  await page.route("**/api/link-preview", async route => {
    await release.promise;
    await route.fulfill({ json: { preview: { title: "Заголовок ".repeat(20), description: "Длинное описание ".repeat(30),
      site: "example.test", image: "/unavailable-preview.png" } } });
  });
  await page.route("**/unavailable-preview.png", route => route.fulfill({ status: 404 }));
  await page.route("**/uploads/*-p0-300-*.png", route => route.fulfill({
    contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"/>',
  }));
  const releaseVideo = Promise.withResolvers<void>();
  await page.route("https://www.youtube-nocookie.com/embed/**", async route => {
    await releaseVideo.promise;
    await route.fulfill({ status: 503, body: "Video unavailable", contentType: "text/html" });
  });
  await page.goto(origin);
  const site = page.locator(".link-preview--site");
  await expect(site).toBeAttached();
  const siteHeight = (await site.boundingBox())!.height;
  release.resolve();
  await expect(site.locator("img")).toBeAttached();
  expect((await site.boundingBox())!.height).toBeCloseTo(siteHeight, 1);
  const gallery = page.locator(".image-gallery--carousel");
  const galleryHeight = (await gallery.boundingBox())!.height;
  await gallery.getByRole("button", { name: "Следующее фото" }).click();
  await expect(gallery.locator(".image-gallery__count")).toHaveText("2 / 5");
  expect((await gallery.boundingBox())!.height).toBeCloseTo(galleryHeight, 1);
  const video = page.locator(".link-preview--video");
  await video.scrollIntoViewIfNeeded();
  const videoHeight = (await video.boundingBox())!.height;
  releaseVideo.resolve();
  await expect(video.frameLocator("iframe").getByText("Video unavailable")).toBeVisible();
  await expect(video.getByRole("link", { name: "Открыть на YouTube" })).toHaveAttribute("href", /youtu\.be/);
  expect((await video.boundingBox())!.height).toBeCloseTo(videoHeight, 1);
});

test("resize a post draft from its bottom corner on a touch device", async ({ page }) => {
  test.skip(page.viewportSize()!.width > 1100, "Touch viewport only");
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.goto(origin);
  const field = page.getByRole("textbox", { name: "Написать запись" });
  const handle = page.getByRole("button", { name: "Изменить высоту поля записи" });
  await expect(page.locator(".feed-post").first()).toBeVisible();
  await expect(handle).toBeVisible();
  await field.click();
  await field.pressSequentially("Post draft");
  await expect(field).toHaveValue("Post draft");
  await handle.focus();
  const start = (await field.boundingBox())!.height;
  await handle.press("ArrowDown");
  await expect.poll(async () => (await field.boundingBox())!.height).toBeCloseTo(start + 20, 1);
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 48, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await field.boundingBox())!.height).toBeCloseTo(start + 68, 1);
  await expect(field).toHaveValue("Post draft");
  await field.fill("Line\n".repeat(12));
  await expect.poll(async () => (await field.boundingBox())!.height).toBeGreaterThan(start + 68);
  await field.fill("");
  await expect.poll(async () => (await field.boundingBox())!.height).toBeCloseTo(start + 68, 1);
});

async function mockNotificationSocket(page: Page) {
  let send: ((event: NotificationNewEvent) => void) | undefined;
  await page.routeWebSocket("**/socket.io/?**", (socket) => {
    socket.onMessage((message) => {
      if (String(message).startsWith("40")) {
        socket.send('40{"sid":"fixture"}');
        send = (event) => socket.send(`42${JSON.stringify(["notification:new", event])}`);
      }
    });
    socket.send('0{"sid":"fixture","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}');
  });
  return async (event: NotificationNewEvent) => {
    await expect.poll(() => Boolean(send)).toBe(true);
    send!(event);
  };
}

test("notification toast and header action reconcile unread rows and badges", async ({ page }) => {
  test.skip(page.viewportSize()!.width <= 767, "Toasts are desktop only");
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/auth/refresh", route => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, appearance: { primaryColor: "#c75d28" } },
  } }));
  const item: NotificationDTO = {
    id: "event", type: "like", actor: posts[0]!.author, postId: "fixture-0", read: false, createdAt,
  };
  const rows = [item, { ...item, id: "another-event", type: "repost" as const }];
  const writes: ReadNotificationsInput[] = [];
  await page.route("**/api/notifications?**", (route) => {
    const type = new URL(route.request().url()).searchParams.get("type");
    return route.fulfill({ json: { items: rows.filter((row) => !type || row.type === type), nextCursor: null } });
  });
  await page.route("**/api/notifications/unread-count", (route) => route.fulfill({ json: { count: rows.filter((row) => !row.read).length } }));
  await page.route("**/api/notifications/read", (route) => {
    const body: ReadNotificationsInput = route.request().postDataJSON();
    writes.push(body);
    for (const row of rows) {
      if (body.all || body.items?.some(({ id, createdAt }) => row.id === id && row.createdAt === createdAt)) row.read = true;
    }
    return route.fulfill({ status: 204 });
  });
  const notify = await mockNotificationSocket(page);
  await page.goto(origin);
  const bell = page.getByRole("button", { name: "Уведомления", exact: true });
  await expect(bell.locator(".badge")).toHaveText("2");
  await expect(page.locator(".feed-post").first()).toBeVisible();
  await notify({ notification: item, sound: false });
  const toast = page.locator(".notification-toast");
  await expect(toast).toHaveCSS("--aero-color-primary", "#c75d28", { timeout: 2500 });
  await toast.click({ timeout: 2500 });
  await expect(page).toHaveURL(/\/posts\/fixture-0$/);
  await expect(bell.locator(".badge")).toHaveText("1");
  expect(writes).toEqual([{ items: [{ id: item.id, createdAt }] }]);
  await bell.click();
  const popup = page.getByRole("region", { name: "Последние уведомления" });
  await expect(popup.locator(".notification.unread")).toHaveCount(1);
  await popup.getByLabel("Категория").selectOption("like");
  await expect(popup.locator(".notification")).toHaveCount(1);
  await expect(popup.locator(".notification.unread")).toHaveCount(0);
  await popup.getByRole("button", { name: "Прочитать все" }).click();
  await expect(bell.locator(".badge")).toHaveCount(0);
  await expect(popup).toBeVisible();
  await popup.getByLabel("Категория").selectOption("");
  await expect(popup.locator(".notification")).toHaveCount(2);
  await expect(popup.locator(".notification.unread")).toHaveCount(0);
  await popup.getByRole("link", { name: "Открыть страницу уведомлений" }).click();
  await expect(page.locator(".notification")).toHaveCount(2);
  await expect(page.locator(".notification.unread")).toHaveCount(0);
  await page.getByRole("button", { name: "Прочитать все" }).click();
  await expect.poll(() => writes).toEqual([{ items: [{ id: item.id, createdAt }] }, { all: true }, { all: true }]);
});

test("notification lists and badge agree after a late response and a new event after reading", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const item: NotificationDTO = {
    id: "first", type: "like", actor: posts[0]!.author, postId: "fixture-0", read: false, createdAt,
  };
  const rows = [item];
  const notify = await mockNotificationSocket(page);
  let listReads = 0;
  let releaseFirstRead!: () => void;
  const firstRead = new Promise<void>((resolve) => { releaseFirstRead = resolve; });
  await page.route("**/api/notifications?**", async (route) => {
    const items = rows.map((row) => ({ ...row }));
    if (++listReads === 1) await firstRead;
    await route.fulfill({ json: { items, nextCursor: null } });
  });
  await page.route("**/api/notifications/unread-count", (route) =>
    route.fulfill({ json: { count: rows.filter((row) => !row.read).length } }));
  await page.route("**/api/notifications/read", (route) => {
    const body: ReadNotificationsInput = route.request().postDataJSON();
    for (const row of rows) {
      if (body.items?.some(({ id, createdAt }) => row.id === id && row.createdAt === createdAt)) row.read = true;
    }
    return route.fulfill({ status: 204 });
  });

  await page.goto(`${origin}/notifications`);
  const bell = page.getByRole("button", { name: "Уведомления", exact: true });
  const badge = bell.locator(".badge");
  const unread = page.locator("main .notification.unread");
  const nav = page.viewportSize()!.width <= 1100 ? page.getByRole("navigation", { name: "Вкладки" }) : page.locator(".left-nav");
  await expect(badge).toHaveText("1");
  await expect.poll(() => listReads).toBe(1);
  const duringFetch = { ...item, id: "during-fetch", createdAt: "2026-11-17T00:00:01Z" };
  rows.unshift(duringFetch);
  try {
    await notify({ notification: duringFetch, sound: false });
    await expect(badge).toHaveText("2");
  } finally {
    releaseFirstRead();
  }
  await expect(unread).toHaveCount(2);

  await nav.getByRole("link", { name: "Лента", exact: true }).click();
  await expect(badge).toHaveCount(0);
  const afterRead = { ...item, id: "after-read", type: "repost" as const, read: false, createdAt: "2026-11-17T00:00:02Z" };
  rows.unshift(afterRead);
  await notify({ notification: afterRead, sound: false });
  await expect(badge).toHaveText("1");
  await nav.getByRole("link", { name: /^Уведомления/ }).click();
  await expect(page.locator("main .notification")).toHaveCount(3);
  await expect(unread).toHaveCount(1);
  await expect(unread).toContainText("поделился вашей записью");
  await bell.click();
  const popupUnread = page.locator(".notification-popup .notification.unread");
  await expect(popupUnread).toHaveCount(1);
  await expect(popupUnread).toContainText("поделился вашей записью");
});

for (const exit of ["notification row", "header notification", "toast", "browser Back"] as const) {
  test(`notification page keeps items unread until leaving via ${exit}`, async ({ page }) => {
    test.skip(exit === "toast" && page.viewportSize()!.width <= 767, "Toasts are desktop only");
    const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
    await installFixtures(page, origin);
    const rows: NotificationDTO[] = ["first", "second", "unloaded"].map((id) => ({
      id, type: "like", actor: posts[0]!.author, postId: "fixture-0", read: false, createdAt,
    }));
    const notify = exit === "toast" ? await mockNotificationSocket(page) : undefined;
    const writes: ReadNotificationsInput[] = [];
    await page.route("**/api/notifications?**", (route) => route.fulfill({ json: { items: rows.slice(0, 2), nextCursor: null } }));
    await page.route("**/api/notifications/unread-count", (route) =>
      route.fulfill({ json: { count: rows.filter((row) => !row.read).length } }));
    await page.route("**/api/notifications/read", (route) => {
      const body: ReadNotificationsInput = route.request().postDataJSON();
      writes.push(body);
      for (const row of rows) {
        if (body.items?.some((item) => item.id === row.id && item.createdAt === row.createdAt)) row.read = true;
      }
      return route.fulfill({ status: 204 });
    });

    await page.goto(origin);
    const bell = page.getByRole("button", { name: "Уведомления", exact: true });
    const popup = page.getByRole("region", { name: "Последние уведомления" });
    await expect(bell.locator(".badge")).toHaveText("3");
    await bell.click();
    await expect(popup.locator(".notification.unread")).toHaveCount(2);
    const mobile = page.viewportSize()!.width <= 1100;
    const nav = mobile ? page.getByRole("navigation", { name: "Вкладки" }) : page.locator(".left-nav");
    if (exit !== "browser Back") {
      await popup.getByRole("link", { name: "Открыть страницу уведомлений" }).click();
    } else {
      await nav.getByRole("link", { name: /^Уведомления/ }).click();
    }
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(popup).toBeHidden();
    await expect(page.locator("main .notification.unread")).toHaveCount(2);
    await bell.click();
    await expect(popup.locator(".notification.unread")).toHaveCount(2);
    await bell.click();
    await expect(popup).toBeHidden();
    await expect(bell.locator(".badge")).toHaveText("3");
    expect(writes).toEqual([]);

    if (exit === "notification row") {
      await page.locator("main .notification-target").first().click();
    } else if (exit === "header notification") {
      await bell.click();
      await popup.locator(".notification-target").first().click();
    } else if (exit === "toast") {
      await notify!({ notification: rows[0], sound: false });
      await page.locator(".notification-toast").click({ timeout: 2500 });
    } else {
      await page.goBack();
      await expect(page).toHaveURL(origin + "/");
      await expect(bell.locator(".badge")).toHaveText("1");
      expect(writes).toEqual([{ items: [{ id: "first", createdAt }, { id: "second", createdAt }] }]);
      return;
    }

    await expect(page).toHaveURL(/\/posts\/fixture-0$/);
    await expect(bell.locator(".badge")).toHaveText("2");
    expect(writes).toEqual([{ items: [{ id: "first", createdAt }] }]);
    await nav.getByRole("link", { name: /^Уведомления/ }).click();
    await expect(page.locator("main .notification.unread")).toHaveCount(1);
    await page.goBack();
    await expect(page).toHaveURL(/\/posts\/fixture-0$/);
    await expect(bell.locator(".badge")).toHaveText("1");
    expect(writes).toEqual([{ items: [{ id: "first", createdAt }] }, { items: [{ id: "second", createdAt }] }]);
  });
}

test("notification navigation resets scroll and preserves comment links and community return", async ({ page }) => {
  const mobile = page.viewportSize()!.width <= 1100;
  if (mobile) {
    // Exercise Bubble's Firefox Android scroll container even in a desktop browser.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Android 15; Mobile; rv:149.0) Gecko/149.0 Firefox/149.0" });
    });
  }
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const items: NotificationDTO[] = Array.from({ length: 30 }, (_, index) => ({
    id: `event-${index}`, type: "repost", actor: posts[0]!.author, postId: "fixture-0", commentId: "comment-19",
    read: true, createdAt,
  }));
  const comments: CommentDTO[] = Array.from({ length: 20 }, (_, index) => ({
    id: `comment-${index}`, postId: "fixture-0", author: viewer, content: `Комментарий ${index}`,
    parentId: null, likeCount: 0, likedByMe: false, replyCount: 0, createdAt,
  }));
  await page.route("**/api/notifications?**", (route) => route.fulfill({ json: { items, nextCursor: null } }));
  await page.route("**/api/users/author", (route) => route.fulfill({ json: { ...viewer, ...posts[0]!.author } }));
  await page.route("**/api/users/author/posts", (route) => route.fulfill({ json: { items: posts, nextCursor: null } }));
  await page.route("**/api/posts/fixture-0/comments?**", (route) => route.fulfill({ json: comments }));
  await page.goto(origin);
  const scroller = page.locator(mobile ? "[data-aero-contained-scroll] > .aero-window" : "html");
  const scrollTop = () => scroller.evaluate((element) => element.scrollTop);
  const scroll = () => scroller.evaluate((element) => element.scrollTo({ top: 600, behavior: "instant" }));
  await expect(page.locator(".feed-post").first()).toBeVisible();
  await scroll();
  await expect.poll(scrollTop).toBeGreaterThan(400);
  const nav = mobile ? page.getByRole("navigation", { name: "Вкладки" }) : page.locator(".left-nav");
  await nav.getByRole("link", { name: "Уведомления", exact: true }).click();
  await expect(page.locator(".notification")).toHaveCount(30);
  await expect.poll(scrollTop).toBe(0);
  await scroll();
  await expect.poll(scrollTop).toBeGreaterThan(400);
  await page.locator(".notification-actor").nth(12).click();
  await expect(page).toHaveURL(/\/u\/author$/);
  await expect(page.locator(".profile")).toBeVisible();
  await expect.poll(scrollTop).toBe(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/notifications$/);
  await page.getByRole("link", { name: /поделился вашим комментарием/ }).nth(12).click();
  await expect(page).toHaveURL(/\?comment=comment-19#comment-comment-19$/);
  await expect(page.locator(".repost-linked-comment")).toBeVisible();
  await expect.poll(scrollTop).toBeGreaterThan(0);

  const group = { id: "group", slug: "group", name: "Тестовое сообщество", createdAt, description: "",
    memberCount: 1, joinedByMe: true, myRole: "owner", permissions: DEFAULT_COMMUNITY_PERMISSIONS,
    actions: { publish: true, editAppearance: true, manageMembers: true } };
  await page.route("**/api/communities/group", (route) => route.fulfill({ json: group }));
  await page.route("**/api/communities/group/team", (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/api/communities/group/posts", (route) => route.fulfill({ json: { items: posts, nextCursor: null } }));
  await page.route("**/api/posts/fixture-4", (route) => route.fulfill({ json: posts[4] }));
  await page.goto(`${origin}/c/group`);
  const card = page.locator('[data-post-id="fixture-4"]');
  const postLink = card.locator(".feed-post-time");
  await postLink.scrollIntoViewIfNeeded();
  await expect.poll(scrollTop).toBeGreaterThan(0);
  const cardTop = () => card.evaluate((element) => Math.round(element.getBoundingClientRect().top));
  const savedTop = await cardTop();
  await postLink.click();
  await expect(page).toHaveURL(/\/posts\/fixture-4$/);
  await page.getByRole("link", { name: /Вернуться в сообщество/ }).click();
  await expect(page).toHaveURL(/\/c\/group$/);
  await expect.poll(async () => Math.abs(await cardTop() - savedTop)).toBeLessThanOrEqual(5);
});

test("narrow settings tabs and notification text fit without splitting words", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.goto(origin + "/settings");
  const tabs = page.locator(".settings-tabs .tab");
  await expect(tabs).toHaveCount(4);
  for (const width of [320, 360, 390, 460, 461, 600]) {
    await page.setViewportSize({ width, height: 640 });
    expect(await tabs.evaluateAll(nodes => nodes.every(node => {
      const label = Array.from(node.children).find(child => child.getBoundingClientRect().width > 0)!;
      const range = document.createRange();
      range.selectNodeContents(label);
      const bounds = node.getBoundingClientRect();
      const bar = node.parentElement!.getBoundingClientRect();
      return bounds.top === nodes[0]!.getBoundingClientRect().top &&
        bounds.left >= bar.left - 1 && bounds.right <= bar.right + 1 &&
        range.getClientRects().length === 1 && node.scrollWidth <= node.clientWidth;
    })), String(width)).toBe(true);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await tabs.last().click();
  await expect(tabs.last()).toHaveAttribute("aria-selected", "true");
  const actor = { id: "sender", username: "sender", displayName: "Тест Отправитель" };
  await page.route("**/api/notifications?**", route => route.fulfill({ json: {
    items: [{ id: "accepted", type: "follow", actor, friendRequestAccepted: true, read: false, createdAt }], nextCursor: null,
  } }));
  await page.goto(origin + "/notifications");
  const row = page.locator(".notification-list:not(.notification-list-compact) .notification").first();
  await expect(row).toBeVisible();
  expect(await page.locator(".notification-filter select").evaluate(select => {
    const style = getComputedStyle(select);
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = style.fontSize + " " + style.fontFamily;
    return select.clientWidth >= ctx.measureText("Все уведомления").width + 36;
  })).toBe(true);
  expect(await row.evaluate(node => {
    const avatar = node.querySelector(".notification-avatar")!.getBoundingClientRect();
    const time = node.querySelector("time")!.getBoundingClientRect();
    const text = node.querySelector(".notification-actor")!.parentElement!.getBoundingClientRect();
    return time.top < avatar.bottom && time.bottom > avatar.top && time.left > avatar.right &&
      text.top >= avatar.bottom && text.left <= avatar.left + 1 && text.right >= time.right - 1;
  })).toBe(true);
});

test("notification actor and event have independent links and type icons", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const actor = { id: "author", username: "author", displayName: "Автор" };
  const items: NotificationDTO[] = [
    { id: "event", type: "comment", actor, postId: "fixture-0", read: false, createdAt },
    { id: "public-repost", type: "repost", actor, postId: "fixture-0", repostedComment: true, read: true, createdAt },
    { id: "accepted", type: "follow", actor, postId: null, friendRequestAccepted: true, read: false, createdAt },
    { id: "request", type: "follow", actor, postId: null, read: false, createdAt },
  ];
  await page.route("**/api/notifications?**", (route) => route.fulfill({ json: { items, nextCursor: null } }));
  await page.goto(`${origin}/notifications`);
  const row = page.locator(".notification").first();
  await expect(row.getByRole("link", { name: "Автор", exact: true })).toHaveAttribute("href", "/u/author");
  await expect(row.locator(".notification-target")).toHaveAttribute("href", "/posts/fixture-0");
  await expect(row.locator(".notification-type--comment")).toBeVisible();
  const repostLink = page.getByRole("link", { name: "Автор поделился вашим комментарием" });
  await expect(repostLink).toHaveAttribute("href", "/posts/fixture-0");
  await expect(page.getByRole("link", { name: "Автор принял(а) вашу заявку в друзья" })).toHaveAttribute("href", "/u/author");
  await expect(page.getByRole("link", { name: "Автор хочет добавить вас в друзья" })).toHaveAttribute("href", "/u/author");

  const viewport = page.viewportSize()!;
  if (viewport.width <= 1100) {
    await page.setViewportSize({ ...viewport, width: 320 });
    const nav = page.getByRole("navigation", { name: "Вкладки" });
    const notificationLink = nav.getByRole("link", { name: "Уведомления", exact: true });
    await expect(notificationLink).toHaveAttribute("href", "/notifications");
    // Narrow navigation uses different column widths and a responsive font size.
    // Verify that the actual label and the other tabs fit without clipping.
    expect(await nav.locator(".tab-label").evaluateAll(labels => labels.every(label => {
      const link = label.closest(".tab-link")!;
      const bounds = link.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(label);
      return [...text.getClientRects()].every(rect =>
        rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 &&
        rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1);
    }))).toBe(true);
    await expect.poll(() => nav.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    await nav.getByRole("button", { name: "Открыть меню" }).click();
    await expect(page.locator(".drawer").getByRole("link", { name: "Уведомления", exact: true })).toHaveAttribute("href", "/notifications");
  } else {
    await expect(page.getByLabel("Основная навигация").getByRole("link", { name: "Уведомления", exact: true })).toHaveAttribute("href", "/notifications");
  }

  if (viewport.width <= 1100) await page.keyboard.press("Escape");
  await repostLink.click();
  await expect(page).toHaveURL(/\/posts\/fixture-0$/);
  await page.goto(`${origin}/settings?tab=notifications`);
  const settingsTab = page.getByRole("tab", { name: "Уведомления", exact: true });
  await expect(settingsTab).toHaveAttribute("aria-selected", "true");
  expect(await settingsTab.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});

test("post action menu stays above the next card", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.goto(origin);
  const card = page.locator("article.feed-post").first();
  await card.evaluate((element) => { element.style.overflow = "hidden"; });
  await card.getByRole("button", { name: "Действия с записью" }).click();
  const item = page.getByRole("menuitem", { name: "Скрыть публикации пользователя" });
  await expect(item).toBeVisible();
  expect(await item.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  })).toBe(true);
  await page.keyboard.press("Escape");
  await expect(item).toHaveCount(0);
  for (let i = 0; i < 12; i++) {
    await card.getByRole("button", { name: "Действия с записью" }).click();
    await card.locator(".post-body").click({ position: { x: 5, y: 5 } });
    await expect(item).toHaveCount(0);
  }
  await expect(card.getByRole("button", { name: "Действия с записью" })).toBeVisible();
});

for (const tab of ["Подписки", "Все записи"]) {
  test(`returning from a notification restores the ${tab} feed and scroll position`, async ({ page, browserName }) => {
    const contained = page.viewportSize()!.width <= 1100 && browserName === "firefox";
    if (contained) {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Android 15; Mobile; rv:149.0) Gecko/149.0 Firefox/149.0" });
      });
    }
    const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
    await installFixtures(page, origin);
    await page.route("**/api/posts?*", (route) => {
      const { searchParams } = new URL(route.request().url());
      const offset = searchParams.get("feed") === "all" ? 24 : 0;
      const next = searchParams.has("cursor");
      const feedPosts = posts.slice(offset + (next ? 12 : 0), offset + (next ? 24 : 12))
        .map((post) => ({ ...post, content: post.content.split(" https:")[0], musicAttachments: [] }));
      return route.fulfill({ json: { items: feedPosts, nextCursor: next ? null : "next" } });
    });
    const item: NotificationDTO = {
      id: "event", type: "like", actor: posts[0]!.author, postId: "fixture-0", read: true, createdAt,
    };
    await page.route("**/api/notifications?**", (route) => route.fulfill({ json: { items: [item], nextCursor: null } }));
    await page.goto(origin);
    const feedTab = page.getByRole("tab", { name: tab });
    if (tab === "Все записи") await feedTab.click();
    const scroller = page.locator(contained ? "[data-aero-contained-scroll] > .aero-window" : "html");
    const scrollTop = () => scroller.evaluate((element) => element.scrollTop);
    const cards = page.locator("article.feed-post");
    await expect(cards.first()).toBeVisible();
    const feedWindow = page.locator(".feed-window");
    const windowed = await feedWindow.count() > 0;
    await expect.poll(async () => cards.evaluateAll(rows =>
      Math.round(rows[1]!.getBoundingClientRect().top - rows[0]!.getBoundingClientRect().bottom),
    )).toBe(12);
    const expectBothPages = async () => {
      if (windowed) {
        await expect(feedWindow).toHaveAttribute("data-feed-count", "24");
      } else {
        await expect(cards).toHaveCount(24);
      }
    };
    await scroller.evaluate((element) => element.scrollTo({ top: element.scrollHeight, behavior: "instant" }));
    await expectBothPages();
    const card = page.locator(`[data-post-id="fixture-${tab === "Все записи" ? 39 : 15}"]`);
    await card.scrollIntoViewIfNeeded();
    // Let the window measure newly mounted rows and save the visit before sampling the anchor.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const before = await scrollTop();
    expect(before).toBeGreaterThan(1000);
    const anchor = await cards.evaluateAll((elements) => {
      const top = document.querySelector(".aero-window-chrome")!.getBoundingClientRect().bottom;
      const firstVisible = elements.find((element) => element.getBoundingClientRect().bottom > top)!;
      return { id: firstVisible.getAttribute("data-post-id"), top: firstVisible.getBoundingClientRect().top };
    });
    await page.getByRole("button", { name: "Уведомления", exact: true }).click();
    expect(await scrollTop(), "opening the notification menu keeps the feed in place").toBe(before);
    await page.locator(".notification-popup .notification-target").click();
    await expect(page).toHaveURL(/\/posts\/fixture-0$/);
    if (tab === "Все записи") await expect(page.locator("main .post-head")).toHaveCount(1);
    await page.goBack();
    const restoredCard = page.locator(`[data-post-id="${anchor.id}"]`);
    const expectRestoredFeed = async (control: string) => {
      await expect(feedTab).toHaveAttribute("aria-selected", "true");
      await expectBothPages();
      // Offscreen cards can use estimated heights, so compare the content position.
      await expect.poll(async () => {
        const bounds = await restoredCard.boundingBox();
        return bounds ? Math.abs(bounds.y - anchor.top) : Infinity;
      }, { message: control }).toBeLessThanOrEqual(2);
      await expect.poll(scrollTop).toBeGreaterThan(1000);
    };
    await expectRestoredFeed("Browser Back restores the visible card");
    await page.goForward();
    await expect(page).toHaveURL(/\/posts\/fixture-0$/);
    await page.getByRole("link", { name: "← Вернуться к ленте" }).click();
    await expect(page).toHaveURL(origin + "/");
    await expectRestoredFeed("Return link restores the visible card");
  });
}

test("feed navigation jumps to the top and refreshes only the first page", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const requests: string[] = [];
  await page.route("**/api/posts?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const cursor = params.get("cursor");
    requests.push(`${params.get("feed")}:${cursor ?? "first"}`);
    return route.fulfill({ json: cursor
      ? { items: posts.slice(12, 24), nextCursor: null }
      : { items: posts.slice(0, 12), nextCursor: "next" } });
  });
  await page.goto(origin);
  const tab = page.getByRole("tab", { name: "Все записи" });
  const feedWindow = page.locator(".feed-window");
  await tab.click();
  await expect(feedWindow).toHaveAttribute("data-feed-count", "12");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(feedWindow).toHaveAttribute("data-feed-count", "24");

  const feedLink = page.getByRole("link", { name: "Лента", exact: true }).filter({ visible: true });
  const requestCount = requests.length;
  expect(await feedLink.evaluate((link: HTMLAnchorElement) => {
    if (window.scrollY < 100) throw new Error("Expected a scrolled feed");
    link.click();
    return window.scrollY;
  })).toBe(0);
  await expect.poll(() => requests.slice(requestCount)).toEqual(["all:first"]);
  await expect(feedWindow).toHaveAttribute("data-feed-count", "12");
  await expect(tab).toHaveAttribute("aria-selected", "true");

  expect(await tab.evaluate((button: HTMLButtonElement) => {
    window.scrollTo(0, 600);
    button.click();
    return window.scrollY;
  })).toBe(0);
  await expect.poll(() => requests.slice(requestCount)).toEqual(["all:first", "all:first"]);

  const following = page.getByRole("tab", { name: "Подписки" });
  await following.click();
  await expect(feedWindow).toHaveAttribute("data-feed-count", "12");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(feedWindow).toHaveAttribute("data-feed-count", "24");
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/posts?feed=all") && response.ok()),
    tab.click(),
  ]);
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 61_000;
  });
  const warmSwitchRequests = requests.length;
  const firstRenderCount = await following.evaluate((button: HTMLButtonElement) => new Promise<number>((resolve) => {
    const observer = new MutationObserver(() => {
      if (button.getAttribute("aria-selected") !== "true") return;
      observer.disconnect();
      resolve(Number(document.querySelector(".feed-window")?.getAttribute("data-feed-count")));
    });
    observer.observe(document.getElementById("main")!, { attributes: true, childList: true, subtree: true });
    button.click();
  }));
  expect(firstRenderCount).toBe(12);
  await expect.poll(() => requests.slice(warmSwitchRequests)).toEqual(["following:first"]);
});

test("the Aero title bar stays stable while the feed scrolls", async ({ page, browserName }, info) => {
  test.skip(browserName !== "firefox" && info.project.use.hasTouch);
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.goto(origin);
  await expect(page.locator("article.feed-post").first()).toBeVisible();
  const chrome = page.locator(".aero-window-chrome");
  await expect(chrome).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const bar = (await chrome.locator(":scope > .aero-titlebar").boundingBox())!;
  // Sample the same viewport pixels inside the glass, away from its borders and buttons.
  const clip = {
    x: Math.ceil(bar.x) + 4,
    y: Math.ceil(bar.y) + 4,
    width: Math.floor(bar.width) - 114,
    height: Math.floor(bar.height) - 8,
  };
  // Firefox can round a locator screenshot's crop differently when sticky.
  // Read the same coordinates from the full viewport instead.
  const sampleGlass = async () => page.evaluate(async ({ png, clip }) => {
    const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    canvas.width = clip.width;
    canvas.height = clip.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, -clip.x, -clip.y);
    bitmap.close();
    return Array.from(context.getImageData(0, 0, clip.width, clip.height).data);
  }, { png: (await page.screenshot({ scale: "css" })).toString("base64"), clip });
  const atTop = await sampleGlass();

  await page.mouse.move(200, 400);
  for (const delta of [2400, -950, 1800]) {
    const before = await page.evaluate(() => window.scrollY);
    await page.mouse.wheel(0, delta);
    await expect.poll(async () => Math.abs(await page.evaluate(() => window.scrollY) - before)).toBeGreaterThan(200);
    const scrolled = await sampleGlass();
    const changed = scrolled.filter((channel, index) => Math.abs(channel - atTop[index]!) > 12);
    expect(changed.length / atTop.length, `title bar after scrolling ${delta}px`).toBeLessThan(0.01);
  }
  await info.attach("scrolled-header", { body: await page.screenshot(), contentType: "image/png" });
});

for (const failure of ["offline", "rate-limited", "unavailable"] as const) {
  test(`recover the session after a temporary ${failure} response`, async ({ page }) => {
    const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
    const events: ClientNetworkEvent[] = [];
    const refreshes = await installFixtures(page, origin, failure, events);
    let navigations = 0;
    const refreshTimes: number[] = [];
    page.on("request", (req) => {
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) navigations++;
      if (req.url() === `${origin}/api/auth/refresh`) refreshTimes.push(Date.now());
    });
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    if (failure === "rate-limited") {
      await expect(page.getByRole("button", { name: "Повторить" })).toBeDisabled();
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      expect(refreshes()).toBe(1);
    }
    await expect(page.getByRole("tab", { name: "Все записи" })).toBeVisible();
    expect(refreshes()).toBe(2);
    expect(navigations).toBe(1);
    if (failure === "rate-limited") expect(refreshTimes[1]! - refreshTimes[0]!).toBeGreaterThanOrEqual(3000);
    const expected = failure === "offline" ? { kind: "network" }
      : failure === "unavailable" ? { kind: "http", status: 503 }
      : { kind: "http", status: 429, limiter: "refresh-account", retryAfter: 3, requestId: "54", cfRay: "0123456789abcdef-FRA" };
    await expect.poll(() => events.find(({ route }) => route === "/auth/refresh")).toMatchObject({ method: "POST", ...expected });
  });
}

for (const status of [401, 403] as const) {
  test(`terminal session ${status} does not retry`, async ({ page }) => {
    const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
    await installFixtures(page, origin);
    await page.clock.install();
    let requests = 0;
    await page.route("**/api/auth/refresh", (route) => {
      requests++;
      return route.fulfill({ status, json: status === 401 ? { error: "Session expired" }
        : { restriction: { kind: "account", reason: "Тестовое ограничение", until: null } } });
    });
    await page.goto(origin);
    await expect(page.getByRole("heading", { name: status === 401 ? "Твой уголок интернета" : "Аккаунт заблокирован" })).toBeVisible();
    if (status === 401) {
      await expect(page.getByText("Bubble — независимая социальная сеть.", { exact: true })).toBeVisible();
      await expect(page.getByRole("tab", { name: "Войти", exact: true })).toBeVisible();
    }
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.clock.fastForward(30_000);
    expect(requests).toBe(1);
  });
}

test("a second tab honors the same session cooldown", async ({ page, context }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin, "rate-limited");
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Повторить" })).toBeDisabled();
  const until = await page.evaluate(() => JSON.parse(localStorage.getItem("bubble-refresh-cooldown")!).until as number);
  const second = await context.newPage();
  await installFixtures(second, origin);
  const requests: number[] = [];
  second.on("request", (request) => {
    if (request.url() === `${origin}/api/auth/refresh`) requests.push(Date.now());
  });
  await second.goto(origin, { waitUntil: "domcontentloaded" });
  await expect(second.getByRole("tab", { name: "Все записи" })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toBeGreaterThanOrEqual(until);
});

const musicChunk = /\/assets\/MusicPage-[^/]+\.js$/;

test("ordinary API failure stays on the page without reloading", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  let requests = 0, navigations = 0;
  await page.route((url) => url.pathname === "/api/music/picker", (route) => {
    requests++;
    return route.fulfill({ status: 503, json: {} });
  });
  page.on("request", (req) => { if (req.isNavigationRequest() && req.url() === `${origin}/music`) navigations++; });
  await page.goto(`${origin}/music`);
  await expect(page.getByRole("heading", { name: "Музыка", exact: true })).toBeVisible();
  await expect.poll(() => requests).toBe(2);
  await expect(page.getByRole("tabpanel", { name: "Моя библиотека" }).getByRole("alert"))
    .toHaveText("Не удалось выполнить запрос (код 503).");
  expect(navigations).toBe(1);
});

function fixtureWav() {
  // The real audio element plays a fixture signal with no network or media dependencies.
  const frameCount = 8000 * 30;
  const wav = Buffer.alloc(44 + frameCount, 128);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + frameCount, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(frameCount, 40);
  return wav;
}

test("music upload from the post picker keeps the draft and exposes the finished track", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const existing = { ...posts[0]!.musicAttachments[0]!, id: "track-existing", title: "Existing", artist: "Library" };
  const uploaded = { ...existing, id: "track-uploaded", title: "New song", artist: "Artist" };
  const uploadId = "0123456789abcdef01234567";
  let job: MusicUploadJob | undefined;
  let completed = false;
  let wrote = false;
  let transferred = false;
  await page.route("**/api/music/uploads/sign", route => {
    expect(route.request().postDataJSON()).toMatchObject({ title: uploaded.title, artist: uploaded.artist, mimeType: "audio/wav" });
    return route.fulfill({ json: { uploadId, url: origin + "/fixture-picker-upload" } });
  });
  await page.route("**/fixture-picker-upload", route => {
    expect(route.request().method()).toBe("PUT");
    transferred = true;
    return route.fulfill({ status: 200, body: "" });
  });
  await page.route("**/api/music/uploads/complete", route => {
    expect(transferred).toBe(true);
    expect(route.request().postDataJSON()).toEqual({ uploadId, background: true });
    job = { id: uploadId, title: uploaded.title, artist: uploaded.artist, stage: "queued" };
    return route.fulfill({ status: 202, json: { processing: true } });
  });
  await page.route("**/api/music/uploads", route => route.fulfill({ json: job ? [job] : [] }));
  await page.route(url => url.pathname === "/api/music/picker", route => route.fulfill({
    json: { tracks: [existing, ...(completed ? [uploaded] : [])], nextCursor: null },
  }));
  await page.route(/\/api\/posts(?:\?.*)?$/, route => {
    if (route.request().method() !== "POST") return route.fulfill({ json: { items: posts, nextCursor: null } });
    expect(route.request().postDataJSON()).toMatchObject({ content: "Черновик с музыкой", musicTrackIds: [existing.id, uploaded.id] });
    wrote = true;
    return route.fulfill({ status: 201, json: { ...posts[0], id: "uploaded-music-post", content: "Черновик с музыкой", musicAttachments: [existing, uploaded] } });
  });
  await page.goto(origin);
  const caption = page.getByRole("textbox", { name: "Написать запись" });
  await caption.fill("Черновик с музыкой");
  await page.getByRole("button", { name: "Прикрепить музыку" }).click();
  const picker = page.getByRole("dialog", { name: "Выбрать музыку" });
  await picker.getByRole("checkbox", { name: "Выбрать Library — Existing" }).check();
  await picker.getByRole("button", { name: "Вся музыка" }).click();
  await picker.getByRole("button", { name: "Загрузить музыку" }).click();
  const dialog = page.getByRole("dialog", { name: "Загрузить музыку" });
  await expect(dialog.locator(":scope > .aero-dialog-frame__titlebar")).toHaveCSS("height", "26px");
  await dialog.getByLabel("Аудиофайл").setInputFiles({ name: "Artist - New song.wav", mimeType: "audio/wav", buffer: fixtureWav() });
  await expect(dialog.getByLabel("Название")).toHaveValue("New song");
  await expect(dialog.getByLabel("Исполнитель")).toHaveValue("Artist");
  await dialog.getByRole("button", { name: "Загрузить", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(picker.getByRole("button", { name: "Моя библиотека" })).toHaveAttribute("aria-pressed", "true");
  await expect(picker.getByText("Выбрано 1/10")).toBeVisible();
  const processing = picker.getByRole("article", { name: "Artist — New song" });
  await expect(processing.getByRole("status")).toHaveText("Ожидает обработки");
  completed = true;
  job = undefined;
  await expect(processing).toHaveCount(0);
  await picker.getByRole("checkbox", { name: "Выбрать Artist — New song" }).check();
  await expect(picker.getByText("Выбрано 2/10")).toBeVisible();
  await picker.getByRole("button", { name: "Готово" }).click();
  await expect(caption).toHaveValue("Черновик с музыкой");
  await expect(page.locator(".composer .music-attachments")).toContainText("New song");
  expect(wrote).toBe(false);
  await page.getByRole("button", { name: "Опубликовать" }).click();
  await expect.poll(() => wrote).toBe(true);
});

test("music upload preserves multiple jobs through reload and updates each card", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await page.route("**/api/server-fundraiser", route => route.fulfill({
    json: { title: "Оплата серверов на месяц", current: 4364, target: 2700, updatedAt: createdAt },
  }));
  const jobs = new Map<string, MusicUploadJob>();
  const tickets = new Map<string, MusicUploadJob>();
  const signed = Promise.withResolvers<void>();
  const put = Promise.withResolvers<void>();
  const confirm = Promise.withResolvers<void>();
  await page.addInitScript(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      send.call(this, body);
      if (body instanceof File) this.upload.dispatchEvent(new ProgressEvent("progress", { lengthComputable: true, loaded: 37, total: 100 }));
    };
  });
  await page.route("**/api/music/uploads/sign", async route => {
    await signed.promise;
    const id = "0123456789abcdef0123456" + tickets.size;
    const { title, artist } = route.request().postDataJSON();
    tickets.set(id, { id, title, artist, stage: "queued" });
    return route.fulfill({ json: { uploadId: id, url: origin + "/fixture-upload" } });
  });
  await page.route("**/fixture-upload", async route => {
    await put.promise;
    return route.fulfill({ status: 200, body: "" });
  });
  await page.route("**/api/music/uploads/complete", async route => {
    const { background, uploadId } = route.request().postDataJSON();
    expect(background).toBe(true);
    await confirm.promise;
    jobs.set(uploadId, tickets.get(uploadId)!);
    return route.fulfill({ status: 202, json: { processing: true } });
  });
  await page.route("**/api/music/uploads", route => route.fulfill({ json: [...jobs.values()] }));
  const track = { ...posts[0]!.musicAttachments[0], title: "Song", artist: "Artist" };
  let published = false;
  await page.route(url => url.pathname === "/api/music/picker", route => route.fulfill({
    json: { tracks: published ? [track] : [], nextCursor: null },
  }));
  await page.goto(origin + "/music");
  const dialog = page.getByRole("dialog");
  const start = async (title: string) => {
    await page.getByRole("button", { name: "Загрузить музыку", exact: true }).click();
    await dialog.getByLabel("Аудиофайл").setInputFiles({ name: `Artist - ${title}.wav`, mimeType: "audio/wav", buffer: fixtureWav() });
    await dialog.getByRole("button", { name: "Загрузить", exact: true }).click();
  };
  await start("Song");
  const transferBar = dialog.getByRole("progressbar", { name: "Общий прогресс загрузки" });
  await expect(dialog.getByText("Подготовка загрузки…")).toBeVisible();
  await expect(transferBar).toHaveAttribute("aria-valuenow", "0");
  signed.resolve();
  await expect(dialog.getByText("Передача файла — 37%")).toBeVisible();
  await expect(transferBar).toHaveAttribute("aria-valuenow", "11");
  await expect(transferBar.locator("span")).toHaveAttribute("style", "width: 11%;");
  const fundraiserBar = page.locator(".right-rail .server-fundraiser [role=progressbar]");
  await expect(fundraiserBar).toHaveAttribute("aria-valuenow", "2700");
  const barStyle = (element: Element) => [getComputedStyle(element).background, getComputedStyle(element).borderRadius,
    getComputedStyle(element.firstElementChild!).background];
  expect(await transferBar.evaluate(barStyle)).toEqual(await fundraiserBar.evaluate(barStyle));
  put.resolve();
  await expect(dialog.getByText("Сервер проверяет приём файла…")).toBeVisible();
  await expect(transferBar).toHaveAttribute("aria-valuenow", "30");
  confirm.resolve();
  await expect(dialog).toBeHidden();
  const first = page.getByRole("article", { name: "Artist — Song", exact: true });
  await expect(first.getByRole("status")).toHaveText("Ожидает обработки");
  const processingBar = first.getByRole("progressbar", { name: "Общий прогресс загрузки" });
  await expect(processingBar).toHaveAttribute("aria-valuenow", "40");
  await expect(first.getByRole("button")).toHaveCount(0);
  await start("Second");
  await expect(dialog).toBeHidden();
  const second = page.getByRole("article", { name: "Artist — Second" });
  await expect(second.getByRole("status")).toHaveText("Ожидает обработки");
  const [firstJob, secondJob] = [...jobs.values()];
  jobs.set(firstJob!.id, { ...firstJob!, stage: "converting", processedSeconds: 17 });
  await page.reload();
  await expect(first.getByText("Обработано 0:17 аудио")).toBeVisible();
  await expect(processingBar).toHaveAttribute("aria-valuenow", "60");
  await expect(second.getByRole("status")).toHaveText("Ожидает обработки");
  jobs.set(firstJob!.id, { ...firstJob!, stage: "converting", progressPercent: 42, processedSeconds: 17 });
  await expect(first.getByText("Конвертация в MP3 — 42%")).toBeVisible();
  await expect(processingBar).toHaveAttribute("aria-valuenow", "66");
  jobs.set(firstJob!.id, { ...firstJob!, stage: "validating", progressPercent: 28 });
  await expect(first.getByText("Проверка готового MP3 — 28%")).toBeVisible();
  await expect(processingBar).toHaveAttribute("aria-valuenow", "79");
  jobs.set(firstJob!.id, { ...firstJob!, stage: "saving" });
  await expect(first.getByText("Сохранение в библиотеку")).toBeVisible();
  await expect(processingBar).toHaveAttribute("aria-valuenow", "90");
  jobs.set(firstJob!.id, { ...firstJob!, stage: "retrying", retryReason: "tools_unavailable" });
  jobs.set(secondJob!.id, { ...secondJob!, stage: "delayed" });
  await expect(first.getByRole("status")).toContainText("Обработка аудио на сервере временно недоступна");
  await expect(processingBar).toHaveAttribute("aria-valuenow", "40");
  await expect(second.getByRole("status")).toContainText("Обработка задерживается");
  published = true;
  jobs.delete(firstJob!.id);
  jobs.set(secondJob!.id, { ...secondJob!, stage: "failed" });
  await expect(first).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Скачать Song" })).toBeVisible();
  await expect(second.getByRole("status")).toContainText("Не удалось подготовить MP3");
  await second.getByRole("button", { name: "Повторить загрузку" }).click();
  await expect(dialog.locator('input[value="Second"]')).toBeVisible();
});

async function installMusicFixture(page: Page, origin: string, mp3?: Buffer) {
  const bytes = mp3 ?? fixtureWav();
  const name = mp3 ? "fixture.mp3" : "fixture.wav";
  const contentType = mp3 ? "audio/mpeg" : "audio/wav";
  await page.route(/\/api\/music\/track-[012]\/play$/, (route) => route.fulfill({ json: { url: `${origin}/${name}` } }));
  await page.route(/\/api\/music\/track-[012]\/library$/, (route) => route.fulfill({ json: { added: false } }));
  await page.route(url => url.pathname === `/${name}`, (route) => {
    if (new URL(route.request().url()).searchParams.has("download")) {
      return route.fulfill({ contentType, body: bytes, headers: { "Content-Disposition": 'attachment; filename="Artist - Song.mp3"' } });
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
    const headers = { "Accept-Ranges": "bytes" };
    if (!range) return route.fulfill({ contentType, headers, body: bytes });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
    if (start > end) return route.fulfill({ status: 416, headers: { ...headers, "Content-Range": `bytes */${bytes.length}` } });
    return route.fulfill({
      status: 206,
      contentType,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${bytes.length}` },
      body: bytes.subarray(start, end + 1),
    });
  });
}

test("music library plays, seeks and downloads MP3 bytes", async ({ page }) => {
  const fixture = process.env.BUBBLE_CHECK_MP3_FIXTURE;
  test.skip(!fixture, "Set BUBBLE_CHECK_MP3_FIXTURE to a local MP3 longer than 30 seconds");
  const bytes = await readFile(fixture!);
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await installMusicFixture(page, origin, bytes);
  await page.route("**/api/music/uploads", route => route.fulfill({ json: [] }));
  const track = { ...posts[0]!.musicAttachments[0], title: "Song", artist: "Artist", duration: 90 };
  await page.route(url => url.pathname === "/api/music/picker", route => route.fulfill({ json: { tracks: [track], nextCursor: null } }));
  await page.route("**/api/music/track-0/download", route => route.fulfill({ json: { url: `${origin}/fixture.mp3?download=1` } }));
  await page.goto(origin + "/music");
  await page.getByRole("button", { name: "Воспроизвести Song", exact: true }).click();
  const player = page.getByRole("region", { name: "Музыкальный плеер" });
  await expect(player.getByRole("button", { name: "Пауза", exact: true })).toBeVisible();
  const expand = player.getByRole("button", { name: "Развернуть плеер" });
  if (await expand.isVisible()) await expand.click();
  const position = player.getByRole("slider", { name: "Позиция воспроизведения" });
  await expect.poll(() => position.inputValue().then(Number)).toBeGreaterThan(0);
  const slider = (await position.boundingBox())!;
  await position.click({ position: { x: slider.width / 3, y: slider.height / 2 } });
  await expect.poll(() => position.inputValue().then(Number)).toBeGreaterThan(20);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать Song", exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("Artist - Song.mp3");
  const downloaded = await readFile(await file.path());
  expect(downloaded.equals(bytes)).toBe(true);
});

test("outline the floating music title without filling the glass", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await installMusicFixture(page, origin);
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, appearance: { primaryColor: "#000000", windowOpacity: 60 } },
  } }));
  await page.goto(origin);
  await page.locator("article.feed-post").first().getByRole("button", { name: /^Воспроизвести Тестовый трек/ }).click();
  const player = page.getByRole("region", { name: "Музыкальный плеер" });
  const title = player.locator(".music-player__title");
  const expand = player.getByRole("button", { name: "Развернуть плеер" });
  if (page.viewportSize()!.width <= 1100) await expand.click();

  const checkTitle = async () => {
    await expect(title).toBeVisible();
    const bar = player.locator(".music-player__extras");
    const text = title.locator("span");
    await expect(bar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(bar).toHaveCSS("background-image", "none");
    await expect(text).toHaveCSS("-webkit-text-stroke-width", "1.6px");
    await expect(text).not.toHaveCSS("text-shadow", "none");
  };
  await checkTitle();
  if (page.viewportSize()!.width > 1100) {
    await player.getByRole("button", { name: "Свернуть плеер" }).click();
    await checkTitle();
  }
});

test("keep the accented mini-player attached to the mobile navigation", async ({ page }) => {
  const viewport = page.viewportSize()!;
  test.skip(viewport.width > 1100, "Mobile navigation only");
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await installMusicFixture(page, origin);
  await page.route("**/api/auth/refresh", (route) => route.fulfill({ json: {
    accessToken: "fixture", user: { ...viewer, appearance: { accentColor: "#ff6868" } },
  } }));
  const conversation = { id: "thread", other: { ...posts[0]!.author, bio: "" }, lastMessage: null, lastMessageAt: createdAt, unread: 0, seenByOther: true };
  await page.route("**/api/messages", (route) => route.fulfill({ json: [conversation] }));
  await page.route("**/api/messages/thread", (route) => route.fulfill({ json: { conversation, items: [], nextCursor: null } }));
  await page.goto(origin);
  await page.locator("article.feed-post").first().getByRole("button", { name: /^Воспроизвести Тестовый трек/ }).click();
  const player = page.getByRole("region", { name: "Музыкальный плеер" });
  const nav = page.getByRole("navigation", { name: "Вкладки" });
  const expand = player.getByRole("button", { name: "Развернуть плеер" });
  const icon = player.getByRole("button", { name: "Добавить в библиотеку" });
  await expect(icon).toHaveCSS("color", "rgb(255, 104, 104)");
  await expect(expand).toHaveCSS("color", "rgb(255, 104, 104)");
  await page.locator(".aero-home").evaluate((home) => home.style.setProperty("--aero-player-icon", "#66d9cc"));
  await expect(expand).toHaveCSS("color", "rgb(102, 217, 204)");

  const expectAttached = async () => {
    await expect.poll(async () => {
      const [playerBox, navBox] = await Promise.all([player.boundingBox(), nav.boundingBox()]);
      if (!playerBox || !navBox) return null;
      return [Math.round(playerBox.height), Math.round(navBox.y - playerBox.y - playerBox.height), Math.round(navBox.y + navBox.height)];
    }).toEqual([43, 0, page.viewportSize()!.height]);
  };
  await expectAttached();
  const lastPost = page.locator("article.feed-post").last();
  await lastPost.scrollIntoViewIfNeeded();
  await expect.poll(() => lastPost.evaluate((post) => {
    // Bringing off-screen posts into view can update the document height.
    const root = document.scrollingElement!;
    window.scrollTo({ top: root.scrollHeight, behavior: "instant" });
    const dock = document.querySelector(".aero-bottom-dock")!;
    return post.getBoundingClientRect().bottom - dock.getBoundingClientRect().top;
  })).toBeLessThanOrEqual(1);
  await expectAttached();
  await page.setViewportSize({ ...viewport, height: viewport.height - 80 });
  await expectAttached();
  await expand.click();
  await expect(player.getByRole("slider", { name: "Позиция воспроизведения" })).toBeVisible();
  await player.getByRole("button", { name: "Показать очередь" }).click();
  await expect(player.locator(".music-player__queue")).toBeVisible();
  await player.getByRole("button", { name: "Свернуть плеер" }).click();
  await expectAttached();
  await page.goto(`${origin}/messages/thread`);
  await expect(page.locator(".chat-open")).toBeVisible();
  await expect(nav).toBeHidden();
  await expect.poll(async () => {
    const box = await player.boundingBox();
    return box ? Math.round(box.y + box.height) : null;
  }).toBe(page.viewportSize()!.height);
});

test("keep the Android Firefox navigation stationary while the app scrolls", async ({ page, browserName }) => {
  test.skip(browserName !== "firefox" || page.viewportSize()!.width > 1100, "Mobile Firefox only");
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await installMusicFixture(page, origin);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Android 15; Mobile; rv:149.0) Gecko/149.0 Firefox/149.0" });
  });
  await page.goto(origin);
  const nav = page.getByRole("navigation", { name: "Вкладки" });
  const player = page.getByRole("region", { name: "Музыкальный плеер" });
  const expectNavBottom = () => expect.poll(async () => {
    const box = await nav.boundingBox();
    return box ? Math.round(box.y + box.height) : null;
  }).toBe(page.viewportSize()!.height);
  const pane = page.locator(".aero-window");
  const scrollPane = (top: number) => pane.evaluate((element, top) => element.scrollTo({ top, behavior: "instant" }), top);
  const paneTop = () => pane.evaluate((element) => element.scrollTop);
  await expectNavBottom();
  await scrollPane(800);
  await expect.poll(paneTop).toBeGreaterThan(480);
  await expectNavBottom();
  await page.getByRole("button", { name: "Вернуться к началу" }).click();
  await expect.poll(paneTop).toBe(0);
  await page.locator("article.feed-post").first().getByRole("button", { name: /^Воспроизвести Тестовый трек/ }).click();
  await expect(player).toBeVisible();
  await scrollPane(1200);
  await expect.poll(paneTop).toBeGreaterThan(480);
  await expectNavBottom();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect.poll(async () => {
    const [playerBox, navBox] = await Promise.all([player.boundingBox(), nav.boundingBox()]);
    return playerBox && navBox ? Math.round(navBox.y - playerBox.y - playerBox.height) : null;
  }).toBe(0);
  await nav.getByRole("link", { name: "Лента" }).click();
  await expect.poll(paneTop).toBe(0);
});

test("a failed route preserves the global player until an explicit reload", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await installMusicFixture(page, origin);
  await page.route(musicChunk, (route) => route.fulfill({ status: 404 }));
  await page.goto(origin);
  await page.locator("article.feed-post").first().getByRole("button", { name: /^Воспроизвести Тестовый трек/ }).click();
  const player = page.getByRole("region", { name: "Музыкальный плеер" });
  await expect(player.getByRole("button", { name: "Пауза", exact: true })).toBeVisible();
  // Navigate through the router on mobile too, where the link is inside the menu.
  if (!await page.getByRole("link", { name: "Музыка", exact: true }).first().isVisible()) {
    await page.getByRole("button", { name: "Открыть меню", exact: true }).filter({ visible: true }).first().click();
  }
  await page.getByRole("link", { name: "Музыка", exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByText("После обновления страницы плеер восстановит очередь.")).toBeVisible();
  await expect(player.getByRole("button", { name: "Пауза", exact: true })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("bubble_chunk_reloaded_at"))).toBeNull();
  await Promise.all([
    page.waitForEvent("framenavigated", (frame) => frame === page.mainFrame()),
    page.getByRole("button", { name: "Обновить страницу" }).click(),
  ]);
  await expect(page.getByRole("heading", { name: "Страница не загрузилась" })).toBeVisible();
  await expect(player.getByText("Исполнитель — Тестовый трек", { exact: true }).filter({ visible: true })).toBeVisible();
});

test("the player restores the queue and position after reload", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  await installMusicFixture(page, origin);
  await page.addInitScript(() => {
    // Block only the first automatic play attempt in the restored document.
    if (sessionStorage.getItem("test-block-autoplay") !== "1") return;
    sessionStorage.removeItem("test-block-autoplay");
    const play = HTMLMediaElement.prototype.play;
    let firstAttempt = true;
    HTMLMediaElement.prototype.play = function () {
      if (!firstAttempt) return play.call(this);
      firstAttempt = false;
      return Promise.reject(new DOMException("Autoplay blocked", "NotAllowedError"));
    };
  });
  const attachments = posts.slice(0, 3).map((post, index) => ({
    ...post.musicAttachments[0]!, title: `Трек ${index + 1}`, duration: 30,
  }));
  await page.route("**/api/posts?*", (route) => route.fulfill({
    json: { items: [{ ...posts[0], musicAttachments: attachments }], nextCursor: null },
  }));
  await page.goto(origin);
  await page.getByRole("button", { name: "Воспроизвести Трек 2", exact: true }).click();
  const player = page.getByRole("region", { name: "Музыкальный плеер" });
  const pause = player.getByRole("button", { name: "Пауза", exact: true });
  const play = player.getByRole("button", { name: "Воспроизвести", exact: true });
  const position = player.getByRole("slider", { name: "Позиция воспроизведения" });
  const expand = player.getByRole("button", { name: "Развернуть плеер", exact: true });
  const thirdTrackTitle = player.getByText("Исполнитель — Трек 3", { exact: true }).filter({ visible: true });
  await expect(pause).toBeVisible();
  if (await expand.isVisible()) await expand.click();
  await expect.poll(() => position.inputValue().then(Number)).toBeGreaterThan(3);
  await player.getByRole("button", { name: "Перемешивание" }).click();
  await player.getByRole("button", { name: "Повтор выключен" }).click();
  await page.evaluate(() => sessionStorage.setItem("test-block-autoplay", "1"));
  const savedPosition = Number(await position.inputValue());

  const newUrl = page.waitForResponse("**/api/music/track-1/play");
  await page.reload();
  await newUrl;
  await expect(play).toBeEnabled();
  if (await expand.isVisible()) await expand.click();
  await expect(player.getByRole("alert")).toHaveCount(0);
  await expect.poll(async () => Math.abs(Number(await position.inputValue()) - savedPosition)).toBeLessThan(1);
  await expect(player.getByRole("button", { name: "Повтор всего списка" })).toBeVisible();
  await expect(player.getByRole("button", { name: "Перемешивание" })).toHaveAttribute("aria-pressed", "true");
  await player.getByRole("button", { name: "Показать очередь" }).click();
  const titles = player.locator(".music-player__queue-title");
  await expect(titles).toHaveCount(3);
  await expect(titles.first()).toHaveText("Исполнитель — Трек 2");
  await player.getByRole("button", { name: "Перемешивание" }).click();
  await expect(titles).toHaveText(["Исполнитель — Трек 1", "Исполнитель — Трек 2", "Исполнитель — Трек 3"]);
  await play.click();
  await expect(pause).toBeVisible();
  await player.getByRole("button", { name: "Следующий трек" }).click();
  await expect(player.locator(".music-player__title")).toHaveText("Исполнитель — Трек 3");
  await expect(pause).toBeVisible();
  await pause.click();
  await page.reload();
  await expect(thirdTrackTitle).toBeVisible();
  await expect(play).toBeEnabled();
  await player.getByRole("button", { name: "Закрыть плеер" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Воспроизвести Трек 2", exact: true })).toBeVisible();
  await expect(player).toHaveCount(0);
});

for (const persistent of [false, true]) {
  test(`missing module ${persistent ? "shows the recovery screen" : "recovers"} after one reload`, async ({ page }) => {
    const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
    await installFixtures(page, origin);
    let navigations = 0, attempts = 0;
    const errors: Array<{ category?: string; path?: string }> = [];
    page.on("request", (req) => {
      if (req.isNavigationRequest() && req.url() === `${origin}/music`) navigations++;
      if (req.url() === `${origin}/api/client-errors`) errors.push(req.postDataJSON());
    });
    await page.route(musicChunk, (route) => {
      attempts++;
      return persistent || attempts === 1 ? route.fulfill({ status: 404 }) : route.continue();
    });
    await page.goto(`${origin}/music`, { waitUntil: "domcontentloaded" });
    await expect.poll(() => [attempts, navigations]).toEqual([2, 2]);
    await expect(page.getByRole("heading", { name: persistent ? "Страница не загрузилась" : "Музыка", exact: true })).toBeVisible();
    await expect.poll(() => errors).toContainEqual(expect.objectContaining({ category: "chunk", path: "/music" }));
    expect(attempts).toBe(2);
    expect(navigations).toBe(2);
    if (persistent) {
      await expect(page.getByRole("button", { name: "Обновить страницу" })).toBeVisible();
      await page.locator('[role="alert"]').getByRole("link", { name: "На главную" }).click();
      await expect(page.getByRole("tab", { name: "Все записи" })).toBeVisible();
      expect(navigations).toBe(2);
    }
  });
}

test.describe("installed service worker", () => {
  test.use({ serviceWorkers: "allow" });

  test("controls the page, passes Socket.IO through and serves the offline shell", async ({ page, context }) => {
    const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
    await installFixtures(page, origin);
    await page.goto(origin);
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

    const [authorized] = await Promise.all([
      page.waitForEvent("websocket", (candidate) => candidate.url().includes("transport=websocket"))
        .then((websocket) => websocket.waitForEvent("framereceived", (frame) => String(frame.payload).startsWith("40{"))),
      page.reload(),
    ]);
    expect(String(authorized.payload)).toMatch(/^40\{/);
    const resources = await page.evaluate(async () => {
      const socketResponse = await fetch("/socket.io/?EIO=4&transport=polling");
      const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!;
      const manifestData = await fetch(manifest.href).then((response) => response.json());
      const cacheNames = await caches.keys();
      const keys = (await Promise.all(cacheNames.map(async (name) => (await caches.open(name)).keys()))).flat();
      return {
        handshake: (await socketResponse.text()).startsWith("0{"),
        hasManifest: typeof manifestData.name === "string" && Array.isArray(manifestData.icons),
        hasOffline: Boolean(await caches.match("/offline.html")),
        cachedSocket: keys.some((request) => new URL(request.url).pathname.startsWith("/socket.io/")),
      };
    });
    expect(resources).toEqual({ handshake: true, hasManifest: true, hasOffline: true, cachedSocket: false });

    // A different script URL acts as a newer build under the same registration scope.
    await page.evaluate(() => navigator.serviceWorker.register("/sw.js?fixture-update=1").then(() => true));
    const update = page.getByRole("region", { name: "Состояние приложения" });
    await expect(update.getByText("Доступна новая версия Bubble.")).toBeVisible();
    const controllerChanged = page.waitForEvent("framenavigated", (frame) => frame === page.mainFrame());
    await update.getByRole("button", { name: "Обновить", exact: true }).click();
    await controllerChanged;
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toContain("fixture-update=1");

    await context.setOffline(true);
    const offline = await page.goto(`${origin}/explore`, { waitUntil: "domcontentloaded" });
    expect(offline?.fromServiceWorker()).toBe(true);
    expect(offline?.ok()).toBe(true);
  });
});

test("admin monitoring filters incidents and downloads the selected CSV", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const metric = { route: "/auth/login", method: "POST", count: 21, limited: 1, serverErrors: 0, clientErrors: 20, p95Ms: 50, p99Ms: 100 };
  const metrics: MetricsReport = { from: createdAt, until: createdAt, total: metric, rows: [metric] };
  const incident = { source: "api", kind: "http", method: "POST", route: "/auth/login", status: 429,
    limiter: "auth", limit: 20, windowSeconds: 900, retryAfter: 896, requestId: "54", cfRay: "0123456789abcdef-FRA",
    count: 1, firstSeen: createdAt, lastSeen: createdAt } as const;
  const network: NetworkReport = { from: createdAt, until: createdAt, rows: [incident,
    { ...incident, source: "web", kind: "offline", status: null, limiter: null, limit: null, windowSeconds: null, retryAfter: null },
  ] };
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/refresh") return route.fulfill({ json: { accessToken: "fixture", user: { ...viewer, role: "admin" } } });
    if (path === "/api/admin/telemetry/metrics") return route.fulfill({ json: metrics });
    if (path === "/api/admin/telemetry/network") return route.fulfill({ json: network });
    if (path === "/api/admin/errors") return route.fulfill({ json: [{ id: "fixture-error", source: "web", message: "private fixture", route: "/posts/private-fixture", status: null,
      count: 3, firstSeen: createdAt, lastSeen: createdAt, resolved: false, stack: "private stack" }] });
    return route.fallback();
  });

  await page.goto(`${origin}/admin/errors`);
  await expect(page.getByRole("heading", { name: "Мониторинг" })).toBeVisible();
  const csv = async () => {
    const ready = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать CSV" }).click();
    return readFile(await (await ready).path(), "utf8");
  };
  await expect(page.getByText("private fixture", { exact: true })).toBeVisible();
  const errors = await csv();
  expect(errors).toContain("fixture-error");
  expect(errors).not.toMatch(/private fixture|private stack|private-fixture/);
  await page.getByRole("link", { name: "Метрики API" }).click();
  await expect(page.getByRole("row", { name: /POST \/auth\/login/ })).toBeVisible();
  expect(await csv()).toContain('"p95_upper_ms"');
  await page.getByRole("link", { name: "Сеть и 429" }).click();
  await expect(page.getByText("20 за 900 с")).toBeVisible();
  await page.getByRole("combobox", { name: "События", exact: true }).selectOption("429");
  await expect(page.getByText("Офлайн", { exact: true })).toHaveCount(0);
  const report = await csv();
  expect(report).toContain('"429","auth","20","900","896","54","0123456789abcdef-FRA"');
  expect(report).not.toContain('"offline"');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => window.innerWidth),
  );
});

test("download feedback from the selected group and show its last exported period", async ({ page }) => {
  const origin = process.env.BUBBLE_CHECK_PREVIEW_URL!;
  await installFixtures(page, origin);
  const period = { from: "2026-11-20", to: "2026-11-22" };
  const record = { ...period, exportedAt: createdAt };
  const posts = [{ id: "post", content: "Отзыв", comments: [{ content: "Ответ" }] }];
  const groups = [
    { id: "feedback-id", name: "Жалобы и предложения Bubble", slug: "feedback" },
    { id: "other-id", name: "Другая" + "Ш".repeat(42), slug: "other" },
  ];
  let exported = false;
  await page.route("**/api/auth/refresh", (route) =>
    route.fulfill({ json: { accessToken: "fixture", user: { ...viewer, role: "admin" } } }));
  await page.route("**/api/admin/feedback-export/groups", (route) => route.fulfill({ json: groups }));
  await page.route("**/api/admin/feedback-export/feedback-id", (route) => route.fulfill({
    body: "null", contentType: "application/json",
  }));
  await page.route("**/api/admin/feedback-export/other-id", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ body: JSON.stringify(exported ? record : null), contentType: "application/json" });
    expect(route.request().postDataJSON()).toEqual(period);
    exported = true;
    return route.fulfill({ json: { ...record, community: groups[1], posts } });
  });
  await page.goto(`${origin}/admin/errors?tab=feedback`);
  await expect(page.getByText("Выгрузок пока нет.")).toBeVisible();
  const group = page.getByRole("combobox", { name: "Группа", exact: true });
  await expect(group).toHaveValue("feedback-id");
  await page.getByLabel("Поиск группы").fill("Другая");
  await group.selectOption("other-id");
  expect(await group.evaluate((element) => {
    const toolbar = element.closest(".admin-monitor-toolbar")!.getBoundingClientRect();
    return element.getBoundingClientRect().right <= toolbar.right;
  })).toBe(true);
  await page.reload();
  await expect(group).toHaveValue("other-id");
  await page.getByLabel("С даты (UTC)").fill(period.from);
  await page.getByLabel("По дату включительно (UTC)").fill(period.to);
  const ready = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать JSON" }).click();
  const file = await ready;
  expect(file.suggestedFilename()).toBe("bubble-other-2026-11-20-2026-11-22.json");
  expect(JSON.parse(await readFile(await file.path(), "utf8")).posts).toEqual(posts);
  await expect(page.getByText(/Последняя выгрузка за 20\.11\.2026 — 22\.11\.2026/)).toBeVisible();
  await group.selectOption("feedback-id");
  await expect(page.getByText("Выгрузок пока нет.")).toBeVisible();
});
