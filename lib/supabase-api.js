"use strict";

const crypto = require("node:crypto");
const { createClient } = require("@supabase/supabase-js");

const SESSION_COOKIE = "quicksum_session";
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const MAX_BODY_BYTES = 16 * 1024;
const OPERATIONS = ["add", "subtract", "multiply", "divide"];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function userFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    grade: row.grade,
    createdAt: row.created_at,
  };
}

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(value));
}

function setSecurityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  );
}

function readCookie(request, name) {
  const cookies = request.headers.cookie || "";
  const prefix = `${name}=`;
  const cookie = cookies.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return cookie ? cookie.slice(prefix.length) : "";
}

function isProduction() {
  return process.env.NODE_ENV === "production";
}

function setSessionCookie(response, token) {
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}${isProduction() ? "; Secure" : ""}`,
  );
}

function clearSessionCookie(response) {
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isProduction() ? "; Secure" : ""}`,
  );
}

function parseJsonBody(value) {
  let body = value;
  if (Buffer.isBuffer(body)) body = body.toString("utf8");
  if (typeof body === "string") {
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) throw new HttpError(413, "Request is too large.");
    try {
      body = JSON.parse(body);
    } catch {
      throw new HttpError(400, "Request body must be valid JSON.");
    }
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Request body must be a JSON object.");
  }
  if (Buffer.byteLength(JSON.stringify(body), "utf8") > MAX_BODY_BYTES) {
    throw new HttpError(413, "Request is too large.");
  }
  return body;
}

async function readJson(request) {
  const contentType = request.headers["content-type"] || "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "Send this request as JSON.");
  }

  if (request.body !== undefined) return parseJsonBody(request.body);

  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_BODY_BYTES) throw new HttpError(413, "Request is too large.");
    chunks.push(chunk);
  }
  return parseJsonBody(Buffer.concat(chunks));
}

function requireDatabaseResult(result) {
  if (result.error) throw result.error;
  return result.data;
}

async function userById(database, userId) {
  const result = await database
    .from("math_gym_profiles")
    .select("id,name,email,grade,created_at")
    .eq("id", userId)
    .maybeSingle();
  return requireDatabaseResult(result);
}

function profileFromAuthUser(authUser) {
  const metadata = authUser.user_metadata || {};
  const firstLastName = [metadata.first_name, metadata.last_name].filter(Boolean).join(" ").trim();
  const name = [
    metadata.name,
    metadata.full_name,
    metadata.display_name,
    firstLastName,
    authUser.email?.split("@")[0],
  ].find((candidate) => typeof candidate === "string" && candidate.trim());
  const requestedGrade = Number(metadata.grade);
  return {
    id: authUser.id,
    name: (name || "Student").trim().slice(0, 60),
    email: authUser.email,
    grade: Number.isInteger(requestedGrade) && requestedGrade >= 1 && requestedGrade <= 8 ? requestedGrade : 5,
    created_at: authUser.created_at || new Date().toISOString(),
  };
}

async function ensureProfile(database, authUser) {
  const current = await userById(database, authUser.id);
  if (current) return current;

  const inserted = await database
    .from("math_gym_profiles")
    .insert(profileFromAuthUser(authUser))
    .select("id,name,email,grade,created_at")
    .single();
  if (inserted.error?.code === "23505") {
    const raced = await userById(database, authUser.id);
    if (raced) return raced;
  }
  return requireDatabaseResult(inserted);
}

function authFailure(error, flow) {
  if (flow === "signup" && ["user_already_exists", "email_exists"].includes(error.code)) {
    throw new HttpError(409, "An account with that email already exists.");
  }
  if (flow === "login" && error.code === "email_not_confirmed") {
    throw new HttpError(403, "Please verify your email address before signing in.");
  }
  if (flow === "login") throw new HttpError(401, "Email or password is incorrect.");
  throw new HttpError(400, "Could not create your account. Check your details and try again.");
}

async function readSession(request, database) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!/^[a-f0-9]{64}$/i.test(token)) return null;

  const result = await database
    .from("math_gym_sessions")
    .select("user_id")
    .eq("token_hash", hashToken(token))
    .gt("expires_at", Date.now())
    .maybeSingle();
  const session = requireDatabaseResult(result);
  if (!session) return null;

  const row = await userById(database, session.user_id);
  return row ? { user: userFromRow(row), tokenHash: hashToken(token) } : null;
}

async function requireSession(request, database) {
  const session = await readSession(request, database);
  if (!session) throw new HttpError(401, "Please sign in to continue.");
  return session;
}

async function createSession(database, userId, response) {
  const token = crypto.randomBytes(32).toString("hex");
  const result = await database.from("math_gym_sessions").insert({
    token_hash: hashToken(token),
    user_id: userId,
    expires_at: Date.now() + SESSION_MAX_AGE_SECONDS * 1000,
  });
  requireDatabaseResult(result);
  setSessionCookie(response, token);
}

function validGrade(value) {
  return Number.isInteger(value) && value >= 1 && value <= 8;
}

async function handleApi(request, response, pathname, databaseClient, authClient) {
  if (request.method === "GET" && pathname === "/api/me") {
    const session = await readSession(request, databaseClient);
    sendJson(response, 200, { user: session ? session.user : null });
    return;
  }

  if (request.method === "POST" && pathname === "/api/signup") {
    const body = await readJson(request);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const grade = Number(body.grade);

    if (name.length < 1 || name.length > 60) throw new HttpError(400, "Enter a name between 1 and 60 characters.");
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Enter a valid email address.");
    if (password.length < 8 || password.length > 128) throw new HttpError(400, "Password must be 8 to 128 characters.");
    if (!validGrade(grade)) throw new HttpError(400, "Choose an active grade from 1 to 8.");

    const result = await authClient.auth.signUp({
      email,
      password,
      options: { data: { name, grade } },
    });
    if (result.error) authFailure(result.error, "signup");
    const authUser = result.data.user;
    if (!authUser) throw new Error("Supabase Auth returned no user after sign-up.");
    const profile = await ensureProfile(databaseClient, authUser);
    if (result.data.session) await createSession(databaseClient, profile.id, response);
    sendJson(response, result.data.session ? 201 : 202, {
      user: result.data.session ? userFromRow(profile) : null,
      confirmationRequired: !result.data.session,
    });
    return;
  }

  if (request.method === "POST" && pathname === "/api/login") {
    const body = await readJson(request);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (email.length > 254 || password.length < 1 || password.length > 128) {
      throw new HttpError(400, "Enter your email and password.");
    }

    const result = await authClient.auth.signInWithPassword({ email, password });
    if (result.error) authFailure(result.error, "login");
    const profile = await ensureProfile(databaseClient, result.data.user);
    await createSession(databaseClient, profile.id, response);
    sendJson(response, 200, { user: userFromRow(profile) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/logout") {
    const token = readCookie(request, SESSION_COOKIE);
    if (/^[a-f0-9]{64}$/i.test(token)) {
      const result = await databaseClient.from("math_gym_sessions").delete().eq("token_hash", hashToken(token));
      requireDatabaseResult(result);
    }
    clearSessionCookie(response);
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "PATCH" && pathname === "/api/profile") {
    const session = await requireSession(request, databaseClient);
    const body = await readJson(request);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const grade = Number(body.grade);
    if (name.length < 1 || name.length > 60) throw new HttpError(400, "Enter a name between 1 and 60 characters.");
    if (!validGrade(grade)) throw new HttpError(400, "Choose an active grade from 1 to 8.");

    const result = await databaseClient
      .from("math_gym_profiles")
      .update({ name, grade })
      .eq("id", session.user.id)
      .select("id,name,email,grade,created_at")
      .single();
    const row = requireDatabaseResult(result);
    sendJson(response, 200, { user: userFromRow(row) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/rounds") {
    const session = await requireSession(request, databaseClient);
    const body = await readJson(request);
    const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
    const score = Number(body.score);
    const attempted = Number(body.attempted);
    const grade = Number(body.grade);
    const durationSeconds = Number(body.durationSeconds);
    const bestStreak = Number(body.bestStreak);
    const operationBreakdown = body.operationBreakdown;

    if (!/^[a-f0-9-]{36}$/i.test(idempotencyKey)) throw new HttpError(400, "This round could not be saved. Please try again.");
    if (!Number.isInteger(score) || !Number.isInteger(attempted) || score < 0 || attempted < score || attempted > 10000) {
      throw new HttpError(400, "Round score is invalid.");
    }
    if (!validGrade(grade) || !Number.isInteger(durationSeconds) || durationSeconds < 0 || durationSeconds > 60) {
      throw new HttpError(400, "Round details are invalid.");
    }
    if (!Number.isInteger(bestStreak) || bestStreak < 0 || bestStreak > score) {
      throw new HttpError(400, "Round streak is invalid.");
    }
    if (!operationBreakdown || typeof operationBreakdown !== "object" || Array.isArray(operationBreakdown)) {
      throw new HttpError(400, "Operation results are invalid.");
    }

    let operationAttempts = 0;
    let operationCorrect = 0;
    for (const operation of OPERATIONS) {
      const result = operationBreakdown[operation];
      if (!result || !Number.isInteger(result.attempted) || !Number.isInteger(result.correct) ||
          result.attempted < 0 || result.correct < 0 || result.correct > result.attempted) {
        throw new HttpError(400, "Operation results are invalid.");
      }
      operationAttempts += result.attempted;
      operationCorrect += result.correct;
    }
    if (operationAttempts !== attempted || operationCorrect !== score) {
      throw new HttpError(400, "Operation results do not match the round score.");
    }

    const result = await databaseClient.from("math_gym_practice_rounds").upsert({
      idempotency_key: idempotencyKey,
      user_id: session.user.id,
      grade,
      score,
      attempted,
      duration_seconds: durationSeconds,
      completed_at: new Date().toISOString(),
      best_streak: bestStreak,
      operation_breakdown: operationBreakdown,
    }, { onConflict: "idempotency_key", ignoreDuplicates: true });
    requireDatabaseResult(result);
    sendJson(response, 201, { ok: true });
    return;
  }

  if (request.method === "GET" && pathname === "/api/progress") {
    const session = await requireSession(request, databaseClient);
    const result = await databaseClient.rpc("get_math_gym_progress", { requested_user_id: session.user.id });
    sendJson(response, 200, requireDatabaseResult(result));
    return;
  }

  throw new HttpError(404, "That API endpoint was not found.");
}

function createApiHandler(databaseFactory = createClient, authClientFactory = createClient) {
  return async function apiHandler(request, response) {
    setSecurityHeaders(response);
    try {
      const pathname = new URL(request.url, "http://localhost").pathname;
      const apiUrl = process.env.SUPABASE_URL;
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      const anonKey = process.env.SUPABASE_ANON_KEY;
      if (!apiUrl || !serviceKey || !anonKey) {
        throw new Error("SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY must be configured.");
      }
      const databaseClient = databaseFactory(apiUrl, serviceKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const authClient = authClientFactory(apiUrl, anonKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      await handleApi(request, response, pathname, databaseClient, authClient);
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      console.error("API request failed:", error);
      if (!response.headersSent) sendJson(response, 500, { error: "Something went wrong. Please try again." });
      else response.end();
    }
  };
}

module.exports = createApiHandler();
module.exports.createApiHandler = createApiHandler;
