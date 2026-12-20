"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createApiHandler } = require("../lib/supabase-api");

function makeResponse() {
  return {
    headers: {},
    headersSent: false,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    writeHead(status, headers = {}) {
      this.statusCode = status;
      Object.assign(this.headers, headers);
      this.headersSent = true;
    },
    end(body = "") {
      this.body = body;
    },
  };
}

function makeRequest({ method, url, body, headers = {} }) {
  return { method, url, body, headers };
}

test("signup rejects locked grades before accessing the database", async () => {
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_ANON_KEY = "test-anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
  const handler = createApiHandler(
    () => ({ from() { throw new Error("Database must not be queried for invalid input."); } }),
    () => ({ auth: {} }),
  );
  const response = makeResponse();

  await handler(makeRequest({
    method: "POST",
    url: "/api/signup",
    headers: { "content-type": "application/json" },
    body: { name: "Student", email: "student@example.com", password: "password123", grade: 9 },
  }), response);

  assert.equal(response.statusCode, 400);
  assert.deepEqual(JSON.parse(response.body), { error: "Choose an active grade from 1 to 8." });
});

test("current-user endpoint returns a guest when no valid session exists", async () => {
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_ANON_KEY = "test-anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
  const query = {
    select() { return this; },
    eq() { return this; },
    gt() { return this; },
    async maybeSingle() { return { data: null, error: null }; },
  };
  const handler = createApiHandler(() => ({ from: () => query }), () => ({ auth: {} }));
  const response = makeResponse();

  await handler(makeRequest({ method: "GET", url: "/api/me", headers: {} }), response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { user: null });
});

test("signup reports email confirmation when Supabase does not create a session", async () => {
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_ANON_KEY = "test-anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
  const profiles = [];
  const database = {
    from() {
      const query = {
        profile: null,
        select() { return this; },
        eq(_column, id) { this.id = id; return this; },
        async maybeSingle() {
          return { data: profiles.find((profile) => profile.id === this.id) || null, error: null };
        },
        insert(profile) { this.profile = profile; return this; },
        async single() {
          profiles.push(this.profile);
          return { data: this.profile, error: null };
        },
      };
      return query;
    },
  };
  const authClient = {
    auth: {
      async signUp({ email, options }) {
        return {
          data: {
            user: {
              id: "00000000-0000-4000-8000-000000000001",
              email,
              user_metadata: options.data,
              created_at: "2026-12-20T00:00:00.000Z",
            },
            session: null,
          },
          error: null,
        };
      },
    },
  };
  const handler = createApiHandler(() => database, () => authClient);
  const response = makeResponse();

  await handler(makeRequest({
    method: "POST",
    url: "/api/signup",
    headers: { "content-type": "application/json" },
    body: { name: "Student", email: "student@example.com", password: "password123", grade: 4 },
  }), response);

  assert.equal(response.statusCode, 202);
  assert.deepEqual(JSON.parse(response.body), { user: null, confirmationRequired: true });
  assert.equal(response.headers["Set-Cookie"], undefined);
  assert.equal(profiles[0].grade, 4);
});

test("login uses Supabase Auth and establishes an HTTP-only session cookie", async () => {
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_ANON_KEY = "test-anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
  const profile = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Student",
    email: "student@example.com",
    grade: 4,
    created_at: "2026-12-20T00:00:00.000Z",
  };
  const database = {
    from(table) {
      if (table === "math_gym_sessions") {
        return { insert: async () => ({ data: null, error: null }) };
      }
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: profile, error: null }; },
      };
    },
  };
  const authClient = {
    auth: {
      async signInWithPassword({ email }) {
        return {
          data: { user: { id: profile.id, email, user_metadata: { name: profile.name, grade: profile.grade } } },
          error: null,
        };
      },
    },
  };
  const handler = createApiHandler(() => database, () => authClient);
  const response = makeResponse();

  await handler(makeRequest({
    method: "POST",
    url: "/api/login",
    headers: { "content-type": "application/json" },
    body: { email: profile.email, password: "password123" },
  }), response);

  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).user.id, profile.id);
  assert.match(response.headers["Set-Cookie"], /HttpOnly; SameSite=Lax/);
});
