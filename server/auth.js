/**
 * Authentication and in-memory session primitives for the WS1 skeleton.
 * WS1 keeps sessions in memory; the router-side implementation will need a
 * bounded, restart-aware store, which remains owner-gated hardware work.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

function digest(value) {
  return createHash("sha256").update(String(value), "utf8").digest();
}

export function createPasswordAuthenticator({ username, password } = {}) {
  const configured =
    typeof username === "string" &&
    username.length > 0 &&
    typeof password === "string" &&
    password.length > 0;

  const expectedUser = configured ? digest(username) : null;
  const expectedPassword = configured ? digest(password) : null;

  return {
    configured,
    verify(candidateUser, candidatePassword) {
      if (!configured) return false;
      if (
        typeof candidateUser !== "string" ||
        typeof candidatePassword !== "string"
      ) {
        return false;
      }
      const userMatches = timingSafeEqual(digest(candidateUser), expectedUser);
      const passwordMatches = timingSafeEqual(
        digest(candidatePassword),
        expectedPassword,
      );
      return userMatches && passwordMatches;
    },
  };
}

export function createSessionStore({
  ttlMs = 30 * 60 * 1000,
  now = () => Date.now(),
  randomBytesFn = randomBytes,
} = {}) {
  const sessions = new Map();

  const issue = (user) => {
    const token = randomBytesFn(32).toString("base64url");
    const csrfToken = randomBytesFn(32).toString("base64url");
    const expiresAt = now() + ttlMs;
    sessions.set(token, { user, csrfToken, expiresAt });
    return { user, token, csrfToken, expiresAt };
  };

  const resolve = (token) => {
    if (typeof token !== "string" || token === "") return null;
    const entry = sessions.get(token);
    if (!entry) return null;
    if (entry.expiresAt <= now()) {
      sessions.delete(token);
      return null;
    }
    return {
      token,
      user: entry.user,
      csrfToken: entry.csrfToken,
      expiresAt: entry.expiresAt,
    };
  };

  const destroy = (token) => {
    if (typeof token === "string") sessions.delete(token);
  };

  const clear = () => sessions.clear();
  const size = () => sessions.size;

  return { issue, resolve, destroy, clear, size };
}

export function tokenEquals(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
