import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { Response } from "express";
import type { AuthResponse, LoginInput, RegisterInput } from "@commune/shared";
import { env } from "../config/env.js";
import { RefreshToken } from "../models/RefreshToken.js";
import { ensureRegistrationUsernameIndex, User, usernameTaken } from "../models/User.js";
import { assertAccountAllowed } from "./restrictions.js";
import { AppError, conflict, isDuplicateKey, unauthorized } from "../utils/errors.js";
import { toAccountUser } from "../utils/serializers.js";
import { verifyGoogleIdToken, type GoogleProfile } from "./googleAuth.js";
import { sendVerificationEmail } from "./accountService.js";
import { generateRefreshToken, hashToken, signAccessToken } from "../utils/tokens.js";
import { restoreAccountOnLogin } from "./accountDeletion.js";
import { assertRegistrationOpen, readRateLimitSettings } from "./rateLimitSettings.js";

export const REFRESH_COOKIE = "commune_rt";
const COOKIE_PATH = "/api/auth";
const refreshLifetimeMs = env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
const refreshRetryWindowMs = 90_000;
// Used to keep login timing similar whether or not the email exists.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 12);

const refreshCookieOptions = {
  httpOnly: true,
  secure: env.COOKIE_SECURE,
  sameSite: "lax" as const,
  path: COOKIE_PATH,
};

function setRefreshCookie(res: Response, token: string, remainingMs = refreshLifetimeMs) {
  res.cookie(REFRESH_COOKIE, token, {
    ...refreshCookieOptions,
    maxAge: remainingMs,
  });
}

export function clearRefreshCookie(res: Response) {
  res.clearCookie(REFRESH_COOKIE, refreshCookieOptions);
}

function sessionResponse(user: Parameters<typeof toAccountUser>[0]): AuthResponse {
  return {
    user: toAccountUser(user),
    accessToken: signAccessToken(user._id.toString(), user.sessionVersion ?? 0),
  };
}

async function issueSession(res: Response, user: Parameters<typeof toAccountUser>[0]) {
  const { token, hash } = generateRefreshToken();
  await RefreshToken.create({
    user: user._id,
    tokenHash: hash,
    sessionVersion: user.sessionVersion ?? 0,
    expiresAt: new Date(Date.now() + refreshLifetimeMs),
  });
  setRefreshCookie(res, token);
  return sessionResponse(user);
}

export async function issueVerifiedRegistrationSession(res: Response, userId: unknown) {
  const user = await User.findById(userId);
  if (!user || user.deletionExpiresAt || user.anonymizedAt || !user.emailVerified) throw unauthorized("Account not found");
  assertAccountAllowed(user);
  return issueSession(res, user);
}

export async function register(input: RegisterInput) {
  if (env.NODE_ENV === "production" && !env.RESEND_API_KEY) throw new AppError(503, "Email delivery is unavailable");
  const [takenUsername, takenEmail] = await Promise.all([usernameTaken(input.username), User.exists({ email: input.email })]);
  if (takenUsername) throw conflict("Username is already taken");
  if (takenEmail) throw conflict("Email is already taken");

  await ensureRegistrationUsernameIndex();
  const passwordHash = await bcrypt.hash(input.password, 12);
  const user = await User.create({
    username: input.username,
    registrationUsernameProtected: true,
    email: input.email,
    passwordHash,
    registrationPending: true,
  }).catch((error: unknown) => {
    if (isDuplicateKey(error, "username")) throw conflict("Username is already taken");
    if (isDuplicateKey(error, "email")) throw conflict("Email is already taken");
    throw error;
  });
  await sendVerificationEmail(user);
  return { verificationRequired: true };
}

const MAX_FAILED_LOGINS = 8;
const LOCK_MS = 15 * 60 * 1000;

/** Counts a wrong password in the database (works across serverless instances) and locks after too many. */
async function recordFailedLogin(userId: unknown) {
  const updated = await User.findOneAndUpdate(
    { _id: userId },
    { $inc: { failedLogins: 1 } },
    { new: true },
  ).select("+failedLogins");
  if (updated && (updated.failedLogins ?? 0) >= MAX_FAILED_LOGINS) {
    await User.updateOne(
      { _id: userId },
      { $set: { failedLogins: 0, lockUntil: new Date(Date.now() + LOCK_MS) } },
    );
  }
}

export async function login(input: LoginInput, res: Response) {
  const user = await User.findOne({ email: input.email }).select(
    "+passwordHash +failedLogins +lockUntil",
  );
  const locked = Boolean(user?.lockUntil && user.lockUntil.getTime() > Date.now());
  // Always compare, even for unknown or locked accounts, so timing reveals nothing.
  const ok = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || locked || !ok) {
    if (user && !locked) await recordFailedLogin(user._id);
    // The same answer in every case, so it cannot be used to find out which emails exist or
    // which accounts are locked.
    throw unauthorized("Invalid email or password");
  }
  if ((user.failedLogins ?? 0) > 0 || user.lockUntil) {
    await User.updateOne({ _id: user._id }, { $set: { failedLogins: 0, lockUntil: null } });
  }
  // Checked after the password so the message can't be used to discover which emails exist.
  assertAccountAllowed(user);
  if (user.registrationPending && !user.emailVerified) {
    await sendVerificationEmail(user);
    throw new AppError(403, "Email confirmation required");
  }
  await restoreAccountOnLogin(user);
  return issueSession(res, user);
}

function refreshTokenFilter(tokenHash: string, now: Date) {
  return {
    expiresAt: { $gt: now },
    $or: [{ tokenHash }, { "previous.tokenHash": tokenHash, "previous.until": { $gt: now } }],
  };
}

export async function findRefreshSession(presented: string | undefined) {
  if (!presented) throw unauthorized("No session");
  return RefreshToken.findOne(refreshTokenFilter(hashToken(presented), new Date())).lean();
}

export type RefreshSession = NonNullable<Awaited<ReturnType<typeof findRefreshSession>>>;

/** Rotate atomically. Only the original attempt may recover an undelivered successor. */
export async function refresh(session: RefreshSession | null, presented: string | undefined, attempt: string | undefined, res: Response) {
  if (!session || !presented) throw unauthorized("Session expired");
  const user = await User.findById(session.user);
  if (!user || user.deletionExpiresAt || user.anonymizedAt) {
    clearRefreshCookie(res);
    throw unauthorized("Session expired");
  }
  assertAccountAllowed(user);
  if ((session.sessionVersion ?? 0) !== (user.sessionVersion ?? 0)) {
    clearRefreshCookie(res);
    throw unauthorized("Session expired");
  }
  const now = new Date();
  const tokenHash = hashToken(presented);
  const attemptHash = attempt && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(attempt) ? hashToken(attempt) : undefined;
  const token = attemptHash
    ? crypto.createHmac("sha384", env.JWT_ACCESS_SECRET).update("bubble:refresh:v1:").update(tokenHash).update(attemptHash).digest("hex")
    : generateRefreshToken().token;
  const nextHash = hashToken(token);
  if (session.tokenHash === tokenHash) {
    const updated = await RefreshToken.updateOne({ _id: session._id, tokenHash, expiresAt: { $gt: now } }, {
      $set: { tokenHash: nextHash, expiresAt: new Date(now.getTime() + refreshLifetimeMs),
        previous: { tokenHash, attemptHash, until: new Date(now.getTime() + refreshRetryWindowMs) } },
    });
    if (updated.matchedCount) {
      setRefreshCookie(res, token);
      return sessionResponse(user);
    }
  }
  const current = await RefreshToken.findOne({ _id: session._id, "previous.tokenHash": tokenHash,
    "previous.until": { $gt: new Date() }, expiresAt: { $gt: new Date() } }).lean();
  if (!current) throw unauthorized("Session expired");
  if (!attemptHash || current.previous?.attemptHash !== attemptHash || current.tokenHash !== nextHash) {
    throw conflict("Refresh already rotated");
  }
  setRefreshCookie(res, token, current.expiresAt.getTime() - Date.now());
  return sessionResponse(user);
}

export async function logout(presented: string | undefined, res: Response) {
  if (presented) await RefreshToken.deleteOne(refreshTokenFilter(hashToken(presented), new Date()));
  clearRefreshCookie(res);
}

/** Accounts created with Google get a random password nobody knows, so password login is off. */
const randomPasswordHash = () => bcrypt.hash(crypto.randomBytes(32).toString("hex"), 12);

async function createGoogleAccount(profile: GoogleProfile) {
  const { registrationClosed } = await readRateLimitSettings();
  assertRegistrationOpen(registrationClosed);
  await ensureRegistrationUsernameIndex();
  const passwordHash = await randomPasswordHash();
  const raw = profile.name ?? profile.email.split("@")[0] ?? "";
  let base = raw
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9_]/g, "")
    .slice(0, 16);
  if (base.length < 3) base = "user";
  for (let attempt = 0; attempt < 7; attempt++) {
    const username = attempt === 0 ? base : `${base}${crypto.randomBytes(4).toString("hex")}`;
    if (await usernameTaken(username)) continue;
    try {
      return await User.create({
        username,
        registrationUsernameProtected: true,
        email: profile.email,
        passwordHash,
        googleId: profile.sub,
        emailVerified: true,
      });
    } catch (error) {
      if (!isDuplicateKey(error, "username")) throw error;
    }
  }
  throw conflict("Username is already taken");
}

/** Sign in, or sign up, with a Google ID token. */
export async function loginWithGoogle(credential: string, res: Response) {
  if (!env.GOOGLE_CLIENT_ID) throw new AppError(503, "Google sign-in is not set up");
  const google = await verifyGoogleIdToken(credential);

  let user = await User.findOne({ googleId: google.sub });
  if (!user) {
    const existing = await User.findOne({ email: google.email });
    if (existing) {
      if (existing.deletionExpiresAt || existing.anonymizedAt) throw unauthorized("Invalid email or password");
      existing.googleId = google.sub;
      if (!existing.emailVerified) {
        // Someone may have registered this address with a password before its real owner
        // arrived. Google just proved ownership, so cancel any password and sessions that
        // were set up without that proof.
        existing.passwordHash = await randomPasswordHash();
        existing.emailVerified = true;
        existing.sessionVersion = (existing.sessionVersion ?? 0) + 1;
        existing.credentialsChangedAt = new Date();
        existing.pendingEmail = undefined;
        await RefreshToken.deleteMany({ user: existing._id });
      }
      await existing.save();
      user = existing;
    } else {
      user = await createGoogleAccount(google);
    }
  }
  assertAccountAllowed(user);
  await restoreAccountOnLogin(user);
  return issueSession(res, user);
}
