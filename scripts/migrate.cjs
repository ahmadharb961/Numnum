// Applies the database migrations (prisma/migrations) during a deploy.
//
// Normally `prisma migrate deploy` does it. Some build servers (Hostinger's, after the move to
// Frankfurt) don't allow running the native program Prisma uses for that ("schema-engine ...
// EACCES"), which failed every deploy. So: first make Prisma's programs runnable and use
// `prisma migrate deploy`; if it still can't run, apply the pending migrations here instead, through
// the normal database connection (Prisma Client), recording them in the same `_prisma_migrations`
// table, so `prisma migrate deploy` stays in step whenever it can run again.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const MIGRATIONS = path.join(ROOT, "prisma", "migrations");

function makeEnginesRunnable() {
  for (const dir of ["node_modules/@prisma/engines", "node_modules/prisma", "node_modules/.prisma/client"]) {
    const d = path.join(ROOT, dir);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (/^(schema-engine|query-engine|prisma-fmt|migration-engine)/.test(f)) {
        try {
          fs.chmodSync(path.join(d, f), 0o755);
        } catch {
          // not ours to change: the fallback below handles it
        }
      }
    }
  }
}

/** Splits a migration file into statements (respects quotes, $$ bodies and -- comments). */
function statements(sql) {
  const out = [];
  let cur = "";
  let i = 0;
  let dollar = null;
  let quote = false;
  while (i < sql.length) {
    const c = sql[i];
    if (dollar) {
      if (sql.startsWith(dollar, i)) {
        cur += dollar;
        i += dollar.length;
        dollar = null;
        continue;
      }
      cur += c;
      i++;
      continue;
    }
    if (quote) {
      cur += c;
      if (c === "'") quote = false;
      i++;
      continue;
    }
    if (c === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      continue;
    }
    if (c === "'") {
      quote = true;
      cur += c;
      i++;
      continue;
    }
    if (c === "$") {
      const m = sql.slice(i).match(/^\$[A-Za-z_]*\$/);
      if (m) {
        dollar = m[0];
        cur += dollar;
        i += dollar.length;
        continue;
      }
    }
    if (c === ";") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    cur += c;
    i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

async function applyWithClient() {
  const { PrismaClient } = require("@prisma/client");
  const db = new PrismaClient();
  try {
    await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
      "id" VARCHAR(36) PRIMARY KEY NOT NULL, "checksum" VARCHAR(64) NOT NULL, "finished_at" TIMESTAMPTZ,
      "migration_name" VARCHAR(255) NOT NULL, "logs" TEXT, "rolled_back_at" TIMESTAMPTZ,
      "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "applied_steps_count" INTEGER NOT NULL DEFAULT 0)`);
    const done = new Set((await db.$queryRawUnsafe(`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`)).map((r) => r.migration_name));
    const failed = await db.$queryRawUnsafe(`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL`);
    if (failed.length) throw new Error(`A migration is marked as failed: ${failed.map((r) => r.migration_name).join(", ")}. Fix it before deploying.`);
    const names = fs.readdirSync(MIGRATIONS).filter((n) => fs.existsSync(path.join(MIGRATIONS, n, "migration.sql"))).sort();
    let applied = 0;
    for (const name of names) {
      if (done.has(name)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS, name, "migration.sql"), "utf8");
      const checksum = crypto.createHash("sha256").update(sql).digest("hex");
      const id = crypto.randomUUID();
      await db.$transaction(async (tx) => {
        for (const s of statements(sql)) await tx.$executeRawUnsafe(s);
        await tx.$executeRawUnsafe(`INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES ($1, $2, now(), $3, now(), 1)`, id, checksum, name);
      }, { timeout: 120_000 });
      console.log(`[migrate] applied ${name}`);
      applied++;
    }
    console.log(applied ? `[migrate] ${applied} migration(s) applied` : "[migrate] database is up to date");
  } finally {
    await db.$disconnect();
  }
}

async function main() {
  makeEnginesRunnable();
  const r = spawnSync("npx", ["prisma", "migrate", "deploy"], { cwd: ROOT, stdio: "pipe", encoding: "utf8", env: process.env });
  process.stdout.write(r.stdout || "");
  process.stderr.write(r.stderr || "");
  if (r.status === 0) return;
  const text = `${r.stdout || ""}${r.stderr || ""}${r.error ? String(r.error) : ""}`;
  // Only when Prisma's own program can't run here; a real migration error stops the deploy.
  if (!/EACCES|ENOENT|EPERM|Schema engine exited|spawn/i.test(text)) process.exit(r.status || 1);
  console.log("[migrate] prisma migrate deploy can't run on this server: applying migrations through the database connection instead");
  await applyWithClient();
}

if (require.main === module) {
  main().catch((e) => {
    console.error("[migrate] failed:", e.message || e);
    process.exit(1);
  });
}

module.exports = { statements, applyWithClient };
