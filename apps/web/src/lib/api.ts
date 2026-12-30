import { maxRateLimitWindowSeconds, type AuthResponse, type InteractionDenial } from "@commune/shared";
import { assertSessionGeneration, SessionChanged, sessionGeneration, withSessionCookie } from "./browserSession";
import { observeFetch, retrySeconds } from "./networkTelemetry";

// Production builds always call the same origin ("/api"), which Vercel forwards to the API
// (see apps/web/vercel.json). That keeps the login cookie first-party. VITE_API_URL is only
// used in development, so a stray value in the hosting dashboard can't break a deployed site.
const BASE = import.meta.env.PROD
  ? "/api"
  : (import.meta.env.VITE_API_URL ?? "http://localhost:4000/api");
// Uploaded files are served from the API origin, e.g. http://localhost:4000/uploads/abc.png.
// With a relative VITE_API_URL such as "/api" this is "", so "/uploads/..." stays relative.
const ORIGIN = BASE.replace(/\/api\/?$/, "");

let accessToken: { value: string; generation: string } | null = null;
let refreshing: { generation: string; promise: Promise<AuthResponse | null> } | null = null;

export function getAccessToken(): string | null {
  return accessToken?.generation === sessionGeneration() ? accessToken.value : null;
}

export function setAccessToken(token: string | null) {
  accessToken = token ? { value: token, generation: sessionGeneration() } : null;
}

// ---- Session hint: lets the app skip, or start earlier, the "am I logged in?" round trip ----
// "1" = this browser has a session, "guest" = confirmed guest, unknown = ask the server once.
// The hint is never trusted for access; the server still checks every request.
const HINT_KEY = "commune_session";
export type SessionHint = "1" | "guest" | null;

export function readSessionHint(): SessionHint {
  try {
    const v = localStorage.getItem(HINT_KEY);
    // Older clients also wrote "0" on network errors. Recheck those browsers once.
    return v === "guest" || v === "1" ? v : null;
  } catch {
    return null;
  }
}

export function writeSessionHint(hint: Exclude<SessionHint, null>) {
  try {
    localStorage.setItem(HINT_KEY, hint);
  } catch {
    /* private mode or blocked storage: the app just works without the shortcut */
  }
}

// Take over public requests started by index.html before the application bundle loaded.
type EarlyMap = Record<string, Promise<Response> | undefined>;
function takeEarly(path: string): Promise<Response> | undefined {
  const map = (window as unknown as { __early?: EarlyMap }).__early;
  const hit = map?.[path];
  if (map) delete map[path];
  return hit;
}

export type Restriction = { kind: "account" | "publishing"; reason: string; until: string | null };
export const restrictionText = ({ reason, until }: Restriction) => reason + (until ? " · до " + new Date(until).toLocaleString("ru-RU") : " · бессрочно");

export class SessionRestoreError extends Error {
  constructor(public readonly retryAt?: number) {
    super(retryAt
      ? `Сервер попросил сделать паузу. Повторите через ${Math.max(1, Math.ceil((retryAt - Date.now()) / 1000))} с.`
      : "Не удалось проверить сеанс. Проверьте соединение и попробуйте ещё раз.");
  }
}

function checkTestGate(res: Response) {
  if (res.redirected && new URL(res.url).pathname === "/__test_gate/login") {
    window.location.assign("/__test_gate/login");
    throw new Error("Для продолжения войдите на тестовый стенд.");
  }
}

const REFRESH_COOLDOWN_KEY = "bubble-refresh-cooldown";
let refreshCooldown: { generation: string; until: number } | undefined;

function refreshRetryAt(generation: string) {
  let until = refreshCooldown?.generation === generation ? refreshCooldown.until : 0;
  try {
    const stored = JSON.parse(localStorage.getItem(REFRESH_COOLDOWN_KEY) ?? "null");
    if (stored?.generation === generation && Number.isFinite(stored.until)) until = Math.max(until, stored.until);
  } catch { /* Recovery can still use the tab's cooldown. */ }
  return until;
}

async function refreshSession(): Promise<AuthResponse | null> {
  const generation = sessionGeneration();
  if (refreshing?.generation === generation) return refreshing.promise;
  const promise = withSessionCookie(async () => {
      assertSessionGeneration(generation);
      const retryAt = refreshRetryAt(generation);
      if (retryAt > Date.now()) throw new SessionRestoreError(retryAt);
      const request = async () => {
        assertSessionGeneration(generation);
        const response = await observeFetch(BASE, "/auth/refresh", {
          method: "POST", credentials: "include", signal: AbortSignal.timeout(10_000),
        });
        assertSessionGeneration(generation);
        checkTestGate(response);
        return response;
      };
      let res = await request();
      if (res.status === 401 && !navigator.locks && readSessionHint() === "1") {
        // A browser without locks can receive a stale-cookie response while a peer rotates it.
        for (const delay of [120, 400]) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
          res = await request();
          if (res.status !== 401) break;
        }
      }
      assertSessionGeneration(generation);
      if (res.status === 401 || res.status === 403) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; restriction?: Restriction };
        assertSessionGeneration(generation);
        if (res.status === 401 && (body.error === "No session" || body.error === "Session expired")) return null;
        if (body.restriction) throw new ApiError(403, restrictionText(body.restriction), undefined, body.restriction);
      }
      if (!res.ok) {
        const seconds = retrySeconds(res);
        if (res.status !== 429 && !seconds) throw new SessionRestoreError();
        const until = Date.now() + Math.max(1, seconds ?? 15) * 1000;
        refreshCooldown = { generation, until };
        try { localStorage.setItem(REFRESH_COOLDOWN_KEY, JSON.stringify(refreshCooldown)); } catch { /* Storage is optional. */ }
        throw new SessionRestoreError(until);
      }
      const data = (await res.json()) as AuthResponse;
      assertSessionGeneration(generation);
      setAccessToken(data.accessToken);
      return data;
    })
    .catch((error: unknown) => {
      if (error instanceof SessionChanged || error instanceof SessionRestoreError || error instanceof ApiError) throw error;
      throw new SessionRestoreError();
    })
    .finally(() => {
      if (refreshing?.promise === promise) refreshing = null;
    });
  refreshing = { generation, promise };
  return promise;
}

async function refresh(): Promise<boolean> {
  if (accessToken && accessToken.generation !== sessionGeneration()) return false;
  return (await refreshSession().catch(() => null)) !== null;
}

// Starts at page load (not after React renders) unless this browser is a known guest.
const boot = readSessionHint() === "guest" ? Promise.resolve(null) : refreshSession();
// The eager request can fail before React mounts. AuthProvider handles its original rejection.
void boot.catch(() => undefined);
export const bootSession = (retry = false) => retry ? refreshSession() : boot;

/** Turns a stored upload path like "/uploads/x.png" into a URL the browser can load. */
export function assetUrl(path: string | null | undefined): string | undefined {
  return path ? `${ORIGIN}${path}` : undefined;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public readonly serverMessage?: string,
    public readonly restriction?: Restriction,
    public readonly interactionDenied?: InteractionDenial,
  ) {
    super(message);
  }
}

export function interactionText(denial: InteractionDenial) {
  return denial.kind === "personalBlock" ? "Действие недоступно из-за личной блокировки." : `Вы заблокированы в этой группе${denial.until ? ` до ${new Date(denial.until).toLocaleString("ru-RU")}` : " бессрочно"}.${denial.reason ? ` Причина: ${denial.reason}` : ""}`;
}
export function showInteractionDenial(denial: InteractionDenial) { window.dispatchEvent(new CustomEvent("interaction-denied", { detail: denial })); }

function waitText(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = seconds % 60;
  return [hours && `${hours} ч`, minutes && `${minutes} мин`, remainder && `${remainder} с.`].filter(Boolean).join(" ");
}

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal; keepalive?: boolean; onUploadProgress?: (percent: number) => void } = {},
  retry = true,
): Promise<T> {
  const generation = sessionGeneration();
  if (accessToken && accessToken.generation !== generation) throw new SessionChanged();
  const isForm = options.body instanceof FormData;
  // Requests that need a login wait for the session restore that is already in flight, instead
  // of going out without a token, failing with 401 and being repeated.
  if (refreshing?.generation === generation && !getAccessToken() && !path.startsWith("/auth/")) await refreshing.promise;
  assertSessionGeneration(generation);
  const token = getAccessToken();

  const upload = () => new Promise<Response>((resolve, reject) => {
    options.onUploadProgress?.(0);
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open(options.method ?? "GET", `${BASE}${path}`);
    xhr.withCredentials = true;
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) options.onUploadProgress?.(Math.min(99, Math.floor(event.loaded / event.total * 100)));
    };
    xhr.onload = () => {
      options.signal?.removeEventListener("abort", abort);
      const headers = new Headers();
      for (const line of xhr.getAllResponseHeaders().trim().split(/[\r\n]+/)) {
        const index = line.indexOf(":");
        if (index > 0) headers.append(line.slice(0, index).trim(), line.slice(index + 1).trim());
      }
      const response = new Response(xhr.responseText || null, { status: xhr.status, statusText: xhr.statusText, headers });
      Object.defineProperties(response, {
        url: { value: xhr.responseURL },
        redirected: { value: Boolean(xhr.responseURL && xhr.responseURL !== new URL(`${BASE}${path}`, window.location.href).href) },
      });
      resolve(response);
    };
    xhr.onerror = () => { options.signal?.removeEventListener("abort", abort); reject(new Error("Network error")); };
    xhr.onabort = () => { options.signal?.removeEventListener("abort", abort); reject(new DOMException("Aborted", "AbortError")); };
    if (options.signal?.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
    options.signal?.addEventListener("abort", abort, { once: true });
    xhr.send(options.body as FormData);
  });
  const send = () =>
    observeFetch(BASE, path, {
      method: options.method ?? "GET",
      signal: options.signal,
      keepalive: options.keepalive,
      credentials: "include",
      headers: {
        // For FormData the browser sets the multipart Content-Type (with boundary) itself.
        ...(options.body && !isForm ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: options.body
        ? isForm
          ? (options.body as FormData)
          : JSON.stringify(options.body)
        : undefined,
    }, options.onUploadProgress && isForm ? upload() : undefined).catch((error: unknown) => {
      throw new Error("Не удалось подключиться к серверу. Проверьте соединение.", { cause: error });
    });

  // A plain GET may already have been started by index.html; use that response if it worked.
  const early = !options.method && !options.body && retry ? takeEarly(path) : undefined;
  const earlyRes = early ? await observeFetch(BASE, path, {}, early).catch(() => undefined) : undefined;
  const res = earlyRes?.ok ? earlyRes : await send();
  assertSessionGeneration(generation);
  checkTestGate(res);

  if (res.status === 401 && retry && !path.startsWith("/auth/")) {
    const currentToken = getAccessToken();
    const refreshed = Boolean(currentToken && currentToken !== token) || (await refreshSession()) !== null;
    assertSessionGeneration(generation);
    if (refreshed) return api<T>(path, options, false);
  }

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; restriction?: Restriction; interactionDenied?: InteractionDenial };
    assertSessionGeneration(generation);
    // Hosting platforms answer some failures (too large, overloaded) with a plain page, not our JSON.
    const fallback =
      res.status === 413
        ? "That file is too large."
        : res.status === 429
          ? "Too many requests, wait a moment and try again."
          : res.status >= 500
            ? "The server had a problem. Try again in a moment."
            : "Something went wrong";
    const known: Record<string, string> = {
      "Invalid input": "Проверьте введённые данные.",
      "Опрос завершён": "Опрос завершён",
      "Дата и время завершения опроса должны быть в будущем": "Выберите будущую дату и время завершения опроса.",
      "Сначала отмените предыдущий голос": "Сначала отмените предыдущий голос",
      "Отмена голоса недоступна": "Отмена голоса недоступна",
      "Только автор может завершить опрос": "Только автор может завершить опрос",
      "Список голосовавших недоступен": "Список голосовавших недоступен",
      "Опрос изменился": "Опрос изменился. Обновите страницу.",
      "Нельзя заблокировать владельца группы или себя": "Нельзя заблокировать владельца группы или себя",
      "Только владелец может заблокировать управляющего": "Только владелец может заблокировать управляющего",
      "Срок бана должен быть в будущем": "Срок бана должен быть в будущем",
      "Set test access credentials first": "Сначала задайте логин и пароль тестового доступа.",
      "Invalid email or password": "Неверный адрес почты или пароль.",
      "Email confirmation required": "Подтвердите почту. Мы отправили новую ссылку на ваш адрес.",
      "Captcha required": "Введите код с картинки, чтобы зарегистрироваться.",
      "Invalid or expired captcha": "Код неверный или устарел. Введите код с новой картинки.",
      "Current password is incorrect": "Текущий пароль указан неверно.",
      "Email delivery is unavailable": "Отправка писем сейчас недоступна. Попробуйте позже.",
      "This link is invalid or has expired": "Ссылка недействительна или срок её действия истёк.",
      "The new email is the same as the current one": "Укажите адрес, отличный от текущего.",
      "Cancel your renewing subscription before deleting your account": "Отмените продление подписки в разделе Plus, затем повторите удаление.",
      "Email or username is already taken": "Этот адрес почты или имя пользователя уже заняты.",
      "Username is already taken": "Этот ID профиля уже занят.",
      "That community address is already taken": "Этот адрес группы уже занят.",
      "Public address changed. Refresh the list and try again.": "Адрес уже изменился или запись недоступна. Обновите список и попробуйте снова.",
      "Email is already taken": "Этот адрес почты уже занят.",
      "Registration is temporarily unavailable": "Регистрация на сайте временно недоступна.",
      "This account has been suspended": "Этот аккаунт заблокирован.",
      "No session": "Войдите в аккаунт.",
      "Session expired": "Срок сеанса истёк. Войдите снова.",
      "Wallpaper name is required": "Введите название фона.",
      "Wallpaper name is too long": "Название фона слишком длинное.",
      "Display name is required": "Введите отображаемый ник.",
      "Display name is too long": "Отображаемый ник слишком длинный.",
      "Invalid display name": "В нике есть недопустимые символы.",
      "Invalid font file": "Не удалось прочитать файл шрифта.",
      "Font must be 2 MB or smaller": "Размер шрифта не должен превышать 2 МБ.",
      "Wallpaper not found": "Фон не найден.",
      "You already reported this wallpaper": "Вы уже отправили жалобу на этот фон.",
      "Only PNG, JPEG, GIF and WebP images are allowed": "Выберите изображение PNG, JPEG, GIF или WebP.",
      "Post not found": "Запись не найдена.",
      "Comment not found": "Комментарий не найден.",
      "Invalid feedback export period": "Укажите корректный период выгрузки.",
      "Invalid feedback community ID": "Выберите группу для выгрузки.",
      "Feedback community not found": "Группа для выгрузки не найдена.",
      "Feedback export is too large": "Выгрузка слишком большая. Выберите период покороче.",
      "The editing period has expired or you are not the uploader": "Изменить название может только загрузивший трек в течение пяти минут после загрузки.",
      "You can't message this account": "В этот аккаунт нельзя отправить сообщение.",
      "Community not found": "Группа не найдена.",
      "Insufficient community permissions": "У вас недостаточно прав в этой группе.",
      "Community settings changed. Try again.": "Настройки группы изменились. Попробуйте ещё раз.",
      "You cannot edit this community's appearance": "У вашей роли нет доступа к оформлению группы.",
      "You cannot publish in this community": "У вашей роли нет права публиковать записи в этой группе.",
      "You cannot edit this community post": "У вашей роли нет права редактировать эту запись.",
      "You cannot delete this community post": "У вашей роли нет права удалять эту запись.",
      "The community owner cannot be removed": "Владелец может выйти только после передачи владения.",
      "Only the owner can remove a community manager": "Исключать управляющих может только владелец.",
      "Choose another member of the community": "Выберите другого участника группы.",
      "Community member not found": "Участник больше не состоит в группе.",
      "Enter the community address to confirm": "Введите адрес группы для подтверждения.",
      "Choose an active community member": "Выберите действующего участника группы.",
      "Write something or attach a file": "Напишите текст или добавьте вложение.",
      "This post changed. Refresh and try again.": "Запись изменилась. Обновите страницу и попробуйте ещё раз.",
      "Join this community to post in it": "Вступите в группу, чтобы публиковать записи.",
      "You can only delete your own posts": "Вы можете удалять только свои записи.",
      "You can only delete your own wallpaper within five minutes of publishing": "Удалить можно только свой фон в течение пяти минут после загрузки.",
      "Not found": "Запрошенные данные не найдены.",
      "Invalid JSON": "Не удалось обработать запрос.",
      "Invalid request": "Не удалось обработать запрос.",
      "Invalid or expired access token": "Срок сеанса истёк. Войдите снова.",
      "Выберите файл рамки до 5 МБ.": "Выберите файл рамки до 5 МБ.",
      "Выберите статичный PNG, WebP или GIF.": "Выберите статичный PNG, WebP или GIF.",
      "Нужна квадратная рамка до 1024 × 1024 пикселей и до 100 кадров.": "Нужна квадратная рамка до 1024 × 1024 пикселей и до 100 кадров.",
      "У рамки должен быть прозрачный фон.": "У рамки должен быть прозрачный фон.",
      "У каждого кадра должен быть прозрачный фон.": "У каждого кадра должен быть прозрачный фон.",
      "Рамка полностью прозрачна.": "Рамка полностью прозрачна.",
      "Не удалось прочитать рамку. Проверьте формат, размеры и количество кадров.": "Не удалось прочитать рамку. Проверьте формат, размеры и количество кадров.",
      "Обработка рамок занята. Попробуйте ещё раз.": "Обработка рамок занята. Попробуйте ещё раз.",
      "Рамка изменилась. Обновите страницу.": "Рамка изменилась. Обновите страницу.",
      "Рамка уже снята.": "Рамка уже снята.",
      "Вы уже пожаловались на эту рамку.": "Вы уже пожаловались на эту рамку.",
      "Рамка или права изменились. Обновите страницу.": "Рамка или права изменились. Обновите страницу.",
      "Жалоба уже рассмотрена.": "Жалоба уже рассмотрена.",
      "Invalid animation crop": "Не удалось применить кадр. Выберите область заново.",
      "Animation processing busy": "Сервер обрабатывает другие анимации. Попробуйте ещё раз через несколько секунд.",
      "Animation too large to crop": "Слишком большая анимация. Выберите файл короче или меньшего разрешения.",
      "Cropped animation exceeds 10 MB": "После обрезки анимация превышает 10 МБ.",
      "Could not crop animation": "Не удалось кадрировать анимацию. Попробуйте файл меньшего размера.",
      "Invalid GIF crop": "Не удалось применить кадр. Выберите область заново.",
      "GIF processing busy": "Обработка GIF занята. Попробуйте ещё раз через несколько секунд.",
      "GIF too large to crop": "Слишком большая анимация. Выберите GIF короче или меньшего разрешения.",
      "Cropped GIF exceeds 10 MB": "После обрезки GIF превышает 10 МБ.",
      "Could not crop GIF": "Не удалось кадрировать GIF. Попробуйте файл меньшего размера.",
      "Image must be 10 MB or smaller": "Размер изображения не должен превышать 10 МБ.",
      "Too many requests, slow down.": "Слишком много запросов. Попробуйте позже.",
      "Too many attempts, try again later.": "Слишком много попыток. Попробуйте позже.",
    };
    const safe = (data.error && known[data.error]) ||
      (options.method === "POST" && path.endsWith("/poll") && res.status === 404 && data.error?.startsWith("Route not found:") ? "Сервер пока не поддерживает опросы. Обновите API и повторите отправку." : "") ||
      (path === "/auth/register" && res.status === 409 ? "Этот адрес почты или ID профиля уже заняты." : "") ||
      (res.status === 413 ? "Файл слишком большой." : res.status === 429 ? "Слишком много запросов. Попробуйте позже." : `Не удалось выполнить запрос (код ${res.status}).`);
    if (data.restriction?.kind === "account" && !path.startsWith("/auth/")) {
      window.dispatchEvent(new CustomEvent("account-restricted", { detail: data.restriction }));
    }
    if (data.interactionDenied) {
      showInteractionDenial(data.interactionDenied);
      throw new ApiError(res.status, interactionText(data.interactionDenied), data.error, undefined, data.interactionDenied);
    }
    const wait = res.status === 429 ? retrySeconds(res, maxRateLimitWindowSeconds) : undefined;
    throw new ApiError(res.status, data.restriction ? restrictionText(data.restriction) : wait
      ? `Слишком много запросов. Повторите через ${waitText(wait)}` : safe, data.error ?? fallback, data.restriction);
  }
  const body = await res.text();
  assertSessionGeneration(generation);
  options.onUploadProgress?.(100);
  return body ? JSON.parse(body) as T : undefined as T;
}

/** Builds "/path?a=1&b=2", skipping undefined or empty values. */
export function withQuery(path: string, params: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) query.set(key, value);
  }
  const qs = query.toString();
  return qs ? `${path}?${qs}` : path;
}

export { refresh as tryRefresh };
export { BASE as API_BASE };
