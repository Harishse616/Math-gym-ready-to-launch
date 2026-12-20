"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const SESSION_COOKIE = "quicksum_session";
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const SESSION_MAX_AGE_MS = SESSION_MAX_AGE_SECONDS * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const STATIC_FILES = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/login.html", "login.html"],
  ["/signup.html", "signup.html"],
  ["/progress.html", "progress.html"],
  ["/profile.html", "profile.html"],
  ["/styles.css", "styles.css"],
  ["/app.js", "app.js"],
  ["/question-bank.js", "question-bank.js"],
  ["/practice.js", "practice.js"],
  ["/auth.js", "auth.js"],
  ["/progress.js", "progress.js"],
  ["/profile.js", "profile.js"],
]);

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

function readCookie(request, name) {
  const cookies = request.headers.cookie || "";
  const prefix = `${name}=`;
  const cookie = cookies.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return cookie ? cookie.slice(prefix.length) : "";
}

function cookieOptions() {
  const secure = process.env.COOKIE_SECURE === "true" || process.env.NODE_ENV === "production";
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`;
}

function setSessionCookie(response, token) {
  response.setHeader("Set-Cookie", `${SESSION_COOKIE}=${token}; ${cookieOptions()}`);
}

function clearSessionCookie(response) {
  const secure = process.env.COOKIE_SECURE === "true" || process.env.NODE_ENV === "production";
  response.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`);
}

function readSession(request, database) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!/^[a-f0-9]{64}$/i.test(token)) return null;

  const row = database.prepare(`
    SELECT users.id, users.name, users.email, users.grade, users.created_at
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).get(hashToken(token), Date.now());
  return row ? { user: userFromRow(row), tokenHash: hashToken(token) } : null;
}

async function readJson(request) {
  const contentType = request.headers["content-type"] || "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "Send this request as JSON.");
  }

  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_BODY_BYTES) throw new HttpError(413, "Request is too large.");
    chunks.push(chunk);
  }

  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body must be valid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "Request body must be a JSON object.");
  }
  return value;
}

function requireSession(request, database) {
  const session = readSession(request, database);
  if (!session) throw new HttpError(401, "Please sign in to continue.");
  return session;
}

function createSession(database, userId, response) {
  const token = crypto.randomBytes(32).toString("hex");
  database.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(hashToken(token), userId, Date.now() + SESSION_MAX_AGE_MS);
  setSessionCookie(response, token);
}

function validGrade(value) {
  return Number.isInteger(value) && value >= 1 && value <= 8;
}

async function handleApi(request, response, pathname, database) {
  if (request.method === "GET" && pathname === "/api/me") {
    const session = readSession(request, database);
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
    if (database.prepare("SELECT id FROM users WHERE email = ?").get(email)) {
      throw new HttpError(409, "An account with that email already exists.");
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = crypto.scryptSync(password, salt, 64).toString("hex");
    let result;
    try {
      result = database.prepare(`
        INSERT INTO users (name, email, password_salt, password_hash, grade, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(name, email, salt, passwordHash, grade, new Date().toISOString());
    } catch (error) {
      if (error.code === "ERR_SQLITE_CONSTRAINT_UNIQUE") {
        throw new HttpError(409, "An account with that email already exists.");
      }
      throw error;
    }

    createSession(database, Number(result.lastInsertRowid), response);
    const row = database.prepare("SELECT id, name, email, grade, created_at FROM users WHERE id = ?")
      .get(Number(result.lastInsertRowid));
    sendJson(response, 201, { user: userFromRow(row) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/login") {
    const body = await readJson(request);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (email.length > 254 || password.length < 1 || password.length > 128) {
      throw new HttpError(400, "Enter your email and password.");
    }

    const row = database.prepare(`
      SELECT id, name, email, password_salt, password_hash, grade, created_at
      FROM users WHERE email = ?
    `).get(email);
    const salt = row ? row.password_salt : "quicksum-invalid-user-salt";
    const expectedHash = row ? row.password_hash : crypto.scryptSync("invalid-user-password", salt, 64).toString("hex");
    const actualHash = crypto.scryptSync(password, salt, 64);
    const matches = row && crypto.timingSafeEqual(actualHash, Buffer.from(expectedHash, "hex"));
    if (!matches) throw new HttpError(401, "Email or password is incorrect.");

    createSession(database, row.id, response);
    sendJson(response, 200, { user: userFromRow(row) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/logout") {
    const token = readCookie(request, SESSION_COOKIE);
    if (/^[a-f0-9]{64}$/i.test(token)) {
      database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    }
    clearSessionCookie(response);
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "PATCH" && pathname === "/api/profile") {
    const session = requireSession(request, database);
    const body = await readJson(request);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const grade = Number(body.grade);
    if (name.length < 1 || name.length > 60) throw new HttpError(400, "Enter a name between 1 and 60 characters.");
    if (!validGrade(grade)) throw new HttpError(400, "Choose an active grade from 1 to 8.");

    database.prepare("UPDATE users SET name = ?, grade = ? WHERE id = ?")
      .run(name, grade, session.user.id);
    const row = database.prepare("SELECT id, name, email, grade, created_at FROM users WHERE id = ?")
      .get(session.user.id);
    sendJson(response, 200, { user: userFromRow(row) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/rounds") {
    const session = requireSession(request, database);
    const body = await readJson(request);
    const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
    const score = Number(body.score);
    const attempted = Number(body.attempted);
    const grade = Number(body.grade);
    const durationSeconds = Number(body.durationSeconds);
    const bestStreak = Number(body.bestStreak);
    const allowedOperations = ["add", "subtract", "multiply", "divide"];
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
    for (const operation of allowedOperations) {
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

    database.prepare(`
      INSERT INTO practice_rounds
        (idempotency_key, user_id, grade, score, attempted, duration_seconds, completed_at,
         best_streak, operation_breakdown)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(idempotency_key) DO NOTHING
    `).run(
      idempotencyKey,
      session.user.id,
      grade,
      score,
      attempted,
      durationSeconds,
      new Date().toISOString(),
      bestStreak,
      JSON.stringify(operationBreakdown),
    );
    sendJson(response, 201, { ok: true });
    return;
  }

  if (request.method === "GET" && pathname === "/api/progress") {
    const session = requireSession(request, database);
    const userId = session.user.id;
    const totals = database.prepare(`
      SELECT COUNT(*) AS rounds,
        COALESCE(SUM(score), 0) AS correct,
        COALESCE(SUM(attempted), 0) AS attempted,
        COALESCE(ROUND(AVG(score), 1), 0) AS average,
        COALESCE(MAX(score), 0) AS best_score,
        COALESCE(MAX(best_streak), 0) AS best_streak
      FROM practice_rounds WHERE user_id = ?
    `).get(userId);
    const history = database.prepare(`
      SELECT grade, score, attempted, duration_seconds, completed_at,
        best_streak, operation_breakdown
      FROM practice_rounds WHERE user_id = ?
      ORDER BY completed_at DESC, id DESC LIMIT 30
    `).all(userId);
    const gradeTotals = database.prepare(`
      SELECT grade, COUNT(*) AS rounds, COALESCE(SUM(score), 0) AS correct
      FROM practice_rounds WHERE user_id = ?
      GROUP BY grade ORDER BY grade
    `).all(userId);
    const operationTotals = database.prepare(`
      SELECT
        COALESCE(SUM(json_extract(operation_breakdown, '$.add.correct')), 0) AS add_correct,
        COALESCE(SUM(json_extract(operation_breakdown, '$.add.attempted')), 0) AS add_attempted,
        COALESCE(SUM(json_extract(operation_breakdown, '$.subtract.correct')), 0) AS subtract_correct,
        COALESCE(SUM(json_extract(operation_breakdown, '$.subtract.attempted')), 0) AS subtract_attempted,
        COALESCE(SUM(json_extract(operation_breakdown, '$.multiply.correct')), 0) AS multiply_correct,
        COALESCE(SUM(json_extract(operation_breakdown, '$.multiply.attempted')), 0) AS multiply_attempted,
        COALESCE(SUM(json_extract(operation_breakdown, '$.divide.correct')), 0) AS divide_correct,
        COALESCE(SUM(json_extract(operation_breakdown, '$.divide.attempted')), 0) AS divide_attempted
      FROM practice_rounds WHERE user_id = ?
    `).get(userId);
    sendJson(response, 200, { totals, history, gradeTotals, operationTotals });
    return;
  }

  throw new HttpError(404, "That API endpoint was not found.");
}

function addSecurityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
}

async function serveStatic(response, pathname) {
  const filename = STATIC_FILES.get(pathname);
  if (!filename) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }

  const filePath = path.join(__dirname, "public", filename);
  try {
    const content = await fs.readFile(filePath);
    const contentType = filename.endsWith(".css") ? "text/css" :
      filename.endsWith(".js") ? "text/javascript" : "text/html";
    response.writeHead(200, {
      "Content-Type": `${contentType}; charset=utf-8`,
      "Cache-Control": "no-cache",
    });
    response.end(content);
  } catch (error) {
    if (error.code === "ENOENT") {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    throw error;
  }
}

async function start() {
  const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
  await fs.mkdir(dataDirectory, { recursive: true });
  const database = new DatabaseSync(path.join(dataDirectory, "quicksum.sqlite"));
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      grade INTEGER NOT NULL CHECK (grade BETWEEN 1 AND 12),
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS practice_rounds (
      id INTEGER PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      grade INTEGER NOT NULL CHECK (grade BETWEEN 1 AND 12),
      score INTEGER NOT NULL CHECK (score >= 0),
      attempted INTEGER NOT NULL CHECK (attempted >= score),
      duration_seconds INTEGER NOT NULL CHECK (duration_seconds BETWEEN 0 AND 60),
      best_streak INTEGER NOT NULL DEFAULT 0 CHECK (best_streak >= 0),
      operation_breakdown TEXT NOT NULL DEFAULT '{}',
      completed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS rounds_user_date_idx ON practice_rounds(user_id, completed_at);
  `);
  const roundColumns = new Set(database.prepare("PRAGMA table_info(practice_rounds)").all().map((column) => column.name));
  if (!roundColumns.has("best_streak")) {
    database.exec("ALTER TABLE practice_rounds ADD COLUMN best_streak INTEGER NOT NULL DEFAULT 0 CHECK (best_streak >= 0)");
  }
  if (!roundColumns.has("operation_breakdown")) {
    database.exec("ALTER TABLE practice_rounds ADD COLUMN operation_breakdown TEXT NOT NULL DEFAULT '{}'");
  }
  database.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());

  const server = http.createServer(async (request, response) => {
    addSecurityHeaders(response);
    try {
      const url = new URL(request.url, "http://localhost");
      if (url.pathname.startsWith("/api/")) {
        await handleApi(request, response, url.pathname, database);
        return;
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        throw new HttpError(405, "This method is not allowed.");
      }
      await serveStatic(response, url.pathname);
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      console.error("Request failed:", error);
      if (!response.headersSent) sendJson(response, 500, { error: "Something went wrong. Please try again." });
      else response.end();
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(`Math Gym is running at http://localhost:${PORT}`);
    console.log(`SQLite database: ${path.join(dataDirectory, "quicksum.sqlite")}`);
  });
}

start().catch((error) => {
  console.error("Could not start Math Gym:", error);
  process.exitCode = 1;
});
