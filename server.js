require("dotenv").config();

const crypto = require("node:crypto");
const { promisify } = require("node:util");
const path = require("node:path");
const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { Pool } = require("pg");
const accounting = require("./assets/accounting");

const scrypt = promisify(crypto.scrypt);
const app = express();
const pool = new Pool();
const port = Number(process.env.PORT) || 3000;
const sessionCookie = "sahasra_session";
const sessionLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const cookieSecure = process.env.COOKIE_SECURE === "true";
const appOrigin = process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : "";

app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: "2mb", strict: true }));

function asyncRoute(handler) {
  return function (req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function normalizeUsername(value) {
  return String(value || "").trim().toLowerCase();
}

function validUsername(value) {
  return /^[a-z0-9._-]{3,32}$/.test(value);
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, 64);
  return salt.toString("hex") + ":" + derived.toString("hex");
}

async function verifyPassword(password, storedHash) {
  const [saltHex, hashHex] = String(storedHash || "").split(":");
  if (!saltHex || !hashHex || !/^[a-f0-9]{32}$/.test(saltHex) || !/^[a-f0-9]{128}$/.test(hashHex)) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function tokenDigest(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function getCookie(req, name) {
  const cookies = String(req.headers.cookie || "").split(";");
  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator < 0 || cookie.slice(0, separator).trim() !== name) continue;
    return decodeURIComponent(cookie.slice(separator + 1).trim());
  }
  return "";
}

function setSessionCookie(res, token) {
  const secure = cookieSecure ? "; Secure" : "";
  res.setHeader("Set-Cookie", sessionCookie + "=" + encodeURIComponent(token) + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800" + secure);
}

function clearSessionCookie(res) {
  const secure = cookieSecure ? "; Secure" : "";
  res.setHeader("Set-Cookie", sessionCookie + "=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" + secure);
}

function requireSameOrigin(req, res, next) {
  const origin = req.get("origin");
  if (!origin && req.method !== "GET" && req.method !== "HEAD") {
    return res.status(403).json({ error: "origin_not_allowed" });
  }
  if (origin) {
    let requestOrigin;
    try { requestOrigin = new URL(origin).origin; }
    catch (error) { return res.status(403).json({ error: "origin_not_allowed" }); }
    if (new URL(origin).host.toLowerCase() !== String(req.get("host") || "").toLowerCase()) {
      return res.status(403).json({ error: "origin_not_allowed" });
    }
    if (appOrigin && requestOrigin !== appOrigin) return res.status(403).json({ error: "origin_not_allowed" });
  }
  next();
}

async function requireAuth(req, res, next) {
  try {
    const token = getCookie(req, sessionCookie);
    if (!token) return res.status(401).json({ error: "authentication_required" });
    const digest = tokenDigest(token);
    const result = await pool.query(
      "SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE",
      [digest]
    );
    if (!result.rowCount) {
      clearSessionCookie(res);
      return res.status(401).json({ error: "authentication_required" });
    }
    req.user = result.rows[0];
    req.sessionHash = digest;
    next();
  } catch (error) {
    next(error);
  }
}

function requireOwner(req, res, next) {
  if (req.user.role !== "owner") return res.status(403).json({ error: "owner_required" });
  next();
}

function requireManagerOrOwner(req, res, next) {
  if (req.user.role !== "owner" && req.user.role !== "manager") {
    return res.status(403).json({ error: "owner_required" });
  }
  next();
}

function publicUser(user) {
  return { id: user.id, username: user.username, role: user.role, isActive: user.is_active, createdAt: user.created_at };
}

function defaultBusinessState() {
  return {
    products: [],
    sales: [],
    returns: [],
    purchases: [],
    expenses: [],
    collections: [],
    supplierPayments: [],
    deliveries: [],
    shops: [],
    openingPosition: null,
    monthlySummaries: [],
    openingCapital: 0,
    loanBalance: 0
  };
}

function validBusinessState(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) return false;
  const arrays = ["products", "sales", "purchases", "expenses", "collections", "monthlySummaries"];
  if (!arrays.every(function (key) { return Array.isArray(state[key]); })) return false;
  if (typeof state.supplierPayments !== "undefined" && !Array.isArray(state.supplierPayments)) return false;
  if (typeof state.deliveries !== "undefined" && !Array.isArray(state.deliveries)) return false;
  if (typeof state.recycleBin !== "undefined" && !Array.isArray(state.recycleBin)) return false;
  return Number.isFinite(Number(state.openingCapital)) && Number(state.openingCapital) >= 0 &&
    Number.isFinite(Number(state.loanBalance)) && Number(state.loanBalance) >= 0 &&
    accounting.validLedgerState(state) &&
    accounting.validSupplierPurchases(state.purchases) &&
    accounting.validOpeningPosition(state.openingPosition, state.products) &&
    accounting.validSupplierPayments(state.supplierPayments || [], state.openingPosition, state.purchases) &&
    accounting.validDeliveries(state.deliveries || [], state.sales);
}

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'staff')),
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS business_state (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      data JSONB NOT NULL,
      version BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by TEXT REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS state_history (
      id BIGSERIAL PRIMARY KEY,
      changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      username TEXT,
      action TEXT NOT NULL,
      entity TEXT NOT NULL,
      entity_id TEXT,
      summary TEXT,
      version BIGINT,
      before TEXT,
      after TEXT
    );
    CREATE INDEX IF NOT EXISTS state_history_entity_idx ON state_history(entity, entity_id);
    CREATE TABLE IF NOT EXISTS state_snapshots (
      id BIGSERIAL PRIMARY KEY,
      version BIGINT NOT NULL,
      data JSONB NOT NULL,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check; ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('owner', 'manager', 'staff'));");
  await pool.query("DELETE FROM sessions WHERE expires_at <= NOW()");

  const username = normalizeUsername(process.env.BOOTSTRAP_OWNER_USERNAME);
  const password = process.env.BOOTSTRAP_OWNER_PASSWORD || "";
  if (!validUsername(username)) throw new Error("Set BOOTSTRAP_OWNER_USERNAME to 3-32 letters, numbers, dots, underscores, or hyphens.");
  if (process.env.NODE_ENV === "production") {
    if (!cookieSecure || !appOrigin.startsWith("https://")) {
      throw new Error("Production requires COOKIE_SECURE=true and an HTTPS APP_ORIGIN.");
    }
  }

  const existing = await pool.query("SELECT role FROM users WHERE username = $1", [username]);
  if (existing.rowCount) {
    if (existing.rows[0].role !== "owner") throw new Error("The bootstrap username already belongs to a non-owner account.");
    return;
  }
  if (/replace-with/i.test(password) || password.length < 12 || password.length > 128) {
    throw new Error("Set BOOTSTRAP_OWNER_PASSWORD to a unique password between 12 and 128 characters.");
  }
  await pool.query(
    "INSERT INTO users (id, username, password_hash, role) VALUES ($1, $2, $3, 'owner')",
    [crypto.randomUUID(), username, await hashPassword(password)]
  );
  console.log("Created the initial owner account from environment configuration.");
}

async function ensureBusinessState() {
  await pool.query(
    "INSERT INTO business_state (id, data, version) VALUES (1, $1::jsonb, 0) ON CONFLICT (id) DO NOTHING",
    [JSON.stringify(defaultBusinessState())]
  );
}

async function recordHistory(req, changes, version) {
  if (!Array.isArray(changes) || !changes.length) return;
  const entries = changes.slice(0, 50);
  for (const change of entries) {
    if (!change || typeof change !== "object" || Array.isArray(change)) continue;
    const action = String(change.action || "update").slice(0, 20);
    const entity = String(change.entity || "unknown").slice(0, 40);
    const entityId = change.entityId === null || typeof change.entityId === "undefined" ? null : String(change.entityId).slice(0, 80);
    const summary = change.summary === null || typeof change.summary === "undefined" ? null : String(change.summary).slice(0, 300);
    const before = change.before && typeof change.before === "object" ? JSON.stringify(change.before).slice(0, 4000) : null;
    const after = change.after && typeof change.after === "object" ? JSON.stringify(change.after).slice(0, 4000) : null;
    await pool.query(
      "INSERT INTO state_history (user_id, username, action, entity, entity_id, summary, version, before, after) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
      [req.user.id, req.user.username, action, entity, entityId, summary, version, before, after]
    );
  }
}

async function saveSnapshot(version, serializedState, userId) {
  await pool.query(
    "INSERT INTO state_snapshots (version, data, created_by) VALUES ($1, $2::jsonb, $3)",
    [version, serializedState, userId]
  );
  await pool.query("DELETE FROM state_snapshots WHERE id NOT IN (SELECT id FROM state_snapshots ORDER BY id DESC LIMIT 25)");
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "too_many_login_attempts" }
});

app.get("/healthz", function (req, res) {
  res.json({ status: "ok" });
});

app.get("/api/me", requireSameOrigin, requireAuth, function (req, res) {
  res.json({ user: req.user });
});

app.post("/api/login", requireSameOrigin, loginLimiter, asyncRoute(async function (req, res) {
  const username = normalizeUsername(req.body && req.body.username);
  const password = String(req.body && req.body.password || "");
  const result = await pool.query("SELECT id, username, password_hash, role, is_active FROM users WHERE username = $1", [username]);
  const user = result.rows[0];
  const verified = await verifyPassword(password, user ? user.password_hash : "00000000000000000000000000000000:" + "0".repeat(128));
  if (!user || !user.is_active || !verified) return res.status(401).json({ error: "invalid_credentials" });

  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionLifetimeMs);
  await pool.query(
    "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)",
    [tokenDigest(token), user.id, expiresAt]
  );
  setSessionCookie(res, token);
  res.json({ user: { id: user.id, username: user.username, role: user.role } });
}));

app.post("/api/logout", requireSameOrigin, asyncRoute(async function (req, res) {
  const token = getCookie(req, sessionCookie);
  if (token) await pool.query("DELETE FROM sessions WHERE token_hash = $1", [tokenDigest(token)]);
  clearSessionCookie(res);
  res.status(204).end();
}));

app.get("/api/state", requireSameOrigin, requireAuth, asyncRoute(async function (req, res) {
  await ensureBusinessState();
  const result = await pool.query("SELECT data, version FROM business_state WHERE id = 1");
  res.json({ state: result.rows[0].data, version: Number(result.rows[0].version) });
}));

async function writeBusinessState(req, res, ownerOnly) {
  if (ownerOnly && req.user.role !== "owner") return res.status(403).json({ error: "owner_required" });
  const version = Number(req.body && req.body.version);
  const data = req.body && req.body.state;
  if (!Number.isSafeInteger(version) || version < 0 || !validBusinessState(data)) {
    return res.status(400).json({ error: "invalid_business_state" });
  }
  const serialized = JSON.stringify(data);
  if (Buffer.byteLength(serialized, "utf8") > 2 * 1024 * 1024) {
    return res.status(413).json({ error: "business_state_too_large" });
  }
  await ensureBusinessState();
  const result = await pool.query(
    "UPDATE business_state SET data = $1::jsonb, version = version + 1, updated_at = NOW(), updated_by = $2 WHERE id = 1 AND version = $3 RETURNING version",
    [serialized, req.user.id, version]
  );
  if (!result.rowCount) {
    const latest = await pool.query("SELECT data, version FROM business_state WHERE id = 1");
    return res.status(409).json({
      error: "version_conflict",
      state: latest.rows[0].data,
      version: Number(latest.rows[0].version)
    });
  }
  const newVersion = Number(result.rows[0].version);
  await recordHistory(req, req.body && req.body.changes, newVersion);
  await saveSnapshot(newVersion, serialized, req.user.id);
  res.json({ version: newVersion });
}

app.put("/api/state", requireSameOrigin, requireAuth, asyncRoute(function (req, res) {
  return writeBusinessState(req, res, false);
}));

app.post("/api/state/import", requireSameOrigin, requireAuth, requireOwner, asyncRoute(function (req, res) {
  return writeBusinessState(req, res, true);
}));

app.get("/api/daily-sales", requireSameOrigin, requireAuth, asyncRoute(async function (req, res) {
  await ensureBusinessState();
  const result = await pool.query("SELECT data FROM business_state WHERE id = 1");
  const state = result.rows[0].data;
  const sales = Array.isArray(state.sales) ? state.sales : [];
  const collections = Array.isArray(state.collections) ? state.collections : [];
  const openingPosition = state.openingPosition || null;
  const cutoverDate = openingPosition && String(openingPosition.date || "");

  const dailySales = Object.create(null);
  sales.forEach(function (sale) {
    if (!sale || typeof sale !== "object") return;
    const date = String(sale.date || "").slice(0, 10);
    if (!date) return;
    if (cutoverDate && date < cutoverDate && !sale.isOpeningBalance) return;
    if (sale.isOpeningBalance) return;
    if (!dailySales[date]) {
      dailySales[date] = { date: date, total: 0, cashTotal: 0, creditTotal: 0, paidTotal: 0, count: 0 };
    }
    const total = Number(sale.total) || 0;
    const paid = sale.paymentMode === "credit" ? Number(sale.paidAmount) || 0 : total;
    dailySales[date].total += total;
    dailySales[date].paidTotal += paid;
    dailySales[date].count += 1;
    if (sale.paymentMode === "credit") {
      dailySales[date].creditTotal += total;
    } else {
      dailySales[date].cashTotal += total;
    }
  });

  const dailyCollections = Object.create(null);
  collections.forEach(function (collection) {
    if (!collection || typeof collection !== "object") return;
    const date = String(collection.date || "").slice(0, 10);
    if (!date) return;
    if (cutoverDate && date < cutoverDate) return;
    if (!dailyCollections[date]) dailyCollections[date] = 0;
    dailyCollections[date] += Number(collection.amount) || 0;
  });

  const days = Object.keys(dailySales).sort().map(function (date) {
    const day = dailySales[date];
    return {
      date: day.date,
      total: day.total,
      cashTotal: day.cashTotal,
      creditTotal: day.creditTotal,
      paidTotal: day.paidTotal,
      collected: dailyCollections[date] || 0,
      count: day.count
    };
  });

  const totals = days.reduce(function (acc, day) {
    acc.total += day.total;
    acc.cashTotal += day.cashTotal;
    acc.creditTotal += day.creditTotal;
    acc.paidTotal += day.paidTotal;
    acc.collected += day.collected;
    acc.count += day.count;
    return acc;
  }, { total: 0, cashTotal: 0, creditTotal: 0, paidTotal: 0, collected: 0, count: 0 });

  res.json({ dailySales: days, totals: totals });
}));

app.get("/api/users", requireSameOrigin, requireAuth, requireManagerOrOwner, asyncRoute(async function (req, res) {
  const result = await pool.query(
    "SELECT id, username, role, is_active, created_at FROM users ORDER BY role, username"
  );
  res.json({ users: result.rows.map(publicUser) });
}));

app.post("/api/users", requireSameOrigin, requireAuth, requireManagerOrOwner, asyncRoute(async function (req, res) {
  const username = normalizeUsername(req.body && req.body.username);
  const password = String(req.body && req.body.password || "");
  const requestedRole = req.body && req.body.role === "manager" ? "manager" : "staff";
  if (requestedRole === "manager" && req.user.role !== "owner") {
    return res.status(403).json({ error: "owner_required" });
  }
  if (!validUsername(username)) return res.status(400).json({ error: "invalid_username" });
  if (password.length < 12 || password.length > 128) return res.status(400).json({ error: "invalid_password" });
  try {
    const result = await pool.query(
      "INSERT INTO users (id, username, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, username, role, is_active, created_at",
      [crypto.randomUUID(), username, await hashPassword(password), requestedRole]
    );
    res.status(201).json({ user: publicUser(result.rows[0]) });
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ error: "username_already_exists" });
    throw error;
  }
}));

app.patch("/api/users/:id", requireSameOrigin, requireAuth, requireManagerOrOwner, asyncRoute(async function (req, res) {
  if (typeof req.body.isActive !== "boolean") return res.status(400).json({ error: "invalid_account_status" });
  const allowedRoles = req.user.role === "owner" ? ["staff", "manager"] : ["staff"];
  const result = await pool.query(
    "UPDATE users SET is_active = $1 WHERE id = $2 AND role = ANY($3::text[]) RETURNING id, username, role, is_active, created_at",
    [req.body.isActive, req.params.id, allowedRoles]
  );
  if (!result.rowCount) return res.status(404).json({ error: "staff_account_not_found" });
  if (!req.body.isActive) await pool.query("DELETE FROM sessions WHERE user_id = $1", [req.params.id]);
  res.json({ user: publicUser(result.rows[0]) });
}));

app.post("/api/password", requireSameOrigin, requireAuth, asyncRoute(async function (req, res) {
  const currentPassword = String(req.body.currentPassword || "");
  const newPassword = String(req.body.newPassword || "");
  if (newPassword.length < 12 || newPassword.length > 128) return res.status(400).json({ error: "invalid_password" });
  const result = await pool.query("SELECT password_hash FROM users WHERE id = $1", [req.user.id]);
  if (!await verifyPassword(currentPassword, result.rows[0].password_hash)) {
    return res.status(400).json({ error: "current_password_incorrect" });
  }
  await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await hashPassword(newPassword), req.user.id]);
  await pool.query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [req.user.id, req.sessionHash]);
  res.json({ success: true });
}));

app.get("/api/history", requireSameOrigin, requireAuth, requireOwner, asyncRoute(async function (req, res) {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const entity = typeof req.query.entity === "string" ? req.query.entity.slice(0, 40) : "";
  const params = [];
  let where = "";
  if (entity) {
    params.push(entity);
    where = " WHERE entity = $" + params.length;
  }
  params.push(limit);
  const result = await pool.query(
    "SELECT id, changed_at, username, action, entity, entity_id, summary, version FROM state_history" + where + " ORDER BY id DESC LIMIT $" + params.length,
    params
  );
  res.json({
    history: result.rows.map(function (row) {
      return {
        id: Number(row.id),
        changedAt: row.changed_at,
        username: row.username,
        action: row.action,
        entity: row.entity,
        entityId: row.entity_id,
        summary: row.summary,
        version: row.version === null ? null : Number(row.version)
      };
    })
  });
}));

app.get("/api/snapshots", requireSameOrigin, requireAuth, requireOwner, asyncRoute(async function (req, res) {
  const result = await pool.query("SELECT id, version, created_by, created_at FROM state_snapshots ORDER BY id DESC LIMIT 25");
  res.json({
    snapshots: result.rows.map(function (row) {
      return { id: Number(row.id), version: Number(row.version), createdBy: row.created_by, createdAt: row.created_at };
    })
  });
}));

app.post("/api/snapshots/:id/restore", requireSameOrigin, requireAuth, requireOwner, asyncRoute(async function (req, res) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "invalid_snapshot" });
  const snapshot = await pool.query("SELECT data FROM state_snapshots WHERE id = $1", [id]);
  if (!snapshot.rowCount) return res.status(404).json({ error: "snapshot_not_found" });
  const data = snapshot.rows[0].data;
  if (!validBusinessState(data)) return res.status(400).json({ error: "invalid_business_state" });
  await ensureBusinessState();
  const restored = await pool.query(
    "UPDATE business_state SET data = $1::jsonb, version = version + 1, updated_at = NOW(), updated_by = $2 WHERE id = 1 RETURNING data, version",
    [JSON.stringify(data), req.user.id]
  );
  const newVersion = Number(restored.rows[0].version);
  await recordHistory(req, [{ action: "restore", entity: "state", entityId: String(id), summary: "පරණ තත්වයකට ආපසු ගත්තා (#" + id + ")" }], newVersion);
  await saveSnapshot(newVersion, JSON.stringify(data), req.user.id);
  res.json({ state: restored.rows[0].data, version: newVersion });
}));

app.use("/api", function (req, res) {
  res.status(404).json({ error: "not_found" });
});

app.use("/assets", express.static(path.join(__dirname, "assets"), { maxAge: "7d" }));

app.get("/manifest.webmanifest", function (req, res) {
  res.type("application/manifest+json");
  res.sendFile(path.join(__dirname, "manifest.webmanifest"));
});

app.get("/sw.js", function (req, res) {
  res.setHeader("Cache-Control", "no-cache");
  res.type("application/javascript");
  res.sendFile(path.join(__dirname, "sw.js"));
});

app.get(["/", "/index.html"], function (req, res) {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.use(function (error, req, res, next) {
  if (res.headersSent) return next(error);
  console.error("Request failed:", error);
  res.status(500).json({ error: "internal_server_error" });
});

async function start() {
  await initializeDatabase();
  await ensureBusinessState();
  app.listen(port, "0.0.0.0", function () {
    console.log("Sahasra app listening on port " + port);
  });
}

start().catch(async function (error) {
  console.error("Could not start Sahasra app:", error);
  await pool.end();
  process.exitCode = 1;
});

process.on("SIGTERM", function () {
  pool.end().finally(function () { process.exit(0); });
});
